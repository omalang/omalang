"use client";

import {
  createContext,
  Fragment,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { mountOwnBoundary, ownGate, ownSnapshot, personalPort, signOut as signOutOwn, status as ownStatus, type OwnState } from "@/lib/ownConnection";
import { referenceBuildEnabled } from "@/lib/grammarReferenceLinks";
import { isGrammarReferencePath, isPublicGrammarReferenceLocation } from "@/lib/offline/grammarIdentity";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  accountsConfigured, getSession, hasStoredAuthSession, onAuthStateChange, sameSignIn, storedSessionAccountId, storedSignIn,
  type StoredSignIn,
} from "@/lib/account";
import {
  forgetOldOwnSignOut, guestLeftToAskAbout, guestMoveBegun, guestMoveOwed, hearOwnSignOuts, ownSignOutOf, sessionIdOf, setSignedOutUnasked,
  installedMoveStatus, InstalledMoveError, moveInstalledGuest, offerInstalledGuest,
  SignInChanged, transitionAccountLocalState, unaskedEnd, unaskedEndFrom,
  type ClaimAnswer, type GuestClaim, type UnaskedEnd,
} from "@/lib/accountLocalState";
// Import-free module: the recovery code itself loads only when owed.
import { hasPendingLocalCleanup } from "@/lib/polku1136/deletionJournal";
import { bound, call, current, isInstalled, message, refresh, snapshot, subscribe } from "@/lib/installedConnection";
import type { Bound, ErrorCode, State } from "@/lib/installedConnectionTypes";
import { readPath, watchPath } from "@/lib/installedNetwork";
import { accountCourseKnown, admitAccountCourse } from "@/lib/accountCourse";
import { subscribeDerivationRevision } from "@/lib/scheduler";
import { ConnectionContext, type Approval, type ConnectionControls, type SettingsAction } from "./InstalledConnectionSettings";
import { clearSyncSignInNeeded, fullSync, markSyncSignInNeeded, quiesceSyncForAccountChange, subscribeSyncStatus, syncBackendAvailable } from "@/lib/sync";
import { classifySyncFailure } from "@/lib/syncFailure";
import {
  ANONYMOUS_ACCOUNT_ID,
  accountChanges,
  anonymousClaimDismissedStorageKey,
  forgetLastAccount,
  getActiveAccountId,
  readLastAccount,
  rememberLastAccount,
} from "@/lib/localNamespace";

const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
import { forgetOldCourseNotes } from "@/lib/oldCourseNotes";
import { guestAccessEnabled } from "@/lib/guestAccess";
import { isLegalDocumentPath } from "@/lib/shellRoutes";
import { START_FRESH_MARKER_KEY, markerStorage, startFreshPending } from "@/lib/startFreshMarker";
import { StartFreshResume } from "./StartFreshResume";
import { BootShell } from "./BootShell";

function startFreshOwed(): boolean {
  return startFreshPending(markerStorage());
}

export const OFFLINE_BOOT_WAIT_MS = 1_500;

/** How long an end that another tab has begun to ask for waits for that tab's word that it is done. */
export const OWN_SIGN_OUT_WAIT_MS = 2_000;

/** Who is signed in isn't who it was a moment ago: how soon the auth client is asked again, and how often before giving up. */
export const LOOK_AGAIN_MS = 250;
const LOOKS = 8;

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

/** Where "Sign in" on the message leads back to. This tab's only. */
const RETURN_KEY = "polku-return-after-sign-in";

function readReturn(): string | null {
  try {
    const to = window.sessionStorage.getItem(RETURN_KEY);
    return to && /^\/(?![/\\])/.test(to) ? to : null;
  } catch {
    return null;
  }
}

function keepReturn(to: string | null): void {
  try {
    if (to === null) window.sessionStorage.removeItem(RETURN_KEY);
    else window.sessionStorage.setItem(RETURN_KEY, to);
  } catch {
    // A reload of the login page then leads Home.
  }
}

