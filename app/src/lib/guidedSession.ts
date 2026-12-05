/**
 * The Guided session's plan and its moves: pure functions, no storage, no UI.
 *
 * A Guided lesson mixes the lesson's word cards with its grammar points
 * From the
 * lesson's entry in the Guided pack, what the learner has learned and a seed,
 * `buildGuidedPlan` gives the queue of items for a learner who answers
 * everything right. `continueGuided`, `answerGuided` and `knowThis` then move
 * a session through that queue and change it when an answer is wrong.
 *
 * The order rules (section 3.2):
 *  1. a card's new-word screen comes before any item that uses the card;
 *  2. a point's fragments come in order, after the new-word screens of their cards;
 *  3. the explanation comes first; the point's fragments follow it, and the
 *  practice items follow the fragments; a cloze sentence comes after the
 *  first fragment of the point its blank tests (or that point is already
 *  met or learned) and after all its cards are learned or introduced;
 *  4. no two items of one point come back to back, and no
 *  card step follows a screen of its own card, when another item is ready.
 *  R3. the closing (cloze) practice comes after every practice item of every
 *  point in play.
 *  R2. points play in order: no item of a later point (explanation, fragment
 *  or practice) comes before every practice item of every earlier point.
 *
 * A card shown on a new-word screen starts past its two flip steps
 * (`INTRODUCED_STEPS` in gauntlet.ts) and takes its choice and typed steps in
 * the same session, one live step at a time, as in the gauntlet.
 */

import { advance, gauntletStepSequence, initQueue, initTermProgress, INTRODUCED_STEPS, type GauntletStepKind } from "./gauntlet";
import type { GuidedCloze, GuidedLesson, GuidedPoint } from "./guidedPack";

export type GuidedAccessMode = "guided" | "unrestricted";

/**
 * How a word of a fragment or a practice item stands for this learner:
 * `learned`; `introduced` (its new-word screen comes earlier in the session);
 * or `tap_gloss`, a card of an earlier lesson that the learner has not
 * learned. A `tap_gloss` word shows its meaning on tap. It gets no new-word
 * screen, no card steps and no learned credit.
 */
export type GuidedWordState = "learned" | "introduced" | "tap_gloss";

export interface GuidedWord {
  surface: string;
  cardId: string;
  state: GuidedWordState;
}

export type GuidedItem =
  | { kind: "new_word"; key: string; cardId: string }
  | { kind: "card_step"; key: string; cardId: string; step: GauntletStepKind; attempt: number }
  | { kind: "fragment"; key: string; pointId: string; index: number; words: GuidedWord[] }
  | { kind: "explanation"; key: string; pointId: string }
  | { kind: "practice"; key: string; pointId: string; index: number; itemId: string; attempt: number; words: GuidedWord[] }
  | { kind: "cloze"; key: string; pointId: string; sentenceId: string }
  /**
   * A v1 P item's typed production step (spec FOUNDATIONS-REBUILD 3.8): the prompt is the item's English,
   * the learner types its front. `pointId` is the item id; a phrase item names its card.
   */
  | { kind: "production"; key: string; pointId: string; attempt: number; cardId?: string };

export type GuidedItemKind = GuidedItem["kind"];

export interface GuidedPlanInput {
  lesson: GuidedLesson;
  /** The ids of the cards the learner has learned. */
  learnedCards: ReadonlySet<string>;
  /** The grammar points whose explanation card or first fragment the learner has finished. */
  metPoints: ReadonlySet<string>;
  /** The grammar points the learner has learned, in either style. */
  learnedPoints: ReadonlySet<string>;
  /**
   * The learner's access mode. The plan is built the same way in both: what
   * differs is what the learner has learned when the lesson opens.
   */
  accessMode: GuidedAccessMode;
  seed: string;
  /** False when the learner has turned typing off: cards then have no typed step. */
  typingEnabled?: boolean;
}

