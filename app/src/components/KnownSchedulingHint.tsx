"use client";

import { useSyncExternalStore } from "react";
import {
  getStoredAlreadyKnownScheduling,
  subscribeAlreadyKnownScheduling,
} from "@/lib/settings";

/** Use the same account-scoped setting as scheduling, including legacy values. */
export function KnownSchedulingHint() {
  const scheduling = useSyncExternalStore(
    subscribeAlreadyKnownScheduling,
    getStoredAlreadyKnownScheduling,
    // The server cannot know this learner's browser setting.
    () => null,
  );

  return (
    <span className="text-[11px] font-medium text-(--color-text-faint)">
      {scheduling === null
        ? "Uses your Already-known scheduling setting"
        : scheduling === "never"
          ? "First review in about 10 years"
          : `First review in about ${scheduling} days`}
    </span>
  );
}
