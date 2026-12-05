/**
 * The write and the handler behind Settings' "Reset all progress" (LAB-08).
 * When the write fails, the dialog shows the returned line in its error area
 * and stays open with RESET still typed, so the same press tries again;
 * nothing of the success path runs, so progress is unchanged.
 */
import { appendProgressReset } from "@/lib/events";
import { resetGuidedLessonState } from "@/lib/guidedStyleReset";
import { clearLegacyLessonCache } from "@/lib/lakeGating";
import { invalidate } from "@/lib/scheduler";
import { push } from "@/lib/sync";
import { showToast } from "@/lib/toast";
import { confirmationTyped } from "./ResetConfirmDialog";

/** COPY: the dialog's line when the reset event could not be saved. */
export const PROGRESS_RESET_NOT_SAVED = "The reset was not saved, so your progress has not changed. Try again.";

/** Write the reset event: "" once it is stored, else the dialog's error line. */
export async function saveProgressReset(): Promise<string> {
  try {
    await appendProgressReset();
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

/** The Reset all progress press: a failed save shows its line and leaves the dialog as it was. */
export async function confirmProgressReset(typed: string, dialog: ProgressResetDialog): Promise<void> {
  if (!confirmationTyped(typed)) return;
  dialog.setBusy(true);
  dialog.setError("");
  try {
    const failed = await saveProgressReset();
    if (failed) {
      dialog.setError(failed); // the dialog stays open; the same press tries again
      return;
    }
    invalidate(); // drop replay caches so every stat re-derives fresh now
    clearLegacyLessonCache(); // lessons begun before lakes were the old epoch's
    resetGuidedLessonState(); // a fresh start plays the default lesson and reads the live course again (PATTERNS-FIX PF-3)
    void push(); // propagate to the other devices (no-op if sync is off)
    showToast({
      message: "All progress reset. Your review history is kept.",
      durationMs: 6000,
    });
    dialog.done();
  } finally {
    dialog.setBusy(false);
  }
}
