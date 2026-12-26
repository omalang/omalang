"use client";

/**
 * The Learn session plays words and grammar using the same page, stage bar, progress, step meter and
 * cards. A Foundations lesson's first play runs its fixed play order: its word cards, each with the Learn session's
 * five steps (`GauntletCard`), and its Pattern cards and phrases in their slots (`PatternCard`).
 *
 * The queue, its saved place and its records are the Guided runtime's (guidedRuntime.ts), unchanged: a word card
 * writes the Learn session's review event when it passes its last step, a Pattern writes `grammar_point_met` when its
 * fragment card is left and `grammar_point_learned` on a right typed step, a phrase writes its card's review event.
 * "I already know this word" and a report are the card's own records; the card then leaves the session.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { getStoredLearnCount, type LanguageCode, type LessonMember } from "@/lib/content";
import { GuidedLessonController } from "@/lib/guidedLessonController";
import { currentCompletedChecks, ordinaryFiBlock, type GuidedLessonData } from "@/lib/guidedLessonData";
import { guidedActivePair, type GuidedItemPair, type GuidedLesson, type GuidedPack } from "@/lib/guidedPack";
import { defaultGuidedRuntimeDeps, guidedCheckpointContext, openGuidedRuntime, type GuidedRuntime, type GuidedRuntimeDeps } from "@/lib/guidedRuntime";
import { resolveV2PatternStep, activePatternPair, legacyV1ProductionOwner } from "@/lib/guidedFragmentSignoff";
import { boundLesson, svAccess, SV_TARGET, type SvAccess } from "@/lib/sv955Gate";
import { privateGuided } from "@/lib/alphaBinding";
import { subscribeDerivationRevision } from "@/lib/scheduler";
import { FI964, privateFiBlock, type Fi964Block } from "@/lib/guidedCheckedCard";
import { guidedItemOf } from "@/lib/guidedSequence";
import { guidedContinueSize, guidedCounter, guidedSittingProgress, guidedSittingSize, type GuidedSitting, type GuidedSittingLaunch } from "@/lib/guidedSitting";
import { patternExampleKey, patternExampleMemory, patternExampleSlot, playOrderExample, type PatternExampleMemory } from "@/lib/patternExamplePool";
import type { GuidedAccessMode, GuidedItem } from "@/lib/guidedSession";
import { playOrderOpenUnits, playOrderPatternStep, playOrderStepsDone, playOrderSummary, playOrderUnitKey } from "@/lib/playOrderSession";
import type { ParsedSessionNavigation, SessionReturnTarget } from "@/lib/sessionNavigation";
import { getStoredImmediateReviewEnabled } from "@/lib/studyPreferences";
import { typingOffChoice } from "@/lib/typingOffChoice";
import { learnSetLabel } from "@/lib/learnerTerms";
import { cardShortcutShouldIgnore, isConfirmKey } from "@/lib/hotkeys";
import { withinMarkGuard } from "@/lib/markBeat";
import { TYPING_MODALITY } from "@/lib/suspendableModalities";
import { ulid } from "@/lib/ulid";
import { useModalitySuspension } from "@/lib/useModalitySuspension";
import { useNextBuild } from "@/hooks/useNextBuild";
import { CheckedCardStep } from "./CheckedCardStep";
import { Fi964Unavailable, Fi964UnavailablePage } from "./Fi964Unavailable";
import { GauntletCard, GauntletSteps } from "./GauntletCard";
import { miniTrailLayout, TrailPoint } from "./LakelandLessonHeader";
import { LakelandSessionLoading, useLakelandSteps } from "./LakelandSessionViews";
import { ModalitySuspensionControl } from "./ModalitySuspensionControl";
import { PaceMenuItem } from "./PaceMenuItem";
import { ReportAppProblemMenuItem } from "./ReportProblem";
import { PATTERN_CHOICE_STEP_LABELS, PATTERN_FLIPS_STEP_SEQUENCE, PATTERN_STEP_LABELS, PATTERN_STEP_SEQUENCE, PatternCard, PatternUnavailable, patternMeterStep, patternProductionOf, patternTypingMember } from "./PatternCard";
import { SessionExitControl } from "./SessionExitControl";
import { SessionProgressBar } from "./SessionProgressBar";
import { SessionSettingsMenuItem } from "./SessionSettingsMenuItem";
import { SessionStageBar } from "./SessionStageBar";
import { knewCount, nextSetCounts, setEnd, type CardMark, type SetCounts, type SetEnd } from "./setEnd";
import { StateButton, StateLink } from "./SessionStateAction";
import styles from "./ForestStudy.module.css";
import headerStyles from "./LakelandHeader.module.css";
import lakelandStyles from "./LakelandLesson.module.css";

/** What the session page needs to play a lesson's play order (the lesson choice's `guided` answer and the launch). */
export interface PlayOrderLaunch {
  language: LanguageCode;
  pack: GuidedPack;
  lesson: GuidedLesson;
  data: GuidedLessonData;
  accessMode: GuidedAccessMode;
  typing: boolean;
  /** Where Exit goes. */
  returnTarget: SessionReturnTarget;
  navigation: ParsedSessionNavigation;
  pacingCount: ParsedSessionNavigation["count"];
  /** Source of pacingCount. Defaults to navigation.count when omitted. */
  pacingSource?: GuidedSittingLaunch["source"];
  /** The page's own lesson id. */
  pageId: string;
  /** The chosen course's read, started by Start; absent when no course file is behind the first card. */
  courseReady?: Promise<unknown>;
  focusCheck?: string;
}

