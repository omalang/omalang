import { announce } from "./announce";
import { autoAdvanceAvailable, DEFAULT_STUDY_PACE, effectiveStudyPace, getStoredStudyPace, PACE_LABELS,
  setStoredStudyPace, subscribeStudyPace, type StudyPace } from "./studyPace";
import { getStoredQuickReviewEnabled, QUICK_REVIEW_STORAGE_KEY, setStoredQuickReviewEnabled } from "./studyPreferences";

export const MANUAL_TURNS_QUICK_OFF = "Manual selected. Quick review is off.";
export const QUICK_FROM_MANUAL = "Quick review on. Pace changed from Manual to Default.";
export const QUICK_REVIEW_NOTE = "In reviews, right answers move on after a short beat. Mistakes wait for Continue.";
export const MANUAL_QUICK_NOTE = "Manual waits on every card. Turning on Quick review changes Pace to Default.";
export const FOLLOW_PACE_NOTE = "Reviews follow your Pace. Quick review moves right answers on sooner.";
export const NO_AUTO_NOTE = "Every answer waits for Continue. Quick review moves right answers on in reviews.";

/** Manual and Quick review are exclusive. Without auto-advance Pace is fixed, and Quick stays exempt (§3.8). */
export function quickReviewActive(pace: StudyPace, stored: boolean, autoAdvance = autoAdvanceAvailable()): boolean {
  return stored && (!autoAdvance || pace !== "slow");
}
export function getQuickReviewActive(): boolean {
  return quickReviewActive(getStoredStudyPace(), getStoredQuickReviewEnabled());
}

const listeners = new Set<() => void>();

export function subscribeReviewTiming(listener: () => void): () => void {
  listeners.add(listener);
  const unsubscribe = subscribeStudyPace(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === QUICK_REVIEW_STORAGE_KEY) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    unsubscribe();
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

function emitQuick(): void {
  for (const listener of listeners) listener();
}

// Pace writes notify both sets of subscribers. Write Quick first so they see the final pair.
export function choosePace(next: StudyPace): void {
  const wasQuick = getQuickReviewActive();
  if (next === "slow" && getStoredQuickReviewEnabled()) setStoredQuickReviewEnabled(false);
  setStoredStudyPace(next);
  if (next === "slow" && wasQuick) announce(MANUAL_TURNS_QUICK_OFF);
}

export function quickReviewOverridesManual(on: boolean): boolean {
  return on && autoAdvanceAvailable() && getStoredStudyPace() === "slow";
}

export function chooseQuickReview(on: boolean, options?: { confirmManualOverride?: boolean }): boolean {
  const fromManual = quickReviewOverridesManual(on);
  if (fromManual && options?.confirmManualOverride !== true) return false;
  setStoredQuickReviewEnabled(on);
  if (fromManual) {
    setStoredStudyPace(DEFAULT_STUDY_PACE);
    announce(QUICK_FROM_MANUAL);
  } else {
    emitQuick();
  }
  return true;
}

export function reviewPaceLabel(pace: StudyPace, quick: boolean): string {
  return quick ? "Pace: Quick review" : `Pace: ${PACE_LABELS[effectiveStudyPace(pace)]}`;
}

export function reviewTimingNote(pace: StudyPace, quick: boolean, autoAdvance = autoAdvanceAvailable()): string {
  if (quick) return QUICK_REVIEW_NOTE;
  if (!autoAdvance) return NO_AUTO_NOTE;
  return pace === "slow" ? MANUAL_QUICK_NOTE : FOLLOW_PACE_NOTE;
}
