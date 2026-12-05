import type { LessonMeta } from "./content";

export interface PathLessonProgress {
  activeCount: number;
  /** Includes scheduled progress and cards marked Already knew. */
  knownCount: number;
}

export function isPathLessonComplete(
  progress: PathLessonProgress | undefined
): boolean {
  return Boolean(
    progress &&
      progress.activeCount > 0 &&
      progress.knownCount >= progress.activeCount
  );
}

/**
 * The caller supplies `deriveCoursePath(...).lessons`, so this scan selects
 * from deterministic course order without owning or changing ordering logic.
 */
export function findRecommendedLesson(
  personalizedLessons: readonly LessonMeta[],
  progressByLesson: Readonly<Record<string, PathLessonProgress | undefined>>
): LessonMeta | undefined {
  for (const lesson of personalizedLessons) {
    const progress = progressByLesson[lesson.id];
    if (!progress) return undefined;
    if (!isPathLessonComplete(progress)) return lesson;
  }
  return undefined;
}

export interface MilestoneSessionAction {
  label: string;
  practice: boolean;
}

export function milestoneSessionAction(
  dueCount: number | null
): MilestoneSessionAction {
  if (dueCount === 0) return { label: "Practice", practice: true };
  return {
    label: dueCount === null ? "…" : `${dueCount} due`,
    practice: false,
  };
}
