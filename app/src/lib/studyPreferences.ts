import { accountOwnedStorageKey } from "./localNamespace";
import { PRODUCT } from "./product";
import type { LocalPreferenceStore } from "./reviewExplainer";
import type { ReviewSessionMode } from "./settings";
import { localStore } from "./safeStorage";

export const TYPING_EXERCISES_STORAGE_KEY =
  "language-app-typing-exercises-enabled";
export const CLOZE_ANSWER_MODE_STORAGE_KEY =
  "language-app-cloze-answer-mode";
export const STUDY_PREFERENCES_INTAKE_KEY =
  "polku-study-preferences-intake-dismissed-v1";
export const IMMEDIATE_REVIEW_STORAGE_KEY =
  "language-app-immediate-review-enabled";
export const QUICK_REVIEW_STORAGE_KEY = "polku-quick-review-enabled";
export const LESSON_SOUND_STORAGE_KEY = "polku-lesson-sound-enabled";
export const LESSON_HAPTICS_STORAGE_KEY = "polku-lesson-haptics-enabled";

// DEVICE preferences: these control input affordances and whether this browser
// has shown their explainer. They hold no account-owned learning history.

/**
 * How a cloze blank is answered.
 *
 *   typed              — produce the missing form (accept-as-you-type).
 *   multiple_choice    — pick the missing TARGET-language form.
 *   english_definition — pick what the missing word MEANS. NOT SELECTABLE;
 *                        see the explanation below.
 *
 * These are the KNOWN modes. They stay complete because the attempt log is
 * append-only: `english_definition` evidence already exists as its own mode
 * and must remain expressible and readable forever.
 */
export const CLOZE_ANSWER_MODES = [
  "typed",
  "multiple_choice",
  "english_definition",
] as const;
export type ClozeAnswerMode = (typeof CLOZE_ANSWER_MODES)[number];

/**
 * What the picker may offer — deliberately NOT every known mode.
 *
 * The picker excludes english_definition.
 * A cloze card always shows the English translation, which gives away MEANING
 * but not FORM. That makes target-language MC (read the English, pick the
 * Finnish/Swedish word) genuinely hard, while an English-definition grid asks
 * for the one thing already on screen — so it is structurally redundant with a
 * mode we already have, and no amount of distractor tuning fixes it.
 *
 * DO NOT re-add it here without re-deciding that. The machinery it needs
 * (buildClozeEnglishOptions and its distractor-inheritance tests) is retained
 * and correct; its plausible home is a standalone vocabulary quiz where no
 * sentence translation is shown, which is the context where the grid works.
 */
export const SELECTABLE_CLOZE_ANSWER_MODES = [
  "typed",
  "multiple_choice",
] as const satisfies readonly ClozeAnswerMode[];
export type SelectableClozeAnswerMode =
  (typeof SELECTABLE_CLOZE_ANSWER_MODES)[number];

/** Narrow an untrusted value — stored preference text, or a value handed back
 *  by the preferences sheet — to a known mode. Anything else is "unset". */
export function isClozeAnswerMode(value: unknown): value is ClozeAnswerMode {
  return CLOZE_ANSWER_MODES.includes(value as ClozeAnswerMode);
}

export function isSelectableClozeAnswerMode(
  value: unknown
): value is SelectableClozeAnswerMode {
  return SELECTABLE_CLOZE_ANSWER_MODES.includes(
    value as SelectableClozeAnswerMode
  );
}

export function typingExercisesEnabled(store: LocalPreferenceStore): boolean {
  try {
    const stored = store.getItem(TYPING_EXERCISES_STORAGE_KEY);
    return stored === null ? true : stored !== "false";
  } catch {
    return true;
  }
}

export function setTypingExercisesEnabled(
  store: LocalPreferenceStore,
  enabled: boolean
): void {
  try {
    store.setItem(TYPING_EXERCISES_STORAGE_KEY, String(enabled));
  } catch {
    // Storage can be unavailable in private or locked-down browser contexts.
  }
}

