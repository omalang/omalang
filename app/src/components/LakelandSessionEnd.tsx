"use client";

/** The Lakeland completion view shows the lesson name, learner totals, and the next available actions. */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { LanguageCode, LessonMember } from "@/lib/content";
import { evaluateCourseGatingState, gatingPathwayLabels, useGatingOwnerMode, type CourseGatingState } from "@/lib/courseGatingState";
import { loadCourseStateSummary } from "@/lib/courseState";
import { getDeviceId } from "@/lib/events";
import type { ExerciseTypeSelection } from "@/lib/exerciseTypes";
import { LAKE_MOMENT_PATH } from "@/lib/lakeMoment";
import { promisedLake, readLakeContent, type LakeContent } from "@/lib/lakePromises";
import { PRODUCT } from "@/lib/product";
import { isReaderEnabled } from "@/lib/reader/flag";
import { subscribeDerivationRevision } from "@/lib/scheduler";
import {
  lakeDistanceCopy,
  lakeHandoffDue,
  lakeOpensCopy,
  lakeUnlockNames,
  sessionEndSteps,
  sessionEndSubline,
  type LessonWordProgress,
  type SessionEndCounts,
} from "@/lib/sessionEndLakes";
import type { SessionReturnTarget } from "@/lib/sessionNavigation";
import { CompletionActionGroup } from "@/components/CompletionActionGroup";
import { CompletionPathwayReveal } from "@/components/CompletionPathwayReveal";
import { CompletionReturnLink } from "@/components/CompletionReturnLink";
import { ProgressDetails } from "@/components/ProgressExplain";
import { DailyCompletionButton, useDailyCompletionAction } from "@/components/DailyCompletionAction";
import {
  NEXT_NAME_STYLE,
  NonActionNextLesson,
  startNextLearningBatch,
  useSessionCompletionActions,
  type SessionCompletionActionsProps,
} from "@/components/SessionCompletionActions";
import { useSessionEndContext } from "@/components/SessionEndContext";
import { ToastDock } from "@/components/ToastDock";
import { useTodaysWords, type TodaysWordsProps } from "@/components/TodaysWords";
import { emblemKindsForLake } from "@/components/lakeland/emblemKinds";
import { LessonSteps } from "@/components/lakeland/LessonSteps";
import { Scene } from "@/components/scene/Scene";
import { UnlockEmblem } from "@/components/lakeland/UnlockEmblem";
import styles from "./LakelandSessionEnd.module.css";

/**
 * How long the end waits, at most, for the lake evaluation and the next step
 * before it shows: long enough that a lake reached hands over before the end
 * flashes, short enough that a slow device is never left on a blank canvas.
 */
const SETTLE_LIMIT_MS = 1500;

/** The step fill's delay and duration (--lk-delay-steps, --lk-dur-steps), and a margin. */
const STEP_FILL_END_MS = 0 + 240 + 100;

type SessionLesson = LessonWordProgress & { readonly title: string; /** Known label count; known above stays the gating count the steps read. */ readonly labelKnown: number; /** Learning label count. */ readonly learning: number };

/** The course and the lesson as this session left them. */
interface LakeView {
  readonly gating: CourseGatingState;
  readonly lesson: SessionLesson | null;
  /** What this language has to open: the next lake names only that (Paja 521). */
  readonly content: LakeContent;
}

/**
 * The lake evaluation after this session, re-read on every change (an Undo on
 * the end screen, a sync). It records a lake the session reached, if the
 * session gate's evaluation has not already.
 */
