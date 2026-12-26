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

/** The order deriveLearningSteps replays evidence in. Exported so the scheduler's
 *  incremental state (learningStepPresence) uses the very same order. */
export function compareLearningStepOrder(a: ReviewEvent, b: ReviewEvent): number {
  return a.ts === b.ts ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : (a.ts < b.ts ? -1 : 1);
}

/**
 * Incremental twin of `deriveLearningSteps(prefix, lang, epoch).has(concept)` for ONE
 * concept, where `prefix` only grows by appending. Callers pass only events that
 * deriveLearningSteps would admit for (lang, epoch), all with the same concept.
 *
 * Presence after that replay is decided by the LAST "decisive" event in
 * compareLearningStepOrder order: a graduation opens a pending step, and an ordinary
 * outcome (payload.step !== true) closes it. Other step events (immediate_review,
 * unnamed steps) never change presence. The sort is stable, so on a comparator tie
 * the later-added event is later. That is why `>= 0` is used below.
 */
export function learningStepPresence(): { add(event: ReviewEvent): void; active(): boolean } {
  let decisive: ReviewEvent | null = null;
  const isGraduation = (event: ReviewEvent) =>
    event.payload?.step === true && event.payload.learning_step === "graduation";
  return {
    add(event) {
      if (!isGraduation(event) && event.payload?.step === true) return;
      if (decisive === null || compareLearningStepOrder(event, decisive) >= 0) decisive = event;
    },
    active() {
      return decisive !== null && isGraduation(decisive);
    },
  };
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
    .sort(compareLearningStepOrder);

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
