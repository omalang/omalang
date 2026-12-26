import { pauseKeyAction, type AnswerPauseController } from "./answerPause";
type Target = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** §4.4. `onSuppress(true)` only for the pointer that turned pausing into held, until it lifts. */
export function bindAnswerPause({ win, doc, controller, onSuppress = () => undefined }: {
  win: Target; doc: Target & { visibilityState?: string; body?: unknown };
  controller: AnswerPauseController; onSuppress?: (suppressed: boolean) => void;
}): () => void {
  let suppressing = false;
  const onPointerDown = () => { if (controller.hold("pointer")) { suppressing = true; onSuppress(true); } };
  const onPointerUp = () => { if (suppressing) { suppressing = false; onSuppress(false); } };
  const onFocusIn = (event: Event) => {
    const t = event.target as (Element & { matches?: (s: string) => boolean }) | null;
    if (!t || t === doc.body) return;
    if (typeof t.matches === "function" && t.matches('[data-lk-prompt], main h2[tabindex="-1"]')) return;
    controller.hold("focus");
  };
  const onKeyDown = (event: Event) => {
    const action = pauseKeyAction(event as KeyboardEvent);
    if (action === "skip") { if (controller.resolve()) (event as KeyboardEvent).preventDefault(); }
    else if (action === "hold") controller.hold("key");
  };
  const onVisibility = () => { if (doc.visibilityState === "hidden") controller.hold("hidden"); };
  doc.addEventListener("pointerdown", onPointerDown, true);
  win.addEventListener("pointerup", onPointerUp, true);
  win.addEventListener("pointercancel", onPointerUp, true);
  doc.addEventListener("focusin", onFocusIn, true);
  win.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("visibilitychange", onVisibility);
  return () => {
    doc.removeEventListener("pointerdown", onPointerDown, true);
    win.removeEventListener("pointerup", onPointerUp, true);
    win.removeEventListener("pointercancel", onPointerUp, true);
    doc.removeEventListener("focusin", onFocusIn, true);
    win.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("visibilitychange", onVisibility);
  };
}
