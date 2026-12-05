"use client";

import { useCallback, useRef, useState } from "react";
import { START_FRESH_BLOCKED_ERROR } from "@/lib/accountLocalState";
import { startFresh } from "@/lib/startFresh";
import { useNextBuild } from "@/hooks/useNextBuild";
import { CONFIRM_WORD, ResetConfirmDialog, confirmationTyped } from "./ResetConfirmDialog";
import styles from "@/components/ForestSettings.module.css";
import lk from "@/components/LakelandSettings.module.css";

/** What "Start fresh" removes, for a guest and for a signed-in learner. */
export function startFreshDescription(signedIn: boolean): string {
  return signedIn
    ? "Clears everything this app keeps on this device (downloads, settings and saved sessions) and signs you out here. Your progress stays in your account and comes back when you sign in. The app then opens as it did the first time."
    : "Clears everything this app keeps on this device: your progress, downloads, settings and saved sessions. Guest progress cannot be recovered. The app then opens as it did the first time.";
}

/**
 * Start fresh on this device: a
 * tester can go back to the first-run experience. Guarded like the other
 * resets: type RESET to confirm.
 */
export function StartFreshDangerZone({ signedIn }: { signedIn: boolean }) {
  const nextBuild = useNextBuild();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const description = startFreshDescription(signedIn);

  const close = useCallback(() => {
    if (busy) return;
    setOpen(false);
    setTyped("");
    setError("");
  }, [busy]);

  const confirm = useCallback(async () => {
    if (!confirmationTyped(typed)) return;
    setBusy(true);
    setError("");
    try {
      await startFresh();
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : START_FRESH_BLOCKED_ERROR);
      setBusy(false);
    }
  }, [typed]);

  // The confirmation, in either look: a native modal dialog (ResetConfirmDialog).
  const dialog = open ? (
    <ResetConfirmDialog
      label="Start fresh on this device"
      title="Start fresh on this device?"
      error={error}
      typed={typed}
      onTypedChange={setTyped}
      confirmLabel="Clear everything"
      busyLabel="Clearing…"
      busy={busy}
      onConfirm={() => void confirm()}
      onClose={close}
      returnFocus={trigger}
      lakeland={nextBuild}
    >
      <p className={nextBuild ? lk.dialogText : styles.description}>{description} Type {CONFIRM_WORD} to confirm.</p>
    </ResetConfirmDialog>
  ) : null;

  // The Lakeland look (next build): a row of the Settings danger zone, and its
  // confirmation as a sheet; the same wording and the same steps.
  if (nextBuild) {
    return (
      <>
        <div className={`${lk.setting} ${lk.stacked}`}>
          <span className={lk.label}>Start fresh on this device</span>
          <p className={`${lk.note} ${lk.noteAfterLabel}`}>{description}</p>
          <button ref={trigger} type="button" onClick={() => setOpen(true)} className={lk.danger}>
            Start fresh…
          </button>
        </div>
        {dialog}
      </>
    );
  }

  return (
    <>
      <div className={styles.dangerPanel}>
        <div className={styles.panelCompact}>
          <span className={styles.rowLabel}>Start fresh on this device</span>
          <p className={styles.description}>{description}</p>
        </div>
        <button ref={trigger} type="button" onClick={() => setOpen(true)} className={styles.dangerButton}>
          Start fresh…
        </button>
      </div>
      {dialog}
    </>
  );
}