const isLogin = (pathname: string) => /^\/login(\/|$)/.test(pathname);
const plainPath = (path: string) => path.replace(/[?#].*$/, "").replace(/(.)\/$/, "$1");

const PAGE = "mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-5 p-6";
const TITLE = "text-lg font-semibold text-(--color-text)";
const MAIN = "inline-flex min-h-11 items-center justify-center px-4";
const SECOND = "inline-flex min-h-11 items-center justify-center px-4 text-(--color-text)";

/** The boundary on this page. */
const goingOn = new Set<() => void>();
/** "Go on without signing in", here or on the login page: the answer to "You were signed out", in every tab. */
export function goOnWithoutSignIn(): void {
  goingOn.forEach((goOn) => goOn());
}

/** Before the message, nothing under it is on the page: no key and no answer reaches a lesson until the person chooses. */
export function SignedOutMessage({ onSignIn, onGoOn }: { onSignIn: (from: string) => void; onGoOn: () => void }) {
  const router = useRouter();
  return (
    <main className={PAGE} data-signed-out-message>
      <p role="alert" className={TITLE}>You were signed out. Sign in to go on.</p>
      <div data-look-actions="" style={{ flexWrap: "wrap" }}>
        <button
          type="button"
          className={MAIN}
          data-look-action="main"
          onClick={() => {
            onSignIn(window.location.pathname + window.location.search + window.location.hash);
            router.push("/login");
          }}
        >
          Sign in
        </button>
        <button type="button" className={SECOND} data-look-action="second" onClick={onGoOn}>
          Go on without signing in
        </button>
      </div>
    </main>
  );
}

/** The question about what a guest left on this device, for one sign-in. */
interface Question {
  installed?: "automatic" | "settings";
  what: GuestClaim;
  /** The address of the account that is asked for. */
  email: string | null;
  /** Answered, and not done yet. */
  busy: boolean;
  /** The move failed. `begun`: half way, so it can only be finished. */
  failed: boolean;
  begun: boolean;
  /** The first call counts. */
  answer: (yes: boolean) => void;
}

const QUESTION = {
  progress: {
    title: "Move this device’s progress to your account?",
    why: "You learned on this device before you signed in.",
    later: "If you leave it here, you can still move it later in Settings.",
    yes: "Move it to my account",
    no: "Leave it here",
  },
  saved: {
    title: "Move what you saved on this device to your account?",
    why: "You saved it on this device before you signed in.",
    later: null,
    yes: "Move it to my account",
    no: "Leave it here",
  },
} as const;

/** In place of the page. Only its two buttons answer: Escape, Back, a reload and closing the app don't. */
export function GuestProgressQuestion({ what, email, busy, failed, begun, answer, installed }: Question) {
  const copy = QUESTION[what];
  const inline = installed === "settings";
  const Frame = inline ? "div" : "main";
  const Heading = inline ? "h3" : "h1";
  const title = useRef<HTMLHeadingElement>(null);
  // Not on a button: an Enter pressed just before then decides nothing.
  useEffect(() => { title.current?.focus(); }, []);
  return (
    <Frame className={inline ? "flex flex-col gap-3" : PAGE} data-guest-question={what}>
      {inline && <p>{what === "progress" ? "Progress on this device isn’t in your account." : "Saved items on this device aren’t in your account."}</p>}
      <Heading ref={title} tabIndex={-1} aria-describedby="guest-question-text" className={TITLE} style={{ outline: "none" }}>{copy.title}</Heading>
      <div id="guest-question-text" className="flex flex-col gap-3 text-(--color-text)">
        <p>{copy.why}{email && <> Your account: <span style={{ overflowWrap: "anywhere" }}>{email}</span></>}</p>
        {installed && <p>Only move progress if you recognise this address and it’s all yours.</p>}
        {copy.later && <p>{copy.later}</p>}
      </div>
      {failed && <p role="alert" className="font-semibold text-(--color-text)">{installed ? message(begun ? "move-failed" : "storage") : "Could not save. Try again."}</p>}
      <div data-look-actions="" style={{ flexWrap: "wrap" }}>
        <button type="button" className={MAIN} data-look-action="main" disabled={busy} onClick={() => answer(true)}>{installed && begun ? "Try again" : copy.yes}</button>
        <button type="button" className={SECOND} data-look-action="second" disabled={busy || begun} onClick={() => answer(false)}>{copy.no}</button>
      </div>
    </Frame>
  );
}

/** The login page leads Home. From there this goes on to the page the person was on, once an account is ready. */
export function ReturnAfterSignIn({ to, access, onDone }: { to: string; access: AccountLocalAccess; onDone: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    if (!access.namespaceReady || isLogin(pathname)) return;
    const there = plainPath(pathname) === plainPath(to);
    if (access.accountId !== ANONYMOUS_ACCOUNT_ID) {
      onDone();
      if (!there) router.replace(to);
    } else if (!there) onDone();
  }, [access, onDone, pathname, router, to]);
  return null;
}

export type AccountLocalAccess = {
  isCurrent?: () => boolean;
  onInvalidate?: (fn:()=>void) => ()=>void;
  status: "pending" | "authorized" | "signedOut" | "failed";
  accountId: string | null;
  /** Changes before an auth transition and again after its namespace is ready. */
  generation: number;
  /** True only after transitionAccountLocalState has completed for accountId. */
  namespaceReady: boolean;
  publicGrammarReference?: boolean;
};

const AccountLocalAccessContext = createContext<AccountLocalAccess | null>(null);
const DEFAULT_LOCAL_ACCESS: AccountLocalAccess = Object.freeze({
  status: "authorized",
  accountId: ANONYMOUS_ACCOUNT_ID,
  generation: 0,
  namespaceReady: true,
});

/**
 * The public Reader shelf can paint its catalogue while account state boots.
 * Private/local children must still wait for both this verified namespace and
 * their own authoritative API response (the shelf combines both signals).
 */
export function useAccountLocalAccess(): AccountLocalAccess {
  return useContext(AccountLocalAccessContext) ?? DEFAULT_LOCAL_ACCESS;
}

/**
 * Prevents any account-owned UI from rendering across an auth transition.
 * The keyed subtree remount is the re-render boundary; SyncBoot lives inside
 * it, so network sync starts only after the local namespace is established.
 */
export function AccountLocalStateBoundary({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  if (personalPort()) return <OwnAccountBoundary>{children}</OwnAccountBoundary>;
  if (isInstalled()) return <InstalledAccountBoundary>{children}</InstalledAccountBoundary>;
  const website = WebsiteAccountBoundary({ children });
  // The same static HTML ships with and without a native bridge. Give React
  // a boundary it can replace before hydrating the guest tree in the shell.
  return process.env.NEXT_PUBLIC_POLKU_STATIC_EXPORT === "1" &&
    process.env.NEXT_PUBLIC_POLKU_PRODUCT === "omalang" && !process.env.NEXT_PUBLIC_SUPABASE_URL
    ? <Suspense fallback={null}>{website}</Suspense> : website;
}

function WebsiteAccountBoundary({ children }: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname();
  const guestMode = guestAccessEnabled();
  // Every product renders legal documents in the first HTML.
  const publicDocument = isLegalDocumentPath(pathname) ||
    (guestMode && (pathname === "/reader/library" || pathname === "/reader"));
  const configured = accountsConfigured();
  const [boundary, setAccess] = useState<AccountLocalAccess>(() => ({
    status: configured ? "pending" : "authorized",
    accountId: configured ? null : ANONYMOUS_ACCOUNT_ID,
    generation: 0,
    namespaceReady: !configured,
  }));
  // Gate the first client render so no child can start sync during a reset.
  const [resuming, setResuming] = useState(() => {
    // And no child is drawn with what YKIPolku's old course left in this browser.
    forgetOldCourseNotes();
    return typeof window !== "undefined" && startFreshOwed();
  });
  // The session ended and nobody here asked for it.
  const [signedOut, setSignedOut] = useState(false);
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  /** The question nobody has answered yet. */
  const asking = useRef<{ accountId: string; settle: (answer: ClaimAnswer) => void } | null>(null);
  function ask(accountId: string, shown: Omit<Question, "busy" | "answer">): Promise<ClaimAnswer> {
    return new Promise((resolve) => {
      const mine = { accountId, settle: (answer: ClaimAnswer) => {
        if (asking.current !== mine) return;
        asking.current = null;
        setQuestion(answer === null ? null : { ...asked, busy: true });
        resolve(answer);
      } };
      const asked: Question = { ...shown, busy: false, answer: mine.settle };
      asking.current = mine;
      setQuestion(asked);
    });
  }
  /** Unanswered, it leaves nothing behind. Answered, the page it stands on goes. */
  function withdrawQuestion(): void {
    asking.current?.settle(null);
    setQuestion(null);
  }
  /** The session this tab last used. Kept after its end, to tell whose end it was. */
  const sessionId = useRef<string | null>(null);
  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [owed, setOwed] = useState<{ at: string; ask: () => void } | null>(null);
  const onPage = useRef(pathname);
  useBrowserLayoutEffect(() => {
    // A trip to grammar and back is still the same lesson, even if the read ends there.
    if (!isGrammarReferencePath(pathname)) onPage.current = pathname;
  }, [pathname]);
  const told = useRef(false);
  const freshStart = useRef(false);
  /** The end of a session that nobody here asked for, as far as this tab knows. `closed`: over, by a choice or a sign-in. */
  const ended = useRef<UnaskedEnd | null>(null);
  function tellSignedOut(on: boolean): void {
    if (on === told.current) return;
    told.current = on;
    setSignedOut(on);
    if (on) markSyncSignInNeeded();
  }
  /**
   * Takes that end back, waits a moment for a sign-out that was begun, or says it. The same whether the end has just come,
   * another tab has said something, or the app has been opened again.
   */
  function settleEnd(): void {
    clearTimeout(waiting.current);
    const end = ended.current, written = unaskedEnd();
    if (end === null || storedSessionAccountId() !== null || freshStart.current || startFreshOwed()) return;
    const own = ownSignOutOf(end.session);
    if (own === "yes") {
      ended.current = null;
      setSignedOutUnasked(false);
      tellSignedOut(false);
      clearSyncSignInNeeded();
    } else if (written?.closed && written.session === end.session) {
      // Chosen in another tab, or before this one was loaded again. Its word may still be on the way.
      ended.current = written;
      goneOn();
    } else if (end.closed) {
      // Written down once more in the same moment, by a tab that didn't know.
      if (written?.session === end.session) setSignedOutUnasked(end);
    } else if (!told.current) {
      const waits = own === "begun" && !end.sure;
      // Written down before the wait: the app can be loaded again meanwhile.
      setSignedOutUnasked({ session: end.session, sure: !waits });
      if (waits) waiting.current = setTimeout(() => { ended.current = { ...end, sure: true }; settleEnd(); }, OWN_SIGN_OUT_WAIT_MS);
      else tellSignedOut(true);
    }
  }
  /** The person goes on without signing in: no message, and no way back for after the sign-in. */
  function goneOn(): void {
    clearTimeout(waiting.current);
    tellSignedOut(false);
    keepReturn(null);
    setReturnTo(null);
  }
  /** The end of this very session is over in this tab. A tab that was asleep can still bring it up. */
  const closedAlready = (session: string | null) => ended.current?.closed === true && session === ended.current.session;
  // Before the guest fast path below reads the note, so that none can appear unseen in between.
  useBrowserLayoutEffect(() => {
    const onStorage = (event: StorageEvent) => {
      const end = configured ? unaskedEndFrom(event) : undefined;
      if (event.key === START_FRESH_MARKER_KEY && event.newValue !== null) {
        freshStart.current = true;
        setOwed(null);
        withdrawQuestion();
        setResuming(true);
      }
      // Somebody signed in in another tab, or a sign-out was the reason. That is no choice: the way back stays.
      else if (end === null) {
        clearTimeout(waiting.current);
        if (ended.current) ended.current = { ...ended.current, closed: true };
        tellSignedOut(false);
      }
      // The person has chosen in another tab. With somebody signed in by now it is about nothing here.
      else if (end?.closed) {
        if (storedSessionAccountId() === null) {
          ended.current = end;
          goneOn();
        }
      }
      // Another tab has seen it.
      else if (end !== undefined) {
        if (!closedAlready(end.session)) ended.current = end;
        settleEnd();
      }
      // Left here in another tab: that is the answer in this one too. (After a yes there, the note below reloads this one.)
      else if (asking.current && event.newValue !== null && event.key === anonymousClaimDismissedStorageKey(asking.current.accountId)) withdrawQuestion();
      // Another tab moves or deletes the guest's data. The reloaded page waits for it.
      else if (guestMoveBegun(event)) window.location.reload();
    };
    window.addEventListener("storage", onStorage);
    // With accounts off nobody signs in or out, whatever an earlier version has left here.
    if (!configured) return () => window.removeEventListener("storage", onStorage);
    ended.current = unaskedEnd();
    setReturnTo(readReturn());
    if (!hasStoredAuthSession()) settleEnd();
    // Another tab's own sign-out, should its word come after the end of the session.
    const deaf = hearOwnSignOuts(settleEnd);
    const goOn = () => {
      // Somebody is signed in by now: there is nothing to answer, and a way back is theirs.
      if (storedSessionAccountId() !== null) return tellSignedOut(false);
      const known = ended.current ?? unaskedEnd(), end = { session: known?.session ?? null, sure: true, closed: true };
      setSignedOutUnasked(end);
      if (known) ended.current = end;
      // Nothing to keep, but another tab may still have a way back.
      else setSignedOutUnasked(false);
      goneOn();
    };
    goingOn.add(goOn);
    return () => {
      window.removeEventListener("storage", onStorage);
      deaf();
      goingOn.delete(goOn);
    };
    // Mount only: everything it uses is a ref or a setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const accessRef = useRef(boundary);
  const invalidations = useRef(new Set<()=>void>());
  const access = useMemo(() => ({
    ...boundary, onInvalidate(fn:()=>void) {
      invalidations.current.add(fn);
      return ()=>{invalidations.current.delete(fn);};
    }, isCurrent: () => accessRef.current === boundary,
  }), [boundary]);
  const requestId = useRef(0);
  /** The sign-in that is being opened. */
  const transitionTarget = useRef<StoredSignIn | null>(null);

  function publish(next: AccountLocalAccess): void {
    accessRef.current = next;
    invalidations.current.forEach(fn=>fn());
    setAccess(next);
  }

  // Guest fast path: with no stored sign-in and a device
  // namespace that is already anonymous, the boot transition would change
  // nothing (anonymous -> anonymous only clears empty caches), so the app
  // renders before paint instead of waiting for the Supabase client and its
  // session read. The verified path below still runs and takes over if a
  // session appears; a stored sign-in or another active namespace keeps the
  // verified path from the start, and so does a claim or guest reset that broke
  // off: the transition finishes it first.
  useBrowserLayoutEffect(() => {
    if (!configured || accessRef.current.namespaceReady || startFreshOwed()) return;
    if (hasStoredAuthSession() || getActiveAccountId() !== ANONYMOUS_ACCOUNT_ID || guestMoveOwed()) return;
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
    if (!configured || startFreshOwed()) return;
    let mounted = true;
    let unasked: StoredSignIn | null = null;
    let late: { email: string | null } | null = null;
    let retryOfferFor: string | null = null;

    /** From here on nothing is open, and `target` is what will be. Returns the number of this turn. */
    function close(target: StoredSignIn | null): number {
      const id = ++requestId.current;
      transitionTarget.current = target;
      clearTimeout(lookWait);
      looking = false;
      unasked = null;
      late = null;
      retryOfferFor = null;
      setOwed(null);
      // A question belongs to one sign-in, and the next transition waits for this one to end.
      withdrawQuestion();
      // Invalidate the namespace before every account transition, including
      // shelf transitions. The public shell may remain visible, but no stale
      // local reader, queue, bookmark, or private API result may render.
      publish({
        status: "pending",
        accountId: null,
        generation: id,
        namespaceReady: false,
      });
      return id;
    }

    /** A late read for an account that is already open: asks at the next page change, if anything is left. */
    async function oweQuestion(accountId: string, stored: StoredSignIn | null): Promise<void> {
      if (!late) return;
      const { email } = late;
      late = null;
      const id = requestId.current;
      if (!(await guestLeftToAskAbout(accountId))) return;
      if (!mounted || id !== requestId.current) return;
      setOwed({
        at: onPage.current,
        ask: () => {
          if (!mounted || id !== requestId.current) return;
          void applyAccount(accountId, stored, { hasSession: true, email, again: true });
        },
      });
    }

    /** Nothing of `accountId` is asked, moved or opened unless the browser holds the sign-in `stored`, up to the last moment. */
    async function applyAccount(
      accountId: string,
      stored: StoredSignIn | null,
      options: { hasSession: boolean; offerClaim?: boolean; email?: string | null; slow?: boolean; again?: boolean },
    ) {
      const target = { account: accountId, session: stored?.session ?? null };
      const offer = options.offerClaim ?? options.hasSession;
      if (offer && sameSignIn(unasked, target)) {
        unasked = null;
        if (globalThis.navigator?.onLine !== false) late = { email: options.email ?? null };
      }
      const current = accessRef.current;
      // Repeated auth notifications for a ready account do not own a new
      // namespace transition. A notification for the same target while a
      // transition is in flight also must not expose an older namespace.
      if (
        !options.again &&
        current.namespaceReady &&
        current.accountId === accountId &&
        current.status !== "failed"
      ) {
        return oweQuestion(accountId, stored);
      }
      if (
        current.status === "pending" &&
        sameSignIn(transitionTarget.current, target)
      ) {
        return;
      }
      // A fresh sign-in of the same account still needs the offer when we look again.
      const offerWhenOpen = options.again || (offer && retryOfferFor === accountId);
      const id = close(target);
      if (options.slow) unasked = target;
      // Another tab may have signed out or signed in as somebody else, and its word isn't here yet.
      const isCurrent = () => mounted && id === requestId.current && sameSignIn(storedSignIn(), stored);
      const email = options.email ?? null;
      const asked = async (question: Omit<Question, "email" | "busy" | "answer">) => {
        if (!isCurrent()) return null;
        looks = 0;
        return ask(accountId, { ...question, email });
      };
      const prompt = (what: GuestClaim) => asked({ what, failed: false, begun: false });
      const askAgain = (what: GuestClaim, begun: boolean) => asked({ what, failed: true, begun });
      let failed = false, stale = false;
      try {
        await transitionAccountLocalState(accountId, {
          offerAnonymousClaim: offer,
          isCurrent,
          ...(offer && { prompt, askAgain }),
          ...(offerWhenOpen && { offerWhenOpen: true }),
        });
      } catch (error) {
        failed = true;
        stale = error instanceof SignInChanged;
      }
      if (!mounted || id !== requestId.current) return;
      transitionTarget.current = null;
      setQuestion(null);
      if (stale || !isCurrent()) lookAgain(offerWhenOpen ? accountId : null);
      else if (failed) fail(id);
      else {
        looks = 0;
        publish({
          status: options.hasSession || guestMode ? "authorized" : "signedOut",
          accountId,
          generation: id,
          namespaceReady: true,
        });
        await oweQuestion(accountId, stored);
      }
    }

    function fail(id: number): void {
      publish({
        status: "failed",
        accountId: null,
        generation: id,
        namespaceReady: false,
      });
    }

    let looks = 0;
    /** The next look is on its way: its read hasn't answered yet. */
    let looking = false;
    let lookWait: ReturnType<typeof setTimeout> | undefined;
    /** What was being opened isn't who is signed in now. Nothing was opened, and the auth client is asked who it is. */
    function lookAgain(offerFor: string | null = null): void {
      retryOfferFor = offerFor;
      looks += 1;
      looking = looks <= LOOKS;
      if (looking) {
        lookWait = setTimeout(() => {
          offlineEntered = false;
          readSession(true);
        }, LOOK_AGAIN_MS);
      } else {
        looks = 0;
        fail(requestId.current);
      }
    }

    const signInOf = (session: Session): StoredSignIn => ({ account: session.user.id, session: sessionIdOf(session.access_token) });
    /** A word can come late, to a tab that was asleep above all. It is true only if the browser still holds that sign-in. */
    const isStored = (session: Session) => sameSignIn(storedSignIn(), signInOf(session));
    /** After a word that isn't true: what is open, or being opened, stays if it is who the browser holds. If not, it is closed at once. */
    function lookIfWrong(): void {
      const stored = storedSignIn(), target = transitionTarget.current, { namespaceReady, accountId } = accessRef.current;
      const right = namespaceReady ? accountId === (stored === null ? ANONYMOUS_ACCOUNT_ID : stored.account)
        : target?.account === ANONYMOUS_ACCOUNT_ID ? stored === null
        : target !== null && sameSignIn(target, stored);
      if (right || looking) return;
      close(null);
      lookAgain();
    }

    /**
     * Without a session: `stored` is what the browser held when the auth client itself found none (an older client can have
     * left something behind). The word of an end says nothing of the kind, so somebody stored then is looked up again.
     */
    async function applySession(session: Session | null, stored: StoredSignIn | null = null) {
      if (session) {
        if (!isStored(session)) return lookIfWrong();
        rememberLastAccount(session.user.id);
        sessionId.current = sessionIdOf(session.access_token);
        clearTimeout(waiting.current);
        ended.current = null;
        forgetOldOwnSignOut(sessionId.current);
        setSignedOutUnasked(false);
        tellSignedOut(false);
      } else {
        forgetLastAccount();
      }
      if (session) await applyAccount(session.user.id, signInOf(session), { hasSession: true, email: session.user.email });
      else await applyAccount(ANONYMOUS_ACCOUNT_ID, stored, { hasSession: false });
    }

    /**
     * A session has ended. Says so, unless this browser asked for it, starts fresh, holds a newer session, or had no
     * account. Called before the last account is forgotten. A network failure never comes here: the session then stays.
     */
    function sessionEnded(): void {
      const inUse = accessRef.current.accountId ?? transitionTarget.current?.account ?? null;
      const account = inUse !== null && inUse !== ANONYMOUS_ACCOUNT_ID ? inUse : readLastAccount();
      if (account === null || storedSessionAccountId() !== null || closedAlready(sessionId.current)) return;
      ended.current = { session: sessionId.current, sure: false };
      settleEnd();
    }

    let subscription: { unsubscribe(): void } | null = null;
    let offlineEntered = false;
    let authEvents = 0;
    let sessionEvents = 0;
    const enterOffline = (slow = false) => {
      // Enter the last account without waiting for an unreachable session read.
      if (offlineEntered) return;
      const last = readLastAccount();
      // Only the account the stored session belongs to; an unreadable session enters nothing.
      const stored = storedSignIn();
      if (!last || stored?.account !== last) return;
      offlineEntered = true;
      void applyAccount(last, stored, { hasSession: true, offerClaim: false, slow }).then(() => {});
    };

    const verify = () => {
      if (!mounted) return;
      subscription = onAuthStateChange((event, session) => {
        // The session read below settles a null initial session.
        if (event === "INITIAL_SESSION" && !session && storedSessionAccountId() !== null) return;
        // It counts for nothing, so that a read under way isn't given up for it.
        if (session ? !isStored(session) : storedSessionAccountId() !== null) return lookIfWrong();
        authEvents += 1;
        if (session) sessionEvents += 1;
        else if (event === "SIGNED_OUT") sessionEnded();
        void applySession(session, event === "SIGNED_OUT" ? null : storedSignIn());
      });
      readSession(false);
    };

    /** `again`: somebody was signed in here a moment ago. */
    function readSession(again: boolean): void {
      if (globalThis.navigator?.onLine === false) {
        enterOffline();
      } else {
        bootWait = setTimeout(() => enterOffline(true), OFFLINE_BOOT_WAIT_MS);
      }
      const initialRequestId = requestId.current;
      const authEventsAtRead = authEvents;
      const sessionEventsAtRead = sessionEvents;
      const superseded = () => !mounted || authEvents !== authEventsAtRead;
      void getSession().then((session) => {
        looking = false;
        if (bootWait !== undefined) clearTimeout(bootWait);
        if (superseded()) return;
        // A subscription event may have established a newer auth target while
        // the initial session request was in flight. Never let that older read
        // restart or complete over the newer transition.
        if (requestId.current !== initialRequestId && !offlineEntered) return;
        // Signed out, and no word of it has come.
        if (again && !session) sessionEnded();
        return applySession(session, storedSignIn());
      }).catch((error) => {
        looking = false;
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
          sessionEnded();
        }
        if (superseded()) return;
        if (failure === "offline") {
          unasked = null;
          enterOffline();
        }
        if (offlineEntered) {
          // Only a rejected refresh ends an offline entry. Anything else, such as
          // the auth client failing to load, leaves the stored session in place.
          return failure === "needs-sign-in" ? applySession(null) : undefined;
        }
        if (mounted) {
          if (requestId.current !== initialRequestId) return;
          transitionTarget.current = null;
          fail(++requestId.current);
        }
      });
    }
    // A fast-path guest verifies once the browser is idle, so the auth client
    // never competes with the first content download; everyone else verifies
    // at once, before anything account-owned renders.
    const fastGuest = accessRef.current.namespaceReady && accessRef.current.accountId === ANONYMOUS_ACCOUNT_ID;
    let idle: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let bootWait: ReturnType<typeof setTimeout> | undefined;
    // A guest whose fast path had to wait for guestMoveOwed: the transition runs at once, offline too.
    const owedGuest = !fastGuest && guestMoveOwed() && !hasStoredAuthSession() && getActiveAccountId() === ANONYMOUS_ACCOUNT_ID;
    if (owedGuest) void applyAccount(ANONYMOUS_ACCOUNT_ID, null, { hasSession: false });
    if (!fastGuest && !owedGuest) verify();
    else if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(verify, { timeout: 5000 });
    else timer = setTimeout(verify, 2500);

    return () => {
      mounted = false;
      requestId.current += 1;
      clearTimeout(waiting.current);
      clearTimeout(lookWait);
      withdrawQuestion();
      subscription?.unsubscribe();
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) clearTimeout(timer);
      if (bootWait !== undefined) clearTimeout(bootWait);
    };
  }, [configured, guestMode]);

  const returned = useMemo(() => () => { keepReturn(null); setReturnTo(null); }, []);

  // Once a namespace is ready, finish a local
  // cleanup that a confirmed account deletion still owes on this device.
  useEffect(() => {
    if (!access.namespaceReady || resuming) return;
    let owed = false;
    try { owed = hasPendingLocalCleanup(window.localStorage); } catch { owed = false; }
    if (!owed) return;
    void import("@/lib/polku1136/deletionRecovery").then((m) => m.replayDeletionCleanupIfOwed()).catch(() => {});
  }, [access.namespaceReady, access.generation, resuming]);

  const due = !resuming && owed !== null && pathname !== owed.at &&
    !isLegalDocumentPath(pathname) && !isGrammarReferencePath(pathname);
  useEffect(() => {
    if (due) owed?.ask();
  }, [due]);

  if (resuming) return <StartFreshResume />;

  // Nothing of ours stands over the terms and the privacy text, nor the message over the way to sign in.
  const over = isLegalDocumentPath(pathname) ? null
    : question ? <GuestProgressQuestion {...question} />
    : due ? <BootShell pathname={pathname} />
    : signedOut && guestMode && access.namespaceReady && access.accountId === ANONYMOUS_ACCOUNT_ID && !isLogin(pathname)
      ? <SignedOutMessage
          onSignIn={(from) => { keepReturn(from); setReturnTo(from); }}
          onGoOn={goOnWithoutSignIn}
        />
      : null;
  return (
    <>
      {returnTo !== null && <ReturnAfterSignIn to={returnTo} access={access} onDone={returned} />}
      {boundaryFor(pathname, access, publicDocument, over, children)}
    </>
  );
}

/** `over` stands in place of the page; a public grammar page always shows itself. */
function boundaryFor(pathname: string, access: AccountLocalAccess, publicDocument: boolean, over: React.ReactNode, children: React.ReactNode) {
  if (!referenceBuildEnabled() || !isGrammarReferencePath(pathname)) {
    return over ?? normalBoundary(pathname, access, publicDocument, children);
  }
  return (
    <Suspense
      fallback={
        <>
          <BootShell pathname={pathname} />
          <p role="status" className="sr-only">Loading grammar…</p>
        </>
      }
    >
      <ReferenceBoundary pathname={pathname} access={access} publicDocument={publicDocument} over={over}>
        {children}
      </ReferenceBoundary>
    </Suspense>
  );
}

function ReferenceBoundary({ pathname, access, publicDocument, over, children }: {
  pathname: string;
  access: AccountLocalAccess;
  publicDocument: boolean;
  over: React.ReactNode;
  children: React.ReactNode;
}) {
  const search = useSearchParams();
  if (!isPublicGrammarReferenceLocation(pathname, search)) {
    return over ?? normalBoundary(pathname, access, publicDocument, children);
  }
  return publicChildren({ ...access, publicGrammarReference: true }, children);
}

function publicChildren(access: AccountLocalAccess, children: React.ReactNode) {
  return <AccountLocalAccessContext.Provider value={access}>
    {access.namespaceReady && access.accountId ? (
      <Fragment key={`${access.accountId}:${access.generation}`}>{children}</Fragment>
    ) : children}
  </AccountLocalAccessContext.Provider>;
}

function normalBoundary(pathname: string, access: AccountLocalAccess, publicDocument: boolean, children: React.ReactNode) {
  if (access.status === "failed" && !publicDocument) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6 text-sm font-semibold">
        Could not open this account&apos;s local progress. Reload and try again.
      </main>
    );
  }
  if (publicDocument) return publicChildren(access, children);
  if (!access.namespaceReady || access.accountId === null) return <BootShell pathname={pathname} />;
  return publicChildren(access, children);
}

