import {
  DEFAULT_SUSPENSION_MS,
  modalitySuspension,
  resumeModality,
  suspendModality,
  type ModalitySuspension,
} from "./modalityOverride";
import { getStoredTypingExercisesEnabled } from "./studyPreferences";

/**
 * REGISTRY of modalities that can be temporarily suspended.
 *
 * Suspension controls appear only for enabled modalities.
 * Suspension is a
 * property OF a modality, so a new modality registers here and inherits the
 * whole behaviour — real-clock expiry, early cancel, remaining-time display,
 * the in-session control, and the settings entry. No second timer, no parallel
 * UI, no redesign.
 *
 * `id` deliberately shares the id space of EXERCISE_TYPES in
 * exerciseTypes.ts, so "the typing modality" means one thing across
 * preferences and overrides rather than two vocabularies that drift.
 *
 * WHAT AUDIO WOULD HAVE TO ADD (and nothing else):
 *   1. an EXERCISE_TYPES entry with id "audio", as typing has;
 *   2. a device preference accessor, e.g. getStoredAudioEnabled();
 *   3. one entry in SUSPENDABLE_MODALITIES below;
 *   4. an `audioAvailableNow()` alongside `typingAvailableNow()`, and each
 *      audio exercise reading it instead of the raw preference.
 * Step 4 is the only one that touches exercise code, and it is the same shape
 * as the typing wiring: the standing preference for what settings SHOW, the
 * effective accessor for what a session DOES.
 */
export interface SuspendableModality {
  /** Shares the EXERCISE_TYPES id space. */
  readonly id: string;
  /** Lowercase noun for generated copy: "Turn off typing for an hour". */
  readonly noun: string;
  readonly storageKey: string;
  /**
   * The standing preference controls whether the modality is enabled.
   * Only enabled modalities show a suspension control.
   */
  readonly isEnabled: () => boolean;
  readonly defaultDurationMs: number;
}

export const TYPING_SUSPENSION_STORAGE_KEY =
  "language-app-typing-suspended-until";

export const TYPING_MODALITY: SuspendableModality = {
  id: "typed",
  noun: "typing",
  storageKey: TYPING_SUSPENSION_STORAGE_KEY,
  isEnabled: getStoredTypingExercisesEnabled,
  defaultDurationMs: DEFAULT_SUSPENSION_MS,
};

/** Audio joins this array when the audio lane lands. */
export const SUSPENDABLE_MODALITIES: readonly SuspendableModality[] = [
  TYPING_MODALITY,
];

/** Live suspension for a registered modality, against the REAL clock. */
export function suspensionFor(
  modality: SuspendableModality
): ModalitySuspension | null {
  return modalitySuspension(modality.storageKey);
}

export function suspend(
  modality: SuspendableModality,
  durationMs: number = modality.defaultDurationMs
): number {
  return suspendModality(modality.storageKey, durationMs);
}

export function resume(modality: SuspendableModality): void {
  resumeModality(modality.storageKey);
}

/**
 * Is this modality usable right now? The standing preference minus any live
 * suspension. Exercises ask this; the settings toggle asks the preference.
 */
export function modalityAvailableNow(modality: SuspendableModality): boolean {
  if (!modality.isEnabled()) return false;
  return suspensionFor(modality) === null;
}

/**
 * What a session should actually DO about typing right now.
 *
 * Distinct from `getStoredTypingExercisesEnabled()`, which is the STANDING
 * preference and is what the settings toggle must keep showing — a suspension
 * deliberately does not move that switch. Every exercise surface reads this;
 * settings reads the preference. Getting these two backwards would either make
 * the suspension invisible to exercises or make it look like the learner had
 * turned typing off for good.
 *
 * This lives here rather than in studyPreferences.ts only to keep the import
 * graph acyclic: the registry already depends on the preference accessor.
 */
export function typingAvailableNow(): boolean {
  return modalityAvailableNow(TYPING_MODALITY);
}
