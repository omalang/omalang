/**
 * Exercise types — AXIS 2 ONLY: *how* a review item is tested.
 *
 * The review-entry request replaced the single-select
 * review mode (flip | mc | typed | mix) with independent on/off toggles:
 * "maybe just make on/off toggles, if they're on, they're included."
 *
 * ── TWO ORTHOGONAL AXES — do not conflate them ───────────────────────────
 *
 *  Axis 1 WHAT is reviewed. words / clozes / both
 *  Axis 2 HOW it is tested. flip / multiple choice / typing / audio
 *
 * This module models AXIS 2 and nothing else. A future "review clozes only"
 * scope is axis 1: it is a different question with a different answer shape,
 * and it must NOT arrive here as a sibling toggle of `typed`. Nothing in this
 * file is built for it; the separation is the only thing being reserved.
 *
 * ── Relationship to the modality registry (lane/cloze-enhance) ────────────
 *
 * A general modality registry — active modalities plus temporary per-modality
 * suspension ("no typing for the next hour") — is being built concurrently on
 * another branch. This module is deliberately NOT that registry: it is the
 * specific, shippable thing behind a clean seam. Every piece of axis-2 state
 * lives here, so reconciling later is a swap of this module's internals, not
 * a hunt through components. See RECONCILIATION NOTES at the foot of the file.
 *
 * ── Audio ────────────────────────────────────────────────────────────────
 *
 * Out of scope, blocked on a separate lane. Adding it is: one entry in
 * EXERCISE_TYPES, one label, one engine case. Nothing here presumes three.
 */

import type { LocalPreferenceStore } from "./reviewExplainer";
import {
  typingExercisesEnabled,
  setTypingExercisesEnabled,
} from "./studyPreferences";
import {
  parseReviewMode,
  type ReviewSessionMode,
} from "./settings";
import { localStore } from "./safeStorage";

/** The user-selectable exercise types, in display order. Audio joins here. */
export const EXERCISE_TYPES = ["flip", "mc", "typed"] as const;
export type ExerciseType = (typeof EXERCISE_TYPES)[number];

/** An independent on/off answer for every exercise type. */
export type ExerciseTypeSelection = Readonly<Record<ExerciseType, boolean>>;

/** Everything on — a learner who never touches this gets the full mix, which
 *  is exactly what the legacy default review mode ("mix") already meant. */
export const DEFAULT_EXERCISE_TYPES: ExerciseTypeSelection = {
  flip: true,
  mc: true,
  typed: true,
};

export const EXERCISE_TYPE_LABELS: Readonly<Record<ExerciseType, string>> = {
  flip: "Flip",
  mc: "Multiple choice",
  typed: "Typing",
};

/** Short labels for the cramped home-screen toggle row. */
export const EXERCISE_TYPE_SHORT_LABELS: Readonly<Record<ExerciseType, string>> =
  {
    flip: "Flip",
    mc: "Choice",
    typed: "Typing",
  };

export const EXERCISE_TYPES_STORAGE_KEY = "language-app-review-exercise-types";

/* ------------------------------------------------------------------------ */
/* Pure helpers                                                             */
/* ------------------------------------------------------------------------ */

/** The enabled types, in EXERCISE_TYPES order. Never empty for a selection
 *  that came through `normalizeExerciseTypes`. */
export function enabledExerciseTypes(
  selection: ExerciseTypeSelection
): ExerciseType[] {
  return EXERCISE_TYPES.filter((type) => selection[type]);
}

export function exerciseTypeEnabled(
  selection: ExerciseTypeSelection,
  type: ExerciseType
): boolean {
  return selection[type] === true;
}

/**
 * The invariant: at least one exercise type is always on. An all-off
 * selection — from storage tampering, a stale serialization, or a future
 * type being removed — collapses to the default rather than producing a
 * session with no way to ask a question.
 */
export function normalizeExerciseTypes(
  selection: Partial<Record<ExerciseType, boolean>>
): ExerciseTypeSelection {
  const resolved = {
    flip: selection.flip === true,
    mc: selection.mc === true,
    typed: selection.typed === true,
  };
  return EXERCISE_TYPES.some((type) => resolved[type])
    ? resolved
    : DEFAULT_EXERCISE_TYPES;
}

