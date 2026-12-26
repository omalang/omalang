/** Omalang placement model. */

type LegacyPersonalAdjustment = -2 | -1 | 0 | 1 | 2;

function isSignal(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Accept historical sync events without reactivating personal ordering. */
export function isPersonalAdjustment(value: unknown): value is LegacyPersonalAdjustment {
  return (
    typeof value === "number" &&
    [-2, -1, 0, 1, 2].includes(value)
  );
}

/**
 * Compatibility reader for compiled lesson metadata.
 *
 * New content names placement `p`. Existing content stores the already
 * calculated placement in `c`; it must not be recalculated or combined with
 * legacy relevance.
 */
export function readSystemPlacement(lesson: {
  placement_mean?: number | null;
  p?: number | null;
  c: number;
  r?: number;
}): number {
  if (isSignal(lesson.placement_mean)) return lesson.placement_mean;
  return isSignal(lesson.p) ? lesson.p : lesson.c;
}
