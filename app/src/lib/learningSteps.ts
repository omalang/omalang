import type { ReviewEvent, ReviewStepPayload } from "./events";
import { isClozeReviewEvent } from "./events";
import { ConvertStepUnitToMinutes } from "ts-fsrs";

/** Canonical pre-FSRS ladder, shared by due derivation and grade previews. */
export const PRE_FSRS_LEARNING_STEPS = ["15m", "8h"] as const;
const MINUTE_MS = 60 * 1000;
export const IMMEDIATE_REVIEW_DELAY_MS =
  ConvertStepUnitToMinutes(PRE_FSRS_LEARNING_STEPS[0]) * MINUTE_MS;
export const FIRST_FSRS_REVIEW_DELAY_MS =
  ConvertStepUnitToMinutes(PRE_FSRS_LEARNING_STEPS[1]) * MINUTE_MS;

export type PendingLearningPhase =
  | "immediate_review"
  | "first_fsrs_review";

export interface PendingLearningStep {
  phase: PendingLearningPhase;
  dueAt: number;
}

export function graduationStepPayload(
  immediateReview: boolean
): ReviewStepPayload {
  return {
    step: true,
    learning_step: "graduation",
    immediate_review: immediateReview,
  };
}

export function immediateReviewStepPayload(): ReviewStepPayload {
  return { step: true, learning_step: "immediate_review" };
}

function eventLanguage(event: ReviewEvent): string {
  return event.lang ?? "sv";
}

function afterEpoch(event: ReviewEvent, epoch?: string): boolean {
  return epoch === undefined || event.ts >= epoch;
}

/**
 * Derive the pending pre-FSRS phase from immutable review evidence.
 *
 * Due times are anchored to the graduation event's real timestamp. The admin
 * clock offset is intentionally ignored here; due selection compares this
 * absolute dueAt with schedulingNow(), which is the sanctioned scheduling
 * lens. A later ordinary review event ends the pre-FSRS phase and initializes
 * FSRS through scheduler replay.
 */
export function deriveLearningSteps(
  events: readonly ReviewEvent[],
  lang: string,
  epoch?: string
): Map<string, PendingLearningStep> {
  const ordered = events
    .filter(
      (event) =>
        eventLanguage(event) === lang &&
        afterEpoch(event, epoch) &&
        typeof event.concept === "string" &&
        event.concept.length > 0 &&
        !Number.isNaN(Date.parse(event.ts)) &&
        // Cloze reviews carry a cloze_item_key in `concept`, not a nid, and
        // must never end a flashcard's pre-FSRS phase (their lane has no
        // learning steps at all). Same predicate as scheduler.isReplayableEvent.
        !isClozeReviewEvent(event)
    )
    .sort((a, b) =>
      a.ts === b.ts ? a.id.localeCompare(b.id) : a.ts.localeCompare(b.ts)
    );

  const active = new Map<
    string,
    { graduatedAt: number; immediatePlanned: boolean; immediateDone: boolean }
  >();

  for (const event of ordered) {
    if (
      event.payload?.step === true &&
      event.payload.learning_step === "graduation"
    ) {
      active.set(event.concept, {
        graduatedAt: Date.parse(event.ts),
        immediatePlanned: event.payload.immediate_review === true,
        immediateDone: false,
      });
      continue;
    }

    const pending = active.get(event.concept);
    if (!pending) continue;
    if (
      event.payload?.step === true &&
      event.payload.learning_step === "immediate_review"
    ) {
      pending.immediateDone = true;
    } else if (event.payload?.step !== true) {
      active.delete(event.concept);
    }
  }

  const result = new Map<string, PendingLearningStep>();
  for (const [concept, pending] of active) {
    const needsImmediate = pending.immediatePlanned && !pending.immediateDone;
    result.set(concept, {
      phase: needsImmediate ? "immediate_review" : "first_fsrs_review",
      dueAt:
        pending.graduatedAt +
        (needsImmediate
          ? IMMEDIATE_REVIEW_DELAY_MS
          : FIRST_FSRS_REVIEW_DELAY_MS),
    });
  }
  return result;
}
