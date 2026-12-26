/**
 * What is due in Review, of all three kinds. Home, Settings and the end of a session all
 * count here, so they show the same number.
 */

import { schedulingNow, schedulingToday } from "./clock";
import { loadIndex, type LanguageCode, type ReviewCount } from "./content";
import { loadCourseStateSummary } from "./courseState";
import { buildDailySessionCounts } from "./dailySessionLoader";
import { loadEventLog } from "./events";
import { unservableKeys, type DueSentence } from "./reviewUnservable";
import { clozeDueSnapshot } from "./scheduler";

export interface DueParts {
  /** Point ids, earliest first. */
  readonly grammar: readonly string[];
  readonly words: number;
  /** `cloze_item_key`s. */
  readonly sentences: readonly string[];
}

export interface ReviewNumbers {
  readonly grammar: number;
  readonly words: number;
  readonly sentences: number;
}

export const dueCount = (parts: DueParts): number => parts.grammar.length + parts.words + parts.sentences.length;

async function grammarDue(language: string, contentVersion: string): Promise<{ due: string[]; later: number[] }> {
  const { dueGrammarPoints, grammarPointStates, hasGrammarPoints, playableGrammarPoints } = await import("./grammarPointReviews");
  const log = await loadEventLog();
  // Nobody who has learned no point waits for the course's lessons here.
  if (!hasGrammarPoints(log, language)) return { due: [], later: [] };
  const playable = await playableGrammarPoints(language, contentVersion);
  const now = schedulingNow();
  const states = grammarPointStates(await loadEventLog(), language, now, playable);
  return {
    due: dueGrammarPoints(states, now, playable),
    later: [...states].flatMap(([pointId, { dueAt }]) => playable.has(pointId) && dueAt > now ? [dueAt] : []),
  };
}

/** The due sentences with their due times, without those that have nothing to show. */
export async function dueSentences(language: string): Promise<{ due: DueSentence[]; later: number[] }> {
  const [snapshot, unservable] = await Promise.all([clozeDueSnapshot(language), unservableKeys(language)]);
  const hidden = new Map(unservable);
  return {
    due: snapshot.due.filter(([key, due]) => due <= snapshot.now && hidden.get(key) !== due),
    later: snapshot.due.flatMap(([, due]) => due > snapshot.now ? [Date.parse(due)] : []),
  };
}

/** The three parts, and when grammar and sentences come next. A part that can't be loaded counts as 0; the words still show. */
export async function dueParts(language: string, contentVersion: string, words: number): Promise<DueParts & { readonly later: readonly number[] }> {
  const none = { due: [], later: [] };
  const [grammar, sentences] = await Promise.all([
    grammarDue(language, contentVersion).catch(() => none),
    dueSentences(language).catch(() => none),
  ]);
  return {
    grammar: grammar.due,
    words,
    sentences: sentences.due.map(([key]) => key),
    later: [...grammar.later, ...sentences.later],
  };
}

/** Everything due now, as Home counts it. */
export async function dueTotal(language: LanguageCode): Promise<number> {
  const [index, summary] = await Promise.all([loadIndex(language), loadCourseStateSummary(language, schedulingToday())]);
  const words = buildDailySessionCounts({ language, learnCount: 0 }, index, summary).totalDue;
  return dueCount(await dueParts(language, index.version, words));
}

const KINDS = ["grammar", "words", "sentences"] as const;

/** How many of each kind one session takes: by their share of what is due, and at least one of each kind that is due. */
export function splitReview(size: ReviewCount, due: ReviewNumbers): ReviewNumbers {
  const total = due.grammar + due.words + due.sentences;
  if (size === "all" || total <= size) return { grammar: due.grammar, words: due.words, sentences: due.sentences };
  const share = (kind: (typeof KINDS)[number]) => (size * due[kind]) / total;
  const take = { grammar: 0, words: 0, sentences: 0 };
  for (const kind of KINDS) take[kind] = due[kind] === 0 ? 0 : Math.max(1, Math.floor(share(kind)));
  // The first of the best wins a tie: grammar, words, sentences.
  const best = (kinds: readonly (typeof KINDS)[number][], value: (kind: (typeof KINDS)[number]) => number) =>
    kinds.reduce((first, kind) => (value(kind) > value(first) ? kind : first));
  for (let left = size - (take.grammar + take.words + take.sentences); left !== 0; left += left > 0 ? -1 : 1) {
    if (left > 0) take[best(KINDS.filter((kind) => take[kind] < due[kind]), (kind) => share(kind) - take[kind])] += 1;
    else take[best(KINDS, (kind) => take[kind])] -= 1;
  }
  return take;
}