/** Whether turning `type` off would leave nothing on. Drives the disabled
 *  state of the last remaining toggle so the UI never offers an empty
 *  session and then refuses it. */
export function canDisableExerciseType(
  selection: ExerciseTypeSelection,
  type: ExerciseType
): boolean {
  return enabledExerciseTypes(selection).some((other) => other !== type);
}

/**
 * Apply one toggle. Turning the LAST enabled type off is refused — the
 * selection is returned unchanged. This is the single enforcement point for
 * the "at least one must remain on" rule; the UI mirrors it visually via
 * `canDisableExerciseType`, but correctness does not depend on the UI.
 */
export function withExerciseType(
  selection: ExerciseTypeSelection,
  type: ExerciseType,
  enabled: boolean
): ExerciseTypeSelection {
  if (!enabled && !canDisableExerciseType(selection, type)) return selection;
  return normalizeExerciseTypes({ ...selection, [type]: enabled });
}

export function serializeExerciseTypes(
  selection: ExerciseTypeSelection
): string {
  return enabledExerciseTypes(selection).join(",");
}

/** Parse a serialized selection (storage value or `?xt=` URL param). Returns
 *  null for anything unrecognized so callers can fall back deliberately
 *  rather than silently studying the wrong thing. */
export function parseExerciseTypes(
  raw: string | null
): ExerciseTypeSelection | null {
  if (!raw) return null;
  const parts = raw.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  if (!parts.every((part) => (EXERCISE_TYPES as readonly string[]).includes(part))) {
    return null;
  }
  const selection: Record<ExerciseType, boolean> = {
    flip: false,
    mc: false,
    typed: false,
  };
  for (const part of parts) selection[part as ExerciseType] = true;
  return normalizeExerciseTypes(selection);
}

/* ------------------------------------------------------------------------ */
/* Single-select -> multi-select migration                                  */
/* ------------------------------------------------------------------------ */

/**
 * Map a legacy single review mode onto the toggle set.
 *
 *   "mix"   -> everything on (what mix always meant)
 *   "flip"  -> flip only
 *   "mc"    -> multiple choice only
 *   "typed" -> typing only
 *   unset   -> everything on (DEFAULT_REVIEW_MODE was "mix")
 *
 * `typingAvailable` is the app-wide "typing exercises" preference, which
 * outranks the per-type bit (see `resolveExerciseTypes`). A learner whose
 * stored mode was "typed" while typing is switched off would migrate to an
 * empty set, so they fall back to the full non-typed mix — which is exactly
 * what the old `"typed" -> "mix"` coercion on Home did. That coercion existed
 * because a fixed Type session with typing disabled has no exercise left to
 * show; `normalizeExerciseTypes` now enforces the same thing structurally.
 */
export function exerciseTypesFromReviewMode(
  mode: ReviewSessionMode | null,
  typingAvailable = true
): ExerciseTypeSelection {
  const base: ExerciseTypeSelection =
    mode === null || mode === "mix"
      ? DEFAULT_EXERCISE_TYPES
      : normalizeExerciseTypes({ [mode]: true });
  if (typingAvailable) return base;
  // Typing is off app-wide: drop it. If that empties the set (stored mode was
  // "typed"), fall back to the full NON-typed mix — never to the default,
  // which would smuggle typing back in against the learner's preference.
  const withoutTyping = { flip: base.flip, mc: base.mc, typed: false };
  return withoutTyping.flip || withoutTyping.mc
    ? withoutTyping
    : { flip: true, mc: true, typed: false };
}

/**
 * Best-effort legacy bridge for the `?rmode=` URL param and the callers that
 * still speak single-mode (Library rows, pathway launches). A multi-type
 * selection that is not the full set has no exact single-mode name, so it
 * degrades to "mix"; `?xt=` carries the exact selection alongside it.
 */
export function reviewModeFromExerciseTypes(
  selection: ExerciseTypeSelection
): ReviewSessionMode {
  const enabled = enabledExerciseTypes(selection);
  if (enabled.length === 1) return enabled[0];
  return "mix";
}

