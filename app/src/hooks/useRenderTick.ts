"use client";
import { useEffect, useState } from "react";
/** Re-render every `everyMs` while `active` and the page is visible, for text computed from the clock at render.
 *  Reads no data. A hidden tab is re-rendered by its own refresh on return. */
export function useRenderTick(active: boolean, everyMs: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      setTick((value) => value + 1);
    }, everyMs);
    return () => window.clearInterval(timer);
  }, [active, everyMs]);
  return tick;
}
