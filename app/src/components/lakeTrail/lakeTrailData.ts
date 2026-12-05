"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ContentIndex, LanguageCode, LessonMeta } from "@/lib/content";
import type { CourseGating, GatingEvaluation } from "@/lib/courseGating";
import { useCourseGating, useGatingOwnerMode, type CourseGatingState } from "@/lib/courseGatingState";
import type { CourseStateSummary } from "@/lib/courseState";
import { loadEventLog } from "@/lib/events";
import { loadKeptLesson } from "@/lib/keptPlace";
import type { LakeStateResult } from "@/lib/lakeEvaluation";
import type { LakeSchedule } from "@/lib/lakeSchedule";
import { learnedSince } from "@/lib/lakeState";
import { lessonsInCompletionOrder } from "@/lib/lakeTrail";
import { progressEpoch } from "@/lib/scheduler";

/** Everything the trail and the pathway screens draw from, when lakes run. */
export interface LakeTrailData {
  readonly index: ContentIndex;
  readonly gating: CourseGating;
  readonly evaluation: GatingEvaluation;
  readonly lakes: LakeStateResult & { readonly schedule: LakeSchedule };
  readonly owner: boolean;
}

/**
 * The course-gating state as the new screens need it: lakes running this
 * tree with a schedule. Null otherwise (no lakes file, fail-closed, an
 * ungated tree), where the Pathways tab keeps today's screens.
 */
export function lakeTrailData(state: CourseGatingState | null, owner: boolean): LakeTrailData | null {
  const lakes = state?.lakes;
  if (!state || !lakes || lakes.mode !== "lakes" || !lakes.schedule || !state.gating || !state.evaluation) return null;
  return { index: state.index, gating: state.gating, evaluation: state.evaluation, lakes: { ...lakes, schedule: lakes.schedule }, owner };
}

/** Every lesson n counts: the path, bonus and supplemental lessons. */
export function courseLessons(index: ContentIndex): LessonMeta[] {
  return [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])];
}

/**
 * The learner's completed lessons in the order they were completed, for the
 * summary given. It keeps the last order while a newer one is worked out.
 */
export function useCompletionOrder(
  lang: LanguageCode,
  summary: CourseStateSummary | null,
  index: ContentIndex
): readonly string[] | null {
  const [order, setOrder] = useState<readonly string[] | null>(null);
  useEffect(() => {
    if (!summary) return;
    let active = true;
    void Promise.all([loadEventLog(), progressEpoch()]).then(
      ([snapshot, epoch]) => {
        if (!active) return;
        setOrder(lessonsInCompletionOrder({
          lessons: courseLessons(index),
          byLesson: summary.byLesson,
          activeNidsByLesson: summary.activeNidsByLesson,
          learned: learnedSince(snapshot, summary, lang, epoch),
        }));
      },
      // Without the log the lessons since the lake go unnamed, never misnamed.
      () => { if (active) setOrder([]); }
    );
    return () => {
      active = false;
    };
  }, [lang, summary, index]);
  return order;
}

/**
 * The lesson whose place a play-order checkpoint keeps, for the summary given: the shared read
 * (loadKeptLesson) that Home's selection makes too. Undefined until the read for this language and summary answers;
 * null when none is kept. An answer is kept with the language and summary it was read for (r11, R10-TRAIL-REFRESH),
 * so a new read, after the summary refreshes, is pending from its first render. r12 (R10-TRAIL-REFRESH, re-entry): an
 * answer is also kept with the read that gave it, and counts only while that read is the latest, so returning to an
 * input read before (a cached summary) is pending until the new read answers.
 */
export function useKeptLesson(lang: LanguageCode, summary: CourseStateSummary | null): string | null | undefined {
  // The latest read: every change of language or summary starts one, before it is known whether there is a summary.
  const latest = useRef<object | null>(null);
  const [kept, setKept] = useState<{ readonly read: object; readonly lang: LanguageCode; readonly summary: CourseStateSummary; readonly lessonId: string | null } | null>(null);
  useEffect(() => {
    const read = {};
    latest.current = read;
    if (!summary) return;
    let active = true;
    void loadKeptLesson({ language: lang, summary }).then((lessonId) => {
      if (active) setKept({ read, lang, summary, lessonId });
    });
    return () => {
      active = false;
    };
  }, [lang, summary]);
  return kept !== null && kept.read === latest.current && kept.lang === lang && kept.summary === summary ? kept.lessonId : undefined;
}

/**
 * The lake state for a language, re-evaluated as progress changes (and
 * recording lakes just reached, as Home does). `settled` once the first
 * evaluation has answered, with lakes or without.
 */
export function useLakeTrailData(lang: LanguageCode | null): { data: LakeTrailData | null; settled: boolean } {
  const owner = useGatingOwnerMode();
  const { state, error } = useCourseGating(lang, owner);
  const data = useMemo(() => lakeTrailData(state, owner), [state, owner]);
  return { data, settled: state !== null || error };
}
