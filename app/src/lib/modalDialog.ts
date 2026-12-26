/**
 * A native modal <dialog> for a destructive confirmation (Settings' type-RESET
 * resets; ResetConfirmDialog). showModal() makes the page behind inert and
 * turns Escape into a `cancel`; these helpers add what the element leaves to
 * the page: focus on the field when it opens and back on the button that
 * opened it when it closes, Tab wrapped inside (a browser's own Tab leaves a
 * modal for its address bar), no Escape while the action runs, and a tap on
 * the backdrop told from a tap on the sheet.
 *
 * They take the few members they use rather than DOM types, so the behaviour
 * is tested without a DOM (modalDialog.test.ts).
 */

/** What opening and closing needs of the dialog element. */
export interface ModalDialogElement {
  readonly open: boolean;
  showModal(): void;
  close(): void;
}

/** Something focus can move to. */
export interface FocusTarget {
  readonly isConnected: boolean;
  focus(): void;
}

/** What a key handler needs of the event. */
export interface ModalKeyEvent {
  readonly key: string;
  readonly shiftKey: boolean;
  preventDefault(): void;
}

/** The controls Tab can reach inside a dialog, in document order. */
export const MODAL_FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * Open `dialog` as a modal and put focus on `focus` (the field to type in).
 * The returned cleanup closes it, if it is still open, and gives focus back to
 * `returnFocus()`: the button that opened it, when it is still on the page.
 */
export function openModalDialog(
  dialog: ModalDialogElement,
  { focus, returnFocus }: { focus?: FocusTarget | null; returnFocus: () => FocusTarget | null }
): () => void {
  if (!dialog.open) dialog.showModal();
  focus?.focus();
  return () => {
    if (dialog.open) dialog.close();
    const back = returnFocus();
    if (back?.isConnected) back.focus();
  };
}

/**
 * Where Tab moves inside a modal instead of the browser's own step: from the
 * last control to the first, from the first back (Shift+Tab) to the last, and
 * to the first or last from anywhere outside the controls. Null: the
 * browser's own step stays inside.
 */
export function tabWrapTarget<T>(controls: readonly T[], active: T | null, backwards: boolean): T | null {
  if (controls.length === 0) return null;
  const first = controls[0];
  const last = controls[controls.length - 1];
  const inside = active !== null && controls.includes(active);
  if (backwards) return !inside || active === first ? last : null;
  return !inside || active === last ? first : null;
}

/**
 * Tab in the dialog: kept inside. Returns the control to focus when Tab
 * wraps (the browser's step is then prevented); with nothing to reach, focus
 * stays where it is rather than leaving the dialog.
 */
export function keepTabInside<T>(event: ModalKeyEvent, controls: readonly T[], active: T | null): T | null {
  if (event.key !== "Tab") return null;
  const target = tabWrapTarget(controls, active, event.shiftKey);
  if (target !== null || controls.length === 0) event.preventDefault();
  return target;
}

/**
 * Escape while the confirmed action runs: refused, so a reset cannot be walked
 * away from half done (the dialog would otherwise take it as a `cancel`).
 * Whether it was refused.
 */
export function refuseEscape(event: Pick<ModalKeyEvent, "key" | "preventDefault">, busy: boolean): boolean {
  if (!busy || event.key !== "Escape") return false;
  event.preventDefault();
  return true;
}

/**
 * Whether a click at (x, y) on the dialog element itself fell outside its box:
 * a tap on the backdrop (the ::backdrop's clicks go to its dialog), not on the
 * sheet's own padding.
 */
export function outsideBox(
  box: { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number },
  x: number,
  y: number
): boolean {
  return x < box.left || x > box.right || y < box.top || y > box.bottom;
}
