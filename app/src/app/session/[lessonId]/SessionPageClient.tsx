"use client";
import { playerMember, verifySimpleMembers } from "@/lib/teaching";
import { learnFinished } from "@/lib/sessionProgress";
import { sessionPraise } from "@/lib/sessionPraise";
import { UkrainianTextRuns } from "@/components/UkrainianTextRuns";
import { CheckpointStorageRecovery } from "@/components/CheckpointStorageRecovery";
import { requestPersistentStorage } from "@/lib/persistentStorage";

import { Suspense, cloneElement, createContext, useContext, useEffect, useMemo, useState, useCallback, useRef, type ReactElement, type ReactNode } from "react";
import { lessonSuccessor } from "@/lib/simpleTreeContinuity";
import { useRouter, useSearchParams } from "next/navigation";
import { useRouteId } from "@/lib/offline/routeId";
import Link from "next/link";
import {
  loadIndex,
  loadChunk,
  getStoredLanguage,
  displayTarget,
  getStoredLearnCount,
  resolveSessionLesson,
  findLessonMeta,
  isUnitSessionId,
  isUnitLearnSessionId,
  isCustomSessionId,
  isReadingSessionId, isMissedSessionId,
  lessonLinkLanguage,
  canonicalSessionRouteId,
  isDailySessionId,
  LEARN_COUNT_OPTIONS,
  type Lesson,
  type LessonMember,
  type LessonMeta,
  type LanguageCode,
  ContentOfflineMissError,
  ContentVersionChangedError,
} from "@/lib/content";
import { hydrateNids, resolveCustomSessionLesson, resolveMissedSessionLesson } from "@/lib/customLesson";
import {
  createBeginnerTrailLessons,
  isBeginnerLessonId,
  loadBeginnerPath,
  resolveBeginnerSessionLesson,
} from "@/lib/beginnerPath";
import {
  loadDailySession,
  parseDailySessionRequest,
} from "@/lib/dailySessionLoader";
import {
  deriveStableDailySelection,
  forkDailySelectionBinding,
  isDailySelectionCurrent,
  requireDailySelectionRevision,
  type DailySelectionBinding,
} from "@/lib/dailySelectionSnapshot";
import { buildUnitLearnPool, loadUnitLearnSnapshot } from "@/lib/unitLearn";
import { knownSet, dueNids, filterReported, learningStepByNid, progressEpoch } from "@/lib/scheduler";
import { sample } from "@/lib/random";
import { ReviewCard, ReviewRatingGuideProvider, reviewScheduleExplainer } from "@/components/ReviewCard";
import {
  GauntletCard,
  GauntletSteps,
  KnownButton,
  McExercise,
  TypedExercise,
  GenderExercise,
  genderKnownShortcut,
  type McAttemptResult,
  type TypedAttemptResult,
  type GenderAttemptResult,
} from "@/components/GauntletCard";
import { buildScopedMcPool, type McPoolEntry } from "@/lib/distractors";
import {
  initQueue,
  initTermProgress,
  advance,
  gauntletStepSequence,
  markKnown,
  pickNextIndex,
  type GauntletStep,
  type TermProgress,
} from "@/lib/gauntlet";
import {
  rollAppearanceForTypes,
  appearanceHistoryEntry,
  type ReviewAppearance,
  type ReviewAppearanceHistoryEntry,
} from "@/lib/reviewEngine";
import { type ReviewSessionMode } from "@/lib/settings";
import { plainYou } from "@/lib/displayGloss";
import {
  exerciseTypesFromReviewMode,
  getStoredExerciseTypes,
  resolveExerciseTypes,
  reviewModeFromExerciseTypes,
  serializeExerciseTypes,
  type ExerciseTypeSelection,
} from "@/lib/exerciseTypes";
import {
  appendPreparedAttempt,
  appendReportError,
  buildAttemptEvent,
  loadEventLog,
  getEventLanguage,
  lockEventLanguage,
  unlockEventLanguage,
  type AttemptEvent,
  type Rating,
} from "@/lib/events";
import { accountChanges } from "@/lib/localNamespace";
import type { CommitUndoKnown } from "@/lib/knownUndo";
import { ExerciseCheckpointProvider } from "@/components/ExerciseCheckpoint";
import { matchesResumeTarget, resumeLaunch } from "@/lib/sessionResumeTarget";
import { SessionResumeBoundary } from "@/components/SessionResumeBoundary";
import {
  createFreshLearnRuntime,
  createSessionLeaving,
  discardLearnSlot,
  inspectLearnProgressRecovery,
  inspectLearnResume,
  restoreLearnRuntime,
  type LearnResumeInspection,
  type LearnSelectionSnapshot,
  type SessionCheckpointRuntime,
  type SessionLeaving,
} from "@/lib/sessionCheckpointRuntime";
import type {
  DailyRequestState,
  DailySessionCheckpointStateV1,
  LearnSessionCheckpointStateV1,
  ReviewSessionCheckpointStateV1,
} from "@/lib/sessionCheckpointState";
import {
  createFreshDailyRuntime,
  discardDailySlot,
  inspectDailyProgressRecovery,
  inspectDailyResume,
  restoreDailyRuntime,
  type DailyCheckpointRuntime,
  type DailyResumeInspection,
  type DailySelectionSnapshot,
} from "@/lib/sessionDailyCheckpointRuntime";
import {
  createFreshReviewRuntime,
  discardReviewSlot,
  inspectReviewProgressRecovery,
  inspectReviewResume,
  restoreReviewRuntime,
  type ReviewCheckpointRuntime,
  type ReviewEngineResolution,
  type ReviewResumeInspection,
  type ReviewSelectionSnapshot,
} from "@/lib/sessionReviewCheckpointRuntime";
import { CheckpointStoreError } from "@/lib/checkpointStore";
import { QueuedBehindFailedWriteError } from "@/lib/optimisticAdvance";
import { useStoredStudyPace, useQuickReviewActive } from "@/hooks/useStudyPace";
import { getStoredImmediateReviewEnabled } from "@/lib/studyPreferences";
import { useQuickReviewChange } from "@/components/QuickReviewOverrideConfirm";
import { reviewPaceLabel, reviewTimingNote } from "@/lib/reviewTiming";
import { PaceProvider, QuickReviewSwitch } from "@/components/Pace";
import { InReviewContext } from "@/components/KnownSchedulingHint";
import { PaceMenuItem } from "@/components/PaceMenuItem";
import { TodaysWords } from "@/components/TodaysWords";
import { ReportAppProblemMenuItem } from "@/components/ReportProblem";
import { cardTargetParts } from "@/lib/gender";
import { joinMarker } from "@/lib/joinedArticle";
import { ReportErrorButton } from "@/components/ReportError";
import { CardAudioButton } from "@/components/CardAudioButton";
import { useCardAudioSession } from "@/lib/audio/armed";
import { push, fullSync } from "@/lib/sync";
import { useSendOnLeave } from "@/lib/useSendOnLeave";
import { ZeroDueState } from "@/components/EmptyState";
import { deriveCoursePath } from "@/lib/pathOrder";
import {
  isReviewedPathwayPreview,
  loadPathwayPreview,
  nextLessonOnPathway,
} from "@/lib/pathwayPreview";
import { createPathwaySessionTrail } from "@/lib/pathwaySessionTrail";
import { SavedPlaceOffline } from "@/components/SavedPlaceOffline";
import { SessionExitControl, SessionExitFailureAlert, useSessionExit } from "@/components/SessionExitControl";
import { hasSavedPlace } from "@/lib/sessionCheckpointRuntime";
import { SessionSettingsMenuItem } from "@/components/SessionSettingsMenuItem";
import { SessionStageBar } from "@/components/SessionStageBar";
import { SessionCompletionActions } from "@/components/SessionCompletionActions";
import { CompletionActionGroup } from "@/components/CompletionActionGroup";
import { ModalitySuspensionControl } from "@/components/ModalitySuspensionControl";
import { CompletionReturnLink } from "@/components/CompletionReturnLink";
import { DailyCompletionAction } from "@/components/DailyCompletionAction";
import { CompletionPathwayReveal } from "@/components/CompletionPathwayReveal";
import { SessionCourseGate } from "@/components/SessionCourseGate";
import { GuidedLessonSwitch } from "@/components/GuidedLessonSwitch";
import { defaultGuidedRuntimeDeps, type GuidedRuntime } from "@/lib/guidedRuntime";
import { PlayOrderSession as PlayOrderPlayer, type PlayOrderLaunch, type PlayOrderSessionProps } from "@/components/PlayOrderSession";
import { AndroidUpdateLearnOpened } from "@/components/AndroidUpdate";
import { markAndroidUpdateOpened } from "@/lib/androidUpdate";
import { useSessionEndContext } from "@/components/SessionEndContext";
import { CompletionTrail } from "@/components/CompletionTrail";
import { SessionKnownSummary } from "@/components/SessionKnownSummary";
import {
  typingAvailableNow,
  TYPING_MODALITY,
} from "@/lib/suspendableModalities";
import {
  useModalitySuspension,
  useTypingAvailable,
} from "@/lib/useModalitySuspension";
import {
  SessionProgressBar,
  dailySessionProgress,
  reviewSessionProgress,
} from "@/components/SessionProgressBar";
import styles from "@/components/ForestStudy.module.css";
import lakelandStyles from "@/components/LakelandLesson.module.css";
import { LessonMiniTrail } from "@/components/LakelandLessonHeader";
import {
  LakelandSessionLoading,
  LakelandStepsProvider,
  useLakelandSteps,
} from "@/components/LakelandSessionViews";
/** The start page loads this file, and the views with it, while the welcome is read. */
export { loadLakelandSteps } from "@/components/LakelandSessionViews";
import { useNextBuild } from "@/hooks/useNextBuild";
import { useReviewMix, type ReviewMixControl } from "@/hooks/useReviewMix";
import type { MixExtra } from "@/lib/reviewMix";
import {
  getSessionReturnTarget, sessionEndReturnLabel,
  parseSessionNavigation,
  parseSessionPathwayId,
  sessionPlayMode,
  type ParsedSessionNavigation,
  type SessionReturnTarget,
} from "@/lib/sessionNavigation";
import { markedAlreadyKnewLine } from "@/lib/sessionCopy";
import {
  buildPathwayLearnPool,
  filterFoundationsMembers,
  lessonInjections,
  loadCoreInjections,
  loadFoundationsPolish,
  type FoundationsPolishData,
} from "@/lib/coreInjections";
import { immediateReviewStepPayload } from "@/lib/learningSteps";
import { getRoundUpOffer, type RoundUpOffer } from "@/lib/roundUp";
import { RoundUpPrompt } from "@/components/RoundUpPrompt";

function classicExerciseAudioText(member: LessonMember, lang: string): string {
  const parts = cardTargetParts(member, lang);
  return joinMarker(parts.article ?? parts.infinitiveMarker, parts.value);
}

type SessionMode = "learn" | "review";

interface RoundUpChoice {
  offer: RoundUpOffer;
  lesson: Lesson;
  reviewMembers: LessonMember[];
  learnTerms: LessonMember[];
  mcPool: McPoolEntry[];
  immediateReviewNids: Set<string>;
  dailyPlanRevision?: number;
  dailySelectionBinding?: DailySelectionBinding;
  dailySelectionSnapshot?: DailySelectionSnapshot;
  dailyAttemptEvents?: AttemptEvent[];
}

/** A compiled course lesson id: a ULID plus the language code. */
const COURSE_LESSON_ID = /^[0-9A-HJKMNP-TV-Z]{26}:[a-z]{2,3}$/;

/*
 * The Lakeland session end (next build) is a chunk of its own, so lesson load
 * does not grow and a session without the flag never fetches it. With the
 * flag it is fetched once the lesson is loaded and in use (the learner's
 * first touch or key) and the page is idle, so the end shows at once; were
 * that fetch to fail (offline from the start), the end falls back to today's.
 */
type LakelandSessionEndModule = typeof import("@/components/LakelandSessionEnd");
let lakelandSessionEnd: LakelandSessionEndModule | null = null;
let lakelandSessionEndLoad: Promise<LakelandSessionEndModule> | null = null;

function loadLakelandSessionEnd(): Promise<LakelandSessionEndModule> {
  lakelandSessionEndLoad ??= import("@/components/LakelandSessionEnd").then(
    (module) => (lakelandSessionEnd = module),
    (error: unknown) => {
      lakelandSessionEndLoad = null;
      throw error;
    }
  );
  return lakelandSessionEndLoad;
}

/**
 * Fetch the Lakeland end in the background once a session engine has mounted
 * a live card and the learner has started on it: off the lesson-load path,
 * before its end.
 */
function usePrefetchLakelandSessionEnd(ready: boolean): void {
  const { nextBuild } = useSessionEndContext();
  useEffect(() => {
    if (!nextBuild || !ready || lakelandSessionEnd) return;
    let idle: number | null = null;
    let timer: number | null = null;
    const prefetch = () => void loadLakelandSessionEnd().catch(() => undefined);
    const stopListening = () => {
      window.removeEventListener("pointerdown", start);
      window.removeEventListener("keydown", start);
    };
    function start() {
      stopListening();
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(prefetch, { timeout: 5000 });
      else timer = window.setTimeout(prefetch, 300);
    }
    window.addEventListener("pointerdown", start, { passive: true });
    window.addEventListener("keydown", start);
    return () => {
      stopListening();
      if (idle !== null) window.cancelIdleCallback(idle);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [nextBuild, ready]);
}

/**
 * Which end a session shows: "off" (today's), the Lakeland end once its
 * module is here ("ready"), "loading" until then, or "failed" (today's).
 */
type LakelandSessionEndState =
  | { readonly kind: "off" | "loading" | "failed" }
  | { readonly kind: "ready"; readonly module: LakelandSessionEndModule };

function useLakelandSessionEnd(): LakelandSessionEndState {
  const { nextBuild } = useSessionEndContext();
  const [loaded, setLoaded] = useState<LakelandSessionEndModule | "failed" | null>(() => lakelandSessionEnd);
  useEffect(() => {
    if (!nextBuild || lakelandSessionEnd) return;
    let live = true;
    loadLakelandSessionEnd().then(
      (module) => { if (live) setLoaded(module); },
      () => { if (live) setLoaded("failed"); }
    );
    return () => { live = false; };
  }, [nextBuild]);
  if (!nextBuild) return { kind: "off" };
  if (loaded === "failed") return { kind: "failed" };
  return loaded ? { kind: "ready", module: loaded } : { kind: "loading" };
}

/** The cards of grammar and sentences in a Review: a chunk of their own, fetched only when the link asks for some. */
type ReviewExtraCardComponent = typeof import("@/components/ReviewExtraCard").ReviewExtraCard;

/** What a Review's word session needs to put the other kinds between its cards. */
interface ReviewExtras {
  readonly control: ReviewMixControl;
  readonly Card: ReviewExtraCardComponent;
}

function useReviewExtras(input: Parameters<typeof useReviewMix>[0]): { ready: boolean; extras: ReviewExtras | null } {
  const { other } = input;
  const asked = other !== undefined && other.grammar + other.sentences > 0;
  const control = useReviewMix(input);
  const [card, setCard] = useState<{ Card: ReviewExtraCardComponent | null } | null>(null);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    import("@/components/ReviewExtraCard").then(
      ({ ReviewExtraCard }) => { if (live) setCard({ Card: ReviewExtraCard }); },
      // Without their cards the words still come.
      () => { if (live) setCard({ Card: null }); },
    );
    return () => { live = false; };
  }, [asked]);
  return {
    ready: !asked || (control.ready && card !== null),
    extras: asked && control.ready && card?.Card ? { control, Card: card.Card } : null,
  };
}

/** What the progress of a mixed Review counts. */
const REVIEW_ITEMS = { one: "item", other: "items" } as const;

/** The canvas the Lakeland end rests on while it finishes loading. */
function LakelandSessionEndPending() {
  return <main aria-busy="true" className="min-h-dvh w-full flex-1" style={{ background: "var(--lk-canvas)" }} />;
}

/**
 * "Loading session…" and its kin ("Continuing…", "Finishing…"), with the way
 * out; in the next build, the Lakeland page with its header's ×.
 */
function SessionLoading({
  target,
  onBeforeExit,
  text = "Loading session…",
  card,
}: {
  target: SessionReturnTarget;
  onBeforeExit?: () => Promise<void>;
  text?: string;
  /** False where the session's end follows, not a card. */
  card?: boolean;
}) {
  const lakeland = useNextBuild();
  if (lakeland) {
    const exit = <SessionExitControl target={target} onBeforeExit={onBeforeExit} variant="lakeland" />;
    return (
      <LakelandSessionLoading
        text={text}
        card={card}
        exit={onBeforeExit ? <Running>{exit}</Running> : exit}
      />
    );
  }
  return (
    <main className={`${styles.page} mx-auto flex w-full flex-1 flex-col items-center justify-center gap-4 px-4 py-8`}>
      <SessionExitControl target={target} onBeforeExit={onBeforeExit} />
      <p className="text-sm text-(--color-text-dim)">{text}</p>
    </main>
  );
}

/** Around a running session's own waits: their × saves the step first and can fail, so it is not yet leaving (useSessionLeaving). */
function Running({ children }: { children: ReactNode }) {
  return <div className="contents" data-session-running="">{children}</div>;
}

/**
 * Whether this is the × of a session that has not started: the one of every loading screen (the guest's entry, the
 * course gate, the Guided choice, this page's own, a play order that is opening), but not of a running session's.
 */
function leavesBeforeStart(target: Element | null): boolean {
  const exit = target?.closest?.('main[data-lk-page="loading"] a[href]');
  return !!exit && (!!exit.closest('[data-play-order="loading"]') || !exit.closest("[data-session-running]"));
}

const SessionLeavingContext = createContext<SessionLeaving | undefined>(undefined);

/**
 * Whether the learner has left this session: the × was tapped while it was starting, the browser went to another
 * address (Back), the page was closed, or the session's address is gone from the app. A redraw, a hidden tab, another
 * tab and Strict Mode's second start are none of these. Only the session's first save asks for it. Whoever comes back
 * to the page as it was (Forward, or a page the browser kept) has not left.
 */
export function useSessionLeaving(routeKey: string): SessionLeaving {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const leaving = useMemo(createSessionLeaving, [routeKey]);
  useEffect(() => {
    // Strict Mode cleans up and starts again at once, before anything can ask.
    leaving.stay();
    const address = () => window.location.pathname + window.location.search;
    const own = address();
    const onPopState = () => { if (address() === own) leaving.stay(); else leaving.leave(); };
    const onClick = (event: MouseEvent) => {
      // A click that opens another tab or window leaves this page where it is.
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (leavesBeforeStart(event.target as Element | null)) leaving.leave();
    };
    // Only a page the browser kept: the first show can come after an early tap on the ×.
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) leaving.stay(); };
    window.addEventListener("popstate", onPopState);
    window.addEventListener("pagehide", leaving.leave);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("pagehide", leaving.leave);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("click", onClick, true);
      leaving.leave();
    };
  }, [leaving]);
  return leaving;
}

/** Before the session's route is read nobody knows where it was opened from: the × leads Home. */
const UNREAD_ROUTE_TARGET: SessionReturnTarget = { origin: "home", href: "/", label: "Return to Home" };

