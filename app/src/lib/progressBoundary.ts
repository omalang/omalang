import type { AnyEvent, ProgressResetEvent } from "./events";

/**
 * Replay ignores review and mark_known events before this time. Resetting progress can move the effective epoch
 * later at runtime — see progressEpoch(). report_error events are NOT
 * progress and are never filtered by the epoch (reported cards stay hidden
 * until fixed — a shipped content fix restores them, independent of any
 * progress reset).
 */
export const PROGRESS_EPOCH_FLOOR = "2026-07-07T18:10:25Z";

export function resetAppliesTo(reset: Pick<ProgressResetEvent, "lang">, lang: string): boolean {
  return reset.lang === undefined || reset.lang === lang;
}

export function resetEpochFor(events: Iterable<{ type: string; ts?: string; lang?: string }> | undefined, lang: string): string {
  let epoch = PROGRESS_EPOCH_FLOOR;
  for (const event of events ?? []) {
    if (event.type === "progress_reset" && typeof event.ts === "string" && event.ts > epoch && resetAppliesTo(event, lang)) epoch = event.ts;
  }
  return epoch;
}

export const PROGRESS_EVENT_TYPES: Readonly<Record<AnyEvent["type"], boolean>> = {
  review: true,
  attempt: true,
  mark_known: true,
  mark_unknown: true,
  custom_add: true,
  custom_remove: true,
  setting_changed: false,
  set_relevance: true, // a reset also clears word-relevance marks
  set_personal_adjustment: true, // a reset also clears placement adjustments
  grammar_lesson_completed: true,
  grammar_step_completed: true,
  grammar_attempt: true,
  grammar_lesson_completed_v2: true,
  grammar_concept_review_completed: true,
  grammar_record_completed: true,
  grammar_point_met: true,
  grammar_point_learned: true,
  guided_checked_card_completed: true,
  report_error: false,
  report_retract: false,
  pathway_unlock: true,
  pathway_reveal_seen: true,
  lesson_reached: true,
  progress_reset: false,
  checkpoint_reached: true,
  checkpoint_seen: true,
  checkpoint_words: true,
  checkpoint_sentences: true,
  sentence_exposed: true,
  sentence_practice: true,
  pedagogy_judgment: false,
  curation_decision: false,
};

export function progressSince<T extends { type: string; ts?: string }>(events: readonly T[], epoch: string): T[] {
  return events.filter(event => PROGRESS_EVENT_TYPES[event.type as AnyEvent["type"]] !== true ||
    (typeof event.ts === "string" && event.ts >= epoch));
}
