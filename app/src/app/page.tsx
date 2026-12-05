"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  loadIndex,
  getStoredLanguage,
  LANGUAGE_NAMES,
  getStoredLearnCount,
  getStoredReviewCount,
  customSessionId,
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
import { applyStoredFirstRunCardStyle } from "@/lib/cardStyle";
import {
  getStoredClozeAnswerMode,
  getStoredImmediateReviewEnabled,
  isSelectableClozeAnswerMode,
  studyPreferencesIntakeDismissed,
  type ClozeAnswerMode,
} from "@/lib/studyPreferences";
import {
  buildReviewSessionUrl,
  buildSessionUrl,
} from "@/lib/sessionNavigation";
import { CourseUnavailablePanel, useCourseAvailability } from "@/components/CourseUnavailable";
import {
  readGuestLock,
  switchLanguageIfAllowed,
  welcomeChoice,
  welcomeLanguageTap,
  type WelcomeChoice,
} from "@/lib/guestLanguageLock";
import { knownSet } from "@/lib/scheduler";
import { followStoredLanguage } from "@/lib/accountLanguage";
import { deriveCustomList } from "@/lib/customLesson";
import { buildDailySessionPreview } from "@/lib/dailySessionLoader";
import { homeLearnHref, homeLearnTarget } from "@/components/lakeTrail/lessonLaunch";
import type { DailySessionPlan } from "@/lib/dailySessionBuilder";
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
import { homeUpcoming, type HomeUpcoming } from "@/lib/upcomingLessons";
import { isLessonCompleted } from "@/lib/lakeTrail";
import { homeKeptSelection } from "@/lib/keptPlace";
import type { CourseStateSummary, LessonCourseState } from "@/lib/courseState";
import {
  gatingPathwayLabels,
  useCourseGating,
  useGatingOwnerMode,
  type CourseGatingState,
} from "@/lib/courseGatingState";
import { useCourseStateSummary } from "@/hooks/useCourseStateSummary";
import { ZeroDueState } from "@/components/EmptyState";
import { SyncErrorNotice } from "@/components/SyncErrorNotice";
import {
  SearchButton,
  SettingsButton,
} from "@/components/HeaderButtons";
import { StudyPreferencesSheet } from "@/components/StudyPreferencesSheet";
import { preloadLakelandWelcome, Trailhead } from "@/components/Trailhead";
import { greetingFor } from "@/lib/daypart";
import { HomeResumeSession } from "@/components/ResumeSessions";
import { HomeFlashcardsCard } from "@/components/HomeFlashcardsCard";
import { HomeGrammarCard } from "@/components/HomeGrammarCard";
import { HomeReviewCard } from "@/components/HomeReviewCard";
import { LegacyHomeProgress } from "@/components/LegacyHomeProgress";
import { PathwayReveal } from "@/components/PathwayReveal";
import { persistSetupPreference } from "@/lib/setupPreferenceWrites";
import { localStore } from "@/lib/safeStorage";
import { getStoredAudioAutoplay } from "@/lib/audio/autoplayPreference";
import { isReaderEnabled } from "@/lib/reader/flag";
import { featureGate, lakeOpenNow, useLakeAccess } from "@/lib/lakeAccess";
import type { LakeFeature, LakeUnlock } from "@/lib/lakeSchedule";
import { PRODUCT } from "@/lib/product";
import { chooseStoredLearningMode, getStoredLearningMode, type LearnerMode } from "@/lib/learningChoices";
import { useIsOwner } from "@/lib/useIsOwner";
import { useNextBuild } from "@/hooks/useNextBuild";
import styles from "./Home.module.css";

/**
 * Home in the Lakeland look (next build). Loaded on demand, so today's Home
 * carries none of its code or art; until it arrives the screen is its canvas.
 */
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
  totalDue: number;
  totalNew: number;
  daily: DailySessionPlan;
  dailySelection: StoredDailyLessonSelection | null;
  /** Home's lesson is a kept place: Learn opens it with no new word left. */
  keptPlace: boolean;
  breakdown: LessonCourseState;
  /** "Learn now" staging queue (plan step 4): size + how many are still New. */
  custom: { count: number; newCount: number };
  nextLesson: NextLessonInfo | null;
  upcoming: HomeUpcoming | null;
}

