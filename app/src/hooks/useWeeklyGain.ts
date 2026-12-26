"use client";

import { useEffect, useState } from "react";
import type { CourseStateSummary } from "@/lib/courseState";
import { loadWeeklyGain } from "@/lib/weeklyGain";

const MAX_TIMEOUT_MS = 2_147_483_647;

export function useWeeklyGain(summary: CourseStateSummary | null): number | null {
  const [result, setResult] = useState<{ summary: CourseStateSummary; delta: number } | null>(null);

  useEffect(() => {
    if (!summary) {
      setResult(null);
      return;
    }

    let disposed = false;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancelTimer = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const arm = (nextChangeAt: number, delay: number) => {
      timer = setTimeout(() => {
        const remaining = nextChangeAt - Date.now();
        if (remaining > 0) arm(nextChangeAt, remaining);
        else void refresh();
      }, Math.min(Math.max(0, delay), MAX_TIMEOUT_MS));
    };
    const refresh = async () => {
      cancelTimer();
      const current = ++request;
      const gain = await loadWeeklyGain(summary).catch(() => null);
      if (disposed || current !== request) return;
      setResult(gain === null ? null : { summary, delta: gain.delta });
      if (gain && gain.nextChangeAt !== null) arm(gain.nextChangeAt, gain.nextChangeAt - Date.now());
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refresh();
    };

    void refresh();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      cancelTimer();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [summary]);

  return result !== null && result.summary === summary ? result.delta : null;
}
