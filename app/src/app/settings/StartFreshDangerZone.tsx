"use client";

import { useCallback, useRef, useState } from "react";
import {
  START_FRESH_ACCOUNT, START_FRESH_GUEST, START_FRESH_DEVICE, START_FRESH_CHECKING,
  START_FRESH_CHECK_FAILED, START_FRESH_NOT_STARTED, startFreshLossLine,
  startFreshUnsyncedError, type StartFreshMode,
} from "@/lib/startFreshCopy";
import { useNextBuild } from "@/hooks/useNextBuild";
import { CONFIRM_WORD, ResetConfirmDialog, confirmationTyped } from "./ResetConfirmDialog";
import styles from "@/components/ForestSettings.module.css";
import lk from "@/components/LakelandSettings.module.css";

export function startFreshDescription(mode: StartFreshMode): string {
  if (mode === "account") return START_FRESH_ACCOUNT;
  return mode === "guest" ? START_FRESH_GUEST : START_FRESH_DEVICE;
}

export type StartFreshCheck =
  | { state: "checking" }
  | { state: "failed" }
  | { state: "done"; pending: number; deviceOnly: number };
/** The dialog's paragraph, error and lock. Outside account mode no check runs. */
export function startFreshDialogState(mode: StartFreshMode, check: StartFreshCheck | null): { text: string; error: string; blocked: boolean; acknowledgedDeviceOnly: number } {
  const description = startFreshDescription(mode);
  const confirmLine = ` Type ${CONFIRM_WORD} to confirm.`;
  if (mode !== "account") return { text: description + confirmLine, error: "", blocked: false, acknowledgedDeviceOnly: 0 };
  if (!check || check.state === "checking") return { text: `${description} ${START_FRESH_CHECKING}${confirmLine}`, error: "", blocked: true, acknowledgedDeviceOnly: 0 };
  if (check.state === "failed") return { text: description + confirmLine, error: START_FRESH_CHECK_FAILED, blocked: true, acknowledgedDeviceOnly: 0 };
  const loss = check.deviceOnly > 0 ? ` ${startFreshLossLine(check.deviceOnly)}` : "";
  if (check.pending > 0) return { text: description + loss + confirmLine, error: startFreshUnsyncedError(check.pending), blocked: true, acknowledgedDeviceOnly: check.deviceOnly };
  return { text: description + loss + confirmLine, error: "", blocked: false, acknowledgedDeviceOnly: check.deviceOnly };
}

/**
 * Start fresh on this device: a
 * tester can go back to the first-run experience. Guarded like the other
 * resets: type RESET to confirm.
 */
export function StartFreshDangerZone({ mode }: { mode: StartFreshMode }) {
  const nextBuild = useNextBuild();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [check, setCheck] = useState<StartFreshCheck | null>(null);
  const checkRun = useRef(0);
  const [refused, setRefused] = useState(false);
  const description = startFreshDescription(mode);
  const view = startFreshDialogState(mode, check);
  const locked = view.blocked || refused;

  const openDialog = useCallback(() => {
    setOpen(true);
    if (mode !== "account") return;
    const run = ++checkRun.current;
    setCheck({ state: "checking" });
    void import("@/lib/startFresh").then((m) => m.checkStartFresh()).then(
      (counts) => { if (checkRun.current === run) setCheck({ state: "done", ...counts }); },
      () => { if (checkRun.current === run) setCheck({ state: "failed" }); },
    );
  }, [mode]);

  const close = useCallback(() => {
    if (busy) return;
    checkRun.current += 1;
    setCheck(null);
    setRefused(false);
    setOpen(false);
    setTyped("");
    setError("");
  }, [busy]);

  const confirm = useCallback(async () => {
    if (locked || !confirmationTyped(typed)) return;
    setBusy(true);
    setError("");
    try {
      const { startFresh } = await import("@/lib/startFresh");
      await startFresh({ shownMode: mode, acknowledgedDeviceOnly: view.acknowledgedDeviceOnly });
    } catch (caught) {
      setError(caught instanceof Error && caught.name === "StartFreshRefusal" ? caught.message : START_FRESH_NOT_STARTED);
      setTyped("");
      setRefused(true);
      setBusy(false);
    }
  }, [mode, typed, locked, view.acknowledgedDeviceOnly]);

  // The confirmation, in either look: a native modal dialog (ResetConfirmDialog).
  const dialog = open ? (
    <ResetConfirmDialog
      label="Start fresh on this device"
      title="Start fresh on this device?"
      error={error || view.error}
      blocked={locked}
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
      <p className={nextBuild ? lk.dialogText : styles.description}>{view.text}</p>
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
          <button ref={trigger} type="button" onClick={openDialog} className={lk.danger}>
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
        <button ref={trigger} type="button" onClick={openDialog} className={styles.dangerButton}>
          Start fresh…
        </button>
      </div>
      {dialog}
    </>
  );
}
