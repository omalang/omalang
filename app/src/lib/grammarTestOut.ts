// Test-out of a grammar bite (PLAYER.md section 3, item 12).
//
// "I know this" on a bite's first page runs only the closing round. Every
// closing item right at the first attempt: the lesson completes through the
// same save as a lesson played in full, with the closing answers as its
// evidence. A miss or a shown answer ends the test-out and the bite starts at
// its first part. Nothing of a test-out is stored before it is passed.

import type { GrammarBitePlan } from "./grammarBite";
import type { BiteAttempt } from "./grammarBiteRun";

/**
 * App's verify (B4, 2026-11-19): a passed test-out is marked with the optional
 * key `tested_out: true` on `grammar_lesson_completed_v2`, so readers can leave
 * out the word introductions a test-out skips. The writer path is in place
 * (save state -> progress saver -> completeLesson -> the event).
 *
 * READER FIRST: the shared sync validator and the PSP1 schema hold a closed key
 * list for this event and reject an unknown key today. This one constant stays
 * off until both accept `tested_out`; then it is turned on. While it is off no
 * event carries the key.
 */
export const TESTED_OUT_FLAG: boolean = false;

/** The button shows on the first page of a bite nobody has started, once per visit. */
export function testOutOffered(
  plan: GrammarBitePlan,
  state: { chunk: number | null; index: number; attempts: number; used: boolean }
): boolean {
  return plan.closing.count > 0 && state.chunk === 0 && state.index === 0 && state.attempts === 0 && !state.used;
}

/** A miss or a shown answer: the test-out is over and the bite starts. */
export function testOutMissed(evidence: readonly BiteAttempt[]): boolean {
  return evidence.some((attempt) => attempt.outcome !== "correct");
}

/**
 * True when the evidence is a passed test-out: one attempt per closing item,
 * each right at the first attempt, and no attempt on any other item. It reads
 * the evidence only, so a lesson reopened on its end screen is told apart from
 * one played in full without a stored flag.
 */
export function testOutPassed(
  plan: GrammarBitePlan,
  itemIds: readonly string[],
  evidence: readonly BiteAttempt[]
): boolean {
  const closing = itemIds.slice(plan.closing.start, plan.closing.start + plan.closing.count);
  if (closing.length === 0 || evidence.length !== closing.length) return false;
  return closing.every((id) => {
    const attempts = evidence.filter((attempt) => attempt.exerciseInstanceId === id);
    return attempts.length === 1 && attempts[0].firstAttempt && attempts[0].outcome === "correct";
  });
}

/**
 * The save state, marked when its evidence is a passed test-out and the flag is
 * on. It reads the evidence only, so the first save, a retry and a completion
 * retried after a reload are all marked alike.
 */
export function withTestedOut<State extends { evidence: readonly BiteAttempt[] }>(
  plan: GrammarBitePlan | null | undefined,
  itemIds: readonly string[],
  state: State,
  flag: boolean = TESTED_OUT_FLAG
): State & { testedOut?: true } {
  return flag && plan && testOutPassed(plan, itemIds, state.evidence) ? { ...state, testedOut: true } : state;
}
