import type { LakeStateResult } from "./lakeEvaluation";
import type { LakeTrail } from "./lakeTrail";

/** A kept current step may already be counted, even exactly at a checkpoint. */
export function trailFirstNumber(trail: Pick<LakeTrail, "n" | "since" | "current">, keptPlace: string | null) {
  return keptPlace !== null && trail.current === keptPlace ? null : trail.n - trail.since + 1;
}

/** Home numbers only the Trail's current recommendation. */
export function homeLessonNumber(input: {
  readonly lakes: Pick<LakeStateResult, "mode" | "schedule" | "n"> | null | undefined;
  readonly recommendedLessonId: string | null | undefined;
  readonly selectionLessonId: string | null | undefined;
  readonly keptPlace: boolean;
}) {
  const { lakes, recommendedLessonId, selectionLessonId, keptPlace } = input;
  return lakes?.mode === "lakes" && lakes.schedule !== null && !keptPlace &&
    selectionLessonId && selectionLessonId === recommendedLessonId ? lakes.n + 1 : null;
}
