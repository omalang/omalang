"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useRouteParam } from "@/lib/routeParam";
import { GrammarSessionShell, type GrammarBatchCompletion } from "@/components/GrammarSessionShell";
import {
  GRAMMAR_UNAVAILABLE_TITLE,
  GrammarBackLink,
  GrammarBlockedState,
  GrammarFixtureNotice,
  GrammarRouteState,
  useGrammarProgress,
} from "@/components/GrammarPageState";
import { getStoredTypingExercisesEnabled } from "@/lib/studyPreferences";
import { useTypingAvailable } from "@/lib/useModalitySuspension";
import { selectGrammarExerciseInstances } from "@/lib/grammarCatalog";
import { recordAccess, recordExerciseInstances } from "@/lib/grammarGates";
import { completeRecord, progressGates, recordAttemptEvidence } from "@/lib/grammarSession";
import styles from "@/components/ForestGrammar.module.css";

/**
 * A zero-Y continuation check: a review, handoff check,
 * consolidation check or review transfer placed after its checkpoint. It
 * applies its own facet gates on direct entry, is never rated into concept
 * scheduling here, and its completion records evidence without coverage.
 */
export default function GrammarCheckPage() {
  const params = { recordId: useRouteParam("/grammar/checks/[recordId]") };
  const router = useRouter();
  const sessionRef = useRef<string>(crypto.randomUUID());
  const { language, progress, state, retry } = useGrammarProgress();
  const [typingPreference] = useState(getStoredTypingExercisesEnabled);
  const typingAvailable = useTypingAvailable(typingPreference);

  const record = progress?.catalog.continuationRecords?.find((entry) => entry.recordId === params.recordId);
  const access = progress ? recordAccess(progress.catalog, progressGates(progress), record) : null;
  const exercises =
    progress && record && access?.allowed
      ? selectGrammarExerciseInstances(progress.catalog, recordExerciseInstances(progress.catalog, record), typingAvailable)
      : [];

  async function finish(completion: GrammarBatchCompletion): Promise<void> {
    if (!progress || !record || !language) return;
    await completeRecord(
      record,
      sessionRef.current,
      language,
      completion.evidence
    );
    router.push("/grammar");
  }

  if (state !== "ready" || !progress) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <p className={styles.eyebrow}>Grammar check</p>
          <h1 className={styles.title}>Check</h1>
        </header>
        <GrammarRouteState
          state={state === "ready" ? "unavailable" : state}
          loadingLabel="Loading check…"
          unavailableTitle={GRAMMAR_UNAVAILABLE_TITLE}
          onRetry={retry}
        />
      </main>
    );
  }

  if (!record || !language || !access || !access.allowed) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/grammar" label="Back to grammar" />
          <p className={styles.eyebrow}>Grammar check</p>
          <h1 className={styles.title}>Check</h1>
        </header>
        <GrammarFixtureNotice catalog={progress.catalog} />
        <GrammarBlockedState
          progress={progress}
          access={access && !access.allowed ? access : { allowed: false, reason: "unknown" }}
          activity="check"
        />
      </main>
    );
  }

  if (exercises.length === 0) {
    return (
      <main className={styles.page}>
        <header className={styles.header}>
          <GrammarBackLink href="/grammar" label="Back to grammar" />
          <p className={styles.eyebrow}>Grammar check</p>
          <h1 className={styles.title}>Check</h1>
        </header>
        <GrammarRouteState
          state="unavailable"
          loadingLabel=""
          unavailableTitle="This check has no exercises yet"
          unavailableDescription="Continue with your next grammar lesson."
        />
      </main>
    );
  }

  const conceptId = record.recipes[0]?.conceptId ?? exercises[0].tested[0]?.conceptId ?? "";
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <GrammarBackLink href="/grammar" label="Back to grammar" />
        <p className={styles.eyebrow}>Grammar check</p>
        <h1 className={styles.title}>
          {record.kind === "review_transfer" ? "Use it in a new sentence" : "Quick check"}
        </h1>
        <p className={styles.lead}>A short check on what you have already learned. It adds no new lessons.</p>
      </header>
      <GrammarFixtureNotice catalog={progress.catalog} />
      <GrammarSessionShell
        language={language}
        catalog={progress.catalog}
        ratingApplies={false}
        batchId={`check:${record.recordId}`}
        conceptId={conceptId}
        items={exercises}
        requiredFacets={record.assessedFacets}
        presentationSeed={sessionRef.current}
        sentenceFor={(sentenceId) => progress.catalog.sentences[sentenceId]}
        onRecord={async (evidence) => {
          await recordAttemptEvidence(language, sessionRef.current, evidence);
        }}
        onComplete={finish}
      />
    </main>
  );
}
