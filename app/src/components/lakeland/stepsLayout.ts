/**
 * The steps between two lakes, as drawn at an ordinary session end: one
 * segment per lesson from the last lake to the next, the done ones in lake
 * blue, and the one amber point where the learner now stands.
 */

export type LessonStepState = "done" | "current" | "ahead";

export interface LessonStepSegment {
  readonly index: number;
  readonly state: LessonStepState;
  /** How much of the segment is filled, 0..1. */
  readonly fill: number;
}

export interface LessonStepsLayout {
  /** Segments, one per lesson between the lakes (at least 1). */
  readonly total: number;
  /** Completed segments, 0..total. */
  readonly done: number;
  /** Fill of the current segment, 0..1 (0 once every step is done). */
  readonly current: number;
  /** Progress along the whole strip, 0..1. */
  readonly progress: number;
  readonly segments: readonly LessonStepSegment[];
  /**
   * The amber point: the segment it stands on and how far along, 0..1. It is
   * on the current segment once that has begun; otherwise at the end of the
   * last completed one (where the next begins); at the very start before any.
   */
  readonly point: { readonly segment: number; readonly at: number };
  /**
   * The segment whose fill animates at the session end: the step the learner
   * just took, the one the point stands on. Null when there is none yet.
   */
  readonly animated: number | null;
}

const finite = (value: number, fallback: number) => (Number.isFinite(value) ? value : fallback);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function lessonStepsLayout(input: { total: number; done: number; current?: number }): LessonStepsLayout {
  const total = Math.max(1, Math.floor(finite(input.total, 1)));
  const done = clamp(Math.floor(finite(input.done, 0)), 0, total);
  const current = done < total ? clamp(finite(input.current ?? 0, 0), 0, 1) : 0;

  const segments: LessonStepSegment[] = [];
  for (let index = 0; index < total; index++) {
    if (index < done) segments.push({ index, state: "done", fill: 1 });
    else if (index === done) segments.push({ index, state: "current", fill: current });
    else segments.push({ index, state: "ahead", fill: 0 });
  }

  const point =
    current > 0 ? { segment: done, at: current } : done > 0 ? { segment: done - 1, at: 1 } : { segment: 0, at: 0 };

  return {
    total,
    done,
    current,
    progress: (done + current) / total,
    segments,
    point,
    animated: point.at > 0 ? point.segment : null,
  };
}
