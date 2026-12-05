export const CLOCK_OFFSET_STORAGE_KEY = "language-app-clock-offset-days";
// DEVICE preference: test-clock behavior applies to the whole browser and is
// deliberately not learner progress.
export const CLOCK_OFFSET_CHANGED_EVENT = "language-app-clock-offset-changed";

/**
 * ADMIN FAST-FORWARD IS A SCHEDULING LENS, NEVER A CLOCK.
 *
 * "the admin fast forward mode shouldn't change the
 * 'time', it should simply fast forward which reviews need doing."
 *
 * The offset therefore answers exactly one question — "which cards would be
 * due if it were N days from now?" — and it MUST NOT influence:
 *  - event `ts` (see events.ts: always real `Date.now`),
 *  - ULID event ids (see ulid.ts: always real `Date.now`),
 *  - reader/session identifiers, or anything else persisted or synced.
 *
 * Why this matters (production incident): while the offset warped
 * `Date.now` app-wide, every event appended under warp was stamped with a
 * FUTURE timestamp. The Supabase write boundary rejects any event newer than
 * `clock_timestamp + 48 hours`, so a single warped event permanently wedged
 * the owner's push queue with "event 12: timestamp out of range" — and the
 * Danger Zone reset could not clear it, because reset is itself an appended
 * event and never deletes history.
 *
 * The FSRS review instant is the one place a warped instant is still wanted
 * (otherwise a warped review records ~0 elapsed days, intervals never grow,
 * and the mode cannot exercise the review ladder at all). That is handled by
 * recording `clock_offset_days` ON the event and applying it during replay —
 * see scheduler.ts `effectiveReviewInstant`. Provenance stays real; only the
 * derived schedule moves.
 */
export const DAY_MS = 86_400_000;
export const MAX_OFFSET_DAYS = 365;

function normalizeOffset(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(MAX_OFFSET_DAYS, Math.max(0, Math.trunc(number)));
}

export function getClockOffsetDays(): number {
  if (typeof window === "undefined") return 0;
  try {
    return normalizeOffset(window.localStorage.getItem(CLOCK_OFFSET_STORAGE_KEY));
  } catch {
    return 0;
  }
}

function notifyClockChanged(): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  window.dispatchEvent(new Event(CLOCK_OFFSET_CHANGED_EVENT));
}

export function setClockOffsetDays(days: number): number {
  const offset = normalizeOffset(days);
  if (typeof window === "undefined") return 0;
  try {
    if (offset === 0) {
      window.localStorage.removeItem(CLOCK_OFFSET_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CLOCK_OFFSET_STORAGE_KEY, String(offset));
    }
  } catch {
    return 0;
  }
  notifyClockChanged();
  return offset;
}

export function resetClock(): void {
  setClockOffsetDays(0);
}

/**
 * The instant REVIEW SELECTION is evaluated against: real now, pushed forward
 * by the testing offset. A card counts as due when `dueAt <= schedulingNow()`.
 *
 * This and the scheduler's replay are the only sanctioned readers of the
 * offset. Never use it for a timestamp that is stored, synced, or used to mint
 * an identifier — call `Date.now()` directly for those.
 */
export function schedulingNow(): number {
  return Date.now() + getClockOffsetDays() * DAY_MS;
}

/** Date form of `schedulingNow()`, for scheduler APIs that take a Date. */
export function schedulingToday(): Date {
  return new Date(schedulingNow());
}

export function subscribeClockOffset(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(CLOCK_OFFSET_CHANGED_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CLOCK_OFFSET_CHANGED_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}
