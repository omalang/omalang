"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useMarkBeat } from "@/hooks/useMarkBeat";
import { FragmentLine, type FragmentPrompt } from "@/components/FragmentLine";
import { CARD_CONTROLS_SELECTOR, ToastDock } from "@/components/ToastDock";
import { MARK_EASE_MS } from "@/lib/markBeat";
import { useFocusPromptOnMount } from "@/lib/announce";
import { useNextBuild } from "@/hooks/useNextBuild";
import { useTrackInputModality } from "@/hooks/useTrackInputModality";
import type { Lesson, LessonMember } from "@/lib/content";
import { canonicalForms, displayTarget, teachingCue } from "@/lib/content";
import { audioOffOnDevice, useAudioAnswered } from "@/lib/audio/armed";
import { useRestoredAnswer } from "@/lib/audio/restoredAnswer";
import { speechBuildEnabled } from "@/lib/audio/browserSpeech";
import { CardAudioButton } from "@/components/CardAudioButton";
import { courseDef } from "@/lib/displayOverrides";
import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import { appendMarkKnown, appendReview, getEventLanguage, recordAttempt, type MarkKnownEvent, type ReportErrorEvent } from "@/lib/events";
import { undoKnownMark, type CommitUndoKnown } from "@/lib/knownUndo";
import { invalidate } from "@/lib/scheduler";
import { showToast } from "@/lib/toast";
import { checkTypedAnswer, languageHint, typedAnswerIsPrimary } from "@/lib/answerCheck";
import { captureAnswerModality, type AnswerModality } from "@/lib/inputModality";
import { getStoredForgivingCase } from "@/lib/settings";
import { getStoredImmediateReviewEnabled } from "@/lib/studyPreferences";
import { graduationStepPayload } from "@/lib/learningSteps";
import { bindMcOptionLabels, buildMcOptions, type McPoolEntry } from "@/lib/distractors";
import { displayGloss } from "@/lib/displayGloss";
import {
  gradeForMisses,
  GAUNTLET_STEP_LABELS,
  STEP_SEQUENCE,
  gauntletStepAnnouncement,
  type GauntletStep,
  type GauntletStepKind,
} from "@/lib/gauntlet";
import { TargetText } from "@/components/TargetText";
import { CardTargetText } from "@/components/CardTargetText";
import { KnownSchedulingHint } from "@/components/KnownSchedulingHint";
import { FormChips } from "@/components/FormChips";
import { ReportErrorButton } from "@/components/ReportError";
import { PosChip } from "@/components/PosChip";
import { RegisterChip, UsageFrameNote, registerVisible } from "@/components/WordUsageNotes";
import EnglishSide, { TeachingCueSide } from "@/components/EnglishSide";
import { AnswerFeedback } from "@/components/AnswerFeedback";
import { useExerciseCheckpoint, useExerciseCheckpointInitial } from "@/components/ExerciseCheckpoint";
import type { SnapshotFor } from "@/lib/exerciseCheckpoint";
import {
  AUTO_ACCEPT_QUIET_MS, createAutoAcceptGrace,
  checkTypedSnapshot, hintTypedSnapshot, holdEnterAfterAutoAccept, typeIntoSnapshot, type TypedAnswerMatch,
} from "@/lib/typedAutoAccept";
import { cardShortcutShouldIgnore, isConfirmKey, keyNumber, knownShortcutShouldIgnore } from "@/lib/hotkeys";
import styles from "@/components/ForestStudy.module.css";
import lakelandStyles from "@/components/LakelandLesson.module.css";
import { useLakelandSteps } from "@/components/LakelandSessionViews";
import {
  bareTargetForTyping,
  cardTargetParts,
  genderPrompt,
  genderQuestionTarget,
  grammaticalArticle,
  grammaticalInfinitiveMarker,
  isAcceptedGenderAnswer,
} from "@/lib/gender";

function boundedDistractor(value: string): string {
  let result = value;
  const encoder = new TextEncoder();
  while (encoder.encode(result).byteLength > 256) result = result.slice(0, -1);
  return result;
}

export interface GauntletCardProps {
  member: LessonMember;
  lesson: Lesson;
  step: GauntletStep;
  mcPool: McPoolEntry[];
  /** Misses so far for this term (used only to compute the graduation
   *  rating once typed passes — not shown to the learner). */
  misses: number;
  /** Called once the current step is resolved. `correct` is irrelevant for
   *  flip steps (always true). For typed, `correct=true` also means the
   *  graduation review event has already been appended by this component. */
  onResolved: (correct: boolean) => void;
  /** flip_fwd-only: marks the term known and skips the rest of the gauntlet. */
  onKnown: () => void;
  /** Called after an error report (report_error event already appended):
   *  retire the term from the session — the card is hidden system-wide
   *  until its content changes. */
  onReported: (event?: ReportErrorEvent) => void;
  /** Integrated Learn sessions commit the event and queue transition together. */
  commitResolution?: (input: {
    correct: boolean;
    graduationMode?: "mc" | "typed";
    hintUsed?: boolean;
  }) => Promise<void>;
  commitKnown?: () => Promise<MarkKnownEvent>;
  /** The toast's Undo, committed by the integrated session. */
  commitUndoKnown?: CommitUndoKnown;
  reportWriter?: Parameters<typeof ReportErrorButton>[0]["reportWriter"];
  stepSequence: readonly GauntletStepKind[];
  affirmationIndex?: number;
}

export interface McAttemptResult {
  correct: boolean;
  selectedOption: string;
  responseMs: number;
}

export interface TypedAttemptResult {
  correct: boolean;
  hintUsed: boolean;
  typedSubmissions: number;
  responseMs: number;
}

export interface GenderAttemptResult {
  correct: boolean;
  selectedOption: string;
  responseMs: number;
}

/**
 * Renders exactly one gauntlet step for one
 * term. Session orchestration (the step pool, random interleaving, per-term
 * progress, dots) lives in gauntlet.ts + the session page; this component
 * is a "dumb" per-step view plus the side effects that belong to that step
 * (appending events). The exercise UIs themselves (McExercise,
 * TypedExercise) are event-free and exported for reuse by the review engine
 * (which has different event semantics: one final event per word).
 */
