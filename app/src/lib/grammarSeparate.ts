import { isAnonymousGuest } from "./guestAccess";
import { getStoredGuidedSeparateStyle, guidedSeparateStyle } from "./guidedStyle";
import { getStoredLearningMode } from "./learningChoices";
import { getStoredNonGuidedMode, nonGuidedMode } from "./nonGuidedMode";
import { localStore } from "./safeStorage";

/**
 * Whether this learner does grammar apart from the lessons: "Grammar Patterns in lessons" is off, or the older
 * "Separate words, sentences, and grammar" is on. In a tree-3 course Grammar is then open from the start, and
 * its Patterns wait for no words and no lesson.
 */
export const keepsGrammarSeparate = (language: string) =>
  getStoredNonGuidedMode(language) || getStoredGuidedSeparateStyle(language);

/**
 * Whether Grammar is open from the start in a tree-3 course. As keepsGrammarSeparate, and also for a guest without a
 * mode record who had turned one of the two older switches: a guest's lessons no longer follow them, and Grammar stays.
 */
export const opensGrammarAlone = (language: string) =>
  keepsGrammarSeparate(language) || (typeof window !== "undefined" && isAnonymousGuest() && !getStoredLearningMode(language) &&
    (guidedSeparateStyle(localStore(), language) || nonGuidedMode(localStore(), language)));
