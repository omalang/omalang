"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import { getStoredLanguage, type LanguageCode } from "@/lib/content";
import { curlyQuotes } from "@/lib/curlyQuotes";
import { loadGrammarProgress, progressGates, type GrammarProgress } from "@/lib/grammarSession";
import { useLearningMode } from "@/lib/courseGatingState";
import { grammarGatesFor } from "@/lib/learningMode";
import { GRAMMAR_CATALOG_POINTER_PATH, GRAMMAR_UNPUBLISHED_LANGUAGES, type GrammarCatalog, type GrammarCatalogLesson } from "@/lib/grammarCatalog";
import { describeMissingFacets, type GrammarAccess } from "@/lib/grammarGates";
import { previewBuild } from "@/lib/previewBuild";
import styles from "./ForestGrammar.module.css";

const asAuthored = (title: string) => title;

/**
 * How a grammar title displays: under the next build with curly quotes, by
 * the lake card's rule ('minä' shows as ‘minä’); today's as authored. The
 * content keeps its straight quotes.
 */
export function useGrammarTitle(): (title: string) => string {
  return useNextBuild() ? curlyQuotes : asAuthored;
}

function BackChevron() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d="M14.5 6l-6 6 6 6" />
    </svg>
  );
}

/**
 * The way back at the top of a grammar screen. Today's reads "← label"; the
 * next build's is a pathway screen's: a chevron, then the label.
 */
export function GrammarBackLink({ href, label }: { href: string; label: string }) {
  const nextBuild = useNextBuild();
  return (
    <Link className={styles.backLink} href={href}>
      {nextBuild ? (
        <>
          <BackChevron />
          {label}
        </>
      ) : (
        `← ${label}`
      )}
    </Link>
  );
}

export type GrammarRouteState = "loading" | "ready" | "unavailable" | "error" | "offline";

export interface GrammarProgressResult {
  language: LanguageCode | null;
  progress: GrammarProgress | null;
  state: GrammarRouteState;
  retry: () => void;
}

export interface GrammarHomeGuidance {
  dueCount: number;
  coveredCount: number;
  firstSession: boolean;
  hasSchedulableLessons: boolean;
  allAuthoredLessonsComplete: boolean;
  title: string;
  /** Null when the title and the actions already say it. */
  description: string | null;
  showPracticeAction: boolean;
}

/** Keep the home recommendation truthful when a catalogue has no lesson path. */
export function grammarHomeGuidance(
  progress: GrammarProgress,
  nextLesson: GrammarCatalogLesson | null,
): GrammarHomeGuidance {
  const dueCount = progress.progress.filter((entry) => entry.due).length;
  const coveredCount = progress.progress.filter((entry) => entry.covered).length;
  const authoredLessons = progress.catalog.lessons.filter((lesson) => {
    const concept = progress.catalog.concepts.find((entry) => entry.conceptId === lesson.conceptId);
    return concept?.publicationForm !== "reference_only";
  });
  const hasSchedulableLessons = authoredLessons.length > 0;
  const referenceOnlyCatalogue =
    progress.catalog.concepts.length > 0 &&
    progress.catalog.concepts.every((concept) => concept.publicationForm === "reference_only");
  const firstSession = hasSchedulableLessons && coveredCount === 0;
  const allAuthoredLessonsComplete =
    hasSchedulableLessons &&
    authoredLessons.every((lesson) =>
      progress.lessonCompletions.some((completion) => completion.lesson_id === lesson.lessonId),
    );

  if (nextLesson) {
    return {
      dueCount,
      coveredCount,
      firstSession,
      hasSchedulableLessons,
      allAuthoredLessonsComplete,
      title: nextLesson.title,
      description: `Lesson ${nextLesson.sequence} introduces the next grammar distinction.`,
      showPracticeAction: false,
    };
  }
  if (dueCount > 0) {
    return {
      dueCount,
      coveredCount,
      firstSession,
      hasSchedulableLessons,
      allAuthoredLessonsComplete,
      title: "Review is ready",
      description: `${dueCount} concept${dueCount === 1 ? " is" : "s are"} due for review.`,
      showPracticeAction: false,
    };
  }
  if (!hasSchedulableLessons) {
    return {
      dueCount,
      coveredCount,
      firstSession,
      hasSchedulableLessons,
      allAuthoredLessonsComplete,
      title: referenceOnlyCatalogue
        ? "Grammar reference"
        : "No grammar lessons are available for this course yet",
      description: referenceOnlyCatalogue
        ? "Explanations only; no scheduled lessons."
        : null,
      showPracticeAction: false,
    };
  }
  if (allAuthoredLessonsComplete) {
    return {
      dueCount,
      coveredCount,
      firstSession,
      hasSchedulableLessons,
      allAuthoredLessonsComplete,
      title: "All authored lessons complete",
      description: null,
      showPracticeAction: true,
    };
  }
  if (firstSession) {
    return {
      dueCount,
      coveredCount,
      firstSession,
      hasSchedulableLessons,
      allAuthoredLessonsComplete,
      title: "Start with a lesson",
      description: "Complete a lesson before review becomes available.",
      showPracticeAction: false,
    };
  }
  return {
    dueCount,
    coveredCount,
    firstSession,
    hasSchedulableLessons,
    allAuthoredLessonsComplete,
    title: "Keep practising covered grammar",
    description: "Review practice is optional while your covered concepts are not due.",
    showPracticeAction: true,
  };
}

