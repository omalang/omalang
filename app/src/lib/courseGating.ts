/**
 * Course unlock cascade.
 *
 * Pathways emerge from the Foundations walk. The tree build emits
 * `course-gating.<ver>.json` with each pathway's P-sorted walk, its unlock
 * threshold (the second walk lesson's p_mean) and a precomputed one-at-a-time
 * `release_index`. This module is the single evaluator (§4.2): given the
 * gating file, per-lesson completion and the learner's sticky unlocked set U,
 * it returns the frontier, new unlocks, the `canStart` predicate, pathway
 * fronts, the recommendation and bursts. It is pure: no I/O, no events.
 *
 * Fail closed (§4.2): when the gating file is missing, for another content
 * version, or names an unknown rule, nothing new unlocks and only Foundations
 * and pathways already in U are visible.
 */

import { boundGating, boundSimpleGating } from "./alphaWire";
import type { ContentIndex } from "./content";
export const FOUNDATIONS_PATHWAY = "foundations";
export const THRESHOLD_RULE = "second_walk_lesson_p_mean";

export interface GatingPathway {
  readonly id: string;
  readonly label?: string;
  readonly essentials: readonly string[];
  /** Topic pathways only: the second walk lesson's p_mean. */
  readonly threshold_p?: number;
  /** Topic pathways only: released once the Foundations frontier index reaches it. */
  readonly release_index?: number;
  readonly walk: readonly string[];
  readonly joined?: readonly string[];
  /** Tree 3: each lesson that stands later than its score, with the lesson it waits for, in walk order. */
  readonly waits?: readonly (readonly [string, string])[];
  readonly walk_p: readonly number[];
}

export interface CourseGating {
  readonly schema_version: 1 | 2;
  readonly language?: string;
  readonly profile_sha256?: string;
  readonly schedule_sha256?: string;
  readonly schedule_id?: string;
  readonly content_version: string;
  readonly threshold_rule: typeof THRESHOLD_RULE | "completed_lessons";
  readonly pathways: readonly GatingPathway[];
  readonly unassigned: readonly string[];
  // Use the Foundations frontier for everyone, regardless of `released_at`.
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0);
const isWaits = (value: unknown): value is [string, string][] =>
  Array.isArray(value) && value.every((pair) => isStringArray(pair) && pair.length === 2 && pair.every((id) => id.trim()));

/**
 * Accept a gating file only if it is well formed and for this content
 * version (§4.2); otherwise null, which the evaluator treats as fail closed.
 */
export function validateCourseGating(raw: unknown, contentVersion: string, index?: ContentIndex): CourseGating | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const alpha = value.schema_version === 2;
  if (!alpha && (index?.profile_sha256 || value.schema_version !== 1 || value.threshold_rule !== THRESHOLD_RULE)) return null;
  if (value.content_version !== contentVersion) return null;
  if (!isStringArray(value.unassigned ?? [])) return null;
  const simple = index?.library_tree?.schema_version === 3;
  if (simple && !alpha) return null;
  const pathways = parseGatingPathways(value.pathways, !alpha, alpha, simple);
  if (!pathways) return null;
  if (simple) return boundSimpleGating(value, pathways, index);
  if (alpha) return boundGating(value, pathways, index);
  return {
    schema_version: 1,
    content_version: contentVersion,
    threshold_rule: THRESHOLD_RULE,
    pathways,
    unassigned: (value.unassigned as string[] | undefined) ?? [],
  };
}

/**
 * The pathway rows of a gating file: unique ids, Foundations present, each
 * walk with a P per lesson. Schema 1 also needs every topic pathway's release
 * schedule (`threshold_p`, `release_index`); lake checkpoints (schema 2)
 * schedule pathways at lakes, so there those fields are optional.
 */
