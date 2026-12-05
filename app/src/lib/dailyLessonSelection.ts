import type { ContentIndex, LanguageCode } from "./content";
import type { CourseStateSummary } from "./courseState";
import type { GatingEvaluation } from "./courseGating";
import { createFoundationsLessons } from "./coreInjections";
import { isReviewedPathwayPreview } from "./pathwayPreview";
import { accountOwnedStorageKey } from "./localNamespace";
import {
  groupLessonsByPathway,
  orderReviewedPathwayLessons,
  type PathwayPreview,
} from "./pathwayPreview";

export interface DailyLessonCandidate {
  readonly id: string;
  readonly title: string;
  readonly activeWordCount: number;
  readonly knownCount: number;
  /**
   * True when the lesson hosts a grammar bite the learner has not finished
   * (grammar unification, VOCAB.md r3 §6). Such a lesson is still to do even
   * when every word is learned, and even when it has no active word left (all
   * its cards hidden), so its grammar is not hidden. Absent or false leaves the
   * word rule as it was. Lake counting (lakeState) does not read it.
   */
  readonly grammarPending?: boolean;
}

export interface DailyPathwayCandidate {
  readonly id: string;
  readonly label: string;
  readonly lessons: readonly DailyLessonCandidate[];
}

export interface DailyLessonChoice {
  readonly seed: string;
  readonly pathwayId: string;
  readonly pathwayLabel: string;
  readonly lessonId: string;
  readonly lessonTitle: string;
}

export interface StoredDailyLessonSelection extends DailyLessonChoice {
  readonly schemaVersion: 1;
  readonly language: LanguageCode;
  readonly contentVersion: string;
}

interface ResolveSelectionOptions {
  readonly candidates: readonly DailyPathwayCandidate[];
  readonly language: LanguageCode;
  readonly contentVersion: string;
  readonly stored: StoredDailyLessonSelection | null;
  readonly recompute: boolean;
  readonly freshCourse?: boolean;
  readonly seedFactory: () => string;
}

const SELECTION_KEY = "polku-daily-lesson-selection";
const RECOMPUTE_KEY = "polku-daily-lesson-recompute";

function hashSeed(seed: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index++) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function lessonComplete(lesson: DailyLessonCandidate): boolean {
  return (
    lesson.activeWordCount > 0 &&
    lesson.knownCount >= lesson.activeWordCount &&
    !lesson.grammarPending
  );
}

/** Words still to learn, or a grammar bite still to do; the bite counts whatever the lesson's words. */
function lessonIncomplete(lesson: DailyLessonCandidate): boolean {
  if (lesson.grammarPending) return true;
  return lesson.activeWordCount > 0 && !lessonComplete(lesson);
}

/** Select once per event; callers persist the returned result, not its inputs. */
export function chooseDailyLesson(
  candidates: readonly DailyPathwayCandidate[],
  seed: string
): DailyLessonChoice | null {
  const available = candidates
    .map((pathway) => ({
      pathway,
      completedCount: pathway.lessons.filter(lessonComplete).length,
      lesson: pathway.lessons.find(lessonIncomplete),
    }))
    .filter(
      (entry): entry is typeof entry & { lesson: DailyLessonCandidate } =>
        Boolean(entry.lesson)
    );
  if (available.length === 0) return null;

  const lowestCompleted = Math.min(
    ...available.map(({ completedCount }) => completedCount)
  );
  const tied = available
    .filter(({ completedCount }) => completedCount === lowestCompleted)
    .sort((left, right) => left.pathway.id.localeCompare(right.pathway.id));
  const selected = tied[hashSeed(seed) % tied.length];
  return {
    seed,
    pathwayId: selected.pathway.id,
    pathwayLabel: selected.pathway.label,
    lessonId: selected.lesson.id,
    lessonTitle: selected.lesson.title,
  };
}

/**
 * `grammarPending`: ids of the lessons that host an unfinished grammar bite
 * (wovenLesson.lessonsWithUnfinishedBites). Omitted, every lesson follows the
 * word rule alone, as before.
 */
export function dailyPathwayCandidates(
  index: ContentIndex,
  preview: PathwayPreview | null,
  summary: CourseStateSummary,
  grammarPending: ReadonlySet<string> = new Set()
): DailyPathwayCandidate[] {
  const candidate = (lesson: { id: string; title: string }): DailyLessonCandidate => {
    const state = summary.byLesson.get(lesson.id);
    return {
      id: lesson.id,
      title: lesson.title,
      activeWordCount: state?.activeWordCount ?? 0,
      knownCount: state?.knownCount ?? 0,
      ...(grammarPending.has(lesson.id) ? { grammarPending: true } : {}),
    };
  };
  if (!preview) {
    return [{
      id: "course",
      label: "Course",
      lessons: index.lessons.map(candidate),
    }];
  }

  const grouped = groupLessonsByPathway(index.lessons, preview);
  return preview.pathways.map((pathway) => ({
    id: pathway.id,
    label: pathway.label,
    lessons: orderReviewedPathwayLessons(
      pathway.id === "foundations" && isReviewedPathwayPreview(preview)
        ? createFoundationsLessons(index.lessons, preview)
        : grouped.byPathway[pathway.id] ?? [],
      pathway
    ).map(candidate),
  }));
}

