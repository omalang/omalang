"use client";

import { useEffect, useRef, useState } from "react";
import type { LearnResumeInspection } from "@/lib/sessionCheckpointRuntime";
import type { ReviewResumeInspection } from "@/lib/sessionReviewCheckpointRuntime";
import type { DailyResumeInspection } from "@/lib/sessionDailyCheckpointRuntime";
import type { SessionReturnTarget } from "@/lib/sessionNavigation";
import { isResumeDeadEnd, startFreshOnce } from "@/lib/sessionResumeDeadEnd";
import { SessionExitControl } from "./SessionExitControl";
import { LakelandSessionLoading, useLakelandSteps } from "./LakelandSessionViews";
import styles from "@/components/ForestStudy.module.css";

const START_FRESH_FAILED = "The saved session changed. Reload and choose again.";

export function SessionResumeBoundary({
  inspection,
  lessonTitle,
  review = false,
  returnTarget,
  onResume,
  onStartFresh,
}: {
  inspection: Exclude<LearnResumeInspection, {kind: "fresh"}> | Exclude<ReviewResumeInspection, {kind: "fresh"}> | Exclude<DailyResumeInspection, {kind: "fresh"}>;
  lessonTitle: string;
  /** A Daily's review: the question names it a review. */
  review?: boolean;
  returnTarget: SessionReturnTarget;
  onResume: () => void;
  onStartFresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoStartFailed, setAutoStartFailed] = useState(false);
  const startedRef = useRef(false);
  const { views } = useLakelandSteps();
  const resumable = inspection.kind === "resume";
  const deadEnd = isResumeDeadEnd(inspection);
  const heading = resumable
    ? review ? "Resume this review?" : "Resume this lesson?"
    : inspection.reason === "expired"
      ? "This unfinished lesson expired"
      : inspection.reason === "progress-changed"
        ? "Your learning progress changed"
        : "This unfinished lesson can’t be resumed";
  const detail = resumable
    ? `Continue “${lessonTitle}” at the exact saved word and step.`
    : inspection.reason === "expired"
      ? "It has been inactive for more than seven days. Your committed answers remain saved."
      : inspection.reason === "progress-changed"
        ? "Another session, report, Known action, or reset changed this plan. Start again from current progress."
        : "The saved plan or content no longer matches. Your learning history remains untouched.";

  useEffect(() => {
    if (!deadEnd) return;
    void startFreshOnce(onStartFresh, startedRef).then((outcome) => {
      if (outcome !== "failed") return;
      setError(START_FRESH_FAILED);
      setAutoStartFailed(true);
    });
  }, [deadEnd, onStartFresh]);

  const startFresh = () => {
    setBusy(true);
    setError(null);
    void onStartFresh().catch(() => {
      setBusy(false);
      setError(START_FRESH_FAILED);
    });
  };

  if (deadEnd && !autoStartFailed) {
    return views ? (
      <LakelandSessionLoading
        text="Loading session…"
        exit={<SessionExitControl target={returnTarget} variant="lakeland" />}
      />
    ) : (
      <main className={`${styles.page} mx-auto flex w-full flex-1 flex-col items-center justify-center gap-4 px-4 py-8`}>
        <SessionExitControl target={returnTarget} />
        <p className="text-sm text-(--color-text-dim)">Loading session…</p>
      </main>
    );
  }

  // The next build: the session's state layout, Resume and Start fresh
  // pinned where the session end's actions are, the × in the header.
  if (views) {
    return (
      <views.ResumeView
        target={returnTarget}
        heading={heading}
        detail={detail}
        error={error}
        busy={busy}
        resumable={resumable}
        onResume={onResume}
        onStartFresh={startFresh}
      />
    );
  }

  return (
    <main className={`${styles.page} ${styles.resumeBoundary} mx-auto flex w-full flex-1 flex-col items-center justify-center gap-4 px-4 py-8 text-center`}>
      <div className={`${styles.resumeBoundaryCard} chunky-card flex w-full flex-col gap-3 rounded-[24px] p-6`}>
        <h1 className="font-(family-name:--font-display) text-xl font-extrabold">
          {heading}
        </h1>
        <p className="text-sm font-medium text-(--color-text-dim)">{detail}</p>
        <p className="text-xs text-(--color-text-dim)">Saved in this browser.</p>
        {error && (
          <p role="alert" className="text-sm font-semibold text-(--color-grade-again)">
            {error}
          </p>
        )}
        {resumable && (
          <button
            type="button"
            disabled={busy}
            onClick={onResume}
            className={`${styles.resumeBoundaryPrimary} primary-action min-h-[48px] rounded-2xl px-5 text-sm font-extrabold text-(--color-on-accent)`}
            style={{background: "var(--color-accent-gradient)"}}
          >
            Resume
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={startFresh}
          className={`${styles.resumeBoundarySecondary} chunky-card min-h-[46px] rounded-2xl px-5 text-sm font-extrabold text-(--color-text)`}
        >
          {busy ? "Preparing…" : "Start fresh"}
        </button>
      </div>
      <SessionExitControl target={returnTarget} statusText="Your saved session stays unchanged." />
    </main>
  );
}
