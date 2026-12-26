import { newYkipolkuCourse } from "./newCourseData";
import { isPrivateDocumentId, isPrivateReaderId } from "./reader/documentManifest";
import { forgetLocalPageCopy } from "./safeStorage";

/** "1" once every note of the old course is gone from this browser. */
const DONE_KEY = "polku-new-course-notes-v1";
const LANGUAGES = ["fi", "sv"] as const;
/** An account's keys end like this (accountOwnedStorageKey). A guest's have no ending. */
const ACCOUNT_ENDING = /:ykipolku:[^:]+$/;

const OLD_NOTES: ReadonlySet<string> = new Set([
  "polku-study-preferences-intake-dismissed-v1",
  "polku-anonymous-events-claim-dismissed",
  ...LANGUAGES.flatMap((language) => [
    `polku-learning-mode-v1:${language}`,
    `polku-guided-separate-v1:${language}`,
    `polku-nonguided-v1:${language}`,
    `polku-daily-lesson-selection:${language}`,
    `polku-daily-lesson-recompute:${language}`,
    `polku-last-pathway:${language}`,
    `polku-course-checkpoint:${language}`,
    `polku-progress-epoch:${language}`,
    `polku-lake-features:${language}`,
    `polku-home-unlock-seen:${language}`,
  ]),
]);
/** A whole key: what follows the product here is no account. */
const CLAIMED_KEY = "polku-anonymous-events-claimed:ykipolku";
const BEGINNER_KEY = "beginner-path-state";
const READER_PREFIX = "polku.reader.";
const POSITION_KEY = "polku.reader.position";

/** `raw` without the entries `goes` names: the same text when there are none, `unreadable` when it isn't JSON. */
function withoutEntries(raw: string, goes: (name: string) => boolean, unreadable: string | null): string | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return unreadable;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return raw;
  const entries = Object.entries(value);
  const kept = entries.filter(([name]) => !goes(name));
  return kept.length === entries.length ? raw : JSON.stringify(Object.fromEntries(kept));
}

/** What should be stored under `key` instead of `raw`: `raw` itself for a key that stays, null for one that goes. */
function withoutOldCourse(key: string, raw: string): string | null {
  if (key === CLAIMED_KEY) return null;
  const base = key.replace(ACCOUNT_ENDING, "");
  if (OLD_NOTES.has(base)) return null;
  if (base === BEGINNER_KEY) return withoutEntries(raw, (name) => name === "fi" || name === "sv", null);
  if (base === POSITION_KEY) return withoutEntries(raw, (name) => !isPrivateDocumentId(name), raw);
  if (!base.startsWith(READER_PREFIX)) return raw;
  const section = base.slice(READER_PREFIX.length);
  return section.includes(":") || section === "settings" || isPrivateReaderId(section) ? raw : null;
}

/**
 * Once per browser, before anything is drawn: forget what the old YKIPolku course left in localStorage, the guest's and
 * every account's. Its event store stays unread. When something can't be removed the app opens all the same, and the
 * next start tries again. Imported Reader texts, their marks and every setting stay.
 */
export function forgetOldCourseNotes(): void {
  if (typeof window === "undefined" || !newYkipolkuCourse()) return;
  try {
    const storage = window.localStorage;
    if (storage.getItem(DONE_KEY) === "1") return;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    let left = false;
    for (const key of keys) {
      if (key === null) continue;
      try {
        const raw = storage.getItem(key);
        if (raw === null) continue;
        const next = withoutOldCourse(key, raw);
        if (next === raw) continue;
        forgetLocalPageCopy(key);
        if (next === null) storage.removeItem(key);
        else storage.setItem(key, next);
        if (storage.getItem(key) !== next) left = true;
      } catch {
        left = true; // The other keys are still tried.
      }
    }
    if (!left) storage.setItem(DONE_KEY, "1");
  } catch {
    // The browser refuses storage.
  }
}