export function parseGatingPathways(raw: unknown, requireRelease: boolean, alpha = false, simple = false): GatingPathway[] | null {
  if (!Array.isArray(raw)) return null;
  const pathways: GatingPathway[] = [];
  const seen = new Set<string>();
  let foundations = false;
  for (const entry of raw as unknown[]) {
    if (!entry || typeof entry !== "object") return null;
    const p = entry as Record<string, unknown>;
    if (typeof p.id !== "string" || !p.id || seen.has(p.id)) return null;
    if (simple && Object.hasOwn(p,"joined") && !isStringArray(p.joined)) return null;
    if (simple && Object.hasOwn(p,"waits") && !isWaits(p.waits)) return null;
    if (alpha && Object.keys(p).some(k=>!(simple && (k==="joined" || k==="waits")) && !["walk","walk_p","id","label","essentials"].includes(k))) return null;
    seen.add(p.id);
    if (!isStringArray(p.essentials) || !isStringArray(p.walk)) return null;
    if (!Array.isArray(p.walk_p) || p.walk_p.length !== p.walk.length || !p.walk_p.every(isNumber)) return null;
    if (p.id === FOUNDATIONS_PATHWAY) {
      foundations = true;
    } else {
      const release = isNumber(p.threshold_p) && Number.isInteger(p.release_index) && (p.release_index as number) >= 0;
      if (requireRelease && !release) return null;
      if (!alpha && p.walk.length < 2) return null;
    }
    pathways.push({
      id: p.id,
      ...(typeof p.label === "string" ? { label: p.label } : {}),
      essentials: p.essentials,
      ...(isNumber(p.threshold_p) ? { threshold_p: p.threshold_p } : {}),
      ...(Number.isInteger(p.release_index) ? { release_index: p.release_index as number } : {}),
      ...(simple && isStringArray(p.joined) ? {joined:p.joined} : {}),
      ...(simple && isWaits(p.waits) ? {waits:p.waits} : {}),
      walk: p.walk,
      walk_p: p.walk_p as number[],
    });
  }
  // The waits stand on every pathway or on none.
  if (pathways.some(p=>p.waits) && !pathways.every(p=>p.waits)) return null;
  return foundations ? pathways : null;
}

export interface LessonProgressView {
  /** Every active word is non-New, or the lesson has no active words (§0). */
  complete(lessonId: string): boolean;
  /** At least one word is non-New: started work stays open (§1.3 rule 4). */
  started(lessonId: string): boolean;
  /** Tie-break key after p_mean: the index's (order, seq). */
  orderKey(lessonId: string): readonly [number, number];
}

export interface GatingInput {
  readonly gating: CourseGating | null;
  readonly progress: LessonProgressView;
  /** U: pathways unlocked by earlier pathway_unlock events (sticky, §4.3). */
  readonly unlocked: ReadonlySet<string>;
  /** Owner "Show the whole course" (§5.4): everything startable, no events. */
  readonly owner?: boolean;
  /** The learner's chosen mode; absent keeps the recommendation as before. */
  readonly learnerMode?: GatingLearnerMode;
  /**
   * Fail-closed only: the pathway a lesson belongs to in today's grouping,
   * so already-visible pathways keep working without a gating file.
   */
  readonly legacyPathwayOf?: (lessonId: string) => string | undefined;
}

export interface GatingUnlock {
  readonly pathwayId: string;
  readonly source: "frontier";
  readonly thresholdP: number;
  readonly releaseIndex: number;
}

export interface GatingRecommendation {
  readonly pathwayId: string;
  readonly lessonId: string;
  readonly p: number;
}

