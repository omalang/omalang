"use client";

import { useEffect, useMemo, useState } from "react";
import type { LanguageCode } from "@/lib/content";
import { getStoredLearnCount, loadIndex } from "@/lib/content";
import { loadCourseStateSummary } from "@/lib/courseState";
import { loadPathwayPreview } from "@/lib/pathwayPreview";
import {
  evaluateCourseGatingState,
  gatingPathwayLabels,
  useGatingOwnerMode,
} from "@/lib/courseGatingState";
import {
  dailyPathwayCandidates,
  mintDailySelectionSeed,
  readDailyLessonSelection,
  resolveGatedDailyLessonSelection,
  writeDailyLessonSelection,
} from "@/lib/dailyLessonSelection";
import {
  dailyCompletionChoice,
  type DailyCompletionChoice,
} from "@/lib/dailyCompletion";
import {
  buildDailySessionUrl,
  type SessionReturnTarget,
} from "@/lib/sessionNavigation";
import type { ExerciseTypeSelection } from "@/lib/exerciseTypes";
import { reviewModeFromExerciseTypes } from "@/lib/exerciseTypes";
import { localStore } from "@/lib/safeStorage";
import { upNextLabel } from "@/lib/upcomingLessons";
import { NEXT_NAME_STYLE, startNextLearningBatch } from "./SessionCompletionActions";

export interface DailyCompletionActionProps {
  language: LanguageCode;
  currentLessonId: string;
  returnTarget: SessionReturnTarget;
  exerciseTypes: ExerciseTypeSelection;
}

export interface DailyCompletionActionState {
  /** Null while it is worked out, and when there is no next step. */
  readonly action: { readonly choice: NonNullable<DailyCompletionChoice>; readonly href: string } | null;
  /** The next step is known, or known to be none. */
  readonly settled: boolean;
}

/**
 * A Daily session's next step: more of this lesson, or the next lesson
 * once this one is done. A session that learned from no lesson has none.
 */
export function useDailyCompletionAction({
  language,
  currentLessonId,
  returnTarget,
  exerciseTypes,
}: Omit<DailyCompletionActionProps, "currentLessonId"> & { currentLessonId: string | null }): DailyCompletionActionState {
  const [choice, setChoice] = useState<DailyCompletionChoice>(null);
  const [settled, setSettled] = useState(false);
  const gatingOwnerMode = useGatingOwnerMode();

  useEffect(() => {
    let cancelled = false;
    if (currentLessonId === null) {
      setSettled(true);
      return;
    }
    void Promise.all([
      loadIndex(language),
      loadCourseStateSummary(language),
      evaluateCourseGatingState(language, { owner: gatingOwnerMode }),
    ])
      .then(async ([index, summary, gating]) => {
        const preview = await loadPathwayPreview(language, index.version);
        if (cancelled) return;
        const candidates = dailyPathwayCandidates(index, preview, summary);
        const state = summary.byLesson.get(currentLessonId);
        const currentLessonRemaining = state
          ? Math.max(0, state.activeWordCount - state.knownCount)
          : 0;
        let nextSelection = null;
        if (currentLessonRemaining === 0) {
          nextSelection = resolveGatedDailyLessonSelection({
            evaluation: gating.evaluation,
            index,
            pathwayLabels: gatingPathwayLabels(gating.gating),
            candidates,
            language,
            contentVersion: index.version,
            stored: readDailyLessonSelection(localStore(), language),
            recompute: true,
            seedFactory: mintDailySelectionSeed,
          });
          if (nextSelection) {
            writeDailyLessonSelection(localStore(), nextSelection);
          }
        }
        if (!cancelled) {
          setChoice(dailyCompletionChoice({
            currentLessonRemaining,
            nextSelection,
            learnCount: getStoredLearnCount(),
          }));
          setSettled(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setChoice(null);
          setSettled(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [currentLessonId, language, gatingOwnerMode]);

  const href = useMemo(() => {
    if (!choice || currentLessonId === null) return null;
    return buildDailySessionUrl({
      language,
      reviewCount: 0,
      learnCount: choice.count,
      learnLessonId:
        choice.kind === "next"
          ? choice.selection.lessonId
          : currentLessonId,
      rmode: reviewModeFromExerciseTypes(exerciseTypes),
      exerciseTypes,
      origin: returnTarget.origin,
      returnTo: returnTarget.href,
    });
  }, [choice, currentLessonId, exerciseTypes, language, returnTarget]);

  return { action: choice && href ? { choice, href } : null, settled };
}

export function DailyCompletionButton({
  action,
  className,
  labelClassName,
  noteClassName,
}: {
  action: DailyCompletionActionState["action"];
  className: string;
  labelClassName?: string;
  noteClassName?: string;
}) {
  if (!action) return null;
  const { choice, href } = action;
  const label = choice.kind === "next"
    ? upNextLabel(choice.selection.lessonTitle)
    : choice.label;
  if (!label) return null;
  return (
    <button type="button" onClick={() => startNextLearningBatch(href)} className={className}>
      <span className={labelClassName} style={NEXT_NAME_STYLE}>{label}</span>
      {choice.kind === "next" && (
        <span className={noteClassName} style={NEXT_NAME_STYLE}>
          {choice.selection.pathwayLabel} pathway
        </span>
      )}
    </button>
  );
}

export function DailyCompletionAction(props: DailyCompletionActionProps) {
  const { action } = useDailyCompletionAction(props);
  return (
    <DailyCompletionButton
      action={action}
      className="min-h-[44px] w-full rounded-2xl border border-(--color-border-hairline) bg-(--color-surface) px-5 py-2.5 text-left text-sm font-extrabold leading-6 text-(--color-text) transition-colors hover:bg-(--color-surface-raised)"
      labelClassName="block"
      noteClassName="block text-xs font-semibold text-(--color-text-dim)"
    />
  );
}
