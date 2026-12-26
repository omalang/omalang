"use client";

import { UkrainianTextRuns } from "./UkrainianTextRuns";

/**
 * The session end in the Lakeland look (next build; frame 3e "Ordinary
 * session end", tokens-v4 §3 "Session end dock" and §7).
 *
 * - the lesson's name, "Session complete" as the title and a line of real
 *   counts;
 * - what is still open in an unfinished lesson, and a way on under
 *   Return: that lesson again, or the lesson Home would name next;
 * - the session's words (TodaysWords' data), with dotted leaders;
 * - the steps from the last lake to the next (LessonSteps), the lesson's words
 *   and what the next lake opens;
 * - Return and the next step pinned at the thumb, over a canvas fade.
 *
 * When this session recorded a lake, the end gives way to the lake moment
 * (router.replace, once), before anything shows. The page loads this module
 * on its own (dynamic import), so lesson load does not grow; the art comes
 * from the light modules, never the lakeland index or LakeScene.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { LanguageCode, LessonMember } from "@/lib/content";
import { evaluateCourseGatingState, gatingPathwayLabels, useGatingOwnerMode, type CourseGatingState } from "@/lib/courseGatingState";
import { courseCheckpointHref, dueCourseCheckpoint } from "@/lib/courseCheckpoint";
import { loadCourseStateSummary } from "@/lib/courseState";
import { dueTotal } from "@/lib/reviewParts";
import { getDeviceId, loadEventLog } from "@/lib/events";
import { getStoredExerciseTypes, type ExerciseTypeSelection } from "@/lib/exerciseTypes";
import { dailyPathwayCandidates, mintDailySelectionSeed, readDailyLessonSelection, resolveGatedDailyLessonSelection } from "@/lib/dailyLessonSelection";
import { keepsGrammarSeparate } from "@/lib/grammarSeparate";
import { homeKeptSelection } from "@/lib/keptPlace";
import { loadPathwayPreview } from "@/lib/pathwayPreview";
import { localStore } from "@/lib/safeStorage";
import { upNextLabel } from "@/lib/upcomingLessons";
import { launchFor, learnHref } from "@/components/lakeTrail/lessonLaunch";
import { LAKE_MOMENT_PATH } from "@/lib/lakeMoment";
import { promisedLake, readLakeContent, type LakeContent } from "@/lib/lakePromises";
import { PRODUCT } from "@/lib/product";
import { isReaderEnabled } from "@/lib/reader/flag";
import { getDerivationRevision, subscribeDerivationRevision } from "@/lib/scheduler";
import {
  lakeDistanceCopy,
  lakeHandoffDue,
  lakeOpensCopy,
  lakeUnlockNames,
  sessionEndSteps,
  sessionEndHeading, sessionEndNote,
  type LessonWordProgress,
  type SessionEndCounts,
} from "@/lib/sessionEndLakes";
import { primaryExample } from "@/lib/cardExample";
import { introducedCopy, knownCopy, PRACTICE_NOTE, wordsCopy } from "@/lib/learnerTerms";
import { missedSessionId } from "@/lib/content";
import { getStoredReviewMode } from "@/lib/settings";
import { missedPracticeLink, getSessionReturnTarget, sessionEndReturnLabel, type ParsedSessionNavigation, type SessionCompletionAction, type SessionReturnTarget } from "@/lib/sessionNavigation";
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
import { useStackedRows } from "@/components/useStackedRows";
import { recapLakeKeys, buildLakeRecap, writeLakeRecap } from "@/lib/lakeRecap";
import { MEANING_UNAVAILABLE, recapGlosses, recapGloss } from "@/lib/learnerGloss";
import { shownQuestion } from "@/lib/content";
import { asStored, plainYou } from "@/lib/displayGloss";
import { againNids, reportedWords, useTodaysWords, type TodaysWordsProps, type TodaysWordsView } from "@/components/TodaysWords";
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

/** What the lesson just played still has to do. */
export interface OpenLesson {
  readonly words: number;
  /** Grammar patterns not learned yet; null when that could not be read. */
  readonly grammar: number | null;
}

