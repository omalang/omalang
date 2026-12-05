import { CHOOSE_A_LESSON, OPEN_COURSE_MAP } from "./courseMapNames";
import type { StoredDailyLessonSelection } from "./dailyLessonSelection";
import type { NextLessonInfo } from "./homeNextLesson";

export interface HomePresentationData {
  readonly selection: Pick<StoredDailyLessonSelection, "lessonId" | "lessonTitle"> | null;
  /** The offered session's actual learning batch size. */
  readonly learnSize: number;
  readonly nextLesson?: Pick<NextLessonInfo, "id" | "progress"> | null;
  readonly totalDue: number;
  readonly totalNew: number;
  /** Existing reviewWhen output, without the "Next review" prefix. */
  readonly futureReviewText: string | null;
  /**
   * The selected lesson is a kept place: its words are all learned and only Patterns are left, so
   * it has no new word, and Learn still opens it (the launch resumes the end of the sitting, R5.6). Left out, false.
   */
  readonly keptPlace?: boolean;
}

/** Home's Learn label for a kept place with no new word left. TODO(copy). */
export const HOME_KEPT_PLACE_LEARN = "Continue lesson";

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
  const progress = data.selection && data.nextLesson?.id === data.selection.lessonId
    ? data.nextLesson.progress
    : null;
  const detail = progress
    ? `${words} · ${progress.known} of ${progress.active} learned`
    : data.learnSize > 0 ? words : "No new words right now";

  const kept = data.keptPlace === true && data.selection !== null;
  let primary: HomePrimaryPresentation;
  if (data.totalDue === 0 && data.totalNew === 0 && !kept) {
    primary = { kind: "trail", label: OPEN_COURSE_MAP, enabled: true };
  } else if ((data.learnSize > 0 || kept) && data.selection !== null) {
    // Home offers Learn only for a lesson it names: Learn opens that lesson.
    primary = { kind: "learn", label: data.learnSize > 0 ? `Learn ${words}` : HOME_KEPT_PLACE_LEARN, enabled: ready };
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

  return {
    title: data.selection?.lessonTitle ?? "Today’s learning session",
    detail,
    primary,
    review,
  };
}
