// The pause before an answer is marked.
export const MARK_BEAT_MS = 200;
// The mark's ease-in duration.
export const MARK_EASE_MS = 180;
// Ignore input carried over from submitting an answer.
export const MARK_INPUT_GUARD_MS = 250;
export const MARK_EASE_VAR = "--lk-mark-ease";

export function withinMarkGuard(since: number | null, now: number): boolean {
  return since !== null && now - since < MARK_INPUT_GUARD_MS;
}
