/**
 * The bite flow of a grammar lesson (unified lesson, F1).
 *
 * A lesson is a run of chunks and a closing round. Each chunk opens on its
 * concept page (the explanation of the chunk's distinction) and is followed by
 * its cards; the closing round follows the last chunk. This module only plans:
 * which page opens before which item, where a restored lesson reopens, which
 * page explains a card, and the figures of the end screen. It reads the
 * catalogue through the shapes the app already parses.
 *
 * Where a chunk's page comes from: the concept's explanation for the chunk's
 * facet (`concept.explanation.facets[].screens`). In the standard-546
 * files that text equals the step's own `page.text`. The step's worked-example
 * sentences (`page.worked_example_sentence_ids`) are not in the parsed
 * catalogue yet, so `examples` stays empty until App's contract carries them.
 *
 * New-word screens (F2): a chunk can open with the cards the lesson first
 * uses there. The plan keeps only cards the learner has not learned, each in
 * the first chunk that names it. The parsed catalogue does not carry the
 * lesson's new-word cards yet either; the caller passes them when it has them.
 */

import type { GrammarCatalog, GrammarCatalogLesson, GrammarSentence } from "./grammarCatalog";
import type { GrammarExerciseInstance, GrammarSurfaceLink } from "./grammarExercises";
import { guidedBuildEnabled } from "./guidedFlag";

export interface GrammarBitePage {
  facetId: string;
  title: string;
  screens: string[];
  links: GrammarSurfaceLink[];
  examples: GrammarSentence[];
}

export interface GrammarBiteChunk {
  stepId: string;
  page: GrammarBitePage;
  /** Index of the chunk's first item in the lesson's item list. */
  start: number;
  count: number;
  /** Cards for this chunk's new-word screens: not yet learned, in lesson order. */
  newWordCardIds: string[];
}

/** What the plan needs to place new-word screens. */
export interface GrammarBiteNewWords {
  /** Per step id, the cards the lesson first uses in that chunk (the declaration's `first_chunk`). */
  cardsByStep: Readonly<Record<string, readonly string[]>>;
  /** The cards the learner has learned: no screen for these. */
  learned: ReadonlySet<string>;
}

export interface GrammarBitePlan {
  chunks: GrammarBiteChunk[];
  /** The closing round: the items after the last chunk. */
  closing: { start: number; count: number };
  itemCount: number;
  /** Every explanation page of the concept, by facet: a card's "See the explanation". */
  pages: Record<string, GrammarBitePage>;
}

/** The screen that opens before an item: a chunk's page or the closing round's opening. */
export type GrammarBiteBoundary = { kind: "chunk"; chunk: number } | { kind: "closing" };

/**
 * Plan the lesson, or null when it cannot be planned (no concept, no chunk
 * with a card, or an item list that is not the lesson's own sequence); the
 * caller then keeps the single opening explanation.
 *
 * `itemCount` is the length of the list the player serves. Typed items swapped
 * for their choice equivalents keep their place, so only the count is checked.
 */
export function grammarBitePlan(
  catalog: GrammarCatalog,
  lesson: GrammarCatalogLesson,
  itemCount: number,
  newWords?: GrammarBiteNewWords | null
): GrammarBitePlan | null {
  const concept = catalog.concepts.find((entry) => entry.conceptId === lesson.conceptId);
  if (!concept) return null;
  const pages: Record<string, GrammarBitePage> = {};
  for (const facet of concept.explanation.facets) {
    pages[facet.facetId] = {
      facetId: facet.facetId,
      // The catalogue carries no facet titles: the learner sees the concept's.
      title: concept.title,
      screens: facet.screens.length ? facet.screens : [concept.objective],
      links: facet.links,
      examples: [],
    };
  }
  const served = (ids: readonly string[]) => ids.filter((id) => catalog.exerciseInstances[id] !== undefined).length;
  const chunks: GrammarBiteChunk[] = [];
  let cursor = 0;
  // A card gets one screen, in the first chunk that names it. The cards of a
  // chunk without a served card wait for the next chunk that has one.
  const placed = new Set<string>();
  let waiting: string[] = [];
  for (const step of lesson.steps) {
    for (const cardId of newWords?.cardsByStep[step.stepId] ?? []) {
      if (placed.has(cardId) || newWords?.learned.has(cardId)) continue;
      placed.add(cardId);
      waiting.push(cardId);
    }
    const count = served(step.exerciseInstanceIds);
    // A chunk without a card has nothing to open on.
    if (count === 0) continue;
    const newWordCardIds = waiting;
    waiting = [];
    chunks.push({
      stepId: step.stepId,
      page: pages[step.facetId] ?? {
        facetId: step.facetId,
        title: concept.title,
        screens: [concept.objective],
        links: [],
        examples: [],
      },
      start: cursor,
      count,
      newWordCardIds,
    });
    cursor += count;
  }
  const closing = { start: cursor, count: served(lesson.transferExerciseInstanceIds) };
  if (chunks.length === 0 || cursor + closing.count !== itemCount) return null;
  return { chunks, closing, itemCount, pages };
}

