"use client";

/**
 * A lesson's play order in the Learn session. One lesson player: the Learn session's page, stage bar, progress, step meter and
 * cards. A Foundations lesson's first play runs its fixed play order: its word cards, each with the Learn session's
 * five steps (`GauntletCard`), and its Pattern cards and phrases in their slots (`PatternCard`).
 *
 * The queue, its saved place and its records are the Guided runtime's (guidedRuntime.ts), unchanged: a word card
 * writes the Learn session's review event when it passes its last step, a Pattern writes `grammar_point_met` when its
 * fragment card is left and `grammar_point_learned` on a right typed step, a phrase writes its card's review event.
 * "I already know this word" and a report are the card's own records; the card then leaves the session.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { getStoredLearnCount, type LanguageCode } from "@/lib/content";
import { GuidedLessonController } from "@/lib/guidedLessonController";
import type { GuidedLessonData } from "@/lib/guidedLessonData";
import { guidedActivePair, type GuidedLesson, type GuidedPack } from "@/lib/guidedPack";
import { defaultGuidedRuntimeDeps, guidedCheckpointContext, openGuidedRuntime, type GuidedRuntime, type GuidedRuntimeDeps } from "@/lib/guidedRuntime";
import { guidedItemOf } from "@/lib/guidedSequence";
import { GUIDED_ITEMS, guidedContinueSize, guidedCounter, guidedSittingProgress, guidedSittingSize, type GuidedSitting, type GuidedSittingLaunch } from "@/lib/guidedSitting";
import { patternExampleKey, patternExampleMemory, patternExampleSlot, playOrderExample, type PatternExampleMemory } from "@/lib/patternExamplePool";
import type { GuidedAccessMode, GuidedItem } from "@/lib/guidedSession";
import { playOrderOpenUnits, playOrderPatternStep, playOrderStepsDone, playOrderSummary } from "@/lib/playOrderSession";
import type { ParsedSessionNavigation, SessionReturnTarget } from "@/lib/sessionNavigation";
import { getStoredImmediateReviewEnabled } from "@/lib/studyPreferences";
import { ulid } from "@/lib/ulid";
import { useNextBuild } from "@/hooks/useNextBuild";
import { GauntletCard, GauntletSteps } from "./GauntletCard";
import { LessonMiniTrail, type MiniTrailUnit } from "./LakelandLessonHeader";
import { ModalitySuspensionControl } from "./ModalitySuspensionControl";
import { PaceMenuItem } from "./PaceMenuItem";
import { ReportAppProblemMenuItem } from "./ReportProblem";
import { PATTERN_CHOICE_STEP_LABELS, PATTERN_STEP_LABELS, PATTERN_STEP_SEQUENCE, PatternCard, patternMeterStep, patternProductionOf } from "./PatternCard";
import { SessionExitControl } from "./SessionExitControl";
import { SessionProgressBar } from "./SessionProgressBar";
import { SessionSettingsMenuItem } from "./SessionSettingsMenuItem";
import { SessionStageBar } from "./SessionStageBar";
import styles from "./ForestStudy.module.css";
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
  /** Where pacingCount came from: the count or navigation.count; navigation when left out. */
  pacingSource?: GuidedSittingLaunch["source"];
  /** The page's own lesson id. */
  pageId: string;
}

export interface PlayOrderSessionProps extends PlayOrderLaunch {
  /** The Learn session's end screen, with the session's figures. */
  end: (summary: { graduated: number; known: number; total: number }) => ReactNode;
  /** Tests pass their own stores. */
  deps?: GuidedRuntimeDeps;
}

/** A play order counts items: "item" for one, "items" otherwise, visible and in the accessible text. */
export const SITTING_ITEMS: MiniTrailUnit = GUIDED_ITEMS;

