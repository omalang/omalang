/**
 * Drag sideways to move the pathway scene. Pointer events on a `touch-action: pan-y`
 * surface: the browser keeps vertical scrolling and pinch zoom, and a
 * horizontal drag reaches us as pointer moves. A vertical start is left alone
 * (the browser cancels the pointer when it takes the pan). Screen edges stay
 * with the OS back gesture. Trackpads swipe with horizontal wheel deltas.
 */

export type SwipeDirection = -1 | 0 | 1;

export interface PathwaySwipeHandlers {
  /** A horizontal drag has begun (or is about to): neighbours should be ready. */
  prepare(): void;
  /** Offset of the scene in px; negative reveals the next pathway. */
  move(offset: number): void;
  /** Released: 1 goes to the next pathway, -1 to the previous, 0 springs back. */
  end(direction: SwipeDirection): void;
}

const AXIS_SLOP = 10;
/** Pinch-zoomed: sideways drags pan the zoomed page, never switch pathways. */
const zoomed = () => (typeof window !== "undefined" ? window.visualViewport?.scale ?? 1 : 1) > 1.01;
const EDGE = 20;
const WHEEL_IDLE_MS = 140;

/** Horizontal once the move is clearly more sideways than vertical. */
export function swipeAxis(dx: number, dy: number): "pending" | "horizontal" | "vertical" {
  if (Math.hypot(dx, dy) < AXIS_SLOP) return "pending";
  return Math.abs(dx) > Math.abs(dy) * 1.2 ? "horizontal" : "vertical";
}

/**
 * Commit past a third of the width, or on a quick flick in the drag's own
 * direction; otherwise spring back. `velocity` is px/ms, positive rightward.
 */
export function swipeDecision(offset: number, velocity: number, width: number): SwipeDirection {
  const w = Math.max(1, width);
  // 0.4 px/ms is about the fling speed of Android's pager.
  const flick = Math.abs(velocity) > 0.4 && Math.abs(offset) > 24 && Math.sign(velocity) === Math.sign(offset);
  if (Math.abs(offset) < w / 3 && !flick) return 0;
  return offset < 0 ? 1 : -1;
}

/**
 * Release speed in px/ms, positive rightward. Measured from the last sample
 * at least `horizon` ms before release, so a flick that slows just before the
 * finger lifts still counts, while a finger held still before lifting reads 0.
 */
export function releaseVelocity(
  samples: readonly { x: number; t: number }[],
  end: { x: number; t: number },
  horizon = 100
): number {
  let anchor = samples[0];
  for (const sample of samples) {
    if (end.t - sample.t >= horizon) anchor = sample;
    else break;
  }
  if (!anchor) return 0;
  return (end.x - anchor.x) / Math.max(1, end.t - anchor.t);
}

export function installPathwaySwipe(
  host: HTMLElement,
  width: () => number,
  handlers: PathwaySwipeHandlers
): () => void {
  let gesture: {
    id: number; x: number; y: number;
    axis: "pending" | "horizontal";
    samples: { x: number; t: number }[];
  } | null = null;
  let suppressClick = false;
  let wheel: { offset: number; timer: ReturnType<typeof setTimeout> } | null = null;

  const clampOffset = (offset: number) => Math.max(-width(), Math.min(width(), offset));

  const down = (event: PointerEvent) => {
    if (event.pointerType === "mouse" || !event.isPrimary || zoomed()) return;
    if (event.clientX < EDGE || event.clientX > window.innerWidth - EDGE) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, axis: "pending", samples: [{ x: event.clientX, t: event.timeStamp }] };
    handlers.prepare();
  };
  const move = (event: PointerEvent) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.x;
    if (gesture.axis === "pending") {
      const axis = swipeAxis(dx, event.clientY - gesture.y);
      if (axis === "pending") return;
      if (axis === "vertical") { gesture = null; return; }
      gesture.axis = "horizontal";
      try { host.setPointerCapture(event.pointerId); } catch { /* already released */ }
    }
    gesture.samples.push({ x: event.clientX, t: event.timeStamp });
    // Keep the last 300 ms of movement (and at least the latest two samples).
    while (gesture.samples.length > 2 && event.timeStamp - gesture.samples[1].t > 300) gesture.samples.shift();
    handlers.move(clampOffset(dx));
  };
  const up = (event: PointerEvent) => {
    const value = gesture;
    if (!value || event.pointerId !== value.id) return;
    gesture = null;
    if (value.axis !== "horizontal") return;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    const offset = clampOffset(event.clientX - value.x);
    const velocity = releaseVelocity(value.samples, { x: event.clientX, t: event.timeStamp });
    handlers.end(swipeDecision(offset, velocity, width()));
  };
  const cancel = (event: PointerEvent) => {
    const value = gesture;
    if (!value || event.pointerId !== value.id) return;
    gesture = null;
    if (value.axis === "horizontal") handlers.end(0);
  };
  // Once the drag is ours, the browser must not also run it as a (filtered)
  // sideways scroll: its fling would outlive the swipe and swallow the next
  // tap as "stop scrolling", so the first tap on a lesson after a swipe did
  // nothing. The old touch-event swipe cancelled touchmove for the same reason.
  const touchMove = (event: TouchEvent) => {
    if (gesture?.axis === "horizontal" && event.cancelable) event.preventDefault();
  };
  // A drag that ends over a lesson must not also open it.
  const click = (event: MouseEvent) => {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || zoomed() || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    event.preventDefault();
    if (!wheel) { handlers.prepare(); wheel = { offset: 0, timer: setTimeout(() => undefined, 0) }; }
    clearTimeout(wheel.timer);
    wheel.offset = clampOffset(wheel.offset - event.deltaX);
    handlers.move(wheel.offset);
    wheel.timer = setTimeout(() => {
      const offset = wheel?.offset ?? 0;
      wheel = null;
      handlers.end(Math.abs(offset) >= width() / 4 ? (offset < 0 ? 1 : -1) : 0);
    }, WHEEL_IDLE_MS);
  };

  // While zoomed, the surface also lets the browser pan sideways (CSS reads this).
  const syncZoom = () => host.toggleAttribute("data-zoomed", zoomed());
  syncZoom();
  window.visualViewport?.addEventListener("resize", syncZoom);
  host.addEventListener("pointerdown", down, { passive: true });
  host.addEventListener("pointermove", move, { passive: true });
  host.addEventListener("pointerup", up, { passive: true });
  host.addEventListener("pointercancel", cancel, { passive: true });
  host.addEventListener("touchmove", touchMove, { passive: false });
  host.addEventListener("click", click, true);
  host.addEventListener("wheel", onWheel, { passive: false });
  return () => {
    if (wheel) clearTimeout(wheel.timer);
    window.visualViewport?.removeEventListener("resize", syncZoom);
    host.removeEventListener("pointerdown", down);
    host.removeEventListener("pointermove", move);
    host.removeEventListener("pointerup", up);
    host.removeEventListener("pointercancel", cancel);
    host.removeEventListener("touchmove", touchMove);
    host.removeEventListener("click", click, true);
    host.removeEventListener("wheel", onWheel);
  };
}
