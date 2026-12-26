"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { MODAL_FOCUSABLE, keepTabInside, openModalDialog, outsideBox, refuseEscape } from "@/lib/modalDialog";
import styles from "@/components/ForestSettings.module.css";
import lk from "@/components/LakelandSettings.module.css";

const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The word every reset asks for. */
export const CONFIRM_WORD = "RESET";

/** Whether `typed` is the confirmation word: any case, spaces around it ignored. */
export function confirmationTyped(typed: string): boolean {
  return typed.trim().toUpperCase() === CONFIRM_WORD;
}

/** Each look's classes: today's panel (ForestSettings) or the Lakeland sheet. */
const TODAY = {
  dialog: styles.dialog,
  title: styles.dialogTitle,
  error: styles.description,
  input: styles.dialogInput,
  actions: styles.dialogActions,
  cancel: styles.dialogCancel,
  confirm: styles.dialogConfirm,
};
const LAKELAND = {
  dialog: lk.dialog,
  title: lk.dialogTitle,
  error: lk.dialogError,
  input: lk.dialogInput,
  actions: lk.dialogActions,
  cancel: lk.dialogCancel,
  confirm: lk.dialogConfirm,
};

export interface ResetConfirmDialogProps {
  /** The dialog's name ("Reset all progress"). */
  label: string;
  /** Its heading ("Reset all progress?"). */
  title: string;
  /** What the reset does, ending "Type RESET to confirm.": each reset's own paragraph. */
  children: ReactNode;
  /** Why the last try failed, if it did. */
  error?: string;
  /** The field's text, and its change. */
  typed: string;
  onTypedChange: (typed: string) => void;
  /** The destructive button's words, and its words while the reset runs. */
  confirmLabel: string;
  busyLabel: string;
  /** A reset is running: nothing closes the dialog until it ends. */
  busy: boolean;
  /** The reset cannot run now (a check is pending or refused): confirm stays disabled. */
  blocked?: boolean;
  onConfirm: () => void;
  /** Cancel, Escape or a tap outside, never while busy. */
  onClose: () => void;
  /** The button that opened it: focus goes back there when it closes. */
  returnFocus: RefObject<HTMLElement | null>;
  /** The Lakeland look (next build): a sheet rising from the bottom on --lk-sheet. */
  lakeland?: boolean;
}

/**
 * The confirmation of a destructive reset (Settings' danger zone: Reset all
 * progress, Reset guest progress, Start fresh), in either look: a native modal
 * <dialog>. Mounted open (showModal): the page behind is inert, focus is on the
 * field, Tab stays inside, and Escape, Cancel or a tap outside closes it,
 * except while the reset runs. Unmounting closes it and gives focus back to
 * the button that opened it. The action is enabled only once RESET is typed.
 */
export function ResetConfirmDialog({
  label,
  title,
  children,
  error,
  typed,
  onTypedChange,
  confirmLabel,
  busyLabel,
  busy,
  blocked = false,
  onConfirm,
  onClose,
  returnFocus,
  lakeland = false,
}: ResetConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const c = lakeland ? LAKELAND : TODAY;
  const canConfirm = confirmationTyped(typed) && !busy && !blocked;

  // Before paint, so the sheet never shows closed; the cleanup runs while the
  // dialog is still on the page, so it closes as a modal does.
  useBrowserLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    return openModalDialog(dialog, { focus: inputRef.current, returnFocus: () => returnFocus.current });
  }, [returnFocus]);

  // No Escape while the reset runs, wherever focus is: the button that started
  // it turns disabled, which drops focus to the page.
  useEffect(() => {
    if (!busy) return;
    const refuse = (event: globalThis.KeyboardEvent) => void refuseEscape(event, true);
    window.addEventListener("keydown", refuse, true);
    return () => window.removeEventListener("keydown", refuse, true);
  }, [busy]);

  const dismiss = () => {
    if (!busy) onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab") return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE)).filter(
      (element) => element.getClientRects().length > 0
    );
    keepTabInside(event, controls, document.activeElement as HTMLElement | null)?.focus();
  };

  // Escape (and any close request): the dialog stays, and the page decides.
  const onCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    dismiss();
  };

  // Closed by the browser rather than by unmounting (a close request it would
  // not let the page refuse): keep the page and the dialog in step.
  const onClosed = (event: SyntheticEvent<HTMLDialogElement>) => {
    const dialog = event.currentTarget;
    if (dialog.open || !dialog.isConnected) return;
    if (busy) dialog.showModal();
    else onClose();
  };

  // A tap on the backdrop reaches the dialog element outside its own box.
  const onClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) return;
    if (outsideBox(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY)) dismiss();
  };

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className={c.dialog}
      data-look-panel={lakeland ? "sheet" : undefined}
      onCancel={onCancel}
      onClose={onClosed}
      onKeyDown={onKeyDown}
      onClick={onClick}
    >
      <h3 className={c.title}>{title}</h3>
      {children}
      {error ? (
        <p role="alert" className={c.error}>{error}</p>
      ) : null}
      <input
        ref={inputRef}
        type="text"
        value={typed}
        onChange={(e) => onTypedChange(e.target.value)}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        aria-label={`Type ${CONFIRM_WORD} to confirm`}
        placeholder={CONFIRM_WORD}
        className={c.input}
      />
      {/* Before a reset, Cancel stays the first of the two also where each takes a line of its own. */}
      <div className={c.actions} data-look-actions={lakeland ? "" : undefined} style={lakeland ? { flexWrap: "wrap" } : undefined}>
        <button type="button" onClick={dismiss} disabled={busy} className={c.cancel} data-look-action={lakeland ? "second" : undefined}>
          Cancel
        </button>
        <button type="button" onClick={onConfirm} disabled={!canConfirm} className={c.confirm} data-look-action={lakeland ? "danger" : undefined}>
          {busy ? busyLabel : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