/** The chunk an item belongs to, or "closing". */
export function biteSectionOf(plan: GrammarBitePlan, index: number): GrammarBiteBoundary {
  for (let chunk = plan.chunks.length - 1; chunk >= 0; chunk -= 1) {
    if (index >= plan.chunks[chunk].start && index < plan.closing.start) return { kind: "chunk", chunk };
  }
  if (index >= plan.closing.start) return { kind: "closing" };
  return { kind: "chunk", chunk: 0 };
}

/** The boundary screen that opens when the player moves on to `index`, or null inside a section. */
export function biteBoundaryAt(plan: GrammarBitePlan, index: number): GrammarBiteBoundary | null {
  if (index >= plan.itemCount) return null;
  if (plan.closing.count > 0 && index === plan.closing.start) return { kind: "closing" };
  const chunk = plan.chunks.findIndex((entry) => entry.start === index);
  return chunk === -1 ? null : { kind: "chunk", chunk };
}

/**
 * Where a lesson opens with `answered` items done: on the boundary screen of
 * the section that holds the next item (a fresh lesson on its first page), or
 * null when every item is done (the end screen). A lesson left in the middle
 * of a chunk reopens on that chunk's page and goes on with the next item not
 * yet answered: stored answers are never asked again.
 */
export function biteResume(plan: GrammarBitePlan, answered: number): GrammarBiteBoundary | null {
  if (answered >= plan.itemCount) return null;
  return biteSectionOf(plan, Math.max(0, answered));
}

/**
 * The new-word screens to show when a chunk's page is left with `index` as
 * the next item: the chunk's cards before its first card is answered, none
 * once the learner is inside the chunk (a lesson reopened in the middle of a
 * chunk has shown them already).
 */
export function biteNewWordsFor(plan: GrammarBitePlan, chunk: number, index: number): readonly string[] {
  const entry = plan.chunks[chunk];
  return entry && index <= entry.start ? entry.newWordCardIds : [];
}

/** The page behind a card's "See the explanation": its own facet's, else its chunk's. */
export function biteExplanationFor(
  plan: GrammarBitePlan,
  instance: Pick<GrammarExerciseInstance, "feedback">,
  index: number
): GrammarBitePage {
  const own = plan.pages[instance.feedback.explanationRef.facetId];
  if (own) return own;
  const section = biteSectionOf(plan, index);
  return plan.chunks[section.kind === "chunk" ? section.chunk : plan.chunks.length - 1].page;
}

/**
 * The page a card's "See the explanation" opens in place. As at the chunk's
 * boundary, the chunk's authored teaching page,
 * when the lesson has one, gives the title, the text and the worked examples;
 * otherwise the bite's own page (`biteExplanationFor`) stands. The links and
 * the facet stay the bite page's. An item of the closing round has no chunk
 * page of its own, so it keeps the bite's page. Only in a Guided build
 * (`guidedBuildEnabled`): with the Guided switch off, the in-place
 * explanation is the bite's page, as it was before F3.
 */
export function biteExplanationInPlace(
  plan: GrammarBitePlan,
  stepPages: Readonly<Record<number, Pick<GrammarBitePage, "title" | "screens" | "examples">>> | undefined,
  instance: Pick<GrammarExerciseInstance, "feedback">,
  index: number
): GrammarBitePage {
  const bitePage = biteExplanationFor(plan, instance, index);
  if (!guidedBuildEnabled()) return bitePage;
  const section = biteSectionOf(plan, index);
  const authored = section.kind === "chunk" ? stepPages?.[plan.chunks[section.chunk].start] : undefined;
  return authored ? { ...bitePage, title: authored.title, screens: authored.screens, examples: authored.examples } : bitePage;
}

/**
 * The new-word screen that follows `from`, or null after the chunk's last one.
 * When `from` is no longer the screen open (a late call, after the learner has
 * moved on) the open screen stays as it is (verify B2).
 */
export function biteNewWordAfter(
  open: { chunk: number; at: number } | null,
  from: { chunk: number; at: number },
  count: number
): { chunk: number; at: number } | null {
  if (!open || open.chunk !== from.chunk || open.at !== from.at) return open;
  return from.at + 1 < count ? { chunk: from.chunk, at: from.at + 1 } : null;
}

export interface GrammarBiteSummary {
  parts: number;
  /** New-word screens the bite can show. */
  newWords: number;
  exercises: number;
  /** Exercises answered correctly at the first attempt, with or without help. */
  rightFirstTime: number;
  /** Exercises whose answer was shown. */
  shown: number;
}

/** The end screen's figures: counts only. */
export function biteSummary(
  plan: GrammarBitePlan,
  evidence: ReadonlyArray<{ exerciseInstanceId: string; firstAttempt: boolean; outcome: "correct" | "incorrect" | "revealed" }>
): GrammarBiteSummary {
  const first = evidence.filter((item) => item.firstAttempt);
  return {
    parts: plan.chunks.length,
    newWords: plan.chunks.reduce((sum, chunk) => sum + chunk.newWordCardIds.length, 0),
    exercises: plan.itemCount,
    rightFirstTime: new Set(first.filter((item) => item.outcome === "correct").map((item) => item.exerciseInstanceId)).size,
    shown: new Set(evidence.filter((item) => item.outcome === "revealed").map((item) => item.exerciseInstanceId)).size,
  };
}