/**
 * The app-wide typing preference is authoritative for the `typed` bit.
 *
 * Typing has TWO switches by history: this per-type toggle, and the older
 * global "typing exercises" preference behind Settings and the study-
 * preferences sheet (which also governs cloze). Rather than let them drift,
 * the global one vetoes: typing off in Settings means no typed reviews,
 * whatever this selection says. Toggling `typed` here writes through to both
 * (see `setStoredExerciseTypes`), so the two stay in agreement.
 */
export function resolveExerciseTypes(
  selection: ExerciseTypeSelection,
  typingAvailable: boolean
): ExerciseTypeSelection {
  if (typingAvailable) return normalizeExerciseTypes(selection);
  const withoutTyping = { flip: selection.flip, mc: selection.mc, typed: false };
  return withoutTyping.flip || withoutTyping.mc
    ? withoutTyping
    : { flip: true, mc: true, typed: false };
}

/* ------------------------------------------------------------------------ */
/* Storage                                                                  */
/* ------------------------------------------------------------------------ */

/**
 * Read the selection, migrating a learner who has only ever set the legacy
 * single review mode. The migration is read-through and non-destructive: the
 * legacy key is left alone, so a rollback to a build without this module
 * still finds the learner's original preference intact.
 */
export function readExerciseTypes(
  store: LocalPreferenceStore,
  legacyReviewMode: string | null
): ExerciseTypeSelection {
  let stored: string | null = null;
  try {
    stored = store.getItem(EXERCISE_TYPES_STORAGE_KEY);
  } catch {
    stored = null;
  }
  const typingAvailable = typingExercisesEnabled(store);
  const parsed = parseExerciseTypes(stored);
  if (parsed) return resolveExerciseTypes(parsed, typingAvailable);
  return exerciseTypesFromReviewMode(
    parseReviewMode(legacyReviewMode),
    typingAvailable
  );
}

export function writeExerciseTypes(
  store: LocalPreferenceStore,
  selection: ExerciseTypeSelection
): ExerciseTypeSelection {
  const normalized = normalizeExerciseTypes(selection);
  try {
    store.setItem(EXERCISE_TYPES_STORAGE_KEY, serializeExerciseTypes(normalized));
  } catch {
    // Storage can be unavailable in private or locked-down browser contexts.
  }
  // Keep the app-wide typing preference in step — see `resolveExerciseTypes`.
  setTypingExercisesEnabled(store, normalized.typed);
  return normalized;
}

export const REVIEW_MODE_STORAGE_KEY = "language-app-review-mode";

export function getStoredExerciseTypes(): ExerciseTypeSelection {
  if (typeof window === "undefined") return DEFAULT_EXERCISE_TYPES;
  return readExerciseTypes(
    localStore(),
    localStore().getItem(REVIEW_MODE_STORAGE_KEY)
  );
}

export function setStoredExerciseTypes(
  selection: ExerciseTypeSelection
): ExerciseTypeSelection {
  if (typeof window === "undefined") return normalizeExerciseTypes(selection);
  return writeExerciseTypes(localStore(), selection);
}

/* ------------------------------------------------------------------------ *
 * RECONCILIATION NOTES — modality registry (lane/cloze-enhance)
 *
 * When the registry lands, this module becomes an adapter rather than a
 * store. The mechanical steps:
 *
 *   1. EXERCISE_TYPES becomes a projection of the registry's axis-2
 *      modalities instead of a literal tuple. Labels move to the registry.
 *   2. read/writeExerciseTypes delegate to the registry's enabled-set API.
 *      The localStorage key here becomes a one-time import source.
 *   3. resolveExerciseTypes gains the registry's temporary suspension
 *      ("no typing for the next hour") as a second veto alongside the
 *      app-wide typing preference. It is already the single place where a
 *      per-type bit is overridden, so suspension has exactly one seam.
 *   4. normalizeExerciseTypes' at-least-one invariant stays here or moves
 *      to the registry wholesale; nothing else enforces it.
 *
 * No consumer outside this module reads or writes axis-2 state directly:
 * components take a selection and a callback, and the review engine takes a
 * resolved selection. That is the property that keeps step 2 mechanical.
 * ------------------------------------------------------------------------ */
