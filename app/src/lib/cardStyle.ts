/**
 * The card style, a plain front over the existing
 * review exercise types (exerciseTypes.ts, `language-app-review-exercise-types`).
 *
 * "Questions" asks with the existing
 * multiple choice and typing faces; in Omalang it also turns the card over
 * (flip, the traditional Anki-style review) by default, while every other
 * product keeps multiple choice and typing. "Reveal and rate" (the Anki-style
 * setting) uses the existing self-graded flip face. Any other mix stays as it
 * is and shows as "Custom". No card face, grading, review event, schedule or
 * saved URL changes: a style only writes the existing exercise-type
 * selection, and the existing typing preference still vetoes typing.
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
import { PRODUCT } from "./product";
import { localStore } from "./safeStorage";
import { persistSetupPreference } from "./setupPreferenceWrites";
import { typingExercisesEnabled } from "./studyPreferences";

export const CARD_STYLES = ["questions", "reveal"] as const;
export type CardStyle = (typeof CARD_STYLES)[number];
export type CardStyleView = CardStyle | "custom";

/** Flip is part of Questions in Omalang only. */
const FLIP_IN_QUESTIONS = PRODUCT.id === "omalang";
const QUESTIONS: ExerciseTypeSelection = { flip: FLIP_IN_QUESTIONS, mc: true, typed: true };
const QUESTIONS_WITHOUT_TYPING: ExerciseTypeSelection = { flip: FLIP_IN_QUESTIONS, mc: true, typed: false };
const REVEAL: ExerciseTypeSelection = { flip: true, mc: false, typed: false };

/** The exercise types a style stands for; with typing off, Questions is multiple choice only (with Flip in Omalang). */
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

/** The two choices on the first screen: typing (Questions) or multiple choice. */
export type FirstPractice = "typing" | "choice";

/** The first screen's choice from storage: multiple choice only when typing is off. */
export function firstPractice(store: LocalPreferenceStore): FirstPractice {
  return typingExercisesEnabled(store) ? "typing" : "choice";
}

/**
 * Applies the first screen's practice choice at Start. Without a tap it is
 * exactly the old first-run card style write. With a tap it writes the table's
 * row through persistSetupPreference (so a failure is thrown), keeping sentence
 * practice in step: multiple choice sets it to multiple_choice; typing always
 * sets it to typed, even when it was already the default, so the choice is
 * recorded.
 */
export function applyFirstPractice(
  store: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  practice: FirstPractice,
  tapped: boolean,
): ExerciseTypeSelection | null {
  if (!tapped) return applyFirstRunCardStyle(store);
  if (practice === "choice") {
    const selection = QUESTIONS_WITHOUT_TYPING;
    persistSetupPreference(store, { kind: "exerciseTypes", value: selection });
    persistSetupPreference(store, { kind: "clozeAnswerMode", value: "multiple_choice" });
    return selection;
  }
  const selection = QUESTIONS;
  persistSetupPreference(store, { kind: "exerciseTypes", value: selection });
  persistSetupPreference(store, { kind: "clozeAnswerMode", value: "typed" });
  return selection;
}