export function PlayOrderSession(props: PlayOrderSessionProps) {
  const { pack, lesson, data, accessMode, typing, returnTarget } = props;
  const lakeland = useNextBuild();
  const [opened, setOpened] = useState<{ runtime: GuidedRuntime; controller: GuidedLessonController } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [, setTurn] = useState(0);
  const [moveFailed, setMoveFailed] = useState(false);
  const deps = useRef(props.deps ?? defaultGuidedRuntimeDeps({ immediateReviewEnabled: getStoredImmediateReviewEnabled() }));
  // The Learn session's pacing: as many units open at once as the launch's word count, as the Learn session takes it.
  const openUnits = playOrderOpenUnits(props.pacingCount);
  // The Learn sitting: at most N new items, N the launch's count, else the stored Learn count, else 5.
  const sittingSize = guidedSittingSize(props.pacingCount, getStoredLearnCount());

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    // Learn zero: no sitting, no checkpoint, no counter; the session's return target at once.
    if (sittingSize === 0) {
      window.location.assign(returnTarget.href);
      return;
    }
    void openGuidedRuntime({
      pack,
      lesson,
      learnedCards: data.learnedCards,
      metPoints: data.metPoints,
      learnedPoints: data.learnedPoints,
      accessMode,
      typingEnabled: typing,
      seed: ulid(),
      openUnits,
      sittingSize,
      deps: deps.current,
    })
      .then(({ runtime }) => {
        // The checkpoint slot now holds this session, fresh or resumed: its seed is the slot's live play, and the play the
        // slot held before can no longer be resumed.
        patternExampleMemory.openPlay(patternExampleSlot(guidedCheckpointContext({ pack, lesson, deps: deps.current })), runtime.state.session.seed);
        if (!cancelled) setOpened({ runtime, controller: new GuidedLessonController(runtime) });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [pack, lesson, data, accessMode, typing, openUnits, sittingSize, returnTarget.href, attempt]);

  if (failed) {
    return (
      <main data-play-order="failed" className={`${styles.page} mx-auto flex w-full flex-1 flex-col gap-4 px-4 py-8`}>
        <p role="alert">This lesson couldn&apos;t be started.</p>
        <button type="button" className="min-h-[44px] self-start font-extrabold underline" onClick={() => setAttempt((value) => value + 1)}>
          Try again
        </button>
        <SessionExitControl target={returnTarget} />
      </main>
    );
  }
  if (!opened) return <p data-play-order="loading" className="p-8 text-sm text-(--color-text-dim)">Loading…</p>;

  const { runtime, controller } = opened;
  const item = controller.shown;
  if (!item && runtime.sittingEnd && runtime.sitting) {
    const done = guidedSittingProgress(runtime.sitting, runtime.state.session);
    return (
      <PlayOrderSittingEnd
        completed={done.completed}
        total={done.total}
        moveFailed={moveFailed}
        launch={{ count: props.pacingCount, source: props.pacingSource ?? "navigation" }}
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
  if (!item) return <>{props.end(playOrderSummary(runtime.state.session))}</>;
  const moved = (ok: boolean) => {
    setMoveFailed(!ok);
    setTurn((value) => value + 1);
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
      onAnswer={(correct) => void controller.answerCardStep(correct).then(moved)}
      onSkipCard={() => void controller.skipCard().then(moved)}
    />
  );
}

export interface PlayOrderScreenProps extends Omit<PlayOrderLaunch, "pacingCount"> {
  lakeland: boolean;
  /** The step on the screen. */
  item: GuidedItem;
  session: GuidedRuntime["state"]["session"];
  /**
   * The sitting this step belongs to: the counter shows its items. A session without one (saved before
   * sittings, R6) counts its stored queue's units, labelled items too (R4.6).
   */
  sitting?: GuidedSitting | null;
  moveFailed: boolean;
  onExit: () => Promise<void>;
  onContinue: () => void;
  onAnswer: (correct: boolean) => void;
  onSkipCard: () => void;
  /** The example history for each P item; the app's own when left out (tests pass their own). */
  exampleMemory?: PatternExampleMemory;
}

/** One step of the play order in the Learn session's page. It holds no state of its own. */
export function PlayOrderScreen(props: PlayOrderScreenProps) {
  const { lesson, data, typing, returnTarget, lakeland, item, session } = props;
  // The counter: the sitting's items, or the stored queue's units of a session saved before sittings.
  const progress = guidedCounter(props.sitting, session);
  const unit = progress.label;
  const patternStep = playOrderPatternStep(item);
  const cardStep = item.kind === "card_step" ? item.step : item.kind === "new_word" ? "flip_fwd" : null;
  const cardSteps = item.kind === "new_word" ? (["flip_fwd"] as const) : session.cardSteps;

  let card: ReactNode = null;
  let meter: ReactNode = null;
  let seen: ReactNode = null;
  // FRAGMENT-TYPING: a production step that plays an authored choice is not a typing step.
  let choiceStep = false;
  if (patternStep && (item.kind === "fragment" || item.kind === "production")) {
    const pItem = guidedItemOf(lesson, item.pointId);
    // The line of this play: drawn from the item's pool among the lines whose words the learner
    // has met; the example card shows it and the typed step asks for it. It is recorded once the example card is on the
    // screen (a committed view, `PatternExampleSeen`), never while drawing.
    const memory = props.exampleMemory ?? patternExampleMemory;
    const exampleKey = patternExampleKey(props.language, pItem.itemId);
    // FRAGMENT-TYPING (R2-01): the remembered line as the active pack has it (its production or none), whichever pack
    // revision drew it: a marker added or removed, or a pack read again on this page, never grades a stale answer.
    const displayed = patternStep === "typed" ? guidedActivePair(pItem, memory.displayedPair(exampleKey, session.seed)) : undefined;
    const drawn = patternStep === "fragment" || displayed
      ? null
      : playOrderExample({ language: props.language, lesson, item: pItem, session, learnedCards: data.learnedCards, memory });
    if (patternStep === "example" && drawn) {
      seen = <PatternExampleSeen key={`seen:${item.key}`} onSeen={() => memory.record(exampleKey, session.seed, drawn)} />;
    }
    choiceStep = patternStep === "typed" && patternProductionOf(pItem, displayed ?? drawn?.pair)?.mode === "choice";
    meter = <GauntletSteps current={patternMeterStep(patternStep)} completed={PATTERN_STEP_SEQUENCE.slice(0, PATTERN_STEP_SEQUENCE.indexOf(patternMeterStep(patternStep)))} sequence={PATTERN_STEP_SEQUENCE} labels={choiceStep ? PATTERN_CHOICE_STEP_LABELS : PATTERN_STEP_LABELS} lakeland={lakeland} />;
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
        example={displayed ?? drawn?.pair}
      />
    );
  } else if (cardStep && (item.kind === "card_step" || item.kind === "new_word")) {
    const member = data.cards.get(item.cardId);
    if (member) {
      // A new-word screen (a second sense, or a session saved before the Learn steps) is the card's See it step and moves on.
      const resolve = item.kind === "new_word" ? props.onContinue : null;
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
          onKnown={resolve ?? props.onSkipCard}
          onReported={resolve ?? props.onSkipCard}
          commitResolution={async ({ correct }) => (resolve ? resolve() : props.onAnswer(correct))}
          stepSequence={[...cardSteps]}
          affirmationIndex={session.played.length}
        />
      );
    }
  }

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
              <LessonMiniTrail completed={progress.completed} total={progress.total} unit={unit} />
            ) : (
              <SessionProgressBar completed={progress.completed} total={progress.total} variant="bar" partial={progress.partial} unit={unit} />
            )
          }
          menu={<><PaceMenuItem /><ModalitySuspensionControl compact /><ReportAppProblemMenuItem /><SessionSettingsMenuItem onBeforeLeave={props.onExit} /></>}
        />
        {item.kind === "production" && !typing && !choiceStep && (
          <p data-play-order-typing-note="" className="text-xs font-semibold text-(--color-text-dim)">
            This lesson keeps its typing step.
          </p>
        )}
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
 * The end of a sitting with a new item left: the sitting's figures and two actions. Continue plans the
 * next sitting in place, its N resolved when it is clicked; Done closes the visit (`GuidedRuntime.endVisit`) and takes the session's return target.
 */
