// src/hooks/useTrackInputModality.ts
"use client";
import { useLayoutEffect } from "react";
import { installInputModality } from "@/lib/inputModality";
/**
 * Tracks input from the exercise's first mount, before any answer is possible, in both looks.
 * The kill-switch look mounts AnswerFeedback only after the answer, so the pause hook is too late.
 * A layout effect runs before the browser can deliver the first input to the new step.
 */
export function useTrackInputModality(): void {
  useLayoutEffect(() => installInputModality(document), []);
}
