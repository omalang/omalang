import { PRODUCT } from "./product";

export const ANONYMOUS_ACCOUNT_ID = "anonymous" as const;
export type LocalAccountId = string;

const LEGACY_EVENT_DATABASE_NAME = "language-app-events";
let activeAccountId: LocalAccountId = ANONYMOUS_ACCOUNT_ID;

/**
 * Browser-state ownership classification:
 *
 * ACCOUNT (partitioned): event/relevance/progress history, device identity,
 * Supabase/GitHub sync metadata, selected course language, beginner-path
 * progress, desired retention, and already-known scheduling. These values can
 * reveal or change one learner's state and therefore follow account + product.
 *
 * DEVICE (global): theme, learn/review session sizes, review/input modes,
 * forgiving-case/show-POS controls, clock testing, and one-time UI explainers.
 * They describe how this browser should behave, not who owns learning data.
 * No persisted reader position exists yet; future reader/document state is
 * ACCOUNT data and must use accountOwnedStorageKey before shipping.
 */

export function getActiveAccountId(): LocalAccountId {
  return activeAccountId;
}

export function setActiveAccountId(accountId: LocalAccountId): void {
  activeAccountId = accountId || ANONYMOUS_ACCOUNT_ID;
}

function lastAccountStorageKey(): string {
  return `polku-last-account:${PRODUCT.id}`;
}

export function rememberLastAccount(accountId: string): void {
  if (typeof window === "undefined" || accountId === ANONYMOUS_ACCOUNT_ID) return;
  try {
    window.localStorage.setItem(lastAccountStorageKey(), accountId);
  } catch {
    // Ignore storage failures.
  }
}

export function readLastAccount(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(lastAccountStorageKey());
    return !value || value === ANONYMOUS_ACCOUNT_ID ? null : value;
  } catch {
    return null;
  }
}

export function forgetLastAccount(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(lastAccountStorageKey());
  } catch {
    // Ignore storage failures.
  }
}

function namespaceSuffix(accountId: LocalAccountId): string {
  return `${PRODUCT.id}:${encodeURIComponent(accountId)}`;
}

/** Suffix shared by every localStorage key owned by one account and product. */
export function accountOwnedStorageSuffix(
  accountId: Exclude<LocalAccountId, "anonymous">
): string {
  return `:${namespaceSuffix(accountId)}`;
}

/** Anonymous returns the exact pre-accounts key, preserving legacy data. */
export function accountOwnedStorageKey(
  baseKey: string,
  accountId: LocalAccountId = activeAccountId
): string {
  return accountId === ANONYMOUS_ACCOUNT_ID
    ? baseKey
    : `${baseKey}:${namespaceSuffix(accountId)}`;
}

/** Anonymous returns the exact pre-accounts IndexedDB database name. */
export function eventDatabaseName(
  accountId: LocalAccountId = activeAccountId
): string {
  return accountId === ANONYMOUS_ACCOUNT_ID
    ? LEGACY_EVENT_DATABASE_NAME
    : `${LEGACY_EVENT_DATABASE_NAME}:${namespaceSuffix(accountId)}`;
}

export function anonymousClaimedStorageKey(): string {
  return `polku-anonymous-events-claimed:${PRODUCT.id}`;
}

export function anonymousClaimDismissedStorageKey(accountId: string): string {
  return accountOwnedStorageKey("polku-anonymous-events-claim-dismissed", accountId);
}
