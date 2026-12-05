import { cardShortcutShouldIgnore, isConfirmKey, isOpenMenuTarget } from "./hotkeys";
export type PauseHoldReason = "pointer" | "focus" | "key" | "hidden" | "guard";
export type AnswerPauseState =
  | { phase: "pausing"; ms: number }
  | { phase: "held"; reason: PauseHoldReason }
  | { phase: "waiting" }
  | { phase: "resolved"; source: "tap" | "timeout" };
export interface PauseTimers { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }

export function createAnswerPauseController({ pauseMs, onAdvance, onChange = () => undefined, shouldYield = () => null, timers = globalThis as unknown as PauseTimers }: {
  pauseMs: number | null;
  onAdvance: (source: "tap" | "timeout") => void;
  onChange?: (state: AnswerPauseState) => void;
  shouldYield?: () => PauseHoldReason | null;
  timers?: PauseTimers;
}) {
  let state: AnswerPauseState = pauseMs === null ? { phase: "waiting" } : { phase: "pausing", ms: pauseMs };
  let handle: unknown = null;
  let disposed = false;
  const set = (next: AnswerPauseState) => { state = next; onChange(next); };
  const clear = () => { if (handle !== null) timers.clearTimeout(handle); handle = null; };
  const advance = (source: "tap" | "timeout") => { clear(); set({ phase: "resolved", source }); onAdvance(source); };
  return {
    getState: () => state,
    start(): void {
      if (disposed || state.phase !== "pausing" || handle !== null) return;
      const ms = state.ms;
      handle = timers.setTimeout(() => {
        handle = null;
        if (disposed || state.phase !== "pausing") return;
        const reason = shouldYield();
        if (reason) set({ phase: "held", reason });
        else advance("timeout");
      }, ms);
    },
    hold(reason: PauseHoldReason): boolean {
      if (disposed || state.phase !== "pausing") return false;
      clear();
      set({ phase: "held", reason });
      return true;
    },
    resolve(): boolean {
      if (disposed || state.phase === "resolved") return false;
      advance("tap");
      return true;
    },
    dispose(): void { disposed = true; clear(); },
  };
}
export type AnswerPauseController = ReturnType<typeof createAnswerPauseController>;

const LONE_MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "AltGraph", "Fn"]);
export function pauseKeyAction(e: KeyboardEvent, root?: Parameters<typeof cardShortcutShouldIgnore>[1]): "skip" | "hold" | "ignore" {
  if (e.repeat || e.isComposing || e.keyCode === 229 || LONE_MODIFIERS.has(e.key)) return "ignore";
  const target = e.target as HTMLElement | null;
  const blocked = cardShortcutShouldIgnore(e, root) || isOpenMenuTarget(e) ||
    (!!target && typeof target.closest === "function" && !!target.closest("summary"));
  return isConfirmKey(e) && !blocked ? "skip" : "hold";
}
export const PAUSE_GUARD_SELECTOR = 'dialog[open], [role="dialog"][aria-modal="true"], details[open], main [role="alert"]';
export function pauseYieldAtFire(doc: { hidden?: boolean; visibilityState?: string; querySelector(s: string): unknown }): PauseHoldReason | null {
  if (doc.hidden || doc.visibilityState === "hidden") return "hidden";
  return doc.querySelector(PAUSE_GUARD_SELECTOR) ? "guard" : null;
}
