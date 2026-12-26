/**
 * Lakes open pathways. Inside an open pathway nothing waits on
 * Foundations. The result has the unlock cascade's GatingEvaluation shape, so
 * every surface that honours it (Home, the trail, the Library, search, the
 * session gate) follows the lakes unchanged.
 *
 * - A topic pathway is visible once `pathway:<id>` is in Access, and then all
 *   of its lessons can be started. Its front is its next incomplete lesson.
 * - Foundations keeps its own r3.7 rule: lessons up to the frontier's P. After
 *   "Open everything" all of its lessons can be started.
 * - Started or completed work stays open (r3.7 §1.3 rule 4), but only in
 *   Foundations and open pathways. A lesson of a closed pathway (or of none)
 *   can't be started, even from a direct URL, unless the learner began it
 *   before lakes existed (legacyStartedLessons): all unlocking is at lakes.
 * - Home's recommendation is the front with the lowest p_mean (r2.3). Once the
 *   curated lessons are done, or after "Open everything" in Self-directed, the
 *   pathway used last comes first.
 * - Lakes record their own events, so nothing is returned to write.
 */
import {ownedTriples,teachingKey} from './teaching';
import type { ContentIndex } from "./content";
import {
  compareRecommendation,
  firstRecommendation,
  modeFirstAmongFronts,
  foundationsFrontier,
  FOUNDATIONS_PATHWAY,
  recommendAmongFronts,
  recommendationPathways,
  walkPlacements,
  type CourseGating,
  type GatingEvaluation,
  type GatingLearnerMode,
  type GatingRecommendation,
  type LessonProgressView,
} from "./courseGating";
import { CURATED_FULL } from "./curatedLessons";
import type { Lake, LakeSchedule, LakeUnlock } from "./lakeSchedule";
import type { LastPathwayRule } from "./lastPathway";