export interface GuidedPlan {
  lessonId: string;
  seed: string;
  accessMode: GuidedAccessMode;
  /** The steps each word card takes after its new-word screen. */
  cardSteps: GauntletStepKind[];
  /** The session's word cards: the unlearned cards of the lesson's preload list, in the order of their new-word screens. */
  wordCards: string[];
  /** The points that play in this session (the lesson's points that are not learned). */
  pointIds: string[];
  /** The cloze sentences the plan serves. */
  clozeSentenceIds: string[];
  items: GuidedItem[];
}

/** How many cards may be between their new-word screen and their last step at once. */
export const GUIDED_OPEN_CARDS = 4;
export const GUIDED_CLOZE_MIN = 3;
export const GUIDED_CLOZE_MAX = 6;
/** The plan serves every ready closing item when there are this many or fewer. */
export const GUIDED_CLOZE_ALL_MAX = 5;

const PICK_WEIGHT: Record<GuidedItemKind, number> = {
  new_word: 2,
  card_step: 1,
  fragment: 4,
  explanation: 3,
  practice: 2,
  cloze: 1,
  production: 1,
};

/** A small seeded generator (mulberry32 over an FNV-1a hash of the seed text). */
export function guidedRandom(seedText: string): () => number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seedText.length; index++) {
    hash ^= seedText.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  let state = hash >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

/** The cards of a point's fragment, in order, without repeats. */
function fragmentCards(point: GuidedPoint, index: number): string[] {
  return unique(point.fragments[index].parts.flatMap((part) => (part.cardId ? [part.cardId] : [])));
}

/**
 * The cards of a practice item: its sentence's words and its options. A typed
 * item's choice twin plays in its place when typed input is off, so the twin's
 * words count too, whichever of the two plays; a word of both is listed once.
 */
function practiceCardSurfaces(point: GuidedPoint, index: number): Array<{ surface: string; cardId: string }> {
  const entry = point.practice[index];
  const found: Array<{ surface: string; cardId: string }> = [];
  const seen = new Set<string>();
  const add = (surface: string, cardId: string, place: string) => {
    const key = `${place}\u0000${surface}\u0000${cardId}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ surface, cardId });
  };
  for (const shown of entry.choiceTwin ? [entry, entry.choiceTwin] : [entry]) {
    for (const token of shown.sentence.tokens) {
      if (token.tokenKind === "word" && token.cardId) add(token.displaySurface, token.cardId, `${shown.sentence.sentenceId}:${token.tokenIndex}`);
    }
    for (const option of shown.options) {
      if (option.cardId) add(option.label, option.cardId, "option");
    }
  }
  return found;
}

function practiceCards(point: GuidedPoint, index: number): string[] {
  return unique(practiceCardSurfaces(point, index).map((word) => word.cardId));
}

/**
 * The session's word cards: the lesson's unlearned cards and the unlearned
 * early cards of its points (the preload list), without duplicates. The
 * cards a point needs come first, point by point, so that its fragments can
 * start early; the rest follow in the lesson's order.
 */
export function guidedWordCards(lesson: GuidedLesson, learnedCards: ReadonlySet<string>, pointIds: readonly string[]): string[] {
  const open = new Set(lesson.preloadCardIds.filter((cardId) => !learnedCards.has(cardId)));
  const needed: string[] = [];
  for (const point of lesson.points) {
    if (!pointIds.includes(point.pointId)) continue;
    point.fragments.forEach((_, index) => needed.push(...fragmentCards(point, index)));
    point.practice.forEach((_, index) => needed.push(...practiceCards(point, index)));
  }
  return unique([...needed.filter((cardId) => open.has(cardId)), ...lesson.preloadCardIds.filter((cardId) => open.has(cardId))]);
}

/**
 * The cards whose data the session loads before its first screen: the
 * preload list and the gloss list. After that the session asks the network
 * for nothing (sound that the learner taps is the one exception).
 */
export function guidedCardsToLoad(lesson: GuidedLesson): string[] {
  return unique([...lesson.preloadCardIds, ...lesson.glossCardIds]);
}

/**
 * What a `tap_gloss` word shows on tap: its card, from the card data loaded
 * with the gloss list. Null when the word is not a `tap_gloss` word, or its
 * card was not loaded.
 */
export function tapGlossCard<Card>(word: GuidedWord, loadedCards: ReadonlyMap<string, Card>): Card | null {
  return word.state === "tap_gloss" ? loadedCards.get(word.cardId) ?? null : null;
}

function wordState(cardId: string, learnedCards: ReadonlySet<string>, wordCards: ReadonlySet<string>): GuidedWordState {
  if (learnedCards.has(cardId)) return "learned";
  return wordCards.has(cardId) ? "introduced" : "tap_gloss";
}

/**
 * The cloze sentences the plan serves: picked with the seed from the cloze
 * lists of all the lesson's points together. A sentence can be served when
 * every card of it is learned or is a word card of this session (never a
 * `tap_gloss` card), and the point its blank tests plays in this session or
 * is already met or learned. The plan serves all of them when 5 or fewer;
 * otherwise 3 to 6, at least one per point that has such a sentence.
 */
function pickCloze(
  lesson: GuidedLesson,
  input: GuidedPlanInput,
  wordCards: ReadonlySet<string>,
  playing: ReadonlySet<string>,
  random: () => number
): GuidedCloze[] {
  const seen = new Set<string>();
  const byPoint = new Map<string, GuidedCloze[]>();
  for (const point of lesson.points) {
    for (const cloze of point.cloze) {
      if (seen.has(cloze.sentenceId)) continue;
      const pointReady = playing.has(cloze.testsPoint) || input.metPoints.has(cloze.testsPoint) || input.learnedPoints.has(cloze.testsPoint);
      const wordsReady = cloze.cardIds.every((cardId) => input.learnedCards.has(cardId) || wordCards.has(cardId));
      if (!pointReady || !wordsReady) continue;
      seen.add(cloze.sentenceId);
      byPoint.set(cloze.testsPoint, [...(byPoint.get(cloze.testsPoint) ?? []), cloze]);
    }
  }
  const total = [...byPoint.values()].reduce((sum, entries) => sum + entries.length, 0);
  const wanted =
    total <= GUIDED_CLOZE_ALL_MAX
      ? total
      : Math.min(total, Math.max(byPoint.size, GUIDED_CLOZE_MIN + Math.floor(random() * (GUIDED_CLOZE_MAX - GUIDED_CLOZE_MIN + 1))));
  const picked: GuidedCloze[] = [];
  const rest: GuidedCloze[] = [];
  for (const entries of byPoint.values()) {
    const first = Math.floor(random() * entries.length);
    picked.push(entries[first]);
    rest.push(...entries.filter((_, index) => index !== first));
  }
  while (picked.length < wanted && rest.length > 0) {
    picked.push(...rest.splice(Math.floor(random() * rest.length), 1));
  }
  return picked;
}

function cardOf(item: GuidedItem | null): string | null {
  return item && (item.kind === "new_word" || item.kind === "card_step") ? item.cardId : null;
}

function mixedPointOf(item: GuidedItem | null | undefined): string | null {
  return item && "pointId" in item ? item.pointId : null;
}

/** True when `next` may not follow `last` while another item is ready (order rule 4). */
function clashes(last: GuidedItem | null, next: GuidedItem): boolean {
  const lastCard = cardOf(last);
  if (lastCard !== null && next.kind === "card_step" && next.cardId === lastCard) return true;
  const lastPoint = mixedPointOf(last);
  return lastPoint !== null && mixedPointOf(next) === lastPoint;
}

/** The queue of a Guided lesson for a learner who answers everything right. */
export function buildGuidedPlan(input: GuidedPlanInput): GuidedPlan {
  const { lesson, learnedCards } = input;
  const random = guidedRandom(`${input.seed}\u0000${lesson.foundationsLessonId}`);
  const points = lesson.points.filter((point) => !input.learnedPoints.has(point.pointId));
  const pointIds = points.map((point) => point.pointId);
  const wordCards = guidedWordCards(lesson, learnedCards, pointIds);
  const wordCardSet = new Set(wordCards);
  const sequence = gauntletStepSequence(input.typingEnabled !== false);
  const cardSteps = sequence.filter((kind) => !INTRODUCED_STEPS.includes(kind));
  const cloze = pickCloze(lesson, input, wordCardSet, new Set(pointIds), random);
  // The card steps come from the gauntlet's own queue: every word card starts past its flip steps,
  // has one live step at a time, and gets its next step when the live one passes.
  let gauntlet = initQueue(wordCards.length, new Set(wordCards.map((_, index) => index)));
  const progress = wordCards.map((_, index) => initTermProgress(index, true));

  const words = (pairs: Array<{ surface: string; cardId: string }>): GuidedWord[] =>
    pairs.map((pair) => ({ ...pair, state: wordState(pair.cardId, learnedCards, wordCardSet) }));

  const shown = new Set<string>();
  const fragmentsDone = new Map<string, number>(pointIds.map((pointId) => [pointId, 0]));
  const explained = new Set<string>();
  const practiceDone = new Set<string>();
  const clozeDone = new Set<string>();
  const usable = (cardId: string) => learnedCards.has(cardId) || shown.has(cardId) || !wordCardSet.has(cardId);
  const known = (cardId: string) => learnedCards.has(cardId) || shown.has(cardId);
  // R3: the closing practice waits until every practice item of every point in play is played.
  const allPracticeDone = () => points.every((point) => point.practice.every((entry) => practiceDone.has(entry.instance.exerciseInstanceId)));

  const items: GuidedItem[] = [];
  let nextWord = 0;
  let last: GuidedItem | null = null;

  for (;;) {
    const ready: GuidedItem[] = [];
    const live = gauntlet.filter((entry) => shown.has(wordCards[entry.termIndex]));
    for (const entry of live) {
      const cardId = wordCards[entry.termIndex];
      ready.push({ kind: "card_step", key: `card_step:${cardId}:${entry.kind}:1`, cardId, step: entry.kind, attempt: 1 });
    }
    if (nextWord < wordCards.length && live.length < GUIDED_OPEN_CARDS) {
      ready.push({ kind: "new_word", key: `new_word:${wordCards[nextWord]}`, cardId: wordCards[nextWord] });
    }
    for (const [position, point] of points.entries()) {
      // R2: a later point waits until every practice item of the earlier points is played.
      if (!points.slice(0, position).every((earlier) => earlier.practice.every((entry) => practiceDone.has(entry.instance.exerciseInstanceId)))) continue;
      const done = fragmentsDone.get(point.pointId) ?? 0;
      if (done < point.fragments.length && explained.has(point.pointId) && fragmentCards(point, done).every(usable)) {
        const parts = point.fragments[done].parts.flatMap((part) => (part.cardId ? [{ surface: part.surface, cardId: part.cardId }] : []));
        ready.push({ kind: "fragment", key: `fragment:${point.pointId}:${done}`, pointId: point.pointId, index: done, words: words(parts) });
      }
      if (!explained.has(point.pointId)) {
        ready.push({ kind: "explanation", key: `explanation:${point.pointId}`, pointId: point.pointId });
      }
      if (explained.has(point.pointId) && done === point.fragments.length) {
        point.practice.forEach((entry, index) => {
          const itemId = entry.instance.exerciseInstanceId;
          if (!practiceDone.has(itemId) && practiceCards(point, index).every(usable)) {
            ready.push({ kind: "practice", key: `practice:${point.pointId}:${itemId}:1`, pointId: point.pointId, index, itemId, attempt: 1, words: words(practiceCardSurfaces(point, index)) });
          }
        });
      }
    }
    for (const entry of cloze) {
      if (!clozeDone.has(entry.sentenceId) && entry.cardIds.every(known) && allPracticeDone()) {
        ready.push({ kind: "cloze", key: `cloze:${entry.sentenceId}`, pointId: entry.testsPoint, sentenceId: entry.sentenceId });
      }
    }
    if (ready.length === 0) break;

    const allowed = ready.filter((item) => !clashes(last, item));
    const pool = allowed.length > 0 ? allowed : ready;
    const weight = pool.reduce((sum, item) => sum + PICK_WEIGHT[item.kind], 0);
    let roll = random() * weight;
    let picked = pool[pool.length - 1];
    for (const item of pool) {
      roll -= PICK_WEIGHT[item.kind];
      if (roll < 0) {
        picked = item;
        break;
      }
    }

    items.push(picked);
    last = picked;
    switch (picked.kind) {
      case "new_word":
        shown.add(picked.cardId);
        nextWord += 1;
        break;
      case "card_step": {
        const term = wordCards.indexOf(picked.cardId);
        const moved = advance(gauntlet, gauntlet.findIndex((entry) => entry.termIndex === term), progress[term], true, sequence);
        gauntlet = moved.queue;
        progress[term] = moved.progress;
        break;
      }
      case "fragment":
        fragmentsDone.set(picked.pointId, picked.index + 1);
        break;
      case "explanation":
        explained.add(picked.pointId);
        break;
      case "practice":
        practiceDone.add(picked.itemId);
        break;
      case "cloze":
        clozeDone.add(picked.sentenceId);
        break;
    }
  }

  return {
    lessonId: lesson.foundationsLessonId,
    seed: input.seed,
    accessMode: input.accessMode,
    cardSteps,
    wordCards,
    pointIds,
    clozeSentenceIds: cloze.map((entry) => entry.sentenceId),
    items,
  };
}

// ---------------------------------------------------------------------------
// The session's moves
// ---------------------------------------------------------------------------

/** One practice item gets one second chance (PLAYER.md, "second chance"). */
export const GUIDED_PRACTICE_ATTEMPTS = 2;

export interface GuidedSessionState {
  seed: string;
  cardSteps: GauntletStepKind[];
  /** The items still to play; the first one is the current item. */
  queue: GuidedItem[];
  /** The items played so far, in order. */
  played: GuidedItem[];
  /** How many moves have been made (it seeds where a missed item returns). */
  moves: number;
  /** The points whose first fragment was finished in this session. */
  metPoints: string[];
  /** The points learned in this session. */
  learnedPoints: string[];
  /** The cards that passed their last step in this session. */
  graduatedCards: string[];
  /** Wrong card steps per card (it sets the card's first rating, as in the gauntlet). */
  cardMisses: Record<string, number>;
  /** Per point, the practice items answered right. */
  practiceRight: Record<string, string[]>;
  /** Per point, the practice items that used up their attempts without a right answer. */
  practiceFailed: Record<string, string[]>;
  /** Per point that took "I know this": the practice items still to answer first time, or `missed`. */
  knowThis: Record<string, { pending: string[]; missed: boolean }>;
  /** The practice items each point must answer right to be learned. */
  practiceOf: Record<string, string[]>;
}

export function startGuidedSession(plan: GuidedPlan, lesson: GuidedLesson): GuidedSessionState {
  const practiceOf: Record<string, string[]> = {};
  for (const point of lesson.points) {
    if (plan.pointIds.includes(point.pointId)) practiceOf[point.pointId] = point.practice.map((entry) => entry.instance.exerciseInstanceId);
  }
  return {
    seed: plan.seed,
    cardSteps: [...plan.cardSteps],
    queue: [...plan.items],
    played: [],
    moves: 0,
    metPoints: [],
    learnedPoints: [],
    graduatedCards: [],
    cardMisses: {},
    practiceRight: {},
    practiceFailed: {},
    knowThis: {},
    practiceOf,
  };
}

export function currentGuidedItem(state: GuidedSessionState): GuidedItem | null {
  return state.queue[0] ?? null;
}

export function guidedSessionDone(state: GuidedSessionState): boolean {
  return state.queue.length === 0;
}

function step(state: GuidedSessionState): { item: GuidedItem; next: GuidedSessionState } {
  const item = state.queue[0];
  if (!item) throw new Error("Guided session: no current item");
  return { item, next: { ...state, queue: state.queue.slice(1), played: [...state.played, item], moves: state.moves + 1 } };
}

/** Where a returning item goes: a seeded place from `from` to `to` (both inclusive, counted in the queue). */
function place(state: GuidedSessionState, from: number, to: number): number {
  if (to <= from) return Math.max(0, Math.min(from, to));
  return from + Math.floor(guidedRandom(`${state.seed}\u0000return\u0000${state.moves}`)() * (to - from + 1));
}

function insertAt<T>(values: readonly T[], index: number, value: T): T[] {
  return [...values.slice(0, index), value, ...values.slice(index)];
}

/** Continue from a screen that asks nothing: a new-word screen, a fragment or an explanation card. */
export function continueGuided(state: GuidedSessionState): GuidedSessionState {
  const { item, next } = step(state);
  if (item.kind !== "new_word" && item.kind !== "fragment" && item.kind !== "explanation") {
    throw new Error(`Guided session: ${item.kind} needs an answer`);
  }
  const marks = (item.kind === "fragment" && item.index === 0) || item.kind === "explanation";
  if (marks && !next.metPoints.includes(item.pointId)) {
    return { ...next, metPoints: [...next.metPoints, item.pointId] };
  }
  return next;
}

function pointLearnedNow(state: GuidedSessionState, pointId: string): boolean {
  const right = state.practiceRight[pointId] ?? [];
  return (state.practiceOf[pointId] ?? []).every((itemId) => right.includes(itemId));
}

/**
 * Answer the current item (a card step, a practice item or a cloze sentence).
 *
 * - A wrong card step comes back later, before the card's next step, as the
 *   gauntlet re-queues it. A right last step graduates the card.
 * - A wrong practice item gets one second chance later in the session. The
 *   point is learned when every one of its practice items has been answered
 *   right.
 * - A cloze sentence counts only inside the session: it never comes back.
 */
export function answerGuided(state: GuidedSessionState, correct: boolean): GuidedSessionState {
  const { item, next } = step(state);
  if (item.kind === "card_step") {
    if (correct) {
      const last = item.step === next.cardSteps[next.cardSteps.length - 1];
      return last ? { ...next, graduatedCards: [...next.graduatedCards, item.cardId] } : next;
    }
    const later = next.queue.filter((entry) => entry.kind === "card_step" && entry.cardId === item.cardId);
    const others = next.queue.filter((entry) => !later.includes(entry));
    const retry: GuidedItem = { ...item, attempt: item.attempt + 1, key: `card_step:${item.cardId}:${item.step}:${item.attempt + 1}` };
    const firstLater = later.length > 0 ? next.queue.indexOf(later[0]) : others.length;
    const at = place(next, Math.min(1, others.length), Math.max(Math.min(1, others.length), Math.min(firstLater, others.length)));
    let queue = insertAt(others, at, retry);
    let lastOfCard = at;
    for (const entry of later) {
      // The card's later steps keep their order after the retry, with another item between when there is one.
      const was = next.queue.indexOf(entry) + 1;
      const index = Math.min(queue.length, Math.max(was, lastOfCard + 2));
      queue = insertAt(queue, index, entry);
      lastOfCard = index;
    }
    return { ...next, queue, cardMisses: { ...next.cardMisses, [item.cardId]: (next.cardMisses[item.cardId] ?? 0) + 1 } };
  }
  if (item.kind === "practice") {
    return answerPractice(next, item, correct);
  }
  if (item.kind === "cloze") return next;
  throw new Error(`Guided session: ${item.kind} takes no answer`);
}

/**
 * Where a missed practice item may come back to at the latest (R2 and R3): the index of the first queue
 * entry that is a closing item or an item of another point, else the end of the queue.
 */
function retryBound(queue: readonly GuidedItem[], pointId: string): number {
  const at = queue.findIndex((entry) => entry.kind === "cloze" || (mixedPointOf(entry) !== null && mixedPointOf(entry) !== pointId));
  return at === -1 ? queue.length : at;
}

function answerPractice(next: GuidedSessionState, item: Extract<GuidedItem, { kind: "practice" }>, correct: boolean): GuidedSessionState {
  const trial = next.knowThis[item.pointId];
  const pending = trial ? trial.pending.filter((itemId) => itemId !== item.itemId) : [];
  let state = next;
  if (correct) {
    const right = [...(state.practiceRight[item.pointId] ?? []), item.itemId];
    state = { ...state, practiceRight: { ...state.practiceRight, [item.pointId]: right } };
  } else if (item.attempt < GUIDED_PRACTICE_ATTEMPTS) {
    const retry: GuidedItem = { ...item, attempt: item.attempt + 1, key: `practice:${item.pointId}:${item.itemId}:${item.attempt + 1}` };
    const to = retryBound(state.queue, item.pointId);
    let at = place(state, Math.min(2, to), to);
    while (at < to && (mixedPointOf(state.queue[at - 1]) === item.pointId || mixedPointOf(state.queue[at]) === item.pointId)) at += 1;
    state = { ...state, queue: insertAt(state.queue, at, retry) };
  } else {
    state = { ...state, practiceFailed: { ...state.practiceFailed, [item.pointId]: [...(state.practiceFailed[item.pointId] ?? []), item.itemId] } };
  }

  if (trial && !trial.missed) {
    if (!correct) {
      // "I know this" failed: the remaining fragments play in order, after their new-word screens.
      const fragments = state.queue.filter((entry): entry is Extract<GuidedItem, { kind: "fragment" }> => entry.kind === "fragment" && entry.pointId === item.pointId);
      const cards = new Set(fragments.flatMap((entry) => entry.words.map((word) => word.cardId)));
      const screens = state.queue.filter((entry) => entry.kind === "new_word" && cards.has(entry.cardId));
      const front: GuidedItem[] = [...screens, ...fragments];
      const others = state.queue.filter((entry) => !front.includes(entry));
      state = { ...state, queue: [...front, ...others], knowThis: { ...state.knowThis, [item.pointId]: { pending, missed: true } } };
    } else if (pending.length === 0) {
      // Every item right first time: the remaining fragments are dropped.
      const queue = state.queue.filter((entry) => !(entry.kind === "fragment" && entry.pointId === item.pointId));
      state = { ...state, queue, knowThis: { ...state.knowThis, [item.pointId]: { pending, missed: false } } };
    } else {
      state = { ...state, knowThis: { ...state.knowThis, [item.pointId]: { pending, missed: false } } };
    }
  }
  if (correct && pointLearnedNow(state, item.pointId) && !state.learnedPoints.includes(item.pointId)) {
    state = { ...state, learnedPoints: [...state.learnedPoints, item.pointId] };
  }
  return state;
}

/**
 * "I know this" on a point's explanation card: the card is left, and the
 * point's practice items move to the front (after the new-word screens of
 * any card they use that has not had one). If every one is answered right
 * first time, the point is learned and its remaining fragments are dropped.
 * On a miss the remaining fragments play next, in order, and the missed items
 * get their second chances (see `answerGuided`).
 */
export function knowThis(state: GuidedSessionState): GuidedSessionState {
  const { item, next } = step(state);
  if (item.kind !== "explanation") throw new Error(`Guided session: "I know this" belongs to an explanation card, not to ${item.kind}`);
  const practice = next.queue.filter((entry) => entry.kind === "practice" && entry.pointId === item.pointId);
  // Order rule 1 still holds: a card these items use gets its new-word screen first.
  const cards = new Set(practice.flatMap((entry) => (entry.kind === "practice" ? entry.words.map((word) => word.cardId) : [])));
  const screens = next.queue.filter((entry) => entry.kind === "new_word" && cards.has(entry.cardId));
  const front = [...screens, ...practice];
  const others = next.queue.filter((entry) => !front.includes(entry));
  const pending = practice.flatMap((entry) => (entry.kind === "practice" ? [entry.itemId] : []));
  const metPoints = next.metPoints.includes(item.pointId) ? next.metPoints : [...next.metPoints, item.pointId];
  return { ...next, metPoints, queue: [...front, ...others], knowThis: { ...next.knowThis, [item.pointId]: { pending, missed: false } } };
}

/** True when the point has been learned in this session. */
export function guidedPointLearned(state: GuidedSessionState, pointId: string): boolean {
  return state.learnedPoints.includes(pointId);
}