async function openGrammar(gating: CourseGatingState, language: LanguageCode, lessonId: string): Promise<number | null> {
  const required = gating.index.lessons.find((row) => row.id === lessonId)?.required_patterns ?? [];
  if (required.length === 0 || keepsGrammarSeparate(language)) return 0;
  try {
    // Before the log: a change while it loads makes the check refuse it.
    const revision = getDerivationRevision();
    const snapshot = await loadEventLog();
    const { patternCompletionEvidence } = await import("@/lib/guidedRuntime");
    const { completed } = await patternCompletionEvidence(gating.index, snapshot, revision);
    return required.filter((point) => !completed.get(lessonId)?.has(point)).length;
  } catch {
    return null;
  }
}

/** The line under the title; null for a finished lesson, and when grammar could not be read. */
export function stillOpenLine(open: OpenLesson | null): string | null {
  if (!open || open.grammar === null) return null;
  const parts = [
    ...(open.words > 0 ? [wordsCopy(open.words)] : []),
    ...(open.grammar > 0 ? [`${open.grammar} grammar ${open.grammar === 1 ? "card" : "cards"}`] : []),
  ];
  return parts.length ? `${parts.join(" and ")} left in this lesson` : null;
}

interface NextLesson {
  readonly lessonId: string;
  readonly pathwayId: string;
  readonly title: string;
}

/**
 * The lesson Home would open next: picked as a Daily end picks it, then with a
 * kept place ahead of the pick, as Home has it. Nothing is stored.
 */
async function homeNextLesson(
  gating: CourseGatingState,
  summary: Awaited<ReturnType<typeof loadCourseStateSummary>>,
  language: LanguageCode,
  lessonId: string,
): Promise<NextLesson | null> {
  const { index } = gating;
  const preview = await loadPathwayPreview(language, index.version);
  const options = {
    evaluation: gating.evaluation,
    index,
    pathwayLabels: gatingPathwayLabels(gating.gating),
    candidates: dailyPathwayCandidates(index, preview, summary),
    language,
    contentVersion: index.version,
    seedFactory: mintDailySelectionSeed,
  };
  const picked = resolveGatedDailyLessonSelection({
    ...options,
    stored: readDailyLessonSelection(localStore(), language),
    recompute: true,
  });
  const { selection } = await homeKeptSelection(picked, { language, summary, completedLessonIds: gating.completedLessonIds }, options);
  return selection && selection.lessonId !== lessonId
    ? { lessonId: selection.lessonId, pathwayId: selection.pathwayId, title: selection.lessonTitle }
    : null;
}

/**
 * The second button of a lesson's end: the lesson again while it has something
 * open, the next one once it has not. Nothing where the session's own actions
 * already lead there.
 */
export function wayOn(
  view: Pick<LakeView, "open" | "next"> | null,
  actions: readonly SessionCompletionAction[],
  navigation: ParsedSessionNavigation,
  lessonId: string,
): { kind: "continue" | "next"; label: string; href: string } | null {
  if (!view?.open) return null;
  const { words, grammar } = view.open;
  const target = getSessionReturnTarget(navigation, lessonId);
  const href = (id: string, pathwayId: string) => learnHref(launchFor(pathwayId, target.href, target.origin), id);
  if (words > 0 || (grammar ?? 0) > 0) {
    return actions.some((action) => action.kind === "learn-more")
      ? null
      : { kind: "continue", label: "Continue this lesson", href: href(lessonId, navigation.pathwayId ?? "") };
  }
  // Unread grammar: the lesson may not be finished.
  if (grammar === null || !view.next || actions.some((action) => action.kind === "next-lesson")) return null;
  const label = upNextLabel(view.next.title);
  return label ? { kind: "next", label, href: href(view.next.lessonId, view.next.pathwayId) } : null;
}

/** The course and the lesson as this session left them. */
interface LakeView {
  readonly gating: CourseGatingState;
  readonly lesson: SessionLesson | null;
  /** Null after a review or practice: they say nothing about what is open. */
  readonly open: OpenLesson | null;
  /** Home's next lesson, once this one is finished and the end offers it. */
  readonly next: NextLesson | null;
  /** What this language has to open: the next lake names only that. */
  readonly content: LakeContent;
}

