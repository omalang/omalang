/**
 * The game-like facts of a grammar bite (PLAYER.md section 3; F5): the bite
 * bar, the run counter, second chances and the closing round.
 *
 * Everything here is display only, derived from the bite's plan and the
 * attempts already recorded. Nothing changes scheduling, the learned events
 * or the lake count; a second chance is one more recorded attempt of the same
 * item, as a retry always was.
 */

import type { GrammarBitePlan } from "./grammarBite";

export interface BiteAttempt {
  exerciseInstanceId: string;
  firstAttempt: boolean;
  outcome: "correct" | "incorrect" | "revealed";
}

// ---------------------------------------------------------------------------
// The bite bar: one segment per screen
// ---------------------------------------------------------------------------

/** Pages, new-word screens, cards and closing items. The closing opening is not a screen of its own. */
export function biteBarSegments(plan: GrammarBitePlan): number {
  return plan.chunks.reduce((sum, chunk) => sum + 1 + chunk.newWordCardIds.length, 0) + plan.itemCount;
}

export interface BiteBarPosition {
  /** The next first-pass item (the one on screen, or about to be). */
  index: number;
  /** The item on screen has its answer (its segment is full). */
  answered: boolean;
  /** A chunk's page is open: that chunk, else null. */
  pageOpen: number | null;
  /** A new-word screen is open: its chunk and place. */
  newWord: { chunk: number; at: number } | null;
  finished: boolean;
}

/** How many segments are full. A second chance fills nothing: its item's segment is full already. */
export function biteBarFilled(plan: GrammarBitePlan, position: BiteBarPosition): number {
  if (position.finished) return biteBarSegments(plan);
  let filled = Math.min(plan.itemCount, position.index + (position.answered ? 1 : 0));
  plan.chunks.forEach((chunk, at) => {
    if (position.index < chunk.start) return;
    const inside = position.index > chunk.start;
    // A page shown again on reopening inside its chunk was read before.
    if (inside || position.pageOpen !== at) filled += 1;
    if (inside) filled += chunk.newWordCardIds.length;
    else if (position.pageOpen !== at) {
      filled += position.newWord?.chunk === at ? position.newWord.at : chunk.newWordCardIds.length;
    }
  });
  return filled;
}

// ---------------------------------------------------------------------------
// The run counter
// ---------------------------------------------------------------------------

export const RUN_SHOWN_FROM = 3;

export interface BiteRun {
  /** Correct first answers in a row, now. */
  current: number;
  best: number;
}

/**
 * First-try answers only: a correct one adds to the run, a miss or a shown
 * answer ends it. A second-chance answer neither adds nor ends.
 */
export function biteRun(evidence: readonly BiteAttempt[]): BiteRun {
  let current = 0;
  let best = 0;
  for (const attempt of evidence) {
    if (!attempt.firstAttempt) continue;
    current = attempt.outcome === "correct" ? current + 1 : 0;
    if (current > best) best = current;
  }
  return { current, best };
}

/** 0: no chip. 1: from 3. 2: from 5 (larger). 3: from 8 (its own colour). */
export function biteRunTier(run: number): 0 | 1 | 2 | 3 {
  return run >= 8 ? 3 : run >= 5 ? 2 : run >= RUN_SHOWN_FROM ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Second chances
// ---------------------------------------------------------------------------

/** The first and one-past-last item of the section (a chunk or the closing round) that holds `index`. */
export function biteSectionRange(plan: GrammarBitePlan, index: number): { start: number; end: number } {
  if (index >= plan.closing.start) return { start: plan.closing.start, end: plan.itemCount };
  for (let at = plan.chunks.length - 1; at >= 0; at -= 1) {
    const chunk = plan.chunks[at];
    if (index >= chunk.start) return { start: chunk.start, end: chunk.start + chunk.count };
  }
  return { start: 0, end: plan.chunks[0]?.count ?? 0 };
}

/**
 * The items to ask once more when the section that holds `index` ends: those
 * whose first answer was not correct (a shown answer too) and that have had no
 * second attempt. In lesson order. One return per item.
 */
export function biteSecondChances(
  plan: GrammarBitePlan,
  itemIds: readonly string[],
  evidence: readonly BiteAttempt[],
  index: number
): number[] {
  const { start, end } = biteSectionRange(plan, index);
  const queue: number[] = [];
  for (let at = start; at < end; at += 1) {
    const attempts = evidence.filter((attempt) => attempt.exerciseInstanceId === itemIds[at]);
    if (attempts.length === 1 && attempts[0].outcome !== "correct") queue.push(at);
  }
  return queue;
}

// ---------------------------------------------------------------------------
// The closing round
// ---------------------------------------------------------------------------

export interface BiteRound {
  /** Dots: the closing items. */
  total: number;
  /** Closing items with a first answer. */
  done: number;
  /** Every closing item answered, each right the first time. */
  clean: boolean;
}

export function biteRound(plan: GrammarBitePlan, itemIds: readonly string[], evidence: readonly BiteAttempt[]): BiteRound {
  const ids = itemIds.slice(plan.closing.start, plan.itemCount);
  const first = new Map<string, BiteAttempt>();
  for (const attempt of evidence) {
    if (attempt.firstAttempt && !first.has(attempt.exerciseInstanceId)) first.set(attempt.exerciseInstanceId, attempt);
  }
  const done = ids.filter((id) => first.has(id)).length;
  return {
    total: ids.length,
    done,
    clean: ids.length > 0 && ids.every((id) => first.get(id)?.outcome === "correct"),
  };
}
