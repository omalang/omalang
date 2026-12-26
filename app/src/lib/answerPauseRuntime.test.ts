import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { beginAnswerPause, holdAnswerPauses, type AnswerPauseRun, type PauseEnv, type PauseView } from "./answerPauseRuntime";
import { PAUSE_GUARD_SELECTOR } from "./answerPause";
import { MARK_EASE_MS, MARK_INPUT_GUARD_MS } from "./markBeat";

type MarkName = "polku-pace-start" | "polku-pace-advance" | "polku-pace-hold";
interface MarkRecord { name: string; detail: object }
interface QueuedFrame { id: number; fn: () => void }
interface Registration { listener: EventListenerOrEventListenerObject; capture: boolean }

function captureOf(options: boolean | AddEventListenerOptions | EventListenerOptions | undefined): boolean {
  if (typeof options === "boolean") return options;
  return options?.capture === true;
}

function bareEvent(target: EventTarget | null = null): Event {
  if (typeof Event === "function") {
    const event = new Event("pointerdown");
    if (target !== null) Object.defineProperty(event, "target", { value: target });
    return event;
  }
  return { target } as Event;
}

function keyEvent(code: "Enter" | "Space", target: EventTarget | null = null): Event {
  if (typeof KeyboardEvent === "function") {
    const event = new KeyboardEvent("keydown", {
      key: code === "Space" ? " " : "Enter",
      code,
      bubbles: true,
      cancelable: true,
    });
    if (target !== null) Object.defineProperty(event, "target", { value: target });
    return event;
  }
  const event = {
    key: code === "Space" ? " " : "Enter",
    code,
    keyCode: code === "Space" ? 32 : 13,
    which: code === "Space" ? 32 : 13,
    repeat: false,
    isComposing: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    defaultPrevented: false,
    target,
    preventDefault(): void { event.defaultPrevented = true; },
    stopPropagation(): void { /* synthetic */ },
    getModifierState(_key: string): boolean { return false; },
    composedPath(): EventTarget[] { return []; },
  };
  return event as unknown as Event;
}

function enterEvent(): Event {
  return keyEvent("Enter");
}

interface Harness {
  env: PauseEnv;
  doc: PauseEnv["doc"];
  frames: QueuedFrame[];
  views: PauseView[];
  order: string[];
  marks: MarkRecord[];
  advance: Mock<() => void>;
  focus: Mock<() => void>;
  mark: ReturnType<typeof vi.fn<(name: MarkName, detail: object) => void>>;
  clearMarks: ReturnType<typeof vi.fn<() => void>>;
  setGuard: (value: unknown) => void;
  flushFrames: () => void;
  emit: (which: "win" | "doc", type: string, event: Event) => void;
  listenerCount: () => number;
  pendingCount: () => number;
  timeoutCalls: () => number;
}