function useSessionEndLakes(language: LanguageCode, lessonId: string | null): { view: LakeView | null; settled: boolean } {
  const owner = useGatingOwnerMode();
  // Grammar is promised only where the product has it (not the owner's preview).
  const grammarEnabled = PRODUCT.flags.grammar;
  const [result, setResult] = useState<{ view: LakeView | null; settled: boolean }>({ view: null, settled: false });
  useEffect(() => {
    let active = true;
    let latest = 0;
    const run = () => {
      const ticket = ++latest;
      void evaluateCourseGatingState(language, { owner })
        .then(async (gating) => {
          const lessons = [...gating.index.lessons, ...(gating.index.bonus ?? []), ...(gating.index.supplemental ?? [])];
          const meta = lessonId ? lessons.find((candidate) => candidate.id === lessonId) : undefined;
          const state = meta ? (await loadCourseStateSummary(language)).byLesson.get(meta.id) : undefined;
          const lesson = meta && state && state.activeWordCount > 0
            ? {
                title: meta.title,
                known: Math.min(state.knownCount, state.activeWordCount),
                active: state.activeWordCount,
                labelKnown: state.labelCounts.known,
                learning: state.labelCounts.learning,
              }
            : null;
          // Grammar's catalogue is read only when the next lake would name it.
          // Waited for briefly: the end settles within SETTLE_LIMIT_MS, and a
          // late catalogue promises nothing.
          const content = await readLakeContent(language, gating.lakes?.next?.lake.unlocks ?? [], {
            grammarEnabled,
            readerEnabled: isReaderEnabled(),
          }, 800);
          if (active && ticket === latest) setResult({ view: { gating, lesson, content }, settled: true });
        })
        .catch(() => {
          // A failed re-run keeps the last view; a first failure shows the end without the lake.
          if (active && ticket === latest) setResult((previous) => (previous.settled ? previous : { view: null, settled: true }));
        });
    };
    run();
    const unsubscribe = subscribeDerivationRevision(run);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [language, lessonId, owner, grammarEnabled]);
  return result;
}

/**
 * Marks each row whose meaning moved under its word (data-stacked), so that
 * meaning aligns left; on the word's line it sits flush right. The wrap
 * itself is CSS (flex-wrap): this only reads where the meaning landed, again
 * whenever the list changes size (a font swap, text size, rotation).
 */
function useStackedRows(list: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const section = list.current;
    if (!section) return;
    const mark = () => {
      for (const row of section.querySelectorAll<HTMLElement>("[data-lk-word-row]")) {
        const [word, meaning] = [row.children[0], row.children[1]];
        if (!word || !meaning) continue;
        row.toggleAttribute("data-stacked", meaning.getBoundingClientRect().top >= word.getBoundingClientRect().bottom - 1);
      }
    };
    mark();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(mark);
    observer.observe(section);
    return () => observer.disconnect();
  });
}