function storedSelectionIsUsable(
  stored: StoredDailyLessonSelection,
  options: ResolveSelectionOptions
): boolean {
  if (
    stored.language !== options.language ||
    stored.contentVersion !== options.contentVersion
  ) {
    return false;
  }
  const pathway = options.candidates.find(
    (candidate) => candidate.id === stored.pathwayId
  );
  const lesson = pathway?.lessons.find(
    (candidate) => candidate.id === stored.lessonId
  );
  return Boolean(lesson && lessonIncomplete(lesson));
}

export function resolveDailyLessonSelection(
  options: ResolveSelectionOptions
): StoredDailyLessonSelection | null {
  // A fresh course starts at Foundations, even if an older Home persisted a tie choice.
  const foundations = options.freshCourse
    ? options.candidates.find(candidate => candidate.id === "foundations")
    : undefined;
  const first = foundations?.lessons.find(lessonIncomplete);
  if (foundations && first) {
    return {
      schemaVersion: 1, language: options.language, contentVersion: options.contentVersion,
      seed: options.stored?.seed ?? options.seedFactory(),
      pathwayId: foundations.id, pathwayLabel: foundations.label,
      lessonId: first.id, lessonTitle: first.title,
    };
  }
  if (
    !options.recompute &&
    options.stored &&
    storedSelectionIsUsable(options.stored, options)
  ) {
    return options.stored;
  }
  const choice = chooseDailyLesson(options.candidates, options.seedFactory());
  return choice
    ? {
        schemaVersion: 1,
        language: options.language,
        contentVersion: options.contentVersion,
        ...choice,
      }
    : null;
}

/**
 * Home's pick under the unlock cascade (spec §1.4, §4.2). With no gating
 * evaluation (an ungated tree) this is today's chooser. On a gated tree the
 * pick is the evaluator's recommendation, revalidated on every run, so a
 * stored pick that is complete, no longer startable or no longer recommended
 * is replaced. Fail-closed keeps today's chooser over the startable lessons
 * of the visible pathways only.
 *
 * A candidate lesson marked `grammarPending` is still to do on every path. On
 * the gated path the evaluator, whose progress view is word-only, is asked for
 * its pick with those lessons counted as not complete (`recommendationWith`);
 * its frontier, unlocks and lakes are not touched.
 */
export function resolveGatedDailyLessonSelection(
  options: ResolveSelectionOptions & {
    readonly evaluation: GatingEvaluation | null;
    readonly index?: Pick<ContentIndex, "lessons">;
    readonly pathwayLabels?: ReadonlyMap<string, string>;
  }
): StoredDailyLessonSelection | null {
  const { evaluation } = options;
  if (!evaluation) return resolveDailyLessonSelection(options);
  if (evaluation.failClosed) {
    return resolveDailyLessonSelection({ ...options, candidates: failClosedCandidates(options.candidates, evaluation) });
  }
  const grammarPending = new Set(
    options.candidates
      .flatMap((pathway) => pathway.lessons)
      .filter((lesson) => lesson.grammarPending)
      .map((lesson) => lesson.id)
  );
  const recommendation =
    grammarPending.size > 0 ? evaluation.recommendationWith(grammarPending) : evaluation.recommendation;
  if (!recommendation) return null;
  const pathway = options.candidates.find((candidate) => candidate.id === recommendation.pathwayId);
  const title =
    options.candidates.flatMap((candidate) => candidate.lessons).find((lesson) => lesson.id === recommendation.lessonId)?.title ??
    options.index?.lessons.find((lesson) => lesson.id === recommendation.lessonId)?.title ??
    recommendation.lessonId;
  return {
    schemaVersion: 1,
    language: options.language,
    contentVersion: options.contentVersion,
    seed: options.stored?.seed ?? options.seedFactory(),
    pathwayId: recommendation.pathwayId,
    pathwayLabel: pathway?.label ?? options.pathwayLabels?.get(recommendation.pathwayId) ?? recommendation.pathwayId,
    lessonId: recommendation.lessonId,
    lessonTitle: title,
  };
}

/**
 * The lessons Home may pick under a fail-closed gate: the startable lessons of the visible pathways. The gated pick
 * (resolveGatedDailyLessonSelection) and a kept place are both held to them.
 */
