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
  type LessonMember,
  type ReviewCount,
} from "./content";
import {
  LEARNING_SECONDS_PER_TERM,
  REVIEW_SECONDS_PER_CARD,
  buildDailySession,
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

/** Validate the authoritative virtual id and both externally supplied caps. */
export function parseDailySessionRequest(
  id: string,
  language: LanguageCode,
  params: DailySearchParams
): Pick<DailySessionRequest, "reviewCount" | "learnCount" | "learnLessonId"> | null {
  if (id !== dailySessionId(language)) return null;
  const reviewCount = parseReviewCount(singleParam(params, "review"));
  const learnCount = parseLearnCount(singleParam(params, "learn"));
  const lessonValues = params.getAll("lesson");
  const learnLessonId = lessonValues.length === 0
    ? undefined
    : lessonValues.length === 1 && DAILY_LESSON_ID.test(lessonValues[0])
      ? lessonValues[0]
      : null;
  if (reviewCount === null || learnCount === null || learnLessonId === null) {
    return null;
  }
  return {
    reviewCount,
    learnCount,
    ...(learnLessonId ? { learnLessonId } : {}),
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
      return meta.m.map(([nid], memberOrder) => {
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

/** Build from the caller's validated snapshot without another scheduler read. */
export function buildDailySessionPreview(
  request: DailySessionRequest,
  index: ContentIndex,
  summary: CourseStateSummary
): DailySessionPreview {
  const now = request.now ?? schedulingToday();
  if (
    index.language !== request.language ||
    summary.language !== request.language ||
    summary.contentVersion !== index.version
  ) {
    throw new Error("Daily session content changed. Return Home and try again.");
  }

  const courseIndex: ContentIndex = {
    ...index,
    lessons: deriveCoursePath(index.lessons).lessons,
  };
  const candidates = candidatesFromSnapshot(courseIndex, summary);
  const fallbackLearnLessonId = candidates.find(
    (candidate) =>
      !candidate.optionalContent &&
      candidate.newEligible &&
      candidate.state === "new" &&
      candidate.dueAt === null
  )?.lessonId ?? "";
  const plan = buildDailySession(candidates, {
    reviewCount: request.roundUpReviewCount ?? request.reviewCount,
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