export function GauntletCard({
  member,
  lesson,
  step,
  mcPool,
  misses,
  onResolved,
  onKnown,
  onReported,
  commitResolution,
  commitKnown,
  commitUndoKnown,
  reportWriter,
  stepSequence,
  affirmationIndex = 0,
}: GauntletCardProps) {
  // Flag button overlays every step the same way (sibling of the step's own
  // interactive surface — never nested inside another <button>). The
  // Lakeland learn card places it with its own class.
  const renderFlag = (className?: string) => (
    <ReportErrorButton member={member} onReported={onReported} reportWriter={reportWriter} className={className} />
  );
  const flag = renderFlag();
  // The next build draws the graded steps too (LakelandSteps), once its
  // chunk is here: the flag and "Already knew" go into the step's own places.
  const { views } = useLakelandSteps();

  // Gauntlet event wrappers around the shared exercises. Each mc/typed
  // attempt logs analytical evidence. The final pass also appends the typed
  // graduation marker ({step:true}), which anchors pre-FSRS learning due time
  // but is deliberately excluded from FSRS replay.
  const finalStep = stepSequence[stepSequence.length - 1] === step.kind;
  const recordGraduation = useCallback(
    async (mode: "mc" | "typed", hintUsed = false) => {
      await appendReview({
        concept: member.nid,
        mode,
        rating: gradeForMisses(misses + (hintUsed ? 1 : 0)),
        payload: graduationStepPayload(getStoredImmediateReviewEnabled()),
      });
      // Graduation is evidence and a pre-FSRS due anchor. Rebuild derived
      // learning-step state; the ordinary eight-hour outcome initializes FSRS.
      invalidate();
    },
    [member.nid, misses]
  );

  const handleMcResult = useCallback(
    async (result: McAttemptResult) => {
      recordAttempt({
        concept: member.nid,
        payload: {
          context: "learn",
          mode: step.kind === "mc_fwd" ? "mc_fwd" : "mc_back",
          outcome: result.correct ? "correct" : "incorrect",
          ...(result.correct
            ? {}
            : { selected_distractor: boundedDistractor(result.selectedOption) }),
          response_ms: result.responseMs,
          graduation_misses: Math.min(100, misses),
          confirmed_failure: false,
        },
      });
      if (commitResolution) {
        await commitResolution({
          correct: result.correct,
          ...(result.correct && finalStep ? { graduationMode: "mc" as const } : {}),
        });
      } else {
        if (result.correct && finalStep) await recordGraduation("mc");
        onResolved(result.correct);
      }
    },
    [member.nid, step.kind, misses, finalStep, recordGraduation, onResolved, commitResolution]
  );

  const handleTypedResult = useCallback(
    async (result: TypedAttemptResult) => {
      recordAttempt({
        concept: member.nid,
        payload: {
          context: "learn",
          mode: "typed",
          outcome: result.correct ? "correct" : "incorrect",
          hint_used: result.hintUsed,
          typed_submissions: result.typedSubmissions,
          response_ms: result.responseMs,
          graduation_misses: Math.min(100, misses),
          confirmed_failure: false,
        },
      });
      if (commitResolution) {
        await commitResolution({
          correct: result.correct,
          ...(result.correct ? { graduationMode: "typed" as const } : {}),
          hintUsed: result.hintUsed,
        });
      } else {
        if (result.correct) {
          await recordGraduation("typed", result.hintUsed);
        }
        // Only graduation changes replayed scheduler state. Failed typed
        // attempts are step-history events and leave derived caches untouched.
        onResolved(result.correct);
      }
    },
    [member.nid, misses, recordGraduation, onResolved, commitResolution]
  );

  const handleFlipDone = useCallback(
    async (responseMs: number) => {
      if (step.kind !== "flip_fwd" && step.kind !== "flip_back") return;
      recordAttempt({
        concept: member.nid,
        payload: {
          context: "learn",
          mode: step.kind,
          outcome: "revealed",
          response_ms: responseMs,
          graduation_misses: Math.min(100, misses),
          confirmed_failure: false,
        },
      });
      if (commitResolution) await commitResolution({correct: true});
      else onResolved(true);
    },
    [member.nid, step.kind, misses, onResolved, commitResolution]
  );

  if (step.kind === "flip_fwd" || step.kind === "flip_back") {
    // FlipStep draws its own frame (today's card, or the Lakeland anchor in
    // the next build) and puts the flag in it. It stays a direct child of
    // what this returns (GauntletCard.analytics.test.tsx reads it there).
    return (
      <>
        <FlipStep
          member={member}
          lesson={lesson}
          forward={step.kind === "flip_fwd"}
          renderFlag={renderFlag}
          onDone={handleFlipDone}
          // Known on EVERY learning phase.
          onKnown={onKnown}
          commitKnown={commitKnown}
          commitUndoKnown={commitUndoKnown}
        />
      </>
    );
  }
  // The next build's learn steps keep See it's "I already know this word" in
  // one place at the bottom on every step; today's card
  // keeps its "Already knew" under the card.
  const known = views ? (
    <KnownButton
      member={member}
      onKnown={onKnown}
      commitKnown={commitKnown}
      commitUndoKnown={commitUndoKnown}
      quiet
      quietClassName={lakelandStyles.known}
      quietKeyClassName={lakelandStyles.kbd}
    />
  ) : (
    <KnownButton member={member} onKnown={onKnown} commitKnown={commitKnown} commitUndoKnown={commitUndoKnown} />
  );
  // The next build's step draws the flag and the button in its own places.
  const slots = views ? { flag: renderFlag(lakelandStyles.flag), known, learn: true } : {};
  const exercise = step.kind === "mc_fwd" || step.kind === "mc_back" ? (
    <McExercise
      member={member}
      lesson={lesson}
      forward={step.kind === "mc_fwd"}
      mcPool={mcPool}
      onResult={handleMcResult}
      affirmationIndex={affirmationIndex}
      {...slots}
    />
  ) : (
    <TypedExercise
      member={member}
      onResult={handleTypedResult}
      affirmationIndex={affirmationIndex}
      {...slots}
    />
  );
  if (views) return exercise;
  const lang = getEventLanguage();
  return (
    <div className={`${styles.exercise} relative flex flex-1 flex-col gap-2`}>
      <CardAudioButton
        member={member}
        step={step.kind === "mc_fwd" ? "choice-fwd" : step.kind === "mc_back" ? "choice-back" : "typed"}
        targetFirst={step.kind === "mc_fwd"}
        lang={lang}
        text={displayTarget(member, lang)}
      />
      {flag}
      {exercise}
      {known}
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* KNOWN BUTTON (shared)                                                  */
/* ---------------------------------------------------------------------- */

/** "Already knew" appends a mark_known
 *  event (no FSRS state created/touched) and invalidates the scheduler
 *  caches, then hands control back so the caller can retire the term/word.
 *  Shared by the gauntlet's flip_fwd step and the review engine's mc/typed
 *  appearances (ReviewCard has its own inline copy for the flip flow). */
export function KnownButton({
  member,
  onKnown,
  commitKnown,
  commitUndoKnown,
  shortcut = "5",
  quiet = false,
  quietClassName,
  quietKeyClassName,
  className,
}: {
  member: LessonMember;
  onKnown: () => void;
  commitKnown?: () => Promise<MarkKnownEvent>;
  commitUndoKnown?: CommitUndoKnown;
  shortcut?: "5" | "K";
  /** A text action beneath the thumb button, not a second card-sized button. */
  quiet?: boolean;
  /** The quiet action's own look (the Lakeland learn card). */
  quietClassName?: string;
  quietKeyClassName?: string;
  /** "Already knew" in the next build's look (the Lakeland graded steps). */
  className?: string;
}) {
  // Same double-tap latch as ReviewCard's grade bar (
  // 2026-07-08): one mark_known event per press, however fast the taps.
  const takenRef = useRef(false);
  const handleKnown = useCallback(async () => {
    if (takenRef.current) return;
    takenRef.current = true;
    let ev: MarkKnownEvent;
    try {
      ev = commitKnown
        ? await commitKnown()
        : await appendMarkKnown({ concept: member.nid });
    } catch (error) {
      // Integrated Learn already retained the exact operation and exposed
      // route-level Retry/Exit. Consume the expected UI callback rejection;
      // standalone callers retain their previous rejection behavior.
      if (commitKnown) return;
      throw error;
    }
    invalidate();
    // Bundle B: immediate Undo, through the session when there is one.
    showToast({
      message: "Marked “Already knew”",
      actionLabel: "Undo",
      stickyUntilNextAnswer: true,
      onAction: () => void undoKnownMark(ev, commitUndoKnown),
    });
    if (!commitKnown) onKnown();
  }, [member.nid, onKnown, commitKnown, commitUndoKnown]);

  // Hotkey 5 = Already knew, never while typing.
  // A focused button doesn't stop it (Continue has focus after an answer,
  // and the button is there after it too:).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (knownShortcutShouldIgnore(e)) return;
      const pressedShortcut =
        shortcut === "K" ? e.key.toLowerCase() === "k" : keyNumber(e) === 5;
      if (pressedShortcut) {
        e.preventDefault();
        void handleKnown();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleKnown, shortcut]);

  if (quiet) {
    return (
      <button
        type="button"
        onClick={handleKnown}
        aria-keyshortcuts={shortcut}
        data-toast-controls=""
        className={quietClassName ?? styles.knownQuiet}
      >
        <span>I already know this word</span>
        <span className={quietKeyClassName ?? styles.shortcutKey} aria-hidden="true"><kbd>{shortcut}</kbd></span>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={handleKnown}
      aria-keyshortcuts={shortcut}
      data-toast-controls=""
      className={className ?? `${styles.knownButton} chunky-card flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-2xl px-3 py-2 text-sm font-bold text-(--color-text-dim) transition-transform duration-75 active:scale-[.97] hover:bg-(--color-surface-raised)`}
    >
      <span>Already knew</span>
      <span className={styles.shortcutKey} aria-hidden="true"><kbd>{shortcut}</kbd></span>
      <KnownSchedulingHint />
    </button>
  );
}

export function genderKnownShortcut(member: LessonMember, language: string): "5" | "K" {
  const prompt = genderPrompt(member, language);
  return prompt && prompt.options.length >= 5 ? "K" : "5";
}

/* ---------------------------------------------------------------------- */
/* FLIP (touch points 1 + 2 — replaces the old single intro step)         */
/* ---------------------------------------------------------------------- */

/**
 * Two-stage flip exposure: flip_fwd shows the
 * target and reveals the English (plus full anatomy) on tap; flip_back
 * shows the English and reveals the target-side anatomy. A second tap
 * advances. Flip steps log nothing — pure exposure, not a recall attempt.
 */
function subscribeClassicAudio(_listener: () => void): () => void {
  return (): void => {};
}

function classicAudioClientSnapshot(): boolean {
  return true;
}

function classicAudioServerSnapshot(): boolean {
  return false;
}

/** One flip step (See it, Recall it). Exported for the Pattern card (PatternCard.tsx), which draws its fragment and example cards with it. */
export function FlipStep({
  member,
  lesson,
  forward,
  renderFlag,
  onDone,
  onKnown,
  commitKnown,
  commitUndoKnown,
}: {
  member: LessonMember;
  lesson: Lesson;
  forward: boolean;
  /** The card's report flag; a class replaces its corner placement. */
  renderFlag: (className?: string) => ReactNode;
  onDone: (responseMs: number) => void;
  onKnown?: () => void;
  commitKnown?: () => Promise<MarkKnownEvent>;
  commitUndoKnown?: CommitUndoKnown;
}) {
  useFocusPromptOnMount();
  const controlRegion = useRef<HTMLDivElement>(null);
  const lakeland = useNextBuild();
  // Preserve the classic server markup; audio mounts after hydration.
  const audioHydrated = useSyncExternalStore(
    subscribeClassicAudio,
    classicAudioClientSnapshot,
    classicAudioServerSnapshot,
  );
  // The card itself comes with the session's Lakeland views (LakelandSteps).
  const { views } = useLakelandSteps();
  const lang = getEventLanguage();
  const {state, update} = useExerciseCheckpoint(
    {kind: "learn_flip", nid: member.nid, forward},
    () => ({schema: 1, kind: "learn_flip", nid: member.nid, forward, revealed: false}),
  );
  const {revealed} = state;
  const reveal = useCallback(() => update(previous => ({...previous, revealed: true})), [update]);
  const startedAt = useRef(Date.now());
  const memberForms = canonicalForms(member);
  const exampleSentence = getExampleSentence(member);

  // Enter/Space flips, then advances.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (cardShortcutShouldIgnore(e) || !isConfirmKey(e) || e.defaultPrevented) return;
      e.preventDefault();
      if (revealed) onDone(Math.max(0, Math.min(600_000, Date.now() - startedAt.current)));
      else reveal();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [revealed, onDone, reveal]);

  const front = forward ? (
    <CardTargetText
      as="h2"
      lang={lang}
      member={member}
      className="text-[42px] font-extrabold leading-[1.15] tracking-tight"
    />
  ) : (
    <TeachingCueSide
      member={member}
      as="h2"
      className="text-[42px] font-extrabold leading-[1.15] tracking-tight"
    />
  );

  // Reveal = the full card anatomy (target + gloss + forms + synonyms +
  // example), both directions — same content the old intro step showed.
  // The word keeps its size and place; only what follows it arrives.
  const back = (
    <>
      <CardTargetText
        as="h2"
        lang={lang}
        member={member}
        className="text-[42px] font-extrabold leading-[1.15] tracking-tight"
      />
      <div className={styles.revealDetails}>
      {!registerVisible(member.rg, false) && <RegisterChip member={member} revealed />}
      <EnglishSide
        member={member}
        className="text-base font-medium text-(--color-text)"
      />
      <FormChips forms={memberForms} lang={lang} />
      <UsageFrameNote member={member} lang={lang} />
      {/* Learning cards omit synonyms. Review cards can show them. */}
      {exampleSentence && (
        <p className="max-w-xs rounded-2xl bg-(--color-surface-sunken) px-3.5 py-3 text-sm font-medium text-(--color-text-dim)">
          {exampleSentence}
        </p>
      )}
      </div>
    </>
  );

  const advance = () =>
    revealed
      ? onDone(Math.max(0, Math.min(600_000, Date.now() - startedAt.current)))
      : reveal();
  const primaryLabel = revealed ? "Continue" : forward ? "Show meaning" : "Show the word";

  if (lakeland && views) {
    // The next build, drawn by LakelandSteps; the
    // actions behave exactly as below.
    return (
      <views.SeeItView
        member={member}
        lesson={lesson}
        lang={lang}
        forward={forward}
        revealed={revealed}
        exampleSentence={exampleSentence}
        primaryLabel={primaryLabel}
        onAdvance={advance}
        flag={renderFlag(lakelandStyles.flag)}
        known={(onKnown || commitKnown) && (
          <KnownButton
            member={member}
            onKnown={onKnown ?? (() => undefined)}
            commitKnown={commitKnown}
            commitUndoKnown={commitUndoKnown}
            quiet
            quietClassName={lakelandStyles.known}
            quietKeyClassName={lakelandStyles.kbd}
          />
        )}
      />
    );
  }

  return (
    <div ref={controlRegion} className={`${styles.exercise} ${styles.thumbExercise} relative flex flex-1 flex-col`}>
      <ToastDock dock={controlRegion} actions={controlRegion} controls={CARD_CONTROLS_SELECTOR} />
      {audioHydrated && speechBuildEnabled() && !audioOffOnDevice() && (
        <div className="flex h-[44px] items-center">
          <CardAudioButton
            member={member}
            step={forward ? "flip-fwd" : "flip-back"}
            targetFirst={forward}
            answered={revealed}
            lang={lang}
            text={displayTarget(member, lang)}
            className="ml-3 flex h-[44px] w-[44px] items-center justify-center rounded-xl text-(--color-text-faint) hover:text-(--color-text)"
          />
        </div>
      )}
      {renderFlag()}
      <div className={`${styles.exercise} ${styles.thumbExercise} flex flex-1 flex-col gap-3`}>
        {/* The card still answers a tap anywhere; the labelled button below is
            the control (and the one in thumb reach), so the card stays out of
            the tab order. */}
        <div
          onClick={advance}
          data-revealed={revealed}
          className={`${styles.studyCard} ${styles.flipCard} ${styles.thumbCard} review-word-card chunky-card relative flex min-h-[280px] flex-1 flex-col items-center gap-4 overflow-hidden rounded-[18px] px-6 py-8 text-center`}
        >
          <span className="flex max-w-full flex-wrap items-center justify-center gap-1.5 px-[calc(48px-0.75rem)]">
            <PosChip member={member} />
            {/* Only a label shown before the reveal sits above the word. */}
            <RegisterChip member={member} revealed={false} />
          </span>
          {revealed ? back : front}
          <span
            aria-hidden
            className="absolute inset-x-0 bottom-0 h-[5px]"
            style={{
              background: "var(--color-card-accent)",
            }}
          />
        </div>
        <div className={styles.thumbActions} data-toast-controls="">
          <button
            type="button"
            onClick={advance}
            aria-keyshortcuts="Enter Space"
            className={styles.thumbPrimary}
          >
            <span>{primaryLabel}</span>
            <span className={styles.shortcutKey} aria-hidden="true"><kbd>Space</kbd></span>
          </button>
          {/*
           * Before and after the reveal, in the same place, so "Show
           * meaning" and "Continue" keep theirs too.
           */}
          {(onKnown || commitKnown) && (
            <KnownButton
              member={member}
              onKnown={onKnown ?? (() => undefined)}
              commitKnown={commitKnown}
              commitUndoKnown={commitUndoKnown}
              quiet
            />
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* MULTIPLE CHOICE (touch points 3 + 4)                                   */
/* ---------------------------------------------------------------------- */

const LANG_NAMES: Record<string, string> = {
  sv: "Swedish",
  fi: "Finnish",
  ru: "Russian",
  de: "German",
};

/**
 * Event-free 4-option MC exercise. `forward` = target shown, pick the
 * English gloss; reverse shows English and picks the target form.
 * `onResult(correct)` fires after the reveal beat — callers own event
 * appending (gauntlet: per-attempt step events; review engine: one final
 * event per word).
 */
export function McExercise({
  member,
  lesson,
  forward,
  mcPool,
  onResult,
  affirmationIndex = 0,
  flag,
  known,
  learn,
  authored,
  prompt,
}: {
  member: LessonMember;
  lesson: Lesson;
  forward: boolean;
  mcPool: McPoolEntry[];
  onResult: (result: McAttemptResult) => void;
  affirmationIndex?: number;
  /** The next build places the report flag and "Already knew" itself. */
  flag?: ReactNode;
  known?: ReactNode;
  /** A lesson's learn step (the next build): `known` stays, pinned at the bottom. */
  learn?: boolean;
  /** FRAGMENT-TYPING: an authored choice (2 to 4 options in their authored order), used as given: no pool, no shuffle. */
  authored?: { options: readonly string[]; correctIndex: number };
  /** FRAGMENT-TYPING: the line around the blank and the step's own instruction. */
  prompt?: FragmentPrompt;
}) {
  useTrackInputModality();
  const modalityRef = useRef<AnswerModality>("pointer");
  useFocusPromptOnMount();
  const { views } = useLakelandSteps();
  const lang = getEventLanguage();
  const controlRegion = useRef<HTMLDivElement>(null);
  const promptId = useId();
  // field is what the OPTIONS show: forward (target shown -> pick English)
  // means options are English glosses; reverse means options are target forms.
  const field: "en" | "target" = forward ? "en" : "target";
  useDisplayOverridesRevision();
  const rolledChoices = useMemo(
    () => (authored ? { options: [...authored.options], correctIndex: authored.correctIndex } : buildMcOptions(member, lesson.theme, mcPool, field)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [member.nid, forward]
  );
  const initial = useExerciseCheckpointInitial();
  const choices = useMemo(() => {
    if (authored || !initial || typeof initial !== "object" || Array.isArray(initial)) {
      return rolledChoices;
    }
    const saved = initial as Partial<SnapshotFor<"mc">>;
    if (
      saved.kind !== "mc" ||
      saved.nid !== member.nid ||
      saved.forward !== forward ||
      !Array.isArray(saved.options) ||
      saved.options.length !== 4 ||
      !Number.isInteger(saved.correctIndex) ||
      saved.correctIndex! < 0 ||
      saved.correctIndex! > 3 ||
      new Set(saved.options).size !== 4 ||
      (saved.options[saved.correctIndex!] !==
        rolledChoices.options[rolledChoices.correctIndex] &&
        (!forward || saved.options[saved.correctIndex!] !==
          teachingCue({ ...member, def: courseDef(member) })))
    ) {
      return rolledChoices;
    }
    return {
      options: [...saved.options],
      correctIndex: saved.correctIndex!,
    };
  }, [initial, member.nid, forward, rolledChoices]);

  const {state, update, restored} = useExerciseCheckpoint(
    {kind: "mc", nid: member.nid, forward, choices},
    () => ({schema: 1, kind: "mc", nid: member.nid, forward, ...choices, picked: null, result: null}),
  );
  const {correctIndex, picked, result} = state;
  const readOptionLabels = useMemo(
    () => bindMcOptionLabels(member, mcPool, {
      options: state.options,
      correctIndex,
    }, field),
    [member, mcPool, state.options, correctIndex, field]
  );
  const options = readOptionLabels();
  const restoredFeedback = useRef(restored && result !== null).current;
  const { shown, pending, reduced, style } = useMarkBeat(result, { skip: restoredFeedback });
  const startedAt = useRef(Date.now());
  const revealed = shown !== null;
  useRestoredAnswer(member, restoredFeedback);
  useAudioAnswered(member, revealed);

  const handlePick = useCallback(
    (i: number) => {
      update(previous => {
        if (previous.result || i < 0 || i >= previous.options.length) return previous;
        modalityRef.current = captureAnswerModality();
        return {...previous, picked: i, result: {
          correct: i === previous.correctIndex,
          selectedOption: previous.options[i],
          responseMs: Math.max(0, Math.min(600_000, Date.now() - startedAt.current)),
        }};
      });
    },
    [update]
  );

  const handleAdvance = useCallback(() => {
    if (result) onResult(result);
  }, [onResult, result]);

  // Number keys 1-4 (row + numpad) pick options.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (cardShortcutShouldIgnore(e)) return;
      if (result !== null) return;
      const n = keyNumber(e);
      if (n !== null && n >= 1 && n <= options.length && n <= 4) {
        e.preventDefault();
        handlePick(n - 1);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handlePick, options.length, result]);

  const hint = prompt ? prompt.instruction : forward ? "Pick the English meaning" : `Pick the ${LANG_NAMES[lang] ?? "target"} word`;
  if (views) {
    return (
      <views.ChooseView
        member={member}
        lesson={lesson}
        lang={lang}
        forward={forward}
        options={options}
        correctIndex={correctIndex}
        picked={picked}
        result={result}
        restored={restoredFeedback}
        affirmationIndex={affirmationIndex}
        hint={hint}
        onPick={handlePick}
        onAdvance={handleAdvance}
        modality={modalityRef.current}
        flag={flag}
        known={known}
        learn={learn}
        prompt={prompt}
      />
    );
  }

  const promptContent = forward ? (
    <CardTargetText
      as="h2"
      lang={lang}
      member={member}
      className="text-4xl font-extrabold leading-[1.15] tracking-tight"
    />
  ) : (
    <TeachingCueSide
      member={member}
      as="h2"
      id={prompt ? `${promptId}-cue` : undefined}
      className="text-4xl font-extrabold leading-[1.15] tracking-tight"
    />
  );

  return (
    <div ref={controlRegion} className={`${styles.exercise} flex flex-1 flex-col gap-3`} style={style}>
      <ToastDock dock={controlRegion} actions={controlRegion} controls={CARD_CONTROLS_SELECTOR} />
      <div className={`${styles.studyCard} ${styles.questionCard} chunky-card relative flex min-h-[180px] flex-col items-center justify-center gap-3 overflow-hidden rounded-[18px] px-6 py-8 text-center`}>
        <span className="flex max-w-full flex-wrap items-center justify-center gap-1.5 px-[calc(48px-0.75rem)]">
          <PosChip member={member} />
          <RegisterChip member={member} revealed={revealed} />
        </span>
        {promptContent}
        {prompt && <FragmentLine prompt={prompt} lang={lang} id={`${promptId}-line`} className="text-xl font-semibold leading-snug" />}
        <p className={`${styles.promptHint} text-xs font-medium text-(--color-text-faintest)`}>
          {hint}
        </p>
      </div>
      <div className={`${styles.choiceGrid} session-choice-grid mt-auto grid grid-cols-1 gap-2 pb-[max(8px,env(safe-area-inset-bottom))] sm:mt-0 sm:pb-0`} data-numbered-choices aria-label="Answer choices" role={prompt ? "group" : undefined} aria-describedby={prompt ? `${promptId}-cue ${promptId}-line` : undefined}>
        {options.map((opt, i) => {
          const isCorrectOpt = i === correctIndex;
          const isPicked = i === picked;
          let foreground: string | undefined;
          let highlight: string | undefined;
          if (revealed && isCorrectOpt) {
            foreground = "var(--color-grade-good-fg)";
            highlight = "var(--color-grade-good)";
          } else if (revealed && isPicked && !isCorrectOpt) {
            foreground = "var(--color-grade-again)";
            highlight = "var(--color-grade-again-bg)";
          }
          const markAnimation = !restoredFeedback && !reduced && highlight
            ? "answer-mark-in animate-[answer-mark-in_var(--lk-mark-ease)_ease-out_both]"
            : "";
          return (
            <button
              key={i}
              type="button"
              disabled={result !== null}
              onClick={() => handlePick(i)}
              data-choice-number={i + 1}
              data-lk-pressed={pending && isPicked ? "" : undefined}
              aria-pressed={pending && isPicked}
              data-reveal={revealed ? (isCorrectOpt ? "correct" : isPicked ? "picked" : "other") : undefined}
              aria-keyshortcuts={String(i + 1)}
              className={`${styles.choiceButton} relative isolate flex min-h-[44px] items-center gap-3 overflow-hidden rounded-2xl bg-(--color-surface-raised) px-4 py-3 text-left text-base font-semibold text-(--color-text) transition-transform duration-75 active:scale-[.98] ${pending && isPicked ? "scale-[.98] ring-2 ring-(--color-accent)" : ""}`}
            >
              {highlight && (
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-0 z-10 flex items-center gap-3 rounded-[inherit] px-4 py-3 ${markAnimation}`}
                  style={{ background: highlight, color: foreground }}
                >
                  <span className={`${styles.choiceNumber} flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-black/15 text-xs font-bold tabular-nums`}>
                    {i + 1}
                  </span>
                  <span className="min-w-0">
                    {!forward ? (
                      <TargetText lang={lang} text={opt} />
                    ) : (
                      displayGloss(opt)
                    )}
                  </span>
                </span>
              )}
              <span
                aria-hidden
                className={`${styles.choiceNumber} relative flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-black/15 text-xs font-bold tabular-nums`}
                style={{ color: "var(--color-text)" }}
              >
                {i + 1}
              </span>
              <span className="relative min-w-0 text-(--color-text)">
                {!forward ? (
                  <TargetText lang={lang} text={opt} />
                ) : (
                  displayGloss(opt)
                )}
              </span>
            </button>
          );
        })}
      </div>
      {shown && (
        <AnswerFeedback
          restored={restoredFeedback}
          submittedResponse={forward ? displayGloss(shown.selectedOption) : <TargetText lang={lang} text={shown.selectedOption} />}
          outcome={shown.correct ? "correct" : "wrong"}
          correctText={shown.correct ? "" : options[correctIndex]}
          modality={modalityRef.current}
          settleMs={reduced ? 0 : MARK_EASE_MS}
          correctResponse={
            shown.correct ? undefined : forward ? (
              options[correctIndex]
            ) : (
              <TargetText lang={lang} text={options[correctIndex]} />
            )
          }
          onAdvance={handleAdvance}
          affirmationIndex={affirmationIndex}
        />
      )}
      {shown && (
        <UsageFrameNote member={member} lang={lang} />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* TYPED (touch point 5)                                                  */
/* ---------------------------------------------------------------------- */

/**
 * Event-free typed exercise (English shown, type the target).:
 * - AUTO-COMPLETE: the answer is checked on every input change; the moment
 *  the normalized input matches the target (or any synonym) it is
 *  auto-accepted — no Enter needed. Enter/Check still submits (a wrong
 *  submit is a miss, as before). Restored (owner) after the
 *  calm pace of 09-27 had limited it to Quick review; the accepted answer
 *  is recorded as a Check would record it and rests until Continue.
 * - Case: forgiving (insensitive) unless the "Forgiving case" setting is
 *  OFF (src/lib/settings.ts). Diacritics strict in both modes.
 * - HINT: extends the input to the longest correct prefix of the CURRENT
 *  input plus the next correct character (bare target — stress marks are
 *  never typed). Max ONE hint: a second press marks the attempt WRONG,
 *  same as a wrong submit. Hint state resets per appearance (this
 *  component remounts per appearance via its key).
 * `onResult(correct, hintUsed)` fires after the reveal beat — callers own
 * event appending and hint-as-miss accounting.
 */
export function TypedExercise({
  member,
  onResult,
  affirmationIndex = 0,
  flag,
  known,
  learn,
  prompt,
}: {
  member: LessonMember;
  onResult: (result: TypedAttemptResult) => void;
  affirmationIndex?: number;
  /** The next build places the report flag and "Already knew" itself. */
  flag?: ReactNode;
  known?: ReactNode;
  /** A lesson's learn step (the next build): `known` stays, pinned at the bottom. */
  learn?: boolean;
  /**
   * FRAGMENT-TYPING: the step asks for one part of a line. The line is shown around the field, the field is named and
   * described by it and the cue, and `member` is the part alone (grading, Hint and the answer all read the part).
   */
  prompt?: FragmentPrompt;
}) {
  useTrackInputModality();
  const modalityRef = useRef<AnswerModality>("pointer");
  useFocusPromptOnMount();
  const { views } = useLakelandSteps();
  const controlRegion = useRef<HTMLDivElement>(null);
  const promptId = useId();
  const lang = getEventLanguage();
  const parts = cardTargetParts(member, lang);
  const correctText = [parts.article ?? parts.infinitiveMarker, parts.value].filter(Boolean).join(" ");
  const optionalPrefix =
    grammaticalArticle(member, lang) ??
    grammaticalInfinitiveMarker(member, lang);
  const hintTarget = bareTargetForTyping(member, lang);
  const {state, update, restored} = useExerciseCheckpoint(
    {kind: "typed", nid: member.nid, target: member.target, syns: member.syns, optionalPrefix, language: lang},
    () => ({
      schema: 1, kind: "typed", nid: member.nid,
      caseInsensitive: getStoredForgivingCase(), value: "", result: null,
      hintUsed: false, typedSubmissions: 0,
    }),
  );
  const {value, result, hintUsed} = state;
  const restoredFeedback = useRef(restored && result !== null).current;
  const [autoAccepted, setAutoAccepted] = useState(false);
  const { shown, pending, reduced, style } = useMarkBeat(result, { skip: restoredFeedback || autoAccepted });
  const inputRef = useRef<HTMLInputElement>(null);
  const startedAt = useRef(Date.now());
  const revealed = shown !== null;
  useRestoredAnswer(member, restoredFeedback);
  useAudioAnswered(member, revealed);
  const graceRef = useRef<ReturnType<typeof createAutoAcceptGrace> | null>(null);
  const composingRef = useRef(false);

  useEffect(() => { inputRef.current?.focus(); }, []);

  // Check's own verdict; typing reuses it to accept a match (lib/typedAutoAccept). The course language turns on its
  // optional subject pronouns (lib/proDrop, PRODROP-GRADING): word card, review and Pattern typed steps all grade here.
  const matches = useCallback<TypedAnswerMatch>((draft, caseInsensitive) =>
    checkTypedAnswer(draft, member.target, member.syns, caseInsensitive, {optionalPrefix, language: lang}),
  [member.target, member.syns, optionalPrefix, lang]);
  // Typing accepts the PRIMARY form only, at once, whatever longer synonym starts with it; a synonym is accepted on
  // Check or Enter. Check above still takes every accepted form.
  const acceptsNow = useCallback<TypedAnswerMatch>((draft: string, caseInsensitive: boolean) =>
    typedAnswerIsPrimary(draft, member.target, caseInsensitive, {optionalPrefix, language: lang}),
  [member.target, optionalPrefix, lang]);
  const elapsed = useCallback(() => Date.now() - startedAt.current, []);
  // The Enter pressed with the matching letter was meant as Check: hold it
  // briefly so it doesn't also Continue past the resting answer.
  const releaseEnter = useRef<(() => void) | null>(null);
  useEffect(() => () => releaseEnter.current?.(), []);
  const acceptingUpdate = useCallback((transition: (previous: SnapshotFor<"typed">) => SnapshotFor<"typed">) => {
    let accepted = false;
    update(previous => {
      const next = transition(previous);
      accepted = previous.result === null && next.result !== null && next.result.correct;
      return next;
    });
    if (accepted) {
      setAutoAccepted(true);
      modalityRef.current = captureAnswerModality();
      releaseEnter.current = holdEnterAfterAutoAccept(window);
    }
  }, [update]);

  useEffect(() => {
    const grace = createAutoAcceptGrace({
      quietMs: AUTO_ACCEPT_QUIET_MS,
      onAccept: (draft: string): void => {
        acceptingUpdate(previous =>
          previous.result === null &&
          previous.value === draft &&
          acceptsNow(previous.value, previous.caseInsensitive)
            ? checkTypedSnapshot(previous, matches, elapsed)
            : previous
        );
      },
    });
    graceRef.current = grace;
    const input = inputRef.current;
    const compositionStart = (): void => {
      composingRef.current = true;
      grace.compositionStart();
    };
    const compositionEnd = (): void => {
      composingRef.current = false;
      if (input) {
        grace.compositionEnd(input.value, acceptsNow(input.value, state.caseInsensitive));
      }
    };
    input?.addEventListener("compositionstart", compositionStart);
    input?.addEventListener("compositionend", compositionEnd);
    return () => {
      input?.removeEventListener("compositionstart", compositionStart);
      input?.removeEventListener("compositionend", compositionEnd);
      grace.dispose();
      if (graceRef.current === grace) graceRef.current = null;
      composingRef.current = false;
    };
  }, [acceptingUpdate, acceptsNow, matches, elapsed, state.caseInsensitive]);

  const handleAdvance = useCallback(() => {
    if (result) onResult(result);
  }, [onResult, result]);

  const handleChange = useCallback((next: string) => {
    update(previous => {
      if (previous.result) return previous;
      // Save the draft immediately; only its acceptance waits for quiet.
      const draft = typeIntoSnapshot(previous, next, () => false, elapsed);
      graceRef.current?.input(draft.value, acceptsNow(draft.value, draft.caseInsensitive));
      return draft;
    });
  }, [update, acceptsNow, elapsed]);

  const handleSubmit = useCallback((event?: React.FormEvent) => {
    event?.preventDefault();
    if (composingRef.current) return;
    graceRef.current?.cancel();
    modalityRef.current = captureAnswerModality();
    update(previous => checkTypedSnapshot(previous, matches, elapsed));
  }, [update, matches, elapsed]);

  const handleHint = useCallback(() => {
    if (composingRef.current) return;
    graceRef.current?.cancel();
    modalityRef.current = captureAnswerModality();
    update(previous => {
      if (previous.result) return previous;
      const draft = hintTypedSnapshot(previous,
        (value, caseInsensitive) => languageHint(lang).hintNextInput(value, hintTarget, caseInsensitive), () => false, elapsed);
      graceRef.current?.input(draft.value, draft.result === null && acceptsNow(draft.value, draft.caseInsensitive));
      return draft;
    });
    inputRef.current?.focus();
  }, [update, hintTarget, acceptsNow, elapsed, lang]);

  if (views) {
    return (
      <views.TypeView
        member={member}
        lang={lang}
        value={value}
        result={result}
        autoAccepted={autoAccepted}
        hintUsed={hintUsed}
        restored={restoredFeedback}
        affirmationIndex={affirmationIndex}
        inputRef={inputRef}
        onChange={handleChange}
        onSubmit={handleSubmit}
        onHint={handleHint}
        onAdvance={handleAdvance}
        modality={modalityRef.current}
        flag={flag}
        known={known}
        learn={learn}
        prompt={prompt}
      />
    );
  }

  return (
    <div ref={controlRegion} className={`${styles.exercise} flex flex-1 flex-col gap-3`} style={style}>
      <ToastDock dock={controlRegion} actions={controlRegion} controls={CARD_CONTROLS_SELECTOR} />
      <div className={`${styles.studyCard} ${styles.typedCard} chunky-card relative flex min-h-[220px] flex-1 flex-col items-center justify-center gap-4 overflow-hidden rounded-[18px] px-6 py-8 text-center`}>
        <span className="flex max-w-full flex-wrap items-center justify-center gap-1.5 px-[calc(48px-0.75rem)]">
          <span className={`${styles.promptMeta} rounded-full bg-(--color-surface-raised) px-3.5 py-1.5 text-xs font-bold text-(--color-text-dim)`}>
            {prompt ? prompt.instruction : "Type the word"}
          </span>
          <PosChip member={member} />
          <RegisterChip member={member} revealed={revealed} />
        </span>
        <TeachingCueSide
          member={member}
          as="h2"
          id={prompt ? `${promptId}-cue` : undefined}
          className="text-3xl font-extrabold leading-[1.15] tracking-tight"
        />
        {prompt && <FragmentLine prompt={prompt} lang={lang} id={`${promptId}-line`} className="text-xl font-semibold leading-snug" />}
        {!revealed ? (
          <form onSubmit={handleSubmit} className={`${styles.typedForm} flex w-full max-w-xs flex-col gap-2`}>
            <input
              ref={inputRef}
              type="text"
              lang={lang}
              aria-label={prompt ? prompt.field : "Type the word"}
              aria-describedby={prompt ? `${promptId}-cue ${promptId}-line` : undefined}
              inputMode="text"
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              maxLength={4096}
              value={value}
              readOnly={pending}
              onChange={(e) => handleChange(e.target.value)}
              placeholder="Type here…"
              className={`${styles.typedInput} min-h-[44px] w-full rounded-2xl border-2 border-(--color-card-border) bg-(--color-surface-sunken) px-4 py-3 text-center text-lg font-semibold text-(--color-text) outline-none focus:border-(--color-accent)`}
            />
            <div className={`${styles.actionRow} review-action-row flex gap-2`}>
              <button
                type="button"
                onClick={handleHint}
                disabled={pending}
                className={`${styles.secondaryButton} min-h-[44px] flex-1 rounded-2xl border border-(--color-border-hairline) px-4 py-2 text-sm font-bold transition-transform duration-75 active:scale-[.97] ${
                  hintUsed
                    ? "text-(--color-grade-hard)"
                    : "text-(--color-text-dim) hover:bg-(--color-surface-raised)"
                }`}
                title={hintUsed ? "Another hint counts as a miss" : "Fill in the next letter"}
              >
                Hint
              </button>
              <button
                type="submit"
                disabled={pending || !value.trim()}
                className={`${styles.primaryButton} primary-action min-h-[44px] flex-1 rounded-2xl px-6 py-2 text-sm font-extrabold text-(--color-on-accent) disabled:opacity-40`}
                style={{ background: "var(--color-accent-gradient)" }}
              >
                Check
              </button>
            </div>
          </form>
        ) : shown ? (
          <>
          <UsageFrameNote member={member} lang={lang} />
          <AnswerFeedback
            restored={restoredFeedback}
            submittedResponse={<span lang={lang}>{value || "No answer"}</span>}
            outcome={shown.correct ? "correct" : "wrong"}
            correctText={shown.correct ? "" : correctText}
            modality={modalityRef.current}
            settleMs={reduced ? 0 : MARK_EASE_MS}
            typing
            correctResponse={
              shown.correct ? undefined : (
                <TargetText lang={lang} text={correctText} className="text-xl font-extrabold text-(--color-text)" />
              )
            }
            onAdvance={handleAdvance}
            affirmationIndex={affirmationIndex}
          />
          </>
        ) : null}
      </div>
    </div>
  );
}

/** Directionless grammatical-feature exercise. It records evidence and
 * requeues misses, but the review engine deliberately keeps it outside FSRS. */
export function GenderExercise({
  member,
  onResult,
  affirmationIndex = 0,
  language: languageOverride,
  flag,
  known,
}: {
  member: LessonMember;
  onResult: (result: GenderAttemptResult) => void;
  affirmationIndex?: number;
  language?: string;
  /** The next build places the report flag and "Already knew" itself. */
  flag?: ReactNode;
  known?: ReactNode;
}) {
  useTrackInputModality();
  const modalityRef = useRef<AnswerModality>("pointer");
  useFocusPromptOnMount();
  const { views } = useLakelandSteps();
  const controlRegion = useRef<HTMLDivElement>(null);
  const language = languageOverride ?? getEventLanguage();
  const prompt = genderPrompt(member, language);
  const {state, update, restored} = useExerciseCheckpoint(
    {kind: "gender", nid: member.nid, prompt},
    () => ({schema: 1, kind: "gender", nid: member.nid, result: null}),
  );
  const {result} = state;
  useAudioAnswered(member, result !== null);
  const restoredFeedback = useRef(restored && result !== null).current;
  useRestoredAnswer(member, restoredFeedback);
  const startedAt = useRef(Date.now());
  const handleAdvance = useCallback(() => {
    if (result) onResult(result);
  }, [onResult, result]);

  if (!prompt) return null;

  const selected = result?.selectedOption ?? null;
  const genderNote = member.gender_note_en?.trim();
  const articleChoices = prompt.options.every((option) => option.length <= 4);
  const choose = (option: string) => {
    modalityRef.current = captureAnswerModality();
    update(previous => previous.result ? previous : {...previous, result: {
      correct: isAcceptedGenderAnswer(prompt, option),
      selectedOption: option,
      responseMs: Math.max(0, Math.min(600_000, Date.now() - startedAt.current)),
    }});
  };
  if (views) {
    return (
      <views.ArticleView
        member={member}
        lang={language}
        question={genderQuestionTarget(member, language)}
        options={prompt.options}
        answer={prompt.answer}
        alternates={prompt.alternates}
        selected={selected}
        result={result}
        restored={restoredFeedback}
        affirmationIndex={affirmationIndex}
        label={articleChoices ? "Choose the article" : "Choose the gender"}
        groupLabel={articleChoices ? "Article choices" : "Gender choices"}
        onChoose={choose}
        onAdvance={handleAdvance}
        modality={modalityRef.current}
        flag={flag}
        known={known}
      />
    );
  }
  return (
    <div ref={controlRegion} className={`${styles.exercise} flex flex-1 flex-col gap-3`}>
      <ToastDock dock={controlRegion} actions={controlRegion} controls={CARD_CONTROLS_SELECTOR} />
      <div className={`${styles.studyCard} ${styles.genderCard} chunky-card flex min-h-[240px] flex-1 flex-col items-center justify-center gap-4 rounded-[18px] px-6 py-8 text-center`}>
        <span className={`${styles.promptMeta} rounded-full bg-(--color-surface-raised) px-3.5 py-1.5 text-xs font-bold text-(--color-text-dim)`}>
          {articleChoices ? "Choose the article" : "Choose the gender"}
        </span>
        <TargetText
          as="h2"
          lang={language}
          text={genderQuestionTarget(member, language)}
          className="text-[42px] font-extrabold leading-[1.15] tracking-tight"
        />
        <TeachingCueSide
          member={member}
          className="text-sm font-medium text-(--color-text-dim)"
        />
        <div className={`${styles.genderOptions} grid w-full max-w-sm gap-2 ${prompt.options.length <= 3 ? "grid-cols-3" : "grid-cols-2"}`} data-numbered-choices aria-label={articleChoices ? "Article choices" : "Gender choices"}>
          {prompt.options.map((option, index) => {
            const revealed = selected !== null;
            const correct = option === prompt.answer
              || ((prompt.alternates ?? []).includes(option) && option === selected);
            const chosen = option === selected;
            return (
              <button
                key={option}
                type="button"
                disabled={revealed}
                onClick={() => choose(option)}
                data-choice-number={index + 1}
                aria-keyshortcuts={String(index + 1)}
                className={`${styles.genderButton} min-h-[52px] rounded-2xl px-3 py-2 text-sm font-extrabold transition-transform active:scale-[.96] ${
                  revealed && correct
                    ? "bg-(--color-grade-good-bg) text-(--color-grade-good)"
                    : revealed && chosen
                      ? "bg-(--color-grade-again-bg) text-(--color-grade-again)"
                      : "bg-(--color-surface-raised) text-(--color-text)"
                }`}
              >
                <span aria-hidden className="mr-2 text-xs font-extrabold tabular-nums text-(--color-text-faint)">{index + 1}</span>
                {option.replaceAll("-", " ")}
              </button>
            );
          })}
        </div>
        {result && (
          <>
            <AnswerFeedback
              restored={restoredFeedback}
              submittedResponse={result.selectedOption.replaceAll("-", " ")}
              outcome={result.correct ? "correct" : "wrong"}
              correctText={result.correct ? "" : prompt.answer.replaceAll("-", " ")}
              modality={modalityRef.current}
              correctResponse={
                result.correct ? undefined : prompt.answer.replaceAll("-", " ")
              }
              onAdvance={handleAdvance}
              affirmationIndex={affirmationIndex}
            />
            {genderNote ? (
              <p className="text-sm font-medium text-(--color-text-dim)" data-lk-gender-note="" lang="en">{genderNote}</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Progress dots (per-term gauntlet step indicator — 5 per term)          */
/* ---------------------------------------------------------------------- */

export function GauntletSteps({
  current,
  completed,
  sequence = STEP_SEQUENCE,
  lakeland = false,
  labels = GAUNTLET_STEP_LABELS,
}: {
  current: GauntletStepKind;
  completed: GauntletStepKind[];
  sequence?: readonly GauntletStepKind[];
  /** The step names; a Pattern card names its steps itself (PatternCard.tsx). */
  labels?: Readonly<Record<GauntletStepKind, string>>;
  /** The next build: the label is the word anchor's eyebrow. */
  lakeland?: boolean;
}) {
  // WORD-CARD-SPACING: no visible step label; the dashes are the cue. The step's name is for
  // screen readers: this live paragraph and the step list's accessible name.
  const announcement = gauntletStepAnnouncement(current, sequence, labels);
  return (
    <div className={lakeland ? lakelandStyles.steps : `${styles.exercise} flex flex-col gap-2`}>
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
      {/* The step meter, in both looks (WORD-CARD-SPACING: with the label hidden it is the old look's only visible
          step cue too): a look-family form in Lakeland (a bar per step in Storybook, a cell per step in Retro), a row
          of bars in the old look. The list below says the same in words. */}
      <span aria-hidden="true" data-look-meter="" className={lakeland ? undefined : "flex gap-2"}>
        {sequence.map((kind) => {
          const on = kind === current || completed.includes(kind);
          return (
            <span
              key={kind}
              data-on={on ? "" : undefined}
              className={lakeland ? undefined : `block h-1.5 min-w-0 flex-1 rounded-full ${on ? "bg-(--color-accent-pop)" : "bg-(--color-surface-raised)"}`}
            />
          );
        })}
      </span>
      <ol aria-label={announcement} data-lk-ticker="" className="sr-only">
        {sequence.map((kind, index) => {
          const done = completed.includes(kind);
          const isCurrent = kind === current;
          return (
            <li
              key={kind}
              aria-current={isCurrent ? "step" : undefined}
              className="min-w-0 flex-1"
            >
              <span
                aria-hidden="true"
                className={`block h-1.5 rounded-full ${
                  done || isCurrent
                    ? "bg-(--color-accent-pop)"
                    : "bg-(--color-surface-raised)"
                }`}
              />
              <span className="sr-only">
                Step {index + 1}: {labels[kind]}
                {isCurrent ? ", current" : done ? ", complete" : ""}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function getExampleSentence(member: LessonMember): string | null {
  const extras = member.extras;
  if (!extras || typeof extras !== "object") return null;
  const example = (extras as Record<string, unknown>).example;
  return typeof example === "string" && example.trim() ? example : null;
}
