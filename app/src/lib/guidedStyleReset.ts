/**
 * What Reset all progress drops of the Guided lessons (PATTERNS-FIX PF-3), so a fresh start plays the default lesson.
 *
 * Dropped:
 * - the two lesson style choices, kept on this device for every Guided language: "Separate words, sentences, and grammar"
 *   (guidedStyle.ts) and "Grammar Patterns in lessons" (nonGuidedMode.ts). A reset kept them, so a fresh start could still play
 *   the lessons as Learn or without their Patterns, with nothing saying so. They go back to their defaults (separate off, Patterns on);
 * - what this page remembers of the course and the Guided packs: the course index and chunk memory (`clearContentCaches`, content.ts,
 *   the same call an account switch makes) and the loaded v1 and v0 packs, the "v1 file could not be read" flag and the warnings
 *   already given (`resetGuidedLessons`). The next launch asks the live manifest, the index and the pack files again, so a tab that
 *   still held an older index or pack reads the current ones.
 *
 * Kept, on purpose: the sign-in and sync, the event log and every progress record (Reset's own epoch rule decides those), a Guided
 * lesson's saved checkpoint, offline downloads and the service worker's files (the offline updater owns them), and every other
 * preference. Nothing is written to storage, and no key is added. The open Settings page is told to read the two choices again.
 */

import { clearContentCaches } from "./content";
import { GUIDED_LANGUAGES, resetGuidedLessons } from "./guidedLessons";
import { setStoredGuidedSeparateStyle } from "./guidedStyle";
import { setStoredNonGuidedMode } from "./nonGuidedMode";

/** Dispatched on `window` after the choices are cleared, so a page that shows them reads them again. */
export const GUIDED_STYLE_RESET_EVENT = "polku:guided-style-reset";

export function resetGuidedLessonState(): void {
  resetGuidedLessons();
  clearContentCaches();
  if (typeof window === "undefined") return;
  for (const language of GUIDED_LANGUAGES) {
    setStoredGuidedSeparateStyle(language, false);
    setStoredNonGuidedMode(language, false);
  }
  window.dispatchEvent(new Event(GUIDED_STYLE_RESET_EVENT));
}