/** "Saving your place…", and "Loading…" before the session's route is read. */
function SessionPending({ text, target }: { text: string; target: SessionReturnTarget }) {
  const lakeland = useNextBuild();
  if (lakeland) return <LakelandSessionLoading text={text} exit={<SessionExitControl target={target} variant="lakeland" />} />;
  return <p className="p-8 text-sm text-(--color-text-dim)">{text}</p>;
}

export default function SessionPage() {
  return (
    <Suspense fallback={<SessionPending text="Loading…" target={UNREAD_ROUTE_TARGET} />}>
      <SessionPageInner />
    </Suspense>
  );
}

/** What the whole session page reads: whether the learner has left, and the next build's session views. */
export function SessionProviders({ leaving, children }: { leaving: SessionLeaving; children: ReactNode }) {
  return (
    <SessionLeavingContext.Provider value={leaving}>
      <LakelandStepsProvider>{children}</LakelandStepsProvider>
    </SessionLeavingContext.Provider>
  );
}

function SessionPageInner() {
  const routeId = decodeURIComponent(useRouteId("/session/[lessonId]"));
  const searchParams = useSearchParams();
  const lessonId = canonicalSessionRouteId(routeId);
  let params: URLSearchParams | ReturnType<typeof useSearchParams> = searchParams;
  if (lessonId !== routeId) {
    // These targets identify records in the old course.
    params = new URLSearchParams(searchParams);
    params.delete("resume");
    params.delete("fresh");
    params.delete("lesson");
  }
  const routeKey = `${lessonId}?${params.toString()}`;
  const leaving = useSessionLeaving(routeKey);
  // Recovery choices and all loaded runtime state belong to one exact URL.
  // A key resets them before effects run, including cached client navigation.
  // The next build's session views are fetched from here, alongside the
  // lesson's content (LakelandSessionViews).
  return (
    <SessionProviders leaving={leaving}>
      <SessionCourseGate lessonId={lessonId} params={params}>
        {/* The woven lesson view (F3): a Guided lesson, or this page's Learn session as before. */}
        <GuidedLessonSwitch key={routeKey} lessonId={lessonId} params={params} play={playOrderLearnSession}>
          <SessionPageContent key={routeKey} lessonId={lessonId} searchParams={params} />
        </GuidedLessonSwitch>
      </SessionCourseGate>
    </SessionProviders>
  );
}

/**
 * A lesson's play order in this page's Learn session: the Learn session's
 * page and cards, its Pattern cards in their slots, and the Learn session's end screen.
 */
export function playOrderLearnSession(launch: PlayOrderLaunch) {
  const reviewMode = reviewModeFromExerciseTypes(resolveExerciseTypes(launch.navigation.exerciseTypes ?? getStoredExerciseTypes(), launch.typing));
  const { lesson, navigation } = launch;
  // A Pattern played again from the page after lessons 50 and 100 ends as practice of that Pattern, not as its lesson.
  const replay = lesson.patternReview === true && navigation.origin === "checkpoint";
  const title = replay ? lesson.items?.find((item) => item.itemId === lesson.patternOnly)?.back : undefined;
  return (
    <PlayOrderSession
      {...launch}
      end={(summary, newWords) => (
        <SessionEnd
          lesson={title === undefined ? launch.data.courseLesson : { ...launch.data.courseLesson, title: plainYou(title) }}
          lessonId={launch.pageId}
          language={launch.language}
          results={[]}
          graduatedCount={replay ? null : summary}
          navigation={replay ? { ...navigation, scope: "practice" } : navigation}
          nextLessonId={null}
          reviewMode={reviewMode}
          returnTarget={launch.returnTarget}
          todaysWords={replay ? undefined : { language: launch.language, newWords, listedExample: true }}
        />
      )}
    />
  );
}

/** The play order (components/PlayOrderSession) with the app's own stores, and the page's word on whether the learner has left. */
function PlayOrderSession(props: PlayOrderSessionProps) {
  const leaving = useContext(SessionLeavingContext);
  const [deps] = useState(() => ({ ...defaultGuidedRuntimeDeps({ immediateReviewEnabled: getStoredImmediateReviewEnabled() }), leaving }));
  useEffect(() => {
    lockEventLanguage(props.language);
    return () => unlockEventLanguage();
  }, [props.language]);
  // A course lesson sends as a review does: at its end, when the page is hidden, and once when it is left.
  // Each waits for the runtime's running save first.
  const learnOpened = props.navigation.scope !== "practice" &&
    props.navigation.mode !== "review" &&
    props.lesson.patternReview !== true;
  const learnOpenedRef = useRef(learnOpened);
  learnOpenedRef.current = learnOpened;
  const runtimeRef = useRef<GuidedRuntime | null>(null);
  const onOpened = useCallback((runtime: GuidedRuntime) => {
    runtimeRef.current = runtime;
    if (learnOpenedRef.current) markAndroidUpdateOpened();
  }, []);
  const onSetEnd = useCallback(() => { void push().catch(() => undefined); }, []);
  useEffect(() => {
    const flush = () => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      void runtime.retryWrites().catch(() => undefined).then(() => push()).catch(() => undefined);
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
    };
  }, []);
  useEffect(() => {
    return () => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      queueMicrotask(() => {
        if (!leaving?.left) return;
        void runtime.retryWrites().catch(() => undefined).then(() => fullSync()).catch(() => undefined);
      });
    };
  }, [leaving]);
  return <Running><PlayOrderPlayer {...props} deps={deps} onOpened={onOpened} onSetEnd={onSetEnd} /></Running>;
}

const PRACTICE_LINE = "Practice. Answers don't change your reviews.";

/**
 * What is drawn where a Daily session's title would stand. The stored and
 * planned title stays; a session of one lesson's new words keeps that lesson's name.
 */
export function drawnSessionTitle(title: string): string {
  return title === "Today's session" ? "Review" : title;
}

export function resolveLessonLearnCount(count: ParsedSessionNavigation["count"], unitLearn: boolean): number {
  const requested = Number(count);
  if (unitLearn) {
    return LEARN_COUNT_OPTIONS.find((option) => option === requested) ?? getStoredLearnCount();
  }
  return Number.isFinite(requested) && requested > 0 ? requested : getStoredLearnCount();
}