export function immediateReviewEnabled(store: LocalPreferenceStore): boolean {
  try {
    return store.getItem(IMMEDIATE_REVIEW_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setImmediateReviewEnabled(
  store: LocalPreferenceStore,
  enabled: boolean
): void {
  try {
    store.setItem(IMMEDIATE_REVIEW_STORAGE_KEY, String(enabled));
  } catch {
    // Storage can be unavailable in private or locked-down browser contexts.
  }
}

/**
 * Quick review: off
 * by default. When on, a correct review answer moves on after a short beat and
 * a matching typed answer is accepted as it is typed. Wrong answers always
 * wait for the learner either way.
 */
export function quickReviewEnabled(store: LocalPreferenceStore): boolean {
  try {
    return store.getItem(QUICK_REVIEW_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setQuickReviewEnabled(
  store: LocalPreferenceStore,
  enabled: boolean
): void {
  try {
    store.setItem(QUICK_REVIEW_STORAGE_KEY, String(enabled));
  } catch {
    // Storage can be unavailable in private or locked-down browser contexts.
  }
}

/**
 * Lesson sounds and haptics: two device
 * switches, both on until the learner turns them off. The player also keeps
 * both off while the device asks for reduced motion (lib/biteSignals).
 */
export function lessonSoundEnabled(store: LocalPreferenceStore): boolean {
  try {
    return store.getItem(LESSON_SOUND_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setLessonSoundEnabled(
  store: LocalPreferenceStore,
  enabled: boolean
): void {
  try {
    store.setItem(LESSON_SOUND_STORAGE_KEY, String(enabled));
  } catch {
    // Storage can be unavailable in private or locked-down browser contexts.
  }
}

export function lessonHapticsEnabled(store: LocalPreferenceStore): boolean {
  try {
    return store.getItem(LESSON_HAPTICS_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setLessonHapticsEnabled(
  store: LocalPreferenceStore,
  enabled: boolean
): void {
  try {
    store.setItem(LESSON_HAPTICS_STORAGE_KEY, String(enabled));
  } catch {
    // Storage can be unavailable in private or locked-down browser contexts.
  }
}

/**
 * The stored mode, degraded to something selectable.
 *
 * A device may still hold "english_definition". It
 * degrades to multiple_choice rather than to the "typed" default, because the
 * learner who picked it had explicitly chosen NOT to type — sending them to
 * typing would override that choice, while another choice grid preserves it.
 * Degrading silently (rather than throwing or clearing) also means the value
 * still resolves if the mode is ever reinstated.
 */
export function clozeAnswerMode(
  store: LocalPreferenceStore
): SelectableClozeAnswerMode {
  try {
    const stored = store.getItem(CLOZE_ANSWER_MODE_STORAGE_KEY);
    if (isSelectableClozeAnswerMode(stored)) return stored;
    return isClozeAnswerMode(stored) ? "multiple_choice" : "typed";
  } catch {
    return "typed";
  }
}

export function setClozeAnswerMode(
  store: LocalPreferenceStore,
  mode: ClozeAnswerMode
): void {
  try {
    store.setItem(CLOZE_ANSWER_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable in private or locked-down browser contexts.
  }
}

export function studyPreferencesIntakeKey(): string {
  return PRODUCT.id === "omalang"
    ? accountOwnedStorageKey(STUDY_PREFERENCES_INTAKE_KEY)
    : STUDY_PREFERENCES_INTAKE_KEY;
}

export function studyPreferencesIntakeDismissed(
  store: LocalPreferenceStore
): boolean {
  try {
    return store.getItem(studyPreferencesIntakeKey()) === "1";
  } catch {
    return false;
  }
}

export function dismissStudyPreferencesIntake(
  store: LocalPreferenceStore
): void {
  try {
    store.setItem(studyPreferencesIntakeKey(), "1");
  } catch {
    // A blocked store should not make the sheet interaction fail.
  }
}

export function getStoredTypingExercisesEnabled(): boolean {
  if (typeof window === "undefined") return true;
  return typingExercisesEnabled(localStore());
}

export function getStoredQuickReviewEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return quickReviewEnabled(localStore());
}

export function setStoredQuickReviewEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  setQuickReviewEnabled(localStore(), enabled);
}

export function getStoredLessonSoundEnabled(): boolean {
  if (typeof window === "undefined") return true;
  return lessonSoundEnabled(localStore());
}

export function setStoredLessonSoundEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  setLessonSoundEnabled(localStore(), enabled);
}

export function getStoredLessonHapticsEnabled(): boolean {
  if (typeof window === "undefined") return true;
  return lessonHapticsEnabled(localStore());
}

export function setStoredLessonHapticsEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  setLessonHapticsEnabled(localStore(), enabled);
}

export function getStoredImmediateReviewEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return immediateReviewEnabled(localStore());
}

export function setStoredImmediateReviewEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  setImmediateReviewEnabled(localStore(), enabled);
}

export function setStoredTypingExercisesEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  setTypingExercisesEnabled(localStore(), enabled);
}

export function getStoredClozeAnswerMode(): SelectableClozeAnswerMode {
  if (typeof window === "undefined") return "typed";
  return clozeAnswerMode(localStore());
}

export function setStoredClozeAnswerMode(mode: ClozeAnswerMode): void {
  if (typeof window === "undefined") return;
  setClozeAnswerMode(localStore(), mode);
}

export function reviewModeForTypingPreference(
  mode: ReviewSessionMode,
  typingEnabled: boolean
): ReviewSessionMode {
  return !typingEnabled && mode === "typed" ? "mix" : mode;
}
