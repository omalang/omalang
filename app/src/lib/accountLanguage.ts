import {
  accountCourseKnown,
  accountCourseWaiting,
  admitAccountCourse,
  confirmAccountCourse,
  noteAccountFetched,
  openAccountCourse,
  trustAccountCourse,
} from "./accountCourse";
import {
  LANGUAGE_STORAGE_KEY,
  getStoredLanguage,
  PRODUCT_LANGUAGES,
  setStoredLanguage,
  storedLanguageFor,
  type LanguageCode,
} from "./content";
import {
  discardEventLogSnapshot,
  loadEventLog,
  refreshEventLog,
  type EventLogSnapshot,
} from "./events";
import {
  ANONYMOUS_ACCOUNT_ID,
  accountChanges,
  accountOwnedStorageKey,
  getActiveAccountId,
} from "./localNamespace";
import { PRODUCT } from "./product";
import { localStore } from "./safeStorage";
import { invalidate, subscribeDerivationRevision } from "./scheduler";
import { readTabSetting, recordTabSetting } from "./syncSettings";

function hasLanguagePreference(accountId: string): boolean {
  if (PRODUCT.id !== "omalang") return storedLanguageFor(accountId) !== null;
  // A preference from another release still belongs to this account.
  return localStore().getItem(accountOwnedStorageKey(LANGUAGE_STORAGE_KEY, accountId)) !== null;
}

export function adoptGuestLanguageIfAbsent(accountId: string): LanguageCode | null {
  try {
    if (accountId === ANONYMOUS_ACCOUNT_ID) return null;
    if (hasLanguagePreference(accountId)) {
      if (storedLanguageFor(accountId) !== null) trustAccountCourse(accountId);
      return null;
    }
    openAccountCourse(accountId);
    const guest = storedLanguageFor(ANONYMOUS_ACCOUNT_ID);
    if (guest === null) return null;

    localStore().setItem(accountOwnedStorageKey(LANGUAGE_STORAGE_KEY, accountId), guest);
    return guest;
  } catch {
    return null;
  }
}

type LanguageHistory = Pick<EventLogSnapshot, "reviews" | "attempts" | "markKnown" | "grammarAttempts">;

export function languageFromHistory(snapshot: LanguageHistory): LanguageCode | null {
  let latest: { ts: string; id: string; lang: LanguageCode } | null = null;

  for (const events of [snapshot.reviews, snapshot.attempts, snapshot.markKnown, snapshot.grammarAttempts]) {
    for (const event of events) {
      const lang = PRODUCT_LANGUAGES.find((language) => language === event.lang);
      if (!lang) continue;

      if (!latest || event.ts > latest.ts || (event.ts === latest.ts && event.id > latest.id)) {
        latest = { ts: event.ts, id: event.id, lang };
      }
    }
  }

  return latest?.lang ?? null;
}

function takeStoredCourse(): void {
  const stored = localStore().getItem(accountOwnedStorageKey(LANGUAGE_STORAGE_KEY));
  if (stored === null || readTabSetting("language", () => stored) === stored) return;
  discardEventLogSnapshot();
  if (PRODUCT_LANGUAGES.includes(stored as LanguageCode)) setStoredLanguage(stored as LanguageCode, false);
  else recordTabSetting("language", stored);
  invalidate();
}

export function admitStoredCourse(): void {
  const change = accountChanges();
  if (!accountCourseWaiting()) return;
  takeStoredCourse();
  admitAccountCourse(change);
}

export async function adoptHistoryLanguageIfAbsent(change = accountChanges()): Promise<LanguageCode | null> {
  try {
    const accountId = getActiveAccountId();
    if (change !== accountChanges() || accountId === ANONYMOUS_ACCOUNT_ID) return null;
    noteAccountFetched(change);
    if (hasLanguagePreference(accountId)) {
      if (!accountCourseKnown()) takeStoredCourse();
      confirmAccountCourse(change);
      return null;
    }

    const log = await (accountCourseKnown() ? loadEventLog() : refreshEventLog());
    if (change !== accountChanges()) return null;
    if (hasLanguagePreference(accountId)) {
      if (!accountCourseKnown()) takeStoredCourse();
      confirmAccountCourse(change);
      return null;
    }

    const lang = languageFromHistory(log);
    if (lang === null) {
      confirmAccountCourse(change);
      return null;
    }

    setStoredLanguage(lang, false);
    invalidate();
    confirmAccountCourse(change);
    return lang;
  } catch {
    return null;
  }
}

export function followStoredLanguage(set: (lang: LanguageCode) => void): () => void {
  const off = subscribeDerivationRevision(() => set(getStoredLanguage()));
  return () => { off(); };
}
