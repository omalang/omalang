"use client";

import { resetEpochFor } from "@/lib/progressBoundary";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouteParam } from "@/lib/routeParam";
import { deriveShellCompletion, GrammarSessionShell } from "@/components/GrammarSessionShell";
import {
  GRAMMAR_UNAVAILABLE_TITLE,
  GrammarBackLink,
  GrammarBlockedState,
  GrammarFixtureNotice,
  GrammarReviewBadge,
  GrammarRouteState,
  useGrammarProgress,
  useGrammarTitle,
} from "@/components/GrammarPageState";
import { lessonAccess } from "@/lib/grammarGates";
import { useLearningMode } from "@/lib/courseGatingState";
import { pacedMode } from "@/lib/learningMode";
import { getStoredTypingExercisesEnabled } from "@/lib/studyPreferences";
import { useTypingAvailable } from "@/lib/useModalitySuspension";
import {
  lessonExerciseInstances,
  lessonIntro,
  lessonStepPages,
  lessonUnreviewed,
  selectGrammarExerciseInstances,
} from "@/lib/grammarCatalog";
import { grammarBitePlan } from "@/lib/grammarBite";
import { wovenGrammarEnabled } from "@/lib/wovenGrammar";
import {
  completeLesson,
  lessonById,
  progressGates,
  recordAttemptEvidence,
} from "@/lib/grammarSession";
import {
  clearLessonCheckpoint,
  createLessonProgressSaver,
  lessonCheckpointBaseKey,
  readLessonCheckpoint,
  restoreLesson,
  writeLessonCheckpoint,
  type CheckpointStorage,
  type RestoredLesson,
} from "@/lib/grammarLessonProgress";
import { loadEventLog } from "@/lib/events";
import { accountOwnedStorageKey } from "@/lib/localNamespace";
import styles from "@/components/ForestGrammar.module.css";

