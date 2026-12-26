"use client";

import { useEffect, useLayoutEffect, useState, useCallback, useRef, startTransition } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import {
  findLessonMeta,
  loadIndex,
  getStoredLanguage,
  getStoredLearnCount,
  getStoredReviewCount,
  type LanguageCode,
  type LearnCount,
  type ReviewCount,
} from "@/lib/content";
import {
  DEFAULT_EXERCISE_TYPES,
  getStoredExerciseTypes,
  reviewModeFromExerciseTypes,
  normalizeExerciseTypes,
  type ExerciseTypeSelection,
} from "@/lib/exerciseTypes";
import { applyFirstPractice, firstPractice, type FirstPractice } from "@/lib/cardStyle";
import {
  getStoredClozeAnswerMode,
  getStoredImmediateReviewEnabled,
  isSelectableClozeAnswerMode,
  studyPreferencesIntakeDismissed,
  type ClozeAnswerMode,
} from "@/lib/studyPreferences";
import {
  buildReviewSessionUrl,
} from "@/lib/sessionNavigation";
import { CourseUnavailablePanel, useCourseAvailability } from "@/components/CourseUnavailable";
import {
  readGuestLock,
  enterStudyLanguage,
  switchLanguageIfAllowed,
  welcomeChoice,
  welcomeLanguageTap,
  type WelcomeChoice,
} from "@/lib/guestLanguageLock";
import { subscribeAccountPreferences, usesAccountSettings } from "@/lib/syncSettings";
import { trailheadStatus } from "@/lib/trailheadStatus";
import { accountHasStarted, storeShownCourse } from "@/lib/accountStart";
import { followStoredLanguage } from "@/lib/accountLanguage";
import { buildDailySessionCounts } from "@/lib/dailySessionLoader";
import { homeLearnHref, homeLearnTarget } from "@/components/lakeTrail/lessonLaunch";
import { loadPathwayPreview } from "@/lib/pathwayPreview";
import {
  consumeDailyLessonRecompute,
  dailyPathwayCandidates,
  mintDailySelectionSeed,
  readDailyLessonSelection,
  resolveGatedDailyLessonSelection,
  writeDailyLessonSelection,
  type StoredDailyLessonSelection,
} from "@/lib/dailyLessonSelection";
import { nextLessonInfo, type NextLessonInfo } from "@/lib/homeNextLesson";
import { homeKeptSelection } from "@/lib/keptPlace";
import { warmLesson } from "@/lib/warmLesson";
import { armLessonOne, lessonOnePin, prefetchLessonOnes, prepareLessonOne } from "@/lib/lessonOne";
import { getActiveAccountId } from "@/lib/localNamespace";
import { holdDisplayOverrides } from "@/lib/displayOverrides";
import { keepsGrammarSeparate } from "@/lib/grammarSeparate";
import type { CourseStateSummary, LessonCourseState } from "@/lib/courseState";
import {
  gatingPathwayLabels,
  useCourseGating,
  useGatingOwnerMode,
  type CourseGatingState,
} from "@/lib/courseGatingState";
import { useCourseStateSummary } from "@/hooks/useCourseStateSummary";
import { StudyPreferencesSheet } from "@/components/StudyPreferencesSheet";
import { BootWelcome } from "@/components/BootWelcome";
import { preloadLakelandWelcome, Trailhead } from "@/components/Trailhead";
import { endFirstStart, FIRST_START_LIMIT_MS, firstStartMarked } from "@/lib/bootWelcome";
import { greetingFor } from "@/lib/daypart";
import { persistSetupPreference } from "@/lib/setupPreferenceWrites";
import { localStore } from "@/lib/safeStorage";
import { getStoredAudioAutoplay } from "@/lib/audio/autoplayPreference";
import { isReaderEnabled } from "@/lib/reader/flag";
import { featureGate, lakeOpenNow, useLakeAccess } from "@/lib/lakeAccess";
import type { LakeFeature, LakeUnlock } from "@/lib/lakeSchedule";
import { PRODUCT } from "@/lib/product";
import { isAnonymousGuest } from "@/lib/guestAccess";
import { chooseStoredLearningMode, getStoredLearningMode, type LearnerMode } from "@/lib/learningChoices";
import { useIsOwner } from "@/lib/useIsOwner";
import { schedulingNow } from "@/lib/clock";
import { nextReviewAt } from "@/lib/homeNextReview";
import { dueCount, dueParts, splitReview, type ReviewNumbers } from "@/lib/reviewParts";
import { useRenderTick } from "@/hooks/useRenderTick";

