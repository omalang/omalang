/**
 * Every account-deletion string lives here, plus the pure
 * panel model. The model never carries a username or email.
 */
import type { Notice, PendingState } from "./deletionFlow";
import type { RecoverySnapshot } from "./deletionRecovery";
import { PRODUCT_REGISTRY } from "../product";

export const DELETION_COPY = {
  deleteAccount: "Delete account",
  // Both apps use one account.
  // AccountSettingsRow.tsx shows this string in both looks.
  deleteWarning:
    `This permanently deletes your account and synced learning history, in both ${PRODUCT_REGISTRY.omalang.displayName} and ${PRODUCT_REGISTRY.ykipolku.displayName}.`,
  permanentlyDelete: "Permanently delete",
  deleting: "Deleting...",
  cancel: "Cancel",
  requestFailed: "Could not complete that request. Try again.",
  password: "Your password",
  wrongPassword: "That password isn’t right. Nothing was deleted.",
  // The private alpha asks for a fresh code instead of a password.
  newCode: "Get a new code",

  // New drafts. Notices describe only the current attempt.
  heading: "Account deletion",
  statusUnconfirmed:
    "We couldn't confirm whether your account was deleted. Check the status to find out.",
  statusNotStarted:
    "We have no record that this deletion started. You can try again.",
  statusInProgress:
    "Your account deletion is still in progress. Check again in a minute.",
  statusDeleted: "Your account has been deleted.",
  statusDeletedCleanupOwed:
    "Your account has been deleted. Some of its data is still on this device.",
  // The server meaning of `failed` is UNVERIFIED.
  statusFailed: "Account deletion failed. Sign in and try again.",
  statusExpired:
    "Status check expired. We can no longer check whether this deletion finished.",
  hintSignIn: "To try again, sign in to the account you were deleting.",
  offlineSubmit:
    "You're offline. No new request was sent. Connect and try again.",
  offlineCheck:
    "You're offline, so the status couldn't be checked. Connect and check again.",
  notSentStorage:
    "This device couldn't store or read the recovery key, so no new request was sent.",
  accountUnconfirmed:
    "We couldn't confirm you're still signed in to the account shown here, so no new request was sent. Reload this page and try again.",
  recordUnavailable:
    "This device couldn't read or update its deletion record. Close other tabs of this app and try again.",
  recordUnreadable:
    "This device's deletion record can't be read, so deletion can't start or be checked here. Start fresh in Settings removes it, along with everything else this app keeps on this device.",
  recordChanged:
    "This device's deletion record changed in another window, so nothing more was done here.",
  rateLimited: "Too many status checks. Try again later.",
  checkUnavailable: "Couldn't check the status right now. Try again later.",
  otherAccountPending:
    "Another account's deletion is still pending on this device, so this one can't start yet. Check its status first.",
  otherBackendRecord:
    "This device holds a deletion record from a different server, so account deletion can't start here.",
  localCleanupFailed:
    "Your account was deleted, but some of its data on this device couldn't be cleared yet. Close other tabs of this app, then choose Clear it now.",
  unsupported:
    "Account deletion isn't available in this browser. Update it or use another browser.",
  buttonCheck: "Check status",
  buttonChecking: "Checking...",
  buttonRetry: "Try again",
  buttonDismiss: "Dismiss",
  buttonClearNow: "Clear it now",
} as const;

export function newCodeFirst(address: string): string {
  return `To delete your account, log in with a new code for ${address} first. Nothing was deleted.`;
}

export type DeletionCopyKey = keyof typeof DELETION_COPY;

export type PanelAction = "check" | "retry" | "dismiss" | "clearNow";

export interface PanelModel {
  visible: boolean;
  heading: string;
  status: string | null;
  hint: string | null;
  notice: string | null;
  actions: PanelAction[];
  disabled: boolean;
}

const NOTICE_KEY: Record<Exclude<Notice, null>, DeletionCopyKey> = {
  "record-changed": "recordChanged",
  "record-unavailable": "recordUnavailable",
  "record-unreadable": "recordUnreadable",
  "local-cleanup-failed": "localCleanupFailed",
  "account-unconfirmed": "accountUnconfirmed",
  "not-sent-storage": "notSentStorage",
  "offline-submit": "offlineSubmit",
  "offline-check": "offlineCheck",
  "rate-limited": "rateLimited",
  "check-unavailable": "checkUnavailable",
  "other-account-pending": "otherAccountPending",
  "other-backend-record": "otherBackendRecord",
};

const PENDING_STATUS: Record<PendingState, DeletionCopyKey> = {
  prepared: "statusNotStarted",
  retryable: "statusNotStarted",
  sent: "statusUnconfirmed",
  "outcome-unknown": "statusUnconfirmed",
  "in-progress": "statusInProgress",
};

export function panelModel(
  snapshot: RecoverySnapshot,
  signedInAccountId: string | null
): PanelModel {
  const { view, notice, busy } = snapshot;
  let status: string | null = null;
  let hint: string | null = null;
  const actions: PanelAction[] = [];

  if (view.kind === "pending") {
    status = DELETION_COPY[PENDING_STATUS[view.state]];
    actions.push("check");
    if (view.state !== "in-progress") {
      if (
        signedInAccountId !== null &&
        view.accountId !== null &&
        signedInAccountId === view.accountId
      ) {
        actions.push("retry");
      } else {
        hint = DELETION_COPY.hintSignIn;
      }
    }
  } else if (view.kind === "final") {
    if (view.state === "deleted") {
      status = view.cleanupOwed
        ? DELETION_COPY.statusDeletedCleanupOwed
        : DELETION_COPY.statusDeleted;
    } else if (view.state === "failed") {
      status = DELETION_COPY.statusFailed;
    } else {
      status = DELETION_COPY.statusExpired;
    }
    actions.push(view.cleanupOwed ? "clearNow" : "dismiss");
  }

  return {
    visible: !(view.kind === "none" && notice === null),
    heading: DELETION_COPY.heading,
    status,
    hint,
    notice: notice === null ? null : DELETION_COPY[NOTICE_KEY[notice]],
    actions,
    disabled: busy !== null,
  };
}
