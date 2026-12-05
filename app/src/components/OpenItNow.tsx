"use client";

import type { LanguageCode } from "@/lib/content";
import type { LakeUnlock } from "@/lib/lakeSchedule";
import { getStoredLearningMode, openStoredLearningModeUnlock } from "@/lib/learningChoices";


export const OPEN_IT_NOW = "Open it now";

/**
 * open one closed feature or pathway before its checkpoint. Only a
 * learner with a mode has the action (no record: today's gate, no button). It
 * writes the mode record's `opened` and nothing else: no event, no unlock, no
 * review; both access hooks hear the change and open the route in place.
 */
export function OpenItNow({ lang, unlock, className }: { lang: LanguageCode | null; unlock: LakeUnlock; className?: string }) {
  if (!lang || !getStoredLearningMode(lang)) return null;
  return (
    <button type="button" className={className} data-mode-open={unlock} onClick={() => openStoredLearningModeUnlock(lang, unlock)}>
      {OPEN_IT_NOW}
    </button>
  );
}