export function PlayOrderSittingEnd(props: {
  completed: number;
  total: number;
  moveFailed: boolean;
  launch: GuidedSittingLaunch;
  /** Reads the stored Learn count at the click; tests pass their own. */
  readLearnCount?: () => unknown;
  onContinue: (size: number) => void;
  onDone: () => void;
}) {
  const readLearnCount = props.readLearnCount ?? getStoredLearnCount;
  const unit = props.total === 1 ? SITTING_ITEMS.one : SITTING_ITEMS.other;
  // TODO(copy): the summary line and the two action labels; the figures, "item"/"items" and the two actions are pinned.
  return (
    <main data-play-order-sitting-end={`${props.completed}/${props.total}`} className="mx-auto flex w-full flex-1 flex-col gap-4 px-4 py-8">
      <p role="status">{`${props.completed} of ${props.total} ${unit} done`}</p>
      {props.moveFailed && (
        // TODO(copy): the lesson view's line for a move that could not be saved.
        <p role="alert" className="text-sm font-bold text-(--color-grade-again)">
          That couldn&apos;t be saved. Try again.
        </p>
      )}
      <button type="button" data-play-order-continue="" className="min-h-[44px] self-start font-extrabold underline" onClick={() => props.onContinue(guidedContinueSize(props.launch, readLearnCount()))}>
        Continue with the next items
      </button>
      <button type="button" data-play-order-done="" className="min-h-[44px] self-start font-extrabold underline" onClick={props.onDone}>
        Done
      </button>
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