/** The session's words as a receipt: dotted leaders, long meanings under the word. */
function SessionWords(props: TodaysWordsProps) {
  const view = useTodaysWords(props);
  const section = useRef<HTMLElement>(null);
  useStackedRows(section);
  if (!view) return null;
  const { language } = props;
  const rows = (words: readonly LessonMember[], note?: (nid: string) => string | null) => (
    <ul className={styles.list}>
      {words.map((member) => {
        const extra = note?.(member.nid);
        return (
          <li key={member.nid} className={styles.row} data-lk-word-row="">
            <span lang={language} className={styles.word}>
              {member.target}
            </span>
            <span className={styles.meaning}>
              <span className={styles.gloss}>{view.gloss(member)}</span>
              {extra && <span className={styles.note}>{extra}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
  return (
    <section ref={section} aria-labelledby="todays-words-title" className={styles.words}>
      <h2 id="todays-words-title" className={styles.wordsTitle}>
        Today’s words
      </h2>
      {view.again.length > 0 && (
        <>
          {view.titled && <h3 className={styles.group}>To practise again</h3>}
          {rows(view.again)}
        </>
      )}
      {view.fresh.length > 0 && (
        <>
          {view.titled && <h3 className={styles.group}>New</h3>}
          {rows(view.fresh, (nid) => (view.knew.has(nid) ? "already knew" : null))}
        </>
      )}
      {view.reviewedTotal > 0 && (
        <>
          {view.titled && <h3 className={styles.group}>Reviewed</h3>}
          {rows(view.reviewed)}
        </>
      )}
      {view.more && (
        <button type="button" onClick={view.showAll} className={styles.more}>
          Show all {view.reviewedTotal} reviewed
        </button>
      )}
    </section>
  );
}

/** The lesson this session worked in, and its words. */
export function SessionLessonLine({ lesson }: { lesson: SessionLesson }) {
  return (
    <>
      <p className={styles.lessonLine}>
        <span className={styles.lessonName}>{lesson.title}</span> · {lesson.labelKnown} of {lesson.active} known · {lesson.learning} learning
      </p>
      <ProgressDetails className={styles.lessonLine} />
    </>
  );
}

/** The steps to the next lake, the lesson's words, and what the lake opens. */
function LakeSteps({ view, reviewOnly }: { view: LakeView; reviewOnly: boolean }) {
  const steps = sessionEndSteps(view.gating.lakes, view.lesson);
  // The step just taken fills once, when the end first shows (a later change,
  // an Undo say, redraws it still); a review moved no lesson on, so its strip
  // never fills. Reduced motion shows the filled step at once (LessonSteps).
  const [animate, setAnimate] = useState(!reviewOnly);
  useEffect(() => {
    if (!animate) return;
    const timer = setTimeout(() => setAnimate(false), STEP_FILL_END_MS);
    return () => clearTimeout(timer);
  }, [animate]);
  if (!steps) return null;
  // Only what has something to open in this language (Paja 521).
  const lake = promisedLake(steps.lake, view.content) ?? { unlocks: [] };
  const names = lakeUnlockNames(lake, gatingPathwayLabels(view.gating.gating));
  const opens = lakeOpensCopy(names);
  const emblem = emblemKindsForLake(lake)[0] ?? null;
  return (
    <div className={styles.steps} data-lk-session-steps="">
      <LessonSteps
        total={steps.total}
        done={steps.done}
        current={steps.current}
        start={steps.start}
        animate={animate}
        label={steps.label}
      />
      {view.lesson && <SessionLessonLine lesson={view.lesson} />}
      <p className={styles.lakeLine}>
        {emblem && <UnlockEmblem kind={emblem} silhouette size={22} />}
        <span>
          <span className={styles.lakeInk}>{lakeDistanceCopy(steps.lessonsRemaining)}</span>
          {opens && ` · ${opens}`}
        </span>
      </p>
    </div>
  );
}

interface LayoutProps {
  language: LanguageCode;
  /** The session's title, after "Session complete". */
  title: string;
  /** The course lesson whose words count as this session's progress. */
  progressLessonId: string | null;
  counts: SessionEndCounts;
  words: TodaysWordsProps | null;
  /** A review moved no lesson on: the steps do not fill. */
  reviewOnly: boolean;
  /** The pinned actions, Return first. */
  actions: ReactNode;
  /** The actions are known (no step appears after the end shows). */
  actionsSettled: boolean;
  /** Anything after the steps, in the scrolling column. */
  after?: ReactNode;
}

function LakelandSessionEndLayout({
  language,
  title,
  progressLessonId,
  counts,
  words,
  reviewOnly,
  actions,
  actionsSettled,
  after,
}: LayoutProps) {
  const router = useRouter();
  const { unseenLakesAtStart } = useSessionEndContext();
  const { view, settled } = useSessionEndLakes(language, progressLessonId);
  const [waited, setWaited] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const dock = useRef<HTMLDivElement>(null);
  const actionGroup = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), SETTLE_LIMIT_MS);
    return () => clearTimeout(timer);
  }, []);

  // Once: the lake moment replaces this end in history, so Back never
  // returns here, and a lake that was unseen before the session never leads
  // there (lakeHandoffDue).
  const handoff = view !== null && lakeHandoffDue(view.gating.lakes, unseenLakesAtStart, getDeviceId());
  useEffect(() => {
    if (!handoff || leaving) return;
    setLeaving(true);
    router.replace(LAKE_MOMENT_PATH);
  }, [handoff, leaving, router]);

  if (handoff || leaving || (!waited && !(settled && actionsSettled))) {
    return <main className={styles.end} aria-busy="true" />;
  }

  return (
    <main className={styles.end} data-lk-session-end="">
      <div className={styles.column}>
        {/* Scenery: the course language's session-end picture, in its own area above the words. */}
        <Scene place="session-end" form="end" className={styles.scenery} />
        <header>
          <p className={styles.eyebrow}>{title}</p>
          <h1 className={styles.title}>Session complete</h1>
          <p className={styles.sub}>{sessionEndSubline(counts)}</p>
        </header>
        {/* The sheet under the heading (a look-family form): a white sheet in
            Storybook, no frame of its own in Retro. */}
        <div data-lk-end-sheet="">
          {words && <SessionWords {...words} />}
          {view && <LakeSteps view={view} reviewOnly={reviewOnly} />}
          {after}
        </div>
      </div>
      <div ref={dock} className={styles.dock}>
        <div ref={actionGroup}>
          <CompletionActionGroup className={styles.actions}>{actions}</CompletionActionGroup>
        </div>
      </div>
      <ToastDock dock={dock} actions={actionGroup} />
    </main>
  );
}

/** A Daily session's end (Home's "Learn" and "Review", and Today's session). */
export function LakelandDailySessionEnd({
  language,
  actionLanguage,
  title,
  currentLessonId,
  counts,
  words,
  reviewOnly,
  returnTarget,
  exerciseTypes,
}: {
  /** The session's language: its lakes. */
  language: LanguageCode;
  /** The language the next step and the reveal are worked out in, as today's end has it. */
  actionLanguage: LanguageCode;
  title: string;
  /** The lesson this Daily session learned from, if it learned. */
  currentLessonId: string | null;
  counts: SessionEndCounts;
  words: TodaysWordsProps | null;
  reviewOnly: boolean;
  returnTarget: SessionReturnTarget;
  exerciseTypes: ExerciseTypeSelection;
}) {
  const next = useDailyCompletionAction({ language: actionLanguage, currentLessonId, returnTarget, exerciseTypes });
  const action = next.action;
  return (
    <LakelandSessionEndLayout
      language={language}
      title={title}
      progressLessonId={currentLessonId}
      counts={counts}
      words={words}
      reviewOnly={reviewOnly}
      actionsSettled={next.settled}
      actions={
        <>
          <CompletionReturnLink href={returnTarget.href} label={returnTarget.label} className={styles.primary} />
          <DailyCompletionButton
            action={action}
            className={styles.secondary}
            noteClassName={styles.secondaryNote}
          />
        </>
      }
      after={currentLessonId ? <CompletionPathwayReveal language={actionLanguage} /> : null}
    />
  );
}

/** A lesson session's end (the Library, the trail, Pathways, search). */
export function LakelandLessonSessionEnd({
  language,
  title,
  counts,
  words,
  reviewOnly,
  completion,
}: {
  language: LanguageCode;
  title: string;
  counts: SessionEndCounts;
  words: TodaysWordsProps | null;
  reviewOnly: boolean;
  completion: SessionCompletionActionsProps;
}) {
  const { remaining, actions } = useSessionCompletionActions(completion);
  return (
    <LakelandSessionEndLayout
      language={language}
      title={title}
      progressLessonId={completion.lessonId}
      counts={counts}
      words={words}
      reviewOnly={reviewOnly}
      actionsSettled={remaining !== null}
      after={
        <NonActionNextLesson
          nextLessonId={completion.nextLessonId}
          nextLessonTitle={completion.nextLessonTitle}
          actions={actions}
        />
      }
      actions={actions.map((action) =>
        action.kind === "return" ? (
          <CompletionReturnLink key={action.kind} href={action.href} label={action.label} className={styles.primary} />
        ) : action.kind === "learn-more" ? (
          <button key={action.kind} type="button" onClick={() => startNextLearningBatch(action.href)} className={styles.secondary}>
            {action.label}
          </button>
        ) : (
          <Link key={action.kind} href={action.href} className={styles.secondary}>
            <span style={action.kind === "next-lesson" ? NEXT_NAME_STYLE : undefined}>{action.label}</span>
          </Link>
        )
      )}
    />
  );
}
