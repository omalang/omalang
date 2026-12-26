"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNextBuild } from "@/hooks/useNextBuild";
import { getStoredLanguage, grammarLinkLanguage, type LanguageCode } from "@/lib/content";
import { GrammarRouteState, useGrammarTitle } from "./GrammarRouteState";
export { GRAMMAR_UNAVAILABLE_TITLE, GrammarBackLink, GrammarRouteState, useGrammarTitle } from "./GrammarRouteState";
import { loadGrammarProgress, progressGates, type GrammarProgress } from "@/lib/grammarSession";
import { useLearningMode } from "@/lib/courseGatingState";
import { grammarGatesFor } from "@/lib/learningMode";
import { resolveGrammarPublication, type GrammarCatalog, type GrammarCatalogLesson } from "@/lib/grammarCatalog";
import { describeMissingFacets, type GrammarAccess } from "@/lib/grammarGates";
import { omalangDevGrammar } from "@/lib/grammarPublication";
import { isNativeShell } from "@/lib/nativeShell";
import { pageGrammarGrant, type GrammarGrant } from "@/lib/offline/grammarIdentity";
import { previewBuild } from "@/lib/previewBuild";
import styles from "./ForestGrammar.module.css";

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
  return resolveGrammarPublication(language).unpublished ? "unavailable" : "offline";
}

function usesGrammarController(language: LanguageCode): boolean {
  return language !== "fi" && Boolean(resolveGrammarPublication(language).pointerPath);
}

/**
 * Load the selected course once per route identity. A monotonically increasing
 * request token keeps an older language or route response from replacing the
 * current state when navigation and retry happen close together.
 */
export function useGrammarProgress(reloadKey?: string, checkLanguage?: LanguageCode | null): GrammarProgressResult {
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
    const guarded = usesGrammarController(code);
    const studyController = guarded && omalangDevGrammar() && !isNativeShell() && typeof navigator !== "undefined"
      ? navigator.serviceWorker?.controller
      : undefined;
    const isCurrentRequest = () => mountedRef.current && requestRef.current === requestId &&
      (!studyController || navigator.serviceWorker?.controller === studyController);
    let grant: GrammarGrant | undefined;
    try {
      if (guarded && !studyController) {
        grant = await pageGrammarGrant(code, true);
        if (!isCurrentRequest()) return;
        if (!grant?.current()) {
          setState("unavailable");
          return;
        }
      }
      const loaded = await loadGrammarProgress(code, studyController ?? undefined);
      if (!isCurrentRequest()) return;
      if (grant && !grant.current()) {
        setState("unavailable");
        return;
      }
      setProgress(loaded);
      setState(settledGrammarRouteState(code, loaded !== null, browserIsOffline()));
    } catch {
      if (!isCurrentRequest()) return;
      if (guarded && !studyController && !grant?.current()) {
        setState("unavailable");
        return;
      }
      setState(browserIsOffline() ? "offline" : "error");
    }
  }, []);

  useEffect(() => {
    const linked = checkLanguage === undefined ? grammarLinkLanguage(reloadKey) : checkLanguage;
    const code = linked ?? getStoredLanguage();
    setLanguage(code);
    const serviceWorkers = usesGrammarController(code) && typeof navigator !== "undefined"
      ? navigator.serviceWorker
      : undefined;
    const recheck = () => { void load(code); };
    serviceWorkers?.addEventListener("controllerchange", recheck);
    recheck();
    return () => {
      serviceWorkers?.removeEventListener("controllerchange", recheck);
      requestRef.current += 1;
    };
  }, [load, reloadKey, checkLanguage]);

  const retry = useCallback(() => {
    if (language) void load(language);
  }, [language, load]);

  // Every grammar route reads the learning mode through its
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

/**
 * A blocked activity explains what to finish first, even on direct entry.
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
            <Link className={styles.primaryAction} data-look-action="main" href={goTo}>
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

export function GrammarFixtureNotice({ catalog }: { catalog: GrammarCatalog }) {
  // A preview build has no account, so it always says where progress goes.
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
