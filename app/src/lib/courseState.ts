import {
  loadIndex,
  type ContentIndex,
  type LanguageCode,
  type LessonMeta,
  type MemberTriple,
} from "./content";
import type {
  ProgressLabelCounts,
  ProgressState,
  ProgressStateCounts,
} from "./progressPresentation";
import {
  filterReportedLite,
  getDerivationRevision,
  schedulerStateByNid,
  type SchedulerCardSnapshot,
} from "./scheduler";
import { schedulingNow, schedulingToday } from "./clock";

/** Bounded fallback even when no card has an earlier future due boundary. */
export const COURSE_STATE_MAX_AGE_MS = 30_000;

/** Per-scope course state: the five scheduling-state counts, the gating knownCount and the label counts. */
export interface LessonCourseState {
  /** Five scheduling-state counts (FSRS maturity), not learner-facing labels. */
  counts: ProgressStateCounts;
  activeWordCount: number;
  reviewsCompleted: number;
  /** Gating count: every word not New; not the Known label. */
  knownCount: number;
  dueCount: number;
  /** Four-way label count over the scope's nids. */
  labelCounts: ProgressLabelCounts;
  /** Equal to labelCounts.learning. */
  learningCount: number;
}

export interface CourseStateSummary {
  language: LanguageCode;
  contentVersion: string;
  /** Scheduler/report revision used to derive this immutable snapshot. */
  derivationRevision: number;
  byLesson: ReadonlyMap<string, LessonCourseState>;
  /** Phase 1's canonical per-card presentation state. */
  byNid: ReadonlyMap<string, ProgressState>;
  /** Active nids currently due; supports per-note presentation without replay. */
  dueNids: ReadonlySet<string>;
  /** Active lite-filtered membership, retained for deterministic session plans. */
  activeNidsByLesson: ReadonlyMap<string, ReadonlySet<string>>;
  /** Full bulk scheduler rows, including due timestamps, from the same replay. */
  schedulerByNid: ReadonlyMap<string, SchedulerCardSnapshot>;
  totals: LessonCourseState;
  /** Omitted by the sketch, required by Phase 2's partial-failure contract. */
  lessonErrors: ReadonlyMap<string, string>;
  generatedAt: number;
  expiresAt: number;
}

interface ValidLesson {
  meta: LessonMeta;
  triples: MemberTriple[];
}

interface CacheEntry {
  language: LanguageCode;
  contentVersion: string;
  revision: number;
  expiresAt: number;
  promise: Promise<CourseStateSummary>;
}

const summaryCache = new Map<string, CacheEntry>();

function cacheKey(
  language: LanguageCode,
  contentVersion: string,
  revision: number,
  timeWindow: number
): string {
  return JSON.stringify([language, contentVersion, revision, timeWindow]);
}