type Pending = Extract<State, { phase: "pending" }>;
const visible = () => document.visibilityState === "visible";
// Even if a consuming reply AND its status read are lost, this document
// cannot spend the same confirmation twice (including after a remount).
const attemptedClaims = new Set<string>();

function watchApproval(initial: Pending, started: number | null, show: (view: Approval) => void) {
  const { generation } = initial;
  let latest = initial;
  let until = performance.now() + initial.remainingMs;
  let next = started === null ? 0 : started + 5000;
  let checking = started === null;
  let down = false;
  let stopped = false;
  let running = false;
  let again = false;
  let revision = 0;
  let probing = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const live = () => !stopped && snapshot().generation === generation && snapshot().phase === "pending";
  const cadence = () => started !== null && performance.now() - started < 120000 ? 5000 : 10000;
  function paint() {
    clearTimeout(timer);
    if (!live()) return;
    const now = performance.now();
    const left = until - now;
    const seconds = Math.ceil(left / 1000);
    const time = checking || down || !visible() || left <= 0 ? null
      : Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    show({ generation, step: latest.step, time, offline: down || latest.notice === "offline" });
    if (!visible() || down) return;
    if (running || attemptedClaims.has(generation)) {
      if (time) timer = setTimeout(paint, left - (seconds - 1) * 1000);
      return;
    }
    const tick = time === null ? Infinity : left - (seconds - 1) * 1000;
    timer = setTimeout(() => {
      if (!live() || !visible()) return;
      if (!checking && performance.now() >= until) return cue();
      if (performance.now() >= next) void probe();
      else paint();
    }, Math.max(0, Math.min(tick, next - now)));
  }

  function update() {
    const state = snapshot();
    if (!live() || state.phase !== "pending" || latest === state) return;
    latest = state;
    until = performance.now() + state.remainingMs;
    paint();
  }

  async function probe() {
    if (running || !live() || !visible() || attemptedClaims.has(generation)) return;
    running = true;
    paint();
    const turn = probing = revision;
    try {
      const path = await readPath();
      if (!live() || !visible() || turn !== revision) return;
      down = path === "down";
      if (down) return;
      const reply = await call({ v: 1, action: "poll", generation, claim: false });
      if (!live() || !visible() || turn !== revision) return;
      if (!reply.ok || reply.value.phase !== "pending") {
        checking = true;
        return;
      }
      latest = reply.value;
      until = performance.now() + latest.remainingMs;
      checking = latest.remainingMs === 0;
      paint();
      if (latest.step !== "collection" || latest.notice || !visible() || !live()) return;
      attemptedClaims.add(generation);
      const result = await call({ v: 1, action: "poll", generation, claim: true });
      // Only a definitive non-consuming answer can lift the fence.
      if (result.ok || result.error === "paused" || snapshot().generation !== generation) {
        attemptedClaims.delete(generation);
      } else if (live()) checking = true;
    } catch {
      checking = true;
    } finally {
      running = false;
      if (live()) {
        next = performance.now() + cadence();
        if (again && visible() && !down) {
          again = false;
          void probe();
        }
        paint();
      }
    }
  }

  function cue() {
    if (!live()) return;
    checking = true;
    if (!visible()) {
      ++revision;
      again = false;
    } else if (running) {
      // A probe crossing a hidden interval is no longer a visible probe.
      if (probing !== revision) again = true;
    } else {
      again = false;
      void probe();
    }
    paint();
  }
  let reading = false;
  async function pathChanged() {
    if (reading || !live()) return;
    reading = true;
    const path = await readPath();
    reading = false;
    if (!live()) return;
    if (path === "down") {
      if (!down) ++revision;
      checking = down = true;
      paint();
    } else if (down) {
      down = false;
      if (running) again = true;
      else cue();
    }
  }
  const off = watchPath(() => void pathChanged());
  const unsubscribe = subscribe(update);
  document.addEventListener("visibilitychange", cue);
  window.addEventListener("focus", cue);
  window.addEventListener("omalang:native-resume", cue);
  if (started === null) cue();
  else {
    void pathChanged();
    paint();
  }
  return () => {
    stopped = true;
    clearTimeout(timer);
    off();
    unsubscribe();
    document.removeEventListener("visibilitychange", cue);
    window.removeEventListener("focus", cue);
    window.removeEventListener("omalang:native-resume", cue);
  };
}

