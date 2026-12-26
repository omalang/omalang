"use client";

/**
 * Shared grammar session shell. It owns progress, resume state, submission,
 * feedback, explanation links, immutable attempt evidence and the single
 * scheduling commit for a completed concept batch. Renderers return outcomes;
 * they never append events or call a scheduler.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  gradeGrammarExercise,
  explanationLinkFor,
  resolveRatingOverride,
  type GrammarExerciseInstance,
  type GrammarResponse,
} from "../lib/grammarExercises";
import {
  deriveBatchRating,
  MINIMUM_SCHEDULABLE_BATCH,
  type GrammarRating,
} from "../lib/grammarContracts";
import { boundedResponseMs } from "../lib/responseTime";
import { GrammarExerciseView, type GrammarOption } from "./GrammarExerciseView";
import { InlineMarkdown } from "./GrammarInlineMarkdown";
import type { GrammarCatalog, GrammarLessonIntro, GrammarSentence } from "../lib/grammarCatalog";
import {
  biteBoundaryAt,
  biteExplanationInPlace,
  biteNewWordAfter,
  biteNewWordsFor,
  biteResume,
  biteSummary,
  type GrammarBiteBoundary,
  type GrammarBitePlan,
} from "../lib/grammarBite";
import {
  biteRound,
  biteRun,
  biteRunTier,
  biteSecondChances,
  RUN_SHOWN_FROM,
} from "../lib/grammarBiteRun";
import type { GrammarSurfaceLink } from "../lib/grammarExercises";
import { GrammarSentenceText } from "./GrammarCardText";
import { GrammarCardPreviewProvider } from "./GrammarCardPreview";
import { GrammarNewWordScreen } from "./GrammarNewWordScreen";
import { useSendOnLeave } from "../lib/useSendOnLeave";
import type { LanguageCode } from "../lib/content";
import type { SessionReturnTarget } from "../lib/sessionNavigation";
import { SessionExitControl } from "./SessionExitControl";
import { SessionStageBar } from "./SessionStageBar";
import { LessonMiniTrail } from "./LakelandLessonHeader";
import { ReportFlagButton } from "./ReportProblem";
import { useNextBuild } from "../hooks/useNextBuild";
import { curlyQuotes } from "../lib/curlyQuotes";
import { guidedCueView } from "../lib/guidedItems";
import { getQuickReviewActive } from "@/lib/reviewTiming";
import { closingRoundPauseMs, grammarAnswerPauseMs, newTextPauseMs } from "@/lib/studyPace";
import { useStudyPace } from "@/hooks/useStudyPace";
import { useReadingPause } from "@/hooks/useReadingPause";
import { useTrackInputModality } from "@/hooks/useTrackInputModality";
import { biteSignalFor, playBiteSignal } from "../lib/biteSignals";
import { testOutMissed, testOutOffered, testOutPassed, withTestedOut } from "../lib/grammarTestOut";
import lk from "./LakelandGrammar.module.css";

/** The check-mark disc beside "Nice!" (tokens-v4 §1.2), next build only. */
function CheckDisc() {
  return (
    <svg className={lk.checkDisc} data-mark="right" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect width="24" height="24" rx="12" />
      <path d="M7.5 12.3l3 3 6-6.3" />
    </svg>
  );
}

/** What the small trail counts. */
const EXERCISES = { one: "exercise", other: "exercises" };

/** "1 part", "4 parts". */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

const GRAMMAR_SESSION_EXIT_STATUS = "If you leave now, this set starts again.";
const GRAMMAR_LESSON_EXIT_STATUS = "If you leave now, this lesson starts again.";
/** A lesson that saves as it goes. */
const GRAMMAR_SAVED_LESSON_EXIT_STATUS = "Your answers save as you go.";
/** A test-out stores nothing before it is passed. */
const GRAMMAR_TEST_OUT_EXIT_STATUS = "Nothing is saved until every answer is right.";

export interface GrammarAttemptEvidence {
  exerciseInstanceId: string;
  sentenceId: string;
  sentenceRevisionId: string;
  conceptIds: string[];
  facetIds: string[];
  firstAttempt: boolean;
  assisted: boolean;
  explanationOpened: boolean;
  hintUsed: boolean;
  revealed: boolean;
  retryCount: number;
  responseMs: number;
  production: boolean;
  outcome: "correct" | "incorrect" | "revealed";
}

export interface GrammarBatchCompletion {
  batchId: string;
  conceptId: string;
  schedulable: boolean;
  derived: GrammarRating | null;
  learner: GrammarRating | null;
  applied: GrammarRating | null;
  source: "derived" | "learner" | null;
  override: boolean;
  facetsCovered: string[];
  productionMet: boolean;
  evidence: GrammarAttemptEvidence[];
}

export interface ShellCompletionStats {
  derived: GrammarRating | null;
  schedulable: boolean;
  correctFirstAttempt: number;
  assistedCount: number;
  facetsCovered: string[];
  productionMet: boolean;
}

/** Whether a due set of this many answers plans the next review. The set's start and its end ask this same question. */
export function plansReview(itemCount: number): boolean {
  return itemCount >= MINIMUM_SCHEDULABLE_BATCH;
}

export function deriveShellCompletion(
  evidence: readonly GrammarAttemptEvidence[],
  requiredFacets: readonly string[],
  productionRequired: boolean
): ShellCompletionStats {
  const itemCount = evidence.length;
  const schedulable = plansReview(itemCount);
  // Coverage is first-pass evidence: a facet counts as covered only
  // when an item testing it was right at its first attempt. A second chance is
  // extra practice and adds no facet, so it cannot satisfy a prerequisite.
  const facetsCovered = [
    ...new Set(evidence.filter((item) => item.firstAttempt && item.outcome === "correct").flatMap((item) => item.facetIds)),
  ].sort();
  // "A required facet has no unassisted success" is judged on the
  // facets this batch tested. A review batch holds six items and a topic can
  // have more facets than that, so a facet the batch never asked about is no
  // evidence of a miss. Easy still needs every required facet covered.
  const testedFacets = new Set(evidence.flatMap((item) => item.facetIds));
  const unassistedFacets = new Set(
    evidence
      .filter((item) => item.firstAttempt && item.outcome === "correct" && !item.assisted && !item.explanationOpened && !item.hintUsed && !item.revealed)
      .flatMap((item) => item.facetIds)
  );
  const correctFirstAttempt = evidence.filter(
    (item) => item.firstAttempt && item.outcome === "correct" && !item.assisted && !item.explanationOpened && !item.hintUsed && !item.revealed
  ).length;
  const assistedCount = evidence.filter(
    (item) => item.assisted || item.explanationOpened || item.hintUsed || item.revealed
  ).length;
  const productionMet = productionRequired
    ? evidence.filter((item) => item.production && item.firstAttempt && item.outcome === "correct" && !item.assisted).length >= 2
    : true;
  if (!schedulable) {
    return { derived: null, schedulable, correctFirstAttempt, assistedCount, facetsCovered, productionMet };
  }
  const derived = deriveBatchRating({
    itemCount,
    correctFirstAttempt,
    requiredFacetsCovered: requiredFacets.every((facet) => facetsCovered.includes(facet)),
    requiredFacetUnassistedSuccess: requiredFacets
      .filter((facet) => testedFacets.has(facet))
      .every((facet) => unassistedFacets.has(facet)),
    anyAssistance: assistedCount > 0,
    productionMet,
  });
  return { derived, schedulable, correctFirstAttempt, assistedCount, facetsCovered, productionMet };
}