export interface GatingEvaluation {
  readonly freshHead?:string;
  readonly failClosed: boolean;
  readonly frontierIndex: number;
  /** p_mean of the first incomplete Foundations lesson; +Infinity when done. */
  readonly frontierP: number;
  /** Pathways to record now, in queue order (T, Essentials p, id). */
  readonly newUnlocks: readonly GatingUnlock[];
  /** Foundations plus U plus the new unlocks. */
  readonly visiblePathways: ReadonlySet<string>;
  canStart(lessonId: string): boolean;
  /** After "Open everything": Foundations is open in full, also after its front. */
  readonly foundationsOpen?: true;
  /**
   * Whether one Pattern of the lesson may be played although the lesson itself can't be started. Only for a
   * tree-3 learner who keeps grammar separate.
   */
  readonly grammarOnly?: (lessonId: string) => boolean;
  /** Whether the lesson belongs to a visible pathway (§5.1 "listed"). */
  isVisible(lessonId: string): boolean;
  /** Pathway front per visible pathway, or null when blocked or exhausted. */
  readonly fronts: ReadonlyMap<string, string | null>;
  readonly recommendation: GatingRecommendation | null;
  /** After the curated lessons: the most common next lesson of the other open pathways. Otherwise null. */
  readonly suggestion: GatingRecommendation | null;
  /**
   * The recommendation when the lessons in `stillToDo` count as not complete
   * although their words may all be learned: lessons that host a grammar bite
   * the learner has not finished. Only
   * this pick reads the set. The frontier, the unlocks, `canStart`, `fronts`
   * and `recommendation` stay word-based. With an empty set it is
   * `recommendation`.
   */
  recommendationWith(stillToDo: ReadonlySet<string>): GatingRecommendation | null;
  /** §1.4: a pathway's startable prefix, Essentials first, in walk order. */
  burst(pathwayId: string): string[];
  pathwayOf(lessonId: string): string | undefined;
}

export interface Placement {
  readonly pathway: GatingPathway;
  readonly position: number;
}

/** Each lesson's pathway and walk position; a lesson in several walks takes its first. */
export function walkPlacements(gating: CourseGating): Map<string, Placement> {
  const placements = new Map<string, Placement>();
  for (const pathway of gating.pathways) {
    pathway.walk.forEach((lessonId, position) => {
      if (!placements.has(lessonId)) placements.set(lessonId, { pathway, position });
    });
  }
  return placements;
}

/** F: the first incomplete Foundations lesson, and its p_mean (+Infinity when done). */
export function foundationsFrontier(
  gating: CourseGating,
  progress: LessonProgressView
): { readonly frontierIndex: number; readonly frontierP: number } {
  const foundations = gating.pathways.find((p) => p.id === FOUNDATIONS_PATHWAY)!;
  let frontierIndex = foundations.walk.findIndex((lessonId) => !progress.complete(lessonId));
  if (frontierIndex === -1) frontierIndex = foundations.walk.length;
  const frontierP = frontierIndex < foundations.walk.length ? foundations.walk_p[frontierIndex] : Infinity;
  return { frontierIndex, frontierP };
}