// Paint the Home canvas while the on-demand component loads.
const LakelandHome = dynamic(
  () => import("@/components/LakelandHome").then((module) => module.LakelandHome),
  {
    loading: () => (
      <main aria-busy="true" aria-label="Loading" style={{ flex: 1, width: "100%", background: "var(--lk-canvas)" }} />
    ),
  }
);

interface DashboardData {
  sourceSummary: CourseStateSummary;
  /** The gating evaluation the pick was made under (null: none loaded). */
  sourceGating: CourseGatingState | null;
  learnCount: LearnCount;
  language: LanguageCode;
  /** Words, sentences and grammar together. */
  totalDue: number;
  due: ReviewNumbers;
  /** When grammar and sentences come next. */
  laterReviews: readonly number[];
  totalNew: number;
  /** New words the selected lesson's sitting draws. */
  learnSize: number;
  dailySelection: StoredDailyLessonSelection | null;
  /** Home's lesson is a kept place: Learn opens it with no new word left. */
  keptPlace: boolean;
  /** A Guided lesson is half done, words left or not: Home offers no empty saved session before it. */
  halfDone?: boolean;
  /** Home's lesson has all its words known and a Pattern still to learn: Learn opens it for the Pattern. */
  grammarLeft: boolean;
  breakdown: LessonCourseState;
  nextLesson: NextLessonInfo | null;
}

const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const SAVE_LANGUAGE_ERROR = "Couldn’t save the language. Try again.";
const HOME_CLOCK_TEXT_TICK_MS = 30_000; // Greeting and next-review text only.

