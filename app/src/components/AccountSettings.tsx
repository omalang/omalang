"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  accountsConfigured,
  deleteOwnAccount,
  downloadAccountExport,
  exportAccountData,
  getProfile,
  getSession,
  onAuthStateChange,
  signOut,
  storedSessionAccountId,
  verifyAccountPassword,
} from "@/lib/account";
import { alphaEntry, alphaLoginStillOpen, confirmFreshAlphaLogin, leaveForAlphaLogout, oweAlphaLogout, watchAlphaLogin } from "@/lib/alphaEntry";
import { AlphaStillOpen } from "@/components/AlphaStillOpen";
import { AccountSettingsRow } from "@/components/AccountSettingsRow";
import { DeletionRecoveryPanel } from "@/components/DeletionRecoveryPanel";
import { DELETION_COPY } from "@/lib/polku1136/deletionCopy";
import {
  deletionActionFor,
  getDeletionAvailability,
  type DeletionAvailability,
} from "@/lib/polku1136/deletionRecovery";
import { guestMoveOwed, guestProgressToMove, moveGuestProgressToAccount } from "@/lib/accountLocalState";
import { isGuestProduct } from "@/lib/guestProduct";
import { PRODUCT } from "@/lib/product";
import { fullSync } from "@/lib/sync";
import { useNextBuild } from "@/hooks/useNextBuild";
import { isInstalled } from "@/lib/installedConnection";
import { InstalledConnectionSettings } from "./InstalledConnectionSettings";
import lk from "./LakelandSettings.module.css";

export function accountExitHref(productId: string): string {
  return isGuestProduct(productId) ? "/" : "/login";
}

/** The signed-in account shown in Settings, with its id. */
export async function loadVisibleAccountWithId() {
  const session = await getSession();
  if (!session?.user.email) return null;
  const profile = await getProfile(session.user.id);
  if (!profile) return null;
  return {
    id: session.user.id,
    email: session.user.email,
    username: profile.username,
    isAdmin: profile.is_admin,
  };
}

export async function loadVisibleAccount() {
  const account = await loadVisibleAccountWithId();
  if (!account) return null;
  return {
    email: account.email,
    username: account.username,
    isAdmin: account.isAdmin,
  };
}

export const SHARED_DEVICE_NOTE =
  "Progress for each account is kept separately in this browser, but it isn’t encrypted: anyone who uses this browser profile could read it. On a shared device, use your own browser profile.";

/** Guest progress left on this device, and the way to move it. Nothing without any. */
export function GuestProgressRow({ accountId, nextBuild }: { accountId: string; nextBuild: boolean }) {
  const [there, setThere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void guestProgressToMove().then((found) => {
      if (active) setThere(found);
    });
    return () => {
      active = false;
    };
  }, [accountId]);

  if (!there) return null;

  const move = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await moveGuestProgressToAccount(accountId, () => storedSessionAccountId() === accountId);
      setThere(false);
      void fullSync();
    } catch {
      // Begun and broken off: the next start finishes it before anything else.
      if (guestMoveOwed()) window.location.reload();
      else setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={nextBuild ? lk.actions : "flex flex-wrap items-center gap-2"} style={{ alignItems: "center", marginBottom: 12 }} data-guest-progress>
      <p className={nextBuild ? lk.note : "text-xs text-(--color-text-dim)"} style={{ margin: 0 }}>
        Progress on this device isn’t in your account.
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void move()}
        className={nextBuild ? lk.secondary : "min-h-11 rounded-xl border px-4 text-sm font-semibold"}
      >
        Move it to my account
      </button>
      {failed && (
        <p role="alert" className={nextBuild ? lk.accountError : "text-xs text-(--color-text-dim)"} style={{ margin: 0 }}>
          Could not complete that request. Try again.
        </p>
      )}
    </div>
  );
}

export function AccountSettings() {
  if (isInstalled()) return <InstalledConnectionSettings />;
  return WebsiteAccountSettings();
}

