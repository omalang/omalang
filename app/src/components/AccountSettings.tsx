"use client";

import { useEffect, useState, type ReactNode } from "react";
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
} from "@/lib/account";
import { AccountSettingsRow } from "@/components/AccountSettingsRow";
import { DeletionRecoveryPanel } from "@/components/DeletionRecoveryPanel";
import { DELETION_COPY } from "@/lib/polku1136/deletionCopy";
import {
  deletionActionFor,
  getDeletionAvailability,
  type DeletionAvailability,
} from "@/lib/polku1136/deletionRecovery";
import { PRODUCT } from "@/lib/product";
import { useNextBuild } from "@/hooks/useNextBuild";
import lk from "./LakelandSettings.module.css";

export function accountExitHref(productId: string): string {
  return productId === "ykipolku" ? "/" : "/login";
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

export function AccountSettings() {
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

  useEffect(() => {
    if (accountsConfigured()) setDeletion(getDeletionAvailability());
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

  const exit = () => {
    router.replace(accountExitHref(PRODUCT.id));
    router.refresh();
  };

  if (!accountsConfigured()) return null;

  // X6e: the recovery panel renders whether or not an account is
  // signed in, and always in the same position, so it does not remount (and
  // repeat its automatic check) when the account loads.
  const panel =
    deletion?.kind === "ready" ? (
      <DeletionRecoveryPanel
        recovery={deletion.recovery}
        signedInAccountId={account?.id ?? null}
      />
    ) : null;
  const unsupported = deletion?.kind === "unsupported";

  let section: ReactNode = null;
  if (account) {
    // LN3b (Luke 11-11): the old one-step delete stays only when this build
    // has no deletion capability at all. A capability that is valid but
    // unsupported here (no Web Locks) never falls back to it, and the null
    // pre-effect state shows no Delete action rather than the old path.
    const onDelete =
      deletion?.kind === "off"
        ? async (confirmation: string) => {
            await deleteOwnAccount(account.username, confirmation);
            exit();
          }
        : deletionActionFor(
            deletion,
            { id: account.id, username: account.username },
            exit
          );
    const onSignOut = async () => {
      await signOut();
      exit();
    };
    const onExport = async () => {
      const data = await exportAccountData();
      downloadAccountExport(data, account.username);
    };

    // The Lakeland look (next build): a section of the Lakeland Settings; the
    // row takes the look itself (AccountSettingsRow).
    section = nextBuild ? (
      <section className={lk.section}>
        <h2 className={lk.sectionTitle}>Account</h2>
        <AccountSettingsRow
          email={account.email}
          username={account.username}
          isAdmin={account.isAdmin}
          onSignOut={onSignOut}
          onExport={onExport}
          onDelete={onDelete}
        />
        {unsupported && (
          <p className={lk.note} data-deletion-unsupported>
            {DELETION_COPY.unsupported}
          </p>
        )}
        {/* */}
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
          email={account.email}
          username={account.username}
          isAdmin={account.isAdmin}
          onSignOut={onSignOut}
          onExport={onExport}
          onDelete={onDelete}
        />
        {unsupported && (
          <p className="text-xs text-(--color-text-dim)" data-deletion-unsupported>
            {DELETION_COPY.unsupported}
          </p>
        )}
        {/*
         * local namespacing separates accounts by key prefix only; it is
         * not confidentiality against someone using the same browser profile.
         */}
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
