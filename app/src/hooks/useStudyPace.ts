"use client";

import { useSyncExternalStore } from "react";
import { useStudyPaceOverride } from "@/components/Pace";
import { effectiveStudyPace, getStoredStudyPace, SERVER_STUDY_PACE, subscribeStudyPace, type StudyPace } from "@/lib/studyPace";

export function useStoredStudyPace(): StudyPace {
  return useSyncExternalStore(subscribeStudyPace, getStoredStudyPace, () => SERVER_STUDY_PACE);
}

export function useStudyPace(): StudyPace {
  const pinned = useStudyPaceOverride();
  const stored = useStoredStudyPace();
  return effectiveStudyPace(pinned ?? stored);
}
