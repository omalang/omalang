import type { LessonMeta } from "./content";
import {
  createFoundationsLessons,
  type FoundationsPolishData,
} from "./coreInjections";
import {
  deriveReviewedPathwayLessons,
  groupLessonsByPathway,
  isReviewedPathwayPreview,
  type PathwayPreview,
} from "./pathwayPreview";
import { nextLessonOnPathway } from "./pathwayPreview";

export interface PathwaySessionTrailOptions {
  readonly foundationsPolish?: FoundationsPolishData | null;
  readonly toolkit?: readonly LessonMeta[];
}

/** Derive the same ordered lesson trail that the pathway screen displays. */
export function createPathwaySessionTrail(
  lessons: readonly LessonMeta[],
  preview: PathwayPreview,
  pathwayId: string,
  options: PathwaySessionTrailOptions = {}
): LessonMeta[] {
  const definition = preview.pathways.find(
    (pathway) => pathway.id === pathwayId
  );
  if (!definition) return [];

  if (pathwayId === "foundations" && isReviewedPathwayPreview(preview)) {
    return createFoundationsLessons(
      lessons,
      preview,
      options.foundationsPolish,
      options.toolkit
    );
  }

  const grouped = groupLessonsByPathway(lessons, preview);
  return deriveReviewedPathwayLessons(
    grouped.byPathway[pathwayId] ?? [],
    definition
  );
}

/** Resolve the same effective successor as the session loader. */
export function sessionSuccessor(input: {
  readonly lessonId: string;
  readonly originalLessons: readonly LessonMeta[];
  readonly courseLessons: readonly LessonMeta[];
  readonly pathwayId: string | null;
  readonly preview: PathwayPreview | null;
  readonly foundationsPolish?: FoundationsPolishData | null;
  readonly toolkit?: readonly LessonMeta[];
  readonly makeTrail?: typeof createPathwaySessionTrail;
  readonly successorInTrail?: typeof nextLessonOnPathway;
}): LessonMeta | null {
  const position = input.courseLessons.findIndex((lesson) => lesson.id === input.lessonId);
  const pathNext = position < 0 ? null : input.courseLessons[position + 1] ?? null;
  const pathwayId = input.pathwayId;
  const preview = input.preview;
  if (!pathwayId || !preview?.pathways.find((pathway) => pathway.id === pathwayId)) {
    return pathNext;
  }
  const trail = (input.makeTrail ?? createPathwaySessionTrail)(
    pathwayId === "foundations" ? input.originalLessons : input.courseLessons,
    preview,
    pathwayId,
    { foundationsPolish: input.foundationsPolish, toolkit: input.toolkit },
  );
  return (input.successorInTrail ?? nextLessonOnPathway)(trail, input.lessonId);
}
