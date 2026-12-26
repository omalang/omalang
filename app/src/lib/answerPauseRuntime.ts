import {
  createAnswerPauseController,
  pauseKeyAction,
  pauseYieldAtFire,
  type AnswerPauseState,
  type PauseHoldReason,
  type PauseTimers,
} from "./answerPause";
import { isConfirmKey, isUsageNoteTarget } from "./hotkeys";
import { MARK_INPUT_GUARD_MS } from "./markBeat";

type Target = Pick<EventTarget, "addEventListener" | "removeEventListener">;

export interface PauseEnv {
  win: Target;
  doc: Target & {
    hidden?: boolean;
    visibilityState?: string;
    body?: unknown;
    querySelector(selector: string): unknown;
  };
  requestFrame?: (fn: () => void) => unknown;
  cancelFrame?: (handle: unknown) => void;
  timers: PauseTimers;
  announce: (text: string) => void;
  mark: (name: "polku-pace-start" | "polku-pace-advance" | "polku-pace-hold", detail: object) => void;
  clearMarks: () => void;
}

export interface PauseView {
  phase: AnswerPauseState["phase"];
  reason?: PauseHoldReason;
  suppressed: boolean;
}

export interface AnswerPauseRun {
  resolve(): boolean;
  block(): void;
  dispose(): void;
}

let externalHolds = 0;
const externalHoldListeners = new Set<() => void>();

function pausesExternallyHeld(): boolean {
  return externalHolds > 0;
}

/**
 * One held state shared by every answer pause while a screen such as the rating guide stands over the card.
 * While held, no pause timer or listener acts; on release a timed pause starts again from its beginning.
 */
export function holdAnswerPauses(): () => void {
  externalHolds += 1;
  let released = false;
  for (const listener of [...externalHoldListeners]) listener();
  return (): void => {
    if (released) return;
    released = true;
    externalHolds = Math.max(0, externalHolds - 1);
    for (const listener of [...externalHoldListeners]) listener();
  };
}

function documentHidden(doc: { hidden?: boolean; visibilityState?: string }): boolean {
  return doc.hidden === true || doc.visibilityState === "hidden";
}

function sameView(left: PauseView | null, right: PauseView): boolean {
  return left !== null && left.phase === right.phase && left.reason === right.reason && left.suppressed === right.suppressed;
}

