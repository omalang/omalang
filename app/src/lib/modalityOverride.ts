import type { LocalPreferenceStore } from "./reviewExplainer";
import { localStore } from "./safeStorage";

/**
 * A suspension is CLEARED, not written to a falsy value, so cancelling leaves
 * no key behind. The shared preference store has no `removeItem`, and widening
 * it would churn every existing mock, so the capability is required only here.
 */
export interface ModalityOverrideStore extends LocalPreferenceStore {
  removeItem(key: string): unknown;
}

/**
 * TEMPORARY MODALITY SUSPENSION.
 *
 * "I think there should be a turn off typing temporarily button/setting.
 * something that turns it off for the next hour if it's on by default" —
 * and, in the same breath, "just like there should be a 'turn off audio
 * temporarily' button if audio lessons are turned on."
 *
 * So this is a general mechanism over MODALITIES, not a typing feature.
 * Typing is simply the first registration; audio is the second and does not
 * exist yet. See suspendableModalities.ts for the registry.
 *
 * A suspension is an OVERRIDE, never a preference change. The standing
 * preference is untouched and resumes by itself when the suspension lapses,
 * because the lapse is computed rather than written: nothing has to run, fire,
 * or clean up at the expiry instant. That is what makes restoration exact —
 * there is no residue to remove, only a timestamp that stops being in the
 * future.
 *
 * EXPIRY IS REAL WALL-CLOCK TIME, NEVER THE SCHEDULING LENS.
 *
 * `Date.now`, never `schedulingNow`. The admin fast-forward is a lens over
 * WHICH CARDS ARE DUE (see clock.ts); it is not a clock. An hour-long
 * suspension measured against a lens pushed 30 days forward would lapse the
 * instant it was created, and one pushed backwards would never lapse at all.
 * This is the same class of bug as the production incident on,
 * where warping `Date.now` app-wide stamped future-dated events that
 * permanently wedged the push queue. Tests pin this directly.
 *
 * DEVICE-SCOPED, NOT PROGRESS. Like the clock offset, a suspension describes
 * this browser's input situation ("I'm on a bus"), not the learner's history.
 * It is deliberately localStorage and emits NO progress event, so it never
 * syncs and never replays.
 */

/** One hour, the owner's stated default. */
export const DEFAULT_SUSPENSION_MS = 60 * 60 * 1000;

/**
 * Longest suspension this module will honour on READ. A stored value further
 * out than this is treated as corrupt and ignored, so a bad write — a clock
 * jump, a hand-edited value, a future bug — can never disable a modality
 * indefinitely. The failure direction is deliberate: on any doubt the modality
 * comes BACK, because a learner silently locked out of typing has no way to
 * discover why.
 */
export const MAX_SUSPENSION_MS = 24 * 60 * 60 * 1000;

export const MODALITY_OVERRIDE_CHANGED_EVENT =
  "language-app-modality-override-changed";

export interface ModalitySuspension {
  /** Real epoch ms at which the modality returns. */
  readonly until: number;
  /** Real ms left. Always > 0 — an elapsed suspension is reported as null. */
  readonly remainingMs: number;
}

/**
 * Read the live suspension for `key`, or null when the modality is available.
 *
 * `now` is injected so callers and tests supply the instant explicitly; every
 * window-level wrapper below passes real `Date.now()`.
 */
export function readModalitySuspension(
  store: LocalPreferenceStore,
  key: string,
  now: number
): ModalitySuspension | null {
  let raw: string | null;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const until = Number(raw);
  if (!Number.isFinite(until)) return null;
  const remainingMs = until - now;
  // Elapsed, or so far out that the value cannot be trusted.
  if (remainingMs <= 0 || remainingMs > MAX_SUSPENSION_MS) return null;
  return { until, remainingMs };
}

export function writeModalitySuspension(
  store: ModalityOverrideStore,
  key: string,
  until: number
): void {
  try {
    store.setItem(key, String(Math.trunc(until)));
  } catch {
    // Storage can be unavailable in private or locked-down browser contexts.
    // Failing to suspend is safe: the modality simply stays on.
  }
}

export function clearModalitySuspension(
  store: ModalityOverrideStore,
  key: string
): void {
  try {
    store.removeItem(key);
  } catch {
    // See writeModalitySuspension.
  }
}

function notifyOverrideChanged(): void {
  if (
    typeof window === "undefined" ||
    typeof window.dispatchEvent !== "function"
  ) {
    return;
  }
  window.dispatchEvent(new Event(MODALITY_OVERRIDE_CHANGED_EVENT));
}

/**
 * Suspend `key` for `durationMs`, returning the real instant it lapses.
 *
 * REAL TIME ON PURPOSE — see the module comment. `Date.now()` here, never
 * `schedulingNow()`.
 */
export function suspendModality(
  key: string,
  durationMs: number = DEFAULT_SUSPENSION_MS
): number {
  const bounded = Math.min(
    MAX_SUSPENSION_MS,
    Math.max(0, Math.trunc(durationMs))
  );
  const until = Date.now() + bounded;
  if (typeof window === "undefined") return until;
  writeModalitySuspension(localStore(), key, until);
  notifyOverrideChanged();
  return until;
}

/** Cancel early. The standing preference resumes immediately. */
export function resumeModality(key: string): void {
  if (typeof window === "undefined") return;
  clearModalitySuspension(localStore(), key);
  notifyOverrideChanged();
}

/** Live suspension for `key` against the REAL clock, or null. */
export function modalitySuspension(key: string): ModalitySuspension | null {
  if (typeof window === "undefined") return null;
  return readModalitySuspension(localStore(), key, Date.now());
}

export function subscribeModalityOverrides(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(MODALITY_OVERRIDE_CHANGED_EVENT, listener);
  // `storage` covers another tab suspending the same modality.
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(MODALITY_OVERRIDE_CHANGED_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * Human-readable time left, for a control that must never leave the learner
 * wondering when their modality comes back. Rounds UP so a live countdown
 * never shows "0 min" while the suspension is still in force.
 */
export function formatRemaining(remainingMs: number): string {
  const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}
