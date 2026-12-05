import {
  LANGUAGE_STORAGE_KEY,
  getStoredLanguage,
  PRODUCT_LANGUAGES,
  setStoredLanguage,
  storedLanguageFor,
  type LanguageCode,
} from "./content";
import { loadEventLog, type EventLogSnapshot } from "./events";
import { ANONYMOUS_ACCOUNT_ID, accountOwnedStorageKey, getActiveAccountId } from "./localNamespace";
import { localStore } from "./safeStorage";
import { invalidate, subscribeDerivationRevision } from "./scheduler";

export function adoptGuestLanguageIfAbsent(accountId: string): LanguageCode | null {
  try {
    if (accountId === ANONYMOUS_ACCOUNT_ID || storedLanguageFor(accountId) !== null) {
      return null;
    }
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

export async function adoptHistoryLanguageIfAbsent(): Promise<LanguageCode | null> {
  try {
    const accountId = getActiveAccountId();
    if (accountId === ANONYMOUS_ACCOUNT_ID || storedLanguageFor(accountId) !== null) return null;

    const lang = languageFromHistory(await loadEventLog());
    if (lang === null) return null;

    if (getActiveAccountId() === accountId && storedLanguageFor(accountId) === null) {
      setStoredLanguage(lang);
      invalidate();
      return lang;
    }

    return null;
  } catch {
    return null;
  }
}

export function followStoredLanguage(set: (lang: LanguageCode) => void): () => void {
  const off = subscribeDerivationRevision(() => set(getStoredLanguage()));
  return () => { off(); };
}
