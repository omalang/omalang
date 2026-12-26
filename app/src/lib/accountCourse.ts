import { accountChanges, accountOwnedStorageKey, getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import { localStore } from "./safeStorage";
import {
  SETTING_STORAGE_KEYS,
  hintAccountCourse,
  readTabSetting,
  subscribeAccountPreferences,
  usesAccountSettings,
} from "./syncSettings";

const COURSE_STATE_KEY = "language-app-course-state";

let answered = -1;
let fetched = -1;
const listeners = new Set<() => void>();

function stateKey(accountId: string): string {
  return accountOwnedStorageKey(COURSE_STATE_KEY, accountId);
}

function stateOf(accountId: string = getActiveAccountId()): string | null {
  return localStore().getItem(stateKey(accountId));
}

function courseOf(accountId: string = getActiveAccountId()): string | null {
  return localStore().getItem(accountOwnedStorageKey(SETTING_STORAGE_KEYS.language, accountId));
}

function tell(): void {
  for (const listener of listeners) listener();
}

// A confirmed course can open the gate before this tab has fetched any history.
export function noteAccountFetched(change: number): void {
  if (change === accountChanges()) fetched = change;
}

export function accountFetched(): boolean {
  return fetched === accountChanges();
}

export function accountCourseKnown(): boolean {
  if (!usesAccountSettings()) return true;
  if (answered === accountChanges()) return true;
  if (stateOf() !== "confirmed") return false;
  const stored = courseOf();
  if (stored === null) return false;
  if (readTabSetting("language", () => stored) !== stored) return false;
  answered = accountChanges();
  queueMicrotask(tell);
  return true;
}

export function accountCourseWaiting(): boolean {
  return usesAccountSettings()
    && answered !== accountChanges()
    && stateOf() === "confirmed"
    && courseOf() !== null;
}

export function subscribeAccountCourse(listener: () => void): () => void {
  listeners.add(listener);
  const off = subscribeAccountPreferences(listener);
  return () => {
    listeners.delete(listener);
    off();
  };
}

export function openAccountCourse(accountId: string): void {
  if (PRODUCT.id !== "omalang") return;
  localStore({ requirePersistence: true }).setItem(stateKey(accountId), "open");
}

export function trustAccountCourse(accountId: string): void {
  if (PRODUCT.id !== "omalang") return;
  const key = stateKey(accountId);
  if (localStore().getItem(key) !== null) return;
  localStore().setItem(key, "confirmed");
}

export function admitAccountCourse(change: number): void {
  if (!usesAccountSettings() || change !== accountChanges()) return;
  answered = change;
  tell();
}

export function confirmAccountCourse(change: number): void {
  if (!usesAccountSettings() || change !== accountChanges()) return;
  const stored = courseOf();
  const state = stateOf();
  if (answered === change && (stored === null || state === "confirmed")) return;
  if (stored !== null) localStore().setItem(stateKey(getActiveAccountId()), "confirmed");
  admitAccountCourse(change);
  if (stored !== null) hintAccountCourse();
}
