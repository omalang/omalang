"use client";

/**
 * What the lake moment reads beyond the lake state: the Grammar card's topic
 * count and first lesson (Home's grammar data path), a revisited pathway's
 * progress, and the meanings of the words list. All from published content
 * and the event log; nothing here writes.
 */
import { useEffect, useMemo, useState } from "react";
import {
  cachedChunkAt,
  readChunkAt,
  type ChunkFile,
  type ContentIndex,
  type LanguageCode,
  type LessonMember,
  type LessonMeta,
} from "@/lib/content";
import { loadCourseStateSummary } from "@/lib/courseState";
import type { CourseGatingState } from "@/lib/courseGatingState";
import { cardEnglish } from "@/lib/displayOverrides";
import { recommendedNextLesson } from "@/lib/grammarCatalog";
import { lessonAccess } from "@/lib/grammarGates";
import { loadGrammarProgress, progressGates } from "@/lib/grammarSession";
import { grammarReadyCount, type LakeMomentScreen, type LakeWord } from "@/lib/lakeMomentScreen";
import { filterReported } from "@/lib/scheduler";

export type GrammarCardData =
  /** `ready` topics are open to start; `next` is the first lesson to take. */
  | { readonly state: "ready"; readonly ready: number; readonly next: { readonly lessonId: string; readonly title: string } | null }
  /** No grammar catalogue is published for this language. */
  | { readonly state: "unavailable" }
  /** It couldn't be read in time (offline, say): the card says less. */
  | { readonly state: "error" };

/** How long the screen waits for the grammar catalogue before going without. */
const GRAMMAR_WAIT_MS = 2500;

/** Home's grammar data path (HomeGrammarCard): the count and first lesson. */
export function loadGrammarCard(lang: LanguageCode): Promise<GrammarCardData> {
  const load = (async (): Promise<GrammarCardData> => {
    const progress = await loadGrammarProgress(lang);
    if (!progress) return { state: "unavailable" };
    const gates = progressGates(progress);
    const next = recommendedNextLesson(
      progress.catalog,
      progress.progress,
      (lesson) => lessonAccess(progress.catalog, gates, lesson).allowed
    );
    return {
      state: "ready",
      ready: grammarReadyCount(progress.progress),
      next: next ? { lessonId: next.lessonId, title: next.title } : null,
    };
  })().catch((): GrammarCardData => ({ state: "error" }));
  const late = new Promise<GrammarCardData>((resolve) => setTimeout(() => resolve({ state: "error" }), GRAMMAR_WAIT_MS));
  return Promise.race([load, late]);
}

export interface PathwayProgress {
  readonly done: number;
  readonly total: number;
  /** The next lesson and its 1-based walk position; null when all are done. */
  readonly next: { readonly lessonId: string; readonly position: number } | null;
}

/** A revisited pathway's progress through its walk (§3.4 lake copy). */
export async function loadPathwayProgress(
  lang: LanguageCode,
  state: CourseGatingState,
  pathwayIds: readonly string[]
): Promise<ReadonlyMap<string, PathwayProgress>> {
  const summary = await loadCourseStateSummary(lang);
  const progress = new Map<string, PathwayProgress>();
  for (const id of pathwayIds) {
    const pathway = state.gating?.pathways.find((candidate) => candidate.id === id);
    if (!pathway) continue;
    const done = pathway.walk.filter((lessonId) => {
      const lesson = summary.byLesson.get(lessonId);
      return lesson !== undefined && lesson.activeWordCount > 0 && lesson.knownCount >= lesson.activeWordCount;
    }).length;
    const front = state.evaluation?.fronts.get(id) ?? null;
    const position = front ? pathway.walk.indexOf(front) + 1 : 0;
    progress.set(id, { done, total: pathway.walk.length, next: front && position > 0 ? { lessonId: front, position } : null });
  }
  return progress;
}

export interface LakeMomentData {
  readonly grammar: GrammarCardData | null;
  readonly progress: ReadonlyMap<string, PathwayProgress> | null;
}

/**
 * The screen's data, read once per screen. The screen waits for it, so a card
 * never changes its words after it is shown; the grammar wait is capped.
 */
export function useLakeMomentData(
  screen: LakeMomentScreen | null,
  state: CourseGatingState | null,
  lang: LanguageCode | null
): LakeMomentData | null {
  const [data, setData] = useState<{ key: string; value: LakeMomentData } | null>(null);
  useEffect(() => {
    if (!screen || !state || !lang) return;
    let live = true;
    // The Grammar card, and a "Next lake" line that would name Grammar (it
    // names it only once a topic is published).
    const namesGrammar = screen.view.unlocks.includes("feature:grammar") ||
      (state.lakes?.next?.lake.unlocks.includes("feature:grammar") ?? false);
    const grammar = namesGrammar ? loadGrammarCard(lang) : Promise.resolve(null);
    const pathwayIds = screen.revisit
      ? screen.view.unlocks.filter((unlock) => unlock.startsWith("pathway:")).map((unlock) => unlock.slice("pathway:".length))
      : [];
    const progress = pathwayIds.length > 0
      ? loadPathwayProgress(lang, state, pathwayIds).catch(() => null)
      : Promise.resolve(null);
    void Promise.all([grammar, progress]).then(([grammarCard, pathwayProgress]) => {
      if (live) setData({ key: screen.key, value: { grammar: grammarCard, progress: pathwayProgress } });
    });
    return () => {
      live = false;
    };
  }, [screen, state, lang]);
  return data && screen && data.key === screen.key ? data.value : null;
}

