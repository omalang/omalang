"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { recommendedNextLesson } from "@/lib/grammarCatalog";
import { lessonAccess } from "@/lib/grammarGates";
import { progressGates } from "@/lib/grammarSession";
import {
  loadGrammarProgress,
  type GrammarProgress,
} from "@/lib/grammarSession";
import type { LanguageCode } from "@/lib/content";
import styles from "./HomeGrammarCard.module.css";

export const HOME_GRAMMAR_TITLE = "Grammar";

export type HomeGrammarCardState = "loading" | "ready" | "error" | "unavailable";

type TimeoutHandle = number | ReturnType<typeof globalThis.setTimeout>;

type FirstPaintHost = {
  requestAnimationFrame?: (callback: () => void) => number;
  cancelAnimationFrame?: (handle: number) => void;
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
  setTimeout?: (callback: () => void, delay: number) => TimeoutHandle;
  clearTimeout?: (handle: TimeoutHandle) => void;
};

export function scheduleAfterFirstPaint(
  task: () => void,
  host: FirstPaintHost = globalThis
): () => void {
  let cancelled = false;
  let finished = false;
  let frameHandle: number | undefined;
  let idleHandle: number | undefined;
  let timeoutHandle: TimeoutHandle | undefined;

  const runTask = () => {
    if (cancelled || finished) return;
    finished = true;
    idleHandle = undefined;
    timeoutHandle = undefined;
    task();
  };

  const scheduleIdle = () => {
    if (cancelled || finished) return;
    frameHandle = undefined;
    if (host.requestIdleCallback) {
      idleHandle = host.requestIdleCallback(runTask, { timeout: 2000 });
    } else if (host.setTimeout) {
      timeoutHandle = host.setTimeout(runTask, 0);
    } else {
      throw new Error("A timer is required when requestIdleCallback is unavailable");
    }
  };

  if (host.requestAnimationFrame) {
    frameHandle = host.requestAnimationFrame(scheduleIdle);
  } else {
    scheduleIdle();
  }

  return () => {
    cancelled = true;
    if (frameHandle !== undefined) host.cancelAnimationFrame?.(frameHandle);
    if (idleHandle !== undefined) host.cancelIdleCallback?.(idleHandle);
    if (timeoutHandle !== undefined) host.clearTimeout?.(timeoutHandle);
    frameHandle = undefined;
    idleHandle = undefined;
    timeoutHandle = undefined;
  };
}

type HomeGrammarRequestResult =
  | {
      kind: "ready" | "unavailable";
      progress: GrammarProgress | null;
      language: string;
    }
  | { kind: "error"; language: string };

export function startHomeGrammarRequest({
  language,
  isCurrent,
  load,
  schedule,
  apply,
}: {
  language: string;
  isCurrent: () => boolean;
  load: (language: string) => Promise<GrammarProgress | null>;
  schedule: (task: () => void) => () => void;
  apply: (result: HomeGrammarRequestResult) => void;
}): () => void {
  let cancelled = false;

  const cancelSchedule = schedule(() => {
    if (cancelled) return;

    void (async () => {
      try {
        const progress = await load(language);
        if (cancelled || !isCurrent()) return;
        apply({
          kind: progress ? "ready" : "unavailable",
          progress,
          language,
        });
      } catch {
        if (cancelled || !isCurrent()) return;
        apply({ kind: "error", language });
      }
    })();
  });

  return () => {
    cancelled = true;
    cancelSchedule();
  };
}