function SessionPageContent({ lessonId, searchParams }: {
  lessonId: string;
  searchParams: URLSearchParams | ReturnType<typeof useSearchParams>;
}) {
  const router = useRouter();
  const resumeTarget = searchParams.getAll("resume").length > 1 ? "" : searchParams.get("resume");
  // Home's Start fresh names the save it discards.
  const freshTarget = searchParams.getAll("fresh").length > 1 ? "" : searchParams.get("fresh");
  const daily = isDailySessionId(lessonId);
  const navigation = parseSessionNavigation(searchParams);
  const pathwayId = parseSessionPathwayId(searchParams);
  const returnTarget = getSessionReturnTarget(navigation, lessonId);
  const errorReturnTarget: SessionReturnTarget = daily
    ? { origin: "home", href: "/", label: "Return to Home" }
    : returnTarget;
  const dailyParamKey = daily
    ? JSON.stringify([
        searchParams.getAll("review"),
        searchParams.getAll("learn"),
        searchParams.getAll("grammar"),
        searchParams.getAll("sentences"),
        navigation.scope,
      ])
    : "";
  const unitLearn = isUnitLearnSessionId(lessonId);
  // The course gate admitted this address by the same decision. Null (a
  // malformed practice link) plays nothing: the load effect refuses it.
  const playMode = sessionPlayMode(lessonId, searchParams);
  const refused = !daily && playMode === null;
  const mode: SessionMode = playMode ?? "learn";
  const countParam = navigation.count;
  // Library "Practice" (ahead-of-schedule rehearsal): a review session whose
  // pool is every already-LEARNED note in the lesson regardless of due date,
  // and whose outcomes are NON-RECORDING (logged but excluded from FSRS
  // replay). See the poolMembers/record decision block in the load effect.
  const practice = navigation.scope === "practice";
  // Freeze modality capabilities once for the lifetime of this session.
  // Settings changes affect the next plan, never an in-flight queue.
  const sessionPlanKey = `${lessonId}?${searchParams.toString()}`;
  // FROZEN at plan time, via typingAvailableNow(), so a suspension started
  // BEFORE the session is honoured when the plan is built. This value shapes
  // the Learn gauntlet's step ladder, which must not be rewritten underneath
  // an in-flight queue. See typingLive below.
  const typingEnabled = useMemo(typingAvailableNow, [sessionPlanKey]);
  // LIVE. Review appearances are rolled per card, so a suspension can take
  // effect from the very next card with no queue surgery: rollAppearance
  // already degrades fully on this flag, so the existing typing-off fallback
  // is inherited rather than a second one invented.
  const typingLive = useTypingAvailable(typingEnabled);
  // Review exercise types, from most to least specific:
  //   1. &xt=      the exact toggle set the launcher chose
  //   2. &rmode=   a legacy single-mode link, migrated onto the toggle set
  //   3. stored    this device's persisted toggles (itself migrated from the
  //                legacy single-mode preference on first read)
  // Typing availability vetoes `typed` in every case — see resolveExerciseTypes.
  // The veto uses the LIVE value, so a mid-session suspension drops typed
  // review cards from the next card, matching the per-card degradation the
  // suspension mechanism established. The learner's chosen SET is still frozen
  // for the session (sessionPlanKey); only the typing veto moves.
  const exerciseTypes: ExerciseTypeSelection = useMemo(
    () =>
      resolveExerciseTypes(
        navigation.exerciseTypes ??
          (navigation.rmode
            ? exerciseTypesFromReviewMode(navigation.rmode, typingLive)
            : getStoredExerciseTypes()),
        typingLive
      ),
    [navigation.exerciseTypes, navigation.rmode, sessionPlanKey, typingLive]
  );
  // Single-mode projection, kept only for navigation: completion links still
  // carry &rmode= for older builds and shared URLs. Never drives an exercise.
  const reviewMode: ReviewSessionMode = useMemo(
    () => reviewModeFromExerciseTypes(exerciseTypes),
    [exerciseTypes]
  );

  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [reviewMembers, setReviewMembers] = useState<LessonMember[] | null>(null);
  const [learnTerms, setLearnTerms] = useState<LessonMember[] | null>(null);
  const [mcPool, setMcPool] = useState<McPoolEntry[] | null>(null);
  const [attemptEvents, setAttemptEvents] = useState<AttemptEvent[] | null>(null);
  const [immediateReviewNids, setImmediateReviewNids] = useState<Set<string>>(
    () => new Set()
  );
  const [nextLessonId, setNextLessonId] = useState<string | null>(null);
  const [nextLessonTitle, setNextLessonTitle] = useState<string | null>(null);
  const [dailyLearnLessonId, setDailyLearnLessonId] = useState<string | null>(null);
  const [roundUpChoice, setRoundUpChoice] = useState<RoundUpChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [canRetryLoad, setCanRetryLoad] = useState(false);
  const [savedPlaceOffline, setSavedPlaceOffline] = useState(false);
  const versionRetryRef = useRef<string | null>(null);
  const [sessionLoadAttempt, setSessionLoadAttempt] = useState(0);
  const [contentVersion, setContentVersion] = useState<string | null>(null);
  const [learnResumeInspection, setLearnResumeInspection] =
    useState<Exclude<LearnResumeInspection, {kind: "fresh"}> | null>(null);
  const [learnResumeDecision, setLearnResumeDecision] =
    useState<"resume" | "fresh" | "recovery" | null>(null);
  const [restoredLearn, setRestoredLearn] =
    useState<Extract<LearnResumeInspection, {kind: "resume"}> | null>(null);
  const [learnSelectionSnapshot, setLearnSelectionSnapshot] =
    useState<LearnSelectionSnapshot | null>(null);
  const [reviewResumeInspection, setReviewResumeInspection] =
    useState<Exclude<ReviewResumeInspection, {kind: "fresh"}> | null>(null);
  const [reviewResumeDecision, setReviewResumeDecision] =
    useState<"resume" | "fresh" | "recovery" | null>(null);
  const [restoredReview, setRestoredReview] =
    useState<Extract<ReviewResumeInspection, {kind: "resume"}> | null>(null);
  const [reviewSelectionSnapshot, setReviewSelectionSnapshot] =
    useState<ReviewSelectionSnapshot | null>(null);
  const [dailyResumeInspection, setDailyResumeInspection] =
    useState<Exclude<DailyResumeInspection, {kind: "fresh"}> | null>(null);
  const [dailyResumeDecision, setDailyResumeDecision] =
    useState<"resume" | "fresh" | "recovery" | null>(null);
  const [restoredDaily, setRestoredDaily] =
    useState<Extract<DailyResumeInspection, {kind: "resume"}> | null>(null);
  const [dailySelectionSnapshot, setDailySelectionSnapshot] =
    useState<DailySelectionSnapshot | null>(null);
  const [dailySelectionBinding, setDailySelectionBinding] =
    useState<DailySelectionBinding | null>(null);
  const [dailySelectionNonce, setDailySelectionNonce] = useState(0);
  const dailySelectionRetryCount = useRef(0);
  const [dailyRequestState, setDailyRequestState] =
    useState<DailyRequestState | null>(null);
  const [dailyPlanRevision, setDailyPlanRevision] = useState<number | null>(null);
  const [roundUpAccepted, setRoundUpAccepted] = useState(false);
  const handleDailySelectionChanged = useCallback(() => {
    if (dailySelectionRetryCount.current >= 3) {
      setError("Your progress kept changing while the session was prepared. Return Home and start again.");
      return;
    }
    dailySelectionRetryCount.current++;
    setDailySelectionNonce((value) => value + 1);
  }, []);
  const handleLearnRecoveryRequired = useCallback((
    inspection: Extract<LearnResumeInspection, {kind: "recovery"}>,
  ) => {
    setRestoredLearn(null);
    setLearnResumeInspection(inspection);
    setLearnResumeDecision("recovery");
  }, []);
  const handleReviewRecoveryRequired = useCallback((
    inspection: Extract<ReviewResumeInspection, {kind: "recovery"}>,
  ) => {
    setRestoredReview(null);
    setReviewResumeInspection(inspection);
    setReviewResumeDecision("recovery");
  }, []);  const handleDailyRecoveryRequired = useCallback((
    inspection: Extract<DailyResumeInspection, {kind: "recovery"}>,
  ) => {
    setRestoredDaily(null);
    setDailyResumeInspection(inspection);
    setDailyResumeDecision("recovery");
  }, []);

  // The language THIS session is in. A virtual id names its own language
  // (custom:/reading:/daily:) and the id wins: a Finnish reading session must
  // load Finnish content and write Finnish events even while the app is set to
  // Swedish, which is the whole point of staging words from a document in a
  // language other than the active course. On Omalang a tree lesson id's
  // ":<language>" suffix names its language too, and a language this release
  // does not admit opens in the release default. Other ordinary lesson ids
  // name no language and keep following the app setting.
  const sessionLang = useMemo(
    () => lessonLinkLanguage(lessonId) ?? getStoredLanguage(),
    [lessonId]
  );
  useCardAudioSession({ lang: sessionLang, sessionId: lessonId });

  // A learner starting a session is the moment progress begins;
  // ask once per page life to keep the on-device history out of eviction.
  useEffect(() => {
    void requestPersistentStorage();
  }, []);

  // Keep this session's language fixed so a switch in another tab cannot redirect event
  // writes or scheduler reads mid-session. Locking the SESSION's language
  // rather than the app's is what keeps a cross-language session's reviews
  // attributed to the language actually being studied.
  useEffect(() => {
    lockEventLanguage(sessionLang);
    return () => unlockEventLanguage();
  }, [sessionLang]);
  useEffect(() => {
    dailySelectionRetryCount.current = 0;
    // Decisions belong to this exact route identity. A recovery choice from a
    // previous lesson/mode must never carry into another mounted session.
    setLearnResumeDecision(null);
    setLearnResumeInspection(null);
    setRestoredLearn(null);
    setReviewResumeDecision(null);
    setReviewResumeInspection(null);
    setRestoredReview(null);
    setDailyResumeDecision(null);
    setDailyResumeInspection(null);
    setRestoredDaily(null);
  }, [sessionPlanKey]);

  useEffect(() => {
    // Preserve a runtime-forced recovery until its CAS retirement succeeds.
    // Treating it as the initial undecided state would restart inspection and
    // could replace the recovery boundary with a stale Resume offer.
    if (daily && dailyResumeDecision === "recovery") return;
    if (mode === "learn" && learnResumeDecision === "recovery") return;
    if (mode === "review" && reviewResumeDecision === "recovery") return;
    let cancelled = false;
    const lang = sessionLang;
    const launchTargets = { resume: resumeTarget, fresh: freshTarget };
    // Reset ALL session state on any param change:
    // stale members/pools/errors must never survive into a different
    // session on the same mounted route.
    setLesson(null);
    setReviewMembers(null);
    setLearnTerms(null);
    setMcPool(null);
    setAttemptEvents(null);
    setImmediateReviewNids(new Set());
    setNextLessonId(null);
    setNextLessonTitle(null);
    setDailyLearnLessonId(null);
    setRoundUpChoice(null);
    setRoundUpAccepted(false);
    setError(null);
    setCanRetryLoad(false);
    setSavedPlaceOffline(false);
    setContentVersion(null);
    setRestoredLearn(null);
    setLearnSelectionSnapshot(null);
    setRestoredReview(null);
    setReviewResumeInspection(null);
    setReviewSelectionSnapshot(null);
    setRestoredDaily(null);
    setDailyResumeInspection(null);
    setDailySelectionSnapshot(null);
    setDailySelectionBinding(null);
    setDailyRequestState(null);
    setDailyPlanRevision(null);

    if (refused) {
      setError("This practice link is invalid. Go back and start the practice again.");
      return;
    }

    loadIndex(lang)
      .then(async (index) => {
        if (cancelled) return;
        const successor = lessonSuccessor(index,lessonId);
        if (successor) {
          const next = new URLSearchParams(searchParams.toString());
          for (const key of ["resume","fresh","lesson"]) next.delete(key);
          router.replace("/session/"+encodeURIComponent(successor)+(next.size ? "?"+next.toString() : ""));
          return;
        }
        setContentVersion(index.version);
        if (daily) {
          const parsedRequest =
            navigation.scope === null
              ? parseDailySessionRequest(lessonId, lang, searchParams)
              : null;
          if (!parsedRequest) {
            setError(
              "This session link is invalid or uses another language. Return Home and start again."
            );
            return;
          }
          const request: DailyRequestState = parsedRequest;
          const inspection = await inspectDailyResume({
            language: lang,
            lessonId,
            contentVersion: index.version,
            request,
            rehydrate: (nids) => hydrateNids(
              index,
              nids,
              (subunit) => loadChunk(lang, subunit),
            ),
          });
          if (cancelled) return;
          if (!matchesResumeTarget(resumeTarget, inspection, dailyResumeDecision === "fresh")) {
            setError("This saved session changed or finished. Return to its lesson or Home and choose again.");
            return;
          }
          // A saved lesson is asked about by its own name, before its plan is loaded.
          const savedLessonTitle = request.reviewCount === 0
            ? [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])]
              .find(({ id }) => id === request.learnLessonId)?.title
            : undefined;
          const dailyShell: Lesson = {
            id: lessonId,
            title: savedLessonTitle ?? "Today's session",
            theme: "__unit__",
            r: 0,
            c: 0,
            order: 0,
            seq: 0,
            members: [],
          };
          if (dailyResumeDecision === null && inspection.kind !== "fresh") {
            // Home's Resume and Start fresh act at once on the save they
            // name; a conflict, or any other way in, still asks.
            const launch = resumeLaunch(launchTargets, inspection);
            if (launch === "resume") {
              setDailyResumeDecision("resume");
              return;
            }
            if (launch === "fresh" && inspection.kind === "resume") {
              const retired = await discardDailySlot({
                language: lang,
                lessonId,
                token: inspection.token,
                envelope: inspection.envelope,
              }).catch(() => null);
              if (cancelled) return;
              if (retired?.kind === "retired") {
                setDailyResumeDecision("fresh");
                return;
              }
            }
            setLesson(dailyShell);
            setDailyRequestState(request);
            setDailyResumeInspection(inspection);
            return;
          }
          if (dailyResumeDecision === "resume") {
            if (inspection.kind !== "resume") {
              setDailyResumeDecision(null);
              setLesson(dailyShell);
              if (inspection.kind !== "fresh") setDailyResumeInspection(inspection);
              else setError("The saved session changed before it could resume. Start again.");
              return;
            }
            const members = [...inspection.reviewMembers, ...inspection.learnTerms];
            const restoredPool = members.length === 0
              ? []
              : await buildScopedMcPool(
                  index,
                  lessonId,
                  (subunit) => loadChunk(lang, subunit),
                  members.map(({ nid }) => nid),
                );
            const dailyLog = await loadEventLog();
            if (cancelled) return;
            setRestoredDaily(inspection);
            setDailyResumeInspection(null);
            setDailyRequestState(inspection.state.engine.request);
            setDailyPlanRevision(inspection.state.engine.planRevision);
            setDailyLearnLessonId(inspection.state.engine.request.learnLessonId ?? null);
            setLesson({ ...dailyShell, members });
            setReviewMembers(inspection.reviewMembers);
            setLearnTerms(inspection.learnTerms);
            setMcPool(restoredPool);
            setAttemptEvents([...dailyLog.attempts]);
            setImmediateReviewNids(new Set(inspection.state.engine.reviewPlan.immediateReviewNids));
            return;
          }

          const prepared = await deriveStableDailySelection(lang, async (binding) => {
            const loaded = await loadDailySession({ language: lang, ...parsedRequest });
            requireDailySelectionRevision(binding, loaded.revision);
            const learningSteps = await learningStepByNid(
              loaded.reviewMembers.map(({ nid }) => nid),
              lang
            );
            const immediateReviewNids = new Set(
              [...learningSteps]
                .filter(([, step]) => step.phase === "immediate_review")
                .map(([nid]) => nid)
            );
            const reviewOffer =
              parsedRequest.reviewCount === "all" || parsedRequest.other
                ? null
                : getRoundUpOffer(
                    loaded.reviewMembers.length,
                    loaded.reviewMembers.length + loaded.plan.remainingDue,
                    "review group"
                  );
            const learnOffer = getRoundUpOffer(
              loaded.learnTerms.length,
              loaded.learnTerms.length + loaded.plan.remainingInLearnLesson,
              "lesson"
            );
            const offer = reviewOffer ?? learnOffer;
            let rounded: typeof loaded | null = null;
            let roundedImmediateReviewNids = new Set<string>();
            if (offer) {
              rounded = await loadDailySession({
                language: lang,
                ...parsedRequest,
                ...(reviewOffer
                  ? { roundUpReviewCount: reviewOffer.roundUpTo }
                  : { roundUpLearnCount: offer.roundUpTo }),
              });
              requireDailySelectionRevision(binding, rounded.revision);
              const roundedLearningSteps = await learningStepByNid(
                rounded.reviewMembers.map(({ nid }) => nid),
                lang
              );
              roundedImmediateReviewNids = new Set(
                [...roundedLearningSteps]
                  .filter(([, step]) => step.phase === "immediate_review")
                  .map(([nid]) => nid)
              );
            }
            return {
              loaded,
              immediateReviewNids,
              offer,
              rounded,
              roundedImmediateReviewNids,
            };
          });
          if (cancelled) return;
          const {
            loaded,
            immediateReviewNids: selectedImmediateReviewNids,
            offer,
            rounded,
            roundedImmediateReviewNids,
          } = prepared.value;
          const selectionSnapshot = prepared.binding.selectionSnapshot;
          setLesson(loaded.lesson);
          setDailyRequestState(request);
          setDailyPlanRevision(loaded.revision);
          setDailySelectionBinding(prepared.binding);
          setDailySelectionSnapshot(selectionSnapshot);
          setDailyLearnLessonId(parsedRequest.learnLessonId ?? null);
          setReviewMembers(loaded.reviewMembers);
          setLearnTerms(loaded.learnTerms);
          setMcPool(loaded.mcPool);
          setAttemptEvents([...prepared.binding.attempts]);
          setImmediateReviewNids(selectedImmediateReviewNids);
          if (offer && rounded) {
            const roundedBinding = forkDailySelectionBinding(prepared.binding);
            const roundedSnapshot = roundedBinding.selectionSnapshot;
            setRoundUpChoice({
              offer,
              lesson: rounded.lesson,
              reviewMembers: rounded.reviewMembers,
              learnTerms: rounded.learnTerms,
              mcPool: rounded.mcPool,
              immediateReviewNids: roundedImmediateReviewNids,
              dailyPlanRevision: rounded.revision,
              dailySelectionBinding: roundedBinding,
              dailySelectionSnapshot: roundedSnapshot,
              dailyAttemptEvents: [...roundedBinding.attempts],
            });
          }
          return;
        }
        // A tree-3 index is used as it is: its verified word keys are bound to that object, and a copy has none.
        const courseIndex = index.library_tree?.schema_version === 3
          ? index
          : { ...index, lessons: deriveCoursePath(index.lessons).lessons };
        let previewForTrail: Awaited<ReturnType<typeof loadPathwayPreview>> = null;
        let foundationsPolishForTrail: FoundationsPolishData | null | undefined;
        let toolkitForTrail: LessonMeta[] | undefined;
        if (pathwayId) {
          const preview = await loadPathwayPreview(
            sessionLang,
            index.version
          );
          previewForTrail = preview;
          const definition = preview?.pathways.find((pathway) => pathway.id === pathwayId);
          if (preview && definition && pathwayId === "foundations" && isReviewedPathwayPreview(preview)) {
            const [loadedFoundationsPolish, beginnerData] =
              await Promise.all([
                loadFoundationsPolish(lang, index.version),
                loadBeginnerPath(lang, index.version),
              ]);
            if (cancelled) return;
            foundationsPolishForTrail = loadedFoundationsPolish;
            toolkitForTrail = beginnerData
              ? createBeginnerTrailLessons(beginnerData, index)
              : [];
          }
        }
        const nextTrailLesson = sessionSuccessor({
          lessonId,
          originalLessons: index.lessons,
          courseLessons: courseIndex.lessons,
          pathwayId: pathwayId ?? null,
          preview: previewForTrail ?? null,
          foundationsPolish: foundationsPolishForTrail,
          toolkit: toolkitForTrail,
          makeTrail: createPathwaySessionTrail,
          successorInTrail: nextLessonOnPathway,
        });
        setNextLessonId(nextTrailLesson?.id ?? null);
        setNextLessonTitle(nextTrailLesson?.title ?? null);
        // Lazy-loading era: resolving a session is async — index meta plus
        // the sub-unit chunk fetch(es) assemble the full lesson. The
        // "custom:<lang>" virtual id (plan step 4) resolves its member list
        // from the event log instead of the tree (src/lib/customLesson.ts).
        const found = isMissedSessionId(lessonId) ? await resolveMissedSessionLesson(courseIndex, lessonId)
          : isCustomSessionId(lessonId) || isReadingSessionId(lessonId)
          ? await resolveCustomSessionLesson(courseIndex, lessonId)
          : isBeginnerLessonId(lessonId)
            ? await resolveBeginnerSessionLesson(courseIndex, lessonId)
            : await resolveSessionLesson(courseIndex, lessonId);
        if (cancelled) return;
        if (!found) {
          setError(resumeTarget !== null
            ? "The content for this saved lesson is unavailable. Your saved session and learning history are unchanged. Return and choose another lesson, or try this save again when its content is available."
            : `Lesson not found: ${lessonId}`);
          return;
        }
        const [coreInjections, foundationsPolish] = pathwayId
          ? await Promise.all([
              loadCoreInjections(lang, courseIndex.version),
              pathwayId === "foundations"
                ? foundationsPolishForTrail === undefined
                  ? loadFoundationsPolish(lang, courseIndex.version)
                  : Promise.resolve(foundationsPolishForTrail)
                : Promise.resolve(null),
            ])
          : [null, null];
        const assignments = lessonInjections(
          coreInjections,
          pathwayId,
          lessonId
        );
        const ownNids = new Set(found.members.map(({ nid }) => nid));
        const injectedMembers = await hydrateNids(
          courseIndex,
          assignments.map(({ nid }) => nid)
        );
        const visibleMembers = filterFoundationsMembers(
          [
            ...found.members,
            ...injectedMembers.filter(({ nid }) => !ownNids.has(nid)),
          ],
          foundationsPolish,
          pathwayId,
          lessonId
        );
        const simple = courseIndex.library_tree?.schema_version === 3;
        const row = simple ? findLessonMeta(courseIndex,lessonId) : courseIndex.lessons.find(row=>row.id===lessonId);
        // These sessions have no lesson row: hydrateNids checked each word against its own, and gave it its learned key.
        const hydrated = isCustomSessionId(lessonId) || isMissedSessionId(lessonId) || isReadingSessionId(lessonId) || isBeginnerLessonId(lessonId);
        if (simple && !hydrated) verifySimpleMembers(row,found.members);
        const annotated = row && (simple || row.teaching);
        const effectiveMembers = annotated
          ? visibleMembers.filter(m => {
              if (simple) return ownNids.has(m.nid);
              const slot=row.m.findIndex(([nid])=>nid===m.nid);
              return slot>=0 && (mode!=="learn" || row.teaching![slot].review_of===null);
            }).map(m=>playerMember(courseIndex,row,m))
          : visibleMembers;
        const effectiveLesson = { ...found, members: effectiveMembers };
        setLesson(effectiveLesson);

        // Learn eligibility and term sampling must consume one identified
        // event/reset snapshot. That same snapshot seeds and fences revision 0.
        const learnPlanSnapshot =
          mode === "learn"
            ? {
                events: [...(await loadEventLog()).all],
                resetBaseline: await progressEpoch(lang),
              }
            : null;

        // Error-reported cards are out of the system until resolved.
        const activeMembers = await filterReported(effectiveMembers);
        const nids = activeMembers.map((m) => m.nid);
        const activeOwnMembers = annotated ? activeMembers : activeMembers.filter(({ nid }) =>
          ownNids.has(nid)
        );
        const activeInjectedMembers = annotated ? [] : activeMembers.filter(
          ({ nid }) => !ownNids.has(nid)
        );
        // Sub-unit-scoped MC distractor pool:
        // built once per session, shared by the Learn gauntlet's MC steps
        // and the review engine's mc appearances. Widens sub-unit -> unit ->
        // neighboring units when too small (lazy-loading era: never fetches
        // the whole course); unit sessions pool over their unit. The
        // session's own chunk is already cached from the resolve above.
        // Custom sessions (plan revision 8) pool over the union of their
        // members' sub-unit chunks — pass the member nids so the pool
        // builder can locate them via the index.
        const pool = await buildScopedMcPool(
          courseIndex,
          lessonId,
          (su) => loadChunk(lang, su),
          hydrated || assignments.length > 0
            ? effectiveMembers.map((m) => m.nid)
            : undefined
        );
        if (mode === "learn") {
          const inspected = await inspectLearnResume({
            language: lang,
            lessonId,
            contentVersion: index.version,
            availableMembers: annotated ? activeMembers : effectiveMembers,
          });
          if (cancelled) return;
          if (!matchesResumeTarget(resumeTarget, inspected, learnResumeDecision === "fresh")) {
            setError("This saved session changed or finished. Return to its lesson or Home and choose again.");
            return;
          }
          if (learnResumeDecision === null && inspected.kind !== "fresh") {
            const launch = resumeLaunch(launchTargets, inspected);
            if (launch === "resume") {
              setLearnResumeDecision("resume");
              return;
            }
            if (launch === "fresh" && inspected.kind === "resume") {
              const retired = await discardLearnSlot({
                language: lang,
                lessonId,
                token: inspected.token,
                envelope: inspected.envelope,
              }).catch(() => null);
              if (cancelled) return;
              if (retired?.kind === "retired") {
                setLearnResumeDecision("fresh");
                return;
              }
            }
            setLearnResumeInspection(inspected);
            setMcPool(pool);
            return;
          }
          if (learnResumeDecision === "resume") {
            if (inspected.kind !== "resume") {
              setLearnResumeDecision(null);
              if (inspected.kind !== "fresh") setLearnResumeInspection(inspected);
              else setError("The saved session changed before it could resume. Start again.");
              return;
            }
            setRestoredLearn(inspected);
            setLearnResumeInspection(null);
            setLearnTerms(inspected.terms);
            setMcPool(pool);
            return;
          }
          const learnCount = resolveLessonLearnCount(countParam, unitLearn);
          let terms: LessonMember[];
          let roundedTerms: LessonMember[] | null = null;
          if (unitLearn) {
            const snapshot = await loadUnitLearnSnapshot();
            terms = buildUnitLearnPool(
              activeMembers,
              snapshot.reviewedNids,
              learnCount,
              `${lessonId}:${snapshot.epoch}`
            );
            const allTerms = buildUnitLearnPool(
              activeMembers,
              snapshot.reviewedNids,
              Number.MAX_SAFE_INTEGER,
              `${lessonId}:${snapshot.epoch}`
            );
            if (getRoundUpOffer(terms.length, allTerms.length, "lesson")) {
              roundedTerms = allTerms;
            }
          } else {
            const known = await knownSet(nids);
            if (assignments.length > 0) {
              terms = buildPathwayLearnPool(
                activeOwnMembers,
                activeInjectedMembers,
                assignments,
                known,
                learnCount
              );
              const allTerms = buildPathwayLearnPool(
                activeOwnMembers,
                activeInjectedMembers,
                assignments,
                known,
                Number.MAX_SAFE_INTEGER
              );
              if (getRoundUpOffer(terms.length, allTerms.length, "lesson")) {
                roundedTerms = allTerms;
              }
            } else {
              const unreviewed = activeMembers.filter((m) => !known.has(m.nid));
              terms = sample(unreviewed, Math.min(learnCount, unreviewed.length));
              if (getRoundUpOffer(terms.length, unreviewed.length, "lesson")) {
                roundedTerms = sample(unreviewed, unreviewed.length);
              }
            }
          }
          if (cancelled) return;
          setLearnTerms(terms);
          setMcPool(pool);
          setLearnSelectionSnapshot(learnPlanSnapshot);
          const offer = roundedTerms
            ? getRoundUpOffer(terms.length, roundedTerms.length, "lesson")
            : null;
          if (offer && roundedTerms) {
            setRoundUpChoice({
              offer,
              lesson: { ...effectiveLesson, members: roundedTerms },
              reviewMembers: [],
              learnTerms: roundedTerms,
              mcPool: pool,
              immediateReviewNids: new Set(),
            });
          }
        } else {
          // Inspect the durable Review/practice slot before due/known sampling.
          // The plan snapshot below is the exact event/reset input used by the
          // subsequent fresh queue and revision-0 fences.
          const reviewLog = await loadEventLog();
          const reviewPlanSnapshot: ReviewSelectionSnapshot = {
            events: [...reviewLog.all],
            resetBaseline: await progressEpoch(lang),
          };
          const attempts = [...reviewLog.attempts];
          const inspected = await inspectReviewResume({
            language: lang,
            lessonId,
            contentVersion: index.version,
            availableMembers: annotated ? activeMembers : effectiveMembers,
            practice,
          });
          if (cancelled) return;
          if (!matchesResumeTarget(resumeTarget, inspected, reviewResumeDecision === "fresh")) {
            setError("This saved session changed or finished. Return to its lesson or Home and choose again.");
            return;
          }
          if (reviewResumeDecision === null && inspected.kind !== "fresh") {
            const launch = resumeLaunch(launchTargets, inspected);
            if (launch === "resume") {
              setReviewResumeDecision("resume");
              return;
            }
            if (launch === "fresh" && inspected.kind === "resume") {
              const retired = await discardReviewSlot({
                language: lang,
                lessonId,
                practice,
                token: inspected.token,
                envelope: inspected.envelope,
              }).catch(() => null);
              if (cancelled) return;
              if (retired?.kind === "retired") {
                setReviewResumeDecision("fresh");
                return;
              }
            }
            setReviewResumeInspection(inspected);
            setMcPool(pool);
            setAttemptEvents(attempts);
            return;
          }
          if (reviewResumeDecision === "resume") {
            if (inspected.kind !== "resume") {
              setReviewResumeDecision(null);
              if (inspected.kind !== "fresh") setReviewResumeInspection(inspected);
              else setError("The saved session changed before it could resume. Start again.");
              return;
            }
            setRestoredReview(inspected);
            setReviewResumeInspection(null);
            setReviewMembers(inspected.members);
            setMcPool(pool);
            setAttemptEvents(attempts);
            setImmediateReviewNids(new Set(inspected.state.plan.immediateReviewNids));
            return;
          }

          // Review pool. Normal review = only cards DUE now. Practice = every
          // already-learned card regardless of due date. `knownSet` returns
          // nids with FSRS state OR a mark_known event.
          let poolMembers: LessonMember[];
          if (practice) {
            const learned = await knownSet(nids);
            poolMembers = activeMembers.filter((m) => learned.has(m.nid));
          } else {
            const due = new Set(await dueNids(nids));
            poolMembers = activeMembers.filter((m) => due.has(m.nid));
          }
          let picked: LessonMember[];
          if (countParam === "all") {
            picked = sample(poolMembers, poolMembers.length);
          } else {
            const requested = Number(countParam);
            const reviewCount = Number.isFinite(requested) && requested > 0 ? requested : 20;
            picked = sample(poolMembers, Math.min(reviewCount, poolMembers.length));
          }
          if (cancelled) return;
          const learningSteps = await learningStepByNid(picked.map(({ nid }) => nid), lang);
          if (cancelled) return;
          setReviewMembers(picked);
          setMcPool(pool);
          setAttemptEvents(attempts);
          setReviewSelectionSnapshot(reviewPlanSnapshot);
          setImmediateReviewNids(new Set(
            [...learningSteps]
              .filter(([, step]) => step.phase === "immediate_review")
              .map(([nid]) => nid)
          ));
          const offer = practice ? null : getRoundUpOffer(picked.length, poolMembers.length, "review group");
          if (offer) {
            const roundedPicked = sample(poolMembers, poolMembers.length);
            const roundedLearningSteps = await learningStepByNid(roundedPicked.map(({ nid }) => nid), lang);
            if (cancelled) return;
            setRoundUpChoice({
              offer,
              lesson: { ...effectiveLesson, members: roundedPicked },
              reviewMembers: roundedPicked,
              learnTerms: [],
              mcPool: pool,
              immediateReviewNids: new Set(
                [...roundedLearningSteps]
                  .filter(([, step]) => step.phase === "immediate_review")
                  .map(([nid]) => nid)
              ),
            });
          }
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (
          err instanceof ContentVersionChangedError &&
          versionRetryRef.current !== err.toVersion
        ) {
          // Re-shipped course (old immutable files deleted): reload once
          // against the new version instead of failing the session. A
          // re-ship can retire lesson ids, so a request naming a lesson the
          // new version lacks goes back to choose again rather than running
          // an empty session.
          versionRetryRef.current = err.toVersion;
          const named = daily ? searchParams.get("lesson") : lessonId;
          loadIndex(lang).then(
            (fresh) => {
              if (cancelled) return;
              if (named !== null && COURSE_LESSON_ID.test(named) && !findLessonMeta(fresh, named)) {
                setError("The course was updated while this page was open, and this lesson changed. " + errorReturnTarget.label + " to continue on the new version.");
                return;
              }
              setSessionLoadAttempt((attempt) => attempt + 1);
            },
            (reloadError: unknown) => {
              if (cancelled) return;
              setError(reloadError instanceof Error ? reloadError.message : String(reloadError));
              setCanRetryLoad(true);
            }
          );
          return;
        }
        if (err instanceof ContentOfflineMissError) {
          void hasSavedPlace({ language: lang, lessonId }).then((saved) => {
            if (cancelled) return;
            if (saved) setSavedPlaceOffline(true);
            else {
              setError(err.message);
              setCanRetryLoad(true);
            }
          });
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
        setCanRetryLoad(true);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonId, mode, refused, countParam, practice, daily, dailyParamKey, pathwayId, resumeTarget, freshTarget, learnResumeDecision, reviewResumeDecision, dailyResumeDecision, dailySelectionNonce, sessionLoadAttempt]);

  // The next build's session views: until their chunk is here (or has
  // failed, when today's views stand in), the session is still loading.
  const steps = useLakelandSteps();
  if (steps.kind === "loading") return <SessionLoading target={errorReturnTarget} />;
  if (savedPlaceOffline) return <SavedPlaceOffline target={errorReturnTarget} />;

  if (error) {
    const exitNote = resumeTarget !== null ? "Saved in this browser. Your saved session stays unchanged." : canRetryLoad ? "You can return and try again." : undefined;
    if (steps.views) {
      return (
        <steps.views.LoadErrorView
          target={errorReturnTarget}
          note={exitNote}
          message={canRetryLoad ? undefined : error}
          onRetry={() => setSessionLoadAttempt((attempt) => attempt + 1)}
        />
      );
    }
    return (
      <main className={`${styles.page} mx-auto flex w-full flex-1 flex-col items-center justify-center gap-4 px-4 py-8 text-center`} data-settled="session-load-error">
        {canRetryLoad ? (
          <>
            <div role="alert" className="space-y-2">
              <h1 className="text-xl font-bold text-(--color-text)">This session couldn’t load</h1>
              <p className="text-sm text-(--color-text-dim)">
                We couldn’t access the content or saved progress for this session.
                Try again, or exit and return later.
              </p>
            </div>
            <button
              type="button"
              className="header-action min-h-[44px] rounded-xl px-5 py-3 text-sm font-bold text-(--color-text)"
              onClick={() => setSessionLoadAttempt((attempt) => attempt + 1)}
            >
              Try again
            </button>
          </>
        ) : (
          <p className="text-sm font-medium text-(--color-grade-again)">{error}</p>
        )}
        <SessionExitControl
          target={errorReturnTarget}
          statusText={resumeTarget !== null ? "Saved in this browser. Your saved session stays unchanged." : canRetryLoad ? "You can return and try again." : undefined}
        />
      </main>
    );
  }

  if (!lesson) {
    return <SessionLoading target={errorReturnTarget} />;
  }

  if (
    daily &&
    dailyResumeInspection &&
    (dailyResumeDecision === null || dailyResumeDecision === "recovery")
  ) {
    return (
      <SessionResumeBoundary
        inspection={dailyResumeInspection}
        lessonTitle={drawnSessionTitle(lesson.title)}
        review={drawnSessionTitle(lesson.title) !== lesson.title}
        returnTarget={returnTarget}
        onResume={() => setDailyResumeDecision("resume")}
        onStartFresh={async () => {
          const result = await discardDailySlot({
            language: sessionLang,
            lessonId,
            token: dailyResumeInspection.token,
            envelope: dailyResumeInspection.envelope,
          });
          if (result.kind !== "retired") throw new Error("Checkpoint slot changed");
          setDailyResumeInspection(null);
          setDailyResumeDecision("fresh");
        }}
      />
    );
  }
  if (
    mode === "learn" &&
    !daily &&
    learnResumeInspection &&
    (learnResumeDecision === null || learnResumeDecision === "recovery")
  ) {
    return (
      <SessionResumeBoundary
        inspection={learnResumeInspection}
        lessonTitle={lesson.title}
        returnTarget={returnTarget}
        onResume={() => setLearnResumeDecision("resume")}
        onStartFresh={async () => {
          const result = await discardLearnSlot({
            language: sessionLang,
            lessonId,
            token: learnResumeInspection.token,
            envelope: learnResumeInspection.envelope,
          });
          if (result.kind !== "retired") {
            throw new Error("Checkpoint slot changed");
          }
          setLearnResumeInspection(null);
          setLearnResumeDecision("fresh");
        }}
      />
    );
  }

  if (
    mode === "review" &&
    !daily &&
    reviewResumeInspection &&
    (reviewResumeDecision === null || reviewResumeDecision === "recovery")
  ) {
    return (
      <SessionResumeBoundary
        inspection={reviewResumeInspection}
        lessonTitle={lesson.title}
        returnTarget={returnTarget}
        onResume={() => setReviewResumeDecision("resume")}
        onStartFresh={async () => {
          const result = await discardReviewSlot({
            language: sessionLang,
            lessonId,
            practice,
            token: reviewResumeInspection.token,
            envelope: reviewResumeInspection.envelope,
          });
          if (result.kind !== "retired") throw new Error("Checkpoint slot changed");
          setReviewResumeInspection(null);
          setReviewResumeDecision("fresh");
        }}
      />
    );
  }
  if (roundUpChoice) {
    return (
      <RoundUpPrompt
        offer={roundUpChoice.offer}
        onAccept={() => {
          setLesson(roundUpChoice.lesson);
          setReviewMembers(roundUpChoice.reviewMembers);
          setLearnTerms(roundUpChoice.learnTerms);
          setMcPool(roundUpChoice.mcPool);
          setImmediateReviewNids(roundUpChoice.immediateReviewNids);
          if (roundUpChoice.dailyPlanRevision !== undefined) {
            setDailyPlanRevision(roundUpChoice.dailyPlanRevision);
          }
          if (roundUpChoice.dailySelectionBinding) {
            setDailySelectionBinding(roundUpChoice.dailySelectionBinding);
          }
          if (roundUpChoice.dailySelectionSnapshot) {
            setDailySelectionSnapshot(roundUpChoice.dailySelectionSnapshot);
          }
          if (roundUpChoice.dailyAttemptEvents) {
            setAttemptEvents(roundUpChoice.dailyAttemptEvents);
          }
          setRoundUpAccepted(true);
          setRoundUpChoice(null);
        }}
        onDecline={() => {
          setRoundUpAccepted(false);
          setRoundUpChoice(null);
        }}
      />
    );
  }

  if (daily) {
    if (
      !reviewMembers ||
      !learnTerms ||
      !mcPool ||
      !attemptEvents ||
      !contentVersion ||
      !dailyRequestState ||
      dailyPlanRevision === null ||
      (!restoredDaily && (!dailySelectionSnapshot || !dailySelectionBinding) && reviewMembers.length + learnTerms.length > 0)
    ) {
      return <SessionLoading target={returnTarget} />;
    }
    return (
      <DailySession
        key={dailyParamKey}
        lesson={lesson}
        reviewMembers={reviewMembers}
        learnTerms={learnTerms}
        mcPool={mcPool}
        priorAttempts={attemptEvents}
        immediateReviewNids={immediateReviewNids}
        reviewMode={reviewMode}
        exerciseTypes={exerciseTypes}
        lessonId={lessonId}
        navigation={navigation}
        returnTarget={returnTarget}
        typingEnabled={typingEnabled}
        typingLive={typingLive}
        dailyLearnLessonId={dailyLearnLessonId}
        contentVersion={contentVersion}
        sessionLanguage={sessionLang}
        request={dailyRequestState}
        planRevision={dailyPlanRevision}
        roundUpAccepted={roundUpAccepted}
        selectionSnapshot={dailySelectionSnapshot}
        selectionBinding={dailySelectionBinding}
        restored={restoredDaily}
        onSelectionChanged={handleDailySelectionChanged}
        onRecoveryRequired={handleDailyRecoveryRequired}
      />
    );
  }

  if (mode === "review") {
    if (
      !reviewMembers ||
      !mcPool ||
      !attemptEvents ||
      !contentVersion ||
      (!restoredReview && !reviewSelectionSnapshot)
    ) {
      return <SessionLoading target={returnTarget} />;
    }
    return (
      <ReviewEngineSession
        // Keyed by session identity: a different
        // lesson/mode on the same mounted route must remount the engine —
        // queues and results initialize once per component instance.
        key={`${sessionPlanKey}:${practice ? "practice" : "due"}`}
        lesson={lesson}
        members={reviewMembers}
        sessionMode={reviewMode}
        exerciseTypes={exerciseTypes}
        mcPool={mcPool}
        priorAttempts={attemptEvents}
        immediateReviewNids={immediateReviewNids}
        record={!practice}
        lessonId={lessonId}
        navigation={navigation}
        returnTarget={returnTarget}
        nextLessonId={nextLessonId}
        nextLessonTitle={nextLessonTitle}
        typingEnabled={typingLive}
        contentVersion={contentVersion ?? undefined}
        sessionLanguage={sessionLang}
        requestedCount={countParam ?? reviewMembers.length}
        roundUpAccepted={roundUpAccepted}
        selectionSnapshot={reviewSelectionSnapshot}
        restored={restoredReview}
        onRecoveryRequired={handleReviewRecoveryRequired}
      />
    );
  }

  if (!learnTerms || !mcPool || !contentVersion || (!restoredLearn && !learnSelectionSnapshot)) {
    return <SessionLoading target={returnTarget} />;
  }
  return (
    <LearnGauntletSession
      key={`${lessonId}:learn:${countParam ?? ""}`}
      lesson={lesson}
      terms={learnTerms}
      mcPool={mcPool}
      lessonId={lessonId}
      navigation={navigation}
      returnTarget={returnTarget}
      nextLessonId={nextLessonId}
      nextLessonTitle={nextLessonTitle}
      reviewMode={reviewMode}
      typingEnabled={typingEnabled}
      contentVersion={contentVersion}
      sessionLanguage={sessionLang}
      exerciseTypes={exerciseTypes}
      requestedCount={(unitLearn || (typeof countParam === "number" && countParam > 0) ? countParam : null) ?? learnTerms.length}
      roundUpAccepted={roundUpAccepted}
      selectionSnapshot={learnSelectionSnapshot}
      restored={restoredLearn}
      onRecoveryRequired={handleLearnRecoveryRequired}
    />
  );
}

import { sessionSuccessor } from "@/lib/pathwaySessionTrail";

/* ======================================================================== */
/* REVIEW SESSION — mode-aware engine           */
/* ======================================================================== */

/**
 * Replaces the flip-only ReviewSession. Due members arrive SHUFFLED
 * (sample() upstream); the queue is FIFO with misses re-queued at the END.
 * Per appearance the exercise is the session mode — or, in "mix", the mode
 * selected by per-item debt plus a session starvation fence. A missed word
 * can return as a different exercise; the least-practised direction is
 * preferred for flip and MC.
 *
 * Event contract:
 * - flip: self-graded — ReviewCard appends the chosen rating immediately,
 *   exactly as before. A flip appearance is always terminal (even "Again"
 *   just records and moves on; the self-grade IS the outcome).
 * - mc/typed: engine-graded — a wrong MC confirms failure immediately; a
 *   second committed wrong typed submission confirms it. Confirmation
 *   appends one Again and requeues. Later repair is attempt evidence only,
 *   never a second scheduling transition. A direct pass records normally.
 * - Known/report retire the word with no rating (mark_known / report_error
 *   events are appended by KnownButton / ReviewCard / the report sheet).
 */
interface ReviewCompletionSummary {
  results: Rating[];
}

interface LearnCompletionSummary {
  graduated: number;
  known: number;
  total: number;
}

type DailySegment = "review" | "learn" | "complete";

export function DailySession({
  lesson,
  reviewMembers,
  learnTerms,
  mcPool,
  priorAttempts,
  immediateReviewNids,
  reviewMode,
  exerciseTypes,
  lessonId,
  navigation,
  returnTarget,
  typingEnabled,
  typingLive,
  dailyLearnLessonId,
  contentVersion,
  sessionLanguage,
  request,
  planRevision,
  roundUpAccepted,
  selectionSnapshot,
  selectionBinding,
  restored,
  onSelectionChanged,
  onRecoveryRequired,
}: {
  lesson: Lesson;
  reviewMembers: LessonMember[];
  learnTerms: LessonMember[];
  mcPool: McPoolEntry[];
  priorAttempts: AttemptEvent[];
  immediateReviewNids: ReadonlySet<string>;
  reviewMode: ReviewSessionMode;
  exerciseTypes: ExerciseTypeSelection;
  lessonId: string;
  navigation: ParsedSessionNavigation;
  returnTarget: SessionReturnTarget;
  typingEnabled: boolean;
  typingLive: boolean;
  dailyLearnLessonId: string | null;
  contentVersion: string;
  sessionLanguage: LanguageCode;
  request: DailyRequestState;
  planRevision: number;
  roundUpAccepted: boolean;
  selectionSnapshot: DailySelectionSnapshot | null;
  selectionBinding: DailySelectionBinding | null;
  restored: Extract<DailyResumeInspection, {kind: "resume"}> | null;
  onSelectionChanged: () => void;
  onRecoveryRequired: (inspection: Extract<DailyResumeInspection, {kind: "recovery"}>) => void;
}) {
  const runtimeRef = useRef<DailyCheckpointRuntime | null>(null);
  const leaving = useContext(SessionLeavingContext);
  const [state, setState] = useState<DailySessionCheckpointStateV1 | null>(null);
  // Calm pace: a pause between the reviews and the new words.
  const [interludeDone, setInterludeDone] = useState(false);
  const [initialError, setInitialError] = useState<CheckpointUiError | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [frozenExerciseTypes] = useState(exerciseTypes);
  const [initialTypingAvailable] = useState(typingEnabled);
  const typingLiveRef = useRef(typingLive);
  const mixed = useReviewExtras({
    language: sessionLanguage,
    contentVersion,
    other: request.other,
    words: reviewMembers.length,
    since: state ? runtimeRef.current?.envelope.createdAt : undefined,
  });
  const reviewedExtras = mixed.extras?.control.reviewed;
  const configuredSteps = useMemo(
    () => gauntletStepSequence(initialTypingAvailable),
    [initialTypingAvailable],
  );
  const navigationKey = JSON.stringify(navigation);
  const frozenNavigation = useMemo(() => navigation, [navigationKey]);
  const allMembers = useMemo(
    () => [...reviewMembers, ...learnTerms],
    [reviewMembers, learnTerms],
  );
  const routeRuntimeError = useCallback(async (error: unknown) => {
    if (!(error instanceof CheckpointStoreError) || error.code !== "outside-progress") return false;
    try {
      onRecoveryRequired(await inspectDailyProgressRecovery({
        language: sessionLanguage,
        lessonId,
        contentVersion,
        request,
        rehydrate: async (nids) => {
          const byNid = new Map(allMembers.map((member) => [member.nid, member]));
          return nids.flatMap((nid) => {
            const member = byNid.get(nid);
            return member ? [member] : [];
          });
        },
      }));
    } catch {
      setInitialError(readableCheckpointError(error));
    }
    return true;
  }, [allMembers, contentVersion, lessonId, onRecoveryRequired, request, sessionLanguage]);

  // A toast's Undo can outlive the segment that marked the word (the last
  // review card), so it goes to whichever segment is active at the tap.
  const undoKnown = useCallback<CommitUndoKnown>(
    async (event) => runtimeRef.current?.undoKnown(event) ?? false,
    [],
  );

  useEffect(() => {
    if (reviewMembers.length + learnTerms.length === 0) return;
    let live = true;
    let mounted: DailyCheckpointRuntime | null = null;
    setState(null);
    setInitialError(null);
    void (async () => {
      try {
        if (!restored && (!selectionBinding || !(await isDailySelectionCurrent(selectionBinding)))) {
          if (live) onSelectionChanged();
          return;
        }
        mounted = restored
          ? await restoreDailyRuntime({
              envelope: restored.envelope,
              reviewMembers,
              learnTerms,
              immediateReviewEnabled: getStoredImmediateReviewEnabled(),
              typingAvailable: initialTypingAvailable,
            })
          : await createFreshDailyRuntime({
              language: sessionLanguage,
              lessonId,
              plan: {
                request,
                planRevision,
                review: {
                  contentVersion,
                  members: reviewMembers,
                  exerciseTypes: frozenExerciseTypes,
                  typingEnabled: initialTypingAvailable,
                  requestedCount: request.reviewCount,
                  roundUpAccepted,
                  practice: false,
                  navigation: frozenNavigation,
                  immediateReviewNids,
                  priorAttempts,
                },
                learn: {
                  contentVersion,
                  terms: learnTerms,
                  exerciseTypes: frozenExerciseTypes,
                  typingEnabled: initialTypingAvailable,
                  stepSequence: [...configuredSteps],
                  requestedCount: request.learnCount,
                  roundUpAccepted,
                  navigation: frozenNavigation,
                },
              },
              immediateReviewEnabled: getStoredImmediateReviewEnabled(),
              selectionSnapshot: selectionSnapshot!,
              leaving,
            });
        if (!live) {
          mounted.dispose();
          return;
        }
        mounted.setTypingAvailable(typingLiveRef.current);
        mounted.setStateHandler((next) => {
          if (live) setState(next);
        });
        runtimeRef.current = mounted;
        setState(mounted.state);
      } catch (error) {
        if (
          live &&
          !restored &&
          error instanceof CheckpointStoreError &&
          error.code === "outside-progress"
        ) {
          onSelectionChanged();
          return;
        }
        if (live) setInitialError(readableCheckpointError(error));
      }
    })();
    return () => {
      live = false;
      mounted?.dispose();
      if (runtimeRef.current === mounted) runtimeRef.current = null;
    };
  }, [
    configuredSteps,
    contentVersion,
    frozenExerciseTypes,
    frozenNavigation,
    immediateReviewNids,
    initialTypingAvailable,
    learnTerms,
    leaving,
    lessonId,
    onSelectionChanged,
    planRevision,
    priorAttempts,
    request,
    restored,
    retryNonce,
    reviewMembers,
    roundUpAccepted,
    selectionBinding,
    selectionSnapshot,
    sessionLanguage,
  ]);

  useEffect(() => {
    typingLiveRef.current = typingLive;
    runtimeRef.current?.setTypingAvailable(typingLive);
  }, [typingLive]);

  if (reviewMembers.length + learnTerms.length === 0) {
    if (!mixed.ready) return <SessionPending text="Getting your reviews…" target={returnTarget} />;
    const extra = mixed.extras?.control.extra(0);
    if (mixed.extras && extra) {
      return <ExtrasOnlySession extras={mixed.extras} extra={extra} lesson={lesson} typing={typingLive} returnTarget={returnTarget} />;
    }
    return (
      <DailySessionEnd
        lesson={lesson}
        reviewSummary={{ results: [] }}
        learnSummary={{ graduated: 0, known: 0, total: 0 }}
        learnTerms={[]}
        reviewMembers={[]}
        extras={reviewedExtras}
        sessionStartedAt={mixed.extras?.control.startedAt ?? null}
        returnTarget={returnTarget}
        currentLessonId={dailyLearnLessonId}
        exerciseTypes={frozenExerciseTypes}
        sessionLanguage={sessionLanguage}
      />
    );
  }
  if (initialError) {
    return (
      <CheckpointErrorState
        error={initialError}
        language={sessionLanguage}
        lessonId={lessonId}
        mode="daily"
        returnTarget={returnTarget}
        onRetry={() => setRetryNonce((value) => value + 1)}
      />
    );
  }
  const runtime = runtimeRef.current;
  if (!state || !runtime) {
    return <SessionPending text="Saving your place…" target={returnTarget} />;
  }
  if (!mixed.ready) return <SessionPending text="Getting your reviews…" target={returnTarget} />;
  if (state.engine.segment === "review") {
    const reviewRuntime = runtime.reviewRuntime;
    if (!reviewRuntime) throw new Error("Review runtime is unavailable");
    return (
      <ReviewEngineSession
        key={lessonId + ":daily-review"}
        lesson={lesson}
        members={reviewMembers}
        sessionMode={reviewMode}
        exerciseTypes={frozenExerciseTypes}
        mcPool={mcPool}
        priorAttempts={priorAttempts}
        immediateReviewNids={immediateReviewNids}
        record
        lessonId={lessonId}
        navigation={navigation}
        returnTarget={returnTarget}
        nextLessonId={null}
        dailyLearnTotal={learnTerms.length}
        typingEnabled={typingLive}
        contentVersion={contentVersion}
        sessionLanguage={sessionLanguage}
        requestedCount={request.reviewCount}
        roundUpAccepted={roundUpAccepted}
        selectionSnapshot={null}
        restored={null}
        runtime={reviewRuntime}
        extras={mixed.extras}
        runtimeErrorRouter={routeRuntimeError}
        undoKnownRouter={undoKnown}
      />
    );
  }
  if (state.engine.segment === "learn") {
    const learnRuntime = runtime.learnRuntime;
    if (!learnRuntime) throw new Error("Learn runtime is unavailable");
    const learnEngine = state.engine.learn;
    const learnUntouched = learnEngine !== null && learnEngine.appearanceSeq === 0 &&
      learnEngine.retirements.length === 0 && learnEngine.exercise === null;
    if (!interludeDone && learnUntouched && state.engine.reviewSummary.results.length > 0) {
      return (
        <DailyInterlude
          reviewed={state.engine.reviewSummary.results.length}
          newWords={learnTerms.length}
          progress={dailySessionProgress({
            segment: "learn",
            reviewTotal: reviewMembers.length,
            reviewCompleted: 0,
            learnTotal: learnTerms.length,
            learnCompleted: 0,
          })}
          returnTarget={returnTarget}
          onBeforeExit={() => runtime.exit()}
          onStart={() => setInterludeDone(true)}
        />
      );
    }
    return (
      <LearnGauntletSession
        key={lessonId + ":daily-learn"}
        lesson={lesson}
        terms={learnTerms}
        mcPool={mcPool}
        lessonId={lessonId}
        navigation={navigation}
        returnTarget={returnTarget}
        nextLessonId={null}
        reviewMode={reviewMode}
        dailyReviewTotal={reviewMembers.length}
        typingEnabled={typingEnabled}
        contentVersion={contentVersion}
        sessionLanguage={sessionLanguage}
        exerciseTypes={frozenExerciseTypes}
        requestedCount={request.learnCount}
        roundUpAccepted={roundUpAccepted}
        selectionSnapshot={null}
        restored={null}
        runtime={learnRuntime}
        runtimeErrorRouter={routeRuntimeError}
        undoKnownRouter={undoKnown}
      />
    );
  }
  return (
    <DailySessionEnd
      lesson={lesson}
      reviewSummary={state.engine.reviewSummary}
      learnSummary={state.engine.learnSummary}
      learnTerms={learnTerms}
      reviewMembers={reviewMembers}
      extras={reviewedExtras}
      sessionStartedAt={runtime.envelope.createdAt}
      returnTarget={returnTarget}
      currentLessonId={dailyLearnLessonId}
      exerciseTypes={frozenExerciseTypes}
      sessionLanguage={sessionLanguage}
    />
  );
}

/** A Review with no due words: the same header and progress, and only cards of the other kinds. Nothing is saved but the answers. */
function ExtrasOnlySession({ extras, extra, lesson, typing, returnTarget }: {
  extras: ReviewExtras;
  extra: MixExtra;
  lesson: Lesson;
  typing: boolean;
  returnTarget: SessionReturnTarget;
}) {
  const { control, Card } = extras;
  const lakeland = useNextBuild();
  const { views } = useLakelandSteps();
  const quickReview = useQuickReviewActive();
  const pace = useMemo(() => ({ quick: quickReview }), [quickReview]);
  usePrefetchLakelandSessionEnd(true);
  // The answers go to the learner's other devices when the page is hidden or closed, and after the last one or on leaving.
  useSendOnLeave();
  const guideNote = extra.kind === "grammar"
    ? reviewScheduleExplainer(!extra.again, undefined, "item")
    : reviewScheduleExplainer(true, undefined, "word");
  const card = (
    <PaceProvider value={pace}>
      <Card key={extra.id} extra={extra} mix={control} lesson={lesson} typing={typing} />
    </PaceProvider>
  );
  return (
    <ReviewRatingGuideProvider>
    <InReviewContext.Provider value={true}>
    <main className={lakeland ? lakelandStyles.page : `${styles.page} ${styles.activePage} mx-auto flex w-full flex-1 flex-col gap-4 px-4 py-6`}>
      <header className={`${styles.studyHeader} flex flex-col gap-3`}>
        <SessionStageBar
          lakeland={lakeland}
          exit={<SessionExitControl target={returnTarget} variant={lakeland ? "lakeland" : "bar"} />}
          progress={lakeland
            ? <LessonMiniTrail completed={control.done} total={control.total} unit={REVIEW_ITEMS} />
            : <SessionProgressBar completed={control.done} total={control.total} variant="bar" />}
          menu={<><PaceMenuItem /><ModalitySuspensionControl compact /><ReportAppProblemMenuItem /><SessionSettingsMenuItem />{views && <views.ReviewRatingGuideMenuItem />}</>}
        />
      </header>
      {views ? <views.ReviewRatingGuideArea note={guideNote}>{card}</views.ReviewRatingGuideArea> : card}
    </main>
    </InReviewContext.Provider>
    </ReviewRatingGuideProvider>
  );
}

/**
 * After the Daily session's reviews, stopping here is as
 * much a choice as going on. "Done for now" keeps the new words waiting in
 * this session; nothing is focused on arrival.
 */
function DailyInterlude({
  reviewed,
  newWords,
  progress,
  returnTarget,
  onBeforeExit,
  onStart,
}: {
  reviewed: number;
  newWords: number;
  progress: ReturnType<typeof dailySessionProgress>;
  returnTarget: SessionReturnTarget;
  onBeforeExit: () => Promise<void>;
  onStart: () => void;
}) {
  const router = useRouter();
  const sessionExit = useSessionExit(onBeforeExit, () => router.push(returnTarget.href));
  const { busy: leaving, failed, start: done } = sessionExit;
  const heading = useRef<HTMLHeadingElement>(null);
  const { views } = useLakelandSteps();
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  if (views) {
    return (
      <views.DailyPauseView
        reviewed={reviewed}
        newWords={newWords}
        progress={progress}
        returnTarget={returnTarget}
        onBeforeExit={onBeforeExit}
        headingRef={heading}
        exitState={sessionExit}
        failed={false}
        leaving={sessionExit.busy}
        onStart={onStart}
        onDone={sessionExit.start}
      />
    );
  }
  return (
    <main className={`${styles.page} mx-auto flex w-full flex-1 flex-col gap-4 px-4 py-6`} data-settled="session-done">
      <header className={`${styles.studyHeader} flex flex-col gap-3`}>
        <SessionStageBar
          exit={<SessionExitControl target={returnTarget} onBeforeExit={onBeforeExit} variant="bar" />}
          progress={<SessionProgressBar {...progress} variant="bar" />}
        />
      </header>
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
        <h1 ref={heading} tabIndex={-1} className={`${styles.completionTitle} font-(family-name:--font-display) text-2xl font-extrabold outline-none`}>
          Reviews done
        </h1>
        <p className="max-w-xs text-base font-medium text-(--color-text-dim)">
          {reviewed} reviewed · {newWords} new {newWords === 1 ? "word" : "words"} ready.
        </p>
        {failed && (
          <p role="alert" className="text-sm font-bold text-(--color-grade-again)">Your place could not be saved. Try again.</p>
        )}
      </div>
      <div className="grid w-full grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onStart}
          className={`${styles.completionPrimary} primary-action min-h-[52px] rounded-2xl px-3 py-3 text-sm font-extrabold text-(--color-on-accent)`}
          style={{ background: "var(--color-accent-gradient)" }}
        >
          Start new words
        </button>
        <button
          type="button"
          onClick={done}
          aria-disabled={leaving}
          className="chunky-card min-h-[52px] rounded-2xl px-3 py-3 text-sm font-extrabold text-(--color-text)"
        >
          Done for now
        </button>
      </div>
    </main>
  );
}

function boundedSelectedOption(value: string): string {
  let result = value;
  const encoder = new TextEncoder();
  while (encoder.encode(result).byteLength > 256) result = result.slice(0, -1);
  return result;
}

function attemptMode(appearance: ReviewAppearance): ReviewAppearanceHistoryEntry {
  return appearanceHistoryEntry(appearance);
}

function EmptyDurableReviewSession({
  exerciseTypes,
  record = true,
  returnTarget,
}: Pick<DurableReviewEngineProps, "exerciseTypes" | "record" | "returnTarget">) {
  // Preserve the empty review's language read and appearance initialization.
  getEventLanguage();
  const { views } = useLakelandSteps();
  useState<ReviewAppearance>(() =>
    rollAppearanceForTypes(exerciseTypes, [], Math.random, [], false)
  );
  usePrefetchLakelandSessionEnd(false);

  if (views) return <views.EmptySessionView target={returnTarget} learn={false} practice={!record} />;
  return (
    <main className={`${styles.page} mx-auto flex w-full flex-1 flex-col items-center justify-center gap-4 px-4 py-8 text-center`} data-settled="session-empty">
      {!record && (
        <p className="text-sm font-extrabold text-(--color-accent-pop)">
          Practice — does not change your schedule.
        </p>
      )}
      <ZeroDueState title="No reviews due in this lesson." />
      <SessionExitControl target={returnTarget} />
    </main>
  );
}

function DurableReviewEngineSession(props: DurableReviewEngineProps) {
  if (props.members.length === 0) {
    return <EmptyDurableReviewSession {...props} />;
  }
  return <ActiveDurableReviewEngineSession {...props} />;
}

function ActiveDurableReviewEngineSession({
  lesson,
  members,
  sessionMode,
  exerciseTypes,
  mcPool,
  priorAttempts,
  immediateReviewNids,
  record = true,
  lessonId,
  navigation,
  returnTarget,
  nextLessonId,
  nextLessonTitle = null,
  onComplete,
  dailyLearnTotal,
  typingEnabled,
  contentVersion,
  sessionLanguage,
  requestedCount,
  roundUpAccepted,
  selectionSnapshot,
  restored,
  onRecoveryRequired,
  runtime: providedRuntime,
  runtimeErrorRouter,
  undoKnownRouter,
  extras = null,
}: DurableReviewEngineProps) {
  const runtimeRef = useRef<ReviewCheckpointRuntime | null>(null);
  const leaving = useContext(SessionLeavingContext);
  useSendOnHideAndLeave(runtimeRef, leaving);
  // The next build: the lesson's Lakeland page and header, and the review
  // steps drawn by LakelandSteps once its chunk is here.
  const lakeland = useNextBuild();
  const { views } = useLakelandSteps();
  const quickReview = useQuickReviewActive();
  const storedPace = useStoredStudyPace();
  const quickChange = useQuickReviewChange();
  const pace = useMemo(() => ({ quick: quickReview }), [quickReview]);
  const completionSentRef = useRef(false);
  const resolvedRef = useRef(false);
  const [state, setState] = useState<ReviewSessionCheckpointStateV1 | null>(null);
  const [initialError, setInitialError] = useState<CheckpointUiError | null>(null);
  const router = useRouter();
  const sessionExit = useSessionExit(() => runtime.exit(), () => router.push(returnTarget.href));
  const [writeError, setWriteError] = useState<CheckpointUiError | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [frozenExerciseTypes] = useState(exerciseTypes);
  const [initialTypingAvailable] = useState(typingEnabled);
  const navigationKey = JSON.stringify(navigation);
  const frozenNavigation = useMemo(() => navigation, [navigationKey]);

  const routeRuntimeError = useCallback(async (error: unknown) => {
    if (runtimeErrorRouter) return runtimeErrorRouter(error);
    if (!(error instanceof CheckpointStoreError) || error.code !== "outside-progress" || !onRecoveryRequired) return false;
    try {
      onRecoveryRequired(await inspectReviewProgressRecovery({
        language: sessionLanguage,
        lessonId,
        contentVersion,
        availableMembers: lesson.members,
        practice: !record,
      }));
    } catch (inspectionError) {
      setWriteError(readableCheckpointError(inspectionError));
    }
    return true;
  }, [contentVersion, lesson.members, lessonId, onRecoveryRequired, record, runtimeErrorRouter, sessionLanguage]);

  useEffect(() => {
    let live = true;
    let mountedRuntime: ReviewCheckpointRuntime | null = null;
    setState(null);
    setInitialError(null);
    setWriteError(null);
    completionSentRef.current = false;
    void (async () => {
      try {
        mountedRuntime = providedRuntime ?? (restored
          ? restoreReviewRuntime({
              envelope: restored.envelope,
              members,
              typingAvailable: typingEnabled,
            })
          : await createFreshReviewRuntime({
              language: sessionLanguage,
              lessonId,
              plan: {
                contentVersion,
                members,
                exerciseTypes: frozenExerciseTypes,
                typingEnabled: initialTypingAvailable,
                requestedCount,
                roundUpAccepted,
                practice: !record,
                navigation: frozenNavigation,
                immediateReviewNids,
                priorAttempts,
              },
              selectionSnapshot: selectionSnapshot!,
              leaving,
            }));
        if (!live) {
          if (!providedRuntime) mountedRuntime.dispose();
          return;
        }
        mountedRuntime.setErrorHandler((error) => {
          if (live) void routeRuntimeError(error).then((routed) => {
            if (live && !routed) setWriteError(readableCheckpointError(error));
          });
        });
        runtimeRef.current = mountedRuntime;
        setState(mountedRuntime.state);
      } catch (error) {
        if (live) setInitialError(readableCheckpointError(error));
      }
    })();
    return () => {
      live = false;
      mountedRuntime?.setErrorHandler(null);
      if (!providedRuntime) mountedRuntime?.dispose();
      if (runtimeRef.current === mountedRuntime) runtimeRef.current = null;
    };
  }, [
    contentVersion,
    frozenExerciseTypes,
    frozenNavigation,
    immediateReviewNids,
    leaving,
    lessonId,
    members,
    priorAttempts,
    providedRuntime,
    record,
    restored,
    retryNonce,
    roundUpAccepted,
    routeRuntimeError,
    selectionSnapshot,
    sessionLanguage,
    initialTypingAvailable,
    requestedCount,
  ]);

  useEffect(() => {
    runtimeRef.current?.setTypingAvailable(typingEnabled);
  }, [typingEnabled]);

  useEffect(() => {
    resolvedRef.current = false;
  }, [state?.engine.appearanceSeq]);

  useEffect(() => {
    if (!onComplete || !state || state.engine.queue.length !== 0 || completionSentRef.current) return;
    completionSentRef.current = true;
    onComplete({ results: state.engine.results });
  }, [onComplete, state]);

  const adopt = useCallback((next: ReviewSessionCheckpointStateV1) => {
    setState(next);
    setWriteError(null);
    if (next.engine.queue.length === 0) void push();
  }, []);

  const handleFailure = useCallback(async (error: unknown) => {
    if (!(await routeRuntimeError(error))) setWriteError(readableCheckpointError(error));
  }, [routeRuntimeError]);

  const retryWrite = useCallback(async () => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    try {
      adopt(await runtime.retryFailed());
    } catch (error) {
      await handleFailure(error);
    }
  }, [adopt, handleFailure]);

  // A write the screen went ahead of failed: the screen goes back to what is
  // saved, and the failure shows as it always has (checkpoint error and Retry).
  // Writes queued behind it never ran; the failed one owns the message.
  const revertToSaved = useCallback(async (runtime: ReviewCheckpointRuntime, error: unknown) => {
    if (runtimeRef.current !== runtime) return;
    setState(runtime.state);
    if (error instanceof QueuedBehindFailedWriteError) return;
    await handleFailure(error);
  }, [handleFailure]);

  // The next card comes up on the tap; its write lands in order behind the
  // screen (see lib/optimisticAdvance.ts). A grade of 2-4 is followed at once
  // by the card's own continue, so its write is only watched here.
  const commitGrade = useCallback(async (rating: Rating) => {
    const runtime = runtimeRef.current;
    if (!runtime) throw new Error("Review checkpoint is not ready");
    try {
      const { preview, committed } = runtime.gradeFlipOptimistic(rating);
      if (preview) {
        if (rating === 1) {
          setState(preview);
          setWriteError(null);
        }
        void committed.catch((error) => revertToSaved(runtime, error));
        return;
      }
      const next = await committed;
      if (rating === 1) adopt(next);
      else setWriteError(null);
    } catch (error) {
      await handleFailure(error);
      throw error;
    }
  }, [adopt, handleFailure, revertToSaved]);

  const continueFlip = useCallback(async () => {
    const runtime = runtimeRef.current;
    if (!runtime || resolvedRef.current || runtime.hasFailedWrite) return;
    resolvedRef.current = true;
    try {
      const { preview, committed } = runtime.continueCommittedFlipOptimistic();
      if (preview) {
        setState(preview);
        setWriteError(null);
        void committed.catch((error) => revertToSaved(runtime, error));
        return;
      }
      adopt(await committed);
    } catch (error) {
      await handleFailure(error);
    }
  }, [adopt, handleFailure, revertToSaved]);

  const commitKnown = useCallback(async () => {
    const runtime = runtimeRef.current;
    if (!runtime) throw new Error("Review checkpoint is not ready");
    try {
      const event = await runtime.markCurrentKnown();
      adopt(runtime.state);
      return event;
    } catch (error) {
      await handleFailure(error);
      throw error;
    }
  }, [adopt, handleFailure]);

  const commitUndoKnown = useCallback<CommitUndoKnown>(async (event) => {
    try {
      const runtime = runtimeRef.current;
      const restored = undoKnownRouter
        ? await undoKnownRouter(event)
        : runtime ? await runtime.undoKnown(event) : false;
      const live = runtimeRef.current;
      if (restored && live) adopt(live.state);
      return restored;
    } catch (error) {
      await handleFailure(error);
      throw error;
    }
  }, [adopt, handleFailure, undoKnownRouter]);

  const reportWriter = useCallback(async (input: Parameters<typeof appendReportError>[0]) => {
    const runtime = runtimeRef.current;
    if (!runtime) throw new Error("Review checkpoint is not ready");
    try {
      const event = await runtime.reportCurrent({
        kind: input.kind,
        ...(input.note ? { note: input.note } : {}),
        card: input.card,
        ...(input.details ? { details: input.details } : {}),
      });
      adopt(runtime.state);
      return event;
    } catch (error) {
      await handleFailure(error);
      throw error;
    }
  }, [adopt, handleFailure]);
  const commitEngine = useCallback(async (
    mode: "mc" | "typed",
    result: McAttemptResult | TypedAttemptResult,
  ) => {
    const runtime = runtimeRef.current;
    if (!runtime || resolvedRef.current) return;
    if (runtime.hasFailedWrite) {
      runtime.keepAnswerForRetry({
        kind: "engine",
        mode,
        result: { correct: result.correct, hintUsed: "hintUsed" in result ? result.hintUsed : false },
      });
      return;
    }
    resolvedRef.current = true;
    const change = accountChanges();
    // The card on screen, which may be ahead of what is saved.
    const before = runtime.shownState;
    const index = before.engine.queue[0];
    const member = members[index];
    const appearance = before.engine.appearance;
    const noteAttempt = (resolved: ReviewEngineResolution) => {
      if (accountChanges() !== change) return;
      try {
        const event = {
          ...buildAttemptEvent({
            concept: member.nid,
            payload: {
              context: record ? "review" : "practice",
              mode: attemptMode(appearance),
              outcome: result.correct ? "correct" : "incorrect",
              ...(!result.correct && "selectedOption" in result
                ? { selected_distractor: boundedSelectedOption(result.selectedOption) }
                : {}),
              ...(mode === "typed"
                ? {
                    hint_used: "hintUsed" in result ? result.hintUsed : false,
                    typed_submissions: "typedSubmissions" in result ? result.typedSubmissions : 0,
                  }
                : {}),
              response_ms: result.responseMs,
              graduation_misses: Math.min(100, resolved.decision.next.misses),
              confirmed_failure: resolved.decision.confirmedFailure,
              ...("hiddenVariant" in result && result.hiddenVariant !== undefined
                ? { hidden_variant: result.hiddenVariant }
                : {}),
            },
          }),
          lang: sessionLanguage,
        };
        void appendPreparedAttempt(event).catch(() => undefined);
      } catch {
        // An attempt never stops the lesson.
      }
    };
    try {
      const { preview, committed } = runtime.resolveEngineOptimistic(mode, {
        correct: result.correct,
        hintUsed: "hintUsed" in result ? result.hintUsed : false,
      });
      if (preview) {
        // The next card is on screen; the attempt is recorded once the write lands.
        setState(preview);
        setWriteError(null);
        void committed.then(noteAttempt, (error) => revertToSaved(runtime, error));
        return;
      }
      const resolved = await committed;
      noteAttempt(resolved);
      adopt(resolved.state);
    } catch (error) {
      await handleFailure(error);
    }
  }, [adopt, handleFailure, members, record, revertToSaved, sessionLanguage]);

  const commitGender = useCallback(async (result: GenderAttemptResult) => {
    const runtime = runtimeRef.current;
    if (!runtime || resolvedRef.current) return;
    if (runtime.hasFailedWrite) {
      runtime.keepAnswerForRetry({ kind: "gender" });
      return;
    }
    resolvedRef.current = true;
    const change = accountChanges();
    const before = runtime.shownState;
    const index = before.engine.queue[0];
    const member = members[index];
    const noteAttempt = (resolved: ReviewEngineResolution) => {
      if (accountChanges() !== change) return;
      try {
        const event = {
          ...buildAttemptEvent({
            concept: member.nid,
            payload: {
              context: record ? "review" : "practice",
              mode: "gender",
              outcome: result.correct ? "correct" : "incorrect",
              ...(!result.correct ? { selected_distractor: boundedSelectedOption(result.selectedOption) } : {}),
              response_ms: result.responseMs,
              graduation_misses: Math.min(100, resolved.decision.next.misses),
              confirmed_failure: false,
            },
          }),
          lang: sessionLanguage,
        };
        void appendPreparedAttempt(event).catch(() => undefined);
      } catch {
        // An attempt never stops the lesson.
      }
    };
    try {
      const { preview, committed } = runtime.resolveGenderOptimistic();
      if (preview) {
        setState(preview);
        setWriteError(null);
        void committed.then(noteAttempt, (error) => revertToSaved(runtime, error));
        return;
      }
      const resolved = await committed;
      noteAttempt(resolved);
      adopt(resolved.state);
    } catch (error) {
      await handleFailure(error);
    }
  }, [adopt, handleFailure, members, record, revertToSaved, sessionLanguage]);

  // The runtime state is the card admission boundary. Keep the listener out
  // of loading/resume/interlude and completion renders until a current member
  // can actually be mounted by the exercise below.
  const prefetchCurrentIdx = state?.engine.queue[0] ?? null;
  const prefetchReady = Boolean(
    !initialError &&
    state &&
    runtimeRef.current &&
    state.engine.queue.length > 0 &&
    prefetchCurrentIdx !== null &&
    members[prefetchCurrentIdx],
  );
  usePrefetchLakelandSessionEnd(prefetchReady);

  if (initialError) {
    return (
      <CheckpointErrorState
        error={initialError}
        language={sessionLanguage}
        lessonId={lessonId}
        mode={providedRuntime?.envelope.mode ?? (record ? "review" : "practice")}
        returnTarget={returnTarget}
        onRetry={() => setRetryNonce((value) => value + 1)}
      />
    );
  }
  if (!state || !runtimeRef.current) {
    return <SessionPending text="Saving your place…" target={returnTarget} />;
  }

  const runtime = runtimeRef.current;
  const { engine, plan } = state;
  const currentIdx = engine.queue[0] ?? null;
  const member = currentIdx === null ? null : members[currentIdx];
  const immediateReview = member ? plan.immediateReviewNids.includes(member.nid) : false;
  const localProgress = reviewSessionProgress(members.length, engine.queue);
  // While a word's save has failed no extra shows, not even an open one: the word comes back with its error.
  const extra = extras && engine.queue.length > 0 && !writeError && !runtime.hasFailedWrite
    ? extras.control.extra(localProgress.completed)
    : null;
  const sessionProgress = extras
    ? { completed: localProgress.completed + extras.control.done, total: localProgress.total + extras.control.total }
    : dailyLearnTotal === undefined
    ? localProgress
    : dailySessionProgress({
        segment: "review",
        reviewTotal: members.length,
        reviewCompleted: localProgress.completed,
        learnTotal: dailyLearnTotal,
        learnCompleted: 0,
      });

  if (engine.queue.length === 0) {
    if (onComplete) {
      return <SessionLoading target={returnTarget} onBeforeExit={() => runtime.exit()} text="Continuing…" />;
    }
    return (
      <SessionEnd
        lesson={lesson}
        lessonId={lessonId}
        language={sessionLanguage}
        results={engine.results}
        graduatedCount={null}
        todaysWords={{ language: sessionLanguage, reviewWords: members, since: runtime.envelope.createdAt }}
        navigation={navigation}
        nextLessonId={nextLessonId}
        nextLessonTitle={nextLessonTitle}
        reviewMode={sessionMode}
        returnTarget={returnTarget}
      />
    );
  }

  const appearanceKey = `${runtime.envelopeId}:${engine.appearanceSeq}:${
    engine.phase.phase === "feedback-committed" ? engine.phase.operationId : "active"
  }`;
  // A choose, type or article step: today's card between its flag and
  // "Already knew"; the next build's step places both itself.
  const exercise = (node: ReactElement<{ flag?: ReactNode; known?: ReactNode }>, shortcut?: "5" | "K") => {
    const flag = <ReportErrorButton member={member!} onReported={() => undefined} reportWriter={reportWriter} className={views ? lakelandStyles.flag : undefined} />;
    const known = <KnownButton member={member!} onKnown={() => undefined} commitKnown={commitKnown} commitUndoKnown={commitUndoKnown} shortcut={shortcut} className={views?.stepClasses.known} />;
    if (views) return cloneElement(node, { flag, known });
    return (
      <div className={`${styles.exercise} relative flex flex-1 flex-col gap-3`}>
        <CardAudioButton
          member={member!}
          step={engine.appearance.mode === "mc"
            ? engine.appearance.forward ? "choice-fwd" : "choice-back"
            : engine.appearance.mode === "gender" ? "gender" : "typed"}
          targetFirst={engine.appearance.mode === "mc" && engine.appearance.forward}
          lang={sessionLanguage}
          text={engine.appearance.mode === "gender" ? displayTarget(member!, sessionLanguage) : classicExerciseAudioText(member!, sessionLanguage)}
        />
        {flag}
        {node}
        {known}
      </div>
    );
  };
  const guideNote = extra && extra.kind === "grammar"
    ? reviewScheduleExplainer(!extra.again, undefined, "item")
    : reviewScheduleExplainer(record, undefined, "word");
  const cardContent = (
    <>
      {/* Practice has this one line where a review has its two rows: the step under it keeps the room they give a verdict. */}
      {views && !record && (
        <div data-lk-eyebrow-row="" data-lk-practice-line="" className="mt-(--lk-anchor-gap) flex min-h-[1.125rem] items-center justify-center pl-0 pr-[88px] text-center text-[0.8125rem] font-semibold leading-[1.125rem] text-(--color-text-dim) min-[400px]:px-[88px]">
          {PRACTICE_LINE}
        </div>
      )}
      {extras && extra ? (
        <PaceProvider value={pace}>
          <extras.Card key={extra.id} extra={extra} mix={extras.control} lesson={lesson} typing={typingEnabled} />
        </PaceProvider>
      ) : (<>
      {views && record && <views.ReviewEyebrow on={quickReview} onChange={quickChange.onChange} buttonRef={quickChange.switchRef}
        paceLabel={reviewPaceLabel(storedPace, quickReview)} hint={reviewTimingNote(storedPace, quickReview)} />}
      {member && (
        <PaceProvider value={pace}>
        <ExerciseCheckpointProvider
          key={appearanceKey}
          port={{
            appearanceId: appearanceKey,
            ...(engine.exercise ? { initial: engine.exercise } : {}),
            onChange: (snapshot) => runtime.onExerciseChange(snapshot, engine.appearanceSeq),
          }}
        >
          {engine.appearance.mode === "flip" && (
            <ReviewCard
              member={member}
              lesson={lesson}
              direction={engine.appearance.forward ? "flip_fwd" : "flip_back"}
              onGraded={() => void continueFlip()}
              onKnown={() => undefined}
              onReported={() => undefined}
              record={record && !immediateReview && !engine.outcomes[currentIdx!].failureRecorded}
              stepPayload={immediateReview ? immediateReviewStepPayload() : undefined}
              affirmationIndex={engine.appearanceSeq}
              commitGrade={commitGrade}
              commitKnown={commitKnown}
              commitUndoKnown={commitUndoKnown}
              reportWriter={reportWriter}
            />
          )}
          {engine.appearance.mode === "mc" && exercise(
            <McExercise member={member} lesson={lesson} forward={engine.appearance.forward} mcPool={mcPool} onResult={(result) => void commitEngine("mc", result)} affirmationIndex={engine.appearanceSeq} />
          )}
          {engine.appearance.mode === "typed" && exercise(
            <TypedExercise member={member} onResult={(result) => void commitEngine("typed", result)} affirmationIndex={engine.appearanceSeq} />
          )}
          {engine.appearance.mode === "gender" && exercise(
            <GenderExercise member={member} onResult={(result) => void commitGender(result)} affirmationIndex={engine.appearanceSeq} language={sessionLanguage} />,
            genderKnownShortcut(member, sessionLanguage),
          )}
        </ExerciseCheckpointProvider>
        </PaceProvider>
      )}
      </>)}
    </>
  );
  return (
    <ReviewRatingGuideProvider>
    <InReviewContext.Provider value={true}>
    <main className={lakeland ? lakelandStyles.page : `${styles.page} ${styles.activePage} mx-auto flex w-full flex-1 flex-col gap-4 px-4 py-6`}>
      <header className={`${styles.studyHeader} flex flex-col gap-3`}>
        <SessionStageBar
          lakeland={lakeland}
          exit={<SessionExitControl exit={sessionExit} target={returnTarget} onBeforeExit={() => runtime.exit()} variant={lakeland ? "lakeland" : "bar"} />}
          progress={lakeland ? (
            <LessonMiniTrail completed={sessionProgress.completed} total={sessionProgress.total} unit={extras ? REVIEW_ITEMS : undefined} />
          ) : (
            <SessionProgressBar {...sessionProgress} variant="bar" />
          )}
          menu={<><PaceMenuItem /><ModalitySuspensionControl compact /><ReportAppProblemMenuItem /><SessionSettingsMenuItem onBeforeLeave={() => runtime.exit()} />{record && views && <views.ReviewRatingGuideMenuItem />}</>}
        />
        <SessionExitFailureAlert exit={sessionExit} />
        {record && !views && <QuickReviewSwitch on={quickReview} onChange={quickChange.onChange} buttonRef={quickChange.switchRef} hint={reviewTimingNote(storedPace, quickReview)} />}
        {!record && !views && (
          <p className="text-sm font-extrabold text-(--color-accent-pop)">
            {PRACTICE_LINE}
          </p>
        )}
        {!sessionExit.failed && writeError && (
          <div role="alert" className={`${styles.alert} flex flex-col gap-2 rounded-2xl border border-(--color-grade-again) p-3`}>
            <p className="text-sm font-bold text-(--color-grade-again)">{writeError.message}</p>
            {writeError.canDiscard && <CheckpointStorageRecovery language={sessionLanguage} lessonId={lessonId} mode={runtime.envelope.mode} onRetry={retryWrite} />}
            {runtime.hasFailedWrite && (
              <button type="button" className="min-h-[44px] rounded-xl font-extrabold" onClick={() => void retryWrite()}>
                Retry save
              </button>
            )}
          </div>
        )}
        {quickChange.dialog}
      </header>
      {views ? <views.ReviewRatingGuideArea note={guideNote}>{cardContent}</views.ReviewRatingGuideArea> : cardContent}
    </main>
    </InReviewContext.Provider>
    </ReviewRatingGuideProvider>
  );
}

type DurableReviewEngineProps = {
  lesson: Lesson;
  members: LessonMember[];
  /** Single-mode projection, used only to build completion links. */
  sessionMode: ReviewSessionMode;
  /** Axis-2 toggle set — the authority for which exercise each appearance
   *  actually uses. */
  exerciseTypes: ExerciseTypeSelection;
  mcPool: McPoolEntry[];
  priorAttempts: AttemptEvent[];
  immediateReviewNids: ReadonlySet<string>;
  lessonId: string;
  navigation: ParsedSessionNavigation;
  returnTarget: SessionReturnTarget;
  nextLessonId: string | null;
  nextLessonTitle?: string | null;
  onComplete?: (summary: ReviewCompletionSummary) => void;
  dailyLearnTotal?: number;
  typingEnabled: boolean;
  /** Whether outcomes feed FSRS. False for Library ahead-of-schedule
   *  practice: mc/typed passes and flip self-grades are still appended to the
   *  log (they sync + replay), but tagged `payload.step` so FSRS replay skips
   *  them — practicing a non-due card must not move its schedule. See the
   *  practice-session decision comment at `practice` above. */
  record?: boolean;
  contentVersion: string;
  sessionLanguage: LanguageCode;
  requestedCount: number | "all";
  roundUpAccepted: boolean;
  selectionSnapshot: ReviewSelectionSnapshot | null;
  restored: Extract<ReviewResumeInspection, {kind: "resume"}> | null;
  onRecoveryRequired?: (inspection: Extract<ReviewResumeInspection, {kind: "recovery"}>) => void;
  runtime?: ReviewCheckpointRuntime;
  runtimeErrorRouter?: (error: unknown) => Promise<boolean>;
  /** A Daily session routes Undo to whichever segment is active at the tap. */
  undoKnownRouter?: CommitUndoKnown;
  /** The grammar and sentences between a Review's words. */
  extras?: ReviewExtras | null;
};

function ReviewEngineSession(props: DurableReviewEngineProps) {
  return (
    <>
      <span hidden data-session-engine="DurableReviewEngineSession" />
      <DurableReviewEngineSession {...props} />
    </>
  );
}
export { ReviewEngineSession };
/* ======================================================================== */
/* LEARN SESSION — term-based gauntlet */
/* ======================================================================== */

/**
 * Drives new terms through the five-touch-point gauntlet (flip_fwd ->
 * flip_back -> mc_fwd -> mc_back -> typed). Orchestration state (the step
 * pool, per-term progress, which entry runs next) lives here; gauntlet.ts
 * holds the pure sequencing rules and GauntletCard renders whichever single
 * step is currently live.
 *
 * Interleaving: the next step is picked at RANDOM
 * from the live pool via pickNextIndex — never the same term twice in a row
 * while another term is live. A wrong mc/typed answer re-queues that step
 * into the pool; it comes up again later at random.
 *
 * "Session progress overall" = number of words finished (or known-skipped)
 * out of the total, since the true unit of a Learn session is the TERM, not
 * the individual step (a term takes anywhere from 1 step — flip_fwd+Known —
 * to many, if it keeps missing mc/typed and re-queuing).
 */
interface LearnGauntletSessionProps {
  lesson: Lesson;
  terms: LessonMember[];
  mcPool: McPoolEntry[];
  lessonId: string;
  navigation: ParsedSessionNavigation;
  returnTarget: SessionReturnTarget;
  nextLessonId: string | null;
  nextLessonTitle?: string | null;
  reviewMode: ReviewSessionMode;
  onComplete?: (summary: LearnCompletionSummary) => void;
  dailyReviewTotal?: number;
  typingEnabled: boolean;
  contentVersion?: string;
  sessionLanguage?: LanguageCode;
  exerciseTypes?: ExerciseTypeSelection;
  requestedCount?: number | "all";
  roundUpAccepted?: boolean;
  selectionSnapshot?: LearnSelectionSnapshot | null;
  restored?: Extract<LearnResumeInspection, {kind: "resume"}> | null;
  onRecoveryRequired?: (
    inspection: Extract<LearnResumeInspection, {kind: "recovery"}>,
  ) => void;
  runtime?: SessionCheckpointRuntime;
  runtimeErrorRouter?: (error: unknown) => Promise<boolean>;
  /** A Daily session routes Undo to whichever segment is active at the tap. */
  undoKnownRouter?: CommitUndoKnown;
}

function LearnGauntletSession(props: LearnGauntletSessionProps) {
  if (
    props.terms.length > 0 &&
    props.contentVersion &&
    props.sessionLanguage &&
    props.exerciseTypes &&
    props.requestedCount !== undefined &&
    (props.runtime || props.selectionSnapshot || props.restored)
  ) {
    return (
      <>
        <span hidden data-session-engine="DurableLearnGauntletSession" />
        <DurableLearnGauntletSession
          {...props}
          contentVersion={props.contentVersion}
          sessionLanguage={props.sessionLanguage}
          exerciseTypes={props.exerciseTypes}
          requestedCount={props.requestedCount}
          roundUpAccepted={props.roundUpAccepted ?? false}
          selectionSnapshot={props.selectionSnapshot ?? null}
          restored={props.restored ?? null}
        />
      </>
    );
  }
  return (
    <>
      <span hidden data-session-engine="LegacyLearnGauntletSession" />
      <LegacyLearnGauntletSession {...props} />
    </>
  );
}

type DurableLearnProps = LearnGauntletSessionProps & {
  contentVersion: string;
  sessionLanguage: LanguageCode;
  exerciseTypes: ExerciseTypeSelection;
  requestedCount: number | "all";
  roundUpAccepted: boolean;
  selectionSnapshot: LearnSelectionSnapshot | null;
  restored: Extract<LearnResumeInspection, {kind: "resume"}> | null;
  runtime?: SessionCheckpointRuntime;
  runtimeErrorRouter?: (error: unknown) => Promise<boolean>;
  /** A Daily session routes Undo to whichever segment is active at the tap. */
  undoKnownRouter?: CommitUndoKnown;
};

/**
 * A review or Learn session in progress: when the page is hidden or unloads, save the exercise draft (instead of waiting
 * out the runtime's 2 s debounce) and send; when the learner leaves, send once after the runtime's writes.
 * Best effort: an unloading page may not finish.
 */
function useSendOnHideAndLeave(
  runtimeRef: { readonly current: { flushView(): Promise<unknown> } | null },
  leaving: SessionLeaving | undefined,
) {
  useEffect(() => {
    const flush = () => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      void runtime.flushView().catch(() => undefined).then(() => push()).catch(() => undefined);
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [runtimeRef]);
  // Leaving a half review sends it once: wait for the runtime's writes, then fullSync.
  // Its own effect, so Retry and changed props (which restart the runtime) do not send.
  useEffect(() => {
    return () => {
      const runtime = runtimeRef.current;
      if (!runtime) return;
      queueMicrotask(() => {
        if (!leaving?.left) return;
        void runtime.flushView().catch(() => undefined).then(() => {
          void fullSync().catch(() => undefined);
        });
      });
    };
  }, [runtimeRef, leaving]);
}

interface CheckpointUiError { message: string; canDiscard: boolean }
function readableCheckpointError(error: unknown): CheckpointUiError {
  return {
    message: error instanceof Error ? error.message : "This lesson could not save your place.",
    canDiscard: error instanceof CheckpointStoreError && error.code === "storage-budget" && error.budgetKind === "total",
  };
}

/** A session that could not set up its place: the reason, room to make, Retry, the way out. */
function CheckpointErrorState({
  error,
  language,
  lessonId,
  mode,
  returnTarget,
  onRetry,
}: {
  error: CheckpointUiError;
  language: string;
  lessonId: string;
  mode: string;
  returnTarget: SessionReturnTarget;
  onRetry: () => void;
}) {
  const { views } = useLakelandSteps();
  const recovery = error.canDiscard && (
    <CheckpointStorageRecovery language={language} lessonId={lessonId} mode={mode} onRetry={onRetry} />
  );
  if (views) {
    return <views.CheckpointErrorView target={returnTarget} message={error.message} recovery={recovery} onRetry={onRetry} />;
  }
  return (
    <main className={`${styles.page} mx-auto flex w-full flex-1 flex-col items-center justify-center gap-4 px-4 py-8 text-center`} data-settled="session-checkpoint-error">
      <p className="text-sm font-bold text-(--color-grade-again)">{error.message}</p>
      {recovery}
      <button
        type="button"
        className="primary-action min-h-[44px] w-full rounded-2xl px-5 py-3 text-sm font-extrabold text-(--color-on-accent)"
        onClick={onRetry}
      >
        Retry
      </button>
      <SessionExitControl target={returnTarget} />
    </main>
  );
}

/** The first durable integration slice. The checkpoint runtime owns the
 * queue and every event-producing transition; the card only owns the local
 * view state captured by ExerciseCheckpointProvider. */
function DurableLearnGauntletSession({
  lesson,
  terms,
  mcPool,
  lessonId,
  navigation,
  returnTarget,
  nextLessonId,
  nextLessonTitle = null,
  reviewMode,
  onComplete,
  typingEnabled,
  contentVersion,
  sessionLanguage,
  exerciseTypes,
  requestedCount,
  roundUpAccepted,
  selectionSnapshot,
  restored,
  onRecoveryRequired,
  runtime: providedRuntime,
  runtimeErrorRouter,
  undoKnownRouter,
}: DurableLearnProps) {
  const configuredSteps = useMemo(
    () => gauntletStepSequence(typingEnabled),
    [typingEnabled],
  );
  const navigationKey = JSON.stringify(navigation);
  // Parsed navigation is a fresh object on each parent render. Freeze the
  // equivalent value so checkpoint initialization cannot restart itself.
  const frozenNavigation = useMemo(() => navigation, [navigationKey]);
  const { active: typingSuspendedHere } = useModalitySuspension(TYPING_MODALITY);
  // The next build's lesson page (Phone Lesson v3): the Lakeland header, the
  // step label as the word anchor's eyebrow, the page on --lk-surface.
  const lakeland = useNextBuild();
  const runtimeRef = useRef<SessionCheckpointRuntime | null>(null);
  const leaving = useContext(SessionLeavingContext);
  useSendOnHideAndLeave(runtimeRef, leaving);
  const completionSentRef = useRef(false);
  const [state, setState] = useState<LearnSessionCheckpointStateV1 | null>(null);
  const [initialError, setInitialError] = useState<CheckpointUiError | null>(null);
  const router = useRouter();
  const sessionExit = useSessionExit(() => runtime.exit(), () => router.push(returnTarget.href));
  const [writeError, setWriteError] = useState<CheckpointUiError | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const routeRuntimeError = useCallback(async (error: unknown) => {
    if (runtimeErrorRouter) return runtimeErrorRouter(error);
    if (
      !(error instanceof CheckpointStoreError) ||
      error.code !== "outside-progress" ||
      !onRecoveryRequired
    ) return false;
    try {
      onRecoveryRequired(await inspectLearnProgressRecovery({
        language: sessionLanguage,
        lessonId,
        contentVersion,
        availableMembers: terms,
      }));
    } catch (inspectionError) {
      setWriteError(readableCheckpointError(inspectionError));
    }
    return true;
  }, [contentVersion, lessonId, onRecoveryRequired, runtimeErrorRouter, sessionLanguage, terms]);

  useEffect(() => {
    let live = true;
    let mountedRuntime: SessionCheckpointRuntime | null = null;
    setState(null);
    setInitialError(null);
    setWriteError(null);
    completionSentRef.current = false;
    void (async () => {
      try {
        // Strict Mode can clean up and replay this effect immediately. Only the
        // live mount may create the first durable checkpoint for the lesson.
        if (!providedRuntime && !restored) {
          await Promise.resolve();
          if (!live) return;
        }
        mountedRuntime = providedRuntime ?? (restored
          ? restoreLearnRuntime({
              envelope: restored.envelope,
              terms,
              immediateReviewEnabled: getStoredImmediateReviewEnabled(),
            })
          : await createFreshLearnRuntime({
              language: sessionLanguage,
              lessonId,
              plan: {
                contentVersion,
                terms,
                exerciseTypes,
                typingEnabled,
                stepSequence: [...configuredSteps],
                requestedCount,
                roundUpAccepted,
                navigation: frozenNavigation,
              },
              immediateReviewEnabled: getStoredImmediateReviewEnabled(),
              selectionSnapshot: selectionSnapshot!,
              leaving,
            }));
        if (!live) {
          if (!providedRuntime) mountedRuntime.dispose();
          return;
        }
        mountedRuntime.setErrorHandler((error) => {
          if (live) void routeRuntimeError(error).then((routed) => {
            if (live && !routed) setWriteError(readableCheckpointError(error));
          });
        });
        runtimeRef.current = mountedRuntime;
        setState(mountedRuntime.state);
      } catch (error) {
        if (live) setInitialError(readableCheckpointError(error));
      }
    })();
    return () => {
      live = false;
      mountedRuntime?.setErrorHandler(null);
      if (!providedRuntime) mountedRuntime?.dispose();
      if (runtimeRef.current === mountedRuntime) runtimeRef.current = null;
    };
  }, [
    configuredSteps,
    contentVersion,
    exerciseTypes,
    leaving,
    lessonId,
    frozenNavigation,
    requestedCount,
    providedRuntime,
    restored,
    retryNonce,
    roundUpAccepted,
    routeRuntimeError,
    selectionSnapshot,
    sessionLanguage,
    terms,
    typingEnabled,
  ]);

  useEffect(() => {
    if (
      !onComplete ||
      !state ||
      state.engine.queue.length !== 0 ||
      completionSentRef.current
    ) return;
    completionSentRef.current = true;
    onComplete({
      graduated: state.engine.progressByTerm.filter(({ graduated }) => graduated).length,
      known: state.engine.retirements.filter(({ cause }) => cause === "known").length,
      total: terms.length,
    });
  }, [onComplete, state, terms.length]);

  const retryWrite = useCallback(async () => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    try {
      const next = await runtime.retryFailed();
      setState(next);
      setWriteError(null);
      if (next.engine.queue.length === 0) void push();
    } catch (error) {
      if (await routeRuntimeError(error)) return;
      setWriteError(readableCheckpointError(error));
    }
  }, [routeRuntimeError]);

  // A write the screen went ahead of failed: the screen goes back to what is
  // saved, and the failure shows as it always has (checkpoint error and Retry).
  // Writes queued behind it never ran; the failed one owns the message.
  const revertToSaved = useCallback(async (runtime: SessionCheckpointRuntime, error: unknown) => {
    if (runtimeRef.current !== runtime) return;
    setState(runtime.state);
    if (error instanceof QueuedBehindFailedWriteError) return;
    if (await routeRuntimeError(error)) return;
    setWriteError(readableCheckpointError(error));
  }, [routeRuntimeError]);

  const commitResolution = useCallback(async (input: {
    correct: boolean;
    graduationMode?: "mc" | "typed";
    hintUsed?: boolean;
  }) => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    try {
      // The next step comes up on the tap; its write (and the derived-state
      // rebuild behind it) lands in order behind the screen. No preview when
      // this step ends the session: the end waits for its write.
      const { preview, committed } = runtime.resolveOptimistic(input);
      if (preview) {
        setState(preview);
        setWriteError(null);
        void committed.catch((error) => revertToSaved(runtime, error));
        return;
      }
      const next = await committed;
      setState(next);
      setWriteError(null);
      if (next.engine.queue.length === 0) void push();
    } catch (error) {
      if (await routeRuntimeError(error)) return;
      setWriteError(readableCheckpointError(error));
    }
  }, [revertToSaved, routeRuntimeError]);

  const commitKnown = useCallback(async () => {
    const runtime = runtimeRef.current;
    if (!runtime) throw new Error("Learn checkpoint is not ready");
    try {
      const event = await runtime.markCurrentKnown();
      const next = runtime.state;
      setState(next);
      setWriteError(null);
      if (next.engine.queue.length === 0) void push();
      return event;
    } catch (error) {
      if (!(await routeRuntimeError(error))) {
        setWriteError(readableCheckpointError(error));
      }
      throw error;
    }
  }, [routeRuntimeError]);

  const commitUndoKnown = useCallback<CommitUndoKnown>(async (event) => {
    try {
      const runtime = runtimeRef.current;
      const restored = undoKnownRouter
        ? await undoKnownRouter(event)
        : runtime ? await runtime.undoKnown(event) : false;
      const live = runtimeRef.current;
      if (restored && live) {
        setState(live.state);
        setWriteError(null);
      }
      return restored;
    } catch (error) {
      if (!(await routeRuntimeError(error))) {
        setWriteError(readableCheckpointError(error));
      }
      throw error;
    }
  }, [routeRuntimeError, undoKnownRouter]);

  const reportWriter = useCallback(async (
    input: Parameters<typeof appendReportError>[0],
  ) => {
    const runtime = runtimeRef.current;
    if (!runtime) throw new Error("Learn checkpoint is not ready");
    try {
      const event = await runtime.reportCurrent({
        kind: input.kind,
        ...(input.note ? { note: input.note } : {}),
        card: input.card,
        ...(input.details ? { details: input.details } : {}),
      });
      const next = runtime.state;
      setState(next);
      setWriteError(null);
      if (next.engine.queue.length === 0) void push();
      return event;
    } catch (error) {
      if (!(await routeRuntimeError(error))) {
        setWriteError(readableCheckpointError(error));
      }
      throw error;
    }
  }, [routeRuntimeError]);

  // The runtime must expose a live term before the first interaction can arm
  // the end prefetch. Loading/resume/interlude and completed queues stay
  // outside this admission boundary.
  const prefetchCurrent = state ? state.engine.queue[state.engine.currentIndex] ?? null : null;
  const prefetchCurrentTerm = prefetchCurrent ? terms[prefetchCurrent.termIndex] : null;
  const prefetchCurrentProgress = prefetchCurrent ? state?.engine.progressByTerm[prefetchCurrent.termIndex] : null;
  usePrefetchLakelandSessionEnd(Boolean(
    !initialError &&
    state &&
    runtimeRef.current &&
    state.engine.queue.length > 0 &&
    prefetchCurrent &&
    prefetchCurrentTerm &&
    prefetchCurrentProgress,
  ));

  if (initialError) {
    return (
      <CheckpointErrorState
        error={initialError}
        language={sessionLanguage}
        lessonId={lessonId}
        mode={providedRuntime?.envelope.mode ?? "learn"}
        returnTarget={returnTarget}
        onRetry={() => setRetryNonce((value) => value + 1)}
      />
    );
  }

  if (!state || !runtimeRef.current) {
    return <SessionPending text="Saving your place…" target={returnTarget} />;
  }

  const runtime = runtimeRef.current;
  const { engine, plan } = state;
  const current = engine.queue[engine.currentIndex] ?? null;
  const currentTerm = current ? terms[current.termIndex] : null;
  const currentProgress = current ? engine.progressByTerm[current.termIndex] : null;
  const known = engine.retirements.filter(({ cause }) => cause === "known").length;
  const graduated = engine.progressByTerm.filter(({ graduated: value }) => value).length;
  const finished = learnFinished(engine);

  if (engine.queue.length === 0) {
    const summary = { graduated, known, total: terms.length };
    if (onComplete) {
      return <SessionLoading target={returnTarget} onBeforeExit={() => runtime.exit()} text="Finishing…" card={false} />;
    }
    return (
      <SessionEnd
        lesson={lesson}
        lessonId={lessonId}
        language={sessionLanguage}
        results={[]}
        graduatedCount={summary}
        todaysWords={{ language: sessionLanguage, newWords: terms }}
        navigation={navigation}
        nextLessonId={nextLessonId}
        nextLessonTitle={nextLessonTitle}
        reviewMode={reviewMode}
        returnTarget={returnTarget}
      />
    );
  }

  return (
    <main className={lakeland ? lakelandStyles.page : `${styles.page} ${styles.activePage} mx-auto flex w-full flex-1 flex-col gap-4 px-4 py-6`}>
      {navigation.scope !== "practice" && (
        <AndroidUpdateLearnOpened reviewMode={navigation.mode === "review"} />
      )}
      <header className={`${styles.studyHeader} flex flex-col gap-3`}>
        <SessionStageBar
          lakeland={lakeland}
          exit={<SessionExitControl exit={sessionExit} target={returnTarget} onBeforeExit={() => runtime.exit()} variant={lakeland ? "lakeland" : "bar"} />}
          progress={
            lakeland ? (
              <LessonMiniTrail completed={finished} total={terms.length} />
            ) : (
              <SessionProgressBar
                completed={finished}
                total={terms.length}
                variant="bar"
                partial={currentProgress ? currentProgress.completed.length / Math.max(1, plan.stepSequence.length) : 0}
              />
            )
          }
          menu={<><PaceMenuItem /><ModalitySuspensionControl compact /><ReportAppProblemMenuItem /><SessionSettingsMenuItem onBeforeLeave={() => runtime.exit()} /></>}
        />
        <SessionExitFailureAlert exit={sessionExit} />
        {typingSuspendedHere && plan.stepSequence.includes("typed") && (
          <p className="text-xs font-semibold text-(--color-text-dim)">
            This lesson keeps its typing step. Typing is off from your next session.
          </p>
        )}
        {!sessionExit.failed && writeError && (
          <div role="alert" className={`${styles.alert} flex flex-col gap-2 rounded-2xl border border-(--color-grade-again) p-3`}>
            <p className="text-sm font-bold text-(--color-grade-again)">{writeError.message}</p>
            {writeError.canDiscard && <CheckpointStorageRecovery language={sessionLanguage} lessonId={lessonId} mode={runtime.envelope.mode} onRetry={retryWrite} />}
            <button type="button" className="min-h-[44px] rounded-xl font-extrabold" onClick={() => void retryWrite()}>
              Retry save
            </button>
          </div>
        )}
      </header>
      {current && currentProgress && (
        <GauntletSteps
          current={current.kind}
          completed={currentProgress.completed}
          sequence={[...plan.stepSequence]}
          lakeland={lakeland}
        />
      )}
      {current && currentTerm && currentProgress && (
        <ExerciseCheckpointProvider
          key={`${runtime.envelopeId}:${engine.appearanceSeq}`}
          port={{
            appearanceId: `${runtime.envelopeId}:${engine.appearanceSeq}`,
            ...(engine.exercise ? { initial: engine.exercise } : {}),
            onChange: (snapshot) =>
              runtime.onExerciseChange(snapshot, engine.appearanceSeq),
          }}
        >
          <GauntletCard
            member={currentTerm}
            lesson={lesson}
            step={current}
            mcPool={mcPool}
            misses={currentProgress.misses}
            onResolved={() => undefined}
            onKnown={() => undefined}
            onReported={() => undefined}
            commitResolution={commitResolution}
            commitKnown={commitKnown}
            commitUndoKnown={commitUndoKnown}
            reportWriter={reportWriter}
            stepSequence={[...plan.stepSequence]}
            affirmationIndex={engine.appearanceSeq}
          />
        </ExerciseCheckpointProvider>
      )}
    </main>
  );
}

