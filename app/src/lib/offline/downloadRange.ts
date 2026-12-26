/**
 * Turns a download range choice into the exact lesson list the learner will
 * walk.
 *
 * When lakes are active, the path order is materialized by simulation: take the
 * gating recommendation, treat it as complete, record its new unlocks, and
 * re-evaluate until the target lake's `at` is reached. Slicing the course path
 * would disagree with Home and the Trail whenever lakes are active.
 *
 * Pure: no DOM, no IndexedDB, no client imports.
 */
import {
  evaluateCourseGating,
  type CourseGating,
  type GatingLearnerMode,
  type LessonProgressView,
} from "@/lib/courseGating";
import { evaluateLakeGating } from "@/lib/lakeGating";
import type { Lake, LakeSchedule, LakeUnlock } from "@/lib/lakeSchedule";
import type { LastPathwayRule } from "@/lib/lastPathway";

export type RangeChoice = "this" | "next3" | "whole";

export interface RangeInput {
  readonly choice: RangeChoice;
  /** The course gating, or null when it is missing or for another version. */
  readonly gating: CourseGating | null;
  /** The lake schedule; null means lakes are inactive (no checkpoint on the path). */
  readonly schedule: LakeSchedule | null;
  readonly progress: LessonProgressView;
  /** U: pathways unlocked by earlier pathway_unlock events (sticky). */
  readonly unlocked: ReadonlySet<string>;
  /** The learner's position: the number of distinct completed lessons. */
  readonly n: number;
  /** Lesson IDs of `deriveCoursePath(index.lessons).lessons`, in path order. */
  readonly coursePath: readonly string[];
  /** Lessons, bonus and supplemental lesson IDs in index order. */
  readonly allLessons: readonly string[];
  /**
   * Home's `lakes.access` when lakes are active; absent when inactive. When
   * present, the walk follows `evaluateLakeGating` instead of the cascade.
   */
  readonly lakeAccess?: ReadonlySet<LakeUnlock>;
  /** Lessons outside Access that the learner began before lakes existed. */
  readonly legacyStarted?: ReadonlySet<string>;
  /** When Learn follows the pathway used last (lastPathway.ts); absent when it never does. */
  readonly afterCurated?: LastPathwayRule;
  /** Home's own answer (its evaluation's freshHead): the course is fresh and starts in Foundations. */
  readonly freshStart?: boolean;
  /** The learning mode Home evaluates with; tree-3 courses only. */
  readonly learnerMode?: GatingLearnerMode;
}

export type RangeResult =
  | { ok: true; lessonIds: string[] }
  | { ok: false; reason: "missing-data" };

