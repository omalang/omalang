import { ownedTriples, teachingKey } from "./teaching";
import {
  LEARN_COUNT_OPTIONS,
  REVIEW_COUNT_OPTIONS,
  dailySessionId,
  loadChunk,
  loadIndex,
  type ChunkFile,
  type ContentIndex,
  type LanguageCode,
  type LearnCount,
  type Lesson,
  type LessonMeta,
  type LessonMember,
  type ReviewCount,
} from "./content";
import {
  LEARNING_SECONDS_PER_TERM,
  REVIEW_SECONDS_PER_CARD,
  buildDailySession,
  isDueState,
  isNewState,
  isNewCandidate,
  type DailySessionCounts,
  type DailyCandidate,
  type DailySessionPlan,
} from "./dailySessionBuilder";
import {
  loadCourseStateSummary,
  type CourseStateSummary,
} from "./courseState";
import { buildScopedMcPool, type McPoolEntry } from "./distractors";
import { filterReported } from "./scheduler";
import { hydrateNids } from "./customLesson";
import { deriveCoursePath } from "./pathOrder";
import { schedulingToday } from "./clock";

export type DailyReviewRequestCount = 0 | ReviewCount;
export type DailyLearnRequestCount = 0 | LearnCount;

export interface DailySessionRequest {
  language: LanguageCode;
  reviewCount: DailyReviewRequestCount;
  learnCount: DailyLearnRequestCount;
  /** Grammar points and sentences beside the words (a Review only): `reviewCount` counts all three kinds. */
  other?: { grammar: number; sentences: number };
  /** Internal launch-time expansion after an accepted round-up prompt. */
  roundUpReviewCount?: number;
  /** Internal launch-time expansion after an accepted round-up prompt. */
  roundUpLearnCount?: number;
  /** Sticky lesson chosen for the new-word segment. */
  learnLessonId?: string;
  now?: Date;
}

export interface DailySessionPreview {
  plan: DailySessionPlan;
  revision: number;
  contentVersion: string;
  courseIndex: ContentIndex;
}

export interface LoadedDailySession extends DailySessionPreview {
  lesson: Lesson;
  reviewMembers: LessonMember[];
  learnTerms: LessonMember[];
  mcPool: McPoolEntry[];
}

type DailySearchParams = Pick<URLSearchParams, "get" | "getAll">;
const DAILY_LESSON_ID = /^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,199}$/;

export interface DailySessionLoaderDependencies {
  loadIndex: (language: LanguageCode) => Promise<ContentIndex>;
  loadCourseStateSummary: (
    language: LanguageCode,
    now?: Date
  ) => Promise<CourseStateSummary>;
  loadChunk: (language: LanguageCode, subunit: string) => Promise<ChunkFile>;
  hydrateNids: (
    index: ContentIndex,
    nids: readonly string[],
    loadChunkFn?: (subunit: string) => Promise<ChunkFile>
  ) => Promise<LessonMember[]>;
  filterReported: (
    members: LessonMember[],
    language?: string
  ) => Promise<LessonMember[]>;
  buildScopedMcPool: (
    index: ContentIndex,
    sessionId: string,
    loadChunkFn: (subunit: string) => Promise<ChunkFile>,
    scopedNids?: readonly string[]
  ) => Promise<McPoolEntry[]>;
}

const defaultDependencies: DailySessionLoaderDependencies = {
  loadIndex,
  loadCourseStateSummary,
  loadChunk,
  hydrateNids,
  filterReported,
  buildScopedMcPool,
};

function singleParam(params: DailySearchParams, name: string): string | null {
  const values = params.getAll(name);
  return values.length === 1 ? values[0] : null;
}

