"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { subscribeToasts, dismissStickyToast, dismissToast, UNDO_MIN_MS, type Toast } from "@/lib/toast";
import "./Toaster.css";

/** The host owns this lifetime and disposes it when its toast is replaced. */
export function startToastLifetime(toast: Toast, pointer: { hovered: boolean; focused: boolean } = { hovered: false, focused: false }): {
  setHovered: (value: boolean) => void;
  setFocused: (value: boolean) => void;
  dispose: () => void;
} {
  const sticky = toast.stickyUntilNextAnswer === true;
  let remaining = sticky ? UNDO_MIN_MS : (toast.durationMs ?? 5000);
  let timer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let startedAt = 0;
  let { hovered, focused } = pointer;
  let disposed = false;

  function pauseTimer(): void {
    if (timer === null) return;
    globalThis.clearTimeout(timer);
    timer = null;
    remaining = Math.max(0, remaining - (Date.now() - startedAt));
  }

  function resumeTimer(): void {
    if (disposed || timer !== null || (sticky && (hovered || focused))) return;
    startedAt = Date.now();
    timer = globalThis.setTimeout(() => {
      timer = null;
      dismissToast(toast.id);
    }, remaining);
  }

  resumeTimer();

  return {
    setHovered(value: boolean): void {
      if (!sticky || disposed) return;
      pauseTimer();
      hovered = value;
      resumeTimer();
    },
    setFocused(value: boolean): void {
      if (!sticky || disposed) return;
      pauseTimer();
      focused = value;
      resumeTimer();
    },
    dispose(): void {
      disposed = true;
      pauseTimer();
    },
  };
}

/** An Undo belongs to its screen: a new path or query (Daily's next lesson) takes it away. */
function DismissUndoOnNavigation() {
  const pathname = usePathname();
  const query = useSearchParams().toString();
  useEffect(() => {
    dismissStickyToast();
  }, [pathname, query]);
  return null;
}

export const TOASTER_POSITION_CLASS =
  "pointer-events-none fixed inset-x-0 top-0 z-40 flex justify-center px-4 pt-[calc(64px+env(safe-area-inset-top))]";

/**
 * Single-slot snackbar host (Bundle B). Mounted once in the root layout; the
 * only subscriber to the toast bus (src/lib/toast.ts). Renders the active
 * toast as a house-styled snackbar at the top of the screen, under the header
 * with an optional action button (the
 * Known "Undo").
 *
 * The next build restyles this same markup in CSS (Toaster.css, keyed on
 * <html data-next-build>): the Lakeland toast on every screen, today's with
 * the kill switch. A screen only moves it (ToastDock, a lesson's dock).
 *
 * Reduced motion: the slide/fade-in is gated on prefers-reduced-motion via
 * the shared globals.css guard (transition-duration collapses to ~0), so no
 * per-component branch is needed.
 */
export function Toaster() {
  const [toast, setToast] = useState<Toast | null>(null);
  const lifetimeRef = useRef<ReturnType<typeof startToastLifetime> | null>(null);
  const touchStartY = useRef<number | null>(null);
  // The box stays mounted when a toast replaces another, so its pointer and
  // focus outlast that toast's lifetime.
  const pointerRef = useRef({ hovered: false, focused: false });
  // the snackbar can cover controls (e.g. the
  // Known button), so any tap on it outside the action button — or an
  // upward swipe — dismisses immediately instead of waiting out the timer.

  useEffect(() => {
    const unsubscribe = subscribeToasts((t) => {
      lifetimeRef.current?.dispose();
      lifetimeRef.current = null;
      setToast(t);
      if (t) lifetimeRef.current = startToastLifetime(t, pointerRef.current);
      else pointerRef.current = { hovered: false, focused: false };
    });
    return () => {
      unsubscribe();
      lifetimeRef.current?.dispose();
      lifetimeRef.current = null;
    };
  }, []);

  const navigation = <Suspense fallback={null}><DismissUndoOnNavigation /></Suspense>;
  if (!toast) return navigation;

  return (
    <>
    {navigation}
    <div
      className={TOASTER_POSITION_CLASS}
      role="status"
      aria-live="polite"
    >
      <div
        className="pointer-events-auto flex w-full max-w-sm cursor-pointer items-center justify-between gap-3 rounded-2xl border border-(--color-border-hairline) bg-(--color-surface-raised) px-4 py-3 shadow-(--shadow-sheet) transition-opacity duration-200"
        onClick={() => dismissToast(toast.id)}
        onMouseEnter={() => { pointerRef.current.hovered = true; lifetimeRef.current?.setHovered(true); }}
        onMouseLeave={() => { pointerRef.current.hovered = false; lifetimeRef.current?.setHovered(false); }}
        onFocus={() => { pointerRef.current.focused = true; lifetimeRef.current?.setFocused(true); }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) {
            pointerRef.current.focused = false;
            lifetimeRef.current?.setFocused(false);
          }
        }}
        onTouchStart={(e) => {
          touchStartY.current = e.touches[0]?.clientY ?? null;
        }}
        onTouchEnd={(e) => {
          const start = touchStartY.current;
          touchStartY.current = null;
          const end = e.changedTouches[0]?.clientY;
          if (start !== null && end !== undefined && start - end > 30) {
            dismissToast(toast.id); // upward swipe
          }
        }}
      >
        <span className="min-w-0 text-sm font-bold text-(--color-text)">
          {toast.message}
        </span>
        {toast.actionLabel && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation(); // container tap-dismiss must not swallow the action
              toast.onAction?.();
              dismissToast(toast.id);
            }}
            className="min-h-[44px] min-w-[44px] shrink-0 rounded-xl px-3 text-sm font-extrabold text-(--color-accent-pop) transition-colors hover:bg-(--color-surface)"
          >
            {toast.actionLabel}
          </button>
        )}
      </div>
    </div>
    </>
  );
}
