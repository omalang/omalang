import { ONE_WORD_TO_GO } from "./learnerTerms";
import type { LearnCount } from "./content";
import type { StoredDailyLessonSelection } from "./dailyLessonSelection";

export type DailyCompletionChoice =
  | {
      readonly kind: "more";
      readonly count: LearnCount;
      readonly label: string;
      readonly selection: null;
    }
  | {
      readonly kind: "next";
      readonly count: LearnCount;
      readonly label: "Learn next lesson";
      readonly selection: StoredDailyLessonSelection;
    }
  | null;

export function dailyCompletionChoice(options: {
  readonly currentLessonRemaining: number;
  readonly nextSelection: StoredDailyLessonSelection | null;
  /** The learner's "new words per session". */
  readonly learnCount: LearnCount;
}): DailyCompletionChoice {
  if (options.currentLessonRemaining > 0) {
    return {
      kind: "more",
      count: options.learnCount,
      label: options.currentLessonRemaining === 1
        ? ONE_WORD_TO_GO : `Learn ${Math.min(options.learnCount, options.currentLessonRemaining)} more`,
      selection: null,
    };
  }
  return options.nextSelection
    ? {
        kind: "next",
        count: options.learnCount,
        label: "Learn next lesson",
        selection: options.nextSelection,
      }
    : null;
}
