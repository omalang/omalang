"use client";

/**
 * Home in the Lakeland look.
 *
 * - The landscape header: the guest line, the scenery of the course
 *   language's place (Scene, in its own area) and the greeting below it.
 *   The language switch is in TabBar's header chrome above it (data-lk-chrome).
 * - "A lake reached" card when a recorded lake has not been shown yet: it
 *   leads to the lake moment, and never goes there by itself. With none, the
 *   card for the page after lesson 50 or 100, until that page has been opened.
 * - The next step keeps today's selection and actions, with one lesson
 *   detail and a quiet lesson-choice/review group.
 * - Quiet rows: Grammar and Sentences once their lakes open, each saying
 *   "New" once per unlock until it is opened.
 *   The Reader has its tab instead.
 *
 * page.tsx owns the data and every action; this renders them. It is loaded
 * with next/dynamic, so today's Home carries none of its code or art.
 */
import Link from "next/link";
import { Fragment, useCallback, useRef, useState, useEffect, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { homeFreshness, type HomeFreshness } from "@/lib/homeFreshness";
import type { SavedActivity } from "@/lib/savedSessionProgress";
import { restartLabel, RESTART_KEEPS, RESTART_CONFIRM, RESTART_CANCEL } from "@/lib/learnerTerms";
import { FOUNDATIONS_PATHWAY } from "@/lib/courseGating";
import { homeLessonNumber } from "@/lib/lessonNumber";
import { lessonNumberCopy, PRACTISE_FAMILIAR, PROGRESS_NOT_CURRENT, UPDATING_PROGRESS } from "@/lib/learnerTerms";
import { useOfflineOn } from "@/hooks/useOfflineOn";
import { useOnline } from "@/hooks/useOnline";
import { courseLabelLine } from "@/lib/lakeTrail";
import { OFFLINE_HOME_LINE, OFFLINE_HOME_SHORT, OFFLINE_WAIT_LINE, CHECK_DOWNLOADS, CURRENT_LESSON, KNOWN_LEAD, introducedCopy, knownCopy, reviewBatchSize, PRACTICE_NOTE } from "@/lib/learnerTerms";
import type { LanguageCode, ReviewCount } from "@/lib/content";
import { LIBRARY_NAME, OPEN_COURSE_MAP } from "@/lib/courseMapNames";
import { courseCheckpointHref, dueCourseCheckpoint } from "@/lib/courseCheckpoint";
import type { CourseGatingState } from "@/lib/courseGatingState";
import type { StoredDailyLessonSelection } from "@/lib/dailyLessonSelection";
import type { NextLessonInfo } from "@/lib/homeNextLesson";
import { getDeviceId } from "@/lib/events";
import {
  acknowledgeUnlock,
  countOf,
  grantingLakeKey,
  isUnlockNew,
  lakeReachedCopy,
  readAcknowledged,
  type Acknowledged,
  type HomeRowFeature,
} from "@/lib/homeLakes";
import { UkrainianTextRuns } from "@/components/UkrainianTextRuns";
import { lessonCoverage, homePresentation } from "@/lib/homePresentation";
import { homeRecommendation, type HomeActionItem } from "@/lib/homeRecommendation";
import type { HomeUpcoming } from "@/lib/upcomingLessons";
import { LAKE_MOMENT_PATH, nextLakeMoment } from "@/lib/lakeMoment";
import {
  knownGrammarTopicCount,
  needsLakeContent,
  readGrammarTopicCount,
} from "@/lib/lakePromises";
import { guidedGrammar, offersGrammar } from "@/lib/guidedGrammar";
import { loadGrammarProgress } from "@/lib/grammarSession";
import { subscribeDerivationRevision } from "@/lib/scheduler";
import type { CourseStateSummary, LessonCourseState } from "@/lib/courseState";
import { useWeeklyGain } from "@/hooks/useWeeklyGain";
import { formatWeeklyGain } from "@/lib/weeklyGain";
import { PROGRESS_LABEL_ORDER, PROGRESS_LABEL_TEXT } from "@/lib/progressPresentation";
import { LakeMarker } from "./lakeland/LakeMarker";
import { Scene } from "./scene/Scene";
import { UnlockEmblem } from "./lakeland/UnlockEmblem";
import { LakelandGuestLine, useGuestUpgradePromptVisible } from "./AppShell";
import { reviewWhen } from "./CompletionTrail";
import { PathwayReveal } from "./PathwayReveal";
import { useHomeResume, type HomeResumeView } from "./homeResume";
import { ProgressCaption } from "./ProgressExplain";
import { SyncErrorNotice } from "./SyncErrorNotice";
import { HomeCardGlyph } from "./HomeCardGlyph";
import { ProgressMeter } from "./ui/ProgressMeter";
import { AndroidUpdateHome } from "./AndroidUpdate";
import styles from "./LakelandHome.module.css";

export { guidedGrammar };

export interface LakelandHomeData {
  readonly learnSize: number;
  readonly selection: StoredDailyLessonSelection | null;
  /** The selection is a kept place: Learn is offered for it with no new word left. */
  readonly keptPlace?: boolean;
  /** A Guided lesson is half done, words left or not (homeKeptSelection): an empty saved session doesn't stand before it. */
  readonly halfDone?: boolean;
  /** The selection has all its words known and a Pattern still to learn: Learn is offered for it. */
  readonly grammarLeft?: boolean;
  readonly totalDue: number;
  readonly totalNew: number;
  /** When the next review falls due (ms epoch), for "All caught up". */
  readonly nextReviewAt: number | null;
  readonly sourceSummary?: CourseStateSummary;
  readonly breakdown: Pick<LessonCourseState, "labelCounts" | "reviewsCompleted">;
  /** Selected lesson id and authored purpose. Omitted by callers without it. */
  readonly nextLesson?: NextLessonInfo | null;
  readonly upcoming?: HomeUpcoming | null;
  /** After the curated lessons: the next lesson in another pathway (page.tsx). */
  readonly suggestion?: { readonly label: string; readonly href: string } | null;
}

export interface LakelandHomeProps {
  readonly reviewCount: ReviewCount;
  readonly lang: LanguageCode;
  readonly greeting: { readonly native: string | null; readonly english: string };
  /** null while progress loads, or when it could not be read. */
  readonly data: LakelandHomeData | null;
  /** The data matches the current course state and batch size. */
  readonly ready: boolean;
  readonly error: string | null;
  readonly timedOut: boolean;
  readonly onRetry: () => void;
  readonly gating: CourseGatingState | null;
  /** Grammar exists in this product: its flag. */
  readonly grammarEnabled: boolean;
  /** The Reader exists in this build. */
  readonly readerEnabled: boolean;
  /** Grammar and Sentences are open (their lakes, featureGate). */
  readonly showGrammar: boolean;
  readonly showSentences: boolean;
  /** True once past welcome/intake and any lesson launch. */
  readonly showAndroidUpdate?: boolean;
  readonly onLearnNew: () => void;
  readonly onReview: () => void;
  readonly onNavigate: (href: string) => void;
  /** Overlays page.tsx shows over Home (the first-run trailhead, preferences). */
  readonly children?: ReactNode;
}

export interface LakelandHomeViewProps extends LakelandHomeProps {
  /** This device, to tell a lake reached here from one reached elsewhere. */
  readonly deviceId: string;
  /** The lake each row was last opened for; null while unknown. */
  readonly acknowledged: Acknowledged | null;
  /**
   * Published grammar topics; null until known. 0 (none published for this
   * language yet) leaves the Grammar row out, except for a
   * course without a Grammar page, whose row follows its table setting
   * (`offersGrammar`) and shows no number.
   */
  readonly grammarTopics: number | null;
  readonly guestLine: boolean;
  /** The page after lesson 50 or 100, when it is due. */
  readonly courseCheckpoint?: 50 | 100 | null;
  readonly onOpenRow: (feature: HomeRowFeature, lakeKey: string | null) => void;
  /** Grammar reviews due from the old player; absent or 0 reads as none (Guided only). */
  readonly grammarDue?: number;
  /** The saved session in this browser; absent reads as none saved. */
  readonly resume?: HomeResumeView;
}

const NO_RESUME: HomeResumeView = { input: { status: "none" }, row: null, busy: null, slotMessage: null, confirming: false, onRequestRestart: () => {}, onCancelRestart: () => {}, onOpen: () => {}, onCheckAgain: () => {} };

function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function deviceIdOrEmpty(): string {
  try {
    return typeof window === "undefined" ? "" : getDeviceId();
  } catch {
    return "";
  }
}

// Counts update in place. `inert` would drop focus from a control inside the
// card to <body> (UX05 §4.5: a synced cue must not move focus), so activation
// is refused on the way in instead: click, auxclick, Enter/Space, and link navigation.
function updatingHold(ready: boolean): {
  onClickCapture?: (event: MouseEvent<HTMLElement>) => void;
  onAuxClickCapture?: (event: MouseEvent<HTMLElement>) => void;
  onKeyDownCapture?: (event: KeyboardEvent<HTMLElement>) => void;
} {
  if (ready) return {};
  return {
    onClickCapture(event) {
      event.preventDefault();
      event.stopPropagation();
    },
    onAuxClickCapture(event) {
      event.preventDefault();
      event.stopPropagation();
    },
    onKeyDownCapture(event) {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

/** Reads what the view needs from this browser, then renders it. */
export function LakelandHome(props: LakelandHomeProps) {
  const { lang, showGrammar, grammarEnabled } = props;
  const [deviceId] = useState(deviceIdOrEmpty);
  const [acknowledged, setAcknowledged] = useState<{ lang: string; value: Acknowledged | null } | null>(null);
  const [courseCheckpoint, setCourseCheckpoint] = useState<{ lang: string; value: 50 | 100 | null } | null>(null);
  const [grammarTopics, setGrammarTopics] = useState<{ lang: string; count: number | null } | null>(() => {
    const known = knownGrammarTopicCount(lang);
    return known === undefined ? null : { lang, count: known };
  });
  // The visible Grammar row keeps its existing count reads.
  const wantGrammar = grammarEnabled && showGrammar && !guidedGrammar(lang);
  const warmGrammar = grammarEnabled && needsLakeContent(props.gating?.lakes?.next?.lake.unlocks ?? [], lang);
  const guestLine = useGuestUpgradePromptVisible("/");
  // Guided keeps old grammar reviews reachable: lessons don't fill them.
  const wantReviews = grammarEnabled && showGrammar && guidedGrammar(lang);
  // The due times, not a count: a review can fall due while Home stays open (page.tsx redraws it on its clock).
  const [grammarTimes, setGrammarTimes] = useState<{ lang: string; dueMs: number[] } | null>(null);
  useEffect(() => {
    if (!wantReviews) return;
    // Only the newest read is taken; none after the language changes or Home leaves.
    let newest = 0;
    let left = false;
    const read = () => {
      const turn = ++newest;
      const current = () => !left && turn === newest;
      void loadGrammarProgress(lang).then((progress) => {
        if (current()) setGrammarTimes({ lang, dueMs: progress?.progress.flatMap((entry) => entry.dueMs ?? []) ?? [] });
      }).catch(() => { if (current()) setGrammarTimes(null); });
    };
    // Return to the tab, sync, Retry and a progress reset all bump the revision.
    const unsubscribe = subscribeDerivationRevision(read);
    read();
    return () => { left = true; unsubscribe(); };
  }, [lang, wantReviews]);
  const grammarDue = grammarTimes?.lang === lang ? grammarTimes.dueMs.filter((at) => at <= Date.now()).length : 0;

  useEffect(() => {
    setAcknowledged({ lang, value: readAcknowledged(browserStorage(), lang) });
  }, [lang]);

  useEffect(() => {
    setCourseCheckpoint({ lang, value: dueCourseCheckpoint(props.gating, lang) });
  }, [lang, props.gating]);

  // "Grammar · 1 topic": the published topics, never a number of our own. With
  // none published (no catalogue), the row stays hidden until the first one is.
  // Unreadable (offline, say): what was known, else unknown, which keeps the row
  // but promises nothing.
  useEffect(() => {
    if (!wantGrammar) return;
    let active = true;
    // Waited for briefly (a stalled request promises nothing), then taken
    // whenever it lands, so the row still learns its count.
    void readGrammarTopicCount(lang).then((count) => {
      if (active) setGrammarTopics({ lang, count });
    });
    void readGrammarTopicCount(lang, null).then((count) => {
      if (active && count !== null) setGrammarTopics({ lang, count });
    });
    return () => { active = false; };
  }, [lang, wantGrammar]);

  // Warm the shared count after paint for the session end's Grammar promise.
  // The visible row already starts that read.
  useEffect(() => {
    if (!warmGrammar || wantGrammar) return;
    void readGrammarTopicCount(lang);
  }, [lang, warmGrammar, wantGrammar]);
  const topics = grammarTopics?.lang === lang ? grammarTopics : null;

  const onOpenRow = useCallback((feature: HomeRowFeature, lakeKey: string | null) => {
    if (!lakeKey) return;
    setAcknowledged({ lang, value: acknowledgeUnlock(browserStorage(), lang, feature, lakeKey) });
  }, [lang]);

  return (
    <LakelandHomeWithResume
      {...props}
      deviceId={deviceId}
      acknowledged={acknowledged?.lang === lang ? acknowledged.value : null}
      grammarTopics={topics ? topics.count : null}
      guestLine={guestLine}
      grammarDue={grammarDue}
      courseCheckpoint={courseCheckpoint?.lang === lang ? courseCheckpoint.value : null}
      onOpenRow={onOpenRow}
    />
  );
}

// Saved-session discovery runs here, so calling LakelandHome alone registers none of it.
function LakelandHomeWithResume(props: LakelandHomeViewProps) {
  const { data, error } = props;
  // Progress that can't be read names no half-done lesson, so the saved session is offered as before.
  const keptPlace = data ? Boolean((data.selection && data.keptPlace) || data.halfDone) : error ? false : undefined;
  const resume = useHomeResume(props.lang, props.onNavigate, keptPlace);
  return <LakelandHomeView {...props} resume={resume} />;
}

export function LakelandHomeView({
  lang,
  greeting,
  data,
  reviewCount,
  ready,
  error,
  timedOut,
  onRetry,
  gating,
  showGrammar,
  showSentences,
  showAndroidUpdate = false,
  onLearnNew,
  onReview,
  onNavigate,
  children,
  deviceId,
  acknowledged,
  grammarTopics,
  guestLine,
  courseCheckpoint = null,
  grammarDue = 0,
  onOpenRow,
  resume,
}: LakelandHomeViewProps) {
  const lakes = gating?.lakes ?? null;
  const moment = lakes ? nextLakeMoment(lakes, deviceId) : null;
  // Guided has no Grammar card on that screen, and neither has a course that does not offer Grammar there.
  const momentCopy = moment ? lakeReachedCopy(guidedGrammar(lang) || !offersGrammar(lang, null)
    ? { ...moment, unlocks: moment.unlocks.filter((unlock) => unlock !== "feature:grammar") }
    : moment) : null;
  const grammarKey = lakes ? grantingLakeKey(lakes.rewards, "feature:grammar") : null;
  const sentencesKey = lakes ? grantingLakeKey(lakes.rewards, "feature:sentences") : null;
  const greetingText = (greeting.native ?? greeting.english) + ".";
  const freshness = homeFreshness({ hasData: data !== null, ready, failed: Boolean(error), slow: timedOut });
  const progressSummary = freshness === "current" && data?.sourceSummary?.language === lang &&
    data.sourceSummary.totals === data.breakdown ? data.sourceSummary : null;
  const notice = freshness === "updating" && timedOut ? "slow" : freshness;

  const lessonNumber = homeLessonNumber({
    lakes, recommendedLessonId: gating?.evaluation?.recommendation?.lessonId,
    selectionLessonId: data?.selection?.lessonId, keptPlace: Boolean(data?.keptPlace),
  });
  const resumeView = resume ?? NO_RESUME;
  const coverage = data && lessonCoverage(data);
  const currentLesson = coverage && data?.selection ? { title: data.selection.lessonTitle, ...coverage } : null;
  return (
    <main className={styles.page} data-lk-home="">
      <div className={styles.landscape}>
        {guestLine && <LakelandGuestLine className={styles.guest} />}
        <Scene place="home" className={styles.scenery} />
      </div>

      <div className={styles.column}>
        {/* Sync failures surface on Home; healthy sync renders nothing. */}
        <div className={`${styles.slot} ${styles.syncNotice}`}><SyncErrorNotice /></div>
        <HomeOfflineNotice />
        {showAndroidUpdate && (
          <AndroidUpdateHome
            current={freshness === "current"}
            classes={{ notice: styles.notice, noticeActions: styles.noticeActions, noticeAction: styles.noticeAction }}
          />
        )}

        {(notice === "failed" || notice === "slow" || notice === "stale") && (
          <div className={styles.notice} data-home-notice={notice} data-settled={error ? "home-error" : undefined}>
            <p role="status" aria-live="polite" id="lk-home-notice">
              {notice === "stale" ? PROGRESS_NOT_CURRENT : notice === "failed"
                ? "Progress couldn’t load; counts may be incomplete."
                : "Progress is slow; counts may be incomplete."}
            </p>
            <div className={styles.noticeActions}>
              <button type="button" className={styles.noticeAction} onClick={onRetry}>Retry</button>
              <Link href="/pathways" className={styles.noticeAction}>{OPEN_COURSE_MAP}</Link>
            </div>
          </div>
        )}

        <div className={styles.greetingRow}>
          <div data-home-greeting="">
            <h1 className={styles.greeting} lang={greeting.native ? lang : undefined}>{greetingText}</h1>
            {greeting.native && <p className={styles.greetingEnglish}>{greeting.english}.</p>}
          </div>

        </div>

        {moment && momentCopy && (
          <Link
            href={LAKE_MOMENT_PATH}
            className={styles.lakeCard}
            aria-label={`${momentCopy.title}. ${momentCopy.action}`}
            data-lk-lake-card={moment.otherDevice ? "other-device" : "this-device"}
          >
            <LakeMarker state="reached" />
            <span className={styles.lakeCardText}>
              <span className={styles.lakeCardTitle}>{momentCopy.title}</span>
              <span className={styles.lakeCardAction}>{momentCopy.action}</span>
            </span>
            <ChevronIcon />
          </Link>
        )}

        {!moment && courseCheckpoint !== null && (
          <Link
            href={courseCheckpointHref(courseCheckpoint)}
            className={styles.lakeCard}
            aria-label={`Lessons 1-${courseCheckpoint} done. See what you can do now`}
            data-course-checkpoint={courseCheckpoint}
          >
            <LakeMarker state="reached" />
            <span className={styles.lakeCardText}>
              <span className={styles.lakeCardTitle}>{`Lessons 1-${courseCheckpoint} done`}</span>
              <span className={styles.lakeCardAction}>See what you can do now</span>
            </span>
            <ChevronIcon />
          </Link>
        )}

        <div className={`${styles.slot} ${styles.resume}`}>
          {resumeView.slotMessage !== null && (
            <div className={styles.notice}>
              <p role="status" aria-live="polite">{resumeView.slotMessage}</p>
              <div className={styles.noticeActions}>
                <button type="button" className={styles.noticeAction} onClick={resumeView.onCheckAgain}>Check again</button>
              </div>
            </div>
          )}
        </div>

        {gating?.evaluation && (
          <div className={styles.slot}>
            <PathwayReveal language={lang} state={gating} index={gating.index} />
          </div>
        )}

        <NextStep
          reviewCount={reviewCount}
          data={data}
          ready={freshness === "current"}
          failed={Boolean(error)}
          freshness={freshness}
          slowNotice={notice === "slow"}
          lessonNumber={lessonNumber}
          onLearnNew={onLearnNew}
          onReview={onReview}
          resume={resumeView}
        />

        {data && (
          <ul className={styles.rows} data-look-list="">
            {/* Grammar and Sentences stay open while the counts update. */}
            {showGrammar && !guidedGrammar(lang) && offersGrammar(lang, grammarTopics) && (
              <li>
                <Link
                  href="/grammar"
                  className={styles.row}
                  data-home-row="grammar"
                  onClick={() => onOpenRow("feature:grammar", grammarKey)}
                >
                  <span className={styles.rowIcon}><UnlockEmblem kind="grammar" silhouette={false} size={26} /></span>
                  <span className={styles.rowTitle}>
                    Grammar
                    {grammarTopics !== null && grammarTopics > 0 && (
                      <span className={styles.rowMeta}> · {countOf(grammarTopics, "topic", "topics")}</span>
                    )}
                  </span>
                  <NewMark show={isUnlockNew(acknowledged, "feature:grammar", grammarKey)} />
                  <ChevronIcon />
                </Link>
              </li>
            )}
            {showGrammar && guidedGrammar(lang) && grammarDue > 0 && (
              <li>
                <Link href="/grammar/review" className={styles.row} data-home-row="grammar-reviews">
                  <span className={styles.rowIcon}><UnlockEmblem kind="grammar" silhouette={false} size={26} /></span>
                  <span className={styles.rowTitle}>
                    Grammar reviews
                    <span className={styles.rowMeta}> · {grammarDue} due</span>
                  </span>
                  <span />
                  <ChevronIcon />
                </Link>
              </li>
            )}
            {showSentences && (
              <li>
                <Link
                  href="/cloze"
                  className={styles.row}
                  data-home-row="sentences"
                  onClick={() => onOpenRow("feature:sentences", sentencesKey)}
                >
                  <span className={styles.rowIcon}><UnlockEmblem kind="sentences" silhouette={false} size={26} /></span>
                  <span className={styles.rowTitle}>Sentences</span>
                  <NewMark show={isUnlockNew(acknowledged, "feature:sentences", sentencesKey)} />
                  <ChevronIcon />
                </Link>
              </li>
            )}
            <li>
              <ProgressRow
                lang={lang} lesson={currentLesson} stale={freshness === "stale"}
                breakdown={data.breakdown} summary={progressSummary}
              />
            </li>
          </ul>
        )}
      </div>
      {children}
    </main>
  );
}

function NextStep({
  data,
  reviewCount,
  ready,
  failed,
  freshness,
  slowNotice,
  lessonNumber,
  onLearnNew,
  onReview,
  resume: resumeView,
}: {
  data: LakelandHomeData | null;
  reviewCount: ReviewCount;
  ready: boolean;
  failed: boolean;
  freshness: HomeFreshness;
  slowNotice: boolean;
  lessonNumber: number | null;
  onLearnNew: () => void;
  onReview: () => void;
  resume: HomeResumeView;
}) {
  const presentation = homePresentation({
    data: data ? {
      selection: data.selection,
      learnSize: data.learnSize,
      nextLesson: data.nextLesson,
      totalDue: data.totalDue,
      totalNew: data.totalNew,
      keptPlace: data.keptPlace,
      grammarLeft: data.grammarLeft,
      futureReviewText: data.nextReviewAt !== null
        ? reviewWhen(data.nextReviewAt - Date.now())
        : null,
    } : null,
    ready,
    failed,
  });
  const reviewBatch = data ? reviewBatchSize(data.totalDue, reviewCount) : 0;
  const labels = data?.breakdown.labelCounts;
  const recommendation = homeRecommendation({
    familiar: labels !== undefined && labels.learning + labels.known + labels.alreadyKnew > 0,
    reviewBatch,
    presentation,
    hasData: data !== null,
    ready,
    totalDue: data?.totalDue ?? 0,
    // Learn is offered only for a lesson Home names (the quiet Learn beside reviews too).
    learnSize: data?.selection ? data.learnSize : 0,
    keptPlace: Boolean(data?.selection && data.keptPlace),
    grammarLeft: Boolean(data?.selection && data.grammarLeft),
    suggestion: data?.suggestion,
    resume: resumeView.input,
  });
  const { kind, primary, quiet } = recommendation;
  const selectedName = data?.selection?.lessonTitle.trim() ?? "";
  // Outside Foundations the lesson says whose it is: nine pathways have an "Essentials 1".
  const selected = data?.selection;
  const label = selected?.pathwayLabel?.trim();
  const pathwayName = selected && selected.pathwayId !== FOUNDATIONS_PATHWAY && label && label !== selected.pathwayId ? label : null;
  const missingName = !selectedName || selectedName === data?.selection?.lessonId.trim();
  const title = (kind === "learn" || kind === "choose") && missingName
    ? null
    : recommendation.title;
  const c = kind === "learn" || kind === "choose" || kind === "trail" ? presentation.coverage : null;
  const cue = c ? data?.nextLesson?.id : undefined;
  // A saved session does not wait on counts.
  const nextState = kind === "resume" ? "ready" : !data ? "loading"
    : freshness === "updating" || freshness === "stale" ? freshness
    : kind === "trail" ? "caught-up" : "ready";
  const handlers: ActionHandlers = {
    resumeView,
    onLearnNew,
    onReview,
    checking(intent) {
      const busy = resumeView.busy;
      return busy !== null && busy.intent === intent && busy.rowId === resumeView.row?.id;
    },
  };
  const [first, ...rest] = quiet;
  const progress = resumeView.input.status === "saved" ? resumeView.input.progress : null;

  return (
    <section
      className={styles.next}
      aria-labelledby={kind !== "review" && title !== null ? "lk-next-title" : undefined}
      aria-label={kind === "review" ? recommendation.title ?? undefined
        : kind === "placeholder" && !failed ? "Loading your progress" : undefined}
      aria-busy={kind === "resume" ? undefined : freshness === "updating" || freshness === "loading" || freshness === "slow"}
      data-lk-next={nextState}
      data-home-next-kind={kind}
    >
      {kind !== "review" && (
        <div className={styles.nextHeading}>
          {recommendation.glyph !== null && (
            <HomeCardGlyph kind={recommendation.glyph} />
          )}
          <div className={styles.nextCopy}>
            {kind === "placeholder" ? (
              <>
                <span aria-hidden="true" className={`${styles.bar} ${styles.barTitle}`} data-home-title="" />
                <span aria-hidden="true" className={`${styles.bar} ${styles.barLine}`} data-home-detail="" />
              </>
            ) : (
              <>
                {kind === "learn" && title !== null && (lessonNumber !== null || pathwayName !== null) && (
                  <p className={styles.eyebrow} data-home-lesson-number={lessonNumber !== null ? "" : undefined} data-home-pathway={pathwayName !== null ? "" : undefined}>
                    {[pathwayName, lessonNumber !== null ? lessonNumberCopy(lessonNumber) : null].filter(Boolean).join(" · ")}
                  </p>
                )}
                {title !== null && <h2 id="lk-next-title" className={styles.title} data-home-title="">{title}</h2>}
                {recommendation.detail !== null && (
                  <p className={styles.detail} data-home-detail="" data-lk-lesson-cue={cue}>{recommendation.detail}</p>
                )}
              </>
            )}
          </div>
        </div>
      )}
      <span className="sr-only" role="status" aria-live="polite" data-home-status="">
        {freshness === "updating" && kind !== "resume" && !slowNotice ? UPDATING_PROGRESS : ""}
      </span>
      {kind === "resume" && progress && !progress.mixed && (
        <div className={styles.coverage} data-home-resume-progress="">
          <ProgressMeter value={progress.done} total={progress.total} />
        </div>
      )}
      {c && (
        <div className={styles.coverage} data-home-coverage="">
          <p className={styles.coverageLine}>
            <span data-home-introduced="">{introducedCopy(c.introduced, c.total)}</span>
            <b data-home-known="">{knownCopy(c.known)}</b>
          </p>
          <ProgressMeter value={c.introduced} total={c.total} />
        </div>
      )}
      {primary === null ? (
        <span aria-hidden="true" className={`${styles.bar} ${styles.barButton}`} data-home-primary="" />
      ) : primaryControl(primary, handlers, freshness)}
      {kind === "review" ? (
        <div className={styles.pair} data-home-quiet="">
          {quiet.map((item, index) => (
            <Fragment key={index}>{quietControl(item, handlers, freshness, styles.second)}</Fragment>
          ))}
        </div>
      ) : (
        <div className={styles.quiet} data-home-quiet="">
          {first && quietControl(first, handlers, freshness)}
          {rest.map((item, index) => (
            <span key={index} className={styles.quietStatus}>
              {quietControl(item, handlers, freshness)}
            </span>
          ))}
        </div>
      )}
      {resumeView.confirming && (
        <RestartConfirmPanel activity={progress?.activity ?? null}
          onConfirm={() => resumeView.onOpen("fresh")} onCancel={resumeView.onCancelRestart} />
      )}
      {recommendation.caughtUpLibrary && (
        <div className={styles.choose}>
          {recommendation.familiar ? (
            <>
              <Link href="/library" prefetch={false} className={styles.chooseLink} data-home-practise="">{PRACTISE_FAMILIAR}</Link>
              <p className={styles.practiceNote} data-home-practice-note="">{PRACTICE_NOTE}</p>
            </>
          ) : (
            <Link href="/library" prefetch={false} className={styles.chooseLink}>{LIBRARY_NAME}</Link>
          )}
        </div>
      )}
    </section>
  );
}

export function restartConfirmCopy(activity: SavedActivity | null) {
  return { question: `${restartLabel(activity)}?`, keeps: RESTART_KEEPS, confirm: RESTART_CONFIRM, cancel: RESTART_CANCEL };
}

function RestartConfirmPanel({ activity, onConfirm, onCancel }: { activity: SavedActivity | null; onConfirm: () => void; onCancel: () => void }) {
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { keepRef.current?.focus(); }, []);           // the safe default
  const copy = restartConfirmCopy(activity);
  const cancel = () => { onCancel(); document.querySelector<HTMLElement>("[data-resume-fresh]")?.focus(); };
  return (
    <div className={styles.confirm} role="group" aria-labelledby="lk-restart-q" data-home-restart-confirm=""
         onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); cancel(); } }}>
      <p id="lk-restart-q" className={styles.confirmTitle}>{copy.question}</p>
      <p className={styles.confirmLine}>{copy.keeps}</p>
      <div className={styles.confirmActions}>
        <button type="button" className={styles.noticeAction} onClick={onConfirm}>{copy.confirm}</button>
        <button type="button" ref={keepRef} className={styles.noticeAction} onClick={cancel}>{copy.cancel}</button>
      </div>
    </div>
  );
}