/**
 * The lake evaluation after this session, re-read on every change (an Undo on
 * the end screen, a sync). It records a lake the session reached, if the
 * session gate's evaluation has not already.
 */
export function useSessionEndLakes(
  language: LanguageCode,
  lessonId: string | null,
  /** A session that learned: what its lesson still has open is read. */
  learned: boolean,
  /** This end has a button for the next lesson. */
  offersNext = false,
): { view: LakeView | null; settled: boolean } {
  const owner = useGatingOwnerMode();
  // Grammar is promised only where the product has it.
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
          const summary = meta ? await loadCourseStateSummary(language) : null;
          const state = meta ? summary?.byLesson.get(meta.id) : undefined;
          const lesson = meta && state && state.activeWordCount > 0
            ? {
                title: meta.title,
                known: Math.min(state.knownCount, state.activeWordCount),
                active: state.activeWordCount,
                labelKnown: state.labelCounts.known,
                learning: state.labelCounts.learning,
              }
            : null;
          const open = learned && meta && state
            ? {
                words: Math.max(0, state.activeWordCount - state.knownCount),
                grammar: await openGrammar(gating, language, meta.id),
              }
            : null;
          // Grammar's catalogue is read only when the next lake would name it.
          // Waited for briefly: the end settles within SETTLE_LIMIT_MS, and a
          // late catalogue promises nothing.
          const content = await readLakeContent(language, gating.lakes?.next?.lake.unlocks ?? [], {
            grammarEnabled,
            readerEnabled: isReaderEnabled(),
          }, 800);
          if (!active || ticket !== latest) return;
          const finished = open !== null && open.words === 0 && open.grammar === 0;
          setResult((previous) => ({
            view: { gating, lesson, open, content, next: finished ? previous.view?.next ?? null : null },
            settled: true,
          }));
          // After the view, which the lake hand-off waits for.
          if (!offersNext || !finished || !summary || !lessonId) return;
          const next = await homeNextLesson(gating, summary, language, lessonId).catch(() => null);
          if (active && ticket === latest) {
            setResult((previous) => (previous.view ? { view: { ...previous.view, next }, settled: true } : previous));
          }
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
  }, [language, lessonId, learned, offersNext, owner, grammarEnabled]);
  return result;
}

/** "13 more reviews are due.": nothing when none are, or they could not be counted. */
export function moreDueLine(totalDue: number | null): string | null {
  if (!totalDue) return null;
  return totalDue === 1 ? "1 more review is due." : `${totalDue} more reviews are due.`;
}

/**
 * What is due after a review, of all three kinds, counted as Home counts it and
 * again when the log changes (an Undo, a sync). This end shows only once the
 * last answer is saved. Undefined while reading; null when the read fails.
 * Reads only.
 */
function useStillDue(enabled: boolean, language: LanguageCode): number | null | undefined {
  const [total, setTotal] = useState<number | null>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let latest = 0;
    const run = () => {
      const ticket = ++latest;
      void dueTotal(language).then(
        (totalDue) => { if (active && ticket === latest) setTotal(totalDue); },
        () => { if (active && ticket === latest) setTotal(null); },
      );
    };
    run();
    const unsubscribe = subscribeDerivationRevision(run);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [enabled, language]);
  return enabled ? total : null;
}

