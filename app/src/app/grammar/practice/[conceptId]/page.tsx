"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useRouteParam } from "@/lib/routeParam";
import type { LanguageCode } from "@/lib/content";
import { GrammarSessionShell, type GrammarSessionShellProps } from "@/components/GrammarSessionShell";
import {
  GRAMMAR_UNAVAILABLE_TITLE,
  GrammarBackLink,
  GrammarBlockedState,
  GrammarFixtureNotice,
  GrammarRouteState,
  useGrammarProgress,
  useGrammarTitle,
} from "@/components/GrammarPageState";
import { exerciseEligibleForPractice, practiceAccess } from "@/lib/grammarGates";
import { getStoredTypingExercisesEnabled } from "@/lib/studyPreferences";
import { useTypingAvailable } from "@/lib/useModalitySuspension";
import { selectGrammarExerciseInstances } from "@/lib/grammarCatalog";
import {
  conceptPracticeBatch,
  progressGates,
  createAttemptRun,
} from "@/lib/grammarSession";
import styles from "@/components/ForestGrammar.module.css";

export default function GrammarPracticePage() {
  const params = { conceptId: useRouteParam("/grammar/practice/[conceptId]") };
  const router = useRouter();
  const sessionRef = useRef<string>(crypto.randomUUID());
  const { language, progress, state, retry } = useGrammarProgress(params.conceptId);
  const [typingPreference] = useState(getStoredTypingExercisesEnabled);
  const typingAvailable = useTypingAvailable(typingPreference);
  const shown = useGrammarTitle();

  const concept = progress?.catalog.concepts.find((entry) => entry.conceptId === params.conceptId);
  const gates = progress ? progressGates(progress) : null;
  // A locked concept is refused on direct entry too; gated step,
  // transfer and record exercises never leak into concept practice.
  const access = progress && gates ? practiceAccess(progress.catalog, gates, params.conceptId) : null;
  const rawExercises =
    progress && gates && access?.allowed
      ? conceptPracticeBatch(progress.catalog, params.conceptId, sessionRef.current, progress.lastAttemptMsByInstance, (instance) =>
          exerciseEligibleForPractice(progress.catalog, gates, instance)
        )
      : [];
  const exercises = progress
    ? selectGrammarExerciseInstances(progress.catalog, rawExercises, typingAvailable)
    : [];

  if (state !== "ready" || !progress) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>Grammar practice</p>
          <h1 className={styles.title}>Concept practice</h1>
        </header>
        <GrammarRouteState
          state={state === "ready" ? "unavailable" : state}
          loadingLabel="Loading practice…"
          unavailableTitle={GRAMMAR_UNAVAILABLE_TITLE}
          onRetry={retry}
        />
      </main>
    );
  }

  if (!concept || !language) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/grammar" label="Back to grammar" />
          <p className={styles.eyebrow}>Grammar practice</p>
          <h1 className={styles.title}>This concept is not available</h1>
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        <GrammarRouteState
          state="unavailable"
          loadingLabel=""
          unavailableDescription="Choose a concept from the grammar map to continue."
        />
      </main>
    );
  }

  if (concept.publicationForm === "reference_only") {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/grammar" label="Back to grammar" />
          <p className={styles.eyebrow}>Reference only</p>
          <h1 className={styles.title}>{shown(concept.title)}</h1>
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        <GrammarRouteState
          state="unavailable"
          loadingLabel=""
          unavailableTitle="This concept has no practice session"
          unavailableDescription="Read its explanation for reference. It does not create lesson coverage or review scheduling."
          backHref={`/grammar/concepts/${concept.conceptId}`}
          backLabel="Read explanation"
        />
      </main>
    );
  }

  if (access && !access.allowed) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/grammar" label="Back to grammar" />
          <p className={styles.eyebrow}>Grammar practice</p>
          <h1 className={styles.title}>{shown(concept.title)}</h1>
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        <GrammarBlockedState progress={progress} access={access} activity="practice" />
      </main>
    );
  }

  if (exercises.length === 0) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href={`/grammar/concepts/${concept.conceptId}`} label="Back to explanation" />
          <p className={styles.eyebrow}>Grammar practice</p>
          <h1 className={styles.title}>{shown(concept.title)}</h1>
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        <GrammarRouteState
          state="unavailable"
          loadingLabel=""
          unavailableTitle="There are no exercises for this concept yet"
          backHref={`/grammar/concepts/${concept.conceptId}`}
          backLabel="Read explanation"
        />
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <GrammarBackLink href={`/grammar/concepts/${concept.conceptId}`} label="Back to explanation" />
        <p className={styles.eyebrow}>Optional practice</p>
        <h1 className={styles.title}>{shown(concept.title)}</h1>
        <p className={styles.lead}>
          Extra practice. Your reviews don’t change.
        </p>
      </header>
      <GrammarFixtureNotice catalog={progress.catalog} />
      <PracticeBatch
        language={language}
        catalog={progress.catalog}
        ratingApplies={false}
        batchId={`practice:${concept.conceptId}`}
        conceptId={concept.conceptId}
        items={exercises}
        requiredFacets={concept.requiredFacets}
        sentenceFor={(sentenceId) => progress.catalog.sentences[sentenceId]}
        onDone={() => router.push(`/grammar/concepts/${concept.conceptId}`)}
      />
    </main>
  );
}

function PracticeBatch({ language, onDone, ...props }: Omit<
  GrammarSessionShellProps, "language" | "presentationSeed" | "onRecord" | "onComplete"
> & {
  language: LanguageCode;
  onDone: () => void;
}) {
  const [run] = useState(() => createAttemptRun(language));
  return (
    <GrammarSessionShell
      {...props}
      language={language}
      presentationSeed={run.sessionId}
      onRecord={async (e) => { await run.write(e); }}
      onComplete={async (c) => {
        await Promise.all(c.evidence.map(run.write));
        onDone();
      }}
    />
  );
}