type GrammarPrerequisiteGuidanceItem =
  | { kind: "unavailable"; key: string }
  | { kind: "known"; key: string; conceptId: string; title: string; lessonId?: string };

/** Explain which published concept currently blocks a locked grammar concept. */
export function GrammarPrerequisiteGuidance({
  progress,
  conceptId,
}: {
  progress: GrammarProgress;
  conceptId: string;
}) {
  const shown = useGrammarTitle();
  const concept = progress.catalog.concepts.find((entry) => entry.conceptId === conceptId);
  const summary = progress.progress.find((entry) => entry.conceptId === conceptId);

  if (
    !concept ||
    !summary ||
    concept.publicationForm === "reference_only" ||
    summary.referenceOnly ||
    summary.covered ||
    summary.unlocked
  ) {
    return null;
  }

  const items: GrammarPrerequisiteGuidanceItem[] = [];
  const seenPrerequisiteIds = new Set<string>();
  let hasUnavailablePrerequisite = false;

  for (const prerequisiteId of concept.prerequisiteIds) {
    if (seenPrerequisiteIds.has(prerequisiteId)) continue;
    seenPrerequisiteIds.add(prerequisiteId);

    const prerequisite = progress.catalog.concepts.find((entry) => entry.conceptId === prerequisiteId);
    const prerequisiteProgress = progress.progress.find((entry) => entry.conceptId === prerequisiteId);
    if (!prerequisite || !prerequisiteProgress) {
      hasUnavailablePrerequisite = true;
      continue;
    }
    if (prerequisiteProgress.covered) continue;

    const title = prerequisite.title.trim() || prerequisiteProgress.title.trim();
    if (!title) {
      hasUnavailablePrerequisite = true;
      continue;
    }

    const lesson =
      prerequisiteProgress.unlocked && prerequisiteProgress.nextLessonId
        ? progress.catalog.lessons.find(
            (entry) =>
              entry.lessonId === prerequisiteProgress.nextLessonId &&
              entry.conceptId === prerequisiteId,
          )
        : undefined;

    items.push({
      kind: "known",
      key: "prerequisite:" + prerequisiteId,
      conceptId: prerequisiteId,
      title,
      lessonId: lesson?.lessonId,
    });
  }

  if (hasUnavailablePrerequisite || items.length === 0) {
    items.push({ kind: "unavailable", key: "unavailable-prerequisites" });
  }

  return (
    <section className={styles.stack} aria-label="Prerequisite guidance">
      {items.map((item) =>
        item.kind === "unavailable" ? (
          <p key={item.key} className={styles.prose}>
            Required grammar information is unavailable for this course.
          </p>
        ) : (
          <p key={item.key} className={styles.prose}>
            {item.lessonId ? (
              <>
                Complete <strong>{shown(item.title)}</strong> to unlock this concept.{" "}
                <Link
                  className={styles.textAction}
                  href={"/grammar/lessons/" + encodeURIComponent(item.lessonId)}
                >
                  Start lesson
                </Link>
              </>
            ) : (
              <>
                <strong>{shown(item.title)}</strong> is a prerequisite for this concept.{" "}
                <Link
                  className={styles.textAction}
                  href={"/grammar/concepts/" + encodeURIComponent(item.conceptId)}
                >
                  Read explanation
                </Link>
              </>
            )}
          </p>
        ),
      )}
    </section>
  );
}
function browserIsOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * The route state once the catalogue load returned without throwing. A
 * language the build knows has no grammar yet (unpublished and not listed
 * in the pointer table) is "unavailable" even offline, since no connection
 * could change it; every other language with nothing loaded while offline
 * is "offline", with its Retry, as before.
 */