function harness(): Harness {
  const winListeners = new Map<string, Registration[]>();
  const docListeners = new Map<string, Registration[]>();
  const frames: QueuedFrame[] = [];
  const views: PauseView[] = [];
  const order: string[] = [];
  const marks: MarkRecord[] = [];
  const pending = new Set<unknown>();
  let frameId = 0;
  let guard: unknown = null;
  let timeouts = 0;
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout as (handle: unknown) => void;

  const addListener = (store: Map<string, Registration[]>, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void => {
    if (listener === null) return;
    const list = store.get(type) ?? [];
    list.push({ listener, capture: captureOf(options) });
    store.set(type, list);
    order.push("listen");
  };
  const removeListener = (store: Map<string, Registration[]>, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void => {
    if (listener === null) return;
    const list = store.get(type);
    if (!list) return;
    const capture = captureOf(options);
    const index = list.findIndex((reg) => reg.listener === listener && reg.capture === capture);
    if (index >= 0) list.splice(index, 1);
  };
  const emit = (which: "win" | "doc", type: string, event: Event): void => {
    const list = (which === "win" ? winListeners : docListeners).get(type);
    if (!list) return;
    for (const reg of [...list]) {
      const listener = reg.listener;
      if (typeof listener === "function") listener(event);
      else listener.handleEvent(event);
    }
  };

  const doc: PauseEnv["doc"] = {
    hidden: false,
    visibilityState: "visible",
    body: {},
    querySelector(selector: string): unknown {
      return selector === PAUSE_GUARD_SELECTOR ? guard : null;
    },
    addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
      addListener(docListeners, type, listener, options);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
      removeListener(docListeners, type, listener, options);
    },
  };
  const win: PauseEnv["win"] = {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
      addListener(winListeners, type, listener, options);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
      removeListener(winListeners, type, listener, options);
    },
  };
  const advance = vi.fn((): void => undefined);
  const focus = vi.fn((): void => undefined);
  const mark = vi.fn((name: MarkName, detail: object): void => {
    marks.push({ name, detail });
    order.push(`mark:${name}`);
  });
  const clearMarks = vi.fn((): void => {
    marks.length = 0;
    order.push("clearMarks");
  });
  const announce = vi.fn((text: string): void => {
    order.push("announce");
    void text;
  });
  const env: PauseEnv = {
    win,
    doc,
    requestFrame(fn: () => void): unknown {
      frameId += 1;
      frames.push({ id: frameId, fn });
      return frameId;
    },
    cancelFrame(handle: unknown): void {
      const index = frames.findIndex((frame) => frame.id === handle);
      if (index >= 0) frames.splice(index, 1);
    },
    timers: {
      setTimeout(fn: () => void, delay: number): unknown {
        timeouts += 1;
        let handle: unknown = null;
        handle = nativeSetTimeout(() => {
          pending.delete(handle);
          fn();
        }, delay);
        pending.add(handle);
        return handle;
      },
      clearTimeout(handle: unknown): void {
        nativeClearTimeout(handle);
        pending.delete(handle);
      },
    },
    announce,
    mark,
    clearMarks,
  };

  return {
    env,
    doc,
    frames,
    views,
    order,
    marks,
    advance,
    focus,
    mark,
    clearMarks,
    setGuard(value: unknown): void { guard = value; },
    flushFrames(): void {
      const pendingFrames = frames.splice(0, frames.length);
      for (const frame of pendingFrames) frame.fn();
    },
    emit,
    listenerCount(): number {
      let total = 0;
      for (const list of winListeners.values()) total += list.length;
      for (const list of docListeners.values()) total += list.length;
      return total;
    },
    pendingCount(): number { return pending.size; },
    timeoutCalls(): number { return timeouts; },
  };
}

function open(h: Harness, opts?: {
  ms?: number | null;
  mode?: "pace" | "quick";
  announcement?: string;
  settleMs?: number;
  typing?: boolean;
  inputGuardUntil?: number;
  isContinueTarget?: (target: EventTarget | null) => boolean;
  wheelHold?: boolean;
  getOnAdvance?: () => () => void;
}): AnswerPauseRun {
  return beginAnswerPause({
    env: h.env,
    ms: opts?.ms === undefined ? 1000 : opts.ms,
    mode: opts?.mode ?? "pace",
    announcement: opts?.announcement ?? "Answer",
    settleMs: opts?.settleMs,
    typing: opts?.typing,
    inputGuardUntil: opts?.inputGuardUntil,
    isContinueTarget: opts?.isContinueTarget,
    wheelHold: opts?.wheelHold,
    getOnAdvance: opts?.getOnAdvance ?? ((): (() => void) => (): void => { h.advance(); }),
    onView(view: PauseView): void { h.views.push(view); },
    focusContinue(): void {
      h.order.push("focus");
      h.focus();
    },
  });
}

