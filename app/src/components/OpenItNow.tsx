"use client";

import type { LanguageCode } from "@/lib/content";
import type { LakeUnlock } from "@/lib/lakeSchedule";
import { getStoredLearningMode, openStoredLearningModeUnlock } from "@/lib/learningChoices";

export const OPEN_IT_NOW = "Open it now";

/**
 * Open one closed feature or pathway before its checkpoint. Only a
 * Self-directed learner has the action. It changes only the mode record's `opened`: no event, no unlock, no
 * review; both access hooks hear the change and open the route in place.
 */
export function OpenItNow({ lang, unlock, className, look }: {
  lang: LanguageCode | null;
  unlock: LakeUnlock;
  className?: string;
  /** The look's button form (data-look-action), where the page asks for one. */
  look?: "main" | "second";
}) {
  if (!lang || getStoredLearningMode(lang)?.mode !== "self_directed") return null;
  return (
    <button type="button" className={className} data-look-action={look} data-mode-open={unlock} onClick={() => openStoredLearningModeUnlock(lang, unlock)}>
      {OPEN_IT_NOW}
    </button>
  );
}
