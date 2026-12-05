"use client";

import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import { accountsConfigured, getSession, hasStoredAuthSession, onAuthStateChange, storedSessionAccountId } from "@/lib/account";
import { transitionAccountLocalState } from "@/lib/accountLocalState";
// Import-free module (PERF-1): the recovery code itself loads only when owed.
import { hasPendingLocalCleanup } from "@/lib/polku1136/deletionJournal";
import { markSyncSignInNeeded } from "@/lib/sync";
import { classifySyncFailure } from "@/lib/syncFailure";
import {
  ANONYMOUS_ACCOUNT_ID,
  forgetLastAccount,
  getActiveAccountId,
  readLastAccount,
  rememberLastAccount,
} from "@/lib/localNamespace";

const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
import { guestAccessEnabled } from "@/lib/guestAccess";
import { isLegalDocumentPath } from "@/lib/shellRoutes";
import { BootShell } from "./BootShell";

export const OFFLINE_BOOT_WAIT_MS = 1_500;

export type AccountLocalAccess = {
  status: "pending" | "authorized" | "signedOut" | "failed";
  accountId: string | null;
  /** Changes before an auth transition and again after its namespace is ready. */
  generation: number;
  /** True only after transitionAccountLocalState has completed for accountId. */
  namespaceReady: boolean;
};

const AccountLocalAccessContext = createContext<AccountLocalAccess | null>(null);

/**
 * The public Reader shelf can paint its catalogue while account state boots.
 * Private/local children must still wait for both this verified namespace and
 * their own authoritative API response (the shelf combines both signals).
 */
export function useAccountLocalAccess(): AccountLocalAccess {
  return useContext(AccountLocalAccessContext) ?? {
    status: "authorized",
    accountId: ANONYMOUS_ACCOUNT_ID,
    generation: 0,
    namespaceReady: true,
  };
}

/**
 * Prevents any account-owned UI from rendering across an auth transition.
 * The keyed subtree remount is the re-render boundary; SyncBoot lives inside
 * it, so network sync starts only after the local namespace is established.
 */