/** The session's words as a receipt: dotted leaders, long meanings under the word. */
export function SessionWords({ view, language, returnTarget }: { view: TodaysWordsView | null; language: string; returnTarget: SessionReturnTarget }) {
  const section = useRef<HTMLElement>(null);
  useStackedRows(section);
  if (!view) return null;
  const missedId = missedSessionId(language, view.again.map(({ nid }) => nid));
  const practice = missedPracticeLink(missedId, language, returnTarget.href, getStoredReviewMode(), getStoredExerciseTypes());
  const shownGloss = (member: LessonMember) => {
    const gloss = view.gloss(member);
    return gloss === MEANING_UNAVAILABLE ? gloss : shownQuestion(gloss, { language, id: member.nid, bare: member.target, line: 1 });
  };
  const rows = (words: readonly LessonMember[]) => (
    <ul className={styles.list}>
      {words.map((member) => (
        <li key={member.nid} className={styles.row} data-lk-word-row="">
          <span lang={language} className={styles.word}>
            {shownQuestion(member.target, { language, id: member.nid, bare: member.target })}
          </span>
          <span className={styles.meaning}>
            <span className={styles.gloss}>{shownGloss(member)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
  // Said once over the group, not under every word. All of them known, with nothing else listed: the heading says it.
  const known = view.fresh.filter(({ nid }) => view.knew.has(nid));
  const unknown = view.fresh.filter(({ nid }) => !view.knew.has(nid));
  const titled = view.titled || (known.length > 0 && unknown.length > 0);
  return (
    <section ref={section} aria-labelledby="todays-words-title" className={styles.words}>
      <h2 id="todays-words-title" className={styles.wordsTitle}>
        Today’s words
      </h2>
      {view.again.length > 0 && (
        <div className={styles.retry} data-lk-worth-retry="">
          <h3 className={styles.group}>Worth another try</h3>
          {rows([view.again[0]])}
          {view.again.length > 1 && <p className={styles.note}>{view.again.length - 1} more in the list below</p>}
          {practice && (
            <p className={styles.practiseMissed}>
              <Link href={practice.href} className={styles.more} data-lk-practise-missed="">Practise {wordsCopy(practice.count)} again</Link>
              <span className={styles.note}>{PRACTICE_NOTE}</span>
            </p>
          )}
        </div>
      )}
      {view.again.length > 1 && (
        <>
          <h3 className={styles.group}>To practise again</h3>
          {rows(view.again.slice(1))}
        </>
      )}
      {unknown.length > 0 && (
        <>
          {titled && <h3 className={styles.group}>New</h3>}
          {rows(unknown)}
        </>
      )}
      {known.length > 0 && (
        <>
          {titled && <h3 className={styles.group}>Already knew</h3>}
          {rows(known)}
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
export function SessionLessonLine({ lesson, language }: { lesson: SessionLesson; language?: LanguageCode }) {
  return (
    <>
      <p className={styles.lessonLine}>
        <span className={styles.lessonName}><UkrainianTextRuns text={lesson.title} language={language} /></span>
        {" · "}{introducedCopy(lesson.known, lesson.active)}{lesson.labelKnown > 0 && ` · ${knownCopy(lesson.labelKnown)}`}
      </p>
      <ProgressDetails className={styles.lessonLine} />
    </>
  );
}

/** The steps to the next lake, the lesson's words, and what the lake opens. */
function LakeSteps({ view, reviewOnly, language }: { view: LakeView; reviewOnly: boolean; language: LanguageCode }) {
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
  // Only what has something to open in this language.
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
      {view.lesson && <SessionLessonLine lesson={view.lesson} language={language} />}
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

function firstExample(words: readonly LessonMember[]) {
  for (const word of words) {
    const example = primaryExample(word);
    if (example) return example;
  }
  return null;
}

export function SessionEndHeader({ counts, title, language, words, listed, stillOpen = null }: Pick<LayoutProps, "counts" | "language" | "words"> & {
  /** Null where the lesson's line below already names it. */
  title: string | null;
  /** The words the example may come from, when not all of `words`. */
  listed?: readonly LessonMember[];
  stillOpen?: string | null;
}) {
  const heading = sessionEndHeading(counts);
  const note = sessionEndNote(counts);
  const example = words ? firstExample(listed ?? [...(words.newWords ?? []), ...(words.reviewWords ?? [])]) : null;
  return (
    <>
      <header>
        {heading !== "Session complete" && <p className={styles.eyebrow}>Session complete</p>}
        <h1 className={styles.title}>{heading}</h1>
        {stillOpen && <p className={styles.sub} data-lk-still-open="">{stillOpen}</p>}
        {(title !== null || note) && (
          <p className={styles.sub}>
            {title !== null && <UkrainianTextRuns text={title} language={language} />}
            {title !== null && note && " · "}
            {note}
          </p>
        )}
      </header>
      {example && (
        <figure className={styles.example} data-lk-end-example="">
          <p lang={language}>{example.text}</p>
          {example.en && <figcaption lang="en">{plainYou(example.en)}</figcaption>}
        </figure>
      )}
    </>
  );
}

interface LayoutProps {
  returnTarget: SessionReturnTarget;
  language: LanguageCode;
  /** The session's title, after "Session complete". */
  title: string;
  /** The course lesson whose words count as this session's progress. */
  progressLessonId: string | null;
  counts: SessionEndCounts;
  words: TodaysWordsProps | null;
  /** A review moved no lesson on: the steps do not fill. */
  reviewOnly: boolean;
  /** The pinned actions, Return first. A lesson's end builds them from what it has read. */
  actions: ReactNode | ((view: LakeView | null) => ReactNode);
  /** The actions are known (no step appears after the end shows). */
  actionsSettled: boolean;
  /** Anything after the steps, in the scrolling column. */
  after?: ReactNode | ((view: LakeView | null) => ReactNode);
}

export async function lakeRecapWords(words: TodaysWordsProps | null, language: string) {
  const matching = words?.language === language ? words : null;
  const reviews = matching?.reviewWords ?? [];
  const all = [...(matching?.newWords ?? []), ...reviews];
  const [reported, failed] = await Promise.all([
    all.length ? reportedWords(all, language).catch(() => new Set(all.map(m => m.nid))) : new Set<string>(),
    reviews.length
      ? againNids(language, new Set(reviews.map(m => m.nid)), matching?.since).catch(() => new Set<string>())
      : new Set<string>(),
  ]);
  const members = all.filter(m => !reported.has(m.nid));
  const glosses = asStored(() => recapGlosses(members));
  return {
    members, reported, again: reviews.filter(m => failed.has(m.nid) && !reported.has(m.nid)),
    glossOf: (m: LessonMember) => glosses.get(m.nid) ?? asStored(() => recapGloss(m)),
  };
}

function LakelandSessionEndLayout({
  returnTarget,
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
  const { unseenLakesAtStart, frontierAtStart } = useSessionEndContext();
  // Only a lesson's end builds its own actions; a Daily's end stays as it was.
  const lessonEnd = typeof actions === "function";
  const { view, settled } = useSessionEndLakes(language, progressLessonId, lessonEnd && !reviewOnly && !counts.practice, lessonEnd);
  const list = useTodaysWords(words ?? { language });
  const [waited, setWaited] = useState(false);
  const handoffStarted = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const dock = useRef<HTMLDivElement>(null);
  const actionGroup = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), SETTLE_LIMIT_MS);
    return () => clearTimeout(timer);
  }, []);

  // After a review begun at Home: how much is still waiting there.
  const stillDue = useStillDue(reviewOnly && !counts.practice && returnTarget.origin === "home", language);
  const dueLine = moreDueLine(stillDue ?? null);

  // Once: the lake moment replaces this end in history, so Back never
  // returns here, and a lake that was unseen before the session never leads
  // there (lakeHandoffDue).
  const handoff = view !== null && lakeHandoffDue(view.gating.lakes, unseenLakesAtStart, getDeviceId());
  useEffect(() => {
    if (!handoff || handoffStarted.current) return;
    handoffStarted.current = true;
    const go = () => { if (mounted.current) router.replace(LAKE_MOMENT_PATH); };
    void lakeRecapWords(words, language).then(rows => {
      if (!mounted.current) return;
      writeLakeRecap(buildLakeRecap({
        lang: language,
        lakeKeys: recapLakeKeys(view!.gating.lakes!.unseen, unseenLakesAtStart!),
        heading: sessionEndHeading(counts),
        ...rows,
        returnHref: returnTarget.href, returnLabel: sessionEndReturnLabel(returnTarget),
        now: Date.now(),
      }));
    }).finally(go);
    // lakeHandoffDue guarantees the view, lakes and starting keys. Inputs are fixed at handoff.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff, router]);

  if (handoff || (!waited && !(settled && actionsSettled && stillDue !== undefined))) {
    return <main className={styles.end} aria-busy="true" />;
  }

  // The page after lesson 50 or 100, when this session finished that lesson.
  const due = !reviewOnly && view ? dueCourseCheckpoint(view.gating, language) : null;
  const checkpoint = due !== null && frontierAtStart !== null && frontierAtStart < due ? due : null;

  // A lesson's end names its lesson once: beside its word count when the steps show it (LakeSteps), else under the heading.
  const namedBelow = lessonEnd && view?.lesson?.title === title && sessionEndSteps(view.gating.lakes, view.lesson) !== null;

  return (
    <main className={styles.end} data-lk-session-end="">
      <div className={styles.column}>
        {/* Scenery: the course language's session-end picture, in its own area above the words. */}
        <Scene place="session-end" form="end" className={styles.scenery} />
        <SessionEndHeader {...{ counts, language, words }} listed={words?.listedExample ? (list?.checked ? list.fresh : []) : undefined} title={namedBelow ? null : title} stillOpen={stillOpenLine(view?.open ?? null)} />
        {/* The sheet under the heading (a look-family form): a white sheet in
            Storybook, no frame of its own in Retro. */}
        <div data-lk-end-sheet="">
          {words && <SessionWords view={list} language={words.language} returnTarget={returnTarget} />}
          {view && <LakeSteps view={view} reviewOnly={reviewOnly} language={language} />}
          {typeof after === "function" ? after(view) : after}
          {checkpoint !== null && (
            <p className={styles.practiseMissed}>
              <Link href={courseCheckpointHref(checkpoint)} className={styles.more} data-course-checkpoint={checkpoint}>
                {`Lessons 1-${checkpoint} done. See what you can do now`}
              </Link>
            </p>
          )}
        </div>
      </div>
      <div ref={dock} className={styles.dock}>
        {/* Always there, so that a count that comes or changes late (an Undo) is read out. */}
        <div role="status" aria-live="polite" aria-atomic="true">
          {dueLine && <p className={`${styles.note} mb-3 text-center`} data-lk-still-due="">{dueLine}</p>}
        </div>
        <div ref={actionGroup}>
          <CompletionActionGroup className={styles.actions}>{typeof actions === "function" ? actions(view) : actions}</CompletionActionGroup>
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
      returnTarget={returnTarget}
      progressLessonId={currentLessonId}
      counts={counts}
      words={words}
      reviewOnly={reviewOnly}
      actionsSettled={next.settled}
      actions={
        <>
          <CompletionReturnLink href={returnTarget.href} label={sessionEndReturnLabel(returnTarget)} className={styles.primary} />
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
  // Not before the session's own actions are known: they may already lead there.
  const way = (view: LakeView | null) =>
    remaining === null ? null : wayOn(view, actions, completion.navigation, completion.lessonId);
  return (
    <LakelandSessionEndLayout
      language={language}
      title={title}
      returnTarget={getSessionReturnTarget(completion.navigation, completion.lessonId)}
      progressLessonId={completion.lessonId}
      counts={counts}
      words={words}
      reviewOnly={reviewOnly}
      actionsSettled={remaining !== null}
      after={(view) =>
        // A button naming the next lesson replaces the line that names one.
        way(view)?.kind === "next" ? null : (
          <NonActionNextLesson
            nextLessonId={completion.nextLessonId}
            nextLessonTitle={completion.nextLessonTitle}
            actions={actions}
          />
        )
      }
      actions={(view) => {
        const buttons = actions.map((action) =>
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
        );
        const on = way(view);
        // Second, under Return. A fresh document load, as for "Learn more".
        if (on) buttons.splice(1, 0, (
          <button key={on.kind} type="button" onClick={() => startNextLearningBatch(on.href)} className={styles.secondary} data-lk-way-on={on.kind}>
            <span style={NEXT_NAME_STYLE}>{on.label}</span>
          </button>
        ));
        return buttons;
      }}
    />
  );
}