export function evaluateLakeGating(input: {
  readonly gating: CourseGating;
  readonly freshCourse?:boolean;
  readonly progress: LessonProgressView;
  /** Access: G plus the lakes due but not yet recorded. */
  readonly access: ReadonlySet<LakeUnlock>;
  /** Owner "Show the whole course": everything visible and startable. */
  readonly owner?: boolean;
  /** The learner's chosen mode; absent keeps the recommendation as before. */
  readonly learnerMode?: GatingLearnerMode;
  /** Lessons outside Access that the learner began before lakes existed. */
  readonly legacyStarted?: ReadonlySet<string>;
  /** After "Open everything" (learningChoices.ts opensEverything): Foundations is open in full. */
  readonly everything?: boolean;
  /** When Learn follows the pathway used last (lastPathway.ts afterCurated); absent when it never does. */
  readonly afterCurated?: LastPathwayRule;
  /** Only for a tree-3 learner who keeps grammar separate: the lessons that hold a Pattern. */
  readonly patternLessons?: ReadonlySet<string>;
}): GatingEvaluation {
  const { gating, progress, access, patternLessons } = input;
  const alpha=gating.schema_version===2;
  const owner = !alpha && input.owner === true;
  const legacyStarted = input.legacyStarted ?? new Set<string>();
  const placements = walkPlacements(gating);
  const { frontierIndex, frontierP } = foundationsFrontier(gating, progress);

  const visiblePathways = new Set<string>([FOUNDATIONS_PATHWAY]);
  for (const pathway of gating.pathways) {
    if (owner || access.has(`pathway:${pathway.id}`)) visiblePathways.add(pathway.id);
  }

  const canStart = (lessonId: string): boolean => {
    if (owner) return true;
    const placement = placements.get(lessonId);
    // A closed pathway, or none (unassigned): only work begun before lakes.
    if (!placement || !visiblePathways.has(placement.pathway.id)) return legacyStarted.has(lessonId);
    if (progress.started(lessonId) || progress.complete(lessonId)) return true;
    if (placement.pathway.id === FOUNDATIONS_PATHWAY && !input.everything) return alpha ? placement.position <= frontierIndex : placement.pathway.walk_p[placement.position] <= frontierP;
    return true;
  };

  const fronts = new Map<string, string | null>();
  for (const pathway of gating.pathways) {
    if (!visiblePathways.has(pathway.id)) continue;
    fronts.set(pathway.id, pathway.walk.find((lessonId) => !progress.complete(lessonId) && canStart(lessonId)) ?? null);
  }

  const fresh=alpha && input.freshCourse;
  const rule = input.afterCurated;
  const after = rule !== undefined && !rule.shortCourse && frontierIndex >= CURATED_FULL;
  const lastPathway = after || rule?.fromStart ? rule?.lastPathway ?? null : null;
  const order = [
    ...(lastPathway !== null && visiblePathways.has(lastPathway) ? [new Set([lastPathway])] : []),
    ...(fresh ? [new Set([FOUNDATIONS_PATHWAY])] : recommendationPathways(input.learnerMode, owner, visiblePathways)),
  ];
  const bestFront = (allows: (pathwayId: string) => boolean): GatingRecommendation | null => {
    let best: GatingRecommendation | null = null;
    for (const [pathwayId, lessonId] of fronts) {
      if (!lessonId || !allows(pathwayId)) continue;
      const placement = placements.get(lessonId)!;
      const candidate = { pathwayId, lessonId, p: placement.pathway.walk_p[placement.position] };
      if (!best || compareRecommendation(candidate, best, progress) < 0) best = candidate;
    }
    return best;
  };
  const recommendation = firstRecommendation(order, (allowed) => bestFront((pathwayId) => allowed.has(pathwayId)));
  const suggestion = after ? bestFront((pathwayId) => pathwayId !== recommendation?.pathwayId) : null;

  return {
    failClosed: false,
    // A fresh course that follows another pathway has no Foundations head to offer.
    ...(fresh && (recommendation?.pathwayId ?? FOUNDATIONS_PATHWAY)===FOUNDATIONS_PATHWAY && {freshHead:gating.pathways.find(p=>p.id===FOUNDATIONS_PATHWAY)!.walk[0]}),
    frontierIndex,
    frontierP,
    newUnlocks: [],
    visiblePathways,
    canStart,
    ...(input.everything && { foundationsOpen: true as const }),
    isVisible: (lessonId) => {
      const placement = placements.get(lessonId);
      return owner || (placement !== undefined && visiblePathways.has(placement.pathway.id));
    },
    fronts,
    recommendation,
    suggestion,
    recommendationWith: (stillToDo) => modeFirstAmongFronts(order, { gating, progress, canStart, stillToDo }) ??
      recommendAmongFronts({ gating, visiblePathways, progress, canStart, stillToDo }),
    // A pathway opened at a lake offers its whole walk (§3.4).
    burst: (pathwayId) =>
      visiblePathways.has(pathwayId) ? [...(gating.pathways.find((p) => p.id === pathwayId)?.walk ?? [])] : [],
    pathwayOf: (lessonId) => placements.get(lessonId)?.pathway.id,
    ...(patternLessons && { grammarOnly: (lessonId: string) => patternLessons.has(lessonId) }),
  };
}

/**
 * Lessons outside Access that the learner began before lakes existed (legacy
 * history), so they stay startable. The log doesn't record which lesson a
 * card was learned in, so a lesson counts as begun when one of its cards was
 * learned before the first lake and no open lesson teaches that card: it
 * can't have come from open material. A card shared with open lessons, or
 * learned under lakes, opens nothing.
 */
export function legacyStartedLessons(input: {
  readonly gating: CourseGating;
  readonly access: ReadonlySet<LakeUnlock>;
  /** Cards learned before this epoch's first lake. */
  readonly legacyCards: ReadonlySet<string>;
  /** Every lesson with its cards (path, bonus and supplemental). */
  readonly lessons: Iterable<{ readonly id: string; readonly cards: readonly string[] }>;
}): Set<string> {
  const started = new Set<string>();
  if (input.legacyCards.size === 0) return started;
  const open = new Set<string>();
  for (const pathway of input.gating.pathways) {
    if (pathway.id !== FOUNDATIONS_PATHWAY && !input.access.has(`pathway:${pathway.id}`)) continue;
    for (const lessonId of pathway.walk) open.add(lessonId);
  }
  const lessons = [...input.lessons];
  const taughtInOpen = new Set<string>();
  for (const lesson of lessons) if (open.has(lesson.id)) for (const card of lesson.cards) taughtInOpen.add(card);
  for (const lesson of lessons) {
    if (open.has(lesson.id)) continue;
    if (lesson.cards.some((card) => input.legacyCards.has(card) && !taughtInOpen.has(card))) started.add(lesson.id);
  }
  return started;
}

