/**
 * Non-guided mode: the learner's choice, in a Guided
 * language, to learn the same cards in the same order without the grammar
 * Patterns. Off, the default: the lesson plays as the Guided lesson does today.
 * On: it plays the same lesson cards-only (`guidedCardOnly`, guidedCardOnly.ts).
 *
 * One value per course language, kept on this device with the other study
 * preferences (the same place as the lesson style of guidedStyle.ts). It is a
 * view choice only: it adds no record to the progress log, so it needs no
 * synced format, and switching loses and reorders nothing.
 *
 * The Guided build flag (`guidedBuildEnabled()`) decides
 * whether Guided exists in a build at all; this value is read only where it does.
 */

import { isAnonymousGuest } from "./guestAccess";
import { getStoredLearningMode } from "./learningChoices";
import { localStore } from "./safeStorage";

type PreferenceStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function nonGuidedKey(language: string): string {
  return `polku-nonguided-v1:${language}`;
}

export function nonGuidedMode(store: PreferenceStore, language: string): boolean {
  try {
    return store.getItem(nonGuidedKey(language)) === "1";
  } catch {
    return false;
  }
}

export function setNonGuidedMode(store: PreferenceStore, language: string, nonGuided: boolean): void {
  try {
    if (nonGuided) store.setItem(nonGuidedKey(language), "1");
    else store.removeItem(nonGuidedKey(language));
  } catch {
    // A store that refuses writes keeps the default: the Guided lesson, Patterns included.
  }
}

export function getStoredNonGuidedMode(language: string): boolean {
  if (typeof window === "undefined") return false;
  // A guest has only Guided: this switch of an earlier choice isn't followed.
  if (isAnonymousGuest()) return false;
  // With a mode, Patterns leave lessons only when Self-directed turns them off (Guided keeps them).
  const record = getStoredLearningMode(language);
  if (record) return !record.patternsInLessons;
  return nonGuidedMode(localStore(), language);
}

export function setStoredNonGuidedMode(language: string, nonGuided: boolean): void {
  if (typeof window === "undefined") return;
  setNonGuidedMode(localStore(), language, nonGuided);
}
