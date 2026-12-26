"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { GrammarSessionShell, plansReview } from "@/components/GrammarSessionShell";
import {
  GRAMMAR_UNAVAILABLE_TITLE,
  GrammarBackLink,
  GrammarFixtureNotice,
  GrammarRouteState,
  useGrammarProgress,
  useGrammarTitle,
} from "@/components/GrammarPageState";
import type { LanguageCode } from "@/lib/content";
import { getStoredTypingExercisesEnabled } from "@/lib/studyPreferences";
import { useTypingAvailable } from "@/lib/useModalitySuspension";
import { selectGrammarExerciseInstances } from "@/lib/grammarCatalog";
import {
  createGeneralReviewRun,
  type GrammarProgress,
  conceptPracticeBatch,
  progressGates,
} from "@/lib/grammarSession";
import { exerciseEligibleForPractice } from "@/lib/grammarGates";
import { selectGeneralReviewConcepts } from "@/lib/grammarScheduler";
import styles from "@/components/ForestGrammar.module.css";

export default function GrammarReviewPage() {
  const router = useRouter();
  const { language, progress, state, retry } = useGrammarProgress();
  const [typingPreference] = useState(getStoredTypingExercisesEnabled);
  const typingAvailable = useTypingAvailable(typingPreference);
  const shown = useGrammarTitle();

  if (state !== "ready" || !progress || !language) {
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

  return (
    <LoadedGrammarReview
      progress={progress}
      language={language}
      typingAvailable={typingAvailable}
      shown={shown}
      onDone={() => router.push("/grammar")}
    />
  );
}

function LoadedGrammarReview({ progress, language, typingAvailable, shown, onDone }: {
  progress: GrammarProgress;
  language: LanguageCode;
  typingAvailable: boolean;
  shown: ReturnType<typeof useGrammarTitle>;
  onDone: () => void;
}) {
  const [plan] = useState(() => {
    const sessionId = crypto.randomUUID();
    const chosen = selectGeneralReviewConcepts(
      progress.progress.map((entry) => ({
        conceptId: entry.conceptId,
        covered: entry.covered,
        unlocked: entry.unlocked,
        dueMs: entry.dueMs,
        lastPractisedMs: progress.lastPractisedMsByConcept?.[entry.conceptId] ?? null,
      })),
      1,
    )[0];
    const rawExercises = chosen
      ? conceptPracticeBatch(progress.catalog, chosen.conceptId, sessionId, progress.lastAttemptMsByInstance, (instance) =>
          exerciseEligibleForPractice(progress.catalog, progressGates(progress), instance))
      : [];
    const run = chosen
      ? createGeneralReviewRun({ progress, language, conceptId: chosen.conceptId, due: chosen.due, sessionId })
      : null;
    return { sessionId, chosen, rawExercises, run };
  });
  const exercises = selectGrammarExerciseInstances(progress.catalog, plan.rawExercises, typingAvailable);
  const concept = progress.catalog.concepts.find((entry) => entry.conceptId === plan.chosen?.conceptId);
  const { chosen, run } = plan;

  if (!chosen || !concept || !run) {
    // Review lists finished topics. Show what remains for a topic still in progress.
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
            ? plansReview(exercises.length)
              ? "When you finish, the next review is planned."
              : "Too few exercises to plan a review. Extra practice: your reviews don’t change."
            : "Not due yet. Extra practice: your reviews don’t change."}
        </p>
      </header>
      <GrammarFixtureNotice catalog={progress.catalog} />
      <GrammarSessionShell
        language={language}
        catalog={progress.catalog}
        ratingApplies={chosen.due}
        batchId={run.batchId}
        conceptId={concept.conceptId}
        items={exercises}
        requiredFacets={concept.requiredFacets}
        presentationSeed={plan.sessionId}
        sentenceFor={(sentenceId) => progress.catalog.sentences[sentenceId]}
        onRecord={run.record}
        onComplete={async (completion) => {
          await run.finish(completion);
          onDone();
        }}
      />
    </main>
  );
}