function LegacyLearnGauntletSession({
  lesson,
  terms,
  mcPool,
  lessonId,
  navigation,
  returnTarget,
  nextLessonId,
  nextLessonTitle = null,
  reviewMode,
  onComplete,
  dailyReviewTotal,
  typingEnabled,
  sessionLanguage,
}: LearnGauntletSessionProps) {
  const stepSequence = useMemo(
    () => gauntletStepSequence(typingEnabled),
    [typingEnabled]
  );
  // Only to explain the frozen ladder to the learner; it never reshapes it.
  const { active: typingSuspendedHere } = useModalitySuspension(TYPING_MODALITY);
  const { views } = useLakelandSteps();
  const [queue, setQueue] = useState<GauntletStep[]>(() => initQueue(terms.length));
  // Initial pick: uniform random over the initial pool (one flip_fwd per
  // term), same distribution pickNextIndex(initQueue, null) would give.
  const [currentIndex, setCurrentIndex] = useState<number>(() =>
    terms.length > 0 ? Math.floor(Math.random() * terms.length) : -1
  );
  const [progressByTerm, setProgressByTerm] = useState<TermProgress[]>(() =>
    terms.map((_, i) => initTermProgress(i))
  );
  const [done, setDone] = useState(false);
  const [renderKey, setRenderKey] = useState(0);
  const completionSentRef = useRef(false);
  useEffect(() => {
    if (!done || !onComplete || completionSentRef.current) return;
    completionSentRef.current = true;
    onComplete({
      graduated: progressByTerm.filter((progress) => progress.graduated).length,
      known: progressByTerm.filter((progress) => progress.knownSkipped).length,
      total: terms.length,
    });
  }, [done, onComplete, progressByTerm, terms.length]);
  // As in ReviewEngineSession, allow one outcome per rendered step. Late callbacks from a
  // retired/advanced step and same-tick double-fires are ignored.
  const renderKeyRef = useRef(0);
  const resolvedRef = useRef(false);
  useEffect(() => {
    renderKeyRef.current = renderKey;
    resolvedRef.current = false;
  }, [renderKey]);
  const outcomeBlocked = useCallback(() => {
    if (done || resolvedRef.current || renderKeyRef.current !== renderKey) {
      return true;
    }
    resolvedRef.current = true;
    return false;
  }, [done, renderKey]);

  const current =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;
  const currentTerm = current ? terms[current.termIndex] : null;
  const currentProgress = current ? progressByTerm[current.termIndex] : null;

  // The current term is the card admission boundary. Empty lessons and the
  // completed queue never arm the end prefetch listener.
  usePrefetchLakelandSessionEnd(Boolean(current && currentTerm && !done));

  const finishedCount = useMemo(
    () => progressByTerm.filter((p) => p.graduated || p.knownSkipped).length,
    [progressByTerm]
  );
  const sessionProgress =
    dailyReviewTotal === undefined
      ? { completed: finishedCount, total: terms.length }
      : dailySessionProgress({
          segment: "learn",
          reviewTotal: dailyReviewTotal,
          reviewCompleted: 0,
          learnTotal: terms.length,
          learnCompleted: finishedCount,
        });

  const endSessionIfQueueEmpty = useCallback((nextQueue: GauntletStep[]) => {
    if (nextQueue.length === 0) {
      setDone(true);
      void push();
    }
  }, []);

  const handleResolved = useCallback(
    (correct: boolean) => {
      if (!current || outcomeBlocked()) return;
      const termProgress = progressByTerm[current.termIndex];
      const result = advance(
        queue,
        currentIndex,
        termProgress,
        correct,
        stepSequence
      );
      setQueue(result.queue);
      setProgressByTerm((prev) => {
        const next = prev.slice();
        next[current.termIndex] = result.progress;
        return next;
      });
      // Random interleaving: pick the next live step, avoiding an immediate
      // repeat of the same term whenever another term is live.
      setCurrentIndex(pickNextIndex(result.queue, current.termIndex));
      setRenderKey((k) => k + 1);
      endSessionIfQueueEmpty(result.queue);
    },
    [current, currentIndex, queue, progressByTerm, stepSequence, endSessionIfQueueEmpty]
  );

  const handleKnown = useCallback(() => {
    if (!current || outcomeBlocked()) return;
    const termProgress = progressByTerm[current.termIndex];
    const result = markKnown(queue, currentIndex, termProgress);
    setQueue(result.queue);
    setProgressByTerm((prev) => {
      const next = prev.slice();
      next[current.termIndex] = result.progress;
      return next;
    });
    setCurrentIndex(pickNextIndex(result.queue, current.termIndex));
    setRenderKey((k) => k + 1);
    endSessionIfQueueEmpty(result.queue);
  }, [current, currentIndex, queue, progressByTerm, endSessionIfQueueEmpty]);

  // Error report: retire the term from the session (same pool mechanics as
  // Known — a term has exactly one live step at a time, so dropping its
  // entry retires it from any step kind). The report_error event was
  // already appended by the ReportError sheet.
  const handleReported = handleKnown;

  if (terms.length === 0) {
    if (views) return <views.EmptySessionView target={returnTarget} learn />;
    return (
      <main className={`${styles.page} mx-auto flex w-full flex-1 flex-col items-center justify-center gap-4 px-4 py-8 text-center`} data-settled="session-empty">
        <ZeroDueState
          title="Nothing here"
          subtitle="No new words left to learn in this lesson."
        />
        <SessionExitControl target={returnTarget} />
      </main>
    );
  }

  if (done) {
    const graduated = progressByTerm.filter((p) => p.graduated).length;
    const known = progressByTerm.filter((p) => p.knownSkipped).length;
    if (onComplete) {
      return <SessionLoading target={returnTarget} text="Finishing…" card={false} />;
    }
    return (
      <SessionEnd
        lesson={lesson}
        lessonId={lessonId}
        language={sessionLanguage ?? getStoredLanguage()}
        results={[]}
        graduatedCount={{ graduated, known, total: terms.length }}
        navigation={navigation}
        nextLessonId={nextLessonId}
        nextLessonTitle={nextLessonTitle}
        reviewMode={reviewMode}
        returnTarget={returnTarget}
      />
    );
  }

  return (
    <main className={`${styles.page} ${styles.activePage} mx-auto flex w-full flex-1 flex-col gap-4 px-4 py-6`}>
      {navigation.scope !== "practice" && (
        <AndroidUpdateLearnOpened reviewMode={navigation.mode === "review"} />
      )}
      <header className={`${styles.studyHeader} flex flex-col gap-3`}>
        <SessionExitControl target={returnTarget} />
        <ModalitySuspensionControl compact />
        {/* The Learn ladder is frozen for the session: its LAST step creates
            the graduation evidence that anchors the pre-FSRS due plan.
            Dropping the typed rung mid-walk would move that boundary past
            terms that had already crossed it, marking them learned locally
            while never scheduling them. So say plainly that this session
            keeps its ladder. */}
        {typingSuspendedHere && stepSequence.includes("typed") && (
          <p className="text-xs font-semibold text-(--color-text-dim)">
            This lesson keeps its typing step. Typing is off from your next
            session.
          </p>
        )}
        <SessionProgressBar {...sessionProgress} />
      </header>
      {current && currentProgress && (
        <GauntletSteps
          current={current.kind}
          completed={currentProgress.completed}
          sequence={stepSequence}
        />
      )}
      {current && currentTerm && (
        <GauntletCard
          key={`${currentTerm.nid}-${current.kind}-${renderKey}`}
          member={currentTerm}
          lesson={lesson}
          step={current}
          mcPool={mcPool}
          misses={currentProgress?.misses ?? 0}
          onResolved={handleResolved}
          onKnown={handleKnown}
          onReported={handleReported}
          stepSequence={stepSequence}
          affirmationIndex={renderKey}
        />
      )}
    </main>
  );
}