// ── The words list ─────────────────────────────────────────────────────────

export function allLessons(index: ContentIndex): LessonMeta[] {
  return [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])];
}

/** Every lesson's cards, in index order. */
export function lessonCardsOf(index: ContentIndex): Map<string, string[]> {
  return new Map(allLessons(index).map((lesson) => [lesson.id, lesson.m.map(([nid]) => String(nid))]));
}

/** Each word's display lemma from its lesson's index row (before its chunk loads). */
export function wordLemmas(index: ContentIndex, words: readonly LakeWord[]): Map<string, string> {
  const lessons = new Map(allLessons(index).map((lesson) => [lesson.id, lesson]));
  const lemmas = new Map<string, string>();
  for (const word of words) {
    const triple = word.lessonId ? lessons.get(word.lessonId)?.m.find(([nid]) => String(nid) === word.card) : undefined;
    if (triple) lemmas.set(word.card, triple[1]);
  }
  return lemmas;
}

export interface WordMeaning {
  readonly target: string;
  /** Unformatted: the screen lays out and marks each of the card's lines. */
  readonly gloss: string;
}

export interface WordMeanings {
  readonly meanings: ReadonlyMap<string, WordMeaning>;
  /** Words whose card the learner reported: their meaning isn't shown back
   *  (as in Today's words). */
  readonly hidden: ReadonlySet<string>;
  /** Words whose chunk hasn't been read yet: the open list keeps their
   *  meaning's place with a quiet placeholder. */
  readonly pending: ReadonlySet<string>;
}

/** Each chunk the words list reads, with the words placed in it. */
export type WordMeaningPlan = ReadonlyMap<string, readonly LakeWord[]>;

/**
 * The chunks the words' meanings come from, in the order the list first shows
 * their words, so its top fills first. A word no lesson teaches any more has
 * no chunk, and keeps its lemma.
 */
export function planWordMeanings(index: ContentIndex, words: readonly LakeWord[]): WordMeaningPlan {
  const lessons = new Map(allLessons(index).map((lesson) => [lesson.id, lesson]));
  const plan = new Map<string, LakeWord[]>();
  for (const word of words) {
    const subunit = word.lessonId ? lessons.get(word.lessonId)?.subunit : undefined;
    if (!subunit) continue;
    const list = plan.get(subunit) ?? [];
    list.push(word);
    plan.set(subunit, list);
  }
  return plan;
}

/** Where the list's chunks come from: the course's (contentMeaningSource), or a test's. */
export interface WordMeaningSource {
  /** A chunk already in memory; never fetches. */
  readonly cached: (subunit: string) => ChunkFile | undefined;
  /** Fetches a chunk; `signal` cancels it. */
  readonly read: (subunit: string, signal: AbortSignal) => Promise<ChunkFile>;
  /** The members the learner hasn't reported. */
  readonly keep: (members: LessonMember[]) => Promise<LessonMember[]>;
}

/**
 * Chunks the open list reads at a time: enough to fill it quickly, few enough
 * to leave the network to whatever the learner does next.
 */
export const WORD_MEANING_READS = 2;

/** What one read learned: meanings, reported words, and the chunks it settled. */
export interface WordMeaningsPart {
  readonly meanings: ReadonlyMap<string, WordMeaning>;
  readonly hidden: ReadonlySet<string>;
  readonly subunits: readonly string[];
}

/** The meanings in some chunks (null: it failed, so its words keep their lemma). */
async function meaningsIn(
  read: readonly (readonly [subunit: string, words: readonly LakeWord[], chunk: ChunkFile | null])[],
  keep: WordMeaningSource["keep"]
): Promise<WordMeaningsPart> {
  const members: LessonMember[] = [];
  for (const [, words, chunk] of read) {
    if (!chunk) continue;
    for (const word of words) {
      const member = chunk.lessons[word.lessonId!]?.find((candidate) => candidate.nid === word.card);
      if (member) members.push(member);
    }
  }
  const kept = members.length === 0 ? new Set<string>() : new Set((await keep(members).catch(() => members)).map((member) => member.nid));
  const meanings = new Map<string, WordMeaning>();
  const hidden = new Set<string>();
  for (const member of members) {
    if (kept.has(member.nid)) meanings.set(member.nid, { target: member.target, gloss: cardEnglish(member) });
    else hidden.add(member.nid);
  }
  return { meanings, hidden, subunits: read.map(([subunit]) => subunit) };
}