export function evaluateCourseGating(input: GatingInput): GatingEvaluation {
  const { gating, progress } = input;
  const owner = input.owner === true;
  if (!gating || gating.schema_version === 2) return failClosed(input, owner);

  const placements = walkPlacements(gating);
  const foundations = gating.pathways.find((p) => p.id === FOUNDATIONS_PATHWAY)!;
  const { frontierIndex, frontierP } = foundationsFrontier(gating, progress);
  const exhausted = frontierIndex >= foundations.walk.length;

  const topics = gating.pathways.filter((p) => p.id !== FOUNDATIONS_PATHWAY);
  const queueKey = (p: GatingPathway) => [p.threshold_p ?? Infinity, p.walk_p[0] ?? Infinity] as const;
  const byQueue = (a: GatingPathway, b: GatingPathway) => {
    const [at, ae] = queueKey(a);
    const [bt, be] = queueKey(b);
    return at - bt || ae - be || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  };
  const scheduled = (p: GatingPathway) => exhausted || (p.release_index ?? Infinity) <= frontierIndex;
  const unlocked = new Set(input.unlocked);
  const newUnlocks: GatingUnlock[] = [];
  if (!owner) {
    for (const pathway of [...topics].sort(byQueue)) {
      if (unlocked.has(pathway.id) || !scheduled(pathway)) continue;
      unlocked.add(pathway.id);
      newUnlocks.push({
        pathwayId: pathway.id,
        source: "frontier",
        thresholdP: pathway.threshold_p ?? Infinity,
        releaseIndex: pathway.release_index ?? frontierIndex,
      });
    }
  }
  const visiblePathways = new Set<string>([FOUNDATIONS_PATHWAY, ...unlocked].filter((id) =>
    id === FOUNDATIONS_PATHWAY || topics.some((p) => p.id === id)
  ));
  if (owner) for (const p of topics) visiblePathways.add(p.id);

  const canStart = (lessonId: string): boolean => {
    if (owner) return true;
    if (progress.started(lessonId) || progress.complete(lessonId)) return true;
    const placement = placements.get(lessonId);
    if (!placement) return false; // unassigned or unknown: hidden (§1.5)
    const p = placement.pathway.walk_p[placement.position];
    if (placement.pathway.id === FOUNDATIONS_PATHWAY) return p <= frontierP;
    if (!unlocked.has(placement.pathway.id)) return false;
    if (placement.pathway.essentials.includes(lessonId)) return true;
    return p < frontierP;
  };

  const fronts = new Map<string, string | null>();
  for (const pathway of gating.pathways) {
    if (!visiblePathways.has(pathway.id)) continue;
    const front = pathway.walk.find((lessonId) => !progress.complete(lessonId) && canStart(lessonId));
    fronts.set(pathway.id, front ?? null);
  }

  const order = recommendationPathways(input.learnerMode, owner, visiblePathways);
  const recommendation = firstRecommendation(order, (allowed) => {
    let best: GatingRecommendation | null = null;
    for (const [pathwayId, lessonId] of fronts) {
      if (!lessonId || !allowed.has(pathwayId)) continue;
      const placement = placements.get(lessonId)!;
      const candidate = { pathwayId, lessonId, p: placement.pathway.walk_p[placement.position] };
      if (!best || compareRecommendation(candidate, best, progress) < 0) best = candidate;
    }
    return best;
  });

  return {
    failClosed: false,
    frontierIndex,
    frontierP,
    newUnlocks,
    visiblePathways,
    canStart,
    isVisible: (lessonId) => {
      if (owner) return true;
      const placement = placements.get(lessonId);
      return placement ? visiblePathways.has(placement.pathway.id) : false;
    },
    fronts,
    recommendation,
    suggestion: null,
    recommendationWith: (stillToDo) => modeFirstAmongFronts(order, { gating, progress, canStart, stillToDo }) ??
      recommendAmongFronts({ gating, visiblePathways, progress, canStart, stillToDo }),
    burst: (pathwayId) => {
      const pathway = gating.pathways.find((p) => p.id === pathwayId);
      if (!pathway) return [];
      return pathway.walk.filter((lessonId, position) =>
        pathway.essentials.includes(lessonId) || pathway.walk_p[position] < frontierP
      );
    },
    pathwayOf: (lessonId) => placements.get(lessonId)?.pathway.id,
  };
}

/**
 * §1.4 with unfinished grammar bites: per visible pathway, the first lesson of
 * the walk that can be started and is not complete or is in `stillToDo`; of
 * those, the one `compareRecommendation` puts first. A word-complete lesson
 * that comes after its pathway's front does not displace the front. Shared by
 * the unlock cascade and the lake rules (lakeGating.ts).
 */
export function recommendAmongFronts(input: {
  readonly gating: CourseGating;
  readonly visiblePathways: ReadonlySet<string>;
  readonly progress: LessonProgressView;
  readonly canStart: (lessonId: string) => boolean;
  readonly stillToDo: ReadonlySet<string>;
}): GatingRecommendation | null {
  const { gating, progress, stillToDo } = input;
  let recommendation: GatingRecommendation | null = null;
  for (const pathway of gating.pathways) {
    if (!input.visiblePathways.has(pathway.id)) continue;
    const position = pathway.walk.findIndex(
      (lessonId) => (stillToDo.has(lessonId) || !progress.complete(lessonId)) && input.canStart(lessonId)
    );
    if (position === -1) continue;
    const candidate = { pathwayId: pathway.id, lessonId: pathway.walk[position], p: pathway.walk_p[position] };
    if (!recommendation || compareRecommendation(candidate, recommendation, progress) < 0) recommendation = candidate;
  }
  return recommendation;
}

