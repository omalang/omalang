import type { LearnEngineState } from "./sessionCheckpointState";

export interface SessionProgress {
  completed: number;
  total: number;
}

export function normalizedProgress(completed: number, total: number): SessionProgress {
  const safeTotal = Math.max(0, Math.floor(total));
  const safeCompleted = Math.min(
    safeTotal,
    Math.max(0, Math.floor(completed))
  );
  return { completed: safeCompleted, total: safeTotal };
}

export function reviewSessionProgress(
  totalReviewWords: number,
  liveReviewWordIndexes: readonly number[]
): SessionProgress {
  const total = Math.max(0, Math.floor(totalReviewWords));
  const liveWords = new Set(
    liveReviewWordIndexes.filter(
      (index) => Number.isInteger(index) && index >= 0 && index < total
    )
  ).size;
  return normalizedProgress(total - liveWords, total);
}

export function dailySessionProgress({
  segment,
  reviewTotal,
  reviewCompleted,
  learnTotal,
  learnCompleted,
}: {
  segment: "review" | "learn" | "complete";
  reviewTotal: number;
  reviewCompleted: number;
  learnTotal: number;
  learnCompleted: number;
}): SessionProgress {
  const safeReviewTotal = Math.max(0, Math.floor(reviewTotal));
  const safeLearnTotal = Math.max(0, Math.floor(learnTotal));
  const total = safeReviewTotal + safeLearnTotal;
  if (segment === "complete") return normalizedProgress(total, total);
  if (segment === "learn") {
    return normalizedProgress(
      safeReviewTotal + Math.max(0, Math.floor(learnCompleted)),
      total
    );
  }
  return normalizedProgress(reviewCompleted, total);
}

export function learnFinished(engine: Pick<LearnEngineState, "progressByTerm" | "retirements">): number {
  const retired = new Set(engine.retirements.map(({ memberIndex }) => memberIndex));
  return engine.progressByTerm.filter((p, i) => p.graduated || p.knownSkipped || retired.has(i)).length;
}