/** The last kept legacyStartedLessons result, with everything it was computed from. */
let legacyKept: {
  readonly owner: string;
  readonly epoch: string;
  readonly index: ContentIndex;
  readonly gating: CourseGating;
  readonly access: ReadonlySet<LakeUnlock>;
  readonly legacyCards: ReadonlySet<string>;
  readonly lessons: ReadonlySet<string>;
} | null = null;

function sameMembers<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

/**
 * legacyStartedLessons for the course gating evaluation, which runs on every
 * review in a session: the scan over every lesson's cards is kept while all
 * it reads is the same. That is the learner (the local account and the reset
 * epoch), the loaded tree and gating file, Access, and the very same
 * pre-lake cards, compared one by one. Another history with as many cards,
 * on another account or after a reset, never reuses these lessons: they
 * decide whether a closed pathway's lesson can start.
 */
export function cachedLegacyStartedLessons(input: {
  /** The local account whose history this is. */
  readonly owner: string;
  /** The reset epoch the cards were learned in. */
  readonly epoch: string;
  readonly index: ContentIndex;
  readonly gating: CourseGating;
  readonly access: ReadonlySet<LakeUnlock>;
  readonly legacyCards: ReadonlySet<string>;
}): ReadonlySet<string> {
  if (input.legacyCards.size === 0) return new Set();
  const kept = legacyKept;
  if (
    kept &&
    kept.owner === input.owner &&
    kept.epoch === input.epoch &&
    kept.index === input.index &&
    kept.gating === input.gating &&
    sameMembers(kept.access, input.access) &&
    sameMembers(kept.legacyCards, input.legacyCards)
  ) {
    return kept.lessons;
  }
  const { index } = input;
  const lessons = legacyStartedLessons({
    gating: input.gating,
    access: input.access,
    legacyCards: input.legacyCards,
    lessons: [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])]
      .map((lesson) => ({ id: lesson.id, cards: ownedTriples(lesson).map(triple=>teachingKey(index,triple)) })),
  });
  legacyKept = {
    owner: input.owner,
    epoch: input.epoch,
    index,
    gating: input.gating,
    access: new Set(input.access),
    legacyCards: new Set(input.legacyCards),
    lessons,
  };
  return lessons;
}

/** Forget the kept lessons: the account on this device changed, or its history was reset. */
export function clearLegacyLessonCache(): void {
  legacyKept = null;
}

/** The lake that opens an unlock, or null when no lake does (unassigned lessons). */
export function lakeOpening(schedule: LakeSchedule | null, unlock: LakeUnlock): Lake | null {
  return schedule?.lakes.find((lake) => lake.unlocks.includes(unlock)) ?? null;
}

export function pathwayGoals(schedule: LakeSchedule, access: ReadonlySet<LakeUnlock>, labels?: ReadonlyMap<string,string>) {
  const paths = new Map(schedule.pathways.map(p=>[p.id,p]));
  const ids = [FOUNDATIONS_PATHWAY, ...schedule.ladder.filter(s=>s.startsWith("pathway:")).map(s=>s.slice(8))];
  return ids.map(id=>{
    const pathway=paths.get(id);
    const unlock = ("pathway:"+id) as LakeUnlock;
    const at=lakeOpening(schedule,unlock)?.at;
    if (!pathway || (!at && id!==FOUNDATIONS_PATHWAY)) throw Error("Pathway schedule unavailable");
    return {id,pathway,label:labels?.get(id) ?? pathway.label ?? id, at, open:id===FOUNDATIONS_PATHWAY || access.has(unlock)};
  });
}

/** The topic pathways in Access, by id. */
export function accessPathways(access: ReadonlySet<LakeUnlock>): Set<string> {
  const pathways = new Set<string>();
  for (const unlock of access) if (unlock.startsWith("pathway:")) pathways.add(unlock.slice("pathway:".length));
  return pathways;
}