export function settledGrammarRouteState(language: LanguageCode, loaded: boolean, offline: boolean): GrammarRouteState {
  if (loaded) return "ready";
  if (!offline) return "unavailable";
  const knownUnpublished = GRAMMAR_CATALOG_POINTER_PATH[language] === undefined && GRAMMAR_UNPUBLISHED_LANGUAGES.has(language);
  return knownUnpublished ? "unavailable" : "offline";
}

/**
 * Load the selected course once per route identity. A monotonically increasing
 * request token keeps an older language or route response from replacing the
 * current state when navigation and retry happen close together.
 */
export function useGrammarProgress(reloadKey?: string): GrammarProgressResult {
  const [language, setLanguage] = useState<LanguageCode | null>(null);
  const [progress, setProgress] = useState<GrammarProgress | null>(null);
  const [state, setState] = useState<GrammarRouteState>("loading");
  const requestRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, []);

  const load = useCallback(async (code: LanguageCode) => {
    const requestId = ++requestRef.current;
    setProgress(null);
    setState("loading");
    try {
      const loaded = await loadGrammarProgress(code);
      if (!mountedRef.current || requestRef.current !== requestId) return;
      setProgress(loaded);
      setState(settledGrammarRouteState(code, loaded !== null, browserIsOffline()));
    } catch {
      if (!mountedRef.current || requestRef.current !== requestId) return;
      setState(browserIsOffline() ? "offline" : "error");
    }
  }, []);

  useEffect(() => {
    const code = getStoredLanguage();
    setLanguage(code);
    void load(code);
  }, [load, reloadKey]);

  const retry = useCallback(() => {
    if (language) void load(language);
  }, [language, load]);

  // r5: every grammar route reads the learning mode through its
  // gate context (practice, checks, practice items; lessons take it as an
  // argument). The route stays loading until the mode is decided, and again
  // during an owner recheck, so it never shows a refusal first.
  const mode = useLearningMode(language);
  const gated = useMemo(
    () => (progress ? { ...progress, gates: grammarGatesFor(progressGates(progress), mode) } : null),
    [progress, mode]
  );

  return { language, progress: gated, state: state === "ready" && mode === null ? "loading" : state, retry };
}

/** What every grammar route says when the language has no grammar catalogue. */
export const GRAMMAR_UNAVAILABLE_TITLE = "Grammar isn’t available for this language yet";

interface GrammarRouteStateProps {
  state: Exclude<GrammarRouteState, "ready">;
  loadingLabel: string;
  /** Left out when the page's heading already says it. */
  unavailableTitle?: string;
  unavailableDescription?: string;
  errorTitle?: string;
  errorDescription?: string;
  offlineTitle?: string;
  offlineDescription?: string;
  /** Offered only after a failed load: it can't bring what doesn't exist. */
  onRetry?: () => void;
  backHref?: string;
  backLabel?: string;
  /** An action that leads the actions, before Retry and the way back. */
  children?: ReactNode;
}

/**
 * What a blocked grammar activity shows, including on direct entry: the learner is told what to finish first, and nothing starts.
 */