export function AccountLocalStateBoundary({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname();
  const guestMode = guestAccessEnabled();
  // AP-4: the legal pages are public documents too, so they paint from the
  // server HTML like the shelf instead of waiting on the boot shell.
  const publicShelf =
    guestMode && (pathname === "/reader/library" || pathname === "/reader" || isLegalDocumentPath(pathname));
  const configured = accountsConfigured();
  const [access, setAccess] = useState<AccountLocalAccess>(() => ({
    status: configured ? "pending" : "authorized",
    accountId: configured ? null : ANONYMOUS_ACCOUNT_ID,
    generation: 0,
    namespaceReady: !configured,
  }));
  const accessRef = useRef(access);
  const requestId = useRef(0);
  const transitionTarget = useRef<string | null>(configured ? null : ANONYMOUS_ACCOUNT_ID);

  function publish(next: AccountLocalAccess): void {
    accessRef.current = next;
    setAccess(next);
  }

  // Guest fast path (perf audit PERF-1): with no stored sign-in and a device
  // namespace that is already anonymous, the boot transition would change
  // nothing (anonymous -> anonymous only clears empty caches), so the app
  // renders before paint instead of waiting for the Supabase client and its
  // session read. The verified path below still runs and takes over if a
  // session appears; a stored sign-in or another active namespace keeps the
  // verified path from the start.
  useBrowserLayoutEffect(() => {
    if (!configured || accessRef.current.namespaceReady) return;
    if (hasStoredAuthSession() || getActiveAccountId() !== ANONYMOUS_ACCOUNT_ID) return;
    publish({
      status: guestMode ? "authorized" : "signedOut",
      accountId: ANONYMOUS_ACCOUNT_ID,
      generation: 0,
      namespaceReady: true,
    });
    // Mount only: later changes go through the verified path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!configured) return;
    let mounted = true;

    async function applyAccount(
      accountId: string,
      options: { hasSession: boolean; offerClaim?: boolean },
    ) {
      const current = accessRef.current;
      // Repeated auth notifications for a ready account do not own a new
      // namespace transition. A notification for the same target while a
      // transition is in flight also must not expose an older namespace.
      if (
        current.namespaceReady &&
        current.accountId === accountId &&
        current.status !== "failed"
      ) {
        return;
      }
      if (
        current.status === "pending" &&
        transitionTarget.current === accountId
      ) {
        return;
      }
      const id = ++requestId.current;
      transitionTarget.current = accountId;
      // Invalidate the namespace before every account transition, including
      // shelf transitions. The public shell may remain visible, but no stale
      // local reader, queue, bookmark, or private API result may render.
      publish({
        status: "pending",
        accountId: null,
        generation: id,
        namespaceReady: false,
      });
      try {
        await transitionAccountLocalState(accountId, {
          offerAnonymousClaim: options.offerClaim ?? options.hasSession,
        });
        if (mounted && id === requestId.current) {
          transitionTarget.current = null;
          publish({
            status: options.hasSession || guestMode ? "authorized" : "signedOut",
            accountId,
            generation: id,
            namespaceReady: true,
          });
        }
      } catch {
        if (mounted && id === requestId.current) {
          transitionTarget.current = null;
          publish({
            status: "failed",
            accountId: null,
            generation: id,
            namespaceReady: false,
          });
        }
      }
    }

    async function applySession(session: Awaited<ReturnType<typeof getSession>>) {
      if (session) {
        rememberLastAccount(session.user.id);
      } else {
        forgetLastAccount();
      }
      const accountId = session?.user.id ?? ANONYMOUS_ACCOUNT_ID;
      await applyAccount(accountId, { hasSession: Boolean(session) });
    }

    let subscription: { unsubscribe(): void } | null = null;
    let offlineEntered = false;
    let authEvents = 0;
    let sessionEvents = 0;
    const enterOffline = () => {
      // Enter the last account without waiting for an unreachable session read.
      if (offlineEntered) return;
      const last = readLastAccount();
      // Only the account the stored session belongs to; an unreadable session enters nothing.
      if (!last || storedSessionAccountId() !== last) return;
      offlineEntered = true;
      void applyAccount(last, { hasSession: true, offerClaim: false }).then(() => {});
    };

    const verify = () => {
      if (!mounted) return;
      if (globalThis.navigator?.onLine === false) {
        enterOffline();
      } else {
        bootWait = setTimeout(enterOffline, OFFLINE_BOOT_WAIT_MS);
      }
      subscription = onAuthStateChange((event, session) => {
        // The session read below settles a null initial session.
        if (event === "INITIAL_SESSION" && !session && storedSessionAccountId() !== null) return;
        authEvents += 1;
        if (session) sessionEvents += 1;
        void applySession(session);
      });
      const initialRequestId = requestId.current;
      const authEventsAtRead = authEvents;
      const sessionEventsAtRead = sessionEvents;
      const superseded = () => !mounted || authEvents !== authEventsAtRead;
      void getSession().then((session) => {
        if (bootWait !== undefined) clearTimeout(bootWait);
        if (superseded()) return;
        // A subscription event may have established a newer auth target while
        // the initial session request was in flight. Never let that older read
        // restart or complete over the newer transition.
        if (requestId.current !== initialRequestId && !offlineEntered) return;
        return applySession(session);
      }).catch((error) => {
        if (bootWait !== undefined) clearTimeout(bootWait);
        const failure = classifySyncFailure(error, globalThis.navigator?.onLine);
        // A rejected refresh has signed out: sync must say so. A stored session or a
        // session event since this read began means a newer sign-in owns this device.
        if (
          mounted &&
          failure === "needs-sign-in" &&
          sessionEvents === sessionEventsAtRead &&
          storedSessionAccountId() === null
        ) {
          markSyncSignInNeeded();
        }
        if (superseded()) return;
        if (failure === "offline") enterOffline();
        if (offlineEntered) {
          // Only a rejected refresh ends an offline entry. Anything else, such as
          // the auth client failing to load, leaves the stored session in place.
          return failure === "needs-sign-in" ? applySession(null) : undefined;
        }
        if (mounted) {
          if (requestId.current !== initialRequestId) return;
          const id = ++requestId.current;
          transitionTarget.current = null;
          publish({
            status: "failed",
            accountId: null,
            generation: id,
            namespaceReady: false,
          });
        }
      });
    };
    // A fast-path guest verifies once the browser is idle, so the auth client
    // never competes with the first content download; everyone else verifies
    // at once, before anything account-owned renders.
    const fastGuest = accessRef.current.namespaceReady && accessRef.current.accountId === ANONYMOUS_ACCOUNT_ID;
    let idle: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let bootWait: ReturnType<typeof setTimeout> | undefined;
    if (!fastGuest) verify();
    else if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(verify, { timeout: 5000 });
    else timer = setTimeout(verify, 2500);

    return () => {
      mounted = false;
      requestId.current += 1;
      subscription?.unsubscribe();
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) clearTimeout(timer);
      if (bootWait !== undefined) clearTimeout(bootWait);
    };
  }, [configured, guestMode]);

  // X6e boot replay: once a namespace is ready, finish a local
  // cleanup that a confirmed account deletion still owes on this device.
  useEffect(() => {
    if (!access.namespaceReady) return;
    let owed = false;
    try { owed = hasPendingLocalCleanup(window.localStorage); } catch { owed = false; }
    if (!owed) return;
    void import("@/lib/polku1136/deletionRecovery").then((m) => m.replayDeletionCleanupIfOwed()).catch(() => {});
  }, [access.namespaceReady, access.generation]);

  if (access.status === "failed" && !publicShelf) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6 text-sm font-semibold">
        Could not open this account&apos;s local progress. Reload and try again.
      </main>
    );
  }
  if (publicShelf) {
    return <AccountLocalAccessContext.Provider value={access}>
      {access.namespaceReady && access.accountId ? (
        <Fragment key={`${access.accountId}:${access.generation}`}>{children}</Fragment>
      ) : children}
    </AccountLocalAccessContext.Provider>;
  }
  if (!access.namespaceReady || access.accountId === null) return <BootShell pathname={pathname} />;
  return (
    <AccountLocalAccessContext.Provider value={access}>
      <Fragment key={`${access.accountId}:${access.generation}`}>{children}</Fragment>
    </AccountLocalAccessContext.Provider>
  );
}
