/**
 * A lesson's play order as the Learn session shows it: pure helpers, no
 * storage, no UI. The queue is the Guided runtime's (guidedSession.ts, guidedSequence.ts); the Learn session draws it.
 *
 * The Learn session counts units, not steps: a word card (all its card steps) or a P item (its fragment card, its
 * example card and its typed step). A unit is finished when no step of it is left in the queue.
 */

import { FI964, SV_TARGET } from "./guidedGateOwners";
import { pickNextIndex, type GauntletStep, type GauntletStepKind } from "./gauntlet";
import type { GuidedLesson } from "./guidedPack";
import { guidedRandom, type GuidedItem, type GuidedSessionState } from "./guidedSession";

/** The Pattern card step of a queue entry, or null when the entry is not a step of a P item. */
export type PlayOrderPatternStep = "fragment" | "example" | "typed";

/** The unit a queue entry belongs to: `card:<card id>` or `item:<P item id>`; null for an entry of neither. */
export function playOrderUnitKey(item: GuidedItem): string | null {
  switch (item.kind) {
    case "checked_card":
    case "new_word":
    case "card_step":
      return `card:${item.cardId}`;
    case "fragment":
    case "production":
      return `item:${item.pointId}`;
    default:
      return null;
  }
}

/** The progress bar's figures: units finished out of all units of the session, and the share of the current unit done. */
export function playOrderProgress(session: Pick<GuidedSessionState, "played" | "queue">): { completed: number; total: number; partial: number } {
  const all = new Set<string>();
  const open = new Set<string>();
  for (const item of session.played) {
    const key = playOrderUnitKey(item);
    if (key) all.add(key);
  }
  for (const item of session.queue) {
    const key = playOrderUnitKey(item);
    if (key) {
      all.add(key);
      open.add(key);
    }
  }
  const current = session.queue[0];
  const key = current ? playOrderUnitKey(current) : null;
  let partial = 0;
  if (key) {
    const done = session.played.filter((item) => playOrderUnitKey(item) === key).length;
    const left = session.queue.filter((item) => playOrderUnitKey(item) === key).length;
    partial = done / (done + left);
  }
  return { completed: all.size - open.size, total: all.size, partial };
}

/** The Pattern card step a P item's queue entry shows: its fragment card, its example card, or its typed step. */
export function playOrderPatternStep(item: GuidedItem): PlayOrderPatternStep | null {
  if (item.kind === "production") return "typed";
  if (item.kind === "fragment") return item.index === 0 ? "fragment" : "example";
  return null;
}

/** The steps of a word card behind the step on the screen, for the step meter. */
export function playOrderStepsDone(cardSteps: readonly GauntletStepKind[], step: GauntletStepKind): GauntletStepKind[] {
  const at = cardSteps.indexOf(step);
  return at <= 0 ? [] : cardSteps.slice(0, at);
}

/**
 * The closing figures of a session, as the Learn session's end screen takes them: the word cards learned, the word
 * cards that left the session unlearned ("I already know this word" or a report), and the session's word cards (the
 * cards with card steps; a second sense shown again has none).
 */
export function playOrderSummary(session: Pick<GuidedSessionState, "played" | "queue" | "graduatedCards">): { graduated: number; known: number; total: number } {
  const cards = new Set<string>();
  for (const item of [...session.played, ...session.queue]) {
    if (item.kind === "card_step" || (item.kind === "checked_card" && session.graduatedCards.includes(item.cardId))) cards.add(item.cardId);
  }
  const finished = new Set(session.graduatedCards);
  const left = new Set(session.queue.flatMap((item) => (item.kind === "card_step" ? [item.cardId] : [])));
  const graduated = [...cards].filter((cardId) => finished.has(cardId)).length;
  const known = [...cards].filter((cardId) => !finished.has(cardId) && !left.has(cardId)).length;
  return { graduated, known, total: cards.size };
}

/** The Learn session's word count for a lesson launch that names none (the session page's Learn branch takes 10). */
export const PLAY_ORDER_LEARN_COUNT = 10;

/**
 * How many units of a play order are open at once: the launch's word count, as the Learn session takes it (the trail
 * and Home pass the learner's Learn count), else the Learn session's own 10.
 */
export function playOrderOpenUnits(count: unknown): number {
  return typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : PLAY_ORDER_LEARN_COUNT;
}

/** What the Learn session's pacing of a play order needs beyond the session. */
export interface PlayOrderPace {
  /** Units open at once (shown and not finished): the Learn session's word count (`playOrderOpenUnits`). */
  openUnits: number;
  /** The cards learned before the session: a Pattern's required card among them counts as shown. */
  learnedCards: ReadonlySet<string>;
}

/** The units of a lesson's play order, in node order (`playOrderUnitKey`'s keys). */
function playOrderUnits(lesson: GuidedLesson): string[] {
  return (lesson.nodes ?? []).map((node) => (node.type === "pattern" ? `item:${node.pointId}` : node.phrase ? `item:${node.cardId}` : `card:${node.cardId}`));
}