/** §1.4: lowest p_mean first; ties go to Foundations, then (order, seq, id). */
export function compareRecommendation(
  a: GatingRecommendation,
  b: GatingRecommendation,
  progress: LessonProgressView
): number {
  if (a.p !== b.p) return a.p - b.p;
  const aFoundations = a.pathwayId === FOUNDATIONS_PATHWAY;
  const bFoundations = b.pathwayId === FOUNDATIONS_PATHWAY;
  if (aFoundations !== bFoundations) return aFoundations ? -1 : 1;
  const [ao, as] = progress.orderKey(a.lessonId);
  const [bo, bs] = progress.orderKey(b.lessonId);
  return ao - bo || as - bs || (a.lessonId < b.lessonId ? -1 : a.lessonId > b.lessonId ? 1 : 0);
}

function failClosed(input: GatingInput, owner: boolean): GatingEvaluation {
  const visiblePathways = new Set<string>([FOUNDATIONS_PATHWAY, ...input.unlocked]);
  const pathwayOf = (lessonId: string) => input.legacyPathwayOf?.(lessonId);
  const canStart = (lessonId: string) => {
    if (owner) return true;
    if (input.progress.started(lessonId) || input.progress.complete(lessonId)) return true;
    const pathway = pathwayOf(lessonId);
    return pathway !== undefined && visiblePathways.has(pathway);
  };
  return {
    failClosed: true,
    frontierIndex: 0,
    frontierP: -Infinity,
    newUnlocks: [],
    visiblePathways,
    canStart,
    isVisible: (lessonId) => owner || (pathwayOf(lessonId) !== undefined && visiblePathways.has(pathwayOf(lessonId)!)),
    fronts: new Map(),
    recommendation: null,
    suggestion: null,
    recommendationWith: () => null,
    burst: () => [],
    pathwayOf,
  };
}

/** The learner modes a recommendation can follow. */
export type GatingLearnerMode = "guided" | "self_directed";

const FOUNDATIONS_ONLY: ReadonlySet<string> = new Set([FOUNDATIONS_PATHWAY]);

/**
 * The pathway sets Home's next lesson is picked from, in order.
 * Guided follows the Foundations front while it has a lesson to offer, then
 * every visible pathway; Self-directed, no mode and the owner view compare
 * every visible pathway, as before.
 */
export function recommendationPathways(
  learnerMode: GatingLearnerMode | undefined,
  owner: boolean,
  visiblePathways: ReadonlySet<string>
): readonly ReadonlySet<string>[] {
  return learnerMode === "guided" && !owner && visiblePathways.has(FOUNDATIONS_PATHWAY)
    ? [FOUNDATIONS_ONLY, visiblePathways]
    : [visiblePathways];
}

/**
 * recommendAmongFronts for the sets before the last one: Guided's Foundations
 * front, or null when there is no such set or it offers nothing (the caller
 * then compares every visible pathway, as before).
 */
export function modeFirstAmongFronts(
  order: readonly ReadonlySet<string>[],
  input: Omit<Parameters<typeof recommendAmongFronts>[0], "visiblePathways">
): GatingRecommendation | null {
  return firstRecommendation(order.slice(0, -1), (allowed) => recommendAmongFronts({ ...input, visiblePathways: allowed }));
}

/** The first pathway set, in order, that offers a recommendation. */
export function firstRecommendation(
  order: readonly ReadonlySet<string>[],
  pick: (allowed: ReadonlySet<string>) => GatingRecommendation | null
): GatingRecommendation | null {
  for (const allowed of order) {
    const found = pick(allowed);
    if (found) return found;
  }
  return null;
}
