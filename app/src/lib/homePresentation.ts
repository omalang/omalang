import { CAUGHT_UP_TITLE, CONTINUE_LESSON, START_LESSON, lessonButtonLabel, nextReviewDetail } from "./learnerTerms";
import { CHOOSE_A_LESSON, OPEN_COURSE_MAP } from "./courseMapNames";
import type { StoredDailyLessonSelection } from "./dailyLessonSelection";
import type { NextLessonInfo } from "./homeNextLesson";

export interface HomePresentationData {
  readonly selection: Pick<StoredDailyLessonSelection, "lessonId" | "lessonTitle"> | null;
  /** The offered session's actual learning batch size. */
  readonly learnSize: number;
  readonly nextLesson?: Pick<NextLessonInfo, "id" | "purpose" | "progress"> | null;
  readonly totalDue: number;
  readonly totalNew: number;
  /** Existing reviewWhen output, without the "Next review" prefix. */
  readonly futureReviewText: string | null;
  /**
   * The selected lesson is a kept place: its words are all learned and only Patterns are left, so
   * it has no new word, and Learn still opens it (the launch resumes the end of the sitting). Left out, false.
   */
  readonly keptPlace?: boolean;
  /** The selected lesson has all its words known and a Pattern still to learn: Learn opens it for the Pattern. Left out, false. */
  readonly grammarLeft?: boolean;
}

/** Home's Learn label for a kept place with no new word left. */
export const HOME_KEPT_PLACE_LEARN = CONTINUE_LESSON;
/** Home's Learn label for a lesson with only grammar left. */
export const HOME_GRAMMAR_LEARN = START_LESSON;

/** Home's lesson button: Continue when the lesson is kept, or new words are left and some were learned; else Start. */
export function homeLessonLabel({ kept, learnSize, coverage }: {
  readonly kept: boolean;
  readonly learnSize: number;
  readonly coverage: { readonly introduced: number } | null;
}): string {
  return lessonButtonLabel(kept || (learnSize > 0 && coverage !== null && coverage.introduced > 0));
}

export interface HomePresentationInput {
  readonly data: HomePresentationData | null;
  readonly ready: boolean;
  /** Progress failed; supplied data still takes precedence over this flag. */
  readonly failed: boolean;
}

export interface HomePrimaryPresentation {
  readonly kind: "learn" | "choose" | "trail" | "placeholder";
  readonly label: string | null;
  readonly enabled: boolean;
}

export interface HomeReviewPresentation {
  readonly kind: "due" | "next" | "caught-up" | "unavailable" | "placeholder";
  readonly label: string | null;
  /** Accessible name for the existing review-only action; null for static status. */
  readonly actionLabel: string | null;
  readonly enabled: boolean;
}

export interface HomePresentation {
  /** Null means a skeleton slot, never fabricated lesson information. */
  readonly title: string | null;
  readonly coverage: { readonly introduced: number; readonly total: number; readonly known: number } | null;
  readonly detail: string | null;
  readonly primary: HomePrimaryPresentation;
  readonly review: HomeReviewPresentation;
}

/**
 * Derive Lakeland next-step copy from supplied data only.
 * Selection, relative-time formatting, recovery notices and callbacks stay with
 * the caller. Static destinations remain operable while counts update.
 */
export function homePresentation(input: HomePresentationInput): HomePresentation {
  const { data, ready, failed } = input;
  if (!data) {
    return {
      title: null,
      coverage: null,
      detail: null,
      primary: { kind: "placeholder", label: null, enabled: false },
      review: {
        kind: failed ? "unavailable" : "placeholder",
        label: failed ? "Reviews unavailable" : null,
        actionLabel: null,
        enabled: false,
      },
    };
  }

  const words = `${data.learnSize} new ${data.learnSize === 1 ? "word" : "words"}`;
  const coverage = lessonCoverage(data);
  const kept = data.keptPlace === true && data.selection !== null;
  const grammar = data.grammarLeft === true && data.selection !== null && !kept;
  const grammarDetail = grammar ? "All words known · grammar to learn" : null;
  const detail = coverage
    ? data.nextLesson?.purpose ?? grammarDetail
    : data.learnSize > 0 ? words : grammarDetail ?? "No new words right now";

  let primary: HomePrimaryPresentation;
  if (data.totalDue === 0 && data.totalNew === 0 && !kept && !grammar) {
    primary = { kind: "trail", label: OPEN_COURSE_MAP, enabled: true };
  } else if ((data.learnSize > 0 || kept || grammar) && data.selection !== null) {
    // Home offers Learn only for a lesson it names: Learn opens that lesson.
    primary = { kind: "learn", label: homeLessonLabel({ kept, learnSize: data.learnSize, coverage }), enabled: ready };
  } else {
    primary = { kind: "choose", label: CHOOSE_A_LESSON, enabled: true };
  }

  let review: HomeReviewPresentation;
  if (data.totalDue > 0) {
    const label = `${data.totalDue} ${data.totalDue === 1 ? "review" : "reviews"} due`;
    review = {
      kind: "due",
      label,
      actionLabel: `${label}. Review`,
      enabled: ready,
    };
  } else if (data.futureReviewText !== null) {
    review = {
      kind: "next",
      label: `Next review ${data.futureReviewText}`,
      actionLabel: null,
      enabled: false,
    };
  } else {
    review = {
      kind: "caught-up",
      label: "All caught up",
      actionLabel: null,
      enabled: false,
    };
  }

  if (primary.kind === "trail") {
    return {
      title: CAUGHT_UP_TITLE, coverage: null, primary, review,
      detail: data.futureReviewText !== null ? nextReviewDetail(data.futureReviewText) : null,
    };
  }
  return {
    title: data.selection?.lessonTitle ?? "Today’s learning session",
    coverage,
    detail,
    primary,
    review,
  };
}

export function lessonCoverage(data: Pick<HomePresentationData, "selection" | "nextLesson">) {
  const progress = data.selection && data.nextLesson?.id === data.selection.lessonId
    ? data.nextLesson.progress
    : null;
  return progress
    ? { introduced: progress.introduced, total: progress.active, known: progress.labelKnown } : null;
}