interface ActionHandlers {
  readonly resumeView: HomeResumeView;
  readonly onLearnNew: () => void;
  readonly onReview: () => void;
  /** The opener is checking the shown row for this intent. */
  readonly checking: (intent: "resume" | "fresh") => boolean;
}

function primaryControl(item: HomeActionItem, h: ActionHandlers, freshness: HomeFreshness): ReactNode {
  const { action } = item;
  if (action.kind === "resume") {
    return (
      <button
        type="button"
        className={styles.primary}
        onClick={() => h.resumeView.onOpen("resume")}
        aria-disabled={h.resumeView.busy !== null ? true : undefined}
        data-home-primary=""
        {...updatingHold(h.resumeView.busy === null)}
      >
        {h.checking("resume") ? "Checking…" : item.label}
      </button>
    );
  }
  const updating = !item.enabled && freshness === "updating";
  if (action.kind === "review") {
    return (
      <button
        type="button"
        className={styles.primary}
        onClick={h.onReview}
        aria-label={updating ? undefined : item.ariaLabel ?? undefined}
        aria-disabled={item.enabled ? undefined : true}
        aria-describedby={freshness === "stale" ? "lk-home-notice" : undefined}
        data-home-primary=""
        data-home-row="reviews"
        {...updatingHold(item.enabled)}
      >
        {updating ? UPDATING_PROGRESS : item.label}
      </button>
    );
  }
  if (action.kind === "learn") {
    return (
      <button
        type="button"
        className={styles.primary}
        onClick={h.onLearnNew}
        aria-disabled={item.enabled ? undefined : true}
        aria-describedby={freshness === "stale" ? "lk-home-notice" : undefined}
        data-home-primary=""
        {...updatingHold(item.enabled)}
      >
        {updating ? UPDATING_PROGRESS : item.label}
      </button>
    );
  }
  return (
    <Link href="/pathways" prefetch={false} className={styles.primary} data-home-primary="">
      {item.label}
    </Link>
  );
}

