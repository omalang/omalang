import type { Rating } from "./events";
import { reviewPassRating } from "./reviewEngine";

export interface ItemOutcomeState {
  misses: number;
  failureRecorded: boolean;
  reviewRecorded?: boolean;
}

export interface EngineAttemptInput {
  mode: "mc" | "typed";
  correct: boolean;
  hintUsed: boolean;
  recording: boolean;
}

export interface EngineAttemptDecision {
  next: ItemOutcomeState;
  action: "requeue" | "retire";
  confirmedFailure: boolean;
  /** The one transition, if any, that should advance FSRS. */
  fsrsRating?: Rating;
  /** Rating shown in the session summary once the item retires. */
  summaryRating?: Rating;
}

export function initialItemOutcome(): ItemOutcomeState {
  return { misses: 0, failureRecorded: false };
}

/** Pure evidence-to-rating adapter. Analytical attempts are logged elsewhere. */
export function decideEngineAttempt(
  state: ItemOutcomeState,
  input: EngineAttemptInput
): EngineAttemptDecision {
  if (input.correct) {
    const passRating = reviewPassRating(
      input.mode,
      input.hintUsed,
      state.misses > 0
    );
    return {
      next: state,
      action: "retire",
      confirmedFailure: false,
      ...(!input.recording || state.failureRecorded
        ? {}
        : { fsrsRating: passRating }),
      summaryRating: state.failureRecorded ? 1 : passRating,
    };
  }

  const misses = state.misses + 1;
  const nowConfirmed =
    input.recording &&
    !state.failureRecorded &&
    (input.mode === "mc" || misses >= 2);
  const next: ItemOutcomeState = {
    ...state,
    misses,
    failureRecorded: state.failureRecorded || nowConfirmed,
  };

  return {
    next,
    action: "requeue",
    confirmedFailure: nowConfirmed,
    ...(nowConfirmed ? { fsrsRating: 1 as Rating } : {}),
  };
}

/** Gender is supporting grammatical evidence, not a lexical recall grade.
 * A miss requeues the exercise and is logged, but never creates an FSRS
 * Again. Passing retires the word from this session without moving due state. */
export function decideGenderAttempt(
  state: ItemOutcomeState,
  _correct: boolean
): EngineAttemptDecision {
  return {
    next: state,
    action: "requeue",
    confirmedFailure: false,
  };
}
