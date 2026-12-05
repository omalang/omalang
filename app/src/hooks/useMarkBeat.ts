"use client";

import { useEffect, useState } from "react";
import { MARK_BEAT_MS, MARK_EASE_MS, MARK_EASE_VAR } from "@/lib/markBeat";

export function useMarkBeat<T>(
  value: T | null,
  options?: { skip?: boolean },
): {
  shown: T | null;
  pending: boolean;
  reduced: boolean;
  style: Record<string, string>;
} {
  const skip = options?.skip === true;
  const server = typeof window === "undefined";
  const [beat, setBeat] = useState<{
    value: T | null;
    skip: boolean;
    shown: T | null;
  }>(() => ({ value, skip, shown: value }));

  // Reset before commit so a changed answer never renders the previous mark.
  if (!Object.is(beat.value, value) || beat.skip !== skip) {
    setBeat({ value, skip, shown: server || skip ? value : null });
  }

  useEffect(() => {
    if (typeof window === "undefined" || value === null || skip) return;
    let cancelled = false;
    const timer = globalThis.setTimeout(() => {
      if (!cancelled) setBeat({ value, skip, shown: value });
    }, MARK_BEAT_MS);
    return () => {
      cancelled = true;
      globalThis.clearTimeout(timer);
    };
  }, [value, skip]);

  const [reduced, setReduced] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = (): void => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const shown =
    server || skip
      ? value
      : Object.is(beat.value, value) && beat.skip === skip
        ? beat.shown
        : null;

  return {
    shown,
    pending: value !== null && shown === null,
    reduced,
    style: { [MARK_EASE_VAR]: MARK_EASE_MS + "ms" },
  };
}