function quietControl(item: HomeActionItem, h: ActionHandlers, freshness: HomeFreshness, controlClass?: string): ReactNode {
  const { action, label } = item;
  switch (action.kind) {
    case "link":
      return <Link href={action.href} prefetch={false} className={controlClass ?? styles.chooseLink}>{label}</Link>;
    case "fresh":
      return (
        <button
          type="button"
          className={controlClass ?? styles.review}
          data-resume-fresh=""
          onClick={h.resumeView.onRequestRestart}
          aria-disabled={h.resumeView.busy !== null ? true : undefined}
          {...updatingHold(h.resumeView.busy === null)}
        >
          {h.checking("fresh") ? "Checking…" : label}
        </button>
      );
    case "review":
      return (
        <button
          type="button"
          className={controlClass ?? styles.review}
          onClick={h.onReview}
          aria-label={item.ariaLabel ?? undefined}
          aria-busy={!item.enabled && freshness === "updating" ? true : undefined}
          aria-describedby={!item.enabled && freshness === "stale" ? "lk-home-notice" : undefined}
          aria-disabled={item.enabled ? undefined : true}
          data-home-row="reviews"
          {...updatingHold(item.enabled)}
        >
          {label}
        </button>
      );
    case "learn":
      return (
        <button
          type="button"
          className={controlClass ?? styles.review}
          onClick={h.onLearnNew}
          aria-busy={!item.enabled && freshness === "updating" ? true : undefined}
          aria-describedby={!item.enabled && freshness === "stale" ? "lk-home-notice" : undefined}
          aria-disabled={item.enabled ? undefined : true}
          {...updatingHold(item.enabled)}
        >
          {label}
        </button>
      );
    default:
      return label === ""
        ? <span aria-hidden="true" className={`${styles.bar} ${styles.barReview}`} />
        : <span className={styles.review} data-home-row="reviews">{label}</span>;
  }
}

