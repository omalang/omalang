/**
 * the card style, a plain front over the existing
 * review exercise types (exerciseTypes.ts, `language-app-review-exercise-types`).
 *
 * "Questions" (the owner's Memrise-style default) asks with the existing
 * multiple choice and typing faces; "Reveal and rate" (the Anki-style setting)
 * uses the existing self-graded flip face. Any other mix stays as it is and
 * shows as "Custom". No card face, grading, review event, schedule or saved
 * URL changes: a style only writes the existing exercise-type selection, and
 * the existing typing preference still vetoes typing.
 *
 * The style is for the whole app, not per mode and not per language, like the
 * exercise types it writes. A new learner gets Questions when the first run
 * ends; a learner who already has a selection (or the older single review
 * mode) keeps it.
 */
import {
  EXERCISE_TYPES_STORAGE_KEY,
  REVIEW_MODE_STORAGE_KEY,
  writeExerciseTypes,
  type ExerciseTypeSelection,
} from "./exerciseTypes";
import type { LocalPreferenceStore } from "./reviewExplainer";
import { localStore } from "./safeStorage";
import { typingExercisesEnabled } from "./studyPreferences";

export const CARD_STYLES = ["questions", "reveal"] as const;
export type CardStyle = (typeof CARD_STYLES)[number];
export type CardStyleView = CardStyle | "custom";

const QUESTIONS: ExerciseTypeSelection = { flip: false, mc: true, typed: true };
const QUESTIONS_WITHOUT_TYPING: ExerciseTypeSelection = { flip: false, mc: true, typed: false };
const REVEAL: ExerciseTypeSelection = { flip: true, mc: false, typed: false };

/** The exercise types a style stands for; with typing off, Questions is multiple choice only. */
export function exerciseTypesForCardStyle(style: CardStyle, typingAvailable: boolean): ExerciseTypeSelection {
  if (style === "reveal") return REVEAL;
  return typingAvailable ? QUESTIONS : QUESTIONS_WITHOUT_TYPING;
}

const same = (a: ExerciseTypeSelection, b: ExerciseTypeSelection) => a.flip === b.flip && a.mc === b.mc && a.typed === b.typed;

/** Which style a selection is, or "custom" for any other mix. */
export function cardStyleOf(selection: ExerciseTypeSelection, typingAvailable: boolean): CardStyleView {
  for (const style of CARD_STYLES) if (same(selection, exerciseTypesForCardStyle(style, typingAvailable))) return style;
  return "custom";
}

function stored(store: LocalPreferenceStore, key: string): boolean {
  try {
    return store.getItem(key) !== null;
  } catch {
    return true;
  }
}

/**
 * At the end of the first run: Questions, but only when nothing was chosen
 * before (no exercise-type selection and no older review mode). Returns what
 * it wrote, or null when it wrote nothing.
 */
export function applyFirstRunCardStyle(store: LocalPreferenceStore): ExerciseTypeSelection | null {
  if (stored(store, EXERCISE_TYPES_STORAGE_KEY) || stored(store, REVIEW_MODE_STORAGE_KEY)) return null;
  return writeExerciseTypes(store, exerciseTypesForCardStyle("questions", typingExercisesEnabled(store)));
}

export function applyStoredFirstRunCardStyle(): ExerciseTypeSelection | null {
  if (typeof window === "undefined") return null;
  return applyFirstRunCardStyle(localStore());
}
