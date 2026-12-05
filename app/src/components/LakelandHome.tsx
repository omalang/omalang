"use client";

/**
 * Home presents the course language and landscape, a newly reached lake, the next lesson, and
 * the available practice sections. The page supplies the data and handles the actions.
 */
import Link from "next/link";
import { useCallback, useState, useEffect, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import type { LanguageCode } from "@/lib/content";
import { LIBRARY_NAME, OPEN_COURSE_MAP } from "@/lib/courseMapNames";
import type { CourseGatingState } from "@/lib/courseGatingState";
import type { DailySessionPlan } from "@/lib/dailySessionBuilder";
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
import { homePresentation } from "@/lib/homePresentation";
import { homeRecommendation, type HomeActionItem } from "@/lib/homeRecommendation";
import type { HomeUpcoming } from "@/lib/upcomingLessons";
import { LAKE_MOMENT_PATH, nextLakeMoment } from "@/lib/lakeMoment";
import {
  knownGrammarTopicCount,
  needsLakeContent,
  readGrammarTopicCount,
} from "@/lib/lakePromises";
import type { LessonCourseState } from "@/lib/courseState";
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
import styles from "./LakelandHome.module.css";

export interface LakelandHomeData {
  readonly daily: DailySessionPlan;
  readonly selection: StoredDailyLessonSelection | null;
  /** The selection is a kept place: Learn is offered for it with no new word left. */
  readonly keptPlace?: boolean;
  readonly totalDue: number;
  readonly totalNew: number;
  /** When the next review falls due (ms epoch), for "All caught up". */
  readonly nextReviewAt: number | null;
  readonly breakdown: Pick<LessonCourseState, "labelCounts" | "reviewsCompleted">;
  /** "Learn now": words staged from search, and how many are still new. */
  readonly custom: { readonly count: number; readonly newCount: number };
  /** Selected lesson id and authored purpose. Omitted by callers without it. */
  readonly nextLesson?: NextLessonInfo | null;
  readonly upcoming?: HomeUpcoming | null;
}

export interface LakelandHomeProps {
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
  /** Grammar exists in this product: its flag (the owner's preview is no promise). */
  readonly grammarEnabled: boolean;
  /** The Reader exists in this build. */
  readonly readerEnabled: boolean;
  /** Grammar and Sentences are open (their lakes, featureGate). */
  readonly showGrammar: boolean;
  readonly showSentences: boolean;
  readonly onLearnNew: () => void;
  readonly onReview: () => void;
  readonly onLearnNow: () => void;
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
   * language yet) leaves the Grammar row out.
   */
  readonly grammarTopics: number | null;
  readonly guestLine: boolean;
  readonly onOpenRow: (feature: HomeRowFeature, lakeKey: string | null) => void;
  /** The saved session in this browser; absent reads as none saved. */
  readonly resume?: HomeResumeView;
}

const NO_RESUME: HomeResumeView = { input: { status: "none" }, row: null, busy: null, slotMessage: null, onOpen: () => {}, onCheckAgain: () => {} };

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
  const [grammarTopics, setGrammarTopics] = useState<{ lang: string; count: number | null } | null>(() => {
    const known = knownGrammarTopicCount(lang);
    return known === undefined ? null : { lang, count: known };
  });
  // The visible Grammar row keeps its existing count reads.
  const wantGrammar = grammarEnabled && showGrammar;
  const warmGrammar = grammarEnabled && needsLakeContent(props.gating?.lakes?.next?.lake.unlocks ?? [], lang);
  const guestLine = useGuestUpgradePromptVisible("/");

  useEffect(() => {
    setAcknowledged({ lang, value: readAcknowledged(browserStorage(), lang) });
  }, [lang]);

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
      onOpenRow={onOpenRow}
    />
  );
}

// Saved-session discovery runs here, so calling LakelandHome alone registers none of it.
function LakelandHomeWithResume(props: LakelandHomeViewProps) {
  const resume = useHomeResume(props.lang, props.onNavigate);
  return <LakelandHomeView {...props} resume={resume} />;
}