/* ======================================================================== */
/* SESSION END                                                              */
/* ======================================================================== */

function DailySessionEnd({
  lesson,
  reviewSummary,
  learnSummary,
  learnTerms,
  reviewMembers,
  extras,
  sessionStartedAt,
  returnTarget,
  currentLessonId,
  exerciseTypes,
  sessionLanguage,
}: {
  lesson: Lesson;
  reviewSummary: ReviewCompletionSummary;
  learnSummary: LearnCompletionSummary | null;
  learnTerms: readonly LessonMember[];
  reviewMembers: readonly LessonMember[];
  /** Grammar points and sentences reviewed beside the words. */
  extras?: { readonly grammar: number; readonly sentences: number };
  sessionStartedAt: number | null;
  returnTarget: SessionReturnTarget;
  currentLessonId: string | null;
  exerciseTypes: ExerciseTypeSelection;
  sessionLanguage: LanguageCode;
}) {
  const counts = useMemo(() => {
    const result = { again: 0, hard: 0, good: 0, easy: 0 };
    for (const rating of reviewSummary.results) {
      if (rating === 1) result.again++;
      else if (rating === 2) result.hard++;
      else if (rating === 3) result.good++;
      else result.easy++;
    }
    return result;
  }, [reviewSummary.results]);
  const others = extras ? extras.grammar + extras.sentences : 0;
  const reviewed = reviewSummary.results.length + others;
  const lakeland = useLakelandSessionEnd();
  // Resolved once for the whole screen: the shown lesson's language, and the
  // language of the lesson the completion actions belong to.
  const lessonLanguage = lessonLinkLanguage(lesson.id) ?? sessionLanguage;
  const actionLanguage = (currentLessonId && lessonLinkLanguage(currentLessonId)) || sessionLanguage;

  if (lakeland.kind === "loading") return <LakelandSessionEndPending />;
  if (lakeland.kind === "ready") {
    return (
      <lakeland.module.LakelandDailySessionEnd
        language={lessonLanguage}
        actionLanguage={actionLanguage}
        title={drawnSessionTitle(lesson.title)}
        currentLessonId={currentLessonId}
        counts={{
          learned: learnSummary?.graduated ?? 0,
          knew: learnSummary?.known ?? 0,
          reviewed,
          ...(others > 0 ? { items: true as const } : {}),
          practice: false,
        }}
        words={{
          language: actionLanguage,
          newWords: learnTerms,
          reviewWords: reviewMembers,
          since: sessionStartedAt,
        }}
        reviewOnly={learnTerms.length === 0}
        returnTarget={returnTarget}
        exerciseTypes={exerciseTypes}
      />
    );
  }

  return (
    <main className={`${styles.page} ${styles.completionPage} relative mx-auto flex w-full flex-1 flex-col items-center justify-center gap-6 px-4 py-8 text-center`} data-settled="session-done">
      <div className={`${styles.completionTopBar} flex items-start justify-between gap-3 text-left`}>
        <div className="min-w-0 flex-1">
          <SessionExitControl target={returnTarget} variant="bar" />
        </div>
        <Link
          href="/settings"
          aria-label="Settings"
          title="Settings"
          className="header-action flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl text-(--color-text-dim) transition-colors hover:text-(--color-text)"
        >
          <GearIcon />
        </Link>
      </div>
      <div className={`${styles.completionIntro}`}>
        {/* Praise in the language being learned (elevate). */}
        {currentLessonId && sessionPraise(actionLanguage) && (
          <p className={styles.completionPraise} lang={actionLanguage}>
            {sessionPraise(actionLanguage)}
          </p>
        )}
        <h1 className={`${styles.completionTitle} font-(family-name:--font-display) text-2xl font-extrabold`}>
          Session complete
        </h1>
        <p className={`${styles.completionLesson} mt-1 font-medium text-(--color-text-dim)`}>
          <UkrainianTextRuns text={drawnSessionTitle(lesson.title)} language={lessonLanguage} />
        </p>
      </div>
      {/* Only what happened: a zero tile celebrated nothing (visual F19). A
          session of words the learner already knew still gets its hero. */}
      {reviewed === 0 && (learnSummary?.graduated ?? 0) === 0 && (learnSummary?.known ?? 0) > 0 && (
        <div className={`${styles.summaryGrid} grid w-full grid-cols-1 gap-3`}>
          <SessionKnownSummary known={learnSummary?.known ?? 0} variant="hero" />
        </div>
      )}
      {(reviewed > 0 || (learnSummary?.graduated ?? 0) > 0) && (
        <div className={`${styles.summaryGrid} grid w-full gap-3 ${reviewed > 0 && (learnSummary?.graduated ?? 0) > 0 ? "grid-cols-2" : "grid-cols-1"}`}>
          {(learnSummary?.graduated ?? 0) > 0 && (
            <div className={`${styles.summaryTile} stat-tile rounded-2xl px-4 py-5`} style={{ ["--i" as string]: 0 }}>
              <p className={styles.completionHero}>{learnSummary?.graduated}</p>
              <p className="mt-2 text-xs font-bold text-(--color-text-dim)">
                {learnSummary?.graduated === 1 ? "new word started" : "new words started"}
              </p>
            </div>
          )}
          {reviewed > 0 && (
            <div className={`${styles.summaryTile} stat-tile rounded-2xl px-4 py-5`} style={{ ["--i" as string]: 1 }}>
              <p className={styles.completionHero}>{reviewed}</p>
              <p className="mt-2 text-xs font-bold text-(--color-text-dim)">reviewed</p>
            </div>
          )}
        </div>
      )}
      {reviewSummary.results.length > 0 && (
        <dl className={`${styles.completionStats} grid w-full grid-cols-4 gap-2 text-center`}>
          <Stat label="Again" value={counts.again} tone="var(--color-grade-again)" />
          <Stat label="Hard" value={counts.hard} tone="var(--color-grade-hard)" />
          <Stat label="Good" value={counts.good} tone="var(--color-grade-good)" />
          <Stat label="Easy" value={counts.easy} tone="var(--color-grade-easy)" />
        </dl>
      )}
      {(learnSummary?.known ?? 0) > 0 && (reviewed > 0 || (learnSummary?.graduated ?? 0) > 0) && (
        <SessionKnownSummary known={learnSummary?.known ?? 0} variant="line" />
      )}
      <TodaysWords
        language={actionLanguage}
        newWords={learnTerms}
        reviewWords={reviewMembers}
        since={sessionStartedAt}
      />
      {currentLessonId && (
        <CompletionTrail language={actionLanguage} lessonId={currentLessonId} />
      )}
      <CompletionActionGroup className="completion-actions flex w-full flex-col gap-2">
        <CompletionReturnLink
          href={returnTarget.href}
          label={sessionEndReturnLabel(returnTarget)}
          className={`${styles.completionPrimary} primary-action min-h-[44px] w-full rounded-2xl px-5 py-3 text-sm font-extrabold text-(--color-on-accent)`}
          style={{ background: "var(--color-accent-gradient)" }}
        />
        {currentLessonId && (
          <DailyCompletionAction
            // From the id rather than the app: a daily id names its own
            // language, and this action belongs to that lesson.
            language={actionLanguage}
            currentLessonId={currentLessonId}
            returnTarget={returnTarget}
            exerciseTypes={exerciseTypes}
          />
        )}
      </CompletionActionGroup>
      {currentLessonId && (
        <CompletionPathwayReveal language={actionLanguage} />
      )}
    </main>
  );
}