export function GrammarBlockedState({
  progress,
  access,
  activity,
}: {
  progress: GrammarProgress;
  access: Exclude<GrammarAccess, { allowed: true }> | { allowed: false; reason: "not_reached" };
  activity: "lesson" | "practice" | "check";
}) {
  const nextBuild = useNextBuild();
  const shown = useGrammarTitle();
  const noun = activity === "check" ? "check" : activity;
  if (access.reason === "concept_locked") {
    return (
      <>
        <GrammarRouteState
          state="unavailable"
          loadingLabel=""
          unavailableTitle={`This ${noun} is locked`}
          unavailableDescription="Finish prerequisite lessons first."
        />
        <GrammarPrerequisiteGuidance progress={progress} conceptId={access.conceptId} />
      </>
    );
  }
  if (access.reason === "earlier_lessons") {
    const first = progress.catalog.lessons.find((entry) => entry.lessonId === access.lessonIds[0]);
    const goTo = first ? "/grammar/lessons/" + encodeURIComponent(first.lessonId) : null;
    return (
      <>
        <GrammarRouteState
          state="unavailable"
          loadingLabel=""
          unavailableTitle={`This ${noun} isn’t open yet`}
          unavailableDescription={
            activity === "practice"
              ? first
                ? `Finish “${shown(first.title)}” to open practice.`
                : "Practice opens once you finish this topic’s first lesson."
              : first
                ? `Finish “${shown(first.title)}” first.`
                : "Finish earlier lessons first."
          }
        >
          {/* The next build leads with the way on, as a session's end does. */}
          {nextBuild && first && goTo ? (
            <Link className={styles.primaryAction} href={goTo}>
              Go to “{shown(first.title)}”
            </Link>
          ) : null}
        </GrammarRouteState>
        {!nextBuild && first && goTo && (
          <p>
            <Link href={goTo}>Go to “{first.title}”</Link>
          </p>
        )}
      </>
    );
  }
  if (access.reason === "facets_missing") {
    const needed = describeMissingFacets(progress.catalog, access.missingFacets);
    return (
      <GrammarRouteState
        state="unavailable"
        loadingLabel=""
        unavailableTitle={`This ${noun} is locked`}
        unavailableDescription={`Finish ${needed.map(shown).join(", ")} first.`}
      />
    );
  }
  if (access.reason === "not_reached") {
    return (
      <GrammarRouteState
        state="unavailable"
        loadingLabel=""
        unavailableTitle="This check isn’t ready yet"
        unavailableDescription="It opens after the lesson it follows. Continue with your next grammar lesson."
      />
    );
  }
  return (
    <GrammarRouteState
      state="unavailable"
      loadingLabel=""
      unavailableTitle={`This ${noun} is not available`}
      unavailableDescription="Choose from the grammar map to continue."
    />
  );
}

export function GrammarRouteState({
  state,
  loadingLabel,
  unavailableTitle,
  unavailableDescription,
  errorTitle = "Grammar couldn’t load",
  errorDescription = "Check your connection and try again.",
  offlineTitle = "You’re offline",
  offlineDescription = "Previously loaded grammar stays usable. Reconnect to load this page.",
  onRetry,
  backHref = "/grammar",
  backLabel = "Back to grammar",
  children,
}: GrammarRouteStateProps) {
  if (state === "loading") {
    return (
      <p role="status" aria-live="polite" className={styles.state}>
        {loadingLabel}
      </p>
    );
  }

  const offline = state === "offline";
  const error = state === "error";
  const title = offline ? offlineTitle : error ? errorTitle : unavailableTitle;
  const description = offline ? offlineDescription : error ? errorDescription : unavailableDescription;
  return (
    <section className={styles.statePanel} aria-live="polite" data-settled="grammar-state">
      {title && (
        <>
          <p className={styles.eyebrow}>{offline ? "Offline" : error ? "Couldn’t connect" : "Not available"}</p>
          <h2 className={styles.title}>{title}</h2>
        </>
      )}
      {description && <p className={styles.lead}>{description}</p>}
      <div className={styles.actions}>
        {children}
        {onRetry && (offline || error) && (
          <button type="button" className={styles.primaryAction} onClick={onRetry}>
            Retry
          </button>
        )}
        <Link className={styles.secondaryAction} href={backHref}>
          {backLabel}
        </Link>
      </div>
    </section>
  );
}

export function GrammarFixtureNotice({ catalog }: { catalog: GrammarCatalog }) {
  // a preview build has no account, so it always says where progress goes.
  const localOnly = previewBuild();
  if (!catalog.fixture && !catalog.preview && !localOnly) return null;
  return (
    <aside className={styles.fixture}>
      <strong>Preview</strong>
      {catalog.reviewStatus === "unreviewed" && " · Unreviewed: not yet checked by a reviewer"}
      {localOnly && <p>Preview build: progress stays on this device.</p>}
    </aside>
  );
}

/** The Unreviewed badge, for a lesson whose review state is "unreviewed". */
export function GrammarReviewBadge({ unreviewed }: { unreviewed: boolean }) {
  if (!unreviewed) return null;
  return (
    <span className={styles.status} data-review-status="unreviewed">
      Unreviewed
    </span>
  );
}