export function completionPayload(input: {
  batchId: string;
  conceptId: string;
  evidence: readonly GrammarAttemptEvidence[];
  requiredFacets: readonly string[];
  productionRequired: boolean;
  learner: GrammarRating | null;
}): GrammarBatchCompletion {
  const stats = deriveShellCompletion(input.evidence, input.requiredFacets, input.productionRequired);
  if (!stats.schedulable || !stats.derived) {
    return {
      batchId: input.batchId,
      conceptId: input.conceptId,
      schedulable: false,
      derived: null,
      learner: input.learner,
      applied: null,
      source: null,
      override: false,
      facetsCovered: stats.facetsCovered,
      productionMet: stats.productionMet,
      evidence: [...input.evidence],
    };
  }
  const resolved = resolveRatingOverride({ derived: stats.derived, learner: input.learner });
  return {
    batchId: input.batchId,
    conceptId: input.conceptId,
    schedulable: true,
    derived: stats.derived,
    learner: input.learner,
    applied: resolved.applied,
    source: resolved.source,
    override: resolved.override,
    facetsCovered: stats.facetsCovered,
    productionMet: stats.productionMet,
    evidence: [...input.evidence],
  };
}

/**
 * A word lookup counts as help only while an exercise is on screen and not yet
 * answered. A lookup on the explanation screen, after the answer or at the end
 * leaves the next exercise unassisted.
 */
export function lookupAssists(shell: {
  introOpen: boolean;
  intro: GrammarLessonIntro | null;
  finished: boolean;
  answered: boolean;
}): boolean {
  const explanationOnScreen = shell.introOpen && shell.intro !== null;
  return !explanationOnScreen && !shell.finished && !shell.answered;
}

/** Pure evidence builder shared by the shell and its tests. */
export function buildAttemptEvidence(
  instance: GrammarExerciseInstance,
  input: {
    correct: boolean;
    firstAttempt: boolean;
    assisted: boolean;
    explanationOpened: boolean;
    revealed: boolean;
    retryCount: number;
    responseMs: number;
  }
): GrammarAttemptEvidence {
  return {
    exerciseInstanceId: instance.exerciseInstanceId,
    sentenceId: instance.sentenceId,
    sentenceRevisionId: instance.sentenceRevisionId,
    conceptIds: instance.tested.map((entry) => entry.conceptId),
    facetIds: instance.tested.map((entry) => entry.facetId),
    firstAttempt: input.firstAttempt,
    assisted: input.assisted,
    explanationOpened: input.explanationOpened,
    hintUsed: false,
    revealed: input.revealed,
    retryCount: input.retryCount,
    responseMs: boundedResponseMs(input.responseMs),
    production:
      instance.capability === "constrained_transformation" ||
      instance.capability === "word_order" ||
      instance.capability === "linked_blanks",
    outcome: input.correct ? "correct" : input.revealed ? "revealed" : "incorrect",
  };
}

export interface GrammarSessionShellProps {
  language: string;
  batchId: string;
  conceptId: string;
  items: readonly GrammarExerciseInstance[];
  requiredFacets: readonly string[];
  productionRequired?: boolean;
  currentIndex?: number;
  evidence?: readonly GrammarAttemptEvidence[];
  /** Show the explanation before the exercises. */
  intro?: GrammarLessonIntro | null;
  /**
   * Teaching pages keyed by item position: a page shows before
   * the item at that position, or supplies the content of the bite's chunk page.
   */
  stepPages?: Readonly<Record<number, GrammarLessonIntro>>;
  /**
   * The bite flow: a concept page opens every chunk, the
   * closing round has its own opening, a restored lesson reopens on the page of
   * the chunk it stopped in, every card can open its explanation in place, and
   * the end screen gives the lesson's figures. It replaces `intro`.
   */
  bite?: GrammarBitePlan | null;
  /** Stable within one attempt; a new presentation gets a fresh option order. */
  presentationSeed?: string;
  /** Optional UI-only catalog metadata for authored prose and card lookup. */
  catalog?: GrammarCatalog;
  /** Whether finishing this route will apply a learner rating to scheduling. */
  ratingApplies?: boolean;
  sentenceFor?: (sentenceId: string) => GrammarSentence | undefined;
  optionsFor?: (instance: GrammarExerciseInstance) => readonly GrammarOption[];
  /** Records each attempt. Not called when `progress` saves the session. */
  onRecord?: (evidence: GrammarAttemptEvidence) => Promise<void> | void;
  /** The end screen's Finish. Not called when `progress` saves the session. */
  onComplete?: (completion: GrammarBatchCompletion) => Promise<void> | void;
  onExitHref?: string;
  /**
   * Save as the learner goes (lessons): after every answer (or shown
   * answer) the shell hands `save` everything done so far, and `save` also
   * records completion once every item is done. It must be idempotent; a
   * failure shows "Not saved yet" with Retry. The end screen's button then
   * leaves through `onDone`.
   */
  progress?: {
    /** `testedOut` marks a passed test-out for the completion writer; set only while lib/grammarTestOut's TESTED_OUT_FLAG is on. */
    save: (state: { answered: number; evidence: readonly GrammarAttemptEvidence[]; testedOut?: true }) => Promise<void>;
    /** Items already done in a restored session (the evidence prop holds their answers). */
    answered?: number;
    /** A restored session whose saved state is complete (its completion too, when every item is done). */
    saved?: boolean;
    onDone: () => void;
  };
}

type LookupEventRef = { current: () => void };

