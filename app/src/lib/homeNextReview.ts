import { schedulingNow } from "./clock";
import type { CourseStateSummary } from "./courseState";

/** When the next review comes: the earliest of the words and of `others`, the due times of grammar and sentences. */
export function nextReviewAt(summary: CourseStateSummary, others: readonly number[] = []): number | null {
  const now = schedulingNow();
  const word = nextWordAt(summary, now);
  return others.reduce<number | null>((next, at) => Number.isFinite(at) && at > now && (next === null || at < next) ? at : next, word);
}

function nextWordAt(summary: CourseStateSummary, now: number): number | null {
  // expiresAt is already the earliest due time after generatedAt.
  if (summary.generatedAt <= now && now < summary.expiresAt) {
    return Number.isFinite(summary.expiresAt) ? summary.expiresAt : null;
  }
  let next: number | null = null;
  for (const card of summary.schedulerByNid.values()) {
    if (card.dueAt !== null && card.dueAt > now && (next === null || card.dueAt < next)) next = card.dueAt;
  }
  return next;
}