function parseReviewCount(raw: string | null): DailyReviewRequestCount | null {
  if (raw === "0") return 0;
  if (raw === "all") return "all";
  if (!raw || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return REVIEW_COUNT_OPTIONS.includes(value as ReviewCount)
    ? (value as ReviewCount)
    : null;
}

function parseLearnCount(raw: string | null): DailyLearnRequestCount | null {
  if (raw === "0") return 0;
  if (!raw || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return LEARN_COUNT_OPTIONS.includes(value as LearnCount)
    ? (value as LearnCount)
    : null;
}

/** Both numbers or neither. Undefined: the link has none. Null: the link is wrong. */
function parseOther(params: DailySearchParams): DailySessionRequest["other"] | null {
  const raw = [params.getAll("grammar"), params.getAll("sentences")];
  if (raw.every((values) => values.length === 0)) return undefined;
  if (!raw.every((values) => values.length === 1 && /^(0|[1-9]\d{0,4})$/.test(values[0]))) return null;
  return { grammar: Number(raw[0][0]), sentences: Number(raw[1][0]) };
}

/** How many words a request asks for: its size without the other kinds. */
function wordLimit({ reviewCount, other }: Pick<DailySessionRequest, "reviewCount" | "other">): number | "all" {
  if (reviewCount === "all" || !other) return reviewCount;
  return Math.max(0, reviewCount - other.grammar - other.sentences);
}

/** Validate the authoritative virtual id and both externally supplied caps. */
export function parseDailySessionRequest(
  id: string,
  language: LanguageCode,
  params: DailySearchParams
): Pick<DailySessionRequest, "reviewCount" | "learnCount" | "learnLessonId" | "other"> | null {
  if (id !== dailySessionId(language)) return null;
  const reviewCount = parseReviewCount(singleParam(params, "review"));
  const learnCount = parseLearnCount(singleParam(params, "learn"));
  const lessonValues = params.getAll("lesson");
  const learnLessonId = lessonValues.length === 0
    ? undefined
    : lessonValues.length === 1 && DAILY_LESSON_ID.test(lessonValues[0])
      ? lessonValues[0]
      : null;
  const other = parseOther(params);
  if (reviewCount === null || learnCount === null || learnLessonId === null || other === null || (other && learnCount !== 0)) {
    return null;
  }
  return {
    reviewCount,
    learnCount,
    ...(learnLessonId ? { learnLessonId } : {}),
    ...(other ? { other } : {}),
  };
}

function seedFor(
  language: LanguageCode,
  contentVersion: string,
  revision: number,
  now: Date
): string {
  const day = Math.floor(now.getTime() / 86_400_000);
  return `${language}:${contentVersion}:${revision}:${day}`;
}

function allCandidateLessons(index: ContentIndex) {
  return [
    ...index.lessons.map((meta, lessonOrder) => ({
      meta,
      lessonOrder,
      optionalContent: false,
    })),
    ...(index.bonus ?? []).map((meta, offset) => ({
      meta,
      lessonOrder: index.lessons.length + offset,
      optionalContent: true,
    })),
    ...(index.supplemental ?? []).map((meta, offset) => ({
      meta,
      lessonOrder:
        index.lessons.length + (index.bonus?.length ?? 0) + offset,
      optionalContent: true,
    })),
  ];
}

function candidatesFromSnapshot(
  index: ContentIndex,
  summary: CourseStateSummary
): DailyCandidate[] {
  return allCandidateLessons(index).flatMap(
    ({ meta, lessonOrder, optionalContent }) => {
      const active = summary.activeNidsByLesson.get(meta.id) ?? new Set<string>();
      return ownedTriples(meta).map((triple, memberOrder) => {
        const nid=teachingKey(index,triple);
        const scheduler = summary.schedulerByNid.get(nid);
        const state = scheduler?.progressState ?? summary.byNid.get(nid) ?? "new";
        return {
          nid,
          lessonId: meta.id,
          lessonOrder,
          memberOrder,
          unit: meta.unit,
          state,
          dueAt:
            active.has(nid) && scheduler?.due === true
              ? scheduler.dueAt
              : null,
          newEligible: active.has(nid),
          optionalContent,
        } satisfies DailyCandidate;
      });
    }
  );
}

function estimateMinutes(reviewCount: number, learnCount: number): number {
  const seconds =
    reviewCount * REVIEW_SECONDS_PER_CARD +
    learnCount * LEARNING_SECONDS_PER_TERM;
  return seconds === 0 ? 0 : Math.ceil(seconds / 60);
}

export async function loadDailySessionPreview(
  request: DailySessionRequest,
  dependencies: DailySessionLoaderDependencies = defaultDependencies
): Promise<DailySessionPreview> {
  const now = request.now ?? schedulingToday();
  const [index, summary] = await Promise.all([
    dependencies.loadIndex(request.language),
    dependencies.loadCourseStateSummary(request.language, now),
  ]);
  return buildDailySessionPreview(request, index, summary);
}

function assertSnapshotMatches(language: LanguageCode, index: ContentIndex, summary: CourseStateSummary): void {
  if (
    index.language !== language ||
    summary.language !== language ||
    summary.contentVersion !== index.version
  ) {
    throw new Error("The course content changed. Return Home and try again.");
  }
}

export type { DailySessionCounts };

/** Home's counts: the preview's eligibility without candidates, path or queue. */
export function buildDailySessionCounts(
  request: Pick<DailySessionRequest, "language" | "learnCount" | "learnLessonId">,
  index: ContentIndex,
  summary: CourseStateSummary
): DailySessionCounts {
  assertSnapshotMatches(request.language, index, summary);
  let target = request.learnLessonId;          // undefined → the preview's fallback, found on the walk
  let totalDue = 0;
  let totalNew = 0;
  let lessonNew = 0;
  const seen = new Set<string>();
  const seenInTarget = new Set<string>();
  const groups: ReadonlyArray<readonly [readonly LessonMeta[], boolean]> = [
    [index.lessons, false], [index.bonus ?? [], true], [index.supplemental ?? [], true],
  ];
  for (const [lessons, optionalContent] of groups) {
    for (const meta of lessons) {
      const active = summary.activeNidsByLesson.get(meta.id);
      for (const triple of ownedTriples(meta)) {
        const nid=teachingKey(index,triple);
        const scheduler = summary.schedulerByNid.get(nid);
        const state = scheduler?.progressState ?? summary.byNid.get(nid) ?? "new";
        const newEligible = active?.has(nid) === true;
        const dueAt = newEligible && scheduler?.due === true ? scheduler.dueAt : null;
        const isNew = isNewState(optionalContent, newEligible, state, dueAt);
        if (target === undefined && isNew) target = meta.id;
        if (!seen.has(nid)) {
          seen.add(nid);
          if (isDueState(state, dueAt)) totalDue++;
          else if (isNew) totalNew++;
        }
        if (meta.id === target && !seenInTarget.has(nid)) {
          seenInTarget.add(nid);
          if (isNew) lessonNew++;
        }
      }
    }
  }
  return { totalDue, totalNew, learnSize: Math.min(lessonNew, Math.max(0, Math.floor(request.learnCount))) };
}

/** Home's counts for a caller without a snapshot: one index + summary read, no review queue. Read only. */
export async function loadDailySessionCounts(
  request: Pick<DailySessionRequest, "language" | "learnCount" | "learnLessonId">,
  now: Date = schedulingToday()
): Promise<DailySessionCounts> {
  const [index, summary] = await Promise.all([loadIndex(request.language), loadCourseStateSummary(request.language, now)]);
  return buildDailySessionCounts(request, index, summary);
}

/** Build from the caller's validated snapshot without another scheduler read. */
export function buildDailySessionPreview(
  request: DailySessionRequest,
  index: ContentIndex,
  summary: CourseStateSummary
): DailySessionPreview {
  const now = request.now ?? schedulingToday();
  assertSnapshotMatches(request.language, index, summary);

  // A tree-3 index is used as it is: its verified word keys are bound to that object, and a copy has none.
  const courseIndex: ContentIndex = index.library_tree?.schema_version === 3
    ? index
    : { ...index, lessons: deriveCoursePath(index.lessons).lessons };
  const candidates = candidatesFromSnapshot(courseIndex, summary);
  const fallbackLearnLessonId = candidates.find(isNewCandidate)?.lessonId ?? "";
  const plan = buildDailySession(candidates, {
    reviewCount: request.roundUpReviewCount ?? wordLimit(request),
    learnCount: request.roundUpLearnCount ?? request.learnCount,
    learnLessonId: request.learnLessonId ?? fallbackLearnLessonId,
    seed: seedFor(
      request.language,
      index.version,
      summary.derivationRevision,
      now
    ),
  });
  return {
    plan,
    revision: summary.derivationRevision,
    contentVersion: index.version,
    courseIndex,
  };
}

function reconcilePlan(
  plan: DailySessionPlan,
  activeNids: ReadonlySet<string>
): DailySessionPlan {
  const review = plan.review.filter((candidate) => activeNids.has(candidate.nid));
  const learn = plan.learn.filter((candidate) => activeNids.has(candidate.nid));
  const omittedLearn = plan.learn.find((candidate) => !activeNids.has(candidate.nid));
  return {
    ...plan,
    review,
    learn,
    remainingDue: plan.remainingDue + plan.review.length - review.length,
    remainingNew: plan.remainingNew + plan.learn.length - learn.length,
    remainingInLearnLesson:
      plan.remainingInLearnLesson + plan.learn.length - learn.length,
    nextLessonId: omittedLearn?.lessonId ?? plan.nextLessonId,
    estimatedMinutes: estimateMinutes(review.length, learn.length),
  };
}

export async function loadDailySession(
  request: DailySessionRequest,
  dependencies: DailySessionLoaderDependencies = defaultDependencies
): Promise<LoadedDailySession> {
  // This is the one launch-time rebuild. Everything below uses this frozen plan.
  const preview = await loadDailySessionPreview(request, dependencies);
  const selectedNids = [
    ...preview.plan.review.map((candidate) => candidate.nid),
    ...preview.plan.learn.map((candidate) => candidate.nid),
  ];
  const loadSelectedChunk = (subunit: string) =>
    dependencies.loadChunk(request.language, subunit);
  const hydrated = await dependencies.hydrateNids(
    preview.courseIndex,
    selectedNids,
    loadSelectedChunk
  );
  const activeMembers = await dependencies.filterReported(
    hydrated,
    request.language
  );
  const activeNids = new Set(activeMembers.map((member) => member.nid));
  const plan = reconcilePlan(preview.plan, activeNids);
  const memberByNid = new Map(activeMembers.map((member) => [member.nid, member]));
  const reviewMembers = plan.review.flatMap((candidate) => {
    const selected = memberByNid.get(candidate.nid);
    return selected ? [selected] : [];
  });
  const learnTerms = plan.learn.flatMap((candidate) => {
    const selected = memberByNid.get(candidate.nid);
    return selected ? [selected] : [];
  });
  const finalNids = [...reviewMembers, ...learnTerms].map((member) => member.nid);
  const id = dailySessionId(request.language);
  const mcPool = finalNids.length === 0
    ? []
    : await dependencies.buildScopedMcPool(
        preview.courseIndex,
        id,
        loadSelectedChunk,
        finalNids
      );
  // A session of one lesson's new words carries that lesson's name (the card
  // chip and the completion screen read it); mixed sessions stay "Today's".
  const learnLessonIds = new Set(plan.learn.map((candidate) => candidate.lessonId));
  const onlyLesson = plan.review.length === 0 && learnLessonIds.size === 1
    ? preview.courseIndex.lessons.find((meta) => learnLessonIds.has(meta.id))
    : undefined;
  const lesson: Lesson = {
    id,
    title: onlyLesson?.title ?? "Today's session",
    theme: "__unit__",
    r: 0,
    c: 0,
    order: 0,
    seq: 0,
    members: [...reviewMembers, ...learnTerms],
  };

  return {
    ...preview,
    plan,
    lesson,
    reviewMembers,
    learnTerms,
    mcPool,
  };
}