function SessionEnd({
  lesson,
  lessonId,
  language,
  results,
  graduatedCount,
  navigation,
  nextLessonId,
  nextLessonTitle = null,
  reviewMode,
  returnTarget,
  todaysWords,
}: {
  lesson: Lesson;
  lessonId: string;
  language: LanguageCode;
  results: Rating[];
  graduatedCount: { graduated: number; known: number; total: number } | null;
  /** "Today's words" (calm pace): the session's new or reviewed words. */
  todaysWords?: Parameters<typeof TodaysWords>[0];
  navigation: ParsedSessionNavigation;
  nextLessonId: string | null;
  nextLessonTitle?: string | null;
  reviewMode: ReviewSessionMode;
  returnTarget: SessionReturnTarget;
}) {
  const counts = useMemo(() => {
    const c = { again: 0, hard: 0, good: 0, easy: 0 };
    for (const r of results) {
      if (r === 1) c.again++;
      else if (r === 2) c.hard++;
      else if (r === 3) c.good++;
      else if (r === 4) c.easy++;
    }
    return c;
  }, [results]);
  const lakeland = useLakelandSessionEnd();

  if (lakeland.kind === "loading") return <LakelandSessionEndPending />;
  if (lakeland.kind === "ready") {
    return (
      <lakeland.module.LakelandLessonSessionEnd
        language={lessonLinkLanguage(lessonId) ?? language}
        title={lesson.title}
        counts={{
          learned: graduatedCount?.graduated ?? 0,
          knew: graduatedCount?.known ?? 0,
          reviewed: graduatedCount ? 0 : results.length,
          practice: navigation.scope === "practice",
        }}
        words={todaysWords ?? null}
        reviewOnly={graduatedCount === null}
        completion={{
          lessonId,
          members: lesson.members,
          navigation,
          nextLessonId,
          nextLessonTitle,
          learnCount: getStoredLearnCount(),
          reviewMode,
        }}
      />
    );
  }

  return (
    <main className={`${styles.page} ${styles.completionPage} relative mx-auto flex w-full flex-1 flex-col items-center justify-center gap-6 px-4 py-8 text-center`} data-settled="session-done">
      <div className={`${styles.completionTopBar} flex items-start justify-between gap-3 text-left`}>
        <div className="min-w-0 flex-1">
          <SessionExitControl target={returnTarget} variant="bar" />
        </div>
        <Link
          href="/settings"
          aria-label="Settings"
          title="Settings"
          className="header-action flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl text-(--color-text-dim) transition-colors hover:text-(--color-text)"
        >
          <GearIcon />
        </Link>
      </div>
      <h1 className={`${styles.completionTitle} font-(family-name:--font-display) text-2xl font-extrabold`}>
        Session complete
      </h1>
      <p className={`${styles.completionLesson} font-medium text-(--color-text-dim)`}>
        <UkrainianTextRuns text={lesson.title} language={lessonLinkLanguage(lesson.id) ?? language} />
      </p>
      {graduatedCount ? (
        <>
          <p className="font-(family-name:--font-display) text-4xl font-extrabold text-(--color-accent-pop)">
            {graduatedCount.graduated}
            <span className="text-(--color-text-faint)">/{graduatedCount.total}</span>
          </p>
          <p className="text-sm font-medium text-(--color-text-dim)">
            new this session
            {graduatedCount.known > 0
              ? ` · ${markedAlreadyKnewLine(graduatedCount.known)}`
              : ""}
          </p>
        </>
      ) : (
        <>
          {/* Final ratings per word in every review mode: flip = the self-grade, mc/typed
              = the engine's final-outcome rating, so a word that missed then
              passed shows up under Hard. Again stays 0 in pure mc/typed
              sessions (wrong answers re-queue instead of grading Again). */}
          <dl className={`${styles.completionStats} grid w-full grid-cols-4 gap-2 text-center`}>
            <Stat label="Again" value={counts.again} tone="var(--color-grade-again)" />
            <Stat label="Hard" value={counts.hard} tone="var(--color-grade-hard)" />
            <Stat label="Good" value={counts.good} tone="var(--color-grade-good)" />
            <Stat label="Easy" value={counts.easy} tone="var(--color-grade-easy)" />
          </dl>
          <p className="text-sm font-medium text-(--color-text-dim)">
            {results.length} reviewed
          </p>
        </>
      )}
      {todaysWords && <TodaysWords {...todaysWords} />}
      <SessionCompletionActions
        lessonId={lessonId}
        members={lesson.members}
        navigation={navigation}
        nextLessonId={nextLessonId}
        nextLessonTitle={nextLessonTitle}
        learnCount={getStoredLearnCount()}
        reviewMode={reviewMode}
      />
    </main>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className={`${styles.statTile} stat-tile rounded-2xl px-2 py-3`}>
      <dt className="text-xs font-bold text-(--color-text-dim)">{label}</dt>
      <dd className="text-lg font-extrabold tabular-nums" style={{ color: tone }}>
        {value}
      </dd>
    </div>
  );
}

/** Gear icon linking to /settings. Placed only on the session-end
 *  screen — TabBar and the dashboard/home screens are owned by another
 *  concurrent change, so this is the one safe place to expose the new route
 *  from this task's file set. See final message for /settings nav wiring
 *  still needed elsewhere. */
function GearIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"
        stroke="currentColor"
        strokeWidth={2}
      />
      <path
        d="M19.4 13a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V19a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H5a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 6.6 6.6a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H11a1.65 1.65 0 0 0 1-1.51V5a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V11c.63.18 1.24.55 1.51 1.18.18.42.27.87.27 1.32Z"
        stroke="currentColor"
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