type InstalledView = {
  access: AccountLocalAccess;
  open?: () => void;
  question?: Question;
  error?: ErrorCode;
  retry?: () => void;
  resuming?: boolean;
  controls: ConnectionControls;
};
const waitingAccess: AccountLocalAccess = { status: "pending", generation: 0, accountId: null, namespaceReady: false };
const initialView: InstalledView = {
  access: waitingAccess,
  controls: { busy: null, approval: null, notice: null, choice: null, isCurrent: () => false, run: () => {} },
};
const canMove = (state: State) => (state.phase === "connected" || state.phase === "offline") && !!state.accountHint;
const publicPath = (path: string) => isLegalDocumentPath(path) || isGrammarReferencePath(path);
const moveError = (error: unknown) => error instanceof InstalledMoveError ? error.code : "storage";

function InstalledAccountBoundary({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [view, setView] = useState(initialView);
  const [mounted, setMounted] = useState(false);
  const session = useRef<ReturnType<typeof observeInstalled> | null>(null);
  useBrowserLayoutEffect(() => {
    setMounted(true);
    const observer = observeInstalled(pathname, setView);
    session.current = observer;
    return observer.stop;
    // The next effect delivers route changes without restarting the session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useBrowserLayoutEffect(() => session.current?.navigate(pathname), [pathname]);
  // The pending render has removed the previous private tree before a
  // transition can touch a store or ask about the source namespace.
  useEffect(() => { view.open?.(); }, [view.open]);
  // The static guest subtree has no native identity. Drop its unhydrated
  // Suspense boundary on the first layout pass, before mounting any writer.
  if (!mounted) return <Suspense fallback={null}><BootShell pathname={pathname} /></Suspense>;
  const { access, question, error, retry } = view;
  if (view.resuming) return <StartFreshResume />;
  const legal = isLegalDocumentPath(pathname);
  const blocked = error && !legal ? <main className={PAGE}>
    <p role="alert">{message(error)}</p>
    <button className={MAIN} type="button" onClick={retry}>Try again</button>
  </main> : null;
  const asking = !!question && !publicPath(pathname);
  const content = boundaryFor(pathname, access, legal, blocked, children);
  return (
    <ConnectionContext.Provider value={view.controls}>
      <div hidden={asking} inert={asking} style={{ display: asking ? "none" : "contents" }}>
        {content}
      </div>
      {asking && <GuestProgressQuestion {...question} />}
    </ConnectionContext.Provider>
  );
}

function observeInstalled(pathname: string, render: (view: InstalledView) => void) {
  let view: InstalledView = { ...initialView, controls: { ...initialView.controls, run } };
  let alive = true;
  let booted = false;
  let generation = 0;
  let target: string | null = null;
  let last: State | null = null;
  let started: number | null = null;
  let invalidations = new Set<() => void>();
  let stopWatching: (() => void) | undefined;
  let stopCourse: (() => void) | undefined;
  let cancelQuestion: (() => void) | undefined;
  let selection = 0;
  let offering = false;
  let actionId = 0;
  let page = pathname;
  let lastActivity = pathname;
  let lastVisibility = -Infinity;

  function publish(patch: Partial<InstalledView>) {
    if (!alive) return;
    view = { ...view, ...patch };
    render(view);
  }
  function controls(patch: Partial<ConnectionControls>) {
    publish({ controls: { ...view.controls, ...patch } });
  }
  function discardChoice() {
    ++selection;
    cancelQuestion?.();
    publish({ question: undefined, controls: { ...view.controls, choice: null } });
  }
  function close() {
    ++generation;
    ++actionId;
    target = null;
    last = null;
    offering = false;
    stopWatching?.();
    stopCourse?.();
    discardChoice();
    const previous = invalidations;
    invalidations = new Set();
    previous.forEach(fn => fn());
    publish({ ...initialView, access: { ...waitingAccess, generation }, open: undefined,
      retry: undefined, error: undefined, controls: { ...initialView.controls, run } });
  }
  function block(error: ErrorCode, retry = boot) {
    booted = false;
    close();
    publish({ error, retry: () => {
      if (!alive || !view.error) return;
      publish({ retry: undefined, error: undefined });
      void retry();
    } });
  }

  async function boot() {
    if (startFreshOwed()) return resumeWipe();
    const id = generation;
    const result = await call({ v: 1, action: "status" });
    if (!alive || generation !== id) return;
    if (!result.ok) return block(result.error === "busy" ? "busy" : "storage");
    booted = true;
    changed();
  }
  function resumeWipe() {
    booted = false;
    close();
    publish({ resuming: true });
  }
  function authorized(owner: Bound) {
    const state = snapshot();
    return alive && booted && current(owner) && (state.phase === "connected" || state.phase === "offline");
  }
  function ready(owner: Bound) {
    return authorized(owner) && view.access.accountId === owner.account && !!view.access.isCurrent?.();
  }
  function admitLocal() {
    if (view.access.isCurrent?.() && target !== ANONYMOUS_ACCOUNT_ID && !accountCourseKnown()) {
      admitAccountCourse(accountChanges());
    }
  }

  // Local lifetime is independent of the bridge generation. A fresh grant,
  // withdrawal or changed mask invalidates consent, never a lesson.
  function changed() {
    if (!alive || !booted) return;
    const state = snapshot();
    if (state.notice === "busy" && !view.access.namespaceReady) return block("busy");
    const account = state.account ?? ANONYMOUS_ACCOUNT_ID;
    if (target !== account) {
      close();
      target = account;
      last = state;
      const id = generation;
      publish({ open: () => void open(account, id) });
      return;
    }
    const before = last;
    last = state;
    const replaced = before?.generation !== state.generation || before.device !== state.device;
    const maskChanged = before?.accountHint !== state.accountHint;
    if (before?.notice !== state.notice && view.controls.notice === "offline") controls({ notice: null });
    if (replaced || maskChanged) {
      discardChoice();
      controls({ notice: null });
    }
    if (replaced) {
      ++actionId;
      controls({ busy: null, approval: null });
    }
    if (!view.access.namespaceReady) return;
    if (state.phase !== "connected" || state.notice === "paused") admitLocal();
    if (replaced) watch(state);
    if (replaced || maskChanged) void scan();
  }

  function watch(state: State) {
    stopWatching?.();
    stopWatching = undefined;
    if (state.phase === "pending") {
      stopWatching = watchApproval(state, started, approval => controls({ approval }));
      started = null;
      return;
    }
    const owner = bound();
    if (!owner || !authorized(owner)) return;
    let active = true;
    let reading = false;
    async function checkPath() {
      if (reading) return;
      reading = true;
      const path = await readPath();
      reading = false;
      if (!active || !owner || !ready(owner) || path !== "down") return;
      admitLocal();
      // The native snapshot, never the path itself, reports the phase.
      if (snapshot().phase === "connected") await refresh().catch(() => {});
    }
    const off = watchPath(() => void checkPath());
    stopWatching = () => { active = false; off(); };
    void checkPath();
  }

  function questions(owner: Bound, stillHere: () => boolean) {
    const hint = snapshot().accountHint;
    const pin = selection;
    const valid = () => pin === selection && stillHere() && authorized(owner) && !!hint && snapshot().accountHint === hint;
    let accepted = false;
    function ask(what: GuestClaim, failed: boolean, begun: boolean): Promise<ClaimAnswer> {
      if (!valid() || publicPath(page)) return Promise.resolve(null);
      return new Promise(resolve => {
        let settled = false;
        let answering = false;
        function settle(answer: ClaimAnswer) {
          if (settled) return;
          settled = true;
          cancelQuestion = undefined;
          accepted = answer === true;
          if (answer === null) publish({ question: undefined });
          resolve(answer);
        }
        const question: Question = {
          installed: "automatic", what, email: hint, busy: false, failed, begun,
          answer(yes) {
            if (answering || settled || (begun && !yes)) return;
            if (!valid()) return settle(null);
            answering = true;
            publish({ question: { ...question, busy: true } });
            void refresh().then(() => settle(valid() ? yes : null), () => {
              if (valid()) controls({ notice: "storage" });
              settle(null);
            });
          },
        };
        cancelQuestion = () => settle(null);
        publish({ question });
      });
    }
    return {
      prompt: (what: GuestClaim) => ask(what, false, false),
      askAgain: (what: GuestClaim, begun: boolean) => ask(what, true, begun),
      valid, moved: () => accepted,
    };
  }

  async function open(account: string, id: number, recovering = false): Promise<void> {
    const same = () => alive && booted && generation === id && target === account &&
      (snapshot().account ?? ANONYMOUS_ACCOUNT_ID) === account;
    if (!same()) return;
    const source = getActiveAccountId();
    const openingGeneration = snapshot().generation;
    const owner = bound();
    const ask = !recovering && owner && canMove(snapshot()) && !publicPath(page)
      ? questions(owner, () => same() && getActiveAccountId() === source) : null;
    try {
      // Piece 6 checks the target's actual selected IDs inside transition.
      // Before the switch status can only describe the source or a journal.
      const status = ask ? await installedMoveStatus() : "none";
      if (!same()) return;
      const offer = !!ask && ask.valid() && (status === "none" || status === "progress" || status === "saved");
      await transitionAccountLocalState(account, {
        isCurrent: same, offerAnonymousClaim: offer, offerWhenOpen: offer,
        ...(offer && { prompt: ask.prompt, askAgain: ask.askAgain }),
      });
    } catch (error) {
      if (!same()) return;
      const code = moveError(error);
      if (guestMoveOwed()) return block("move-failed");
      // Piece 6 fences a transition in flight by native generation as well.
      // A replacement while opening or changed set needs a fresh read.
      if (!recovering && ((code === "changed" && (snapshot().generation !== openingGeneration || ask)) ||
          (ask && code === "unfinished"))) {
        // Re-open without reusing the withdrawn answer. The first Settings
        // scan after recovery obtains a wholly new selection.
        return open(account, id, true);
      }
      return block(code);
    }
    if (!same()) return;
    if (getActiveAccountId() !== account) return block("storage");
    const listeners = invalidations;
    const change = accountChanges();
    const access: AccountLocalAccess = {
      accountId: account, namespaceReady: true, generation: id, status: "authorized",
      isCurrent: () => same() && getActiveAccountId() === account && accountChanges() === change,
      onInvalidate(fn) {
        listeners.add(fn);
        return () => { listeners.delete(fn); };
      },
    };
    const state = snapshot();
    if (account !== ANONYMOUS_ACCOUNT_ID) {
      const admit = () => {
        if (access.isCurrent?.() && !accountCourseKnown()) admitAccountCourse(change);
      };
      // With no backend pull() resolves without publishing a failure.
      if (state.phase !== "connected" || state.notice === "paused" || !syncBackendAvailable()) admit();
      stopCourse = subscribeSyncStatus(({ status }) => {
        if (status === "error" || status === "paused" || status === "offline" || status === "off") admit();
      });
    }
    publish({ access, open: undefined, question: undefined,
      controls: { ...view.controls, isCurrent: access.isCurrent! } });
    watch(state);
    void scan();
  }

  function moveFailure(code: InstalledMoveError["code"]) {
    if (code === "move-failed" || guestMoveOwed()) return block("move-failed");
    controls({ notice: code, choice: null });
    if (code === "changed") void scan();
  }

  // installedMoveStatus pins the record IDs for Settings. Retire the button
  // synchronously BEFORE asking piece 6 to replace that in-memory selection.
  async function scan(automatic = false) {
    const owner = bound();
    const hint = snapshot().accountHint;
    if (!owner || !ready(owner) || !hint || offering || view.controls.busy === "move") return;
    const local = view.access;
    const pin = ++selection;
    const valid = () => selection === pin && ready(owner) && snapshot().accountHint === hint;
    // The grant may disappear after the durable move note was written.
    // Recovery belongs to the local namespace even when consent is stale.
    const needsRecovery = () => local.isCurrent?.() && guestMoveOwed();
    controls({ choice: null });
    try {
      const what = await installedMoveStatus();
      if (!valid()) return;
      if (what === "none") {
        if (view.controls.notice === "busy" || view.controls.notice === "unfinished") controls({ notice: null });
        return;
      }
      if (what !== "progress" && what !== "saved") return moveFailure(what);
      if (automatic && !publicPath(page)) {
        const ask = questions(owner, valid);
        offering = true;
        const id = generation;
        try {
          await offerInstalledGuest(owner.account, { isCurrent: ask.valid, prompt: ask.prompt, askAgain: ask.askAgain });
          if (ask.moved() && ask.valid()) void fullSync();
        } finally {
          if (alive && id === generation) {
            offering = false;
            publish({ question: undefined });
            if (!valid()) void scan();
          }
        }
        if (!valid()) return;
        return scan();
      }
      const choice: Question = {
        what, installed: "settings", email: hint, busy: false, failed: false, begun: false,
        answer(yes) {
          if (!valid() || view.controls.busy) return;
          if (!yes) {
            ++selection;
            controls({ choice: null });
            return;
          }
          controls({ busy: "move", notice: null, choice: { valid, content: <GuestProgressQuestion {...choice} busy /> } });
          void move();
        },
      };
      async function move() {
        const id = ++actionId;
        let failure: InstalledMoveError["code"] | undefined;
        try {
          await refresh();
          if (!valid()) return;
          await moveInstalledGuest(owner!.account, valid);
          if (valid()) void fullSync();
        } catch (error) {
          failure = moveError(error);
        } finally {
          if (failure && needsRecovery()) block("move-failed");
          else if (alive && id === actionId) {
            controls({ busy: null, choice: null });
            if (failure && valid()) moveFailure(failure);
            else void scan();
          }
        }
      }
      controls({ choice: { valid, content: <GuestProgressQuestion {...choice} /> } });
    } catch (error) {
      if (needsRecovery()) block("move-failed");
      else if (valid()) moveFailure(moveError(error));
    }
  }

  async function signOut(generation: string): Promise<void> {
    if (!alive) return;
    if (snapshot().generation !== generation) return boot();
    booted = false;
    close();
    const reply = await call({ v: 1, action: "signOut", generation });
    if (!alive) return;
    if (!reply.ok) return block("storage", () => signOut(generation));
    booted = true;
    changed();
  }

  async function retryCancel(generation: string): Promise<void> {
    if (!alive) return;
    if (snapshot().generation !== generation) return boot();
    const reply = await call({ v: 1, action: "cancel", generation });
    if (!alive) return;
    if (!reply.ok) return block("storage", () => retryCancel(generation));
    booted = true;
    changed();
  }

  async function run(action: SettingsAction, shown: State) {
    if (!alive || !view.access.isCurrent?.() || snapshot() !== shown) return;
    if (action === "signOut" && view.controls.busy !== "move") return signOut(shown.generation);
    if (view.controls.busy) return;
    const id = ++actionId;
    const { generation } = shown;
    const owner = bound();
    controls({ busy: action, notice: null });
    try {
      if (action === "start" || action === "resume" || action === "sync") {
        const path = await readPath();
        if (!alive || actionId !== id || !view.access.isCurrent?.()) return;
        if (path === "down") {
          controls({ notice: "offline" });
          return;
        }
      }
      if (action === "unlock") {
        await refresh();
      } else if (action === "start" || action === "cancel") {
        if (action === "start") started = performance.now();
        else stopWatching?.();
        const result = await call({ v: 1, action, generation });
        if (!result.ok && alive && actionId === id) {
          started = null;
          if (action === "cancel") return block("storage", () => retryCancel(generation));
          controls({ notice: result.error });
        }
      } else if (owner && ready(owner)) {
        if (action === "resume") {
          const result = await call({ v: 1, action, ...owner });
          if (!ready(owner)) return;
          if (!result.ok) {
            controls({ notice: result.error });
            return;
          }
          void scan();
        }
        if (ready(owner)) await fullSync();
      }
    } catch {
      if (alive && id === actionId) controls({ notice: "storage" });
    } finally {
      if (alive && id === actionId) controls({ busy: null });
    }
  }

  function onStorage(event: StorageEvent) {
    if (event.key === START_FRESH_MARKER_KEY && event.newValue !== null) return resumeWipe();
    if (guestMoveBegun(event)) return block("move-failed");
    void scan();
  }
  function onVisibility() {
    if (!visible()) return;
    // Piece 1 already asks for status on visibilitychange.
    lastVisibility = performance.now();
    void scan();
  }
  function onResume() {
    if (!visible() || !booted || snapshot().phase === "locked" || snapshot().phase === "pending") return;
    queueMicrotask(() => {
      if (!alive || !booted || performance.now() - lastVisibility < 100) return;
      lastVisibility = performance.now();
      void refresh().then(() => scan(), () => {});
    });
  }
  const unsubscribe = subscribe(changed);
  const offWrite = subscribeDerivationRevision(() => { void scan(); });
  window.addEventListener("storage", onStorage);
  window.addEventListener("omalang:native-resume", onResume);
  document.addEventListener("visibilitychange", onVisibility);
  // Strict Mode can dispose the first subscriber in this same commit.
  queueMicrotask(() => { if (alive && !view.resuming) void boot(); });
  return {
    navigate(path: string) {
      if (page === path) return;
      page = path;
      if (publicPath(path) || lastActivity === path) return;
      lastActivity = path;
      void scan(true);
    },
    stop() {
      alive = false;
      close();
      unsubscribe();
      offWrite();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("omalang:native-resume", onResume);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}

type MoveStatus = Awaited<ReturnType<typeof installedMoveStatus>>;
export const OwnAccountContext = createContext<{
  state: OwnState;
  moveStatus: MoveStatus;
  move: () => Promise<void>;
} | null>(null);

type OwnView = {
  access: AccountLocalAccess;
  open?: () => void;
  controls?: React.ContextType<typeof OwnAccountContext>;
  question?: Question;
  error?: string;
  resuming?: boolean;
};

function OwnAccountBoundary({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [view, setView] = useState<OwnView>({ access: waitingAccess });
  const observer = useRef<ReturnType<typeof observeOwn> | null>(null);
  useBrowserLayoutEffect(() => {
    const current = observeOwn(path, setView);
    observer.current = current;
    return current.stop;
    // Keep the mounted lesson through navigation and remote renewals.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useBrowserLayoutEffect(() => observer.current?.navigate(path), [path]);
  useEffect(() => { view.open?.(); }, [view.open]);
  if (view.resuming) return <StartFreshResume />;
  const { access, question, error, controls } = view;
  if (!observer.current) return <Suspense fallback={null}><BootShell pathname={path} /></Suspense>;
  const blocked = error && !isLegalDocumentPath(path) ? <main className={PAGE}>
    <p role="alert">{error}</p>
    <button className={MAIN} type="button" onClick={() => observer.current?.boot(true)}>Try again</button>
  </main> : null;
  const asking = !!question && !publicPath(path);
  return <OwnAccountContext.Provider value={controls ?? null}>
    <div hidden={asking} inert={asking} style={{ display: asking ? "none" : "contents" }}>
      {boundaryFor(path, access, isLegalDocumentPath(path), blocked, children)}
    </div>
    {asking && <GuestProgressQuestion {...question} />}
  </OwnAccountContext.Provider>;
}

function observeOwn(path: string, render: (view: OwnView) => void) {
  const port = personalPort()!;
  let alive = true;
  let booted = false;
  let generation = 0;
  let target: string | null = null;
  let view: OwnView = { access: waitingAccess };
  let last: OwnState | null = null;
  let cancel: (() => void) | undefined;
  let scanId = 0;
  let moving = false;
  const listeners = new Set<() => void>();

  function publish(patch: Partial<OwnView>) {
    if (alive) render(view = { ...view, ...patch });
  }
  function close(error?: string, resuming = false) {
    ++generation;
    ++scanId;
    target = null;
    last = null;
    moving = false;
    cancel?.();
    const before = [...listeners];
    listeners.clear();
    view = { access: { ...waitingAccess, generation }, error, resuming };
    if (alive) render(view);
    before.forEach(fn => fn());
  }
  function block(error: string) {
    booted = false;
    close(error);
  }
  function changed() {
    if (!alive) return;
    if (view.resuming) {
      if (ownGate() === "denial") block("Could not sign out. Try again.");
      return;
    }
    const state = ownSnapshot();
    if (!state) {
      const gate = ownGate();
      close(gate === "denial" ? "Could not sign out. Try again." :
        gate === "storage" ? message("storage") : undefined);
      return;
    }
    if (!booted) return;
    const account = state.owner?.account ?? ANONYMOUS_ACCOUNT_ID;
    if (target !== account) {
      close();
      last = state;
      target = account;
      const id = generation;
      publish({ open: () => void open(account, id) });
    } else if (last !== state) {
      last = state;
      cancel?.();
      if (view.access.isCurrent?.()) void scan();
    }
  }
  async function boot(retry = false) {
    if (!alive) return;
    booted = false;
    close();
    const denied = ownGate() === "denial";
    if (denied && !retry) return block("Could not sign out. Try again.");
    try {
      if (denied) await signOutOwn();
      else if (!startFreshOwed()) await ownStatus();
    } catch {
      if (!alive) return;
    }
    if (!alive || view.resuming) return;
    if (ownGate() === "denial") return block("Could not sign out. Try again.");
    if (startFreshOwed()) return close(undefined, true);
    booted = true;
    changed();
  }

  function questions(shown: OwnState, current: () => boolean) {
    const valid = () => current() && ownSnapshot() === shown && !!shown.hint && !publicPath(path);
    function ask(what: GuestClaim, failed: boolean, begun: boolean): Promise<ClaimAnswer> {
      if (!valid()) return Promise.resolve(null);
      return new Promise(resolve => {
        let settled = false;
        function settle(answer: ClaimAnswer) {
          if (settled) return;
          settled = true;
          cancel = undefined;
          if (answer === null) publish({ question: undefined });
          resolve(answer);
        }
        const question: Question = {
          what, failed, begun, busy: false, installed: "automatic", email: shown.hint + " · " + shown.origin,
          answer(yes) {
            if (settled || question.busy || (!yes && begun)) return;
            if (!valid()) return settle(null);
            question.busy = true;
            publish({ question: { ...question } });
            void ownStatus().then(() => settle(valid() ? yes : null), () => settle(null));
          },
        };
        cancel = () => settle(null);
        publish({ question });
      });
    }
    return {
      prompt: (what: GuestClaim) => ask(what, false, false),
      askAgain: (what: GuestClaim, begun: boolean) => ask(what, true, begun),
    };
  }

  async function open(account: string, id: number, retry = false): Promise<void> {
    const same = () => alive && booted && generation === id && target === account &&
      personalPort() === port && !!ownSnapshot() && (ownSnapshot()?.owner?.account ?? ANONYMOUS_ACCOUNT_ID) === account;
    if (!same()) return;
    const state = ownSnapshot()!;
    const offer = !retry && !!state.hint && !publicPath(path);
    try {
      await transitionAccountLocalState(account, { isCurrent: same, offerAnonymousClaim: offer, offerWhenOpen: offer,
        ...(offer && questions(state, same)) });
    } catch (error) {
      if (!same()) return;
      if (guestMoveOwed()) return block(message("move-failed"));
      if (!retry && (moveError(error) === "changed" || moveError(error) === "unfinished")) return open(account, id, true);
      return block(message(moveError(error)));
    }
    if (!same()) return;
    if (getActiveAccountId() !== account) return block(message("storage"));
    const change = accountChanges();
    const access: AccountLocalAccess = {
      accountId: account, namespaceReady: true, generation: id, status: "authorized",
      isCurrent: () => same() && change === accountChanges() && getActiveAccountId() === account,
      onInvalidate(fn) {
        if (!access.isCurrent?.()) fn();
        else listeners.add(fn);
        return () => { listeners.delete(fn); };
      },
    };
    if (account !== ANONYMOUS_ACCOUNT_ID && !accountCourseKnown()) admitAccountCourse(change);
    publish({ access, open: undefined, question: undefined });
    void scan();
  }

  async function scan(automatic = false) {
    const state = ownSnapshot();
    const access = view.access;
    if (!state || !access.isCurrent?.() || moving) return;
    const id = ++scanId;
    const valid = () => id === scanId && !!access.isCurrent?.() && ownSnapshot() === state;
    const owner = state.owner;
    async function move() {
      if (!valid() || !owner || !state?.hint || moving) throw new InstalledMoveError("changed");
      moving = true;
      try {
        if (await ownStatus() !== state || !valid()) throw new InstalledMoveError("changed");
        await moveInstalledGuest(owner.account, valid);
        if (!valid()) throw new InstalledMoveError("changed");
      } catch (error) {
        if (valid() && guestMoveOwed()) block(message("move-failed"));
        throw error;
      } finally {
        if (view.access === access) { moving = false; void scan(); }
      }
    }
    const controls = { state, moveStatus: "none" as MoveStatus, move };
    publish({ controls });
    if (!owner || !state.hint) return;
    const moveStatus = await installedMoveStatus();
    if (!valid()) return;
    if (moveStatus === "move-failed") return block(message(moveStatus));
    if (automatic && !publicPath(path) && (moveStatus === "progress" || moveStatus === "saved")) {
      moving = true;
      try {
        await offerInstalledGuest(owner.account, { ...questions(state, valid), isCurrent: valid });
      } catch (error) {
        if (valid() && guestMoveOwed()) return block(message("move-failed"));
        if (valid()) publish({ controls: { ...controls, moveStatus: moveError(error) === "changed" ? "none" : "storage" } });
      } finally {
        if (view.access === access) {
          moving = false;
          publish({ question: undefined });
          void scan();
        }
      }
    } else publish({ controls: { ...controls, moveStatus } });
  }
  function resume() {
    if (booted && !view.resuming && visible() && ownGate() === "ready") void ownStatus().catch(() => {});
  }
  function storage(event: StorageEvent) {
    if (event.key === START_FRESH_MARKER_KEY && event.newValue !== null) close(undefined, true);
    else if (guestMoveBegun(event)) block(message("move-failed"));
  }
  const unmount = mountOwnBoundary({
    mask() {
      if (alive && !view.resuming) flushSync(() => close());
    },
    quiesce: quiesceSyncForAccountChange,
  });
  const off = port.subscribe(changed);
  window.addEventListener("storage", storage);
  window.addEventListener("omalang:native-resume", resume);
  document.addEventListener("visibilitychange", resume);
  queueMicrotask(() => { if (alive) void boot(); });
  return {
    boot,
    navigate(next: string) {
      if (path === next) return;
      path = next;
      cancel?.();
      if (!publicPath(next)) void scan(true);
    },
    stop() {
      alive = false;
      off();
      unmount();
      close();
      window.removeEventListener("storage", storage);
      window.removeEventListener("omalang:native-resume", resume);
      document.removeEventListener("visibilitychange", resume);
    },
  };
}
