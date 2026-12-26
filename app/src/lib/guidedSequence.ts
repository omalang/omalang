/**
 * First play follows the order in `guided-pack.v1` without storage, UI or randomness.
 *
 * The lesson's nodes play in their authored order, the same for every seed:
 * - a card node is its new-word screen; a learned card has none, except a second-sense node,
 *   whose screen shows the new sense (without card steps: the card's history is the nid's). When the
 *   card steps start with the Learn session's See it step (`cardSteps[0] === "flip_fwd"`, the Learn
 *   session's five steps), the card's own See it and Recall
 *   it steps show it, so an unlearned card has no new-word screen; a second sense keeps its screen;
 * - the card steps of the cards shown here play in blocks: before each P item, after every
 *   GUIDED_OPEN_CARDS shown cards and at the end of the nodes; inside a block step by step, each
 *   card in node order;
 * - A Pattern or phrase has five steps on three screens: its fragment
 *   card (front, then back), its first example card (front, then back), then the typed production
 *   step (the prompt is the item's English, the learner types its front, with the card typed step's
 *   rules). The explanation is an optional tap-through on both card sides, never a screen and never
 *   needed to answer. A learned Pattern, or a learned phrase card, plays nothing. A Pattern in `flipsOnly` has the
 *   two cards and no production step (`finishFlipsOnly`).
 * There is no practice item and no cloze in a v1 lesson.
 *
 * The session moves of guidedSession.ts then run, with fixed places for answers (`answerFixedGuided`):
 * a missed card step returns inside its card block, before the next P item or new-word screen, and
 * the card's later steps stay in the block after it; a missed production step returns once, right
 * after itself. No place depends on the seed, so a fixed lesson plays the same for every seed, and no
 * retry moves an authored node ahead of another.
 *
 * Reviews (`guidedReviewPair`): a P item is scheduled like a card; each review shows one pair of the
 * item's `examples` bank, which includes the first example, rotating from a
 * seed-derived start and never repeating the last-shown pair when the bank holds two or more; an empty
 * bank (which the item checks refuse) shows the item's own front and back. A pair that names
 * `availableAfterCard` (a verified later card) is left out until that card has
 * been played or is learned.
 */

import type { GauntletStepKind } from "./gauntlet";
import type { GuidedItemPair, GuidedLesson, GuidedPItem } from "./guidedPack";
import {
  answerGuided,
  currentGuidedItem,
  GUIDED_OPEN_CARDS,
  GUIDED_PRACTICE_ATTEMPTS,
  guidedRandom,
  type GuidedItem,
  type GuidedPlan,
  type GuidedPlanInput,
  type GuidedSessionState,
  type GuidedWord,
} from "./guidedSession";

export interface GuidedFixedPlanInput extends GuidedPlanInput {
  completedChecks?: ReadonlySet<string>;
  /** The Patterns that end after their example card (`flipsOnlyPatterns`): they get no production step. */
  flipsOnly?: ReadonlySet<string>;
  /** The steps each card takes after its new-word screen: `gauntletStepSequence` without `INTRODUCED_STEPS`. */
  cardSteps: GauntletStepKind[];
}

/** True when the lesson carries a play order: it plays only as its fixed sequence. */
export function guidedLessonIsFixed(lesson: GuidedLesson): boolean {
  return Array.isArray(lesson.nodes);
}

/** The P item of a v1 lesson by its id (a Pattern's point id or a phrase card's id). */
export function guidedItemOf(lesson: GuidedLesson, itemId: string): GuidedPItem {
  const item = (lesson.items ?? []).find((entry) => entry.itemId === itemId);
  if (!item) throw new Error(`Guided lesson ${lesson.foundationsLessonId}: no P item ${itemId}`);
  return item;
}

/** The pair a P item's card shows: 0 is the fragment card, 1 the first example card. */
export function guidedItemCardPair(item: GuidedPItem, index: number): GuidedItemPair {
  return index === 0 ? { front: item.front, back: item.back } : item.firstExample;
}

export function checkedCardStep(cardId: string): Extract<GuidedItem, { kind: "checked_card" }> {
  return { kind: "checked_card", key: `checked_card:${cardId}`, cardId };
}

