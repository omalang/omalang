import {
  milestoneSessionId,
  unitLearnSessionId,
  type LessonMeta,
} from "./content";

interface TrailheadLessonStats {
  readonly activeCount: number;
  readonly knownCount: number;
  readonly dueCount: number;
}

export interface TrailheadSessionSelection {
  readonly units: number[];
  readonly selectedUnit: number;
  readonly unitLearnId: string;
  readonly unitReviewId: string;
  readonly unitNew: number | null;
  readonly unitDue: number;
  readonly milestoneId: string;
  readonly milestoneFirstUnit: number;
  readonly milestoneLastUnit: number;
  readonly milestoneDue: number;
}

export function trailheadSessionSelection(
  lessons: readonly LessonMeta[],
  stats: Readonly<Record<string, TrailheadLessonStats | undefined>>,
  requestedUnit: number,
  milestoneEvery: number,
  exactUnitNewCounts?: Readonly<Record<number, number>>
): TrailheadSessionSelection | null {
  const units = [...new Set(lessons.map(({ unit }) => unit))].sort(
    (left, right) => left - right
  );
  if (units.length === 0) return null;
  const selectedUnit = units.includes(requestedUnit) ? requestedUnit : units[0];
  const milestoneNumber = Math.ceil(selectedUnit / milestoneEvery);
  const milestoneFirstUnit = (milestoneNumber - 1) * milestoneEvery + 1;
  const milestoneLastUnit = milestoneNumber * milestoneEvery;
  const selectedLessons = lessons.filter(({ unit }) => unit === selectedUnit);
  const milestoneLessons = lessons.filter(
    ({ unit }) => unit >= milestoneFirstUnit && unit <= milestoneLastUnit
  );
  const dueCount = (items: readonly LessonMeta[]) =>
    items.reduce((total, lesson) => total + (stats[lesson.id]?.dueCount ?? 0), 0);

  return {
    units,
    selectedUnit,
    unitLearnId: unitLearnSessionId(selectedUnit),
    unitReviewId: `unit:${selectedUnit}`,
    unitNew: exactUnitNewCounts?.[selectedUnit] ?? null,
    unitDue: dueCount(selectedLessons),
    milestoneId: milestoneSessionId(milestoneNumber),
    milestoneFirstUnit,
    milestoneLastUnit,
    milestoneDue: dueCount(milestoneLessons),
  };
}
