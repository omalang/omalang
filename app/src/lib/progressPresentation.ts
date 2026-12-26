import { State } from "ts-fsrs";
import { KNOWLEDGE_LADDER } from "./knowledgeLadder";

/** Scheduling state (FSRS maturity), not a learner-facing label. */
export type ProgressState =
  | "alreadyKnew"
  | "new"
  | "learning"
  | "reviewing"
  | "mature";

export interface ProgressDerivationInput {
  markedKnown: boolean;
  fsrsState: State | null;
  scheduledDays: number;
  reviewCount: number;
}

export type ProgressStateCounts = Record<ProgressState, number>;

export function deriveProgressState({
  markedKnown,
  fsrsState,
  scheduledDays,
}: ProgressDerivationInput): ProgressState {
  if (markedKnown) return "alreadyKnew";
  if (fsrsState === null || fsrsState === State.New) return "new";
  if (fsrsState === State.Learning || fsrsState === State.Relearning) {
    return "learning";
  }
  if (
    fsrsState === State.Review &&
    scheduledDays >= KNOWLEDGE_LADDER[4].minIntervalDays
  ) {
    return "mature";
  }
  return "reviewing";
}

export type ProgressLabel = "known" | "learning" | "new" | "alreadyKnew";

export const PROGRESS_LABEL_TEXT: Record<ProgressLabel, string> = {
  known: "Known",
  learning: "Learning",
  new: "New",
  alreadyKnew: "Already knew",
};

export const PROGRESS_STATE_EXPLANATIONS: Record<ProgressLabel, string> = {
  known: "You passed recall in the review stage.",
  learning: "In learning, or in review without current recall proof.",
  new: "Not yet in learning or review.",
  alreadyKnew: "You marked it as already known.",
};

export const PROGRESS_LABEL_ORDER: readonly ProgressLabel[] = [
  "known",
  "learning",
  "new",
  "alreadyKnew",
];

export interface ProgressLabelInput {
  fsrsState: State | null;
  activeLearning: boolean;
  proven: boolean;
  everQualified: boolean;
  markedKnown: boolean;
  reviewCount: number;
}

export function isKnownWord(
  input: Pick<ProgressLabelInput, "activeLearning" | "fsrsState" | "proven">
): boolean {
  return !input.activeLearning && input.fsrsState === State.Review && input.proven;
}

export function deriveProgressLabel(input: ProgressLabelInput): ProgressLabel {
  const {
    fsrsState,
    activeLearning,
    proven,
    everQualified,
    markedKnown,
  } = input;

  if (isKnownWord(input)) {
    return "known";
  }

  if (!activeLearning && markedKnown && !proven && !everQualified) {
    return "alreadyKnew";
  }

  if (
    !activeLearning &&
    !markedKnown &&
    (fsrsState === null || fsrsState === State.New)
  ) {
    return "new";
  }

  return "learning";
}

export type ProgressLabelCounts = Record<ProgressLabel, number>;

export interface ProgressLabelSummary {
  counts: ProgressLabelCounts;
  total: number;
  reviewsCompleted: number;
}

export function deriveProgressLabelSummary(
  inputs: readonly ProgressLabelInput[]
): ProgressLabelSummary {
  const counts: ProgressLabelCounts = {
    known: 0,
    learning: 0,
    new: 0,
    alreadyKnew: 0,
  };
  let reviewsCompleted = 0;

  for (const input of inputs) {
    counts[deriveProgressLabel(input)]++;
    reviewsCompleted += Math.max(0, input.reviewCount - 1);
  }

  return {
    counts,
    total: inputs.length,
    reviewsCompleted,
  };
}