/**
 * The Learn session's pacing of a play order: which queued entry is
 * shown next. The Learn session's own pick (`pickNextIndex`, gauntlet.ts) runs over the same pool the Learn session
 * keeps: one place for each unit not yet shown while fewer than `openUnits` units are open, then the next step of each
 * open unit, the one played longest ago first; never the unit just played while another is live. The play order sets
 * only which unit a new place shows: the first in node order that is ready. A Pattern is ready once every card it
 * requires has been shown in this session (its first step played, not its last, and another screen after it) or was
 * learned before. When no unit is ready, a Pattern whose cards have all been played waits one screen while another unit
 * is open; otherwise the first waiting unit is shown, so every P item still plays. Each unit keeps its own steps in their order. The
 * pick is drawn from the session's seed and move count, so a session plays the same after a reload.
 */
export function pacePlayOrder(
  session: GuidedSessionState,
  lesson: GuidedLesson,
  pace: PlayOrderPace,
  random: () => number = guidedRandom(`${session.seed}\u0000pace\u0000${session.moves}`)
): GuidedSessionState {
  // Finish earlier nodes before a checked card or the gated Pattern. Keep the
  // checked card at the front until its feedback is acknowledged.
  const boundary = session.queue.findIndex((item) => item.kind === "checked_card" ||
    (item.kind === "fragment" && (item.pointId === FI964 || item.pointId === SV_TARGET) && item.index === 0));
  if (boundary === 0) return session;
  const first = new Map<string, number>();
  const limit = boundary > 0 ? boundary : session.queue.length;
  session.queue.slice(0, limit).forEach((item, index) => {
    const key = playOrderUnitKey(item);
    if (key !== null && !first.has(key)) first.set(key, index);
  });
  if (first.size === 0) return session;
  const firstPlayed = new Map<string, number>();
  const lastPlayed = new Map<string, number>();
  session.played.forEach((item, index) => {
    const key = playOrderUnitKey(item);
    if (key === null) return;
    if (!firstPlayed.has(key)) firstPlayed.set(key, index);
    lastPlayed.set(key, index);
  });
  const order = playOrderUnits(lesson);
  const rank = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length + first.get(key)!);
  const open = [...first.keys()].filter((key) => lastPlayed.has(key)).sort((a, b) => lastPlayed.get(a)! - lastPlayed.get(b)!);
  const fresh = [...first.keys()].filter((key) => !lastPlayed.has(key)).sort((a, b) => rank(a) - rank(b));
  // A card counts as shown for a Pattern once another screen has followed its first step: a Pattern never comes straight after
  // the first sight of one of its words, so other cards come between.
  // A card that left the session ("I already know this word", skipGuidedCard) has its step in `played`, so it counts too.
  const seenBefore = (key: string) => firstPlayed.has(key) && firstPlayed.get(key)! < session.played.length - 1;
  const shown = (cardId: string) => pace.learnedCards.has(cardId) || seenBefore(`card:${cardId}`) || seenBefore(`item:${cardId}`);
  const played = (cardId: string) => pace.learnedCards.has(cardId) || firstPlayed.has(`card:${cardId}`) || firstPlayed.has(`item:${cardId}`);
  const requires = (key: string) => (lesson.nodes ?? []).find((entry) => entry.type === "pattern" && `item:${entry.pointId}` === key);
  const ready = (key: string) => {
    const node = requires(key);
    return node?.type !== "pattern" || node.requiredCardIds.every(shown);
  };
  // Only Patterns can be unready. One whose cards have all been played waits while another unit is open: its last card was the
  // screen just played, and the next screen makes it ready. One waiting on a card that is not in the session plays at once.
  const waitsOneScreen = (key: string) => {
    const node = requires(key);
    return node?.type === "pattern" && node.requiredCardIds.every(played);
  };
  const readyNow = fresh.filter(ready);
  const next = readyNow.length > 0 ? readyNow : open.length > 0 && fresh.length > 0 && waitsOneScreen(fresh[0]) ? [] : fresh.slice(0, 1);
  const openUnits = Number.isFinite(pace.openUnits) && pace.openUnits >= 1 ? pace.openUnits : PLAY_ORDER_LEARN_COUNT;
  const places = Math.min(Math.max(openUnits - open.length, 0), next.length);
  // The Learn session's pool: the places of units not yet shown first, then the open units; the pick reads only `termIndex`.
  const pool: GauntletStep[] = [
    ...Array.from({ length: places }, (_, index) => ({ termIndex: -1 - index, kind: "flip_fwd" as const })),
    ...open.map((_, index) => ({ termIndex: index, kind: "flip_fwd" as const })),
  ];
  const lastItem = session.played[session.played.length - 1];
  const last = lastItem ? open.indexOf(playOrderUnitKey(lastItem) ?? "") : -1;
  const picked = pool[pickNextIndex(pool, last === -1 ? null : last, random)];
  const unit = picked.termIndex < 0 ? next[0] : open[picked.termIndex];
  const at = first.get(unit)!;
  if (at === 0) return session;
  return { ...session, queue: [session.queue[at], ...session.queue.slice(0, at), ...session.queue.slice(at + 1)] };
}
