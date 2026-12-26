"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  GUEST_RESET_CONFIRMATION,
  submitGuestProgressReset,
} from '@/lib/accountLocalState';
import { useNextBuild } from '@/hooks/useNextBuild';
import { CONFIRM_WORD, ResetConfirmDialog, confirmationTyped } from './ResetConfirmDialog';
import styles from '@/components/ForestSettings.module.css';
import lk from '@/components/LakelandSettings.module.css';

export function GuestResetDangerZone() {
  const nextBuild = useNextBuild();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // After a failure part of the guest's data may be gone, and the rest goes at the next start. So whoever leaves
  // the dialog, or the page, gets a reload: nothing is studied in between and lost later.
  const failed = useRef(false);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      if (failed.current) window.location.reload();
    };
  }, []);

  const close = useCallback(() => {
    if (busy) return;
    if (failed.current) {
      window.location.reload();
      return;
    }
    setOpen(false);
    setTyped('');
    setError('');
  }, [busy]);

  const confirmReset = useCallback(async () => {
    if (!confirmationTyped(typed)) return;
    setBusy(true);
    setError('');
    try {
      await submitGuestProgressReset(typed, () => {
        failed.current = false;
        window.location.replace('/');
      });
    } catch (caught) {
      failed.current = true;
      if (left.current) window.location.reload();
      setError(
        caught instanceof Error
          ? caught.message
          : 'Guest progress was not fully reset. Close other tabs of this app and try again.'
      );
    } finally {
      setBusy(false);
    }
  }, [typed]);

  // The confirmation, in either look: a native modal dialog (ResetConfirmDialog).
  const dialog = open ? (
    <ResetConfirmDialog
      label="Reset guest progress"
      title="Reset guest progress?"
      error={error}
      typed={typed}
      onTypedChange={setTyped}
      confirmLabel="Reset guest progress"
      busyLabel="Resetting…"
      busy={busy}
      onConfirm={() => void confirmReset()}
      onClose={close}
      returnFocus={trigger}
      lakeland={nextBuild}
    >
      <p className={nextBuild ? lk.dialogText : styles.description}>{GUEST_RESET_CONFIRMATION} Type {CONFIRM_WORD} to confirm.</p>
    </ResetConfirmDialog>
  ) : null;

  // The Lakeland look (next build): a row of the Settings danger zone, and its
  // confirmation as a sheet; the same wording and the same steps.
  if (nextBuild) {
    return (
      <>
        <div className={`${lk.setting} ${lk.stacked}`}>
          <span className={lk.label}>Reset guest progress</span>
          <p className={`${lk.note} ${lk.noteAfterLabel}`}>{GUEST_RESET_CONFIRMATION}</p>
          <button ref={trigger} type="button" onClick={() => setOpen(true)} className={lk.danger}>
            Reset guest progress…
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
          <span className={styles.rowLabel}>Reset guest progress</span>
          <p className={styles.description}>{GUEST_RESET_CONFIRMATION}</p>
        </div>
        <button ref={trigger} type="button" onClick={() => setOpen(true)} className={styles.dangerButton}>
          Reset guest progress…
        </button>
      </div>
      {dialog}
    </>
  );
}