/**
 * What the chunks already in memory say, with no request: a lesson just
 * studied has its chunk loaded, so the list can show its words at once.
 */
export function cachedWordMeanings(plan: WordMeaningPlan, source: WordMeaningSource): Promise<WordMeaningsPart> {
  const read = [...plan].flatMap(([subunit, words]) => {
    const chunk = source.cached(subunit);
    return chunk ? [[subunit, words, chunk] as const] : [];
  });
  return meaningsIn(read, source.keep);
}

/**
 * Every chunk's meanings, once the list is opened: from memory where it can,
 * otherwise read `limit` at a time in the list's order, each reported as it
 * lands. A chunk that fails settles its words with their lemma only. Once
 * `signal` aborts, nothing more starts and nothing more is reported.
 */
export async function loadWordMeanings(
  plan: WordMeaningPlan,
  source: WordMeaningSource,
  options: { readonly limit: number; readonly signal: AbortSignal; readonly onPart: (part: WordMeaningsPart) => void }
): Promise<void> {
  const { signal } = options;
  const queue = [...plan.keys()];
  const reader = async () => {
    for (let subunit = queue.shift(); subunit !== undefined && !signal.aborted; subunit = queue.shift()) {
      let chunk = source.cached(subunit) ?? null;
      if (!chunk) {
        try {
          chunk = await source.read(subunit, signal);
        } catch {
          chunk = null;
        }
      }
      if (signal.aborted) return;
      const part = await meaningsIn([[subunit, plan.get(subunit) ?? [], chunk]], source.keep);
      if (signal.aborted) return;
      options.onPart(part);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.limit) }, reader));
}

/** The course's chunks: those in memory, and the rest read on demand and not kept. */
function contentMeaningSource(lang: LanguageCode, version: string): WordMeaningSource {
  return {
    cached: (subunit) => cachedChunkAt(lang, version, subunit),
    read: (subunit, signal) => readChunkAt(lang, version, subunit, signal),
    keep: (members) => filterReported(members, lang),
  };
}

interface MeaningsState {
  readonly plan: WordMeaningPlan;
  readonly meanings: ReadonlyMap<string, WordMeaning>;
  readonly hidden: ReadonlySet<string>;
  /** Chunks read (or failed). */
  readonly settled: ReadonlySet<string>;
}

const emptyMeanings = (plan: WordMeaningPlan): MeaningsState => ({ plan, meanings: new Map(), hidden: new Set(), settled: new Set() });

function withPart(state: MeaningsState, plan: WordMeaningPlan, part: WordMeaningsPart): MeaningsState {
  const base = state.plan === plan ? state : emptyMeanings(plan);
  if (part.subunits.every((subunit) => base.settled.has(subunit))) return base;
  return {
    plan,
    meanings: new Map([...base.meanings, ...part.meanings]),
    hidden: new Set([...base.hidden, ...part.hidden]),
    settled: new Set([...base.settled, ...part.subunits]),
  };
}

/**
 * The words list's meanings. What is already in memory shows at once; the
 * rest is read only once the list is `wanted` (opened), WORD_MEANING_READS
 * chunks at a time, and stops as soon as the learner is `leaving` the moment,
 * or it unmounts.
 */
export function useWordMeanings(
  lang: LanguageCode,
  index: ContentIndex,
  words: readonly LakeWord[],
  wanted: boolean,
  leaving: boolean
): WordMeanings {
  const plan = useMemo(() => planWordMeanings(index, words), [index, words]);
  const source = useMemo(() => contentMeaningSource(lang, index.version), [lang, index.version]);
  const [state, setState] = useState<MeaningsState>(() => emptyMeanings(plan));

  useEffect(() => {
    let live = true;
    void cachedWordMeanings(plan, source).then((part) => {
      if (live) setState((previous) => withPart(previous, plan, part));
    });
    return () => {
      live = false;
    };
  }, [plan, source]);

  useEffect(() => {
    if (!wanted || leaving) return;
    const controller = new AbortController();
    void loadWordMeanings(plan, source, {
      limit: WORD_MEANING_READS,
      signal: controller.signal,
      onPart: (part) => setState((previous) => withPart(previous, plan, part)),
    });
    return () => controller.abort();
  }, [wanted, leaving, plan, source]);

  return useMemo(() => {
    const shown = state.plan === plan ? state : emptyMeanings(plan);
    const pending = new Set<string>();
    for (const [subunit, list] of plan) {
      if (shown.settled.has(subunit)) continue;
      for (const word of list) pending.add(word.card);
    }
    return { meanings: shown.meanings, hidden: shown.hidden, pending };
  }, [state, plan]);
}