function GrammarFeedback({
  feedback,
  onContinue,
  unsavedNotice,
  testOut,
  instance,
  language,
  nextBuild,
  ready,
  panelRef,
  bite,
}: {
  feedback: { correct: boolean; correction?: string; saveFailed?: boolean };
  onContinue: () => void;
  unsavedNotice: ReactNode;
  testOut: boolean;
  instance: GrammarExerciseInstance;
  language: string;
  nextBuild: boolean;
  ready: boolean;
  panelRef?: React.RefObject<HTMLDivElement | null>;
  bite?: boolean;
}) {
  const pace = useStudyPace();
  const correction = feedback.correction ?? "";
  const newText = feedback.correct
    ? "Correct."
    : ["Not quite", correction, testOut ? "The lesson starts again from Part 1." : ""].filter(Boolean).join(" ");
  const ms = feedback.correct
    ? grammarAnswerPauseMs(pace, "correct")
    : grammarAnswerPauseMs(pace, "wrong", { correctText: correction });
  const pause = useReadingPause({
    ms,
    ready,
    onAdvance: onContinue,
    text: newText,
  });
  return (
    <div ref={panelRef} {...pause.attrs} data-grammar-dock="" aria-live="polite" className={nextBuild ? lk.feedback : "flex flex-col gap-2 rounded-2xl border border-(--color-border) px-4 py-3"}>
      <p className={nextBuild ? lk.verdict : "font-extrabold"}>
        {nextBuild && feedback.correct ? <CheckDisc /> : null}
        {feedback.correct ? (bite ? "Correct." : "Correct.") : "Not quite"}
      </p>
      {!feedback.correct && feedback.correction && (
        <p className={nextBuild ? lk.correction : "text-sm text-(--color-text-dim)"}>
          <InlineMarkdown text={feedback.correction} links={instance.feedback.links} language={language} />
        </p>
      )}
      {testOut && !feedback.correct && (
        <p data-test-out-ended="" className={nextBuild ? lk.correction : "text-sm text-(--color-text-dim)"}>
          The lesson starts again from Part 1.
        </p>
      )}
      {feedback.saveFailed && (
        <p role="alert" className={nextBuild ? lk.alert : "text-xs font-bold text-(--color-grade-again)"}>
          This attempt couldn’t be saved locally.
        </p>
      )}
      {unsavedNotice}
      <button
        ref={pause.continueRef}
        type="button"
        onClick={() => pause.resolve()}
        data-look-action="main"
        className={nextBuild ? lk.primary : "min-h-[44px] self-start rounded-2xl bg-(--color-surface-raised) px-4 text-sm font-extrabold"}
      >
        Continue
      </button>
    </div>
  );
}

