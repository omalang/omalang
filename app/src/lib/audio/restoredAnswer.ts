"use client";

import { useEffect } from "react";
import type { LessonMember } from "../content";

/**
 * Rule F for the classic look: an exercise whose answer came back with
 * a reload marks its word here; the lazy autoplay never plays a marked word.
 */
const restored = new Map<string, number>();

export function answerRestored(nid: string): boolean {
  return (restored.get(nid) ?? 0) > 0;
}

/** Marks a word restored until the returned release runs. */
export function markAnswerRestored(nid: string): () => void {
  restored.set(nid, (restored.get(nid) ?? 0) + 1);
  let released = false;
  return (): void => {
    if (released) return;
    released = true;
    const left = (restored.get(nid) ?? 1) - 1;
    if (left > 0) restored.set(nid, left);
    else restored.delete(nid);
  };
}

export function useRestoredAnswer(member: Pick<LessonMember, "nid">, value: boolean): void {
  useEffect(() => (value ? markAnswerRestored(member.nid) : undefined), [member.nid, value]);
}
