import type { ReviewMode } from "./events";

/**
 * Recall means the answer was hidden until the learner committed (V1).
 * Cloze modes never reach the flashcard lane; a missing or unknown mode is not recall.
 */
export const RECALL_MODES: ReadonlySet<ReviewMode> = new Set<ReviewMode>([
  "flip_fwd",
  "flip_back",
  "typed",
]);

export function isRecallMode(
  mode: ReviewMode | string | null | undefined
): boolean {
  return typeof mode === "string" && RECALL_MODES.has(mode as ReviewMode);
}
