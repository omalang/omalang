import { newYkipolkuCourse } from "./newCourseData";
import { PRODUCT } from "./product";

export const ANONYMOUS_ACCOUNT_ID = "anonymous" as const;
export type LocalAccountId = string;

const LEGACY_EVENT_DATABASE_NAME = "language-app-events";
/** The event stores of YKIPolku's new course, the guest's too. Only this file knows the name. */
const NEW_COURSE_EVENT_DATABASE_PREFIX = `${LEGACY_EVENT_DATABASE_NAME}:ykipolku-2:`;
let activeAccountId: LocalAccountId = ANONYMOUS_ACCOUNT_ID;
let accountChangeCount = 0;

/**
 * Browser-state ownership classification:
 *
 * ACCOUNT (partitioned): event/relevance/progress history, device identity,
 * Supabase/GitHub sync metadata, selected course language, beginner-path
 * progress, desired retention, and already-known scheduling. Signed-in Omalang
 * learners also own learn session size and forgiving case.
 *
 * DEVICE (global): theme, review session size, review/input modes, show-POS,
 * clock testing, one-time UI explainers, and the legacy preference keys.
 * They describe how this browser should behave, not who owns learning data.
 * No persisted reader position exists yet; future reader/document state is
 * ACCOUNT data and must use accountOwnedStorageKey before shipping.
 */

export function getActiveAccountId(): LocalAccountId {
  return activeAccountId;
}

export function setActiveAccountId(accountId: LocalAccountId): void {
  const next = accountId || ANONYMOUS_ACCOUNT_ID;
  if (next !== activeAccountId) accountChangeCount += 1;
  activeAccountId = next;
}

/**
 * How often this tab's active account became another one: only for comparing with an earlier answer. The same account
 * with another number was away in between, and what was read meanwhile may be another account's.
 */
export function accountChanges(): number {
  return accountChangeCount;
}

/** Validate the spelling before URL can silently strip or reinterpret any part of it. */
export function canonicalOwnOrigin(input: string): string | null {
  if (typeof input !== "string" || input.length > 268) return null;
  const match = /^https:\/\/([a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?\/?$/i.exec(input);
  if (!match) return null;
  const host = match[1].toLowerCase();
  const labels = host.split(".");
  if (host.length > 253 || labels.length < 2 ||
      !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      Number(match[2]) > 65535) return null;
  try {
    const url = new URL(input);
    // URL also recognizes numeric and abbreviated IPv4 spellings.
    return url.hostname === host && !/^\d+$/.test(labels[labels.length - 1]) ? url.origin : null;
  } catch {
    return null;
  }
}

export function ownId(origin: string, uuid: string): string {
  if (PRODUCT.id !== "omalang" || typeof origin !== "string" || canonicalOwnOrigin(origin) !== origin ||
      typeof uuid !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(uuid)) {
    throw new Error("Invalid personal identity");
  }
  return "own:" + JSON.stringify([origin, PRODUCT.id, uuid]);
}

export function parseOwnId(id: string): [string, "omalang", string] | null {
  if (typeof id !== "string" || !id.startsWith("own:") || id.length > 340) return null;
  try {
    const parts: unknown = JSON.parse(id.slice(4));
    if (!Array.isArray(parts) || parts.length !== 3 || parts[1] !== "omalang" ||
        ownId(parts[0], parts[2]) !== id) return null;
    return [parts[0], parts[1], parts[2]];
  } catch {
    return null;
  }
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

function ordinaryEventDatabaseName(accountId: LocalAccountId): string {
  return accountId === ANONYMOUS_ACCOUNT_ID
    ? LEGACY_EVENT_DATABASE_NAME
    : `${LEGACY_EVENT_DATABASE_NAME}:${namespaceSuffix(accountId)}`;
}

/** Anonymous returns the exact pre-accounts IndexedDB database name, except with YKIPolku's new course. */
export function eventDatabaseName(
  accountId: LocalAccountId = activeAccountId
): string {
  return newYkipolkuCourse()
    ? `${NEW_COURSE_EVENT_DATABASE_PREFIX}${encodeURIComponent(accountId)}`
    : ordinaryEventDatabaseName(accountId);
}

/**
 * Where YKIPolku's old course kept this learner's progress, or null in a build that still uses that store. Only for
 * deleting it when the learner deletes their data: it is never opened, read or sent.
 */
export function oldCourseDatabaseName(accountId: LocalAccountId): string | null {
  return newYkipolkuCourse() ? ordinaryEventDatabaseName(accountId) : null;
}

export function anonymousClaimedStorageKey(): string {
  return `polku-anonymous-events-claimed:${PRODUCT.id}`;
}

export function anonymousClaimDismissedStorageKey(accountId: string): string {
  return accountOwnedStorageKey("polku-anonymous-events-claim-dismissed", accountId);
}

/** Every account's event database on this origin: "language-app-events" or "language-app-events:<product>:<account>". */
export function isEventDatabaseName(name: string): boolean {
  return name === LEGACY_EVENT_DATABASE_NAME || name.startsWith(`${LEGACY_EVENT_DATABASE_NAME}:`);
}

/** The event databases whose progress counts in this build: all of them, except the old course's in YKIPolku's new one. */
export function isCurrentEventDatabaseName(name: string): boolean {
  return newYkipolkuCourse() ? name.startsWith(NEW_COURSE_EVENT_DATABASE_PREFIX) : isEventDatabaseName(name);
}
const EVENT_DATABASE_REGISTRY_KEY = "polku-event-databases-v1";
/** Remember an event database this origin has opened, for browsers without
 *  indexedDB.databases(). Best effort; storage may be blocked. */
export function rememberEventDatabase(name: string): void {
  if (typeof window === "undefined") return;
  try {
    const known = knownEventDatabaseNames();
    if (known.includes(name)) return;
    window.localStorage.setItem(EVENT_DATABASE_REGISTRY_KEY, JSON.stringify([...known, name]));
  } catch { /* storage unavailable */ }
}
/** Take one name off the list, once its database is gone. Every other entry stays; a list that can't be read names nobody
 *  and goes. Unlike the above it throws when the browser refuses: then the name is still there. */
export function forgetEventDatabase(name: string): void {
  if (typeof window === "undefined") return;
  const raw = window.localStorage.getItem(EVENT_DATABASE_REGISTRY_KEY);
  if (raw === null) return;
  let known: unknown;
  try { known = JSON.parse(raw); } catch { /* unreadable */ }
  if (!Array.isArray(known)) window.localStorage.removeItem(EVENT_DATABASE_REGISTRY_KEY);
  else if (known.includes(name)) {
    window.localStorage.setItem(EVENT_DATABASE_REGISTRY_KEY, JSON.stringify(known.filter((entry) => entry !== name)));
  }
}
export function knownEventDatabaseNames(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(EVENT_DATABASE_REGISTRY_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === "string" && isEventDatabaseName(n)) : [];
  } catch { return []; }
}
