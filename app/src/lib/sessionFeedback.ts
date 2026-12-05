export type SessionFeedbackOutcome = "correct" | "wrong";

/**
 * Quick review: a correct answer moves on at once, after only the shortest
 *  beat that still registers the tap.
 */
export const QUICK_REVIEW_DWELL_MS = 250;
export const AFFIRMATION_WORDS = [
  "Nice!",
  "Got it!",
  "Perfect!",
  "That’s it!",
] as const;

export function affirmationForIndex(index: number): string {
  const normalized = Number.isFinite(index) ? Math.trunc(index) : 0;
  const position =
    ((normalized % AFFIRMATION_WORDS.length) + AFFIRMATION_WORDS.length) %
    AFFIRMATION_WORDS.length;
  return AFFIRMATION_WORDS[position];
}