export function LakelandHomeView({
  lang,
  greeting,
  data,
  ready,
  error,
  timedOut,
  onRetry,
  gating,
  showGrammar,
  showSentences,
  onLearnNew,
  onReview,
  onLearnNow,
  onNavigate,
  children,
  deviceId,
  acknowledged,
  grammarTopics,
  guestLine,
  onOpenRow,
  resume,
}: LakelandHomeViewProps) {
  const lakes = gating?.lakes ?? null;
  const moment = lakes ? nextLakeMoment(lakes, deviceId) : null;
  const momentCopy = moment ? lakeReachedCopy(moment) : null;
  const grammarKey = lakes ? grantingLakeKey(lakes.rewards, "feature:grammar") : null;
  const sentencesKey = lakes ? grantingLakeKey(lakes.rewards, "feature:sentences") : null;
  const greetingText = (greeting.native ?? greeting.english) + ".";
  const hold = updatingHold(ready);

  const resumeView = resume ?? NO_RESUME;
  return (
    <main className={styles.page} data-lk-home="">
      <div className={styles.landscape}>
        {guestLine && <LakelandGuestLine className={styles.guest} />}
        <Scene place="home" className={styles.scenery} />
      </div>

      <div className={styles.column}>
        {/* Sync failures surface on Home; healthy sync renders nothing. */}
        <div className={`${styles.slot} ${styles.syncNotice}`}><SyncErrorNotice /></div>

        {(error || timedOut) && (
          <div className={styles.notice} data-settled={error ? "home-error" : undefined}>
            <p role="status" aria-live="polite">
              {error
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
          data={data}
          ready={ready}
          failed={Boolean(error)}
          onLearnNew={onLearnNew}
          onReview={onReview}
          resume={resumeView}
        />

        {data && (
          <ul className={styles.rows}>
            {/* Rows that act on the counts wait while they update; Grammar
                and Sentences stay open. */}
            {showGrammar && grammarTopics !== 0 && (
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
            {data.custom.count > 0 && (
              <li aria-busy={!ready} {...hold}>
                <button type="button" className={styles.row} onClick={onLearnNow} data-home-row="learn-now">
                  <span className={styles.rowIcon}><StagedIcon /></span>
                  <span className={styles.rowTitle}>
                    Learn now
                    <span className={styles.rowMeta}> · {countOf(data.custom.count, "word", "words")}</span>
                  </span>
                  <span />
                  <ChevronIcon />
                </button>
              </li>
            )}
            <li>
              <ProgressRow breakdown={data.breakdown} />
            </li>
          </ul>
        )}
      </div>
      {children}
    </main>
  );
}

const HOME_UPCOMING_STYLE = {
  marginTop: 2,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
} as const;

function NextStep({
  data,
  ready,
  failed,
  onLearnNew,
  onReview,
  resume: resumeView,
}: {
  data: LakelandHomeData | null;
  ready: boolean;
  failed: boolean;
  onLearnNew: () => void;
  onReview: () => void;
  resume: HomeResumeView;
}) {
  const presentation = homePresentation({
    data: data ? {
      selection: data.selection,
      learnSize: data.daily.learn.length,
      nextLesson: data.nextLesson,
      totalDue: data.totalDue,
      totalNew: data.totalNew,
      keptPlace: data.keptPlace,
      futureReviewText: data.nextReviewAt !== null
        ? reviewWhen(data.nextReviewAt - Date.now())
        : null,
    } : null,
    ready,
    failed,
  });
  const recommendation = homeRecommendation({
    presentation,
    hasData: data !== null,
    ready,
    totalDue: data?.totalDue ?? 0,
    // Learn is offered only for a lesson Home names (the quiet Learn beside reviews too).
    learnSize: data?.selection ? data.daily.learn.length : 0,
    keptPlace: Boolean(data?.selection && data.keptPlace),
    resume: resumeView.input,
  });
  const { kind, primary, quiet } = recommendation;
  const selectedName = data?.selection?.lessonTitle.trim() ?? "";
  const missingName = !selectedName || selectedName === data?.selection?.lessonId.trim();
  const title = (kind === "learn" || kind === "choose") && missingName
    ? null
    : recommendation.title;
  const visibleNext = data?.upcoming && data.upcoming.next.trim() !== (title?.trim() ?? "")
    ? data.upcoming.next
    : null;
  const lessonId = data?.selection && data.nextLesson?.id === data.selection.lessonId && data.nextLesson.progress
    ? data.nextLesson.id
    : undefined;
  const cue = kind === "learn" || kind === "choose" || kind === "trail" ? lessonId : undefined;
  // A saved session does not wait on counts.
  const nextState = kind === "resume" ? "ready" : !data ? "loading" : !ready ? "updating" : kind === "trail" ? "caught-up" : "ready";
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

  return (
    <section
      className={styles.next}
      aria-labelledby={title !== null ? "lk-next-title" : undefined}
      aria-label={kind === "placeholder" && !failed ? "Loading your progress" : undefined}
      aria-busy={kind === "resume" ? undefined : data ? !ready : !failed}
      data-lk-next={nextState}
      data-home-next-kind={kind}
    >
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
              {title !== null && <h2 id="lk-next-title" className={styles.title} data-home-title="">{title}</h2>}
              {recommendation.detail !== null && (
                <p className={styles.detail} data-home-detail="" data-lk-lesson-cue={cue}>{recommendation.detail}</p>
              )}
              {data?.upcoming && (kind === "learn" || kind === "choose") && (visibleNext !== null || data.upcoming.then.length > 0) && (
                <div data-home-upcoming="">
                  {visibleNext !== null && (
                    <p className={styles.detail} style={HOME_UPCOMING_STYLE} data-home-upcoming-next="">Next: {visibleNext}</p>
                  )}
                  {data.upcoming.then.length > 0 && (
                    <p className={styles.detail} style={HOME_UPCOMING_STYLE} data-home-upcoming-then="">Then: {data.upcoming.then.join(", ")}</p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {cue !== undefined && data?.nextLesson?.progress && (
        <ProgressMeter value={data.nextLesson.progress.known} total={data.nextLesson.progress.active} />
      )}
      {primary === null ? (
        <span aria-hidden="true" className={`${styles.bar} ${styles.barButton}`} data-home-primary="" />
      ) : primaryControl(primary, handlers)}
      <div className={styles.quiet} data-home-quiet="">
        {first && quietControl(first, handlers)}
        {rest.map((item, index) => (
          <span key={index} className={styles.quietStatus}>
            <span aria-hidden="true" className={styles.quietSeparator}>{" · "}</span>
            {quietControl(item, handlers)}
          </span>
        ))}
      </div>
      {recommendation.caughtUpLibrary && (
        <div className={styles.choose}>
          <Link href="/library" prefetch={false} className={styles.chooseLink}>{LIBRARY_NAME}</Link>
        </div>
      )}
    </section>
  );
}

interface ActionHandlers {
  readonly resumeView: HomeResumeView;
  readonly onLearnNew: () => void;
  readonly onReview: () => void;
  /** The opener is checking the shown row for this intent. */
  readonly checking: (intent: "resume" | "fresh") => boolean;
}

function primaryControl(item: HomeActionItem, h: ActionHandlers): ReactNode {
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
  if (action.kind === "review") {
    return (
      <button
        type="button"
        className={styles.primary}
        onClick={h.onReview}
        aria-label={item.ariaLabel ?? undefined}
        aria-disabled={item.enabled ? undefined : true}
        data-home-primary=""
        data-home-row="reviews"
        {...updatingHold(item.enabled)}
      >
        {item.label}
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
        data-home-primary=""
        {...updatingHold(item.enabled)}
      >
        {item.label}
      </button>
    );
  }
  return (
    <Link href="/pathways" prefetch={false} className={styles.primary} data-home-primary="">
      {item.label}
    </Link>
  );
}

function quietControl(item: HomeActionItem, h: ActionHandlers): ReactNode {
  const { action, label } = item;
  switch (action.kind) {
    case "link":
      return <Link href={action.href} prefetch={false} className={styles.chooseLink}>{label}</Link>;
    case "fresh":
      return (
        <button
          type="button"
          className={styles.review}
          data-resume-fresh=""
          onClick={() => h.resumeView.onOpen("fresh")}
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
          className={styles.review}
          onClick={h.onReview}
          aria-label={item.ariaLabel ?? undefined}
          aria-busy={!item.enabled}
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
          className={styles.review}
          onClick={h.onLearnNew}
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

// Matches the.stat dt tone; the CSS module has no owning atom in
const CAPTION_STYLE = { marginTop: 2, color: "var(--lk-ink-2)", fontSize: 12, fontWeight: 500, lineHeight: "16px" };

function ProgressRow({ breakdown }: { breakdown: Pick<LessonCourseState, "labelCounts" | "reviewsCompleted"> }) {
  return (
    <details className={styles.stats}>
      <summary className={styles.row} data-home-row="progress">
        <span className={styles.rowIcon}><ProgressIcon /></span>
        <span className={styles.rowTitle}>Progress</span>
        <span />
        <ChevronIcon />
      </summary>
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



/** Words staged from search, waiting to be learned. */
function StagedIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.5 7h10M4.5 12h10M4.5 17h6M18 14v6M15 17h6" />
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