/** Same key as content.memberKey: nid plus hash (legacy) or variant. */
function tripleKey(triple: MemberTriple): string {
  return `${triple[0]}\u0000${triple[2]}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateLesson(meta: LessonMeta, position: number): ValidLesson {
  if (!meta || typeof meta !== "object") {
    throw new Error(`Malformed lesson at index ${position}`);
  }
  if (typeof meta.id !== "string" || meta.id.length === 0) {
    throw new Error(`Malformed lesson id at index ${position}`);
  }
  if (!Array.isArray(meta.m)) {
    throw new Error(`Malformed member list for lesson ${meta.id}`);
  }

  for (const triple of meta.m) {
    if (
      !Array.isArray(triple) ||
      triple.length < 3 ||
      typeof triple[0] !== "string" ||
      triple[0].length === 0 ||
      typeof triple[1] !== "string" ||
      !(typeof triple[2] === "string" || (Number.isInteger(triple[2]) && (triple[2] as number) >= 0))
    ) {
      throw new Error(`Malformed member in lesson ${meta.id}`);
    }
  }

  return { meta, triples: meta.m };
}

function defaultSchedulerState(): SchedulerCardSnapshot {
  return {
    progressState: "new",
    due: false,
    dueAt: null,
    reviewsCompleted: 0,
    scheduledDays: 0,
    label: "new",
    realReview: false,
    proven: false,
    everQualified: false,
    learningStepActive: false,
    markedKnown: false,
  };
}

function aggregate(
  nids: readonly string[],
  schedulerState: ReadonlyMap<string, SchedulerCardSnapshot>
): LessonCourseState {
  const counts: ProgressStateCounts = {
    alreadyKnew: 0,
    new: 0,
    learning: 0,
    reviewing: 0,
    mature: 0,
  };
  const labelCounts: ProgressLabelCounts = {
    known: 0,
    learning: 0,
    new: 0,
    alreadyKnew: 0,
  };
  let dueCount = 0;
  let reviewsCompleted = 0;

  for (const nid of nids) {
    const state = schedulerState.get(nid) ?? defaultSchedulerState();
    counts[state.progressState]++;
    labelCounts[state.label]++;
    if (state.due) dueCount++;
    reviewsCompleted += state.reviewsCompleted;
  }

  return {
    counts,
    activeWordCount: nids.length,
    reviewsCompleted,
    knownCount: nids.length - counts.new,
    dueCount,
    labelCounts,
    learningCount: labelCounts.learning,
  };
}

function allIndexLessons(index: ContentIndex): LessonMeta[] {
  return [
    ...index.lessons,
    ...(index.bonus ?? []),
    ...(index.supplemental ?? []),
  ];
}

/**
 * Everything the summary derives from content alone: validation, membership
 * lists and first occurrences. It depends only on the immutable index, so it is
 * built once per loaded index rather than on every scheduler event, due window
 * or lesson start (perf audit PERF-3).
 */
interface CourseSkeleton {
  validLessons: ValidLesson[];
  lessonErrors: ReadonlyMap<string, string>;
  allTriples: MemberTriple[];
  /** Every member nid per lesson: the active list when nothing is reported. */
  nidsByLesson: ReadonlyMap<string, string[]>;
  nidSetsByLesson: ReadonlyMap<string, ReadonlySet<string>>;
  /** Unique nids in first-occurrence order. */
  uniqueNids: string[];
  /** The triple of each nid's first index occurrence (buildNidLocationMap). */
  firstTriples: MemberTriple[];
}

const skeletonCache = new WeakMap<ContentIndex, CourseSkeleton>();

function courseSkeleton(index: ContentIndex): CourseSkeleton {
  const cached = skeletonCache.get(index);
  if (cached) return cached;

  const validLessons: ValidLesson[] = [];
  const lessonErrors = new Map<string, string>();
  for (const [position, meta] of allIndexLessons(index).entries()) {
    try {
      validLessons.push(validateLesson(meta, position));
    } catch (error) {
      const id = typeof meta?.id === "string" && meta.id.length > 0
        ? meta.id
        : `lesson-${position}`;
      lessonErrors.set(id, errorMessage(error));
    }
  }

  const nidsByLesson = new Map<string, string[]>();
  const nidSetsByLesson = new Map<string, ReadonlySet<string>>();
  const seen = new Set<string>();
  const uniqueNids: string[] = [];
  const firstTriples: MemberTriple[] = [];
  for (const lesson of validLessons) {
    const nids = lesson.triples.map((triple) => triple[0]);
    nidsByLesson.set(lesson.meta.id, nids);
    nidSetsByLesson.set(lesson.meta.id, new Set(nids));
    for (const triple of lesson.triples) {
      if (seen.has(triple[0])) continue;
      seen.add(triple[0]);
      uniqueNids.push(triple[0]);
      firstTriples.push(triple);
    }
  }

  const skeleton: CourseSkeleton = {
    validLessons,
    lessonErrors,
    allTriples: validLessons.flatMap((lesson) => lesson.triples),
    nidsByLesson,
    nidSetsByLesson,
    uniqueNids,
    firstTriples,
  };
  skeletonCache.set(index, skeleton);
  return skeleton;
}

/**
 * Which triples the reported-card filter removed. The filter keeps order and
 * triple identity, so one walk finds the few dropped ones without keying all
 * memberships; anything else falls back to comparing keys.
 */
function droppedTriples(
  all: readonly MemberTriple[],
  active: readonly MemberTriple[]
): Set<MemberTriple> {
  const dropped = new Set<MemberTriple>();
  let next = 0;
  for (const triple of all) {
    if (active[next] === triple) next++;
    else dropped.add(triple);
  }
  if (next === active.length) return dropped;

  const activeKeys = new Set(active.map(tripleKey));
  dropped.clear();
  for (const triple of all) {
    if (!activeKeys.has(tripleKey(triple))) dropped.add(triple);
  }
  return dropped;
}

async function buildCourseStateSummary(
  language: LanguageCode,
  index: ContentIndex,
  derivationRevision: number,
  generatedAt: number,
  windowExpiresAt: number
): Promise<CourseStateSummary> {
  const skeleton = courseSkeleton(index);
  const { validLessons, lessonErrors } = skeleton;

  // One global reported-card read. A boundary failure rejects the whole
  // summary (and is retried); lesson-local shape failures were isolated above.
  const activeTriples = await filterReportedLite(skeleton.allTriples, language);
  const dropped = activeTriples === skeleton.allTriples
    ? new Set<MemberTriple>()
    : droppedTriples(skeleton.allTriples, activeTriples);

  let activeNidsByLesson = skeleton.nidsByLesson;
  let activeNidSets = skeleton.nidSetsByLesson;
  let activeNids = skeleton.uniqueNids;
  // Match buildNidLocationMap: first index occurrence wins before the global
  // reported-card filter is considered. Per-lesson memberships remain intact.
  let globalNids = skeleton.uniqueNids;
  if (dropped.size > 0) {
    const nidsByLesson = new Map<string, string[]>();
    const nidSets = new Map<string, ReadonlySet<string>>();
    const nidSet = new Set<string>();
    for (const lesson of validLessons) {
      const nids = lesson.triples
        .filter((triple) => !dropped.has(triple))
        .map((triple) => triple[0]);
      nidsByLesson.set(lesson.meta.id, nids);
      nidSets.set(lesson.meta.id, new Set(nids));
      for (const nid of nids) nidSet.add(nid);
    }
    activeNidsByLesson = nidsByLesson;
    activeNidSets = nidSets;
    activeNids = [...nidSet];
    globalNids = skeleton.firstTriples
      .filter((triple) => !dropped.has(triple))
      .map((triple) => triple[0]);
  }

  // Scheduler replay/known/due state is read exactly once for the whole course.
  const schedulerState = await schedulerStateByNid(
    activeNids,
    new Date(generatedAt),
    language
  );

  const byLesson = new Map<string, LessonCourseState>();
  for (const lesson of validLessons) {
    byLesson.set(
      lesson.meta.id,
      aggregate(activeNidsByLesson.get(lesson.meta.id) ?? [], schedulerState)
    );
  }

  const byNid = new Map<string, ProgressState>();
  const dueNids = new Set<string>();
  for (const nid of activeNids) {
    const state = schedulerState.get(nid);
    byNid.set(nid, state?.progressState ?? "new");
    if (state?.due) dueNids.add(nid);
  }

  let expiresAt = windowExpiresAt;
  for (const state of schedulerState.values()) {
    if (state.dueAt !== null && state.dueAt > generatedAt) {
      expiresAt = Math.min(expiresAt, state.dueAt);
    }
  }

  return {
    language,
    contentVersion: index.version,
    derivationRevision,
    byLesson,
    byNid,
    dueNids,
    // Shared with the skeleton while nothing is reported; read-only by type.
    activeNidsByLesson: activeNidSets,
    schedulerByNid: schedulerState,
    totals: aggregate(globalNids, schedulerState),
    lessonErrors,
    generatedAt,
    expiresAt,
  };
}

/** Test/support hook; derived summaries are process-local and safe to discard. */
export function clearCourseStateCache(): void {
  summaryCache.clear();
}

/**
 * Load the shared course snapshot. Cache identity includes language, immutable
 * content version, scheduler revision, and a short due-time window.
 */
export async function loadCourseStateSummary(
  language: LanguageCode,
  now: Date = schedulingToday()
): Promise<CourseStateSummary> {
  const generatedAt = Number.isFinite(now.getTime()) ? now.getTime() : schedulingNow();
  const index = await loadIndex(language);
  const revision = getDerivationRevision();
  const timeWindow = Math.floor(generatedAt / COURSE_STATE_MAX_AGE_MS);
  const windowExpiresAt = (timeWindow + 1) * COURSE_STATE_MAX_AGE_MS;
  const key = cacheKey(language, index.version, revision, timeWindow);
  const existing = summaryCache.get(key);
  if (existing && generatedAt < existing.expiresAt) return existing.promise;
  if (existing) summaryCache.delete(key);

  // Bound memory after reviews/deploys while retaining independent languages.
  for (const [cachedKey, entry] of summaryCache) {
    if (
      entry.expiresAt <= generatedAt ||
      (entry.language === language &&
        (entry.contentVersion !== index.version || entry.revision !== revision))
    ) {
      summaryCache.delete(cachedKey);
    }
  }

  let entry!: CacheEntry;
  const promise = buildCourseStateSummary(
    language,
    index,
    revision,
    generatedAt,
    windowExpiresAt
  )
    .then((summary) => {
      entry.expiresAt = summary.expiresAt;
      return summary;
    })
    .catch((error) => {
      if (summaryCache.get(key) === entry) summaryCache.delete(key);
      throw error;
    });
  entry = {
    language,
    contentVersion: index.version,
    revision,
    expiresAt: windowExpiresAt,
    promise,
  };
  summaryCache.set(key, entry);
  return promise;
}
