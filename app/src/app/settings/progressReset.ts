/**
 * The write and the handler behind Settings' "Reset all progress".
 * When the write fails, the dialog shows the returned line in its error area
 * and stays open with RESET still typed, so the same press tries again;
 * nothing of the success path runs, so progress is unchanged.
 */
import { appendProgressReset } from "@/lib/events";
import { resetGuidedLessonState } from "@/lib/guidedStyleReset";
import { clearLegacyLessonCache } from "@/lib/lakeGating";
import { clearStoredLearningMode } from "@/lib/learningChoices";
import { LANGUAGE_NAMES } from "@/lib/content";
import { accountChanges, getActiveAccountId } from "@/lib/localNamespace";
import { invalidate, progressEpoch } from "@/lib/scheduler";
import { deviceClockError } from "@/lib/serverClock";
import { push } from "@/lib/sync";
import { showToast } from "@/lib/toast";
import { confirmationTyped } from "./ResetConfirmDialog";

/** COPY: the dialog's line when the reset event could not be saved. */
export const PROGRESS_RESET_NOT_SAVED = "The reset was not saved, so your progress has not changed. Try again.";
/** COPY: the dialog's line when this device's clock is wrong. */
export const PROGRESS_RESET_CLOCK_WRONG = "This device’s clock is wrong, so nothing was reset. Set the date and time, then try again.";
/** A reset hides everything before its time, so a clock further off than this, either way, makes none. */
const CLOCK_ERROR_LIMIT_MS = 5 * 60_000;

/** Write the reset event, with the moment of the press: "" once it is stored, else the dialog's error line. */
export async function saveProgressReset(lang: string, pressedAt?: number): Promise<string> {
  try {
    await appendProgressReset(lang, pressedAt);
    return "";
  } catch {
    return PROGRESS_RESET_NOT_SAVED;
  }
}

/** The dialog's state, as Settings holds it. */
export interface ProgressResetDialog {
  setBusy: (busy: boolean) => void;
  setError: (line: string) => void;
  /** Close the dialog and clear the typed word; only after a stored reset. */
  done: () => void;
}

/**
 * The Reset all progress press: a failed save shows its line and leaves the dialog as it was.
 * It is for the account that pressed. When another one is active after a wait, the press stops there: that account's log,
 * choices and screen are not touched. If the reset was saved by then, its own account loses its mode at its next replay.
 */
export async function confirmProgressReset(typed: string, dialog: ProgressResetDialog, lang: string): Promise<void> {
  if (!confirmationTyped(typed)) return;
  const pressedAt = Date.now(); // before any wait: what another device saves after the press counts
  const account = getActiveAccountId();
  const change = accountChanges();
  const otherAccount = () => getActiveAccountId() !== account || accountChanges() !== change;
  dialog.setBusy(true);
  dialog.setError("");
  try {
    const error = await deviceClockError();
    if (otherAccount()) return;
    if (error !== null && Math.abs(error) > CLOCK_ERROR_LIMIT_MS) {
      dialog.setError(PROGRESS_RESET_CLOCK_WRONG);
      return;
    }
    // The reset then replaces an epoch even if this device had replayed none, and is seen as one (replayedProgressResets).
    await progressEpoch(lang).catch(() => undefined);
    if (otherAccount()) return;
    const failed = await saveProgressReset(lang, pressedAt);
    if (otherAccount()) return;
    if (failed) {
      dialog.setError(failed); // the dialog stays open; the same press tries again
      return;
    }
    invalidate(); // drop replay caches so every stat re-derives fresh now
    await progressEpoch(lang).catch(() => undefined);
    if (otherAccount()) return;
    clearLegacyLessonCache(); // lessons begun before lakes were the old epoch's
    clearStoredLearningMode(lang); // the mode choice resets too
    resetGuidedLessonState(lang); // a fresh start plays the default lesson and reads the live course again
    void push(); // propagate to the other devices (no-op if sync is off)
    showToast({
      message: progressResetToast(progressResetName(lang)),
      durationMs: 6000,
    });
    dialog.done();
  } finally {
    dialog.setBusy(false);
  }
}

export const progressResetName = (lang: string) => LANGUAGE_NAMES[lang as keyof typeof LANGUAGE_NAMES] ?? lang;
export const progressResetTitle = (name: string) => `Reset all ${name} progress?`;
export const progressResetText = (name: string) => `This resets all your ${name} progress: words, grammar, sentences and stats. Your other languages are not changed. There is no undo in the app.`;
/** `signedIn`: only an account has other devices the reset reaches. */
export const progressResetNote = (name: string, signedIn: boolean) => `Resets all your ${name} progress: words, grammar, sentences and stats. Your other languages are not changed.${signedIn ? " This syncs to your other devices." : ""} There is no undo in the app.`;
export const progressResetToast = (name: string) => `Your ${name} progress is reset.`;
