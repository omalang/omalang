"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { linkedLanguageOrDefault, type LanguageCode } from "@/lib/content";
import { PRODUCT } from "@/lib/product";
import { useState } from "react";
import { useRouteParam } from "@/lib/routeParam";
import { GrammarSessionShell, type GrammarSessionShellProps } from "@/components/GrammarSessionShell";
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
import { selectGrammarExerciseInstances, type GrammarContinuationRecord } from "@/lib/grammarCatalog";
import { recordAccess, recordExerciseInstances } from "@/lib/grammarGates";
import { completeRecord, progressGates, createAttemptRun } from "@/lib/grammarSession";
import styles from "@/components/ForestGrammar.module.css";

/**
 * A zero-Y continuation check: a review, handoff check,
 * consolidation check or review transfer placed after its checkpoint. It
 * applies its own facet gates on direct entry, is never rated into concept
 * scheduling here, and its completion records evidence without coverage.
 */
export default function GrammarCheckPage() {
  return PRODUCT.id === "omalang" ? <LinkedGrammarCheck /> : <GrammarCheck />;
}

function LinkedGrammarCheck() {
  const language = linkedLanguageOrDefault(useSearchParams().get("lang"));
  return <GrammarCheck checkLanguage={language} />;
}

function GrammarCheck({ checkLanguage = null }: { checkLanguage?: LanguageCode | null }) {
  const params = { recordId: useRouteParam("/grammar/checks/[recordId]") };
  const router = useRouter();
  const { language, progress, state, retry } = useGrammarProgress(params.recordId, checkLanguage);
  const [typingPreference] = useState(getStoredTypingExercisesEnabled);
  const typingAvailable = useTypingAvailable(typingPreference);

  const record = progress?.catalog.continuationRecords?.find((entry) => entry.recordId === params.recordId);
  const access = progress ? recordAccess(progress.catalog, progressGates(progress), record) : null;
  const exercises =
    progress && record && access?.allowed
      ? selectGrammarExerciseInstances(progress.catalog, recordExerciseInstances(progress.catalog, record), typingAvailable)
      : [];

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
      <CheckBatch
        record={record}
        language={language}
        catalog={progress.catalog}
        ratingApplies={false}
        batchId={`check:${record.recordId}`}
        conceptId={conceptId}
        items={exercises}
        requiredFacets={record.assessedFacets}
        sentenceFor={(sentenceId) => progress.catalog.sentences[sentenceId]}
        onDone={() => router.push("/grammar")}
      />
    </main>
  );
}

function CheckBatch({ language, record, onDone, ...props }: Omit<
  GrammarSessionShellProps, "language" | "presentationSeed" | "onRecord" | "onComplete"
> & {
  language: LanguageCode;
  record: GrammarContinuationRecord;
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
        await completeRecord(record, run.sessionId, language, c.evidence);
        onDone();
      }}
    />
  );
}
