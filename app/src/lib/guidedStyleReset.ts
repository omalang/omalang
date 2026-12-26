/** Clear local opens and Guided choices for the reset language, or all languages on guest wipe.
 * Course and pack caches refill on demand. Both resets also forget the mode choice itself: Reset all progress for its
 * language (progressReset.ts), a guest wipe for every language (clearGuestLearningModes below). */
import { clearStoredLearningMode, clearStoredLearningModeOpens, learningModeKey } from "./learningChoices";
import { SUPPORTED_LANGUAGES, clearContentCaches } from "./content";
import { GUIDED_LANGUAGES, resetGuidedLessons } from "./guidedLessons";
import { guidedStyleKey, setStoredGuidedSeparateStyle } from "./guidedStyle";
import { nonGuidedKey, setStoredNonGuidedMode } from "./nonGuidedMode";
import { forgetLocalPageCopy, readPersistedLocalItem } from "./safeStorage";

/** Dispatched on `window` after the choices are cleared, so a page that shows them reads them again. */
export const GUIDED_STYLE_RESET_EVENT = "polku:guided-style-reset";

export function resetGuidedLessonState(lang?: string): void {
  for (const language of lang === undefined ? SUPPORTED_LANGUAGES : [lang]) clearStoredLearningModeOpens(language);
  resetGuidedLessons();
  clearContentCaches();
  if (typeof window === "undefined") return;
  for (const language of GUIDED_LANGUAGES) {
    if (lang !== undefined && lang !== language) continue;
    setStoredGuidedSeparateStyle(language, false);
    setStoredNonGuidedMode(language, false);
  }
  if (typeof window.dispatchEvent === "function") window.dispatchEvent(new Event(GUIDED_STYLE_RESET_EVENT));
}

/** A guest wipe forgets the whole mode record of every language. The guest must be the active account. */
export function clearGuestLearningModes(): void {
  for (const language of SUPPORTED_LANGUAGES) {
    // A removal the browser refused before is only this page's copy: without it the record is found and removed again.
    forgetLocalPageCopy(learningModeKey(language));
    clearStoredLearningMode(language);
  }
}

/** Whether the browser itself still holds one of the guest's lesson choices, or can't say. The guest must be active. */
export function guestLessonChoicesLeft(): boolean {
  return [...SUPPORTED_LANGUAGES.map(learningModeKey), ...GUIDED_LANGUAGES.flatMap((language) => [guidedStyleKey(language), nonGuidedKey(language)])]
    .some((key) => readPersistedLocalItem(key) !== null);
}