function ExplanationPage({
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  exit,
  bite,
  label,
  title,
  screens,
  links,
  examples,
  first,
  exitNote,
  nextBuild,
  stageBarNode,
  unsavedNotice,
  language,
  catalog,
  pageHeadingRef,
  autoKind,
  autoText,
}: {
  actionLabel: string;
  onAction: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  exit: boolean;
  bite?: string;
  label: string;
  title: string;
  screens: readonly string[];
  links?: readonly GrammarSurfaceLink[];
  examples: readonly GrammarSentence[];
  first: boolean;
  exitNote: string;
  nextBuild: boolean;
  stageBarNode: ReactNode;
  unsavedNotice: ReactNode;
  language: string;
  catalog?: GrammarCatalog;
  pageHeadingRef: React.RefObject<HTMLHeadingElement | null>;
  autoKind: "grammar" | "closing" | null;
  autoText: string;
}) {
  const pace = useStudyPace();
  const ms = autoKind === "grammar"
    ? newTextPauseMs(pace, "grammarExplanation", autoText)
    : autoKind === "closing"
      ? closingRoundPauseMs(pace)
      : null;
  const pause = useReadingPause({
    ms,
    ready: autoKind !== null && !unsavedNotice,
    onAdvance: onAction,
    text: autoText,
  });
  const bitePage = bite ? { "data-bite-page": bite } : {};
  const biteHeading = bite ? { ref: pageHeadingRef, tabIndex: -1 } : {};
  return (
    <section {...pause.attrs} {...bitePage} data-grammar-stage="page" data-grammar-first={first && exit ? "page" : undefined} className={nextBuild ? `${lk.shell} ${lk.intro}` : "flex flex-col gap-4 rounded-[28px] border border-(--color-border) bg-(--color-surface) px-3 py-5 sm:px-5"}>
      {stageBarNode}
      {first && exit ? <p className={lk.note}>{exitNote}</p> : null}
      {bite ? (
        // The cards' typeface is asked for here, on the page before them, so the first card
        // needs no request (and plays offline) and its sentence does not change face.
        <span aria-hidden="true" data-bite-font-probe="" className={`target-text ${lk.fontProbe}`}>
          a<b>a</b>
        </span>
      ) : null}
      <p className={nextBuild ? lk.label : "text-[11px] font-extrabold uppercase tracking-[0.16em] text-(--color-accent-pop)"}>
        {label}
      </p>
      <h2 {...biteHeading} className={nextBuild ? lk.introTitle : "font-(family-name:--font-display) text-xl font-extrabold tracking-tight"}>
        {nextBuild ? curlyQuotes(title) : title}
      </h2>
      {screens.map((screen) => (
        <p key={screen} className={nextBuild ? lk.body : "text-sm leading-relaxed text-(--color-text-dim)"}>
          <InlineMarkdown text={screen} links={links} language={language} />
        </p>
      ))}
      {examples.length > 0 && (
        <div className={nextBuild ? lk.examples : "flex flex-col gap-1"}>
          <p className={nextBuild ? lk.label : "text-xs font-extrabold uppercase tracking-wide text-(--color-text-faint)"}>
            Examples
          </p>
          {examples.map((example) => (
            <p key={`${example.sentenceId}:${example.sentenceRevisionId}`} lang={language} className={nextBuild ? `target-text ${lk.example}` : "target-text text-lg font-extrabold"}>
              <GrammarSentenceText sentence={example} language={language} cardLinks={catalog?.cardLinks} />
            </p>
          ))}
        </div>
      )}
      {exit && unsavedNotice}
      {nextBuild ? (
        <div data-grammar-dock="" className={lk.dock}>
          <button ref={pause.continueRef} type="button" onClick={pause.resolve} data-look-action="main" className={lk.primary}>
            {actionLabel}
          </button>
          {secondaryLabel && onSecondary ? (
            <button
              type="button"
              data-test-out=""
              onClick={onSecondary}
              className={`${lk.helpAction} ${lk.dockSecondary}`}
            >
              {secondaryLabel}
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <button ref={pause.continueRef} type="button" onClick={pause.resolve} data-look-action="main" className="min-h-[48px] self-start rounded-2xl bg-(--color-accent-pop) px-3 text-sm font-extrabold text-(--color-on-accent) sm:px-5">
            {actionLabel}
          </button>
          {secondaryLabel && onSecondary ? (
            <button
              type="button"
              data-test-out=""
              onClick={onSecondary}
              className="inline-flex min-h-[44px] items-center self-start text-xs font-bold underline"
            >
              {secondaryLabel}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

function GrammarSessionShellContent({
  language,
  batchId,
  conceptId,
  items,
  requiredFacets,
  productionRequired = false,
  currentIndex = 0,
  evidence: initialEvidence = [],
  intro = null,
  stepPages,
  bite = null,
  presentationSeed = "",
  catalog,
  ratingApplies = false,
  sentenceFor,
  optionsFor,
  onRecord,
  onComplete,
  onExitHref = "/grammar",
  progress,
  lookupEventRef,
}: GrammarSessionShellProps & { lookupEventRef: LookupEventRef }) {
  useTrackInputModality();
  // A lesson teaches its facets and saving it opens the next step, so it is
  // named a lesson throughout, never an unscheduled practice batch.
  const lessonBatch = batchId.startsWith("lesson:");
  const exitStatus = progress
    ? GRAMMAR_SAVED_LESSON_EXIT_STATUS
    : lessonBatch ? GRAMMAR_LESSON_EXIT_STATUS : GRAMMAR_SESSION_EXIT_STATUS;
  // A restored session resumes after its last item done, or on the end screen.
  const restoredAnswered = progress?.answered ?? 0;
  const restoredFinished = progress !== undefined && items.length > 0 && restoredAnswered >= items.length;
  const [index, setIndex] = useState(
    Math.min(progress ? restoredAnswered : currentIndex, Math.max(0, items.length - 1))
  );
  const [introOpen, setIntroOpen] = useState(!bite && intro !== null && items.length > 0 && restoredAnswered === 0);
  // A step's teaching page, open before the item at this position. A resumed
  // lesson that stopped at a step's start shows that step's page again.
  const [pageOpenAt, setPageOpenAt] = useState<number | null>(
    !bite && restoredAnswered > 0 && restoredAnswered < items.length && stepPages?.[restoredAnswered]
      ? restoredAnswered
      : null
  );
  const shownIntro = introOpen ? intro : pageOpenAt === index ? stepPages?.[index] ?? null : null;
  // Bite flow: the boundary screen now open (a chunk's page or the closing
  // round's opening), and a card's explanation opened in place.
  const [boundary, setBoundary] = useState<GrammarBiteBoundary | null>(
    bite && items.length > 0 ? biteResume(bite, progress ? restoredAnswered : currentIndex) : null
  );
  const [explaining, setExplaining] = useState(false);
  // New-word screens: the chunk whose screens are showing and the one now open.
  const [newWord, setNewWord] = useState<{ chunk: number; at: number } | null>(null);
  const newWordRef = useRef(newWord);
  useEffect(() => {
    newWordRef.current = newWord;
  }, [newWord]);
  // Second chances: the items of the section just ended that come back once, and the one now asked.
  const [retry, setRetry] = useState<{ queue: number[]; at: number } | null>(null);
  // Test-out: only the closing round runs; nothing is stored before it is passed.
  const [testOut, setTestOut] = useState(false);
  const [testOutUsed, setTestOutUsed] = useState(false);
  const pageHeadingRef = useRef<HTMLHeadingElement>(null);
  const explainButtonRef = useRef<HTMLButtonElement>(null);
  // A page that opens during the session takes focus on its heading; closing
  // a card's explanation returns focus to the control that opened it.
  // In a bite, the card that follows Continue, a Quick advance or a page takes
  // focus on its label, so a keyboard or screen-reader user is on the new card
  // and not back at the top of the document.
  const pageFocusRef = useRef<"page" | "card" | "next" | null>(null);
  const cardLabelRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (pageFocusRef.current === "page") pageHeadingRef.current?.focus();
    if (pageFocusRef.current === "card") explainButtonRef.current?.focus();
    if (pageFocusRef.current === "next") cardLabelRef.current?.focus();
    pageFocusRef.current = null;
  }, [boundary, explaining, newWord, retry, index]);
  const [evidence, setEvidence] = useState<GrammarAttemptEvidence[]>([...initialEvidence]);
  const [feedback, setFeedback] = useState<{ correct: boolean; correction?: string; saveFailed?: boolean } | null>(null);
  const [assisted, setAssisted] = useState(false);
  const [explanationOpened, setExplanationOpened] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const presentedAtRef = useRef(performance.now());
  const [learnerRating, setLearnerRating] = useState<GrammarRating | null>(null);
  const [finished, setFinished] = useState(restoredFinished);
  // Save-as-you-go state (progress mode only). "saved" means everything done
  // so far is stored; the end screen says "Lesson complete" only then.
  const [saveState, setSaveState] = useState<"saving" | "saved" | "unsaved">(
    restoredFinished && !progress?.saved ? "saving" : "saved"
  );
  const latestSaveRef = useRef<{ answered: number; evidence: readonly GrammarAttemptEvidence[]; testedOut?: true }>({
    answered: restoredAnswered,
    evidence: [...initialEvidence],
  });
  const saveSeqRef = useRef(0);
  const { track, send } = useSendOnLeave();
  async function runSave(input: { answered: number; evidence: readonly GrammarAttemptEvidence[]; testedOut?: true }) {
    if (!progress) return;
    // A passed test-out is told from its evidence, so a completion
    // retried from the end screen, or after a reload, carries the marker too.
    const state = withTestedOut(bite, itemIds, input);
    const seq = ++saveSeqRef.current;
    latestSaveRef.current = state;
    setSaveState("saving");
    try {
      await track(progress.save(state));
      if (seq === saveSeqRef.current) setSaveState("saved");
    } catch {
      if (seq === saveSeqRef.current) setSaveState("unsaved");
    }
  }
  // A session restored on the end screen without its completion stored
  // retries the completion straight away.
  const resumeSaveStartedRef = useRef(false);
  useEffect(() => {
    if (!restoredFinished || progress?.saved || resumeSaveStartedRef.current) return;
    resumeSaveStartedRef.current = true;
    void runSave(latestSaveRef.current);
    // Runs once for the restored session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [completionState, setCompletionState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [completionError, setCompletionError] = useState(false);
  const completionRef = useRef<GrammarBatchCompletion | null>(null);
  const completionSavingRef = useRef(false);
  const shellRef = useRef<HTMLElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  // The Lakeland look (next build) restyles the same steps; with the flag off
  // every element keeps today's classes.
  const next = useNextBuild();
  const sessionReturnTarget: SessionReturnTarget = {
    origin: "grammar",
    href: onExitHref,
    label: "Return to Grammar",
  };

  // Card marks call the provider directly for keyboard activation, so this
  // callback is the shared assistance event for both mark and sibling-button
  // lookups. It counts only while an exercise is on screen and unanswered.
  lookupEventRef.current = () => {
    // A page of the bite flow is reading, like the opening explanation.
    if (boundary !== null || explaining || newWord !== null) return;
    if (lookupAssists({ introOpen: shownIntro !== null, intro: shownIntro, finished, answered: feedback !== null || submitting })) {
      setAssisted(true);
    }
  };

  const instance = retry ? items[retry.queue[retry.at]] : items[index];
  // The response clock starts when this exercise view can be answered (same identity as its key below).
  const presentationKey = instance
    ? (retry ? `${retry.queue[retry.at]}:${instance.exerciseInstanceId}:again` : `${index}:${instance.exerciseInstanceId}`)
    : null;
  const answerable = presentationKey !== null && !finished && shownIntro === null && boundary === null && newWord === null;
  useEffect(() => {
    if (answerable) presentedAtRef.current = performance.now();
  }, [presentationKey, answerable]);
  const itemIds = useMemo(() => items.map((item) => item.exerciseInstanceId), [items]);
  const link = useMemo(() => (instance ? explanationLinkFor(instance) : null), [instance]);
  const authoredFacetLinks = useMemo(() => {
    const facetId = shownIntro?.facetId ?? instance?.tested[0]?.facetId;
    return catalog?.concepts
      .find((concept) => concept.conceptId === conceptId)
      ?.explanation.facets.find((facet) => facet.facetId === facetId)?.links;
  }, [catalog, conceptId, instance, shownIntro]);

  useLayoutEffect(() => {
    if (
      !instance ||
      instance.capability !== "meaning_discrimination" ||
      !feedback ||
      feedback.correct ||
      revealed ||
      finished ||
      shownIntro !== null ||
      boundary !== null ||
      newWord !== null ||
      explaining
    ) return;

    const shell = shellRef.current;
    const panel = feedbackRef.current;
    const choices = shell?.querySelector<HTMLFieldSetElement>("[data-grammar-choices]");
    if (!shell || !panel || !choices) return;
    let cancelled = false;

    const current = () =>
      !cancelled &&
      shellRef.current === shell &&
      feedbackRef.current === panel &&
      panel.isConnected &&
      choices.isConnected &&
      shell.querySelector("[data-grammar-choices]") === choices;

    const usableArea = () => {
      const viewport = window.visualViewport;
      let top = viewport?.offsetTop ?? 0;
      let bottom = top + (viewport?.height ?? window.innerHeight);
      // The lesson's own bar stays at the top while the page scrolls under it.
      const stage = shell.querySelector<HTMLElement>("[data-stage-bar]")?.getBoundingClientRect();
      if (stage && stage.height > 0 && stage.top <= top + 1 && stage.bottom > top) top = stage.bottom;
      const navigation = document.querySelector<HTMLElement>('nav[aria-label="Primary"]');
      if (navigation) {
        const header = navigation.getBoundingClientRect();
        if (header.height > 0 && header.top <= top + 1 && header.bottom > top) {
          top = Math.max(top, header.bottom);
        }
        const tabs = navigation.querySelector<HTMLElement>("ul");
        if (tabs && getComputedStyle(tabs).position === "fixed") {
          const box = tabs.getBoundingClientRect();
          if (box.height > 0 && box.top < bottom && box.bottom > top) {
            bottom = Math.min(bottom, box.top);
          }
        }
      }
      return { top, bottom: Math.min(bottom, panel.getBoundingClientRect().top) - 12 };
    };

    const revealChoices = () => {
      if (!current()) return;
      const area = usableArea();
      const stack = choices.getBoundingClientRect();
      const target = stack.height <= area.bottom - area.top
        ? choices
        : choices.querySelector<HTMLButtonElement>("[data-grammar-correct-choice]");
      if (!target) return;
      const before = target.getBoundingClientRect();
      if (before.top >= area.top && before.bottom <= area.bottom) return;

      target.scrollIntoView({ block: "start", behavior: "instant" });
      // The sticky header can cover a block aligned to the viewport's start.
      // Move it to the measured navigation edge without changing focus.
      const alignedArea = usableArea();
      const aligned = target.getBoundingClientRect();
      if (aligned.top < alignedArea.top) {
        window.scrollBy({ top: aligned.top - alignedArea.top, behavior: "instant" });
      }
      const remainingArea = usableArea();
      const remaining = target.getBoundingClientRect();
      const overlap = remaining.bottom - remainingArea.bottom;
      if (overlap > 0) {
        window.scrollBy({ top: overlap + 12, behavior: "instant" });
      }
    };

    // The English line and the feedback panel have committed together.
    revealChoices();
    const animations = panel.getAnimations({ subtree: true }).filter((animation) => {
      const end = animation.effect?.getComputedTiming().endTime;
      return typeof end === "number" && Number.isFinite(end) && animation.playState !== "finished";
    });
    if (animations.length === 0) {
      revealChoices();
    } else {
      // Cancellation also settles these promises. The guard belongs to this
      // answered exercise and this exact panel, so an old arrival cannot scroll
      // the next exercise.
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
        if (current()) revealChoices();
      });
    }
    return () => {
      cancelled = true;
    };
  }, [instance?.exerciseInstanceId, instance?.capability, feedback, revealed, finished, shownIntro, boundary, newWord, explaining, saveState]);

  const exitNote = testOut ? GRAMMAR_TEST_OUT_EXIT_STATUS : exitStatus;

  // Show the lesson name and exit behaviour once. A test-out also explains when saving begins.
  const screen = [
    boundary ? `${boundary.kind}${boundary.kind === "chunk" ? boundary.chunk : ""}` : "",
    newWord?.at ?? "", shownIntro !== null, index, retry?.at ?? "", testOut, finished,
  ].join("|");
  const [openingScreen] = useState(screen);
  const first = screen === openingScreen;
  const testOutOpening = bite !== null && testOut && !retry && index === bite.closing.start;

  // The lesson's bar: × (when leaving is offered), the small trail with "Exercise 1 of 8", and ⋯.
  // A second chance stands on its own exercise again; a test-out counts its round only.
  const testedOut = bite !== null && bite !== undefined && testOutPassed(bite, itemIds, evidence);
  const trailFrom = bite && testOut ? bite.closing.start : 0;
  const stageBar = (menu?: ReactNode, exit = true) => (
    <SessionStageBar
      lakeland
      exit={exit ? <SessionExitControl target={sessionReturnTarget} statusText={exitNote} variant="lakeland" /> : <span />}
      progress={
        <LessonMiniTrail
          completed={(finished ? items.length : retry ? retry.queue[retry.at] : index) - trailFrom}
          total={items.length - trailFrom}
          unit={EXERCISES}
        />
      }
      menu={menu}
    />
  );
  const run = bite ? biteRun(evidence) : null;
  const runTier = run ? biteRunTier(run.current) : 0;
  const round = bite ? biteRound(bite, itemIds, evidence) : null;
  const inRound = bite !== null && !retry && index >= bite.closing.start;
  if (!instance) {
    return (
      <section data-grammar-stage="page" data-grammar-first="page" className={lk.shell}>
        {stageBar()}
        <p role="status" className={next ? lk.lead : undefined}>There are no exercises here.</p>
      </section>
    );
  }

  async function handleSubmit(response: GrammarResponse) {
    if (feedback || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    const grade = gradeGrammarExercise(instance, response);
    const isFirst = !evidence.some((item) => item.exerciseInstanceId === instance.exerciseInstanceId);
    const attemptEvidence = buildAttemptEvidence(instance, {
      correct: grade.correct,
      firstAttempt: isFirst,
      assisted,
      explanationOpened,
      revealed,
      retryCount: evidence.filter((item) => item.exerciseInstanceId === instance.exerciseInstanceId).length,
      responseMs: performance.now() - presentedAtRef.current,
    });
    if (progress) {
      // Save as you go: the answer, the position and, on the final
      // item, the completion. Feedback does not wait for the write; a failed
      // write shows "Not saved yet" with Retry.
      const nextEvidence = [...evidence, attemptEvidence];
      setEvidence(nextEvidence);
      setFeedback({ correct: grade.correct, correction: instance.feedback.correction });
      setSubmitting(false);
      if (bite && testOut) {
        if (testOutPassed(bite, itemIds, nextEvidence)) void runSave({ answered: items.length, evidence: nextEvidence });
      } else {
        void runSave({ answered: index + 1, evidence: nextEvidence });
      }
      // Sound and haptics (their own switches; nothing for a shown answer).
      if (bite && !revealed) {
        playBiteSignal(
          biteSignalFor(
            grade.correct,
            biteRunTier(biteRun(evidence).current),
            biteRunTier(biteRun(nextEvidence).current)
          )
        );
      }
      // Quick mode (opt-in, the learner's Quick review setting): a right answer
      // moves on at once. A wrong answer always waits for Continue.
      if (bite && grade.correct && getQuickReviewActive()) nextItem(nextEvidence);
      return;
    }
    await recordUncheckedAttempt(attemptEvidence, grade.correct);
  }

  // The non-progress commit (review, practice, check pages): store via onRecord, then show feedback.
  async function recordUncheckedAttempt(attemptEvidence: GrammarAttemptEvidence, correct: boolean) {
    submittingRef.current = true;
    setSubmitting(true);
    let saveFailed = false;
    try {
      await track(Promise.resolve(onRecord?.(attemptEvidence)));
    } catch {
      saveFailed = true;
    }
    setEvidence((current) => [...current, attemptEvidence]);
    setFeedback({ correct, correction: instance.feedback.correction, saveFailed });
    setSubmitting(false);
  }

  function resetCard() {
    submittingRef.current = false;
    setFeedback(null);
    setAssisted(false);
    setExplanationOpened(false);
    setRevealed(false);
  }

  function nextItem(evidenceNow: readonly GrammarAttemptEvidence[] = evidence) {
    // A missed test-out: its answers are dropped and the bite starts at its first part.
    if (bite && testOut && testOutMissed(evidenceNow)) {
      setTestOut(false);
      setTestOutUsed(true);
      setEvidence([]);
      setRetry(null);
      setIndex(0);
      pageFocusRef.current = "page";
      setBoundary({ kind: "chunk", chunk: 0 });
      resetCard();
      return;
    }
    // Second chances: when a chunk or the closing round ends, each item
    // missed in it comes back once, then the bite goes on.
    if (retry && retry.at + 1 < retry.queue.length) {
      pageFocusRef.current = "next";
      setRetry({ queue: retry.queue, at: retry.at + 1 });
      resetCard();
      return;
    }
    if (bite && !retry && (index + 1 >= items.length || biteBoundaryAt(bite, index + 1) !== null)) {
      const queue = biteSecondChances(bite, itemIds, evidenceNow, index);
      if (queue.length > 0) {
        pageFocusRef.current = "next";
        setRetry({ queue, at: 0 });
        resetCard();
        return;
      }
    }
    setRetry(null);
    if (index + 1 >= items.length) {
      if (bite) playBiteSignal("end");
      setFinished(true);
      send();
      return;
    }
    setIndex((current) => current + 1);
    if (bite) {
      const opening = biteBoundaryAt(bite, index + 1);
      pageFocusRef.current = opening ? "page" : "next";
      setBoundary(opening);
    } else if (stepPages?.[index + 1]) {
      setPageOpenAt(index + 1);
    }
    resetCard();
  }

  if (finished && progress) {
    // Saved as the learner went: the heading says complete only
    // once the completion is stored; the one button leaves or retries.
    const saved = saveState === "saved";
    const unsaved = saveState === "unsaved";
    const noun = lessonBatch ? "Lesson" : "Set";
    const summary = bite ? biteSummary(bite, evidence) : null;
    return (
      <section data-grammar-stage="end" className={next ? `${lk.shell} ${lk.done}` : "flex flex-col gap-4 rounded-[28px] border border-(--color-border) bg-(--color-surface) px-3 py-6 sm:px-6"}>
        {unsaved && stageBar()}
        <h2 className={next ? lk.doneTitle : "font-(family-name:--font-display) text-xl font-extrabold"}>
          {saved ? `${noun} complete` : unsaved ? "Not saved yet" : "Saving…"}
        </h2>
        <p className={next ? lk.lead : "text-sm text-(--color-text-dim)"} aria-live="polite">
          {saved ? "Saved." : unsaved ? `This ${noun.toLowerCase()} isn’t saved on this device yet.` : ""}
        </p>
        {summary && (
          <p data-bite-summary="" data-clean-round={round?.clean ? "" : undefined} data-tested-out={testedOut ? "" : undefined} className={next ? lk.lead : "text-sm text-(--color-text-dim)"}>
            {/* The new words, the answers right first time, the best run. */}
            {summary.newWords > 0 && !testedOut ? `${counted(summary.newWords, "new word")} · ` : ""}
            {summary.rightFirstTime} of {testedOut ? bite.closing.count : summary.exercises} right first time
            {run && run.best >= RUN_SHOWN_FROM ? ` · best run ${run.best}` : ""}
          </p>
        )}
        <button
          type="button"
          disabled={saveState === "saving"}
          onClick={() => (saved ? progress.onDone() : void runSave(latestSaveRef.current))}
          data-look-action="main"
          className={next ? lk.primary : "min-h-[48px] rounded-2xl bg-(--color-accent-pop) px-3 text-sm font-extrabold text-(--color-on-accent) sm:px-5"}
        >
          {saved ? "Continue" : unsaved ? "Retry" : "Saving…"}
        </button>
      </section>
    );
  }

  if (finished) {
    const completion = completionPayload({
      batchId,
      conceptId,
      evidence,
      requiredFacets,
      productionRequired,
      learner: learnerRating,
    });
    async function finishBatch() {
      if (completionSavingRef.current || completionState === "saved") return;
      const payload = completionRef.current ?? completion;
      completionRef.current = payload;
      completionSavingRef.current = true;
      setCompletionState("saving");
      setCompletionError(false);
      try {
        await track(Promise.resolve(onComplete?.(payload)));
        setCompletionState("saved");
      } catch {
        completionSavingRef.current = false;
        setCompletionState("error");
        setCompletionError(true);
      }
    }

    const completionDescription = ratingApplies
      ? completion.schedulable
        ? "Finish to save this review."
        : "Done. Your reviews don’t change."
      : lessonBatch
        ? "Finish the lesson to save it and open your next step."
        : "Done. Your reviews don’t change.";

    return (
      <section data-grammar-stage="end" className={next ? `${lk.shell} ${lk.done}` : "flex flex-col gap-4 rounded-[28px] border border-(--color-border) bg-(--color-surface) px-3 py-6 sm:px-6"}>
        {stageBar(undefined, completionState !== "saving")}
        <h2 className={next ? lk.doneTitle : "font-(family-name:--font-display) text-xl font-extrabold"}>{lessonBatch ? "Lesson complete" : "Set complete"}</h2>
        <p className={next ? lk.lead : "text-sm text-(--color-text-dim)"} aria-live="polite">
          {completionDescription}
        </p>
        {completionState === "idle" || completionState === "error" ? <p className={lk.note}>{exitNote}</p> : null}
        {ratingApplies && completion.schedulable && (
          <fieldset data-numbered-choices="true" className={next ? lk.ratings : "flex flex-col gap-2"}>
            <legend className={next ? lk.label : "text-sm font-bold"}>Choose the rating to apply</legend>
            {(["Again", "Hard", "Good", "Easy"] as const).map((rating, ratingIndex) => (
              <button
                key={rating}
                type="button"
                data-choice-number={ratingIndex + 1}
                aria-keyshortcuts={String(ratingIndex + 1)}
                disabled={completionRef.current !== null}
                aria-pressed={(learnerRating ?? completion.derived) === rating}
                onClick={() => setLearnerRating(rating)}
                className={next ? lk.rating : "flex min-h-[44px] items-center gap-3 rounded-xl border border-(--color-border) px-3 text-left text-sm font-bold aria-pressed:border-(--color-accent-pop)"}
              >
                <span aria-hidden>{ratingIndex + 1}</span>
                <span>{rating}</span>
              </button>
            ))}
          </fieldset>
        )}
        <button
          type="button"
          disabled={completionState === "saving" || completionState === "saved"}
          onClick={() => void finishBatch()}
          data-look-action="main"
          className={next ? lk.primary : "min-h-[48px] rounded-2xl bg-(--color-accent-pop) px-3 text-sm font-extrabold text-(--color-on-accent) sm:px-5"}
        >
          {completionState === "saving" ? "Saving…" : completionState === "saved" ? "Saved" : lessonBatch ? "Finish lesson" : "Finish"}
        </button>
        {completionError && (
          <p role="alert" className={next ? lk.alert : "text-sm font-bold text-(--color-grade-again)"}>
            {lessonBatch ? "This lesson" : "This"} couldn’t be saved. Try again.
          </p>
        )}
      </section>
    );
  }

  // An earlier answer that isn't stored yet (progress mode): said plainly, with Retry.
  const unsavedNotice = progress && saveState === "unsaved" ? (
    <>
      <p role="alert" className={next ? lk.alert : "text-xs font-bold text-(--color-grade-again)"}>
        Not saved yet.
      </p>
      <button
        type="button"
        onClick={() => void runSave(latestSaveRef.current)}
        className={next ? lk.helpAction : "inline-flex min-h-[44px] items-center self-start text-xs font-bold underline"}
      >
        Retry
      </button>
    </>
  ) : null;

  // One explanation screen for the opening explanation, a chunk's page, the
  // closing round's opening and a card's explanation opened in place.
  function explanationScreen(input: {
    label: string;
    title: string;
    screens: readonly string[];
    links?: readonly GrammarSurfaceLink[];
    examples: readonly GrammarSentence[];
    action: string;
    onAction: () => void;
    /** A second, quieter action under the page (test-out). */
    secondary?: { label: string; onAction: () => void };
    /** Names the bite screen; the page then takes focus when it opens mid-session. */
    bite?: string;
    exit: boolean;
  }): ReactNode {
    const autoKind = input.action === "Start practice" ? (input.bite === "closing" ? "closing" : "grammar") : null;
    const autoText = [input.title, ...input.screens, ...input.examples.map((example) => example.displayText)].join(" ");
    return (
      <ExplanationPage
        actionLabel={input.action}
        onAction={input.onAction}
        secondaryLabel={input.secondary?.label}
        onSecondary={input.secondary?.onAction}
        exit={input.exit}
        bite={input.bite}
        label={input.label}
        title={input.title}
        screens={input.screens}
        links={input.links}
        examples={input.examples}
        first={first}
        exitNote={exitNote}
        nextBuild={next}
        stageBarNode={stageBar(undefined, input.exit)}
        unsavedNotice={unsavedNotice}
        language={language}
        catalog={catalog}
        pageHeadingRef={pageHeadingRef}
        autoKind={autoKind}
        autoText={autoText}
      />
    );
  }

  if (bite && boundary?.kind === "chunk") {
    const chunk = bite.chunks[boundary.chunk];
    const page = stepPages?.[chunk.start] ?? chunk.page;
    return explanationScreen({
      label: `Part ${boundary.chunk + 1} of ${bite.chunks.length}`,
      title: page.title,
      screens: page.screens,
      links: chunk.page.links,
      examples: page.examples,
      action: "Start practice",
      onAction: () => {
        // The chunk's new words come between its page and its first card.
        if (biteNewWordsFor(bite, boundary.chunk, index).length > 0) setNewWord({ chunk: boundary.chunk, at: 0 });
        else pageFocusRef.current = "next";
        setBoundary(null);
      },
      secondary:
        progress && testOutOffered(bite, { chunk: boundary.chunk, index, attempts: evidence.length, used: testOutUsed })
          ? {
              label: "I know this",
              onAction: () => {
                // Only the closing round runs, from its first card.
                setTestOut(true);
                setIndex(bite.closing.start);
                pageFocusRef.current = "next";
                setBoundary(null);
              },
            }
          : undefined,
      bite: `chunk:${chunk.stepId}`,
      exit: true,
    });
  }
  if (bite && boundary?.kind === "closing") {
    return explanationScreen({
      label: "Closing round",
      title: bite.chunks[0].page.title,
      screens: [`${counted(bite.closing.count, "exercise")} on everything in this lesson.`],
      examples: [],
      action: "Start practice",
      onAction: () => {
        pageFocusRef.current = "next";
        setBoundary(null);
      },
      bite: "closing",
      exit: true,
    });
  }

  if (bite && newWord) {
    const cards = bite.chunks[newWord.chunk].newWordCardIds;
    return (
      <GrammarNewWordScreen
        language={language}
        cardId={cards[newWord.at]}
        position={newWord.at + 1}
        total={cards.length}
        bar={stageBar()}
        exit={null}
        onContinue={() => {
          // Only the word now open moves on: a late call for a word already passed changes nothing.
          const from = newWord;
          const open = newWordRef.current;
          if (!open || open.chunk !== from.chunk || open.at !== from.at) return;
          if (from.at + 1 >= cards.length) pageFocusRef.current = "next";
          setNewWord((current) => biteNewWordAfter(current, from, cards.length));
        }}
      />
    );
  }

  if (shownIntro) {
    return explanationScreen({
      label: "New distinction",
      title: shownIntro.title,
      screens: shownIntro.screens,
      links: authoredFacetLinks,
      examples: shownIntro.examples,
      action: "Start practice",
      onAction: () => {
        setIntroOpen(false);
        setPageOpenAt(null);
      },
      exit: true,
    });
  }

  // A card's explanation, opened in place: the exercise stays mounted behind
  // it, so what the learner had typed or chosen is still there on the way back.
  const explanation = bite && explaining ? biteExplanationInPlace(bite, stepPages, instance, index) : null;

  // A whole-sentence choice is drawn without its sentence until it is answered: the sentence is the
  // right option. Only this kind: `guidedCueView` would also change the meaning line of the others.
  const sentence = sentenceFor?.(instance.sentenceId);
  const options = optionsFor?.(instance);
  const shown = !feedback && instance.capability === "whole_sentence_mc"
    ? guidedCueView(instance, sentence, options)
    : { instance, sentence };

  return (
    <>
    {explanation &&
      explanationScreen({
        label: "Explanation",
        title: explanation.title,
        screens: explanation.screens,
        links: explanation.links,
        examples: explanation.examples,
        action: "Back to the exercise",
        onAction: () => {
          pageFocusRef.current = "card";
          setExplaining(false);
        },
        bite: `explanation:${explanation.facetId}`,
        exit: false,
      })}
    <section
      ref={shellRef}
      data-grammar-stage="card"
      data-grammar-first={first && explanation === null ? "card" : undefined}
      hidden={explanation !== null || undefined}
      data-bite-miss={bite && feedback && !feedback.correct && !revealed ? "" : undefined}
      data-test-out-round={testOut ? "" : undefined}
      style={explanation !== null ? { display: "none" } : undefined}
      className={next ? lk.shell : "flex flex-col gap-4 rounded-2xl border border-(--color-border) bg-(--color-surface) p-4 shadow-[0_1px_0_color-mix(in_srgb,var(--color-text)_5%,transparent)] sm:p-5"}
      onClick={(event) => {
        if (feedback || submitting) return;
        const target = event.target as Element | null;
        if (target?.closest("[data-card-id]")) setAssisted(true);
      }}
    >
      {stageBar(
        <>
          {!first && !testOutOpening && <p className={lk.menuNote}>{exitNote}</p>}
          <button
            type="button"
            disabled={feedback !== null || submitting}
            onClick={async (event) => {
              const menu = event.currentTarget.closest("details");
              if (menu) {
                menu.open = false;
                menu.querySelector("summary")?.focus({ preventScroll: true });
              }
              if (feedback || submitting || submittingRef.current) return;
              submittingRef.current = true;
              setAssisted(true);
              setRevealed(true);
              const revealedEvidence = buildAttemptEvidence(instance, {
                correct: false,
                firstAttempt: !evidence.some((item) => item.exerciseInstanceId === instance.exerciseInstanceId),
                assisted: true,
                explanationOpened,
                revealed: true,
                retryCount: evidence.filter((item) => item.exerciseInstanceId === instance.exerciseInstanceId).length,
                responseMs: performance.now() - presentedAtRef.current,
              });
              if (progress) {
                setFeedback({ correct: false, correction: instance.feedback.correction });
                const nextEvidence = [...evidence, revealedEvidence];
                setEvidence(nextEvidence);
                if (!testOut) void runSave({ answered: index + 1, evidence: nextEvidence });
              } else {
                await recordUncheckedAttempt(revealedEvidence, false);
              }
            }}
            className={lk.menuAction}
          >
            Show answer
          </button>
        </>,
      )}
      {(first || testOutOpening) && <p className={lk.note}>{exitNote}</p>}
      <div className={lk.cardFrame}>
        <div className={lk.cardStrip}>
          {/* The bar above shows the plain count; here it is for a screen reader, and takes the focus. */}
          <p
            {...(bite ? { ref: cardLabelRef, tabIndex: -1 } : {})}
            className={retry || inRound ? lk.label : "sr-only"}
          >
            {/* "Second chance" and "Round", each with its fuller name for assistive technology. */}
            <span data-progress={`${(retry ? retry.queue[retry.at] : index) + 1} / ${items.length}`} data-second-chance={retry ? "" : undefined}>
              {retry ? (
                <>
                  <span aria-hidden="true">Second chance</span>
                  <span className="sr-only">Second chance on a missed item</span>
                </>
              ) : inRound ? (
                "Round"
              ) : (
                <>Exercise {index + 1} of {items.length}</>
              )}
            </span>
            {inRound && round && (
              <span data-round-dots="" className={lk.roundDots} role="img" aria-label={`Round progress, ${round.done} of ${round.total}`}>
                {Array.from({ length: round.total }, (_, at) => (
                  <i key={at} data-full={at < round.done ? "" : undefined} />
                ))}
              </span>
            )}
          </p>
          {runTier > 0 && run && (
            <p data-run={run.current} data-run-tier={runTier} className={lk.runChip}>
              <span aria-hidden="true">{run.current} in a row</span>
              <span className="sr-only">{run.current} correct answers in a row</span>
            </p>
          )}
        </div>
        {/* Report a problem. The subject is the task, not
            the sentence: the sentence would show the answer. */}
        <ReportFlagButton
          label="Report a problem with this exercise"
          className={lk.cardFlag}
          target={{
            screen: "grammar_exercise",
            concept: `grammar-exercise:${instance.exerciseInstanceId}`,
            card: { target: sentenceFor?.(instance.sentenceId)?.displayText ?? instance.prompt.text, syns: [] },
            ids: { sentence_id: instance.sentenceId, sentence_revision_id: instance.sentenceRevisionId },
            subject: instance.prompt.text,
          }}
        />
        <GrammarExerciseView
          key={retry ? `${instance.exerciseInstanceId}:again` : instance.exerciseInstanceId}
          instance={shown.instance}
          language={language}
          disabled={feedback !== null || submitting}
          answered={feedback !== null}
          sentence={shown.sentence}
          options={options}
          cardLinks={catalog?.cardLinks}
          presentationSeed={presentationSeed}
          onSubmit={(response) => void handleSubmit(response)}
        />
      </div>

      {link && !bite && (
        <a
          href={link.href}
          onClick={() => {
            setExplanationOpened(true);
            setAssisted(true);
          }}
          className={lk.quietLink}
        >
          Grammar explanation
        </a>
      )}
      {bite && !testOut && (
        <button
          ref={explainButtonRef}
          type="button"
          data-see-explanation=""
          onClick={() => {
            // Opened before the answer it is help, like the reference link was.
            if (!feedback && !submitting) {
              setExplanationOpened(true);
              setAssisted(true);
            }
            pageFocusRef.current = "page";
            setExplaining(true);
          }}
          className={lk.quietLink}
        >
          See the explanation
        </button>
      )}

      {!feedback && unsavedNotice}

      {feedback && (
        <GrammarFeedback
          panelRef={feedbackRef}
          feedback={feedback}
          onContinue={() => nextItem()}
          unsavedNotice={unsavedNotice}
          testOut={testOut}
          instance={instance}
          language={language}
          nextBuild={next}
          ready={!feedback.saveFailed && !(progress !== undefined && saveState !== "saved")}
          bite={bite !== null}
        />
      )}
    </section>
    </>
  );
}

/** Keep direct shell consumers (including the fixture harness) card-preview capable. */
export function GrammarSessionShell(props: GrammarSessionShellProps) {
  const lookupEventRef = useRef<LookupEventRef["current"]>(() => undefined);
  return (
    <GrammarCardPreviewProvider
      language={props.language as LanguageCode}
      onOpenCard={() => lookupEventRef.current()}
    >
      <GrammarSessionShellContent
        {...props}
        lookupEventRef={lookupEventRef}
      />
    </GrammarCardPreviewProvider>
  );
}