export interface PlayOrderSessionProps extends PlayOrderLaunch {
  /** The Learn session's end screen, with the session's figures and the words they count. */
  end: (summary: { graduated: number; known: number; total: number }, words: LessonMember[]) => ReactNode;
  /** Tests pass their own stores. */
  deps?: GuidedRuntimeDeps;
  /** Called with the runtime each time the lesson opens. Must keep its identity. */
  onOpened?: (runtime: GuidedRuntime) => void;
  /** Called when a saved move leaves no card to show: the end of a set or of the lesson. */
  onSetEnd?: () => void;
}

/** The visit's words, in the order they were first shown: the cards `playOrderSummary` counts. */
export function playOrderWords(
  session: Pick<GuidedRuntime["state"]["session"], "played" | "graduatedCards">,
  cards: GuidedLessonData["cards"],
): LessonMember[] {
  const ids = new Set(session.played.flatMap((item) =>
    item.kind === "card_step" || (item.kind === "checked_card" && session.graduatedCards.includes(item.cardId)) ? [item.cardId] : []));
  return [...ids].flatMap((id) => cards.get(id) ?? []);
}

/** A step of the set, the same one when it comes back after a miss. */
function stepId(item: GuidedItem): string {
  if (item.kind === "card_step") return `card_step:${item.cardId}:${item.step}`;
  return item.kind === "production" ? `production:${item.pointId}` : item.key;
}

/** The units of the set: the steps played and still queued, each step once. */
function playOrderUnits(
  sitting: GuidedSitting | null | undefined,
  session: Pick<GuidedRuntime["state"]["session"], "played" | "queue">,
): Map<string, { done: Set<string>; left: Set<string> }> {
  const units = new Map<string, { done: Set<string>; left: Set<string> }>();
  const add = (item: GuidedItem, side: "done" | "left") => {
    const own = playOrderUnitKey(item);
    if (own === null) return;
    const key = sitting?.attach[own] ?? own;
    // `played` also holds the visit's earlier sittings.
    if (sitting && !sitting.itemKeys.includes(key)) return;
    const unit = units.get(key) ?? { done: new Set<string>(), left: new Set<string>() };
    unit[side].add(stepId(item));
    units.set(key, unit);
  };
  for (const item of session.queue) add(item, "left");
  for (const item of session.played) add(item, "done");
  return units;
}

/**
 * The share (0..1) of the set's steps that are finished. Each item weighs the same, with the refreshers
 * that ride with it, so the share is never behind the finished items. A missed step is not finished: it is in the queue
 * again. A card that left the session ("I already know this word") is finished.
 */
export function playOrderShare(
  sitting: GuidedSitting | null | undefined,
  session: Pick<GuidedRuntime["state"]["session"], "played" | "queue">,
): number {
  const units = playOrderUnits(sitting, session);
  const total = sitting ? sitting.itemKeys.length : units.size;
  if (total === 0) return 0;
  let sum = sitting ? sitting.itemKeys.filter((key) => !units.has(key)).length : 0;
  for (const { done, left } of units.values()) {
    const finished = [...done].filter((id) => !left.has(id)).length;
    sum += finished / (finished + left.size || 1);
  }
  return sum / total;
}

/**
 * How far the next word is, for the blue piece ahead within a word: of the units with something left, the
 * largest finished share of its steps; 0 when none is open. A missed step waiting again is not counted as finished.
 */
export function playOrderWithin(
  sitting: GuidedSitting | null | undefined,
  session: Pick<GuidedRuntime["state"]["session"], "played" | "queue">,
): number {
  let largest = 0;
  for (const { done, left } of playOrderUnits(sitting, session).values()) {
    if (left.size === 0) continue;
    const finished = [...done].filter((id) => !left.has(id)).length;
    largest = Math.max(largest, finished / (finished + left.size));
  }
  return largest;
}

/** Half the side of the trail's box, and of the halo around its mark. */
const NODE = 3;
const HALO = 8.5;

/**
 * The header's trail in a play order, and the text that says what is counted, "0 of 5 done". The mark
 * sits on the word's box and slides after each step when there are no boxes. Only finished words are green. The Learn session and sentences keep their own
 * (LessonMiniTrail).
 */
