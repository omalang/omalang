"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { findLessonMeta, loadIndex, resolveSessionLesson, type ContentIndex, type LanguageCode, type LessonMeta } from "@/lib/content";
import type { CourseGating, GatingEvaluation } from "@/lib/courseGating";
import { useCourseGating, useGatingOwnerMode, type CourseGatingState } from "@/lib/courseGatingState";
import type { CourseStateSummary } from "@/lib/courseState";
import { loadEventLog } from "@/lib/events";
import { chooseGuidedLesson } from "@/lib/guidedLessonChoice";
import { guidedLessonIsFixed } from "@/lib/guidedSequence";
import { loadKeptLesson, readKeptPlaces } from "@/lib/keptPlace";
import type { LakeStateResult } from "@/lib/lakeEvaluation";
import type { LakeSchedule } from "@/lib/lakeSchedule";
import { learnedSince } from "@/lib/lakeState";
import { lessonsInCompletionOrder } from "@/lib/lakeTrail";
import { resetEpochFor } from "@/lib/progressBoundary";
import { savedWorkDone } from "@/lib/savedSessionProgress";
import { filterReported } from "@/lib/scheduler";
import { inspectLearnResume } from "@/lib/sessionCheckpointRuntime";
import { listResumeCandidates } from "@/lib/sessionResumeDiscovery";
import { playerMember } from "@/lib/teaching";

/** Everything the trail and the pathway screens draw from, when lakes run. */
export interface LakeTrailData {
  readonly index: ContentIndex;
  readonly gating: CourseGating;
  readonly evaluation: GatingEvaluation;
  readonly lakes: LakeStateResult & { readonly schedule: LakeSchedule };
  readonly owner: boolean;
  /** The completed lessons of a tree-3 course (CourseGatingState); absent for the others. */
  readonly completedLessonIds?: ReadonlySet<string>;
}

/**
 * The course-gating state as the new screens need it: lakes running this
 * tree with a schedule. Null otherwise (no lakes file, fail-closed, an
 * ungated tree), where the Pathways tab keeps today's screens.
 */
export function lakeTrailData(state: CourseGatingState | null, owner: boolean): LakeTrailData | null {
  const lakes = state?.lakes;
  if (!state || !lakes || lakes.mode !== "lakes" || !lakes.schedule || !state.gating || !state.evaluation) return null;
  return {
    index: state.index, gating: state.gating, evaluation: state.evaluation, lakes: { ...lakes, schedule: lakes.schedule }, owner,
    ...(state.completedLessonIds && { completedLessonIds: state.completedLessonIds }),
  };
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
  index: ContentIndex,
  completedLessonIds?: ReadonlySet<string>
): readonly string[] | null {
  const [order, setOrder] = useState<readonly string[] | null>(null);
  useEffect(() => {
    if (!summary) return;
    let active = true;
    void loadEventLog().then(
      (snapshot) => {
        const epoch = resetEpochFor(snapshot.progressResets, lang);
        if (!active) return;
        setOrder(lessonsInCompletionOrder({
          lessons: courseLessons(index),
          byLesson: summary.byLesson,
          activeNidsByLesson: summary.activeNidsByLesson,
          learned: learnedSince(snapshot, summary, lang, epoch),
          completedLessonIds,
        }));
      },
      // Without the log the lessons since the lake go unnamed, never misnamed.
      () => { if (active) setOrder([]); }
    );
    return () => {
      active = false;
    };
  }, [lang, summary, index, completedLessonIds]);
  return order;
}

/**
 * The lesson whose place a play-order checkpoint keeps, for the summary given: the shared read
 * (loadKeptLesson) that Home's selection makes too. Undefined until the read for this language and summary answers;
 * null when none is kept. An answer is kept with the language and summary it was read for,
 * so a new read, after the summary refreshes, is pending from its first render. An
 * answer is also kept with the read that gave it, and counts only while that read is the latest, so returning to an
 * input read before (a cached summary) is pending until the new read answers. The course's finished lessons, which keep
 * no place, are such an input too.
 */