/** De-duplicate while keeping the first-seen order. */
function dedupe(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Walk the gating recommendation forward by simulation. Each step marks the
 * recommended lesson complete (and started) in an overlay progress view and
 * adds the evaluation's new unlocks to a growing set, so the next step sees
 * the same world a real learner would.
 *
 * Stops when `startCount` plus the pushed lessons reaches `stopAt`, when the
 * recommendation is null, when it repeats an already simulated lesson, or
 * after `limit` steps (pass `allLessons.length + 1` as the guard).
 */
export function simulateWalk(
  gating: CourseGating,
  progress: LessonProgressView,
  unlocked: ReadonlySet<string>,
  startCount: number,
  stopAt: number,
  limit: number
): string[] {
  const lessons: string[] = [];
  const simulated = new Set<string>();
  const unlockedSet = new Set<string>(unlocked);
  const overlay: LessonProgressView = {
    complete: (lessonId) => progress.complete(lessonId) || simulated.has(lessonId),
    started: (lessonId) => progress.started(lessonId) || simulated.has(lessonId),
    orderKey: (lessonId) => progress.orderKey(lessonId),
  };

  for (let step = 0; step < limit; step += 1) {
    if (startCount + lessons.length >= stopAt) break;
    const evaluation = evaluateCourseGating({ gating, progress: overlay, unlocked: unlockedSet });
    const recommendation = evaluation.recommendation;
    if (!recommendation) break;
    if (simulated.has(recommendation.lessonId)) break;
    lessons.push(recommendation.lessonId);
    simulated.add(recommendation.lessonId);
    for (const unlock of evaluation.newUnlocks) unlockedSet.add(unlock.pathwayId);
  }

  return lessons;
}

/**
 * The lake-mode walk: the same simulation as `simulateWalk`, but every step is
 * `evaluateLakeGating` (what Home evaluates when lakes are active). Access
 * starts as a copy of `lakeAccess`; when the simulated count reaches a lake's
 * `at`, that lake's unlocks join Access before the next evaluation. The
 * cascade's `newUnlocks` is not used. With `afterCurated`, each simulated lesson
 * makes its pathway the one used last, as opening it will for the learner.
 */
export function simulateLakeWalk(
  gating: CourseGating,
  progress: LessonProgressView,
  lakeAccess: ReadonlySet<LakeUnlock>,
  legacyStarted: ReadonlySet<string>,
  lakes: readonly Lake[],
  startCount: number,
  stopAt: number,
  limit: number,
  afterCurated?: LastPathwayRule,
  learnerMode?: GatingLearnerMode,
  freshStart = false
): string[] {
  const lessons: string[] = [];
  const simulated = new Set<string>();
  const access = new Set<LakeUnlock>(lakeAccess);
  let after = afterCurated;
  // After "Open everything" the first lesson decides the pathway of the rest, so a fresh course starts where Home does.
  const fresh = after?.fromStart === true && freshStart;
  const overlay: LessonProgressView = {
    complete: (lessonId) => progress.complete(lessonId) || simulated.has(lessonId),
    started: (lessonId) => progress.started(lessonId) || simulated.has(lessonId),
    orderKey: (lessonId) => progress.orderKey(lessonId),
  };

  for (let step = 0; step < limit; step += 1) {
    if (startCount + lessons.length >= stopAt) break;
    const evaluation = evaluateLakeGating({ gating, progress: overlay, access, legacyStarted, learnerMode, afterCurated: after, freshCourse: fresh && step === 0 });
    const recommendation = evaluation.recommendation;
    if (!recommendation) break;
    if (simulated.has(recommendation.lessonId)) break;
    lessons.push(recommendation.lessonId);
    simulated.add(recommendation.lessonId);
    if (after) after = { ...after, lastPathway: recommendation.pathwayId };
    const count = startCount + lessons.length;
    for (const lake of lakes) {
      if (lake.at === count) for (const unlock of lake.unlocks) access.add(unlock);
    }
  }

  return lessons;
}

export function rangeLessons(input: RangeInput): RangeResult {
  const { choice, gating, schedule, progress, unlocked, n, coursePath, allLessons } = input;
  const { lakeAccess } = input;
  const legacyStarted = input.legacyStarted ?? new Set<string>();
  const limit = allLessons.length + 1;

  if (choice === "whole") {
    const ids = dedupe(allLessons);
    return ids.length > 0 ? { ok: true, lessonIds: ids } : { ok: false, reason: "missing-data" };
  }

  // No checkpoint on the path: both checkpoint choices use the whole path (F.28).
  if (schedule === null || gating === null) {
    const ids = dedupe(coursePath);
    return ids.length > 0 ? { ok: true, lessonIds: ids } : { ok: false, reason: "missing-data" };
  }

  const lakes = schedule.lakes;
  const ahead = lakes.filter((lake) => lake.at > n);

  if (ahead.length > 0) {
    const target =
      choice === "this" ? ahead[0] : (ahead[2] ?? lakes[lakes.length - 1]);
    if (target) {
      const walked = lakeAccess
        ? simulateLakeWalk(gating, progress, lakeAccess, legacyStarted, lakes, n, target.at, limit, input.afterCurated, input.learnerMode, input.freshStart)
        : simulateWalk(gating, progress, unlocked, n, target.at, limit);
      const ids = dedupe(walked);
      if (ids.length > 0) return { ok: true, lessonIds: ids };
    }
    // Nothing recommendable: fall through to the finished-course rule (F.28).
  }

  // Finished course (no lake ahead, or an empty simulated walk): the final
  // checkpoint through the course end, simulated from scratch (F.28).
  const finalIndex = lakes.length - 1;
  const finalLake = lakes[finalIndex];
  if (!finalLake) return { ok: false, reason: "missing-data" };
  const prevAt = finalIndex > 0 ? (lakes[finalIndex - 1]?.at ?? 0) : 0;
  const fromScratch: LessonProgressView = {
    complete: () => false,
    started: () => false,
    orderKey: (lessonId) => progress.orderKey(lessonId),
  };
  const walk = lakeAccess
    ? simulateLakeWalk(
        gating,
        fromScratch,
        new Set<LakeUnlock>(),
        legacyStarted,
        lakes,
        0,
        finalLake.at,
        limit
      )
    : simulateWalk(gating, fromScratch, new Set<string>(), 0, finalLake.at, limit);
  const ids = dedupe(walk.slice(prevAt));
  return ids.length > 0 ? { ok: true, lessonIds: ids } : { ok: false, reason: "missing-data" };
}