/** The earliest review still to come, for "All caught up · next review in …". */
function nextReviewAt(summary: CourseStateSummary): number | null {
  const now = Date.now();
  let next: number | null = null;
  for (const card of summary.schedulerByNid.values()) {
    if (card.dueAt !== null && card.dueAt > now && (next === null || card.dueAt < next)) next = card.dueAt;
  }
  return next;
}

/** Home distinguishes a verified empty workload from unreadable progress. */
export default function DashboardPage() {
  const isOwner = useIsOwner();
  const nextBuild = useNextBuild();
  const router = useRouter();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [loadedData, setData] = useState<DashboardData | null>(null);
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
  const [intake, setIntake] = useState<"welcome" | "sheet" | null>(null);
  const [welcome, setWelcome] = useState<WelcomeChoice | null>(null);
  // the first-run choice, Guided until the learner picks; written on Start.
  const [welcomeMode, setWelcomeMode] = useState<LearnerMode>("guided");
  const welcomeWrite = useRef<LanguageCode | null>(null);
  const refreshWelcome = useCallback(() => {
    welcomeWrite.current = null;
    void readGuestLock().then((lock) => {
      const choice = welcomeChoice(lock, getStoredLanguage());
      setWelcome(choice);
      setLang(choice.language);
    });
  }, []);
  const { summary, loading: courseLoading, error: courseStateError, retry } = useCourseStateSummary(lang);
  const gatingOwnerMode = useGatingOwnerMode();
  const { state: gatingState, error: gatingError } = useCourseGating(lang, gatingOwnerMode);
  const { availability, retry: retryCourseAvailability } = useCourseAvailability(lang);
  // Lake checkpoints: Grammar, Sentences and the Reader appear at their lakes.
  const lakeAccess = useLakeAccess(lang, gatingOwnerMode);
  const featureOpen = (feature: LakeFeature) => featureGate(lakeAccess, feature).state === "open";
  const showGrammar = (PRODUCT.flags.grammar || isOwner) && featureOpen("feature:grammar");
  // Self-directed can keep Home to cards; the Sentences route itself is unchanged.
  const showSentences = featureOpen("feature:sentences") && (!lang || getStoredLearningMode(lang)?.sentencePractice !== false);
  const showReader = isReaderEnabled() && featureOpen("feature:reader");
  const data = loadedData?.language === lang && !courseStateError && !error ? loadedData : null;

  const ready = Boolean(
    data && !courseLoading && data.sourceSummary === summary &&
    data.sourceGating === gatingState && data.learnCount === learnCount
  );

  useEffect(() => {
    setLang(getStoredLanguage());
    setLearnCount(getStoredLearnCount());
    setReviewCount(getStoredReviewCount());
    const storedExerciseTypes = getStoredExerciseTypes();
    setExerciseTypes(storedExerciseTypes);
    setImmediateReview(getStoredImmediateReviewEnabled());
    setClozeAnswerMode(getStoredClozeAnswerMode());
    setAutoplayAudio(getStoredAudioAutoplay());
    if (!studyPreferencesIntakeDismissed(localStore())) {
      // The next build's welcome is a chunk of its own: fetch it alongside
      // the Lakeland Home it opens over.
      preloadLakelandWelcome();
      setIntake("welcome");
      refreshWelcome();
    }
  }, [refreshWelcome]);

  // A-02: the course language can arrive after Home opened (the first pull on
  // a new device picks it from the account's history).
  useEffect(() => followStoredLanguage(setLang), []);

  const completeStudyPreferences = useCallback(() => {
    persistSetupPreference(localStore(), {kind:"complete"});
    setIntake(null);
  }, []);
  // The sheet opens from the welcome and closes back to it (Done, Not now,
  // Escape or a tap outside): the first run ends when the learner starts.
  const returnToWelcome = useCallback(() => setIntake("welcome"), []);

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

    const fallbackTimer = courseStateError ? null : setTimeout(() => {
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
    // the hook's snapshot. Optional staging work never blocks the main cards.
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
          freshCourse: summary.totals.activeWordCount > 0 &&
            summary.totals.counts.new === summary.totals.activeWordCount,
          seedFactory: mintDailySelectionSeed,
        });
        // R5.11 (I2, I2.2): a lesson whose place a play-order checkpoint keeps is Home's lesson, with its own pathway.
        const home = await homeKeptSelection(resolved, { language: lang, summary }, {
          evaluation: gatingState.evaluation, index, pathwayLabels: gatingPathwayLabels(gatingState.gating),
          candidates, language: lang, contentVersion: index.version, seedFactory: mintDailySelectionSeed,
        });
        const dailySelection = home.selection;
        if (cancelled) return;
        const daily = buildDailySessionPreview({
          language: lang, reviewCount: "all", learnCount,
          learnLessonId: dailySelection?.lessonId,
        }, index, summary);
        if (resolved) writeDailyLessonSelection(localStore(), resolved);
        clearFallback();
        setTimedOut(false);
        setError(null);
        setData({
          sourceSummary: summary, sourceGating: gatingState, learnCount, language: lang,
          totalDue: daily.plan.review.length + daily.plan.remainingDue,
          totalNew: daily.plan.learn.length + daily.plan.remainingNew,
          daily: daily.plan, dailySelection, keptPlace: home.keptPlace, breakdown: summary.totals,
          custom: { count: 0, newCount: 0 },
          nextLesson: nextLessonInfo({ index, selection: dailySelection, summary }),
          upcoming: homeUpcoming({
            lessons: index.lessons,
            selection: dailySelection,
            isCompleted: (id) => isLessonCompleted(summary.byLesson.get(id)),
          }),
        });
        void deriveCustomList().then(async nids => {
          const known = await knownSet(nids);
          if (cancelled) return;
          setData(previous => previous?.sourceSummary === summary && previous.language === lang
            ? { ...previous, custom: { count: nids.length, newCount: nids.length - known.size } }
            : previous);
        }).catch(() => {});
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        clearFallback();
        setError(err instanceof Error ? err.message : String(err));
        setTimedOut(false);
        setData(null);
      });

    return () => {
      cancelled = true;
      clearFallback();
    };
  }, [lang, learnCount, summary, courseStateError, courseLoading, gatingState, gatingError]);

  // Learn: the next lesson to learn, opened as the trail opens it.
  // Home starts no daily session for learning: reviews have their own control (handleReview).
  const handleLearnNew = useCallback(() => {
    if (!lang || !data) return;
    // I2.2: once Home is ready, Learn opens with a new word left, or for a kept place with none (homeLearnTarget).
    if (homeLearnTarget({ ready, totalNew: data.totalNew, keptPlace: data.keptPlace, selection: data.dailySelection }) === null) return;
    const href = homeLearnHref(data.dailySelection);
    if (href === null) return;
    router.push(href);
  }, [data, ready, lang, router]);

  const chooseWelcomeLanguage = useCallback((code: LanguageCode) => {
    if (!welcome) return;
    void welcomeLanguageTap(code, welcome, welcomeWrite.current).then((result) => {
      if (!result.chosen) { refreshWelcome(); return; }
      welcomeWrite.current = result.ownWrite;
      setLang(code);
    });
  }, [welcome, refreshWelcome]);
  const startFromWelcome = useCallback(() => {
    if (!lang) return;
    void switchLanguageIfAllowed(lang, () => undefined, undefined, { ownWrite: welcomeWrite.current }).then((check) => {
      if (!check.allowed) { refreshWelcome(); return; }
      void lakeOpenNow(lang).catch((): LakeUnlock[] => []).then((open) => {
        chooseStoredLearningMode(lang, welcomeMode, open);
        const firstStyle = applyStoredFirstRunCardStyle();
        if (firstStyle) setExerciseTypes(firstStyle);
        completeStudyPreferences();
        handleLearnNew();
      });
    });
  }, [lang, refreshWelcome, completeStudyPreferences, handleLearnNew, welcomeMode]);

  /** A review-only launch omits the learn count and lesson. It leaves new cards out of the session. */
  const handleReview = useCallback(() => {
    if (!lang || !data || !ready || data.totalDue === 0) return;
    router.push(
      buildReviewSessionUrl({
        language: lang,
        reviewCount,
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

  // "Learn now" quick action: learn New members first; once all have entered
  // scheduling (but are not yet auto-evicted), fall back to review.
  const handleLearnNow = useCallback(() => {
    if (!lang || !data || !ready || data.custom.count === 0) return;
    const lessonId = customSessionId(lang);
    if (data.custom.newCount > 0) {
      router.push(
        buildSessionUrl({
          lessonId,
          mode: "learn",
          count: learnCount,
          origin: "home",
          returnTo: "/",
        })
      );
    } else {
      router.push(
        buildSessionUrl({
          lessonId,
          mode: "review",
          count: "all",
          rmode: reviewModeFromExerciseTypes(exerciseTypes),
          exerciseTypes,
          origin: "home",
          returnTo: "/",
        })
      );
    }
  }, [lang, data, ready, learnCount, exerciseTypes, router]);


  if (!lang) return null;
  if (availability?.state === "course-unavailable") {
    return (
      <main className="mx-auto w-full max-w-md px-4 py-8">
        <CourseUnavailablePanel reason={availability.reason} onRetry={retryCourseAvailability} />
      </main>
    );
  }
  // Greets in the language being learned, by the learner's own clock (elevate).
  const greeting = greetingFor(lang, new Date().getHours());

  const intakeOverlays = (
    <>
      {intake === "welcome" && welcome && (
        <Trailhead
          language={lang}
          languages={welcome.languages}
          onLanguage={chooseWelcomeLanguage}
          status={
            data && ready && data.totalNew > 0 ? "ready"
              : error ? "failed"
                : timedOut ? "slow"
                  : "preparing"
          }
          learnCount={learnCount}
          onStart={startFromWelcome}
          onRetry={retry}
          onCustomise={() => setIntake("sheet")}
          mode={welcomeMode}
          onMode={setWelcomeMode}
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

  if (nextBuild) {
    return (
      <LakelandHome
        lang={lang}
        greeting={greeting}
        data={data ? {
          daily: data.daily,
          selection: data.dailySelection,
          keptPlace: data.keptPlace,
          totalDue: data.totalDue,
          totalNew: data.totalNew,
          nextReviewAt: nextReviewAt(data.sourceSummary),
          breakdown: data.breakdown,
          custom: data.custom,
          nextLesson: data.nextLesson,
          upcoming: data.upcoming,
        } : null}
        ready={ready}
        error={error}
        timedOut={timedOut}
        onRetry={retry}
        gating={gatingState}
        grammarEnabled={PRODUCT.flags.grammar}
        readerEnabled={isReaderEnabled()}
        showGrammar={showGrammar}
        showSentences={showSentences}
        onLearnNew={handleLearnNew}
        onReview={handleReview}
        onLearnNow={handleLearnNow}
        onNavigate={(href) => router.push(href)}
      >
        {intakeOverlays}
      </LakelandHome>
    );
  }

  return (
    <main className={styles.page}>
      <div className={styles.content}>
        {/* Sync failures surface here on the default page, including the
            explicit PAT-expiry diagnosis. Healthy sync renders nothing. */}
        <div className="mb-5 empty:hidden [&_a]:inline-flex [&_a]:min-h-11 [&_a]:min-w-11 [&_a]:items-center">
          <SyncErrorNotice />
        </div>

        {(error || timedOut) && (
          <div className={styles.notice}>
            <p role="status" aria-live="polite">
              {error
                ? "Progress couldn’t load; counts may be incomplete."
                : "Progress is slow; counts may be incomplete."}
            </p>
            <button type="button" onClick={retry}>
              Retry
            </button>
            <Link href="/pathways">Open trail</Link>
          </div>
        )}

        <header className={styles.pageHeader}>
          <div className={styles.pageHeaderCopy}>
            <p className={styles.eyebrow}>{greeting.english}</p>
            <h1 className={styles.pageTitle} lang={greeting.native ? lang : undefined}>{greeting.native ?? "Home"}</h1>
          </div>
          <div className={styles.pageActions}>
            <SearchButton />
            <SettingsButton />
          </div>
        </header>

        <div className={styles.resume}>
          <HomeResumeSession
            language={lang}
            onNavigate={href => router.push(href)}
          />
        </div>

        {!error && !data && (
          <div className={styles.loading} aria-label="Loading your progress">
            <div className={styles.loadingHero} />
            <div className={styles.loadingRows}>
              <div className={styles.loadingRow} />
              <div className={styles.loadingRow} />
            </div>
          </div>
        )}

        {data && data.totalDue === 0 && data.totalNew === 0 && (
          <div className={styles.emptyState}>
            <ZeroDueState title="All caught up" />
            <div className={styles.emptyActions}>
              <Link href="/pathways">Open trail</Link>
              <Link href="/library">Library &amp; practice</Link>
            </div>
          </div>
        )}

        {lang && gatingState?.evaluation && (
          <PathwayReveal language={lang} state={gatingState} index={gatingState.index} />
        )}

        {data && (
          <div data-home-primary-row inert={!ready} aria-busy={!ready} className={styles.primaryGrid}>
            <HomeFlashcardsCard
              selection={data.dailySelection}
              upcoming={data.upcoming}
              totalDue={data.totalDue}
              totalNew={data.totalNew}
              learnCount={learnCount}
              onLearnNew={handleLearnNew}
              onLearnCountChange={setLearnCount}
            />
            <HomeReviewCard
              nextReviewAt={nextReviewAt(data.sourceSummary)}
              totalDue={data.totalDue}
              reviewCount={reviewCount}
              onReview={handleReview}
              onReviewCountChange={setReviewCount}
            />
          </div>
        )}

        {lang && (showGrammar || showSentences || showReader) && (
          <div className={styles.secondaryGrid}>
            {showGrammar && <HomeGrammarCard language={lang} />}
            {showSentences && (
              <section
                aria-labelledby="home-cloze-title"
                className={styles.card + " " + styles.secondaryCard}
              >
                <p className={styles.eyebrow}>Sentences</p>
                <h2 id="home-cloze-title" className={styles.secondaryTitle}>
                  Practise in sentences
                </h2>
                <p className={styles.secondaryDescription}>
                  Fill gaps in {LANGUAGE_NAMES[lang]} sentences made from words you know.
                </p>
                <Link href="/cloze" className={styles.secondaryAction}>
                  Practise sentences &#8599;
                </Link>
              </section>
            )}
            {showReader && (
              <section
                aria-labelledby="home-reader-title"
                className={styles.card + " " + styles.secondaryCard}
              >
                <p className={styles.eyebrow}>Reader</p>
                <h2 id="home-reader-title" className={styles.secondaryTitle}>
                  Read in {LANGUAGE_NAMES[lang]}
                </h2>
                <p className={styles.secondaryDescription}>
                  Public texts and your personal reading library.
                </p>
                <Link
                  href="/reader/library"
                  className={styles.secondaryAction}
                >
                  Open Reader &#8599;
                </Link>
              </section>
            )}
          </div>
        )}

        {/* "Learn now" staging queue: derived from the real search staging
            list and rendered only when it contains words. */}
        {data && data.custom.count > 0 && (
          <button
            type="button"
            onClick={handleLearnNow}
            disabled={!ready}
            className={styles.queue}
          >
            <span className={styles.queueCopy}>
              <span className={styles.queueTitle}>Learn now</span>
            </span>
            <span className={styles.queueCount}>{data.custom.count}</span>
          </button>
        )}

        {data && (
          <LegacyHomeProgress breakdown={data.breakdown} languageLabel={lang.toUpperCase()} />
        )}

        {data && (
          <Link
            href="/settings#study-preferences"
            className={styles.preferences}
          >
            <span className={styles.preferencesIcon} aria-hidden>&#9881;</span>
            <span className={styles.preferencesCopy}>
              <strong>Study preferences</strong>
              <small>Exercise types, typing, and sentence practice</small>
            </span>
            <span className={styles.preferencesArrow} aria-hidden>&#8250;</span>
          </Link>
        )}

        {intakeOverlays}
      </div>
    </main>
  );
}


