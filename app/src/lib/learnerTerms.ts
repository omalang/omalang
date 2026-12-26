// Introduced = LessonCourseState.knownCount (not New). Known = labelCounts.known.
import type { LearnCount, ReviewCount } from "@/lib/content";

export const ONE_WORD_TO_GO = "One word to go";
export const wordsCopy = (n: number) => `${n} ${n === 1 ? "word" : "words"}`;
export const introducedCopy = (introduced: number, total: number) => `${introduced} of ${total} words learned`;
export const knownCopy = (known: number) => `${known} known`;
export const START_LESSON = "Start lesson";
export const CONTINUE_LESSON = "Continue lesson";
export const lessonButtonLabel = (started: boolean) => started ? CONTINUE_LESSON : START_LESSON;
export const learnWordsLabel = (n: number) => `Learn ${n} new ${n === 1 ? "word" : "words"}`;
/** What the next set of a lesson brings: words, grammar, or both. */
export const learnSetLabel = ({ words, grammar }: { words: number; grammar: number }) =>
  words === 0 && grammar > 0 ? `Learn ${grammar} grammar ${grammar === 1 ? "point" : "points"}` : `${learnWordsLabel(words)}${grammar > 0 ? " and grammar" : ""}`;
/** A review holds words, sentences and grammar. */
export const itemsCopy = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;
export const reviewWordsTitle = (n: number) => `Review ${itemsCopy(n)}`;
export const practiseWordsCopy = (n: number) => `${wordsCopy(n)} to practise`;
export const PRACTICE_NOTE = "Your schedule is unchanged.";

export function reviewBatchSize(totalDue: number, reviewCount: ReviewCount) {
  return Math.max(0, reviewCount === "all" ? totalDue : Math.min(totalDue, reviewCount));
}

export function reviewDueDetail(totalDue: number, batch: number) {
  if (totalDue <= 0) return "";
  if (totalDue === 1) return "It fits in this session.";
  if (batch >= totalDue) return `All ${totalDue} fit in this session.`;
  return `${totalDue} reviews are due. You can leave the other ${totalDue - batch} for later.`;
}

export const RESUME_SESSION = "Resume session";
export const CONTINUE_REVIEW = "Continue your review";
export const RESTART_KEEPS = "Words you already answered stay saved.";
export const RESTART_CONFIRM = "Restart";
export const RESTART_CANCEL = "Keep my place";
export const UPDATING_PROGRESS = "Updating progress";
export const PROGRESS_NOT_CURRENT = "Progress couldn’t update. These counts may be out of date.";
export const COUNT_UNAVAILABLE = "Count unavailable";
export const CAUGHT_UP_TITLE = "You’re caught up";
export const PRACTISE_FAMILIAR = "Practise familiar words";

export const resumeWordsLabel = (n: number) => `Resume ${wordsCopy(n)}`;
export const nextReviewDetail = (when: string) => `Your next review is ${when}.`;
export const lessonNumberCopy = (k: number) => `Lesson ${k}`;
type Activity = "lesson" | "review" | "practice";

export function savedProgressCopy(p: { activity: Activity; done: number; total: number }) {
  const verb = { lesson: "done", review: "reviewed", practice: "practised" }[p.activity];
  return `${p.done} of ${wordsCopy(p.total)} ${verb}`;
}

export const restartLabel = (activity: Activity | null) => `Restart this ${activity ?? "session"}`;

// The card for something that couldn't load says the same on every screen (components/NoticeCard.tsx).
export const LOAD_FAILED_LINE = "Check your connection and try again.";
export const TRY_AGAIN = "Try again";

// Keep the last valid list and mark it as stale. Never show an unknown count as zero.
export const RETRY = "Retry";
export const REPORTS_LOAD_FAILED = "Reports couldn’t load.";
export const IMPORTED_TEXTS_LOAD_FAILED = "Imported texts couldn’t load.";
export const LIST_NOT_CURRENT = "This list couldn’t update. It may be out of date.";
export const UNREPORT_FAILED = "Couldn’t unreport. Try again.";
export const REMOVE_MARK_FAILED = "Couldn’t remove the mark. Try again.";
export const DELETE_TEXT_FAILED = "Couldn’t delete the text. Try again.";

export const familiarCopy = (n: number) => `${n} familiar`;
export const practiseFamiliarLabel = (n: number) => `Practise ${n} familiar ${n === 1 ? "word" : "words"}`;
export const CURRENT_LESSON = "Current lesson";
export const VIEW_LESSON = "View lesson";
export const SCHEDULED_REVIEW_LINK = "Scheduled review on Home";
export const KNOWN_LEAD = "Known words passed recall in a review. Learned words have been started.";
export const CHECK_DOWNLOADS = "Check downloads";
export const OFFLINE_HOME_LINE = "You’re offline. Lessons saved on this device still open.";
export const OFFLINE_HOME_SHORT = "You’re offline.";
export const OFFLINE_WAIT_LINE = "Syncing and new downloads wait for a connection.";
export const OFFLINE_CHIP = "Offline · Saved lessons still open";

/** What the two session limits do, in plain lines (Settings only). */
export function studyPlanLines(learnCount: LearnCount, reviewCount: ReviewCount, totalDue: number | null): string[] {
  const learn = `Each Learn session brings in up to ${wordsCopy(learnCount).replace(/word(s?)$/, "new word$1")}.`;
  if (totalDue === null) {
    return [learn, reviewCount === "all"
      ? "Each review session takes every due review."
      : `Each review session takes up to ${itemsCopy(reviewCount)}.`];
  }
  if (totalDue <= 0) return [learn, "No reviews are due now."];
  const batch = reviewBatchSize(totalDue, reviewCount);
  return [learn, `Next review: ${itemsCopy(batch)}.`, reviewDueDetail(totalDue, batch)];
}