/** The queue of a fixed-sequence Guided lesson for a learner who answers everything right. */
export function buildFixedGuidedPlan(input: GuidedFixedPlanInput): GuidedPlan {
  const { lesson, learnedCards } = input;
  const nodes = lesson.nodes;
  if (!nodes) throw new Error(`Guided lesson ${lesson.foundationsLessonId} has no play order`);
  const items: GuidedItem[] = [];
  const wordCards: string[] = [];
  const shown = new Set<string>();
  const pointIds: string[] = [];
  let block: string[] = [];
  // The Learn session's five steps: the See it and Recall it steps show the card, so it has no new-word screen.
  const learnSteps = input.cardSteps[0] === "flip_fwd";

  const flush = () => {
    for (const step of input.cardSteps) {
      for (const cardId of block) items.push({ kind: "card_step", key: `card_step:${cardId}:${step}:1`, cardId, step, attempt: 1 });
    }
    block = [];
  };
  const words = (pair: GuidedItemPair): GuidedWord[] =>
    pair.front.parts.flatMap((part) =>
      part.cardId ? [{ surface: part.surface, cardId: part.cardId, state: learnedCards.has(part.cardId) ? "learned" : shown.has(part.cardId) ? "introduced" : "tap_gloss" }] : []
    );
  const playItem = (itemId: string, cardId?: string) => {
    const item = guidedItemOf(lesson, itemId);
    if (cardId !== undefined) shown.add(cardId);
    [0, 1].forEach((index) => items.push({ kind: "fragment", key: `fragment:${itemId}:${index}`, pointId: itemId, index, words: words(guidedItemCardPair(item, index)) }));
    if (cardId === undefined && input.flipsOnly?.has(itemId)) return;
    items.push({ kind: "production", key: `production:${itemId}:1`, pointId: itemId, attempt: 1, ...(cardId !== undefined ? { cardId } : {}) });
  };

  for (const node of nodes) {
    if (node.type === "card") {
      const checked = lesson.checkedCards?.find((card) => card.itemId === node.cardId);
      if (checked) {
        flush();
        if (checked.status !== "ready" || !input.completedChecks?.has(node.cardId)) {
          items.push(checkedCardStep(node.cardId));
        }
        shown.add(node.cardId);
        continue;
      }
      const learned = learnedCards.has(node.cardId);
      if (node.phrase) {
        flush();
        if (learned && !node.secondSense) continue;
        wordCards.push(node.cardId);
        playItem(node.cardId, node.cardId);
        continue;
      }
      if (learned && !node.secondSense) continue;
      if (!learnSteps || learned) items.push({ kind: "new_word", key: `new_word:${node.cardId}`, cardId: node.cardId });
      wordCards.push(node.cardId);
      shown.add(node.cardId);
      if (!learned) {
        block.push(node.cardId);
        if (block.length >= GUIDED_OPEN_CARDS) flush();
      }
      continue;
    }
    flush();
    if (input.learnedPoints.has(node.pointId)) continue;
    pointIds.push(node.pointId);
    playItem(node.pointId);
  }
  flush();

  return {
    lessonId: lesson.foundationsLessonId,
    seed: input.seed,
    accessMode: input.accessMode,
    cardSteps: [...input.cardSteps],
    wordCards,
    pointIds,
    clozeSentenceIds: [],
    items,
  };
}

/**
 * A word card leaves the session from one of its card steps ("I already know this word", or a report; the card writes
 * its own record): the step on the screen is played and every later step of the card is dropped. Nothing else moves.
 */
export function skipGuidedCard(state: GuidedSessionState): GuidedSessionState {
  const item = currentGuidedItem(state);
  if (item?.kind !== "card_step") throw new Error(`Guided session: ${item?.kind ?? "no item"} is not a card step`);
  const queue = state.queue.slice(1).filter((entry) => !(entry.kind === "card_step" && entry.cardId === item.cardId));
  return { ...state, queue, played: [...state.played, item], moves: state.moves + 1 };
}

function insertAt<T>(values: readonly T[], index: number, value: T): T[] {
  return [...values.slice(0, index), value, ...values.slice(index)];
}

/** The end of the card block at the front of a queue: the first item that is not a card step. */
function cardBlockEnd(queue: readonly GuidedItem[]): number {
  const at = queue.findIndex((entry) => entry.kind !== "card_step");
  return at === -1 ? queue.length : at;
}