export function HomeGrammarCard({ language }: { language: string }) {
  const [progress, setProgress] = useState<GrammarProgress | null>(null);
  const [state, setState] = useState<HomeGrammarCardState>("loading");
  const [resultLanguage, setResultLanguage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const requestId = useRef(0);

  useEffect(() => {
    const currentRequest = requestId.current + 1;
    requestId.current = currentRequest;

    // Clear the previous language before starting a request. The result
    // language guard below also prevents an old response showing for one
    // render while React applies this effect.
    setProgress(null);
    setResultLanguage(null);
    setState("loading");

    return startHomeGrammarRequest({
      language,
      isCurrent: () => requestId.current === currentRequest,
      load: (l) => loadGrammarProgress(l as LanguageCode),
      schedule: scheduleAfterFirstPaint,
      apply: (result) => {
        setProgress(result.kind === "error" ? null : result.progress);
        setResultLanguage(result.language);
        setState(result.kind);
      },
    });
  }, [language, attempt]);

  const visibleProgress = resultLanguage === language ? progress : null;
  const visibleState = resultLanguage === language ? state : "loading";

  return (
    <HomeGrammarCardView
      progress={visibleProgress}
      state={visibleState}
      onRetry={() => {
        setProgress(null);
        setResultLanguage(null);
        setState("loading");
        setAttempt((value) => value + 1);
      }}
    />
  );
}

export function HomeGrammarCardView({
  progress,
  state,
  error = false,
  onRetry,
}: {
  progress: GrammarProgress | null;
  state?: HomeGrammarCardState;
  error?: boolean;
  onRetry?: () => void;
}) {
  // Keep the old error and progress={null} calls working while allowing
  // the live wrapper to distinguish loading, unavailable, and failure.
  const resolvedState = state ?? (error ? "error" : progress ? "ready" : "loading");
  const card = (content: ReactNode) => (
    <section
      aria-labelledby="home-grammar-title"
      className={styles.card}
      data-grammar-state={resolvedState}
    >
      <p id="home-grammar-title" className={styles.eyebrow}>
        {HOME_GRAMMAR_TITLE}
      </p>
      {content}
    </section>
  );

  if (resolvedState === "error") {
    return card(
      <>
        <p role="alert" className={styles.status}>
          Grammar couldn’t be checked.
        </p>
        {onRetry && (
          <button type="button" onClick={onRetry} className={styles.secondaryAction}>
            Retry
          </button>
        )}
      </>
    );
  }

  if (resolvedState === "loading") {
    return card(
      <p role="status" className={styles.status}>
        Checking grammar…
      </p>
    );
  }

  if (resolvedState === "unavailable" || !progress) {
    return card(
      <p role="status" className={styles.status}>
        Grammar is not available for this course yet.
      </p>
    );
  }

  const gates = progressGates(progress);
  const nextLesson = recommendedNextLesson(
    progress.catalog,
    progress.progress,
    (lesson) => lessonAccess(progress.catalog, gates, lesson).allowed
  );
  const dueCount = progress.progress.filter((entry) => entry.due).length;
  const coveredCount = progress.progress.filter((entry) => entry.covered).length;
  const authoredEntries = progress.progress.filter((entry) => !entry.referenceOnly);
  const allAuthoredComplete =
    progress.catalog.lessons.length > 0 &&
    authoredEntries.length > 0 &&
    authoredEntries.every((entry) => entry.covered);
  const referenceOnly = progress.progress.length > 0 && authoredEntries.length === 0;
  const noAuthoredLessons = !referenceOnly && progress.catalog.lessons.length === 0;
  const title = noAuthoredLessons
    ? "Grammar lessons"
    : referenceOnly
      ? "Grammar reference"
      : nextLesson
        ? nextLesson.title
        : dueCount > 0
          ? "Review grammar"
          : allAuthoredComplete
            ? "All authored lessons complete"
            : "Continue grammar";
  const covered = coveredCount + " concept" + (coveredCount === 1 ? "" : "s") + " covered";
  const description = noAuthoredLessons
    ? "No grammar lessons are available for this course yet."
    : referenceOnly
      ? "Browse explanations; this course has no scheduled lessons."
      : nextLesson
        ? dueCount > 0
          ? covered + " · " + dueCount + " due"
          : coveredCount === 0
            ? null
            : covered
        : dueCount > 0
          ? dueCount + " concept" + (dueCount === 1 ? "" : "s") + " due"
          : allAuthoredComplete
            ? covered
            : "Complete an earlier lesson to unlock the next concept.";

  return card(
    <>
      <p className={styles.title}>{title}</p>
      {description && <p className={styles.description}>{description}</p>}
      {progress.catalog.fixture && <p className={styles.badge}>Preview</p>}
      <div className={styles.actions}>
        {nextLesson ? (
          <Link href={"/grammar/lessons/" + nextLesson.lessonId} className={styles.primaryAction}>
            Start lesson
          </Link>
        ) : (
          <Link href="/grammar" className={styles.primaryAction}>
            Open grammar
          </Link>
        )}
        {dueCount > 0 && (
          <Link href="/grammar/review" className={styles.secondaryAction}>
            Review now
          </Link>
        )}
        {nextLesson && (
          <Link href="/grammar" className={styles.secondaryAction}>
            View grammar
          </Link>
        )}
      </div>
    </>
  );
}
