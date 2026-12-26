import { LANGUAGE_STORAGE_KEY, PRODUCT_LANGUAGES, type LanguageCode } from "./content";
import { ANONYMOUS_ACCOUNT_ID, accountOwnedStorageKey } from "./localNamespace";
import { localStore } from "./safeStorage";
import { anonymousAnswerHistory, type EventLogSnapshot } from "./events";

export const G1_GRANDFATHER_BEFORE: string = "2026-11-29T00:00:00.000Z";

export function guestPickKey(): string {
  return accountOwnedStorageKey(LANGUAGE_STORAGE_KEY, ANONYMOUS_ACCOUNT_ID);
}

export type GuestHistory = Pick<EventLogSnapshot, "reviews" | "attempts" | "grammarAttempts">;

export function guestPickedLanguage(read = (key: string) => localStore().getItem(key)): LanguageCode | null {
  const value = read(guestPickKey());
  return PRODUCT_LANGUAGES.find((code) => code === value) ?? null;
}

export interface GuestLanguagesUsed {
  grandfathered: LanguageCode[];
  recent: LanguageCode[];
  latest: LanguageCode | null;
}

export function guestLanguagesUsed(history: GuestHistory, cutoff: string): GuestLanguagesUsed {
  const cutoffTime = Date.parse(cutoff);
  const grandfathered = new Set<LanguageCode>();
  const recent = new Set<LanguageCode>();
  let latest: LanguageCode | null = null;
  let latestTime = -Infinity;

  for (const answers of [history.reviews, history.attempts, history.grammarAttempts]) {
    for (const { lang, ts } of answers) {
      const language = PRODUCT_LANGUAGES.find((code) => code === lang);
      if (language === undefined) continue;

      const time = Date.parse(ts);
      if (time < cutoffTime) grandfathered.add(language);
      else recent.add(language);

      if (time >= latestTime) {
        latest = language;
        latestTime = time;
      }
    }
  }

  return {
    grandfathered: PRODUCT_LANGUAGES.filter((code) => grandfathered.has(code)),
    recent: PRODUCT_LANGUAGES.filter((code) => recent.has(code)),
    latest,
  };
}

export function guestLockedLanguages(pick: LanguageCode | null, used: GuestLanguagesUsed): LanguageCode[] {
  return PRODUCT_LANGUAGES.filter(
    (code) => used.grandfathered.includes(code) || (pick !== null ? code === pick : used.recent.includes(code)),
  );
}

/**
 * Just before a claim moves the guest's answers into an account: when no pick
 * is stored, write the language of the guest's latest answer as the pick, so
 * the device stays locked after the move. Reads only the anonymous database.
 * Any error is swallowed: the claim must not fail because of the lock.
 */
export async function materializeGuestPick(
  deps = {
    read: (key: string) => localStore().getItem(key),
    write: (key: string, value: string) => localStore().setItem(key, value),
    history: anonymousAnswerHistory,
    cutoff: G1_GRANDFATHER_BEFORE,
  },
): Promise<LanguageCode | null> {
  try {
    if (guestPickedLanguage(deps.read) !== null) return null;
    const { latest } = guestLanguagesUsed(await deps.history(), deps.cutoff);
    if (latest === null) return null;
    deps.write(guestPickKey(), latest);
    return latest;
  } catch {
    return null;
  }
}
