import { getStoredLearnCount, getStoredReviewCount } from "@/lib/content";
import { getStoredExerciseTypes } from "@/lib/exerciseTypes";
import type { StoredDailyLessonSelection } from "@/lib/dailyLessonSelection";
import { buildLibraryReturnTo, buildSessionUrl, type SessionOrigin } from "@/lib/sessionNavigation";
import { getStoredReviewMode } from "@/lib/settings";
import { reviewModeForTypingPreference } from "@/lib/studyPreferences";
import { typingAvailableNow } from "@/lib/suspendableModalities";

/**
 * How sessions begun here run and where they come back to: the learner's
 * stored choices, read once per render rather than once per row.
 */
export interface Launch {
  readonly pathwayId: string;
  readonly returnTo: string;
  /** Where the learner begins: the trail unless said (Home opens its lesson with `origin: "home"`). */
  readonly origin?: SessionOrigin;
  readonly learnCount: ReturnType<typeof getStoredLearnCount>;
  readonly reviewCount: ReturnType<typeof getStoredReviewCount>;
  readonly exerciseTypes: ReturnType<typeof getStoredExerciseTypes>;
  readonly reviewMode: ReturnType<typeof reviewModeForTypingPreference>;
}

export function launchFor(pathwayId: string, returnTo = `/pathways/${pathwayId}`, origin?: SessionOrigin): Launch {
  return {
    pathwayId,
    returnTo,
    ...(origin ? { origin } : {}),
    learnCount: getStoredLearnCount(),
    reviewCount: getStoredReviewCount(),
    exerciseTypes: getStoredExerciseTypes(),
    reviewMode: reviewModeForTypingPreference(getStoredReviewMode(), typingAvailableNow()),
  };
}

export function learnHref(launch: Launch, lessonId: string): string {
  return buildSessionUrl({
    lessonId,
    mode: "learn",
    count: launch.learnCount,
    exerciseTypes: launch.exerciseTypes,
    origin: launch.origin ?? "pathways",
    returnTo: launch.returnTo,
    pathwayId: launch.pathwayId,
  });
}

/**
 * Where the Library's Learn button opens: the learner's stored Learn count, as every other learn
 * entry sends it (launchFor), never the lesson's new-word count; back to the Library's lesson page.
 */
export function libraryLearnHref(lessonId: string, pathwayId: string | null): string {
  return buildSessionUrl({
    lessonId,
    mode: "learn",
    count: getStoredLearnCount(),
    origin: "library",
    returnTo: buildLibraryReturnTo(lessonId),
    ...(pathwayId ? { pathwayId } : {}),
  });
}

/**
 * Where Home's learn control opens: the lesson Home names, with the same
 * launch the trail's current lesson gets (`learnHref`, as `trailLessonHref` calls it), back to Home. Home has no learn
 * session of its own: no daily id, no review part, no word count of its own. Null when Home names no lesson.
 * The launch is built for the selected lesson's own pathway: a launch passed in keeps its other choices,
 * never another lesson's pathway. Home's selection names a kept place itself (selectionWithKeptPlace).
 */
export function homeLearnHref(
  selection: Pick<StoredDailyLessonSelection, "lessonId" | "pathwayId"> | null,
  launch?: Launch,
): string | null {
  if (!selection || !selection.lessonId) return null;
  return learnHref({ ...(launch ?? launchFor(selection.pathwayId, "/", "home")), pathwayId: selection.pathwayId }, selection.lessonId);
}

/**
 * Where Home's Learn control opens when it is clicked (app/page.tsx handleLearnNew): Home's lesson by
 * homeLearnHref, once Home's counts are ready. With no new word left anywhere it opens nothing, unless Home's lesson is a
 * kept place: its words are all learned, and its launch resumes the end of the sitting, whose Continue plays the
 * Patterns left. A lesson with only grammar left (`grammarLeft`) opens too, for its Patterns.
 */
export function homeLearnTarget(
  home: {
    readonly ready: boolean;
    readonly totalNew: number;
    readonly keptPlace: boolean;
    readonly grammarLeft?: boolean;
    readonly selection: Pick<StoredDailyLessonSelection, "lessonId" | "pathwayId"> | null;
  } | null
): string | null {
  if (!home || !home.ready) return null;
  if (home.totalNew === 0 && !home.keptPlace && !home.grammarLeft) return null;
  return homeLearnHref(home.selection);
}

/** Due words are reviewed; a lesson with none due is practised in full. */
export function reviewHref(launch: Launch, lessonId: string, due: number): string {
  return buildSessionUrl({
    lessonId,
    mode: "review",
    count: due > 0 ? launch.reviewCount : "all",
    rmode: launch.reviewMode,
    ...(due > 0 ? {} : { scope: "practice" as const }),
    exerciseTypes: launch.exerciseTypes,
    origin: launch.origin ?? "pathways",
    returnTo: launch.returnTo,
    pathwayId: launch.pathwayId,
  });
}

/** A lesson's word list: the Library's lesson page (each word, its meaning and its state). Opening it queues nothing. */
export function wordListHref(launch: Launch, lessonId: string): string {
  return `/library/${encodeURIComponent(lessonId)}?p=${encodeURIComponent(launch.pathwayId)}`;
}

/**
 * On the trail the current lesson starts, a finished lesson opens
 * its word list and queues no review (the Library's lesson page has the
 * review button). Steps ahead stay closed: they get no link.
 */
export function trailLessonHref(input: {
  readonly launch: Launch;
  readonly lessonId: string;
  readonly kind: "done" | "current";
}): string {
  const { launch, lessonId, kind } = input;
  return kind === "current" ? learnHref(launch, lessonId) : wordListHref(launch, lessonId);
}