/** §4.3 steps 1–8, plus §4.7 `block()`. Quick mode only holds for usage notes or save errors. */
export function beginAnswerPause(opts: {
  env: PauseEnv;
  ms: number | null;
  mode: "pace" | "quick";
  announcement: string;
  settleMs?: number;
  typing?: boolean;
  inputGuardUntil?: number;
  isContinueTarget?: (target: EventTarget | null) => boolean;
  /** Fast and Very fast: a mouse wheel on the page holds like a touch. */
  wheelHold?: boolean;
  getOnAdvance: () => (source?: "tap" | "timeout") => void;
  onView: (view: PauseView) => void;
  focusContinue: () => void;
}): AnswerPauseRun {
  const {
    env,
    ms,
    mode,
    announcement,
    settleMs = 0,
    typing = false,
    inputGuardUntil = Date.now() + MARK_INPUT_GUARD_MS,
    isContinueTarget = (): boolean => false,
    wheelHold = false,
    getOnAdvance,
    onView,
    focusContinue,
  } = opts;
  env.clearMarks();

  let suppressed = false;
  let blocked = false;
  let disposedRun = false;
  let framePending = false;
  let frameHandle: unknown = null;
  let zeroPending = false;
  let zeroHandle: unknown = null;
  let settlePending = false;
  let settleHandle: unknown = null;
  let ignoredContinuePointer = false;
  let unbind = (): void => undefined;
  let lastView: PauseView | null = null;
  let externallyHeld = false;
  let advanced = false;

  const inputGuarded = (): boolean => Date.now() < inputGuardUntil;

  const publish = (view: PauseView): void => {
    if (sameView(lastView, view)) return;
    lastView = view;
    onView(view);
  };

  const viewFrom = (state: AnswerPauseState): PauseView => {
    if (blocked) return { phase: "held", reason: "guard", suppressed: false };
    if (state.phase === "held") {
      return { phase: "held", reason: state.reason, suppressed: mode === "quick" ? false : suppressed };
    }
    if (state.phase === "pausing") {
      return { phase: "pausing", suppressed: mode === "quick" ? false : suppressed };
    }
    return { phase: state.phase, suppressed: false };
  };

  const cancelScheduled = (): void => {
    if (settlePending) {
      settlePending = false;
      env.timers.clearTimeout(settleHandle);
    }
    if (framePending) {
      framePending = false;
      env.cancelFrame?.(frameHandle);
    }
    if (zeroPending) {
      zeroPending = false;
      env.timers.clearTimeout(zeroHandle);
    }
  };

  const noteOpen = () => env.doc.querySelector("dialog[data-usage-note][open]");
  const makeController = () => createAnswerPauseController({
    pauseMs: ms,
    timers: env.timers,
    shouldYield: (): PauseHoldReason | null =>
      mode === "pace" ? pauseYieldAtFire(env.doc) : noteOpen() ? "note" : null,
    onAdvance: (source: "tap" | "timeout"): void => {
      advanced = true;
      env.mark("polku-pace-advance", { source });
      getOnAdvance()(source);
    },
    onChange: (state: AnswerPauseState): void => {
      if (blocked || disposedRun) return;
      if (state.phase === "held") env.mark("polku-pace-hold", { reason: state.reason });
      publish(viewFrom(state));
    },
  });
  let controller = makeController();

  const publishHeld = (): void => {
    const next: PauseView = { phase: "held", reason: "guard", suppressed: false };
    if (sameView(lastView, next)) return;
    env.mark("polku-pace-hold", { reason: "guard" });
    publish(next);
  };

  const enterExternalHold = (): void => {
    cancelScheduled();
    controller.dispose();
    suppressed = false;
    ignoredContinuePointer = false;
    publishHeld();
  };

  const leaveExternalHold = (): void => {
    controller = makeController();
    suppressed = false;
    ignoredContinuePointer = false;
    if (blocked) {
      if (controller.getState().phase === "pausing") controller.hold("guard");
      publishHeld();
      return;
    }
    if (mode === "pace" && controller.getState().phase === "pausing") {
      if (documentHidden(env.doc)) controller.hold("hidden");
      else if (pauseYieldAtFire(env.doc)) controller.hold("guard");
    }
    const state = controller.getState();
    publish(viewFrom(state));
    if (state.phase === "pausing") {
      env.mark("polku-pace-start", { ms });
      controller.start();
    }
  };

  const syncExternalHold = (): void => {
    const held = pausesExternallyHeld();
    if (held === externallyHeld) return;
    externallyHeld = held;
    if (disposedRun || advanced) return;
    if (held) enterExternalHold();
    else leaveExternalHold();
  };

  const resolve = (): boolean => {
    if (disposedRun || externallyHeld || inputGuarded() || ignoredContinuePointer) return false;
    if (blocked) {
      // Already-resolved controllers ignore resolve; a blocked save must still retry.
      if (!controller.resolve()) {
        env.mark("polku-pace-advance", { source: "tap" });
        getOnAdvance()("tap");
      }
      return true;
    }
    return controller.resolve();
  };

  const pacing = mode === "pace" && controller.getState().phase === "pausing";
  if (pacing || typing) {
    let suppressing = false;
    const onPointerDown = (event: Event): void => {
      if (externallyHeld) return;
      ignoredContinuePointer = isContinueTarget(event.target) && inputGuarded();
      if (inputGuarded() || isContinueTarget(event.target)) return;
      if (controller.hold("pointer")) {
        suppressing = true;
        suppressed = true;
        if (!blocked) publish(viewFrom(controller.getState()));
      }
    };
    const onPointerUp = (): void => {
      if (externallyHeld || !suppressing) return;
      suppressing = false;
      suppressed = false;
      if (!blocked) publish(viewFrom(controller.getState()));
    };
    const onFocusIn = (event: Event): void => {
      if (externallyHeld || inputGuarded() || isContinueTarget(event.target)) return;
      const target = event.target as (Element & { matches?: (selector: string) => boolean }) | null;
      if (!target || target === env.doc.body) return;
      if (typeof target.matches === "function" && target.matches('[data-lk-prompt], main h2[tabindex="-1"]')) return;
      controller.hold("focus");
    };
    const onKeyDown = (event: Event): void => {
      if (externallyHeld) return;
      const key = event as KeyboardEvent;
      if (isUsageNoteTarget(key.target)) return;
      const onContinue = isContinueTarget(key.target);
      if (typing && (key.code === "Space" || key.key === " ")) {
        // Prevent the focused button's native keyup click, but preserve spaces in text fields.
        if (onContinue) key.preventDefault();
        return;
      }
      if (inputGuarded()) {
        if (isConfirmKey(key) && (onContinue || pauseKeyAction(key) === "skip")) {
          key.preventDefault();
        }
        return;
      }
      ignoredContinuePointer = false;
      if (!pacing) return;
      const action = pauseKeyAction(key);
      if (action === "skip") {
        if (resolve()) key.preventDefault();
      } else if (action === "hold") {
        // Native Continue activation is handled by its click without first holding the pause.
        if (onContinue && isConfirmKey(key)) return;
        controller.hold("key");
      }
    };
    const onVisibility = (): void => {
      if (!externallyHeld && env.doc.visibilityState === "hidden") controller.hold("hidden");
    };
    const onWheel = (): void => {
      if (externallyHeld || inputGuarded()) return;
      controller.hold("pointer");
    };

    if (pacing) {
      env.doc.addEventListener("pointerdown", onPointerDown, true);
      env.win.addEventListener("pointerup", onPointerUp, true);
      env.win.addEventListener("pointercancel", onPointerUp, true);
      env.doc.addEventListener("focusin", onFocusIn, true);
      env.doc.addEventListener("visibilitychange", onVisibility);
      if (wheelHold) env.win.addEventListener("wheel", onWheel, { capture: true, passive: true });
    }
    env.win.addEventListener("keydown", onKeyDown, true);
    unbind = (): void => {
      if (pacing) {
        env.doc.removeEventListener("pointerdown", onPointerDown, true);
        env.win.removeEventListener("pointerup", onPointerUp, true);
        env.win.removeEventListener("pointercancel", onPointerUp, true);
        env.doc.removeEventListener("focusin", onFocusIn, true);
        env.doc.removeEventListener("visibilitychange", onVisibility);
        if (wheelHold) env.win.removeEventListener("wheel", onWheel, true);
      }
      env.win.removeEventListener("keydown", onKeyDown, true);
    };
  }

  const noteEvents = ["pointerdown", "keydown", "click", "pointerup", "pointercancel", "keyup", "close"] as const;
  const onNoteEvent = (event: Event): void => {
    if (externallyHeld) return;
    if (event.type === "pointerdown" || event.type === "click" || event.type === "keydown") {
      if (isUsageNoteTarget(event.target) && (event.type !== "keydown" || isConfirmKey(event as KeyboardEvent))) {
        controller.hold("note");
      }
    } else if (event.type !== "keyup" || isConfirmKey(event as KeyboardEvent)) {
      const state = controller.getState();
      if (state.phase !== "held" || state.reason !== "note") return;
      // Let the release's native click open the dialog before checking whether to resume.
      env.timers.setTimeout(() => { if (!blocked && !noteOpen()) controller.resumeNote(); }, 0);
    }
  };
  if (mode === "quick" && ms !== null) {
    for (const event of noteEvents) env.win.addEventListener(event, onNoteEvent, true);
  }

  if (pacing) {
    if (documentHidden(env.doc)) controller.hold("hidden");
    else if (pauseYieldAtFire(env.doc)) controller.hold("guard");
  }

  externalHoldListeners.add(syncExternalHold);
  syncExternalHold();

  if (lastView === null) publish(viewFrom(controller.getState()));

  env.announce(announcement);

  const go = (): void => {
    if (disposedRun) return;
    const state = controller.getState();
    if (state.phase !== "pausing" && !(state.phase === "held" && state.reason === "note")) return;
    env.mark("polku-pace-start", { ms });
    controller.start();
  };

  if (!externallyHeld) {
    if (controller.getState().phase === "waiting") {
      focusContinue();
    } else if (mode === "pace" && settleMs > 0) {
      settlePending = true;
      settleHandle = env.timers.setTimeout((): void => {
        settlePending = false;
        go();
      }, settleMs);
    } else {
      const requestFrame = env.requestFrame;
      if (requestFrame) {
        framePending = true;
        frameHandle = requestFrame((): void => {
          framePending = false;
          if (disposedRun) return;
          zeroPending = true;
          zeroHandle = env.timers.setTimeout((): void => {
            zeroPending = false;
            go();
          }, 0);
        });
      } else {
        go();
      }
    }
  }

  return {
    resolve,
    block(): void {
      blocked = true;
      suppressed = false;
      if (externallyHeld) {
        publishHeld();
        return;
      }
      if (controller.getState().phase === "pausing") controller.hold("guard");
      const next: PauseView = { phase: "held", reason: "guard", suppressed: false };
      if (sameView(lastView, next)) return;
      env.mark("polku-pace-hold", { reason: "guard" });
      publish(next);
    },
    dispose(): void {
      if (disposedRun) return;
      disposedRun = true;
      externalHoldListeners.delete(syncExternalHold);
      cancelScheduled();
      unbind();
      for (const event of noteEvents) env.win.removeEventListener(event, onNoteEvent, true);
      controller.dispose();
    },
  };
}