function browserStorage(): CheckpointStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export default function GrammarLessonPage() {
  const params = { lessonId: useRouteParam("/grammar/lessons/[lessonId]") };
  const router = useRouter();
  const sessionRef = useRef<string>(crypto.randomUUID());
  const { language, progress, state, retry } = useGrammarProgress(params.lessonId);
  const [typingPreference] = useState(getStoredTypingExercisesEnabled);
  const typingAvailable = useTypingAvailable(typingPreference);
  const shown = useGrammarTitle();
  // The one learning-mode switch; null while it is decided.
  const mode = useLearningMode(language);

  const lesson = progress ? lessonById(progress.catalog, params.lessonId) : undefined;
  // Direct entry uses the same gate as the in-app paths.
  const access =
    progress && lesson && mode
      ? lessonAccess(progress.catalog, progressGates(progress), lesson, pacedMode(mode))
      : null;
  const rawExercises =
    progress && lesson && access?.allowed ? lessonExerciseInstances(progress.catalog, lesson) : [];
  const exercises = progress
    ? selectGrammarExerciseInstances(progress.catalog, rawExercises, typingAvailable)
    : [];
  const intro = progress && lesson ? lessonIntro(progress.catalog, lesson) : null;
  // The bite flow is behind the woven-grammar switch. Authored teaching
  // pages use the bite's chunk boundaries when there is a bite plan.
  const bite =
    wovenGrammarEnabled() && progress && lesson ? grammarBitePlan(progress.catalog, lesson, exercises.length) : null;
  const stepPages = progress && lesson ? lessonStepPages(progress.catalog, lesson, bite?.chunks) : undefined;

  // The saved position of this lesson, read once when it can be
  // served (undefined while reading, null for a fresh start).
  const [restored, setRestored] = useState<{ key: string; value: RestoredLesson | null } | null>(null);
  const servable = Boolean(progress && lesson && language && exercises.length > 0);
  const checkpointKey = language ? accountOwnedStorageKey(lessonCheckpointBaseKey(language, params.lessonId)) : null;
  const resume = restored && restored.key === checkpointKey ? restored.value : undefined;
  useEffect(() => {
    if (!servable || resume !== undefined || !progress || !language || !checkpointKey) return;
    let cancelled = false;
    void loadEventLog()
      .then((snapshot) =>
        restoreLesson({
          epoch: resetEpochFor(snapshot.progressResets, language),
          checkpoint: readLessonCheckpoint(browserStorage(), checkpointKey),
          lang: language,
          lessonId: params.lessonId,
          release: progress.catalog.release,
          itemCount: exercises.length,
          attempts: snapshot.grammarAttempts,
          lessonCompletions: snapshot.grammarLessonCompletions,
        })
      )
      .catch(() => null)
      .then((value) => {
        if (!cancelled) setRestored({ key: checkpointKey, value });
      });
    return () => {
      cancelled = true;
    };
  }, [servable, resume, progress, language, checkpointKey, params.lessonId, exercises.length]);

  const sessionId = resume?.sessionId ?? sessionRef.current;
  const saver = useMemo(() => {
    if (resume === undefined || !progress || !lesson || !language || !checkpointKey) return null;
    const itemCount = exercises.length;
    return createLessonProgressSaver({
      itemCount,
      written: resume?.evidence,
      completed: resume?.completed,
      appendAttempt: (evidence) => recordAttemptEvidence(language, sessionId, evidence),
      writeCheckpoint: (answered) =>
        writeLessonCheckpoint(browserStorage(), checkpointKey, {
          v: 1,
          lang: language,
          lessonId: lesson.lessonId,
          release: progress.catalog.release,
          sessionId,
          itemCount,
          answered,
        }),
      completeLesson: (evidence, marks) =>
        completeLesson(
          progress,
          lesson,
          sessionId,
          language,
          deriveShellCompletion(evidence, lesson.steps.map((step) => step.facetId), false).facetsCovered,
          marks
        ),
    });
    // One saver per lesson session; the catalogue and lesson are stable for it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resume, sessionId, checkpointKey]);

  function leave(): void {
    clearLessonCheckpoint(browserStorage(), checkpointKey ?? "");
    router.push("/grammar");
  }

  // Wait for the learning mode, so an unrestricted lesson never shows the blocked state first.
  if (state !== "ready" || !progress || mode === null) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>Grammar lesson</p>
          <h1 className={styles.title}>Guided practice</h1>
        </header>
        <GrammarRouteState
          state={state !== "ready" ? state : progress ? "loading" : "unavailable"}
          loadingLabel="Loading lesson…"
          unavailableTitle={GRAMMAR_UNAVAILABLE_TITLE}
          onRetry={retry}
        />
      </main>
    );
  }

  if (!lesson || !language) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/grammar" label="Back to grammar" />
          <p className={styles.eyebrow}>Grammar lesson</p>
          <h1 className={styles.title}>This lesson is not available</h1>
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        <GrammarRouteState
          state="unavailable"
          loadingLabel=""
          unavailableDescription="Choose a lesson from the grammar map to continue."
        />
      </main>
    );
  }

  if (access && !access.allowed) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/grammar" label="Back to grammar" />
          <p className={styles.eyebrow}>Grammar lesson</p>
          <h1 className={styles.title}>{shown(lesson.title)}</h1>
          <GrammarReviewBadge unreviewed={lessonUnreviewed(progress.catalog, lesson)} />
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        <GrammarBlockedState progress={progress} access={access} activity="lesson" />
      </main>
    );
  }

  if (exercises.length === 0) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/grammar" label="Back to grammar" />
          <p className={styles.eyebrow}>Grammar lesson</p>
          <h1 className={styles.title}>{shown(lesson.title)}</h1>
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        <GrammarRouteState
          state="unavailable"
          loadingLabel=""
          unavailableTitle="This lesson has no exercises yet"
        />
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <GrammarBackLink href="/grammar" label="Back to grammar" />
        <p className={styles.eyebrow}>Lesson {lesson.sequence}</p>
        <h1 className={styles.title}>{shown(lesson.title)}</h1>
        <GrammarReviewBadge unreviewed={lessonUnreviewed(progress.catalog, lesson)} />
      </header>
      <GrammarFixtureNotice catalog={progress.catalog} />
      {!saver ? (
        <GrammarRouteState state="loading" loadingLabel="Loading lesson…" />
      ) : (
        <GrammarSessionShell
          key={sessionId}
          language={language}
          catalog={progress.catalog}
          ratingApplies={false}
          batchId={`lesson:${lesson.lessonId}`}
          conceptId={lesson.conceptId}
          items={exercises}
          requiredFacets={lesson.steps.map((step) => step.facetId)}
          intro={intro}
          stepPages={stepPages}
          bite={bite}
          presentationSeed={sessionId}
          evidence={resume?.evidence}
          sentenceFor={(sentenceId) => progress.catalog.sentences[sentenceId]}
          progress={{
            save: (progressState) => saver.save(progressState),
            answered: resume?.answered ?? 0,
            saved: !resume || resume.completed || resume.answered < exercises.length,
            onDone: leave,
          }}
        />
      )}
    </main>
  );
}
