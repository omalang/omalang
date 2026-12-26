"use client";

import { firstReviewCopy, nextReviewCopy } from "@/lib/alreadyKnownTiers";
import { createContext, useContext, useSyncExternalStore } from "react";
import {
  getStoredAlreadyKnownScheduling,
  subscribeAlreadyKnownScheduling,
} from "@/lib/settings";

/** True inside a review, where every card's word has been reviewed before. */
export const InReviewContext = createContext(false);

/** Use the same account-scoped setting as scheduling, including legacy values. */
export function KnownSchedulingHint() {
  const inReview = useContext(InReviewContext);
  const scheduling = useSyncExternalStore(
    subscribeAlreadyKnownScheduling,
    getStoredAlreadyKnownScheduling,
    // The server cannot know this learner's browser setting.
    () => null,
  );

  return (
    <span className="text-[11px] font-medium text-(--color-text-faint)">
      {(inReview ? nextReviewCopy : firstReviewCopy)(scheduling)}
    </span>
  );
}