describe("beginAnswerPause", () => {
  beforeEach((): void => { vi.useFakeTimers(); });
  afterEach((): void => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("waits: announces, focuses Continue, binds nothing, marks nothing", () => {
    const h = harness();
    open(h, { ms: null, announcement: "Said aloud" });
    expect(h.order).toEqual(["clearMarks", "announce", "focus"]);
    expect(h.env.announce).toHaveBeenCalledWith("Said aloud");
    expect(h.focus).toHaveBeenCalledTimes(1);
    expect(h.listenerCount()).toBe(0);
    expect(h.mark).not.toHaveBeenCalled();
    expect(h.frames).toHaveLength(0);
    expect(h.timeoutCalls()).toBe(0);
    expect(h.views[0]).toEqual({ phase: "waiting", suppressed: false });
  });

  it("pacing without settling: binds, announces, then starts at the frame with a start mark", () => {
    const h = harness();
    open(h, { ms: 1000, announcement: "The answer" });
    expect(h.listenerCount()).toBe(6);
    expect(h.order[0]).toBe("clearMarks");
    expect(h.order.indexOf("listen")).toBeGreaterThan(0);
    expect(h.order.indexOf("listen")).toBeLessThan(h.order.indexOf("announce"));
    expect(h.order.at(-1)).toBe("announce");
    expect(h.env.announce).toHaveBeenCalledWith("The answer");
    expect(h.focus).not.toHaveBeenCalled();
    expect(h.views[0]).toEqual({ phase: "pausing", suppressed: false });
    expect(h.mark).not.toHaveBeenCalled();
    h.flushFrames();
    vi.advanceTimersByTime(0);
    expect(h.order.at(-1)).toBe("mark:polku-pace-start");
    expect(h.mark).toHaveBeenCalledWith("polku-pace-start", { ms: 1000 });
    expect(h.pendingCount()).toBe(1);
    expect(h.advance).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.mark).toHaveBeenCalledWith("polku-pace-advance", { source: "timeout" });
    expect(h.views.at(-1)).toEqual({ phase: "resolved", suppressed: false });
    expect(h.pendingCount()).toBe(0);
  });

  it("settling delays both the start mark and the full Pace dwell", () => {
    const h = harness();
    open(h, { ms: 500, settleMs: MARK_EASE_MS });
    expect(h.frames).toHaveLength(0);
    expect(h.views[0]).toEqual({ phase: "pausing", suppressed: false });
    vi.advanceTimersByTime(MARK_EASE_MS - 1);
    expect(h.mark).not.toHaveBeenCalled();
    expect(h.advance).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.mark.mock.calls).toEqual([["polku-pace-start", { ms: 500 }]]);
    vi.advanceTimersByTime(499);
    expect(h.advance).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.pendingCount()).toBe(0);
  });

  it("disposing during settling cancels its timer and leaves no start mark or advance", () => {
    const h = harness();
    const run = open(h, { ms: 500, settleMs: MARK_EASE_MS });
    vi.advanceTimersByTime(MARK_EASE_MS - 1);
    run.dispose();
    expect(h.pendingCount()).toBe(0);
    expect(h.listenerCount()).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(h.mark).not.toHaveBeenCalled();
    expect(h.advance).not.toHaveBeenCalled();
  });

  it.each(["Enter", "Space"] as const)("ignores %s and pointer holds at 249 ms, and permits the key at 250 ms", (code: "Enter" | "Space") => {
    const h = harness();
    open(h, { ms: 1000 });
    h.flushFrames();
    vi.advanceTimersByTime(249);
    h.emit("doc", "pointerdown", bareEvent());
    h.emit("win", "keydown", keyEvent(code));
    expect(h.views.at(-1)).toEqual({ phase: "pausing", suppressed: false });
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.mark.mock.calls).toEqual([["polku-pace-start", { ms: 1000 }]]);
    vi.advanceTimersByTime(1);
    h.emit("win", "keydown", keyEvent(code));
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.views.at(-1)).toEqual({ phase: "resolved", suppressed: false });
    expect(h.pendingCount()).toBe(0);
  });

  it.each([
    { mode: "pace", ms: 1000 },
    { mode: "pace", ms: null },
    { mode: "quick", ms: null },
  ] as const)("Continue is guarded at 249 ms and usable at 250 ms in $mode with $ms", (row: {
    mode: "pace" | "quick";
    ms: number | null;
  }) => {
    const h = harness();
    const run = open(h, row);
    h.flushFrames();
    vi.advanceTimersByTime(249);
    expect(run.resolve()).toBe(false);
    expect(h.advance).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run.resolve()).toBe(true);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.mark).toHaveBeenCalledWith("polku-pace-advance", { source: "tap" });
  });

  it("pointer Continue during a pause neither holds nor suppresses and resolves at once", () => {
    const h = harness();
    const target: EventTarget = {
      addEventListener(): void { /* synthetic button */ },
      removeEventListener(): void { /* synthetic button */ },
      dispatchEvent(): boolean { return true; },
    };
    const run = open(h, {
      ms: 1000,
      isContinueTarget: (candidate: EventTarget | null): boolean => candidate === target,
    });
    h.flushFrames();
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS);
    h.emit("doc", "pointerdown", bareEvent(target));
    h.emit("doc", "focusin", bareEvent(target));
    expect(h.views.at(-1)).toEqual({ phase: "pausing", suppressed: false });
    h.emit("win", "pointerup", bareEvent(target));
    expect(run.resolve()).toBe(true);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.mark.mock.calls).toEqual([
      ["polku-pace-start", { ms: 1000 }],
      ["polku-pace-advance", { source: "tap" }],
    ]);
    vi.advanceTimersByTime(1000);
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it("a Continue pointer begun during the guard cannot dismiss feedback when released after it", () => {
    const h = harness();
    const target: EventTarget = {
      addEventListener(): void { /* synthetic button */ },
      removeEventListener(): void { /* synthetic button */ },
      dispatchEvent(): boolean { return true; },
    };
    const run = open(h, {
      isContinueTarget: (candidate: EventTarget | null): boolean => candidate === target,
    });
    h.flushFrames();
    vi.advanceTimersByTime(249);
    h.emit("doc", "pointerdown", bareEvent(target));
    vi.advanceTimersByTime(1);
    h.emit("win", "pointerup", bareEvent(target));
    expect(run.resolve()).toBe(false);
    expect(h.advance).not.toHaveBeenCalled();
    h.emit("doc", "pointerdown", bareEvent(target));
    h.emit("win", "pointerup", bareEvent(target));
    expect(run.resolve()).toBe(true);
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it("Continue can resolve during settling after the guard without starting a clock later", () => {
    const h = harness();
    const run = open(h, { ms: 500, settleMs: 400 });
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS);
    expect(run.resolve()).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.mark.mock.calls).toEqual([["polku-pace-advance", { source: "tap" }]]);
    expect(h.pendingCount()).toBe(0);
  });

  it("typing ignores Space throughout the pause but Enter still resolves after the guard", () => {
    const h = harness();
    open(h, { ms: 1000, typing: true });
    h.flushFrames();
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS);
    h.emit("win", "keydown", keyEvent("Space"));
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.views.at(-1)).toEqual({ phase: "pausing", suppressed: false });
    h.emit("win", "keydown", keyEvent("Enter"));
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it.each([1000, null])("typing prevents native Space activation on Continue with a %s pause", (ms: number | null) => {
    const h = harness();
    const target: EventTarget = {
      addEventListener(): void { /* synthetic button */ },
      removeEventListener(): void { /* synthetic button */ },
      dispatchEvent(): boolean { return true; },
    };
    const run = open(h, {
      ms,
      typing: true,
      isContinueTarget: (candidate: EventTarget | null): boolean => candidate === target,
    });
    h.flushFrames();
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS);
    const space = keyEvent("Space", target);
    h.emit("win", "keydown", space);
    expect(space.defaultPrevented).toBe(true);
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.views.at(-1)?.phase).toBe(ms === null ? "waiting" : "pausing");
    expect(run.resolve()).toBe(true);
    expect(h.advance).toHaveBeenCalledTimes(1);
    run.dispose();
    expect(h.listenerCount()).toBe(0);
  });

  it("typing spaces in a text field keep their native behavior without holding or resolving", () => {
    const h = harness();
    const target = {
      tagName: "INPUT",
      addEventListener(): void { /* synthetic input */ },
      removeEventListener(): void { /* synthetic input */ },
      dispatchEvent(): boolean { return true; },
      closest(_selector: string): null { return null; },
    };
    open(h, { typing: true });
    h.flushFrames();
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS);
    const space = keyEvent("Space", target);
    h.emit("win", "keydown", space);
    expect(space.defaultPrevented).toBe(false);
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.views.at(-1)).toEqual({ phase: "pausing", suppressed: false });
  });

  it("hidden before the frame: holds at once, never starts, no start mark, and a later visible + frame does not start it", () => {
    const h = harness();
    h.doc.hidden = true;
    h.doc.visibilityState = "hidden";
    open(h, { ms: 800 });
    expect(h.views[0]).toEqual({ phase: "held", reason: "hidden", suppressed: false });
    expect(h.mark.mock.calls).toEqual([["polku-pace-hold", { reason: "hidden" }]]);
    h.doc.hidden = false;
    h.doc.visibilityState = "visible";
    h.flushFrames();
    vi.advanceTimersByTime(10_000);
    expect(h.mark.mock.calls).toEqual([["polku-pace-hold", { reason: "hidden" }]]);
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.pendingCount()).toBe(0);
  });

  it("held before settling: no start mark", () => {
    const h = harness();
    open(h, { ms: 800, settleMs: 400 });
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS);
    h.emit("doc", "pointerdown", bareEvent());
    vi.advanceTimersByTime(1000);
    expect(h.mark.mock.calls).toEqual([["polku-pace-hold", { reason: "pointer" }]]);
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.views.at(-1)).toMatchObject({ phase: "held", reason: "pointer" });
  });

  it("disposed before the frame: the frame callback does nothing and no timer exists", () => {
    const h = harness();
    const run = open(h, { ms: 400 });
    expect(h.frames).toHaveLength(1);
    const stale = h.frames[0]?.fn;
    run.dispose();
    expect(h.frames).toHaveLength(0);
    expect(h.listenerCount()).toBe(0);
    if (stale) stale();
    h.flushFrames();
    vi.advanceTimersByTime(10_000);
    expect(h.timeoutCalls()).toBe(0);
    expect(h.pendingCount()).toBe(0);
    expect(h.mark).not.toHaveBeenCalled();
    expect(h.advance).not.toHaveBeenCalled();
  });

  it("dispose then begin again (StrictMode): exactly one live timer and one advance", () => {
    const h = harness();
    const advances = vi.fn();
    const first = open(h, { ms: 400, getOnAdvance: () => advances });
    const stale = h.frames[0]?.fn;
    expect(h.listenerCount()).toBe(6);
    first.dispose();
    expect(h.listenerCount()).toBe(0);
    expect(h.pendingCount()).toBe(0);
    open(h, { ms: 400, getOnAdvance: () => advances });
    if (stale) stale();
    expect(h.pendingCount()).toBe(0);
    expect(h.listenerCount()).toBe(6);
    h.flushFrames();
    vi.advanceTimersByTime(0);
    expect(h.pendingCount()).toBe(1);
    vi.advanceTimersByTime(400);
    expect(advances).toHaveBeenCalledTimes(1);
    expect(h.pendingCount()).toBe(0);
  });

  it("the latest onAdvance is called", () => {
    const h = harness();
    const first = vi.fn();
    const second = vi.fn();
    let current: () => void = first;
    open(h, { ms: 300, getOnAdvance: () => current });
    h.flushFrames();
    vi.advanceTimersByTime(0);
    current = second;
    vi.advanceTimersByTime(300);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("block while pausing: held/guard, Continue view, guarded resolve then one advance", () => {
    const h = harness();
    const run = open(h, { ms: 500 });
    h.flushFrames();
    vi.advanceTimersByTime(0);
    expect(h.views.at(-1)).toEqual({ phase: "pausing", suppressed: false });
    expect(h.pendingCount()).toBe(1);
    run.block();
    expect(h.views.at(-1)).toEqual({ phase: "held", reason: "guard", suppressed: false });
    expect(h.pendingCount()).toBe(0);
    expect(h.focus).not.toHaveBeenCalled();
    vi.advanceTimersByTime(249);
    expect(run.resolve()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(run.resolve()).toBe(true);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.views.at(-1)).toEqual({ phase: "held", reason: "guard", suppressed: false });
    expect(h.mark.mock.calls).toEqual([
      ["polku-pace-start", { ms: 500 }],
      ["polku-pace-hold", { reason: "guard" }],
      ["polku-pace-advance", { source: "tap" }],
    ]);
  });

  it("block after resolve: the view turns held/guard with a hold mark, and each resolve calls the latest onAdvance again", () => {
    const h = harness();
    const first = vi.fn();
    const second = vi.fn();
    let current: () => void = first;
    const run = open(h, { ms: 200, getOnAdvance: () => current });
    h.flushFrames();
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(200);
    expect(first).toHaveBeenCalledTimes(1);
    run.block();
    expect(h.views.at(-1)).toEqual({ phase: "held", reason: "guard", suppressed: false });
    current = second;
    vi.advanceTimersByTime(50);
    expect(run.resolve()).toBe(true);
    expect(run.resolve()).toBe(true);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    expect(h.views.at(-1)).toEqual({ phase: "held", reason: "guard", suppressed: false });
    expect(h.mark.mock.calls).toEqual([
      ["polku-pace-start", { ms: 200 }],
      ["polku-pace-advance", { source: "timeout" }],
      ["polku-pace-hold", { reason: "guard" }],
      ["polku-pace-advance", { source: "tap" }],
      ["polku-pace-advance", { source: "tap" }],
    ]);
  });

  it("the first pointer after the guard suppresses until pointerup; a second pointer on held does not", () => {
    const h = harness();
    open(h, { ms: 1000 });
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS);
    h.emit("doc", "pointerdown", bareEvent());
    expect(h.views.at(-1)).toEqual({ phase: "held", reason: "pointer", suppressed: true });
    h.emit("win", "pointerup", bareEvent());
    expect(h.views.at(-1)).toEqual({ phase: "held", reason: "pointer", suppressed: false });
    const afterLift = h.views.length;
    h.emit("doc", "pointerdown", bareEvent());
    expect(h.views.slice(afterLift).some((view) => view.suppressed)).toBe(false);
    expect(h.views.at(-1)).toEqual({ phase: "held", reason: "pointer", suppressed: false });
    expect(h.mark.mock.calls).toEqual([["polku-pace-hold", { reason: "pointer" }]]);
  });

  it("timer vs Enter in the same tick, both orders: exactly one onAdvance", () => {
    const runOrder = (order: "timer-first" | "enter-first"): void => {
      const h = harness();
      const ms = 500;
      open(h, { ms });
      const press = (): void => { h.emit("win", "keydown", enterEvent()); };
      if (order === "enter-first") setTimeout(press, ms);
      h.flushFrames();
      vi.advanceTimersByTime(0);
      if (order === "timer-first") setTimeout(press, ms);
      vi.advanceTimersByTime(ms);
      expect(h.advance).toHaveBeenCalledTimes(1);
      const source = order === "timer-first" ? "timeout" : "tap";
      expect(h.mark.mock.calls.filter((call) => call[0] === "polku-pace-advance")).toEqual([
        ["polku-pace-advance", { source }],
      ]);
      vi.clearAllTimers();
    };
    runOrder("timer-first");
    runOrder("enter-first");
  });

  it("holds Quick review while the usage-note dialog is open", () => {
    const h = harness();
    h.doc.querySelector = (selector) => selector === "dialog[data-usage-note][open]" ? {} : null;
    const run = open(h, { ms: 250, mode: "quick" });
    h.flushFrames();
    vi.advanceTimersByTime(250);
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.views.at(-1)).toEqual({ phase: "held", reason: "note", suppressed: false });
    expect(run.resolve()).toBe(true);
    expect(h.advance).toHaveBeenCalledOnce();
  });

  it("quick mode: non-note input and hidden visibility leave the 250 ms dwell alone", () => {
    const h = harness();
    h.doc.hidden = true;
    h.doc.visibilityState = "hidden";
    h.setGuard({ open: true });
    open(h, { ms: 250, mode: "quick", announcement: "Quick", settleMs: MARK_EASE_MS });
    expect(h.env.announce).toHaveBeenCalledWith("Quick");
    expect(h.focus).not.toHaveBeenCalled();
    h.emit("doc", "pointerdown", bareEvent());
    h.emit("win", "pointerup", bareEvent());
    h.emit("win", "keydown", enterEvent());
    expect(h.views.some((view) => view.phase === "held" || view.suppressed)).toBe(false);
    expect(h.views[0]).toEqual({ phase: "pausing", suppressed: false });
    h.flushFrames();
    vi.advanceTimersByTime(0);
    expect(h.mark).toHaveBeenCalledWith("polku-pace-start", { ms: 250 });
    vi.advanceTimersByTime(249);
    expect(h.advance).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.mark.mock.calls).toEqual([
      ["polku-pace-start", { ms: 250 }],
      ["polku-pace-advance", { source: "timeout" }],
    ]);
    expect(h.views.every((view) => view.suppressed === false)).toBe(true);
  });

  it("the guard at begin holds", () => {
    const h = harness();
    h.setGuard({ id: "dialog" });
    open(h, { ms: 700 });
    expect(h.views[0]).toEqual({ phase: "held", reason: "guard", suppressed: false });
    h.flushFrames();
    vi.advanceTimersByTime(10_000);
    expect(h.mark.mock.calls).toEqual([["polku-pace-hold", { reason: "guard" }]]);
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.pendingCount()).toBe(0);
  });

  it("wheel holds only when wheelHold is set; without it the timer still goes on", () => {
    const h = harness();
    const run = open(h, { ms: 1000, wheelHold: true });
    expect(h.listenerCount()).toBe(7);
    h.flushFrames();
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS);
    h.emit("win", "wheel", bareEvent());
    expect(h.views.at(-1)).toEqual({ phase: "held", reason: "pointer", suppressed: false });
    vi.advanceTimersByTime(10_000);
    expect(h.advance).not.toHaveBeenCalled();
    expect(run.resolve()).toBe(true);
    expect(h.advance).toHaveBeenCalledTimes(1);
    run.dispose();
    expect(h.listenerCount()).toBe(0);

    const plain = harness();
    open(plain, { ms: 1000 });
    expect(plain.listenerCount()).toBe(6);
    plain.flushFrames();
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS);
    plain.emit("win", "wheel", bareEvent());
    expect(plain.views.at(-1)).toEqual({ phase: "pausing", suppressed: false });
    vi.advanceTimersByTime(1000);
    expect(plain.advance).toHaveBeenCalledTimes(1);
  });

  it("with wheelHold a wheel over the Continue target holds after the guard; without wheelHold nothing changes", () => {
    const target: EventTarget = {
      addEventListener(): void { /* synthetic button */ },
      removeEventListener(): void { /* synthetic button */ },
      dispatchEvent(): boolean { return true; },
    };
    const h = harness();
    const run = open(h, {
      ms: 1000,
      wheelHold: true,
      isContinueTarget: (candidate: EventTarget | null): boolean => candidate === target,
    });
    h.flushFrames();
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS - 1);
    h.emit("win", "wheel", bareEvent(target));
    expect(h.views.at(-1)).toEqual({ phase: "pausing", suppressed: false });
    vi.advanceTimersByTime(1);
    h.emit("win", "wheel", bareEvent(target));
    expect(h.views.at(-1)).toEqual({ phase: "held", reason: "pointer", suppressed: false });
    vi.advanceTimersByTime(10_000);
    expect(h.advance).not.toHaveBeenCalled();
    expect(run.resolve()).toBe(true);
    expect(h.advance).toHaveBeenCalledTimes(1);
    run.dispose();
    expect(h.listenerCount()).toBe(0);

    const plain = harness();
    const plainRun = open(plain, {
      ms: 1000,
      isContinueTarget: (candidate: EventTarget | null): boolean => candidate === target,
    });
    expect(plain.listenerCount()).toBe(6);
    plain.flushFrames();
    vi.advanceTimersByTime(MARK_INPUT_GUARD_MS);
    plain.emit("win", "wheel", bareEvent(target));
    expect(plain.views.at(-1)).toEqual({ phase: "pausing", suppressed: false });
    vi.advanceTimersByTime(1000);
    expect(plain.advance).toHaveBeenCalledTimes(1);
    plainRun.dispose();
  });

  it("marks are cleared first, so a hold mark written before the frame survives", () => {
    const h = harness();
    h.marks.push({ name: "polku-pace-start", detail: { ms: 5 } });
    h.doc.hidden = true;
    h.doc.visibilityState = "hidden";
    open(h, { ms: 640 });
    expect(h.marks).toEqual([{ name: "polku-pace-hold", detail: { reason: "hidden" } }]);
    expect(h.clearMarks.mock.invocationCallOrder[0]).toBeLessThan(h.mark.mock.invocationCallOrder[0]);
    h.flushFrames();
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(640);
    expect(h.marks).toEqual([{ name: "polku-pace-hold", detail: { reason: "hidden" } }]);
    expect(h.clearMarks).toHaveBeenCalledTimes(1);
    expect(h.mark).toHaveBeenCalledTimes(1);
  });

  it("holds a timed pause, ignores keys and resolve, and starts again from its beginning on release", () => {
    const h = harness();
    let release: (() => void) | null = null;
    try {
      const run = open(h, { ms: 1000 });
      h.flushFrames();
      vi.advanceTimersByTime(0);
      vi.advanceTimersByTime(350);
      expect(h.pendingCount()).toBe(1);
      release = holdAnswerPauses();
      expect(h.views.at(-1)).toEqual({ phase: "held", reason: "guard", suppressed: false });
      expect(h.pendingCount()).toBe(0);
      vi.advanceTimersByTime(3200);
      expect(h.advance).not.toHaveBeenCalled();
      const enter = enterEvent();
      h.emit("win", "keydown", enter);
      expect(enter.defaultPrevented).toBe(false);
      expect(run.resolve()).toBe(false);
      expect(h.advance).not.toHaveBeenCalled();
      expect(h.views.at(-1)).toEqual({ phase: "held", reason: "guard", suppressed: false });
      release();
      release = null;
      expect(h.views.at(-1)).toEqual({ phase: "pausing", suppressed: false });
      expect(h.pendingCount()).toBe(1);
      vi.advanceTimersByTime(999);
      expect(h.advance).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(h.advance).toHaveBeenCalledTimes(1);
      expect(h.mark.mock.calls).toEqual([
        ["polku-pace-start", { ms: 1000 }],
        ["polku-pace-hold", { reason: "guard" }],
        ["polku-pace-start", { ms: 1000 }],
        ["polku-pace-advance", { source: "timeout" }],
      ]);
    } finally {
      release?.();
    }
  });

  it("holds before settling and gives a fresh full time on release", () => {
    const h = harness();
    let release: (() => void) | null = null;
    try {
      open(h, { ms: 500, settleMs: 400 });
      vi.advanceTimersByTime(100);
      release = holdAnswerPauses();
      expect(h.pendingCount()).toBe(0);
      expect(h.mark.mock.calls).toEqual([["polku-pace-hold", { reason: "guard" }]]);
      expect(h.views.at(-1)).toEqual({ phase: "held", reason: "guard", suppressed: false });
      vi.advanceTimersByTime(1000);
      expect(h.mark).toHaveBeenCalledTimes(1);
      expect(h.advance).not.toHaveBeenCalled();
      release();
      release = null;
      expect(h.mark.mock.calls).toEqual([
        ["polku-pace-hold", { reason: "guard" }],
        ["polku-pace-start", { ms: 500 }],
      ]);
      expect(h.views.at(-1)).toEqual({ phase: "pausing", suppressed: false });
      vi.advanceTimersByTime(499);
      expect(h.advance).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(h.advance).toHaveBeenCalledTimes(1);
    } finally {
      release?.();
    }
  });

  it("a waiting pause held during the guide returns to waiting on release without taking focus again", () => {
    const h = harness();
    let release: (() => void) | null = null;
    try {
      open(h, { ms: null });
      expect(h.focus).toHaveBeenCalledTimes(1);
      release = holdAnswerPauses();
      expect(h.views.at(-1)).toEqual({ phase: "held", reason: "guard", suppressed: false });
      release();
      release = null;
      expect(h.views.at(-1)).toEqual({ phase: "waiting", suppressed: false });
      expect(h.focus).toHaveBeenCalledTimes(1);
      expect(h.mark).toHaveBeenCalledTimes(1);
    } finally {
      release?.();
    }
  });

});
