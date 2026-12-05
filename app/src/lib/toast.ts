/**
 * Minimal app-wide toast/snackbar bus (Bundle B — Known reversibility's
 * immediate Undo affordance).
 *
 * Deliberately tiny: a single-slot pub/sub with no React dependency, so any
 * module (a card's Known handler, mid-session, wherever) can raise a snackbar
 * without threading callbacks up to a provider. `Toaster` (mounted once in the
 * root layout) is the only subscriber and owns rendering + auto-dismiss.
 *
 * A new toast replaces the current one (single slot) — the last action a user
 * took is the one whose Undo should be reachable.
 */

export interface Toast {
  id: number;
  message: string;
  /** Optional action button (e.g. "Undo"). */
  actionLabel?: string;
  onAction?: () => void;
  /** Auto-dismiss after this many ms (default 5000). */
  durationMs?: number;
  /** Undo: its timer pauses while hovered or focused, and it leaves with the screen. */
  stickyUntilNextAnswer?: boolean;
}

/** the Undo toast goes on its own, in every study pace. */
export const UNDO_MIN_MS = 6000;

type Listener = (toast: Toast | null) => void;
type AnswerListener = (toastId: number) => void;

let current: Toast | null = null;
let nextId = 1;
const listeners = new Set<Listener>();
const answerListeners = new Set<AnswerListener>();

/** Subscribe to fresh answers affecting the active sticky toast. */
export function subscribeAnswerSubmitted(listener: AnswerListener): () => void {
  answerListeners.add(listener);
  return () => answerListeners.delete(listener);
}

/** A fresh answer arrived; restored feedback is not a submission. */
export function noteAnswerSubmitted(): void {
  if (!current?.stickyUntilNextAnswer) return;
  const id = current.id;
  for (const listener of answerListeners) listener(id);
}

function emit() {
  for (const l of listeners) l(current);
}

/** Subscribe to the active toast (or null when cleared). Returns unsubscribe. */
export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  listener(current);
  return () => listeners.delete(listener);
}

/** Raise a toast, replacing any current one. Returns its id. */
export function showToast(toast: Omit<Toast, "id">): number {
  const id = nextId++;
  current = { id, ...toast };
  emit();
  return id;
}

/** The learner left the screen the Undo belongs to; an ordinary toast may outlive a navigation. */
export function dismissStickyToast(): void {
  if (current?.stickyUntilNextAnswer) dismissToast(current.id);
}

/** Clear the active toast (no-op if a newer toast already replaced it). */
export function dismissToast(id?: number): void {
  if (id !== undefined && current?.id !== id) return;
  current = null;
  emit();
}