function WebsiteAccountSettings() {
  const router = useRouter();
  const nextBuild = useNextBuild();
  const [account, setAccount] = useState<{
    id: string;
    email: string;
    username: string;
    isAdmin: boolean;
  } | null>(null);
  // Null until the effect runs, which reads as off: no Delete action, no panel.
  const [deletion, setDeletion] = useState<DeletionAvailability | null>(null);
  const accountIdentity = useRef({ id: null as string | null, version: 0 });
  const [loginStillOpen, setLoginStillOpen] = useState(false);

  useEffect(() => {
    if (accountsConfigured()) setDeletion(getDeletionAvailability());
  }, []);

  useEffect(() => {
    const look = () => setLoginStillOpen(alphaLoginStillOpen());
    look();
    return watchAlphaLogin(look);
  }, []);

  useEffect(() => {
    if (!accountsConfigured()) return;
    let active = true;

    async function load() {
      const next = await loadVisibleAccountWithId();
      if (active) setAccount(next);
    }

    void load().catch(() => {
      if (active) setAccount(null);
    });
    const subscription = onAuthStateChange(() => {
      void load().catch(() => {
        if (active) setAccount(null);
      });
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const shownAccountId = account?.id ?? null;
  if (accountIdentity.current.id !== shownAccountId) {
    accountIdentity.current = {
      id: shownAccountId,
      version: accountIdentity.current.version + 1,
    };
  }

  const exit = () => {
    router.replace(accountExitHref(PRODUCT.id));
    router.refresh();
  };

  if (!accountsConfigured()) return null;

  // The recovery panel renders whether or not an account is
  // signed in, and always in the same position, so it does not remount (and
  // repeat its automatic check) when the account loads.
  const panel =
    deletion?.kind === "ready" ? (
      <DeletionRecoveryPanel
        recovery={deletion.recovery}
        signedInAccountId={account?.id ?? null}
        signedInEmail={account?.email ?? null}
      />
    ) : null;
  const unsupported = deletion?.kind === "unsupported";

  let section: ReactNode = null;
  if (alphaEntry() && loginStillOpen && !account) {
    section = (
      <section className={lk.section} data-alpha-still-open>
        <h2 className={lk.sectionTitle}>Account</h2>
        <AlphaStillOpen />
      </section>
    );
  }
  if (account) {
    // The old one-step delete stays only when this build
    // has no deletion capability at all. A capability that is valid but
    // unsupported here (no Web Locks) never falls back to it, and the null
    // pre-effect state shows no Delete action rather than the old path.
    const exitAfterDeletion = (deletedAccountId: string) => {
      const shown = accountIdentity.current.id;
      if (shown !== null && shown !== deletedAccountId) return;
      exit();
    };
    // The private alpha shows no username: there the address is the word to type.
    const nameToType = alphaEntry() ? account.email : account.username;
    const legacyDelete = async (confirmation: string) => {
      await deleteOwnAccount(account.id, nameToType, confirmation);
      exitAfterDeletion(account.id);
    };
    const deletionAction =
      deletion?.kind === "off"
        ? legacyDelete
        : deletionActionFor(
            deletion,
            { id: account.id, username: nameToType },
            () => exitAfterDeletion(account.id)
          );
    const onDelete =
      deletionAction === undefined
        ? undefined
        : async (confirmation: string, password: string) => {
            const version = accountIdentity.current.version;
            if (alphaEntry()) await confirmFreshAlphaLogin(account.email);
            else await verifyAccountPassword(account.email, password, account.id);
            if (accountIdentity.current.version !== version) return;
            await deletionAction(confirmation);
          };
    const onSignOut = async () => {
      await signOut();
      if (!alphaEntry()) return exit();
      // Can't be reached: this page says so, below. Another page might not load now.
      oweAlphaLogout("/login");
      await leaveForAlphaLogout();
    };
    const onExport = async () => {
      const data = await exportAccountData();
      downloadAccountExport(data, alphaEntry() ? null : account.username);
    };

    // The Lakeland look (next build): a section of the Lakeland Settings; the
    // row takes the look itself (AccountSettingsRow).
    section = nextBuild ? (
      <section className={lk.section}>
        <h2 className={lk.sectionTitle}>Account</h2>
        <AccountSettingsRow
          key={account.id}
          email={account.email}
          username={account.username}
          isAdmin={account.isAdmin}
          onSignOut={onSignOut}
          onExport={onExport}
          onDelete={onDelete}
        />
        <GuestProgressRow accountId={account.id} nextBuild={nextBuild} />
        {unsupported && (
          <p className={lk.note} data-deletion-unsupported>
            {DELETION_COPY.unsupported}
          </p>
        )}
        <p className={lk.note} data-shared-device-note>
          {SHARED_DEVICE_NOTE}
        </p>
      </section>
    ) : (
      <section className="flex flex-col gap-2">
        <h2 className="text-xs font-extrabold uppercase tracking-wide text-(--color-text-faint)">
          Account
        </h2>
        <AccountSettingsRow
          key={account.id}
          email={account.email}
          username={account.username}
          isAdmin={account.isAdmin}
          onSignOut={onSignOut}
          onExport={onExport}
          onDelete={onDelete}
        />
        <GuestProgressRow accountId={account.id} nextBuild={nextBuild} />
        {unsupported && (
          <p className="text-xs text-(--color-text-dim)" data-deletion-unsupported>
            {DELETION_COPY.unsupported}
          </p>
        )}
        {/* Local namespacing separates accounts by key prefix only; it is
            not confidentiality against someone using the same browser profile. */}
        <p className="text-xs text-(--color-text-dim)" data-shared-device-note>
          {SHARED_DEVICE_NOTE}
        </p>
      </section>
    );
  }

  return (
    <>
      {section}
      {panel}
    </>
  );
}