export function SittingTrail({ completed, total, share, within }: { completed: number; total: number; share: number; within?: number }) {
  // A single item still needs a way to go: a line with two ends.
  const { width, nodes, start, end } = miniTrailLayout(0, Math.max(2, total));
  const slide = start + (end - start) * Math.min(1, Math.max(0, share));
  // Where the mark stands: on its word's box, nowhere once every word is done.
  const mark = nodes ? (completed < total ? nodes[completed].x : null) : slide;
  const blue: { from: number; to: number }[] = [];
  if (!nodes || mark === null) blue.push({ from: start, to: mark ?? end });
  else {
    // Both pieces stop at the halo's edge: it is see-through.
    if (completed > 0) blue.push({ from: start, to: mark - HALO });
    const next = nodes[completed + 1]?.x;
    const grown = within ?? share * total - completed;
    const piece = Math.min(1, Math.max(0, grown));
    if (next !== undefined) blue.push({ from: mark + HALO, to: mark + HALO + (next - NODE - mark - HALO) * piece });
  }
  const dots = nodes
    ? nodes.map(({ x }, index) => ({ x, done: index < completed || mark === null })).filter(({ x }) => x !== mark)
    // The first dot fills when the point leaves it; the rounding of the shares is not a step.
    : [start, end].map((x) => ({ x, done: slide > start && x <= slide + 0.01 }));
  return (
    <div className={headerStyles.trail} data-lk-mini-trail={`${completed}/${total}`}>
      <div className={headerStyles.lead}>
        <div
          className={headerStyles.strip}
          role="progressbar"
          aria-label="Session progress"
          aria-valuemin={0}
          aria-valuenow={completed}
          aria-valuemax={total}
          aria-valuetext={`${completed} of ${total} done`}
        >
          <svg width={width} height="18" viewBox={`0 0 ${width} 18`} aria-hidden="true" focusable="false">
            <line className={headerStyles.lineAhead} x1={start} y1="9" x2={end} y2="9" />
            {blue.filter(({ from, to }) => to > from).map(({ from, to }) => (
              // Straight ends beside a mark: a look's square ends would reach into the halo, and only a style wins over them.
              <line key={from} style={nodes ? { strokeLinecap: "butt" } : undefined} className={headerStyles.lineDone} x1={from} y1="9" x2={to} y2="9" />
            ))}
            {dots.map(({ x, done }) => (
              <TrailPoint key={x} className={done ? headerStyles.nodeDone : headerStyles.nodeAhead} at={x} r={NODE} />
            ))}
            {mark !== null && (
              <>
                <TrailPoint className={headerStyles.halo} at={mark} r={HALO} />
                <TrailPoint className={headerStyles.point} at={mark} r={4.3} />
              </>
            )}
          </svg>
        </div>
        {/* One piece that never wraps: where the room is short, the strip gets smaller. */}
        <span aria-hidden="true" className={headerStyles.count}>{`${completed} of ${total} done`}</span>
      </div>
    </div>
  );
}

const settledCourseReady = new WeakSet<Promise<unknown>>();