/** A production step's answer: a right one learns the item (a Pattern's point, or the phrase card); a miss returns once at once. */
function answerProduction(state: GuidedSessionState, item: Extract<GuidedItem, { kind: "production" }>, correct: boolean): GuidedSessionState {
  const next: GuidedSessionState = { ...state, queue: state.queue.slice(1), played: [...state.played, item], moves: state.moves + 1 };
  if (correct) {
    if (item.cardId !== undefined) return next.graduatedCards.includes(item.cardId) ? next : { ...next, graduatedCards: [...next.graduatedCards, item.cardId] };
    return next.learnedPoints.includes(item.pointId) ? next : { ...next, learnedPoints: [...next.learnedPoints, item.pointId] };
  }
  const missed = item.cardId !== undefined ? { ...next, cardMisses: { ...next.cardMisses, [item.cardId]: (next.cardMisses[item.cardId] ?? 0) + 1 } } : next;
  if (item.attempt >= GUIDED_PRACTICE_ATTEMPTS) return missed;
  const retry: GuidedItem = { ...item, attempt: item.attempt + 1, key: `production:${item.pointId}:${item.attempt + 1}` };
  return { ...missed, queue: [retry, ...missed.queue] };
}

/**
 * The end of a flips-only card: its last step is played, the Pattern is learned, and no step of it stays in the queue (a
 * session saved before the card had two steps still holds its production step).
 */
export function finishFlipsOnly(state: GuidedSessionState): GuidedSessionState {
  const item = currentGuidedItem(state);
  if (item?.kind !== "fragment" && item?.kind !== "production") throw new Error(`Guided session: ${item?.kind ?? "no item"} is not a Pattern step`);
  const { pointId } = item;
  return {
    ...state,
    queue: state.queue.slice(1).filter((entry) => !((entry.kind === "fragment" || entry.kind === "production") && entry.pointId === pointId)),
    played: [...state.played, item],
    moves: state.moves + 1,
    learnedPoints: state.learnedPoints.includes(pointId) ? state.learnedPoints : [...state.learnedPoints, pointId],
  };
}

/**
 * `answerGuided` for a fixed-sequence lesson. A right card step moves
 * as in `answerGuided`. A missed card step comes back after at most one other step of its card block,
 * never after the block's end (the next P item or new-word screen), and the card's later steps follow
 * it inside the block, with another step between where the block has one. A production step is
 * answered by `answerProduction`. No place depends on the seed.
 */
export function answerFixedGuided(state: GuidedSessionState, correct: boolean): GuidedSessionState {
  const item = currentGuidedItem(state);
  if (item?.kind === "production") return answerProduction(state, item, correct);
  const moved = answerGuided(state, correct);
  if (correct || !item) return moved;
  if (item.kind === "card_step") {
    const rest = state.queue.slice(1);
    const later = rest.filter((entry) => entry.kind === "card_step" && entry.cardId === item.cardId);
    const retry: GuidedItem = { ...item, attempt: item.attempt + 1, key: `card_step:${item.cardId}:${item.step}:${item.attempt + 1}` };
    let queue = rest.filter((entry) => !later.includes(entry));
    let lastOfCard = Math.min(1, cardBlockEnd(queue));
    queue = insertAt(queue, lastOfCard, retry);
    for (const entry of later) {
      const index = Math.min(cardBlockEnd(queue), Math.max(rest.indexOf(entry) + 1, lastOfCard + 2));
      queue = insertAt(queue, index, entry);
      lastOfCard = index;
    }
    return { ...moved, queue };
  }
  return moved;
}

/**
 * The pair one review of a P item shows: the bank, first example included,
 * rotates in order from a start the seed picks; the pair after the last-shown one comes next, so the
 * last-shown pair never comes twice in a row when the bank holds two or more ready pairs. A pair tagged
 * `availableAfterCard` is ready only when `cardReady` says that card has been played or is learned (the
 * caller reads the learner's cards; by default no tagged pair is ready); the rotation steps over a pair
 * that is not ready. The untagged first example keeps one pair ready. An empty bank, or one with no ready
 * pair (refused by the item checks, I11; kept as a guard), shows the item's front and back (`index` null).
 * The same seed, last index and ready cards give the same pair; `index` is the pair's place in the bank.
 */
export function guidedReviewPair(
  item: GuidedPItem,
  seed: string,
  lastShown: number | null,
  cardReady: (cardId: string) => boolean = () => false
): { index: number | null; pair: GuidedItemPair } {
  const bank = item.examples;
  const ready = (pair: GuidedItemPair) => pair.availableAfterCard === undefined || cardReady(pair.availableAfterCard);
  if (!bank.some(ready)) return { index: null, pair: { front: item.front, back: item.back } };
  const start = Math.floor(guidedRandom(`${seed}\u0000review\u0000${item.itemId}`)() * bank.length);
  let index = lastShown === null || lastShown < 0 || lastShown >= bank.length ? start : (lastShown + 1) % bank.length;
  while (!ready(bank[index])) index = (index + 1) % bank.length;
  return { index, pair: bank[index] };
}