export function useKeptLesson(
  lang: LanguageCode,
  summary: CourseStateSummary | null,
  completedLessonIds?: ReadonlySet<string>
): string | null | undefined {
  // The latest read: every change of language or summary starts one, before it is known whether there is a summary.
  const latest = useRef<object | null>(null);
  const [kept, setKept] = useState<{ readonly read: object; readonly lang: LanguageCode; readonly summary: CourseStateSummary; readonly completed: ReadonlySet<string> | undefined; readonly lessonId: string | null } | null>(null);
  useEffect(() => {
    const read = {};
    latest.current = read;
    if (!summary) return;
    let active = true;
    void loadKeptLesson({ language: lang, summary, completedLessonIds }).then((lessonId) => {
      if (active) setKept({ read, lang, summary, completed: completedLessonIds, lessonId });
    });
    return () => {
      active = false;
    };
  }, [lang, summary, completedLessonIds]);
  return kept !== null && kept.read === latest.current && kept.lang === lang && kept.summary === summary && kept.completed === completedLessonIds ? kept.lessonId : undefined;
}

/**
 * Whether the lesson's learn launch goes on with its saved Learn session, and something was done in it: the session
 * page's own two questions, asked in its order (GuidedLessonSwitch, then inspectLearnResume with the lesson's words as
 * SessionPageClient gives them). A save the launch would replace, or that a play-order lesson never opens, does not count.
 */
async function learnSaveGoesOn(lang: LanguageCode, lessonId: string): Promise<boolean> {
  try {
    const choice = await chooseGuidedLesson(lang, lessonId, { mode: "learn", scope: null });
    if (choice.kind === "unavailable" || (choice.kind === "guided" && guidedLessonIsFixed(choice.lesson))) return false;
    const index = await loadIndex(lang);
    const row = findLessonMeta(index, lessonId);
    const lesson = await resolveSessionLesson(index, lessonId);
    if (!row || !lesson) return false;
    const members = lesson.members.map((member) => playerMember(index, row, member));
    const inspected = await inspectLearnResume({
      language: lang, lessonId, contentVersion: index.version,
      availableMembers: index.library_tree ? await filterReported(members, lang) : members,
    });
    return inspected.kind === "resume" && savedWorkDone(inspected.state);
  } catch {
    return false;
  }
}

/** The lessons whose saved Learn session goes on where it was left. Read only. */
export async function readLearnPlaces(lang: LanguageCode): Promise<string[]> {
  try {
    const saves = (await listResumeCandidates(lang)).filter(({ mode }) => mode === "learn");
    const goesOn = await Promise.all(saves.map(({ lessonId }) => learnSaveGoesOn(lang, lessonId)));
    return saves.filter((_, i) => goesOn[i]).map(({ lessonId }) => lessonId);
  } catch {
    return [];
  }
}

/**
 * Every lesson a tap goes on with, for the pathway screen's rows and button: they say "Continue". Its place is
 * kept by a play-order checkpoint, or by a saved Learn session with work in it. Null until both reads answer,
 * and an answer counts only while its read is the latest, as in useKeptLesson; a row's link is the same either way.
 */
export function useKeptPlaces(lang: LanguageCode, summary: CourseStateSummary | null): ReadonlySet<string> | null {
  const latest = useRef<object | null>(null);
  const [places, setPlaces] = useState<{ readonly read: object; readonly lang: LanguageCode; readonly summary: CourseStateSummary; readonly lessonIds: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    const read = {};
    latest.current = read;
    if (!summary) return;
    let active = true;
    void Promise.all([readKeptPlaces({ language: lang }), readLearnPlaces(lang)]).then(([kept, learn]) => {
      if (active) setPlaces({ read, lang, summary, lessonIds: new Set([...kept.map((place) => place.lessonId), ...learn]) });
    });
    return () => {
      active = false;
    };
  }, [lang, summary]);
  return places !== null && places.read === latest.current && places.lang === lang && places.summary === summary ? places.lessonIds : null;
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
