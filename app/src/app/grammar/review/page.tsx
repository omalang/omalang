"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { GrammarSessionShell, type GrammarBatchCompletion } from "@/components/GrammarSessionShell";
import {
  GRAMMAR_UNAVAILABLE_TITLE,
  GrammarBackLink,
  GrammarFixtureNotice,
  GrammarRouteState,
  useGrammarProgress,
  useGrammarTitle,
} from "@/components/GrammarPageState";
import { getStoredTypingExercisesEnabled } from "@/lib/studyPreferences";
import { useTypingAvailable } from "@/lib/useModalitySuspension";
import { selectGrammarExerciseInstances } from "@/lib/grammarCatalog";
import {
  completeSchedulableBatch,
  conceptPracticeBatch,
  progressGates,
} from "@/lib/grammarSession";
import { exerciseEligibleForPractice } from "@/lib/grammarGates";
import { selectGeneralReviewConcepts } from "@/lib/grammarScheduler";
import styles from "@/components/ForestGrammar.module.css";

export default function GrammarReviewPage() {
  const router = useRouter();
  const sessionRef = useRef<string>(crypto.randomUUID());
  const { language, progress, state, retry } = useGrammarProgress();
  const [typingPreference] = useState(getStoredTypingExercisesEnabled);
  const typingAvailable = useTypingAvailable(typingPreference);
  const shown = useGrammarTitle();

  const selection =
    progress &&
    selectGeneralReviewConcepts(
      progress.progress.map((entry) => ({
        conceptId: entry.conceptId,
        covered: entry.covered,
        unlocked: entry.unlocked,
        dueMs: entry.dueMs,
        lastPractisedMs: progress.lastPractisedMsByConcept?.[entry.conceptId] ?? null,
      })),
      1,
    );
  const chosen = selection?.[0];
  const concept = progress?.catalog.concepts.find((entry) => entry.conceptId === chosen?.conceptId);
  const rawExercises = progress && chosen ? conceptPracticeBatch(progress.catalog, chosen.conceptId, sessionRef.current, progress.lastAttemptMsByInstance, (instance) =>
          exerciseEligibleForPractice(progress.catalog, progressGates(progress), instance)
        ) : [];
  const exercises = progress
    ? selectGrammarExerciseInstances(progress.catalog, rawExercises, typingAvailable)
    : [];

  async function finish(completion: GrammarBatchCompletion): Promise<void> {
    if (!progress || !chosen || !language) return;
    if (chosen.due) {
      await completeSchedulableBatch(progress, completion, sessionRef.current, language);
    }
    router.push("/grammar");
  }

  if (state !== "ready" || !progress) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>Grammar review</p>
          <h1 className={styles.title}>Review what you have learned</h1>
        </header>
        <GrammarRouteState
          state={state === "ready" ? "unavailable" : state}
          loadingLabel="Loading review…"
          unavailableTitle={GRAMMAR_UNAVAILABLE_TITLE}
          onRetry={retry}
        />
      </main>
    );
  }

  if (!chosen || !concept || !language) {
    // Review brings back finished topics. Name the topic in progress and what
    // is left, instead of "complete a lesson first" after a finished lesson
    
    const completed = progressGates(progress).completedLessonIds;
    const started = progress.catalog.concepts.flatMap((entry) => {
      const lessons = progress.catalog.lessons
        .filter((lesson) => lesson.conceptId === entry.conceptId)
        .sort((a, b) => a.sequence - b.sequence);
      const left = lessons.filter((lesson) => !completed.has(lesson.lessonId));
      return left.length > 0 && left.length < lessons.length ? [{ entry, left }] : [];
    })[0];
    const lessonsLeft = started
      ? `${started.left.length} ${started.left.length === 1 ? "lesson" : "lessons"}`
      : "";
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/grammar" label="Back to grammar" />
          <p className={styles.eyebrow}>Grammar review</p>
          <h1 className={styles.title}>No reviews yet</h1>
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        {started ? (
          <GrammarRouteState
            state="unavailable"
            loadingLabel=""
            unavailableTitle={`${lessonsLeft} left in ${shown(started.entry.title)}`}
            unavailableDescription={`Finish the remaining ${lessonsLeft} to unlock review; practice remains available.`}
            backHref={`/grammar/lessons/${started.left[0].lessonId}`}
            backLabel="Continue the topic"
          />
        ) : (
          <GrammarRouteState
            state="unavailable"
            loadingLabel=""
            unavailableTitle="Nothing is ready to review yet"
            unavailableDescription="Finish a topic to unlock review."
            backHref="/grammar"
            backLabel="Choose a lesson"
          />
        )}
      </main>
    );
  }

  if (exercises.length === 0) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/grammar" label="Back to grammar" />
          <p className={styles.eyebrow}>{chosen.due ? "Due review" : "Optional practice"}</p>
          <h1 className={styles.title}>{shown(concept.title)}</h1>
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        <GrammarRouteState
          state="unavailable"
          loadingLabel=""
          unavailableTitle="This concept has no review exercises yet"
        />
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <GrammarBackLink href="/grammar" label="Back to grammar" />
        <p className={styles.eyebrow}>{chosen.due ? "Due review" : "Optional practice"}</p>
        <h1 className={styles.title}>{shown(concept.title)}</h1>
        <p className={styles.lead}>
          {chosen.due
            ? "Completing this batch updates the concept schedule."
            : "This concept is not due yet, so this practice batch leaves the schedule unchanged."}
        </p>
      </header>
      <GrammarFixtureNotice catalog={progress.catalog} />
      <GrammarSessionShell
        language={language}
        catalog={progress.catalog}
        ratingApplies={chosen.due}
        batchId={`review:${concept.conceptId}:${chosen.due ? "due" : "practice"}`}
        conceptId={concept.conceptId}
        items={exercises}
        requiredFacets={concept.requiredFacets}
        presentationSeed={sessionRef.current}
        sentenceFor={(sentenceId) => progress.catalog.sentences[sentenceId]}
        onRecord={() => undefined}
        onComplete={finish}
      />
    </main>
  );
}
