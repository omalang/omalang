/**
 * Lesson style for a Guided language. Off by default, a lesson
 * in the Guided pack plays as one woven session. On ("Separate words,
 * sentences, and grammar"): it plays as the Learn session, with
 * sentence practice and the Grammar tab apart, as in every other language.
 *
 * One value per language, kept on this device with the other study
 * preferences. Progress is shared by both styles (the same events), so
 * switching loses and double-counts nothing.
 */

import { isAnonymousGuest } from "./guestAccess";
import { getStoredLearningMode } from "./learningChoices";
import { localStore } from "./safeStorage";

type PreferenceStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function guidedStyleKey(language: string): string {
  return `polku-guided-separate-v1:${language}`;
}

export function guidedSeparateStyle(store: PreferenceStore, language: string): boolean {
  try {
    return store.getItem(guidedStyleKey(language)) === "1";
  } catch {
    return false;
  }
}

export function setGuidedSeparateStyle(store: PreferenceStore, language: string, separate: boolean): void {
  try {
    if (separate) store.setItem(guidedStyleKey(language), "1");
    else store.removeItem(guidedStyleKey(language));
  } catch {
    // A store that refuses writes keeps the default: the woven lesson.
  }
}

export function getStoredGuidedSeparateStyle(language: string): boolean {
  if (typeof window === "undefined") return false;
  // A guest has only Guided: this switch of an earlier choice isn't followed.
  if (isAnonymousGuest()) return false;
  // A chosen mode always plays the one Learn session ("Guided" is a mode, not a player).
  if (getStoredLearningMode(language)) return false;
  return guidedSeparateStyle(localStore(), language);
}

export function setStoredGuidedSeparateStyle(language: string, separate: boolean): void {
  if (typeof window === "undefined") return;
  setGuidedSeparateStyle(localStore(), language, separate);
}
