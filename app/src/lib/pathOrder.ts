import type { LessonMeta } from "./content";

export const UNIT_SIZE = 10;
export const TIER_PATTERN = [1, 2, 2, 2, 3, 3, 4, 4, 4, 5] as const;

export interface PathUnit {
  readonly unit: number;
  readonly lessons: LessonMeta[];
}

export interface DerivedPath {
  readonly lessons: LessonMeta[];
  readonly units: PathUnit[];
  readonly affectedUnits: number[];
}

function assignRuntimePlacement(flatLessons: readonly LessonMeta[]): LessonMeta[] {
  return flatLessons.map((lesson, index) => ({
    ...lesson,
    unit: Math.floor(index / UNIT_SIZE) + 1,
    tier: TIER_PATTERN[index % UNIT_SIZE],
  }));
}

export function pathUnits(lessons: readonly LessonMeta[]): PathUnit[] {
  const units: PathUnit[] = [];
  for (let start = 0; start < lessons.length; start += UNIT_SIZE) {
    units.push({
      unit: Math.floor(start / UNIT_SIZE) + 1,
      lessons: lessons.slice(start, start + UNIT_SIZE),
    });
  }
  return units;
}

/** Derive runtime units from immutable compiler/course order. */
export function deriveCoursePath(
  canonicalLessons: readonly LessonMeta[]
): DerivedPath {
  const placed = assignRuntimePlacement(canonicalLessons);
  const units = pathUnits(placed);
  return { lessons: placed, units, affectedUnits: [] };
}

export interface PathMilestone {
  readonly k: number;
  readonly firstUnit: number;
  readonly lastUnit: number;
}

export function pathMilestones(
  units: readonly PathUnit[],
  every: number
): PathMilestone[] {
  if (!Number.isInteger(every) || every < 1) {
    throw new Error("milestone interval must be a positive integer");
  }
  return units
    .filter((unit) => unit.unit % every === 0)
    .map((unit) => ({
      k: unit.unit / every,
      firstUnit: unit.unit - every + 1,
      lastUnit: unit.unit,
    }));
}

export function currentPathUnit(
  units: readonly PathUnit[],
  lessonDone: (lesson: LessonMeta) => boolean
): number | undefined {
  return units.find((unit) => unit.lessons.some((lesson) => !lessonDone(lesson)))
    ?.unit;
}