function failClosedCandidates(
  candidates: readonly DailyPathwayCandidate[],
  evaluation: GatingEvaluation
): DailyPathwayCandidate[] {
  return candidates
    .filter((pathway) => evaluation.visiblePathways.has(pathway.id))
    .map((pathway) => ({
      ...pathway,
      lessons: pathway.lessons.filter((lesson) => evaluation.canStart(lesson.id)),
    }));
}

/**
 * Home's lesson when a play-order checkpoint keeps a place: the kept lesson (keptLesson,
 * lib/keptPlace.ts) is named ahead of the pick, with its own pathway (the gating evaluator's, as the trail opens
 * it, else the pathway Home lists it under), its title and its pathway's label. The pick stands when nothing is
 * kept, when it is the same lesson, or when no pathway holds the kept lesson. Nothing is stored: the pick is.
 * Under a fail-closed gate the pick also stands when the kept lesson is not one of failClosedCandidates (I2.3).
 */
export function selectionWithKeptPlace(
  selection: StoredDailyLessonSelection | null,
  kept: string | null,
  options: {
    readonly candidates: readonly DailyPathwayCandidate[];
    readonly evaluation: GatingEvaluation | null;
    readonly language: LanguageCode;
    readonly contentVersion: string;
    readonly seedFactory: () => string;
    readonly index?: Pick<ContentIndex, "lessons">;
    readonly pathwayLabels?: ReadonlyMap<string, string>;
  }
): StoredDailyLessonSelection | null {
  if (kept === null || selection?.lessonId === kept) return selection;
  const { evaluation } = options;
  // I2.3: under a fail-closed gate a kept lesson is held to the gated pick's limits, the startable lessons of
  // the visible pathways (failClosedCandidates, as resolveGatedDailyLessonSelection limits the pick).
  const eligible = evaluation?.failClosed ? failClosedCandidates(options.candidates, evaluation) : options.candidates;
  const listed = eligible.find((candidate) => candidate.lessons.some((lesson) => lesson.id === kept));
  if (evaluation?.failClosed && !listed) return selection;
  const pathwayId = evaluation?.pathwayOf(kept) ?? listed?.id ?? null;
  if (!pathwayId) return selection;
  const pathway = options.candidates.find((candidate) => candidate.id === pathwayId);
  const title =
    options.candidates.flatMap((candidate) => candidate.lessons).find((lesson) => lesson.id === kept)?.title ??
    options.index?.lessons.find((lesson) => lesson.id === kept)?.title ??
    kept;
  return {
    schemaVersion: 1,
    language: options.language,
    contentVersion: options.contentVersion,
    seed: selection?.seed ?? options.seedFactory(),
    pathwayId,
    pathwayLabel: pathway?.label ?? options.pathwayLabels?.get(pathwayId) ?? pathwayId,
    lessonId: kept,
    lessonTitle: title,
  };
}

function selectionStorageKey(language: LanguageCode): string {
  return accountOwnedStorageKey(`${SELECTION_KEY}:${language}`);
}

function recomputeStorageKey(language: LanguageCode): string {
  return accountOwnedStorageKey(`${RECOMPUTE_KEY}:${language}`);
}

export function readDailyLessonSelection(
  storage: Pick<Storage, "getItem">,
  language: LanguageCode
): StoredDailyLessonSelection | null {
  try {
    const value: unknown = JSON.parse(
      storage.getItem(selectionStorageKey(language)) ?? "null"
    );
    if (!value || typeof value !== "object") return null;
    const item = value as Record<string, unknown>;
    return item.schemaVersion === 1 &&
      item.language === language &&
      typeof item.contentVersion === "string" &&
      typeof item.seed === "string" &&
      typeof item.pathwayId === "string" &&
      typeof item.pathwayLabel === "string" &&
      typeof item.lessonId === "string" &&
      typeof item.lessonTitle === "string"
      ? (item as unknown as StoredDailyLessonSelection)
      : null;
  } catch {
    return null;
  }
}

export function writeDailyLessonSelection(
  storage: Pick<Storage, "setItem">,
  selection: StoredDailyLessonSelection
): void {
  try {
    storage.setItem(
      selectionStorageKey(selection.language),
      JSON.stringify(selection)
    );
  } catch {
    // A blocked local store degrades to a fresh selection on the next visit.
  }
}

export function requestDailyLessonRecompute(
  storage: Pick<Storage, "setItem">,
  language: LanguageCode
): void {
  try {
    storage.setItem(recomputeStorageKey(language), "1");
  } catch {
    // Best-effort navigation hint only.
  }
}

export function consumeDailyLessonRecompute(
  storage: Pick<Storage, "getItem" | "removeItem">,
  language: LanguageCode
): boolean {
  try {
    const key = recomputeStorageKey(language);
    const requested = storage.getItem(key) === "1";
    if (requested) storage.removeItem(key);
    return requested;
  } catch {
    return false;
  }
}

export function mintDailySelectionSeed(): string {
  return globalThis.crypto.randomUUID();
}
