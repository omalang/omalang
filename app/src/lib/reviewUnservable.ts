/**
 * Due sentences that have nothing to show: the sentence left the course, the learner
 * reported it, or a word it needs hasn't arrived from another device. Counted, they would keep Home's number above zero
 * for nothing. So Review notes their keys, and they are left out of the count until something changes that could bring
 * them back: the learner's words or reports, a reset, the course, the sentence release, or a week.
 *
 * The list holds item keys and due times only, never an answer.
 */

import { loadIndex, type LanguageCode } from "./content";
import { loadEventLog, type EventLogSnapshot } from "./events";
import { accountOwnedStorageKey, getActiveAccountId } from "./localNamespace";
import { resetEpochFor } from "./progressBoundary";
import { withheldSentenceOccurrences } from "./reportReasons";
import { localStore } from "./safeStorage";
import { clozeCardIds, sentenceReportedHashes } from "./scheduler";

/** A key with the due time it had when it couldn't be shown (ISO), as `clozeDueSnapshot` gives them. */
export type DueSentence = readonly [key: string, due: string];

interface StoredList {
  readonly basis: string;
  readonly root: string;
  readonly savedAt: number;
  readonly keys: readonly DueSentence[];
}

const MAX_AGE_MS = 7 * 86_400_000;

/** The release each language's sentences came from, on this page. */
const roots = new Map<string, string>();

function storageKey(language: string): string {
  return accountOwnedStorageKey("polku-review-unservable:" + language);
}

function readStored(language: string): StoredList | null {
  try {
    const list = JSON.parse(localStore().getItem(storageKey(language)) ?? "null") as StoredList | null;
    return list && typeof list.basis === "string" && typeof list.root === "string" && typeof list.savedAt === "number" &&
      Array.isArray(list.keys) && list.keys.every((entry) => Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string")
      ? list : null;
  } catch {
    return null;
  }
}

/** The occurrences the learner's reports keep from being shown. */
export function withheldOccurrences(log: Pick<EventLogSnapshot, "attempts" | "reportErrors" | "reportRetracts">, language: string): string[] {
  // A learner's defective-item report suppresses that exact occurrence in the
  // worker, so it can never be served again as new material. Deriving it from
  // the attempt events keeps this page-side: no extra event type, and the
  // suppression follows the learner across devices once their log syncs.
  return [...new Set([
    ...log.attempts.flatMap((event) => {
      const p = event.payload;
      return event.lang === language && p.context === "cloze" && p.outcome === "incorrect" && p.failure_class === "defective_item" && p.classification_source === "learner"
        ? [p.occurrence_id] : [];
    }),
    // A sentence content report (Report a problem) withholds the sentence the
    // same way, until an Unreport cancels it.
    ...withheldSentenceOccurrences(log.reportErrors ?? [], log.reportRetracts ?? [], language),
  ])] as string[];
}

/** What decides whether a due sentence can be shown, apart from the release. */
async function basisOf(language: string): Promise<string> {
  const [log, cards, reported, index] = await Promise.all([
    loadEventLog(), clozeCardIds(language), sentenceReportedHashes(language), loadIndex(language as LanguageCode),
  ]);
  const text = JSON.stringify([
    resetEpochFor(log.progressResets, language),
    [...cards].sort(),
    reported.map(([id, hashes]) => [id, [...hashes].sort()] as const).sort(([a], [b]) => (a < b ? -1 : 1)),
    withheldOccurrences(log, language).sort(),
    index.version,
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The worker answered from this release: a list made with another one no longer holds. */
export function noteSentenceRoot(language: string, root: string | undefined): void {
  if (!root) return;
  roots.set(language, root);
  const stored = readStored(language);
  if (stored && stored.root !== root) localStore().removeItem(storageKey(language));
}

/** Keys that Review found nothing to show for, added to those it knew before. */
export async function rememberUnservable(language: string, keys: readonly DueSentence[]): Promise<void> {
  const root = roots.get(language);
  if (keys.length === 0 || root === undefined) return;
  const account = getActiveAccountId();
  const basis = await basisOf(language);
  if (getActiveAccountId() !== account) return;
  const now = Date.now();
  const stored = readStored(language);
  const kept = stored && holds(stored, basis, now) && stored.root === root ? stored : null;
  const list: StoredList = {
    basis, root,
    // The oldest entry decides when all are asked again.
    savedAt: kept?.savedAt ?? now,
    keys: [...new Map([...(kept?.keys ?? []), ...keys])],
  };
  localStore().setItem(storageKey(language), JSON.stringify(list));
}

function holds(list: StoredList, basis: string, now: number): boolean {
  return list.basis === basis && now >= list.savedAt && now - list.savedAt <= MAX_AGE_MS;
}

/** The keys that still can't be shown, with the due time they had. */
export async function unservableKeys(language: string): Promise<readonly DueSentence[]> {
  const stored = readStored(language);
  if (!stored) return [];
  const account = getActiveAccountId();
  const basis = await basisOf(language);
  return getActiveAccountId() === account && holds(stored, basis, Date.now()) ? stored.keys : [];
}