export function PlayOrderSession(props: PlayOrderSessionProps) {
  const { language, pack, lesson, data, accessMode, typing, returnTarget, onOpened } = props;
  const lakeland = useNextBuild();
  const [opened, setOpened] = useState<{ runtime: GuidedRuntime; controller: GuidedLessonController } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [, setTurn] = useState(0);
  const [moveFailed, setMoveFailed] = useState(false);
  const [courseWaiting, setCourseWaiting] = useState(Boolean(props.courseReady));
  // Why each card left, while this visit is open: the runtime keeps only that it left.
  const marks = useRef(new Map<string, CardMark>());
  const deps = useRef(props.deps ?? defaultGuidedRuntimeDeps({ immediateReviewEnabled: getStoredImmediateReviewEnabled() }));
  // The Learn session's pacing: as many units open at once as the launch's word count, as the Learn session takes it.
  const openUnits = playOrderOpenUnits(props.pacingCount);
  // The Learn sitting: at most N new items, N the launch's count, else the stored Learn count, else 5.
  const learnCount = getStoredLearnCount();
  const sittingSize = guidedSittingSize(props.pacingCount, learnCount);

  useEffect(() => {
    let cancelled = false;
    if (props.courseReady) {
      const pending = !settledCourseReady.has(props.courseReady);
      setCourseWaiting(pending);
      if (pending) {
        const ready = props.courseReady;
        const settled = () => {
          settledCourseReady.add(ready);
          if (!cancelled) setCourseWaiting(false);
        };
        void ready.then(settled, settled);
      }
    } else {
      setCourseWaiting(false);
    }
    setFailed(false);
    // Learn zero: no sitting, no checkpoint, no counter; the session's return target at once.
    if (sittingSize === 0) {
      window.location.assign(returnTarget.href);
      return;
    }
    const open = (completedChecks?: ReadonlySet<string>) => openGuidedRuntime({
      pack,
      lesson,
      learnedCards: data.learnedCards,
      progressKeys:data.progressKeys,
      metPoints: data.metPoints,
      learnedPoints: data.learnedPoints,
      completedChecks,
      focusCheck: props.focusCheck,
      accessMode,
      typingEnabled: typing,
      seed: ulid(),
      openUnits,
      sittingSize,
      deps: deps.current,
    });
    // This also runs again within a visit (a new Learn count or access mode), after a check may have been passed.
    void (lesson.checkedCards?.length ? currentCompletedChecks(language, lesson).then((checks) => (cancelled ? null : open(checks))) : open())
      .then((result) => {
        // Cleaned up while the checks were read: nothing was opened, and the slot keeps its play.
        if (!result) return;
        const { runtime } = result;
        // The checkpoint slot now holds this session, fresh or resumed: its seed is the slot's live play, and the play the
        // slot held before can no longer be resumed.
        patternExampleMemory.openPlay(patternExampleSlot(guidedCheckpointContext({ pack, lesson, deps: deps.current })), runtime.state.session.seed);
        if (cancelled) return;
        onOpened?.(runtime);
        setOpened({ runtime, controller: new GuidedLessonController(runtime) });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [language, pack, lesson, data, accessMode, typing, openUnits, sittingSize, returnTarget.href, attempt, props.focusCheck, props.courseReady, onOpened]);

  if (failed) {
    return <PlayOrderFailed target={returnTarget} onRetry={() => setAttempt((value) => value + 1)} />;
  }
  if (!opened) {
    return (
      <div className="contents" data-play-order="loading">
        <LakelandSessionLoading text="Loading…" exit={<SessionExitControl target={returnTarget} variant="lakeland" />} />
      </div>
    );
  }

  const { runtime, controller } = opened;
  const item = controller.shown;
  if (!item && courseWaiting) {
    return (
      <div className="contents" data-play-order="loading">
        <LakelandSessionLoading text="Loading…" exit={<SessionExitControl target={returnTarget} variant="lakeland" />} />
      </div>
    );
  }
  if (!item && runtime.sittingEnd && runtime.sitting) {
    const { sitting } = runtime;
    const { session, rest } = runtime.state;
    const done = guidedSittingProgress(sitting, session);
    return (
      <PlayOrderSittingEnd
        completed={done.completed}
        total={done.total}
        set={setEnd(sitting, session, lesson, data, marks.current, language)}
        nextWords={(size) => nextSetCounts(rest ?? [], sitting, session, lesson, data, size)}
        language={language}
        moveFailed={moveFailed}
        exit={<SessionExitControl target={returnTarget} onBeforeExit={() => runtime.saveBeforeLeaving().then(() => undefined)} variant="lakeland" />}
        launch={{ count: props.pacingCount, source: props.pacingSource ?? "navigation" }}
        learnCount={learnCount}
        onContinue={(size) =>
          void runtime.nextSitting(size).then(
            () => {
              setMoveFailed(false);
              setOpened({ runtime, controller: new GuidedLessonController(runtime) });
            },
            () => setMoveFailed(true),
          )
        }
        onDone={() => void runtime.endVisit().then(() => window.location.assign(returnTarget.href), () => setMoveFailed(true))}
      />
    );
  }
  if (!item) {
    const { session } = runtime.state;
    const words = playOrderWords(session, data.cards);
    // The summary counts every card that left as known; only the ones the learner marked are.
    return <>{props.end({ ...playOrderSummary(session), known: knewCount(words, session.graduatedCards, marks.current) }, words)}</>;
  }
  const moved = (ok: boolean) => {
    setMoveFailed(!ok);
    setTurn((value) => value + 1);
    if (ok && controller.shown === null) props.onSetEnd?.();
  };
  return (
    <PlayOrderScreen
      {...props}
      lakeland={lakeland}
      item={item}
      session={runtime.state.session}
      sitting={runtime.sitting}
      moveFailed={moveFailed}
      onExit={() => runtime.saveBeforeLeaving().then(() => undefined)}
      onContinue={() => void controller.continue().then(moved)}
      checkedOption={runtime.state.checkedFeedback?.option}
      onCheckedFeedback={async (option) => moved(await controller.showCheckedFeedback(item.key, option))}
      onCheckedCardFinish={async () => moved(await controller.finishCheckedCard(item.key))}
      onAnswer={(correct) => void controller.answerCardStep(correct).then(moved)}
      onSkipCard={() => void controller.skipCard().then(moved)}
      onMarked={(cardId, mark) => {
        // A report stands, also when the move after it could not be saved and the word is then marked known.
        if (marks.current.get(cardId) !== "reported") marks.current.set(cardId, mark);
      }}
    />
  );
}

/** The lesson that could not be started: Try again, and the way back. */
export function PlayOrderFailed({ target, onRetry }: { target: SessionReturnTarget; onRetry: () => void }) {
  const { views } = useLakelandSteps();
  const retry = <StateButton tone="primary" onClick={onRetry}>Try again</StateButton>;
  if (views) {
    return (
      <div className="contents" data-play-order="failed">
        <views.SessionStateView
          page="error"
          exit={<SessionExitControl target={target} variant="lakeland" />}
          alert
          title="This lesson couldn't be started."
          actions={<>{retry}<StateLink tone="secondary" href={target.href}>{target.label}</StateLink></>}
        />
      </div>
    );
  }
  return (
    <main data-play-order="failed" className={`${styles.page} mx-auto flex w-full flex-1 flex-col gap-4 px-4 py-8`}>
      <p role="alert">This lesson couldn&apos;t be started.</p>
      {retry}
      <SessionExitControl target={target} />
    </main>
  );
}

export interface PlayOrderScreenProps extends Omit<PlayOrderLaunch, "pacingCount"> {
  lakeland: boolean;
  /** The step on the screen. */
  item: GuidedItem;
  session: GuidedRuntime["state"]["session"];
  /**
   * The sitting this step belongs to: the counter shows its items. A session without one (saved before
   * sittings) counts its stored queue's units, labelled items too.
   */
  sitting?: GuidedSitting | null;
  moveFailed: boolean;
  onExit: () => Promise<void>;
  onContinue: () => void;
  onAnswer: (correct: boolean) => void;
  onSkipCard: () => void;
  /** Why the card leaves, just before it does. */
  onMarked?: (cardId: string, mark: CardMark) => void;
  checkedOption?: number;
  onCheckedFeedback?: (option: number) => Promise<void>;
  onCheckedCardFinish?: () => Promise<void>;
  /** The example history for each P item; the app's own when left out (tests pass their own). */
  exampleMemory?: PatternExampleMemory;
}

/** One step of the play order in the Learn session's page. It holds no state of its own. */
export function PlayOrderScreen(props: PlayOrderScreenProps) {
  const { item } = props;
  if ("pointId" in item && (item.pointId === SV_TARGET || item.pointId === FI964)) {
    if (props.language !== props.pack.language || props.language !== (item.pointId === SV_TARGET ? "sv" : "fi")) {
      return <Fi964UnavailablePage pack={props.pack} block="unavailable" target={props.returnTarget} />;
    }
    return <CheckedScreen key={item.key} {...props} />;
  }
  return renderPlayOrderBody(props);
}

// Do not mount the example bank, feedback or answer controls until a fresh
// check has completed for this exact step, including on a resumed session.
// The launch data can't decide: a prerequisite can be an earlier node of this lesson.
function CheckedScreen(props: PlayOrderScreenProps) {
  const { pack, lesson, language } = props;
  const [access, setAccess] = useState<SvAccess | { block: Fi964Block | null; current(): boolean }>();
  useEffect(() => {
    let revision = 0;
    const read = () => {
      const id = ++revision;
      setAccess(undefined);
      const next = language === "sv" ? svAccess(pack)
        : (privateGuided() ? privateFiBlock(pack) : ordinaryFiBlock(pack)).then(block => ({ block, current: () => true }));
      void next.then(value => { if (id === revision) setAccess(value); });
    };
    read();
    const unsubscribe = subscribeDerivationRevision(read);
    window.addEventListener("focus", read);
    navigator.serviceWorker?.addEventListener("controllerchange", read);
    return () => {
      revision++;
      unsubscribe();
      window.removeEventListener("focus", read);
      navigator.serviceWorker?.removeEventListener("controllerchange", read);
    };
  }, [pack, lesson, language]);
  if (!access) {
    // The step's controls are gone while it waits, so the wait is a status, outside the busy page. The × is the cards'.
    return (
      <>
        <p role="status" className="sr-only">Loading…</p>
        <LakelandSessionLoading text="Loading…" exit={<SessionExitControl target={props.returnTarget} onBeforeExit={props.onExit} variant="lakeland" />} />
      </>
    );
  }
  const block = !access.current() || (language === "sv" && !boundLesson(pack, lesson, "target"))
    ? "unavailable" : access.block;
  // Ordinary Finnish play keeps the session's page around the refusal.
  if (block && language === "fi" && !privateGuided()) return renderPlayOrderBody(props, <Fi964Unavailable pack={pack} block={block} />);
  if (block) return <Fi964UnavailablePage pack={pack} block={block} target={props.returnTarget} />;
  return renderPlayOrderBody(props);
}

/**
 * Whether a queued step will ask the learner to type: a word card's typing step, or a P item's typed step that does not
 * play as a choice. A Pattern's line is the one on the screen, else the one drawn earlier; a Pattern whose line is not drawn
 * yet counts only when every line it could draw is typed. The screen's own line is not in the memory yet on its first showing.
 */
function willBeTyped(props: PlayOrderScreenProps, step: GuidedItem, onScreen?: { pointId: string; pair: GuidedItemPair }): boolean {
  const { language, pack, lesson, data, session } = props;
  if (step.kind === "card_step") return step.step === "typed" && data.cards.has(step.cardId);
  if (step.kind !== "production") return false;
  const resolved = resolveV2PatternStep(pack, lesson, step);
  const legacyOwner = legacyV1ProductionOwner(pack, lesson, step);
  if (resolved.kind === "flips-only" || resolved.kind === "unavailable" || legacyOwner === null) return false;
  const pItem = legacyOwner ?? resolved.owner ?? guidedItemOf(lesson, step.pointId);
  const memory = props.exampleMemory ?? patternExampleMemory;
  const shown = guidedActivePair(pItem, onScreen?.pointId === step.pointId ? onScreen.pair : memory.displayedPair(patternExampleKey(language, pItem.itemId), session.seed));
  return (shown ? [shown] : [pItem.firstExample, ...pItem.examples]).every((pair) => {
    const line = resolved.kind === "own-phrase" && pair.production ? { ...pair, production: undefined } : pair;
    return patternProductionOf(pItem, line)?.mode !== "choice" && patternTypingMember(pItem, data.cards, line) !== null;
  });
}

/** Typing turned off in a lesson that opened with it on: the lesson keeps its steps, and says so. */
function TypingOffFromNextLesson() {
  const { active } = useModalitySuspension(TYPING_MODALITY);
  if (!active) return null;
  return (
    <p data-play-order-typing-note="" className="text-xs font-semibold text-(--color-text-dim)">
      This lesson keeps its typing steps. Typing is off from your next lesson.
    </p>
  );
}

function renderPlayOrderBody(props: PlayOrderScreenProps, refusal?: ReactNode) {
  const { lesson, data, typing, returnTarget, lakeland, item, session } = props;
  // The counter: the sitting's items, or the stored queue's units of a session saved before sittings.
  const progress = guidedCounter(props.sitting, session);
  const unit = progress.label;
  const share = playOrderShare(props.sitting, session);
  const cardStep = item.kind === "card_step" ? item.step : item.kind === "new_word" ? "flip_fwd" : null;
  const cardSteps = item.kind === "new_word" ? (["flip_fwd"] as const) : session.cardSteps;

  let card: ReactNode = null;
  let meter: ReactNode = null;
  let seen: ReactNode = null;
  // FRAGMENT-TYPING: a production step that plays an authored choice is not a typing step.
  let choiceStep = false;
  // The Pattern line this screen shows or asks, for the same Pattern's queued typed step.
  let onScreen: { pointId: string; pair: GuidedItemPair } | undefined;
  const resolved = refusal ? null : resolveV2PatternStep(props.pack, lesson, item);
  const flipsOnly = resolved?.kind === "flips-only";
  // A typed step saved for a card that now ends after its example shows the example again.
  const patternStep = flipsOnly && item.kind === "production" ? "example" : playOrderPatternStep(item);
  const legacyOwner = refusal ? undefined : legacyV1ProductionOwner(props.pack, lesson, item);
  let unavailable = resolved?.kind === "unavailable" || legacyOwner === null;
  if (refusal) {
    card = refusal;
  } else if (item.kind === "checked_card") {
    const checked = lesson.checkedCards?.find((entry) => entry.itemId === item.cardId);
    if (checked && props.onCheckedCardFinish && props.onCheckedFeedback) {
      card = <CheckedCardStep key={item.key} card={checked} savedOption={props.checkedOption}
        saveFailed={props.moveFailed} onFeedback={props.onCheckedFeedback} onFinish={props.onCheckedCardFinish} />;
    }
  } else if (!unavailable && resolved && resolved.kind !== "unavailable" && patternStep && (item.kind === "fragment" || item.kind === "production")) {
    const pItem = legacyOwner ?? resolved.owner ?? guidedItemOf(lesson, item.pointId);
    // Only the committed example flip records the draw. Its active production belongs to that line.
    // An unmarked pack uses the item's separate fragment (v2: or its flips only; v1: or waits).
    const memory = props.exampleMemory ?? patternExampleMemory;
    const exampleKey = patternExampleKey(props.language, pItem.itemId);
    // The remembered line as the active pack has it (its production or none), whichever pack
    // revision drew it: a marker added or removed, or a pack read again on this page, never grades a stale answer.
    const displayed = patternStep === "typed" ? guidedActivePair(pItem, memory.displayedPair(exampleKey, session.seed)) : undefined;
    const drawn = patternStep === "fragment" || displayed
      ? null
      : playOrderExample({ language: props.language, lesson, item: pItem, session, learnedCards: data.learnedCards, memory });
    const pair = displayed ?? drawn?.pair;
    if (pair) onScreen = { pointId: item.pointId, pair };
    // Without a marker nothing signs a line's production, so none is ever graded.
    const selected = resolved.kind === "own-phrase" && pair?.production ? { ...pair, production: undefined } : pair;
    if (resolved.kind === "available" && patternStep !== "fragment" && !activePatternPair(pItem, selected)) {
      unavailable = true;
    }
    if (legacyOwner && props.pack.fragmentProduction && !selected?.production) unavailable = true;
    // Typing off: the same drawn line and blank as a choice. The draw, its record and the credit stay the line's own.
    const choice = !typing && !unavailable && patternStep === "typed" && selected ? typingOffChoice(props.pack, pItem.itemId, selected) : undefined;
    const played = choice && selected ? { ...selected, production: choice } : selected;
    const typingMember = !unavailable && patternStep === "typed" ? patternTypingMember(pItem, data.cards, played, props.language) : undefined;
    if (typingMember === null) unavailable = true;
    else if (!unavailable) {
      if (patternStep === "example" && drawn) {
        seen = <PatternExampleSeen key={`seen:${item.key}`} onSeen={() => memory.record(exampleKey, session.seed, drawn)} />;
      }
      choiceStep = patternStep === "typed" && patternProductionOf(pItem, played)?.mode === "choice";
      const sequence = flipsOnly ? PATTERN_FLIPS_STEP_SEQUENCE : PATTERN_STEP_SEQUENCE;
      meter = <GauntletSteps current={patternMeterStep(patternStep)} completed={sequence.slice(0, sequence.indexOf(patternMeterStep(patternStep)))} sequence={sequence} labels={choiceStep ? PATTERN_CHOICE_STEP_LABELS : PATTERN_STEP_LABELS} lakeland={lakeland} />;
      card = (
        <PatternCard
          key={item.key}
          item={pItem}
          step={patternStep}
          lesson={data.courseLesson}
          cards={data.cards}
          onContinue={props.onContinue}
          onTyped={props.onAnswer}
          affirmationIndex={session.played.length}
          example={played}
          typingMember={typingMember}
        />
      );
    }
  } else if (cardStep && (item.kind === "card_step" || item.kind === "new_word")) {
    const member = data.cards.get(item.cardId);
    if (member) {
      // A new-word screen (a second sense, or a session saved before the Learn steps) is the card's See it step and moves on.
      const resolve = item.kind === "new_word" ? props.onContinue : null;
      const leave = (mark: CardMark) => {
        props.onMarked?.(item.cardId, mark);
        (resolve ?? props.onSkipCard)();
      };
      meter = <GauntletSteps current={cardStep} completed={playOrderStepsDone(cardSteps, cardStep)} sequence={[...cardSteps]} lakeland={lakeland} />;
      card = (
        <GauntletCard
          key={item.key}
          member={member}
          lesson={data.courseLesson}
          step={{ termIndex: 0, kind: cardStep }}
          mcPool={data.mcPool}
          misses={session.cardMisses[item.cardId] ?? 0}
          onResolved={() => undefined}
          onKnown={() => leave("known")}
          onReported={() => leave("reported")}
          commitResolution={async ({ correct }) => (resolve ? resolve() : props.onAnswer(correct))}
          stepSequence={[...cardSteps]}
          affirmationIndex={session.played.length}
        />
      );
    }
  }

  if (unavailable) card = <PatternUnavailable />;
  const typedNow = !refusal && !unavailable && card !== null && (cardStep === "typed" || (patternStep === "typed" && !choiceStep));
  const typingToCome = typing && (typedNow || session.queue.some((step) => step.key !== item.key && willBeTyped(props, step, onScreen)));
  return (
    <main
      data-play-order={lesson.foundationsLessonId}
      data-play-order-step={item.kind}
      className={lakeland ? lakelandStyles.page : `${styles.page} ${styles.activePage} mx-auto flex w-full flex-1 flex-col gap-4 px-4 py-6`}
    >
      <header className={`${styles.studyHeader} flex flex-col gap-3`}>
        <SessionStageBar
          lakeland={lakeland}
          exit={<SessionExitControl target={returnTarget} onBeforeExit={props.onExit} variant={lakeland ? "lakeland" : "bar"} />}
          progress={
            lakeland ? (
              <SittingTrail completed={progress.completed} total={progress.total} share={share} within={playOrderWithin(props.sitting, session)} />
            ) : (
              <SessionProgressBar completed={progress.completed} total={progress.total} variant="bar" partial={share * progress.total - progress.completed} unit={unit} />
            )
          }
          menu={<><PaceMenuItem /><ModalitySuspensionControl compact /><ReportAppProblemMenuItem /><SessionSettingsMenuItem onBeforeLeave={props.onExit} /></>}
        />
        {item.kind === "production" && !flipsOnly && !refusal && !unavailable && !typing && !choiceStep && (
          <p data-play-order-typing-note="" className="text-xs font-semibold text-(--color-text-dim)">
            This lesson keeps its typing step.
          </p>
        )}
        {typingToCome && <TypingOffFromNextLesson />}
        {props.moveFailed && (
          <p role="alert" data-play-order-move-failed="" className="text-sm font-bold text-(--color-grade-again)">
            That couldn&apos;t be saved. Try again.
          </p>
        )}
      </header>
      {meter}
      {card}
      {seen}
    </main>
  );
}

/**
 * The end of a sitting with a new item left: what was learned in it, how far the lesson is, and two
 * actions. Continue says what comes next: new words, grammar, or both. It plans the
 * next sitting in place, its N resolved when it is clicked (the launch count if set, else the Learn count
 * read then); Done closes the visit (`GuidedRuntime.endVisit`) and takes the session's return target.
 */
export function PlayOrderSittingEnd(props: {
  completed: number;
  total: number;
  set: SetEnd;
  /** The words and grammar of a next set of this size; null when that can't be said (`nextSetCounts`). */
  nextWords: (size: number) => SetCounts | null;
  language: LanguageCode;
  moveFailed: boolean;
  /** The × of the cards before it. */
  exit?: ReactNode;
  launch: GuidedSittingLaunch;
  /** The Learn count as the page read it, for the button's words; the click reads it again. */
  learnCount: unknown;
  /** Reads the stored Learn count at the click; tests pass their own. */
  readLearnCount?: () => unknown;
  onContinue: (size: number) => void;
  onDone: () => void;
}) {
  const readLearnCount = props.readLearnCount ?? getStoredLearnCount;
  const next = props.nextWords(guidedContinueSize(props.launch, props.learnCount));
  const onContinue = () => props.onContinue(guidedContinueSize(props.launch, readLearnCount()));
  return (
    <SittingEndScreen
      completed={props.completed}
      total={props.total}
      set={props.set}
      language={props.language}
      moveFailed={props.moveFailed}
      exit={props.exit}
      onConfirm={onContinue}
    >
      <StateButton tone="primary" data-play-order-continue="" aria-keyshortcuts="Enter Space" onClick={onContinue}>
        {next === null ? "Continue" : learnSetLabel(next)}
      </StateButton>
      <StateButton tone="secondary" data-play-order-done="" onClick={props.onDone}>
        Done
      </StateButton>
    </SittingEndScreen>
  );
}

/** The sitting's end as a small lesson's end (`SetEndView`); the plain page while the views are not here. */
function SittingEndScreen({ completed, total, set, language, moveFailed, exit, onConfirm, children }: {
  completed: number;
  total: number;
  set: SetEnd;
  language: LanguageCode;
  moveFailed: boolean;
  exit?: ReactNode;
  onConfirm: () => void;
  /** The two actions. */
  children: ReactNode;
}) {
  const { views } = useLakelandSteps();
  const heading = useRef<HTMLHeadingElement>(null);
  const confirm = useRef(onConfirm);
  useEffect(() => { confirm.current = onConfirm; });
  const drawn = views !== null;
  useEffect(() => {
    if (!drawn) return;
    // The focused heading is what announces the line, once: no live region beside it.
    heading.current?.focus({ preventScroll: true });
    // Enter and Space continue, as on the cards. The press that ended the last card does
    // not: held, it repeats (cardShortcutShouldIgnore); pressed twice, it falls in the guard.
    const shownAt = Date.now();
    const onKey = (event: KeyboardEvent) => {
      if (cardShortcutShouldIgnore(event) || !isConfirmKey(event)) return;
      event.preventDefault();
      if (withinMarkGuard(shownAt, Date.now())) return;
      confirm.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawn]);
  const alertLine = moveFailed ? "That couldn't be saved. Try again." : null;
  if (views) {
    return (
      <div className="contents" data-play-order-sitting-end={`${completed}/${total}`}>
        <views.SetEndView
          exit={exit}
          progress={<SittingTrail completed={completed} total={total} share={total > 0 ? completed / total : 0} />}
          set={set}
          language={language}
          titleRef={heading}
          alertLine={alertLine}
          actions={children}
        />
      </div>
    );
  }
  return (
    <main data-play-order-sitting-end={`${completed}/${total}`} className="mx-auto flex w-full flex-1 flex-col gap-4 px-4 py-8">
      <p role="status">{`${set.heading}. ${completed} of ${total} done.`}</p>
      {alertLine && <p role="alert" className="text-sm font-bold text-(--color-grade-again)">{alertLine}</p>}
      {children}
    </main>
  );
}

/**
 * Records that an example card is on the screen: its effect runs when the view commits (never during a render that is
 * thrown away, and never on the server). Only the first commit of a play affects later draws.
 */
export function PatternExampleSeen({ onSeen }: { onSeen: () => void }) {
  useEffect(() => {
    onSeen();
  }, [onSeen]);
  return null;
}