/** Home distinguishes a verified empty workload from unreadable progress. */
export default function DashboardPage() {
  const isOwner = useIsOwner();
  const router = useRouter();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [loadedData, setData] = useState<DashboardData | null>(null);
  const [dueRevision, setDueRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const [immediateReview, setImmediateReview] = useState(false);
  const [autoplayAudio, setAutoplayAudio] = useState(false);
  const [clozeAnswerMode, setClozeAnswerMode] =
    useState<ClozeAnswerMode>("typed");
  const [learnCount, setLearnCount] = useState<LearnCount>(5);
  const [reviewCount, setReviewCount] = useState<ReviewCount>(10);
  const [exerciseTypes, setExerciseTypes] = useState<ExerciseTypeSelection>(
    DEFAULT_EXERCISE_TYPES
  );
  // First run opens the trailhead (elevate); the preferences sheet is one tap
  // from it, and from Settings, rather than the first thing a learner meets.
  const [intake, setIntake] = useState<"checking" | "welcome" | "sheet" | null>(null);
  const [welcome, setWelcome] = useState<WelcomeChoice | null>(null);
  // A surely new device: the page's still welcome stands until the real one opens.
  const [firstStart] = useState(firstStartMarked);
  // Home stays behind the cover until the first screen opens, but never longer than the limit.
  const [welcomeCoverGone, setWelcomeCoverGone] = useState(false);
  // The first-run choice, Guided until the learner picks; written on Start.
  const [welcomeMode, showWelcomeMode] = useState<LearnerMode>("guided");
  const modeTapped = useRef(false);
  const setWelcomeMode = useCallback((mode: LearnerMode) => {
    modeTapped.current = true;
    showWelcomeMode(mode);
  }, []);
  // The account's mode, shown until the learner taps. Showing it is no tap.
  const showStoredMode = useCallback((language: LanguageCode) => {
    if (usesAccountSettings() && !modeTapped.current) showWelcomeMode(getStoredLearningMode(language)?.mode ?? "guided");
  }, []);
  // The first screen's typing or multiple choice: in memory only until Start.
  const [practice, setPractice] = useState<FirstPractice>("typing");
  const practiceTapped = useRef(false);
  const welcomeWrite = useRef<LanguageCode | null>(null);
  const pendingWelcomeWrites = useRef(0);
  const startingWelcome = useRef(false);
  const [welcomeNotice, setWelcomeNotice] = useState<{ text: string; scope: string } | null>(null);
  const [welcomeWriteCount, setWelcomeWriteCount] = useState(0);
  const [lessonOne, setLessonOne] = useState<{ key: string; state: "ready" | "off"; href: string } | null>(null);
  const refreshWelcome = useCallback(() => {
    welcomeWrite.current = null;
    void readGuestLock().then((lock) => {
      const choice = welcomeChoice(lock, getStoredLanguage());
      setWelcome(choice);
      setLang(choice.language);
    });
  }, []);
  const lessonOneKey = lang ? getActiveAccountId() + "|" + lang : null;
  const lessonOneState: "ready" | "off" | "pending" = !lang || !lessonOnePin(lang)
    ? "off"
    : lessonOne && lessonOne.key === lessonOneKey ? lessonOne.state : "pending";
  // On the way to lesson 1 the lesson page reads the course, once its own parts are here; Home would read it sooner.
  const [openingLessonOne, setOpeningLessonOne] = useState(false);
  const courseLang = openingLessonOne || (intake !== null && lessonOneState !== "off") ? null : lang;
  const { summary, loading: courseLoading, error: courseStateError, retry } = useCourseStateSummary(courseLang);
  const gatingOwnerMode = useGatingOwnerMode();
  const { state: gatingState, error: gatingError } = useCourseGating(courseLang, gatingOwnerMode);
  const { availability, retry: retryCourseAvailability } = useCourseAvailability(courseLang);
  // Lake checkpoints: Grammar, Sentences and the Reader appear at their lakes.
  const lakeAccess = useLakeAccess(courseLang, gatingOwnerMode);
  const featureOpen = (feature: LakeFeature) => featureGate(lakeAccess, feature).state === "open";
  const showGrammar = (PRODUCT.flags.grammar || isOwner) && featureOpen("feature:grammar");
  // Self-directed can keep Home to cards; the Sentences route itself is unchanged.
  const showSentences = featureOpen("feature:sentences") && (!lang || getStoredLearningMode(lang)?.sentencePractice !== false);
  const data = loadedData?.language === lang ? loadedData : null;
  const effectiveError = error ?? courseStateError;

  const ready = Boolean(
    !error && !courseStateError && data && !courseLoading && data.sourceSummary === summary &&
    data.sourceGating === gatingState && data.learnCount === learnCount
  );
  useRenderTick(data !== null, HOME_CLOCK_TEXT_TICK_MS);
  const courseStatus = trailheadStatus({
    writing: false,
    loaded: ready,
    totalNew: data?.totalNew ?? 0,
    hasLesson: Boolean(data?.dailySelection?.lessonId),
    failed: Boolean(effectiveError),
    lessonOne: lessonOneState === "ready",
    slow: timedOut,
  });
  const welcomeStatus = welcomeWriteCount > 0 ? "preparing" : courseStatus;
  const welcomeScope = [intake ?? "", lang ?? "", courseStatus].join("|");
  // Pending writes hide the notice without changing the course it belongs to.
  if (welcomeNotice && welcomeNotice.scope !== welcomeScope) setWelcomeNotice(null);
  const activeWelcomeNotice = welcomeNotice?.scope === welcomeScope && welcomeWriteCount === 0
    ? welcomeNotice.text : undefined;
  const welcomeAttemptRef = useRef(0);
  const lastWelcomeScopeRef = useRef(welcomeScope);
  useBrowserLayoutEffect(() => {
    if (lastWelcomeScopeRef.current !== welcomeScope) {
      lastWelcomeScopeRef.current = welcomeScope;
      welcomeAttemptRef.current++;
    }
  }, [welcomeScope]);

  useBrowserLayoutEffect(() => { if (lang) showStoredMode(lang); }, [lang, showStoredMode]);

  useBrowserLayoutEffect(() => {
    setLang(getStoredLanguage());
    setLearnCount(getStoredLearnCount());
    setReviewCount(getStoredReviewCount());
    const storedExerciseTypes = getStoredExerciseTypes();
    setExerciseTypes(storedExerciseTypes);
    setPractice(firstPractice(localStore()));
    setImmediateReview(getStoredImmediateReviewEnabled());
    setClozeAnswerMode(getStoredClozeAnswerMode());
    setAutoplayAudio(getStoredAudioAutoplay());
    if (!studyPreferencesIntakeDismissed(localStore())) {
      // The next build's welcome is a chunk of its own: fetch it alongside
      // the Lakeland Home it opens over.
      preloadLakelandWelcome();
      void prefetchLessonOnes(getStoredLanguage());
      if (usesAccountSettings()) {
        setIntake("checking");
        let done = false;
        const finish = (started: boolean | null) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (started === false) {
            setIntake("welcome");
            refreshWelcome();
          } else {
            setIntake(null);
            if (firstStart) endFirstStart();
          }
        };
        const timer = setTimeout(() => finish(null), FIRST_START_LIMIT_MS);
        void accountHasStarted().then(finish);
        return () => {
          done = true;
          clearTimeout(timer);
        };
      }
      setIntake("welcome");
      refreshWelcome();
    } else if (firstStart) {
      // No welcome is due (another tab has finished it): nothing would take the still one away.
      endFirstStart();
    }
  }, [firstStart, refreshWelcome]);

  useEffect(() => {
    if ((intake !== "welcome" && intake !== "sheet") || !lang || !lessonOnePin(lang)) {
      setLessonOne(null);
      return;
    }
    const key = getActiveAccountId() + "|" + lang;
    if (welcomeMode !== "guided") {
      setLessonOne({ key, state: "off", href: "" });
      return;
    }
    let cancelled = false;
    void prepareLessonOne(lang)
      .then((result) => {
        if (cancelled) return;
        setLessonOne({ key, state: result ? "ready" : "off", href: result?.href ?? "" });
      })
      .catch(() => {
        if (!cancelled) setLessonOne({ key, state: "off", href: "" });
      });
    return () => {
      cancelled = true;
    };
  }, [intake, lang, welcomeMode]);

  // The course language can arrive after Home opened (the first pull on
  // a new device picks it from the account's history).
  useEffect(() => followStoredLanguage(setLang), []);
  useEffect(() => subscribeAccountPreferences(() => {
    setLang(getStoredLanguage());
    setLearnCount(getStoredLearnCount());
    setExerciseTypes(getStoredExerciseTypes());
    setClozeAnswerMode(getStoredClozeAnswerMode());
    if (!practiceTapped.current) setPractice(firstPractice(localStore()));
    showStoredMode(getStoredLanguage());
  }), [showStoredMode]);

  const completeStudyPreferences = useCallback(() => {
    try {
      persistSetupPreference(localStore(), {kind:"complete"});
    } catch {
      // Leaving the welcome never depends on saving its flag; unsaved, it shows again next visit.
    }
    setIntake(null);
  }, []);
  // The sheet opens from the welcome and closes back to it (Done, Not now,
  // Escape or a tap outside): the first run ends when the learner starts.
  const returnToWelcome = useCallback(() => {
    setWelcomeCoverGone(false);
    setIntake("welcome");
  }, []);

  const chooseStudyPreference = useCallback((
    modalityId: string,
    value: boolean | string
  ) => {
    if (modalityId === "clozeAnswerMode") {
      if (!isSelectableClozeAnswerMode(value)) return;
      persistSetupPreference(localStore(), {kind:"clozeAnswerMode",value});
      setClozeAnswerMode(value);

    } else if (modalityId === "immediateReview") {
      const enabled = value === true;
      persistSetupPreference(localStore(), {kind:"immediateReview",value:enabled});
      setImmediateReview(enabled);
    } else if (modalityId === "autoplayAudio") {
      const enabled = value === true;
      persistSetupPreference(localStore(), {kind:"autoplayAudio",value:enabled});
      setAutoplayAudio(enabled);
    } else {
      return;
    }
  }, []);

  useEffect(() => {
    if (!lang) return;
    let cancelled = false;
    setError(courseStateError);
    setTimedOut(false);

    const fallbackTimer = courseLang === null || courseStateError ? null : setTimeout(() => {
      if (!cancelled) setTimedOut(true);
    }, 10000);
    const clearFallback = () => { if (fallbackTimer !== null) clearTimeout(fallbackTimer); };

    if (!summary || courseLoading || courseStateError || (!gatingState && !gatingError)) {
      return () => { cancelled = true; clearFallback(); };
    }
    if (!gatingState) {
      // Never fall back to the ungated course: that would recommend locked lessons.
      setError("Your course progress could not be read.");
      clearFallback();
      return () => { cancelled = true; };
    }
    if (summary.lessonErrors.size > 0) {
      setError("Some lessons could not be read.");
      clearFallback();
      return () => { cancelled = true; };
    }

    // Index/pathway metadata is cached; build only the selected preview from
    // the hook's snapshot.
    loadIndex(lang)
      .then(async (index) => {
        if (cancelled) return;
        const pathwayPreview = await loadPathwayPreview(lang, index.version);
        if (cancelled) return;
        const candidates = dailyPathwayCandidates(index, pathwayPreview, summary);
        const resolved = resolveGatedDailyLessonSelection({
          evaluation: gatingState.evaluation,
          index,
          pathwayLabels: gatingPathwayLabels(gatingState.gating),
          candidates,
          language: lang,
          contentVersion: index.version,
          stored: readDailyLessonSelection(localStore(), lang),
          recompute: consumeDailyLessonRecompute(localStore(), lang),
          freshCourse: index.profile_sha256 ? !!gatingState.evaluation?.freshHead : summary.totals.activeWordCount > 0 &&
            summary.totals.counts.new === summary.totals.activeWordCount,
          seedFactory: mintDailySelectionSeed,
        });
        // A lesson whose place a play-order checkpoint keeps is Home's lesson, with its own pathway.
        const home = await homeKeptSelection(resolved, { language: lang, summary, completedLessonIds: gatingState.completedLessonIds }, {
          evaluation: gatingState.evaluation, index, pathwayLabels: gatingPathwayLabels(gatingState.gating),
          candidates, language: lang, contentVersion: index.version, seedFactory: mintDailySelectionSeed,
        });
        const dailySelection = home.selection;
        if (cancelled) return;
        const counts = buildDailySessionCounts({
          language: lang, learnCount,
          learnLessonId: dailySelection?.lessonId,
        }, index, summary);
        const parts = await dueParts(lang, index.version, counts.totalDue);
        if (cancelled) return;
        const chosen = dailySelection ? findLessonMeta(index, dailySelection.lessonId) : undefined;
        // With grammar kept separate, the lesson plays no Patterns: there is nothing left to open.
        const grammarLeft = counts.learnSize === 0 && Boolean(chosen?.required_patterns?.length)
          && gatingState.completedLessonIds?.has(chosen!.id) === false && !keepsGrammarSeparate(lang);
        if (resolved) writeDailyLessonSelection(localStore(), resolved);
        clearFallback();
        setTimedOut(false);
        setError(null);
        setData({
          sourceSummary: summary, sourceGating: gatingState, learnCount, language: lang,
          totalDue: dueCount(parts),
          due: { grammar: parts.grammar.length, words: parts.words, sentences: parts.sentences.length },
          laterReviews: parts.later,
          totalNew: counts.totalNew,
          learnSize: counts.learnSize, dailySelection, keptPlace: home.keptPlace, breakdown: summary.totals,
          grammarLeft, halfDone: home.halfDone,
          nextLesson: nextLessonInfo({ index, selection: dailySelection, summary }),
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        clearFallback();
        setError(err instanceof Error ? err.message : String(err));
        setTimedOut(false);
      });

    return () => {
      cancelled = true;
      clearFallback();
    };
  }, [lang, courseLang, learnCount, summary, courseStateError, courseLoading, gatingState, gatingError, dueRevision]);

  // The summary counts again when a word comes due; grammar and sentences do it here.
  const laterReviews = data?.laterReviews;
  useEffect(() => {
    if (!laterReviews?.length) return;
    const wait = laterReviews.reduce((first, at) => Math.min(first, at), Infinity) - schedulingNow();
    const timer = setTimeout(() => setDueRevision((revision) => revision + 1), Math.min(Math.max(wait, 0) + 1, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [laterReviews]);

  // Learn: the next lesson to learn, opened as the trail opens it.
  // Home starts no daily session for learning: reviews have their own control (handleReview).
  const handleLearnNew = useCallback(() => {
    if (!lang || !data) return;
    // Once Home is ready, Learn opens with a new word left, or with none for a kept place or a lesson with only grammar left (homeLearnTarget).
    if (homeLearnTarget({ ready, totalNew: data.totalNew, keptPlace: data.keptPlace, grammarLeft: data.grammarLeft, selection: data.dailySelection }) === null) return;
    const href = homeLearnHref(data.dailySelection);
    if (href === null) return;
    router.push(href);
  }, [data, ready, lang, router]);

  // Until Start, nothing is stored: the card edits wait for the end of the welcome. This stands before the next effect.
  const welcoming = intake === "welcome";
  const holdingOverrides = intake === "checking" || welcoming;
  useEffect(() => (holdingOverrides ? holdDisplayOverrides() : undefined), [holdingOverrides]);
  useEffect(() => {
    if (!welcoming || welcomeCoverGone) return;
    const timer = setTimeout(() => setWelcomeCoverGone(true), FIRST_START_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [welcoming, welcomeCoverGone]);
  // While the learner reads the welcome: the lesson Start opens, once nothing the start page needs is still loading.
  const firstLesson = intake === "welcome" && courseStatus === "ready" ? data?.dailySelection ?? null : null;
  const warmFromCourse = firstLesson !== null;
  const warmHref = warmFromCourse
    ? homeLearnHref(firstLesson)
    : lessonOneState === "ready" && lessonOne ? lessonOne.href : null;
  const warmId = firstLesson?.lessonId;
  useEffect(() => {
    if (!lang || !warmHref) return;
    router.prefetch(warmHref);
    if (warmFromCourse && warmId) void warmLesson(lang, warmId);
    // Its code too: starting that code is most of the wait after the tap. A failure is silent: the lesson loads it again.
    void import("./session/[lessonId]/SessionPageClient").then((lesson) => lesson.loadLakelandSteps()).catch(() => undefined);
  }, [lang, warmHref, warmId, router, warmFromCourse]);

  const beginWelcomeAttempt = useCallback(() => {
    setWelcomeNotice(null);
    return ++welcomeAttemptRef.current;
  }, []);

  const exitFailedWelcome = useCallback(() => {
    if (intake !== "welcome" || welcomeStatus !== "failed" ||
        pendingWelcomeWrites.current !== 0 || lastWelcomeScopeRef.current !== welcomeScope) return;
    beginWelcomeAttempt();
    // Dismiss only for this visit. Home keeps its error and first-run setup is still due.
    setIntake(null);
  }, [beginWelcomeAttempt, intake, welcomeStatus, welcomeScope]);

  const chooseWelcomeLanguage = useCallback((code: LanguageCode) => {
    if (!welcome) return;
    const attempt = beginWelcomeAttempt();
    setWelcomeWriteCount(++pendingWelcomeWrites.current);
    return welcomeLanguageTap(code, welcome, welcomeWrite.current).then((result) => {
      if (!result.chosen) { refreshWelcome(); return; }
      welcomeWrite.current = result.ownWrite;
      setLang(usesAccountSettings() ? getStoredLanguage() : code);
    }).catch((error: unknown) => {
      if (intake === "sheet") throw error;
      if (intake === "welcome" && attempt === welcomeAttemptRef.current) {
        setWelcomeNotice({ text: SAVE_LANGUAGE_ERROR, scope: welcomeScope });
      }
    }).finally(() => {
      setWelcomeWriteCount(--pendingWelcomeWrites.current);
    });
  }, [beginWelcomeAttempt, intake, welcome, welcomeScope, refreshWelcome]);
  const choosePractice = useCallback((next: FirstPractice) => {
    practiceTapped.current = true;
    setPractice(next);
  }, []);
  const startFromWelcome = useCallback(() => {
    if (!lang || intake !== "welcome" || lastWelcomeScopeRef.current !== welcomeScope ||
        (welcomeStatus !== "ready" && welcomeStatus !== "settled") ||
        pendingWelcomeWrites.current > 0 || startingWelcome.current) return;
    startingWelcome.current = true;
    const attempt = beginWelcomeAttempt();
    const tapped = modeTapped.current;
    const viaLessonOne = lessonOneState === "ready";
    const start = PRODUCT.id === "omalang"
      ? enterStudyLanguage(lang)
      : switchLanguageIfAllowed(lang, () => undefined, undefined, { ownWrite: welcomeWrite.current });
    void start
      .then(async (check) => {
        if (attempt !== welcomeAttemptRef.current) return;
        if (!check.allowed) { refreshWelcome(); return; }
        await storeShownCourse(lang);
        if (attempt !== welcomeAttemptRef.current) return;
        return (viaLessonOne ? Promise.resolve<LakeUnlock[]>([]) : lakeOpenNow(lang).catch((): LakeUnlock[] => [])).then((open) => {
          if (attempt !== welcomeAttemptRef.current) return;
          // Read now, after the waits: a mode may have arrived meanwhile.
          const kept = usesAccountSettings() ? getStoredLearningMode(lang) : null;
          if (!kept || (tapped && kept.mode !== welcomeMode)) {
            chooseStoredLearningMode(lang, welcomeMode, open);
          }
          const firstStyle = applyFirstPractice(
            practiceTapped.current ? localStore({ requirePersistence: true }) : localStore(),
            practice,
            practiceTapped.current,
          );
          if (firstStyle) setExerciseTypes(firstStyle);
          setOpeningLessonOne(viaLessonOne);
          completeStudyPreferences();
          if (viaLessonOne) {
            armLessonOne(lang);
            let failed: unknown;
            startTransition(() => {
              // Takes effect with the navigation: when lesson 1 opens, or when another one takes its place and Home stays.
              setOpeningLessonOne(false);
              try { router.push(lessonOne!.href); } catch (error) { failed = error; }
            });
            if (failed) throw failed;
            return;
          }
          // Only "ready" opens a lesson; "settled" (Continue) lands on Home.
          if (welcomeStatus === "ready") handleLearnNew();
        });
      })
      .catch(() => {
        setOpeningLessonOne(false);
        if (attempt === welcomeAttemptRef.current) {
          setWelcomeNotice({ text: SAVE_LANGUAGE_ERROR, scope: welcomeScope });
        }
      })
      .finally(() => { startingWelcome.current = false; });
  }, [beginWelcomeAttempt, intake, lang, refreshWelcome, completeStudyPreferences, handleLearnNew,
    welcomeMode, welcomeScope, welcomeStatus, lessonOne, lessonOneState, router, practice]);

  /**
   * Review-only session.
   *
   * `buildReviewSessionUrl` has no learn count and names no lesson, so the daily
   * builder suppresses the learn segment entirely: no new words can enter the queue.
   */
  const handleReview = useCallback(() => {
    if (!lang || !data || !ready || data.totalDue === 0) return;
    const { grammar, sentences } = splitReview(reviewCount, data.due);
    router.push(
      buildReviewSessionUrl({
        language: lang,
        reviewCount,
        ...(grammar + sentences > 0 ? { other: { grammar, sentences } } : {}),
        rmode: reviewModeFromExerciseTypes(exerciseTypes),
        exerciseTypes,
        origin: "home",
        returnTo: "/",
      })
    );
  }, [data, ready, lang, reviewCount, exerciseTypes, router]);

  const changeExerciseTypes = useCallback((next: ExerciseTypeSelection) => {
    persistSetupPreference(localStore(), {kind:"exerciseTypes",value:next});
    setExerciseTypes(normalizeExerciseTypes(next));
  }, []);

  useEffect(() => () => { welcomeAttemptRef.current++; }, []);

  if (!lang) return firstStart ? <BootWelcome /> : null;
  if (availability?.state === "course-unavailable") {
    return (
      <main className="mx-auto w-full max-w-md px-6 pb-8">
        <CourseUnavailablePanel reason={availability.reason} onRetry={() => { retryCourseAvailability(); retry(); }} />
      </main>
    );
  }
  const suggested = gatingState?.mode === "gated" ? gatingState.evaluation?.suggestion : null;
  const suggestedName = suggested && gatingPathwayLabels(gatingState?.gating ?? null).get(suggested.pathwayId);
  const suggestedHref = suggested && data?.dailySelection && data.dailySelection.pathwayId !== suggested.pathwayId
    ? homeLearnHref(suggested)
    : null;

  // Greets in the language being learned, by the learner's own clock (elevate).
  const greeting = greetingFor(lang, new Date().getHours());

  const intakeOverlays = (
    <>
      {intake === "welcome" && welcome && (
        <Trailhead
          language={lang}
          languages={welcome.languages}
          onLanguage={chooseWelcomeLanguage}
          status={welcomeStatus}
          notice={activeWelcomeNotice}
          learnCount={learnCount}
          firstBatch={data?.learnSize ?? 0}
          onStart={startFromWelcome}
          onRetry={() => {
            beginWelcomeAttempt();
            retry();
          }}
          onHome={welcomeStatus === "failed" ? exitFailedWelcome : undefined}
          {...(PRODUCT.id === "omalang"
            ? { practice, onPractice: choosePractice }
            : { onCustomise: () => setIntake("sheet") })}
          onSignIn={() => {
            setIntake(null);
            router.push("/login");
          }}
          mode={welcomeMode}
          // Without an account there is only Guided: no choice on the welcome.
          onMode={isAnonymousGuest() ? undefined : setWelcomeMode}
        />
      )}
      {intake === "sheet" && (
        <StudyPreferencesSheet
          language={lang}
          exerciseTypes={exerciseTypes}
          onExerciseTypesChange={changeExerciseTypes}
          values={{
            immediateReview,
            clozeAnswerMode,
            autoplayAudio,
          }}
          languages={welcome?.languages}
          onSelectLanguage={chooseWelcomeLanguage}
          onLanguageChange={setLang}
          onChoose={chooseStudyPreference}
          onDismiss={returnToWelcome}
          onComplete={returnToWelcome}
        />
      )}
    </>
  );

  const home = (
    <LakelandHome
      key="home"
      reviewCount={reviewCount}
      lang={lang}
      greeting={greeting}
      data={
        data ? {
          learnSize: data.learnSize,
          selection: data.dailySelection,
          keptPlace: data.keptPlace,
          halfDone: data.halfDone,
          grammarLeft: data.grammarLeft,
          totalDue: data.totalDue,
          totalNew: data.totalNew,
          nextReviewAt: nextReviewAt(data.sourceSummary, data.laterReviews),
          breakdown: data.breakdown,
          sourceSummary: data.sourceSummary,
          nextLesson: data.nextLesson,
          suggestion: suggestedName && suggestedHref ? { label: `Next in ${suggestedName}`, href: suggestedHref } : null,
        } : null
      }
      ready={ready}
      error={effectiveError}
      timedOut={timedOut}
      onRetry={retry}
      gating={gatingState}
      grammarEnabled={PRODUCT.flags.grammar}
      readerEnabled={isReaderEnabled()}
      showGrammar={showGrammar}
      showSentences={showSentences}
      showAndroidUpdate={intake === null && !openingLessonOne}
      onLearnNew={handleLearnNew}
      onReview={handleReview}
      onNavigate={(href) => router.push(href)}
    >
      {intakeOverlays}
    </LakelandHome>
  );
  // Beside Home, not in it: an empty cover while the first screen is due, and the still welcome on a surely new device.
  // The cover comes first so the still welcome stays on top; the real welcome is a modal above both.
  const cover = (intake === "checking" || (welcoming && !welcomeCoverGone)) &&
    typeof document !== "undefined" && typeof document.createElement === "function" ? (
    <div
      aria-hidden="true"
      data-welcome-cover=""
      style={{
        position: "fixed",
        inset: 0,
        zIndex: "var(--z-overlay, 50)",
        background: "var(--lk-canvas)",
      }}
    />
  ) : null;
  if (!firstStart) return cover ? <>{cover}{home}</> : home;
  return <>{cover}{intake !== "sheet" && <BootWelcome />}{home}</>;
}
