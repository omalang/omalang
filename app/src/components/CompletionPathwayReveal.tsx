"use client";

import { useEffect, useState } from "react";
import type { LanguageCode } from "@/lib/content";
import {
  evaluateCourseGatingState,
  useGatingOwnerMode,
  type CourseGatingState,
} from "@/lib/courseGatingState";
import { PathwayReveal } from "./PathwayReveal";

/**
 * The unlock reveal as the completion screen's last beat (option A). The
 * evaluation here is the one that records a new unlock; it shares its run
 * with the next-lesson pick, so the unlock is written once. Nothing renders
 * for an ungated tree or when no pathway is waiting to be revealed.
 */
export function CompletionPathwayReveal({ language }: { language: LanguageCode }) {
  const owner = useGatingOwnerMode();
  const [state, setState] = useState<CourseGatingState | null>(null);

  useEffect(() => {
    let cancelled = false;
    evaluateCourseGatingState(language, { owner })
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch(() => {
        // A failed evaluation hides the reveal; Home shows it next time.
      });
    return () => {
      cancelled = true;
    };
  }, [language, owner]);

  if (!state?.evaluation) return null;
  return <PathwayReveal variant="completion" language={language} state={state} index={state.index} />;
}