// Match the .stat dt tone.
const CAPTION_STYLE = { marginTop: 2, color: "var(--lk-ink-2)", fontSize: 12, fontWeight: 500, lineHeight: "16px" };

function ProgressRow({ stale, breakdown, lang, lesson, summary }: {
  summary: CourseStateSummary | null;
  lang: LanguageCode;
  lesson: { title: string; introduced: number; total: number; known: number } | null;
  stale: boolean;
  breakdown: Pick<LessonCourseState, "labelCounts" | "reviewsCompleted">;
}) {
  const [open, setOpen] = useState(false);
  const delta = useWeeklyGain(open ? summary : null);
  return (
    <details data-home-progress="" className={styles.stats} data-stale={stale ? "" : undefined}
      onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className={styles.row} data-home-row="progress">
        <span className={styles.rowIcon}><ProgressIcon /></span>
        <span className={styles.rowTitle}>Progress<span className={styles.rowMeta} data-home-known-total="">{` · ${courseLabelLine(breakdown.labelCounts)}`}</span></span>
        <span />
        <ChevronIcon />
      </summary>
      <p className={styles.statsLead} data-home-progress-lead="">{KNOWN_LEAD}</p>
      {delta !== null && <p className={styles.statsLead} data-home-weekly-gain="">{formatWeeklyGain(delta)}</p>}
      {lesson && <p className={styles.statsLead} data-home-progress-lesson="">{CURRENT_LESSON}: <UkrainianTextRuns text={lesson.title} language={lang} /> · {introducedCopy(lesson.introduced, lesson.total)} · {knownCopy(lesson.known)}</p>}
      <dl className={styles.statsList}>
        {PROGRESS_LABEL_ORDER.map((label) => (
          <div key={label} className={styles.stat}>
            <dt>{PROGRESS_LABEL_TEXT[label]}</dt>
            <dd>{breakdown.labelCounts[label].toLocaleString("en-US")}</dd>
            <dd style={CAPTION_STYLE}><ProgressCaption state={label} /></dd>
          </div>
        ))}
        <div className={styles.stat}>
          <dt>Reviews completed</dt>
          <dd>{breakdown.reviewsCompleted.toLocaleString("en-US")}</dd>
        </div>
      </dl>
    </details>
  );
}

function NewMark({ show }: { show: boolean }) {
  return show ? <span className={styles.newMark} data-lk-new="">New</span> : <span />;
}

function ChevronIcon() {
  return (
    <svg className={styles.chevron} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d="M9.5 6l6 6-6 6" />
    </svg>
  );
}

function ProgressIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d="M5.5 19.5v-7M12 19.5v-14M18.5 19.5v-10" />
    </svg>
  );
}

export function HomeOfflineNoticeView({ offline, downloads = true }: { offline: boolean; downloads?: boolean }) {
  if (!offline) return null;
  if (!downloads) return <div className={styles.notice} data-home-offline=""><p>{OFFLINE_HOME_SHORT}</p></div>;
  return (
    <div className={styles.notice} data-home-offline="">
      <p>{OFFLINE_HOME_LINE}</p><p>{OFFLINE_WAIT_LINE}</p>
      <div className={styles.noticeActions}><Link href="/settings#offline" className={styles.noticeAction}>{CHECK_DOWNLOADS}</Link></div>
    </div>
  );
}
function HomeOfflineNotice() { return <HomeOfflineNoticeView offline={!useOnline()} downloads={useOfflineOn()} />; }
