"use client";
import { KEY_FLIP_HINT, TOUCH_FLIP_HINT } from "@/lib/flipHint";
import { primaryExample } from "@/lib/cardExample";
import { useFocusPromptOnMount } from "@/lib/announce";

import { createContext, useContext, useEffect, useMemo, useState, useCallback, useRef, useSyncExternalStore, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { Lesson, LessonMember } from "@/lib/content";
import { displayTarget } from "@/lib/content";
import { CardForms } from "@/components/CardLines";
import { CardAudioButton } from "@/components/CardAudioButton";
import { audioOffOnDevice } from "@/lib/audio/armed";
import { useRestoredAnswer } from "@/lib/audio/restoredAnswer";
import { speechBuildEnabled } from "@/lib/audio/browserSpeech";
import { appendReview, appendMarkKnown, getEventLanguage, type MarkKnownEvent, type Rating, type ReviewMode, type ReviewStepPayload } from "@/lib/events";
import {
  applyLocalReview,
  invalidate,
  previewIntervals,
  previewLearningStepIntervals,
} from "@/lib/scheduler";
import { showToast } from "@/lib/toast";
import { knownMarkedMessage } from "@/lib/alreadyKnownTiers";
import { getStoredAlreadyKnownScheduling } from "@/lib/settings";
import { undoKnownMark, type CommitUndoKnown } from "@/lib/knownUndo";
import { CardTargetText } from "@/components/CardTargetText";
import { KnownSchedulingHint } from "@/components/KnownSchedulingHint";
import { FormChips } from "@/components/FormChips";
import { AnswerFeedback } from "@/components/AnswerFeedback";
import { CARD_CONTROLS_SELECTOR, ToastDock } from "@/components/ToastDock";
import { usePace } from "@/components/Pace";
import { useStudyPace } from "@/hooks/useStudyPace";
import { useReadingPause } from "@/hooks/useReadingPause";
import { useTrackInputModality } from "@/hooks/useTrackInputModality";
import { againPauseMs } from "@/lib/studyPace";
import { useExerciseCheckpoint } from "@/components/ExerciseCheckpoint";
import { ReportErrorButton } from "@/components/ReportError";
import { hasUsageNote, RegisterChip, UsageFrameNote, UsageNoteSlot } from "@/components/WordUsageNotes";
import { NatureCardScenery } from "@/components/NatureCardScenery";
import EnglishSide, { TeachingCueSide } from "@/components/EnglishSide";
import styles from "@/components/ForestStudy.module.css";
import lakelandStyles from "@/components/LakelandLesson.module.css";
import { useLakelandSteps } from "@/components/LakelandSessionViews";
import { reviewShortcutShouldIgnore, isConfirmKey, keyNumber } from "@/lib/hotkeys";
import {
  dismissReviewRatingExplainer,
  reviewRatingExplainerDismissed,
} from "@/lib/reviewExplainer";
import { PRODUCT } from "@/lib/product";

export interface ReviewCardProps {
  member: LessonMember;
  lesson: Lesson;
  direction: ReviewMode; // 'flip_fwd' (target -> English) | 'flip_back' (English -> target)
  onGraded: (rating: Rating) => void;
  /** Called when the card is dismissed via the "Already knew" button:
   *  advances the session like onGraded, but no FSRS review event is
   *  recorded — a mark_known event is appended instead. */
  onKnown: () => void;
  /** Called after an error report is filed (report_error event already
   *  appended): advance the session past the now-hidden card. */
  onReported: () => void;
  /** Whether a flip self-grade feeds FSRS. Default true (normal scheduled
   *  reviews). The Library's ahead-of-schedule PRACTICE passes false: the
   *  grade is still logged (append-only, syncs + replays across devices) but
   *  marked `payload.step` so scheduler.ts's `isReplayableEvent` excludes it
   *  from FSRS replay — rehearsing a non-due card must never move its due
   *  date. Named learning steps show their own schedule; ordinary practice
   *  stays unlabeled because it does not change scheduling. See the session
   *  decision comment in src/app/session/[lessonId]/SessionPageClient.tsx. */
  record?: boolean;
  /** Typed evidence marker for a scheduled pre-FSRS review. */
  stepPayload?: ReviewStepPayload;
  affirmationIndex?: number;
  /** Integrated durable sessions commit the grade/event/checkpoint together. */
  commitGrade?: (rating: Rating) => Promise<void>;
  /** Integrated durable sessions commit Known and queue retirement together. */
  commitKnown?: () => Promise<MarkKnownEvent>;
  /** The toast's Undo, committed by the integrated session. */
  commitUndoKnown?: CommitUndoKnown;
  /** Integrated durable sessions commit report and queue retirement together. */
  reportWriter?: Parameters<typeof ReportErrorButton>[0]["reportWriter"];
  /** The next four are for a card that is not a word (ReviewExtraCard). The texts under the grades, instead of the word's own. */
  intervals?: Record<Rating, string>;
  /** Stands in the report button's place. */
  flag?: (className?: string) => ReactNode;
  /** The button under the grades (key 5), instead of the one for a known word. Null: none. */
  secondary?: ReviewSecondary | null;
  /** What the card's texts call it. */
  subject?: string;
}

export interface ReviewSecondary {
  readonly label: string;
  readonly onPress: () => void;
}

export function reviewScheduleExplainer(
  record: boolean,
  stepPayload?: ReviewStepPayload,
  subject = "word",
): string {
  if (record || stepPayload?.learning_step)
    return `Your choice sets when this ${subject} returns.`;
  return "Practice does not change your schedule.";
}

export async function gradeIntervalsForReview(
  nid: string,
  record: boolean,
  stepPayload?: ReviewStepPayload,
  now?: Date
): Promise<Record<Rating, string> | null> {
  if (record) {
    return now === undefined ? previewIntervals(nid) : previewIntervals(nid, now);
  }
  if (stepPayload?.learning_step === "immediate_review") {
    return previewLearningStepIntervals(
      "immediate_review",
      now
    ) as Record<Rating, string>;
  }
  return null;
}

/** The review rating guide, shared by every review kind and the session's ⋯ menu. */
export interface ReviewRatingGuideState {
  open: boolean;
  show: () => void;
  hide: () => void;
  available: boolean;
  setAvailable: Dispatch<SetStateAction<boolean>>;
}

const ReviewRatingGuideContext = createContext<ReviewRatingGuideState | null>(null);

export function useReviewRatingGuide(): ReviewRatingGuideState | null {
  return useContext(ReviewRatingGuideContext);
}

export function ReviewRatingGuideProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState(true);
  const show = useCallback(() => setOpen(true), []);
  const hide = useCallback(() => setOpen(false), []);
  const value = useMemo(() => ({ open, show, hide, available, setAvailable }), [open, show, hide, available]);
  return <ReviewRatingGuideContext.Provider value={value}>{children}</ReviewRatingGuideContext.Provider>;
}

/**
 * Got it, remembered for this page too: where storage refuses the write, the
 * guide (a screen of its own in the next build) must not come back before
 * every later card of the session.
 */
let ratingGuideDismissedHere = false;

function subscribeAudioMount(_listener: () => void): () => void {
  return (): void => {};
}

function audioMountClient(): boolean {
  return true;
}

function audioMountServer(): boolean {
  return false;
}

/**
 * Card layout:
 * - primary lemma LARGE (target word forward, English gloss backward)
 * - beneath, smaller: canonical forms from extras if present
 * - synonyms (syns) shown as a visually secondary sub-field; any synonym
 *   counts as correct (self-graded, so this is informational here)
 * - example sentence, omitted when absent
 *
 * Backward card: notion gloss (English) is the front; the back reveals the
 * FULL target-side anatomy (lemma + forms + synonyms).
 */
export function ReviewCard(props: ReviewCardProps) {
  return <ReviewCardAppearance key={props.member.nid + ":" + props.direction} {...props} />;
}

function ReviewCardAppearance({ member, lesson, direction, onGraded, onKnown, onReported, record = true, stepPayload, affirmationIndex = 0, commitGrade, commitKnown, commitUndoKnown, reportWriter, intervals: ownIntervals, flag, secondary, subject = "word" }: ReviewCardProps) {
  useFocusPromptOnMount();
  useTrackInputModality();
  const controlRegion = useRef<HTMLDivElement>(null);
  // The next build draws the card as the See-it card in review (LakelandSteps).
  const { views } = useLakelandSteps();
  const ratingGuideMenu = useContext(ReviewRatingGuideContext);
  // Audio reads the device after hydration, so the server markup stays unchanged.
  const audioMounted = useSyncExternalStore(subscribeAudioMount, audioMountClient, audioMountServer);
  const forward = direction === "flip_fwd";
  const {state, update, restored} = useExerciseCheckpoint(
    {kind: "review_flip", nid: member.nid, forward},
    () => ({schema: 1, kind: "review_flip", nid: member.nid, forward, flipped: false, feedbackRating: null}),
  );
  const {flipped, feedbackRating} = state;
  const restoredFeedback = useRef(restored && feedbackRating !== null).current;
  useRestoredAnswer(member, restoredFeedback);
  const [wordIntervals, setIntervals] = useState<Record<Rating, string> | null>(null);
  const intervals = ownIntervals ?? wordIntervals;
  const hasOwnIntervals = ownIntervals !== undefined;
  // Read at once (the card only ever renders in the browser, after the
  // session loads): the next build shows the guide instead of the card, so
  // the card must not show first and then give way to it.
  const [showRatingExplainer, setShowRatingExplainer] = useState(() => {
    if (typeof window === "undefined" || ratingGuideDismissedHere) return false;
    try {
      return !reviewRatingExplainerDismissed(window.localStorage);
    } catch {
      return true;
    }
  });
  const setGuideAvailable = ratingGuideMenu?.setAvailable;
  const lang = getEventLanguage();

  // Interval previews: always shown once available, so fetch as
  // soon as this card mounts rather than waiting for the flip. Skipped for
  // non-recording practice — the grade won't reschedule, so a preview of
  // "what the next interval would be" would be a lie.
  useEffect(() => {
    if (hasOwnIntervals) return;
    let cancelled = false;
    setIntervals(null);
    void gradeIntervalsForReview(
      member.nid,
      record,
      stepPayload
    ).then((result) => {
      if (!cancelled) setIntervals(result);
    });
    return () => {
      cancelled = true;
    };
  }, [hasOwnIntervals, member.nid, record, stepPayload]);

  // Calm pace: "Again" keeps the answer up. The
  // card stays turned until Continue, which commits the grade; nothing is
  // committed before then, so a reload simply asks again. Quick review, and
  // every other grade, moves on at once.
  const { quick } = usePace();
  const pace = useStudyPace();
  const [againHeld, setAgainHeld] = useState(false);
  useEffect(() => {
    if (!setGuideAvailable) return;
    setGuideAvailable(Boolean(views) && feedbackRating === null && !againHeld && !showRatingExplainer);
    return () => setGuideAvailable(true);
  }, [setGuideAvailable, views, feedbackRating, againHeld, showRatingExplainer]);
  const flip = useCallback(() => {
    if (againHeld) return;
    update(previous => previous.feedbackRating !== null
      ? previous : {...previous, flipped: !previous.flipped});
  }, [update, againHeld]);
  const dismissRatingExplainer = useCallback(() => {
    ratingGuideDismissedHere = true;
    try {
      dismissReviewRatingExplainer(window.localStorage);
    } catch {
      // Storage refused: this page still remembers it (ratingGuideDismissedHere).
    }
    setShowRatingExplainer(false);
  }, []);

  // One outcome per card: a double tap on a grade
  // button before appendReview resolves would append TWO replayable FSRS
  // events into the append-only log — permanent scheduling corruption. The
  // synchronous ref latches on the first tap; the card remounts per
  // appearance, resetting it.
  const outcomeTakenRef = useRef(feedbackRating !== null);

  const commitGradeNow = useCallback(
    async (rating: Rating) => {
      if (outcomeTakenRef.current) return;
      outcomeTakenRef.current = true;
      if (commitGrade) {
        try {
          await commitGrade(rating);
        } catch {
          // The durable session owns the visible Retry/Exit error state and
          // retains this outcome latch for its immutable operation retry.
          return;
        }
        // The runtime already persisted this exact committed snapshot and its
        // receipt. A grade is the learner's own deliberate choice, so it moves
        // on at once. The session itself advances Again (1).
        if (rating >= 2) onGraded(rating);
        return;
      }
      // Non-recording practice (record=false): tag the event `step` so FSRS
      // replay skips it — the log stays append-only and syncs, but the card's
      // schedule is untouched.
      const ev = await appendReview({
        concept: member.nid,
        mode: direction,
        rating,
        ...(record ? {} : { payload: stepPayload ?? { step: true } }),
      });
      if (record) applyLocalReview(ev);
      else if (stepPayload?.learning_step) invalidate();
      onGraded(rating);
    },
    [commitGrade, member.nid, direction, onGraded, record, stepPayload]
  );

  const handleGrade = useCallback(async (rating: Rating) => {
    if (rating === 1 && !quick && !againHeld) {
      if (!outcomeTakenRef.current) setAgainHeld(true);
      return;
    }
    await commitGradeNow(rating);
  }, [quick, againHeld, commitGradeNow]);

  const handleFeedbackAdvance = useCallback(() => {
    if (feedbackRating !== null) onGraded(feedbackRating);
  }, [feedbackRating, onGraded]);

  const handleKnown = useCallback(async () => {
    if (outcomeTakenRef.current) return;
    outcomeTakenRef.current = true;
    // No FSRS event: mark_known is a parallel "known" signal (scheduler.ts
    // knownMarkedSet), not a review outcome. Still invalidate so dueNids/
    // knownSet reflect the new mark_known event on the very next read.
    let ev: MarkKnownEvent;
    if (commitKnown) {
      try {
        ev = await commitKnown();
      } catch {
        // The durable session already exposed Retry/Exit and owns the frozen
        // operation. Keep the latch claimed so another tap cannot remint it.
        return;
      }
    } else {
      // Standalone callers keep their existing rejection behavior.
      ev = await appendMarkKnown({ concept: member.nid });
      invalidate();
    }
    // Immediate Undo, through the session when there is one. The
    // marked event carries its language, so an Undo that outlives the session
    // (its language lock) still lands in the right partition. See lib/toast.ts.
    showToast({
      message: knownMarkedMessage(getStoredAlreadyKnownScheduling()),
      actionLabel: "Undo",
      stickyUntilNextAnswer: true,
      onAction: () => void undoKnownMark(ev, commitUndoKnown),
    });
    if (!commitKnown) onKnown();
  }, [member.nid, onKnown, commitKnown, commitUndoKnown]);

  /** The button under the grades: its own action where the card gives one, and then never "known". */
  const handleSecondary = useCallback(() => {
    if (secondary === undefined) void handleKnown();
    else if (secondary !== null && !outcomeTakenRef.current) {
      outcomeTakenRef.current = true;
      secondary.onPress();
    }
  }, [handleKnown, secondary]);

  // Keyboard: Enter/Space flips; after the flip
  // 1-4 grade (row + numpad) and 5 = Already knew. Never while typing (report
  // modal note field).
  // The next build teaches the rating guide on a screen of its own before the
  // card turns (LakelandSteps' ReviewFlipView): Enter/Space is its Got it, and
  // nothing flips or grades the card behind it.
  const guideFirst = Boolean(views) && showRatingExplainer && feedbackRating === null;
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (reviewShortcutShouldIgnore(e)) return;
      if (guideFirst) {
        if (isConfirmKey(e)) {
          e.preventDefault();
          dismissRatingExplainer();
        }
        return;
      }
      if (!flipped) {
        if (isConfirmKey(e)) {
          e.preventDefault();
          flip();
        }
        return;
      }
      if (againHeld) {
        if (isConfirmKey(e) || (pace !== "fast" && pace !== "veryfast" && keyNumber(e) === 1)) {
          e.preventDefault();
          void commitGradeNow(1);
        }
        return;
      }
      const n = keyNumber(e);
      if (n === null) return;
      e.preventDefault();
      if (n <= 4) void handleGrade(n as Rating);
      else handleSecondary();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [guideFirst, dismissRatingExplainer, flipped, flip, handleGrade, handleSecondary, againHeld, commitGradeNow, pace]);

  const example = primaryExample(member);
  const exampleSentence = example?.text ?? null;

  const isForward = direction === "flip_fwd";
  if (views) {
    return (
      <views.ReviewFlipView
        reserveInterval={record || stepPayload?.learning_step === "immediate_review"}
        member={member}
        lesson={lesson}
        lang={lang}
        forward={isForward}
        flipped={flipped}
        example={example}
        feedbackRating={feedbackRating}
        againHeld={againHeld}
        intervals={intervals}
        showGuide={showRatingExplainer}
        guideNote={reviewScheduleExplainer(record, stepPayload, subject)}
        restored={restoredFeedback}
        affirmationIndex={affirmationIndex}
        onFlip={flip}
        onGrade={(rating) => void handleGrade(rating)}
        onKnown={handleSecondary}
        secondary={secondary}
        subject={subject}
        onAgainContinue={() => void commitGradeNow(1)}
        onFeedbackAdvance={handleFeedbackAdvance}
        onDismissGuide={dismissRatingExplainer}
        flag={feedbackRating !== null ? null : flag ? flag(lakelandStyles.flag) : (
          <ReportErrorButton member={member} onReported={onReported} reportWriter={reportWriter} className={lakelandStyles.flag} />
        )}
      />
    );
  }
  // Forward: front = target lemma only. Backward: front = English gloss only.
  const frontContent = isForward ? (
    <CardTargetText
      as="h2"
      lang={lang}
      member={member}
      className="text-[42px] font-extrabold leading-[1.15] tracking-tight"
    />
  ) : (
    <TeachingCueSide
      member={member}
      lang={lang}
      as="h2"
      className="text-[42px] font-extrabold leading-[1.15] tracking-tight"
    />
  );

  // Both directions reveal the full target-side anatomy on the back,
  // plus the English gloss for forward cards.
  const backContent = (
    <div className={`${styles.exercise} flex w-full flex-col items-center gap-3 text-center`}>
      <CardTargetText
        as="h2"
        lang={lang}
        member={member}
        className="text-3xl font-extrabold leading-[1.15] text-(--color-text)"
      />
      {isForward ? null : (
        <EnglishSide
          member={member}
          lang={lang}
          className="text-sm text-(--color-text-dim)"
          subClassName="text-xs text-(--color-text-faint)"
        />
      )}
      <CardForms member={member} lang={lang}>{(forms) => <FormChips forms={forms} lang={lang} />}</CardForms>
      {PRODUCT.flags.synonyms && member.syns.length > 0 && (
        <div>
          <p className="mb-1 text-[10px] font-extrabold tracking-[0.14em] text-(--color-text-faint)">
            ALSO COUNTS
          </p>
          <p className="text-sm">
            <span lang={lang} className="font-extrabold text-(--color-accent-pop)">
              {member.syns.join(", ")}
            </span>
          </p>
        </div>
      )}
      {isForward && (
        <EnglishSide
          member={member}
          lang={lang}
          className="text-base font-medium text-(--color-text)"
        />
      )}
      <UsageFrameNote member={member} lang={lang} />
      {exampleSentence && (
        <p lang={lang} className="max-w-xs rounded-2xl bg-(--color-surface-sunken) px-3.5 py-3 text-sm font-medium text-(--color-text-dim)">
          {exampleSentence}
        </p>
      )}
    </div>
  );

  return (
    <div ref={controlRegion} className="relative flex flex-1 flex-col gap-3">
      <ToastDock dock={controlRegion} actions={controlRegion} controls={CARD_CONTROLS_SELECTOR} />
      {/* Sibling of the flip button: a <button> may not nest inside it. */}
      {audioMounted && speechBuildEnabled() && !audioOffOnDevice() && (
        <div className="flex h-[44px] items-center">
          <CardAudioButton
            member={member}
            step={forward ? "review-fwd" : "review-back"}
            targetFirst={forward}
            answered={flipped}
            lang={lang}
            text={displayTarget(member, lang)}
            className="ml-3 flex h-[44px] w-[44px] items-center justify-center rounded-xl text-(--color-text-faint) hover:text-(--color-text)"
          />
        </div>
      )}
      {feedbackRating === null && (flag ? flag() : (
        <ReportErrorButton member={member} onReported={onReported} reportWriter={reportWriter} />
      ))}
      <div
        onClick={flip}
        className={`${styles.studyCard} ${styles.flipCard} nature-card chunky-card relative flex min-h-[280px] flex-1 cursor-pointer flex-col items-center justify-center gap-4 overflow-hidden rounded-[18px] px-6 py-8 text-center transition-colors`}
      >
        <NatureCardScenery />
        <div className="flex empty:hidden max-w-full items-center gap-1.5">
          <RegisterChip member={member} revealed={flipped} />
          {hasUsageNote(member) && <UsageNoteSlot member={member} revealed={flipped} />}
        </div>
        <button type="button" aria-pressed={flipped} data-toast-controls={!flipped ? "" : undefined}
          className="review-word-card flex w-full flex-col items-center gap-4 rounded-md focus-visible:outline-2 focus-visible:outline-(--color-accent-pop)">
          {flipped ? backContent : frontContent}
          {!flipped && (
            <p className={`${styles.promptHint} text-xs font-medium text-(--color-text-faintest)`}>
              <span className={lakelandStyles.touchHint}>{TOUCH_FLIP_HINT}</span>
              <span className={lakelandStyles.keyHint}>{KEY_FLIP_HINT}</span>
            </p>
          )}
        </button>
      </div>

      {flipped && feedbackRating === null && againHeld && (
        <AgainHold subject={subject} onContinue={() => void commitGradeNow(1)} />
      )}
      {flipped && feedbackRating === null && !againHeld && (
      <div className={`${styles.gradeArea} flex flex-col gap-2`} data-toast-controls="">
          <ReviewGradeButtons intervals={intervals} onGrade={handleGrade} />
          {showRatingExplainer && (
            <aside
              aria-label="Review rating guide"
              className={`${styles.explainer} chunky-card rounded-2xl p-4 text-left`}
            >
              <h3 className="text-sm font-extrabold text-(--color-text)">
                Choose how recall felt
              </h3>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                <div>
                  <dt className="font-extrabold text-(--color-grade-again)">
                    Again
                  </dt>
                  <dd className="mt-0.5 text-(--color-text-dim)">
                    You could not recall it.
                  </dd>
                </div>
                <div>
                  <dt className="font-extrabold text-(--color-grade-hard)">
                    Hard
                  </dt>
                  <dd className="mt-0.5 text-(--color-text-dim)">
                    You recalled it with difficulty.
                  </dd>
                </div>
                <div>
                  <dt className="font-extrabold text-(--color-grade-good)">
                    Good
                  </dt>
                  <dd className="mt-0.5 text-(--color-text-dim)">
                    You recalled it correctly.
                  </dd>
                </div>
                <div>
                  <dt className="font-extrabold text-(--color-grade-easy)">
                    Easy
                  </dt>
                  <dd className="mt-0.5 text-(--color-text-dim)">
                    Recall felt immediate.
                  </dd>
                </div>
              </dl>
              <p className="mt-3 text-xs font-medium text-(--color-text-dim)">
                {reviewScheduleExplainer(record, stepPayload, subject)}
              </p>
              <button
                type="button"
                onClick={dismissRatingExplainer}
                className="chunky-card mt-3 min-h-[44px] w-full rounded-xl px-4 py-2 text-sm font-extrabold text-(--color-text)"
              >
                Got it
              </button>
            </aside>
          )}
          {secondary !== null && (
            <button
              type="button"
              onClick={handleSecondary}
              aria-keyshortcuts="5"
              className={`${styles.knownButton} chunky-card flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-2xl px-3 py-2 text-sm font-bold text-(--color-text-dim) transition-transform duration-75 active:scale-[.97] motion-reduce:active:scale-none hover:bg-(--color-surface-raised)`}
            >
              <span>{secondary?.label ?? "Already knew"}</span>
              <span className={styles.shortcutKey} aria-hidden="true"><kbd>5</kbd></span>
              {!secondary && <KnownSchedulingHint />}
            </button>
          )}
        </div>
      )}
      {flipped && feedbackRating !== null && (
        <AnswerFeedback
          restored={restoredFeedback}
          outcome="correct"
          affirmationIndex={affirmationIndex}
          onAdvance={handleFeedbackAdvance}
          paceAutoAdvance={false}
        />
      )}
    </div>
  );
}

/** After "Again" (calm pace): the answer stays up until the learner moves on; Fast and Very fast go on by themselves. */
function AgainHold({ subject, onContinue }: { subject: string; onContinue: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const line = `Again: this ${subject} comes back soon.`;
  const pace = useStudyPace();
  const pause = useReadingPause({
    ms: againPauseMs(pace),
    ready: true,
    onAdvance: onContinue,
    text: line,
    sound: true,
  });
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);
  return (
    <div {...pause.attrs} className={`${styles.gradeArea} flex flex-col gap-2`} data-toast-controls="">
      <p className="text-center text-sm font-semibold text-(--color-text-dim)">
        {line}
      </p>
      <button
        ref={(node) => { ref.current = node; pause.continueRef.current = node; }}
        type="button"
        onClick={pause.resolve}
        className="chunky-card min-h-[52px] rounded-2xl px-4 py-3 text-base font-extrabold text-(--color-text) transition-colors hover:bg-(--color-surface-raised)"
      >
        Continue
      </button>
    </div>
  );
}

/**
 * Give all grades equal weight to avoid biasing self-assessment. Use distinct colours
 * (Again red / Hard amber / Good green / Easy cyan). All four are 58px tall
 * (comfortably above the 44px touch-target minimum).
 *
 * Show interval-preview captions beneath each label (always shown,
 * subtle dim text) and an "Already knew" button below the 4-grade row — an
 * outline/ghost button (not a grade color) so it reads as a distinct,
 * non-FSRS action rather than a fifth grade.
 */
const TONE_CLASSES: Record<string, string> = {
  again: "bg-(--color-grade-again-bg) text-(--color-grade-again)",
  hard: "bg-(--color-grade-hard-bg) text-(--color-grade-hard)",
  good: "bg-(--color-grade-good-bg) text-(--color-grade-good)",
  easy: "bg-(--color-grade-easy-bg) text-(--color-grade-easy)",
};

const TONE_INTERVAL_CLASSES: Record<string, string> = {
  again: "text-(--color-grade-again)",
  hard: "text-(--color-grade-hard)",
  good: "text-(--color-grade-good)",
  easy: "text-(--color-grade-easy)",
};

export function ReviewGradeButtons({
  intervals,
  onGrade,
}: {
  intervals: Record<Rating, string> | null;
  onGrade: (rating: Rating) => void;
}) {
  return (
    <div className={`${styles.gradeGrid} review-grade-grid grid grid-cols-4 gap-2`} data-numbered-choices aria-label="Review grades">
      <GradeButton
        label="Again"
        rating={1}
        onGrade={onGrade}
        tone="again"
        interval={intervals?.[1]}
      />
      <GradeButton
        label="Hard"
        rating={2}
        onGrade={onGrade}
        tone="hard"
        interval={intervals?.[2]}
      />
      <GradeButton
        label="Good"
        rating={3}
        onGrade={onGrade}
        tone="good"
        interval={intervals?.[3]}
      />
      <GradeButton
        label="Easy"
        rating={4}
        onGrade={onGrade}
        tone="easy"
        interval={intervals?.[4]}
      />
    </div>
  );
}

function GradeButton({
  label,
  rating,
  onGrade,
  tone,
  interval,
}: {
  label: string;
  rating: Rating;
  onGrade: (rating: Rating) => void;
  tone: keyof typeof TONE_CLASSES;
  interval?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onGrade(rating)}
      data-choice-number={rating}
      aria-keyshortcuts={String(rating)}
      aria-label={interval ? `${label} — next review in ${interval}` : label}
      className={`${styles.gradeButton} flex min-h-[58px] flex-col items-center justify-center gap-0.5 rounded-2xl text-sm font-extrabold transition-transform duration-75 active:scale-[.92] motion-reduce:active:scale-none ${TONE_CLASSES[tone]}`}
    >
      <span aria-hidden className="text-xs tabular-nums">{rating}</span>
      <span aria-hidden>{label}</span>
      <span
        className={`text-[11px] font-semibold tabular-nums ${TONE_INTERVAL_CLASSES[tone]}`}
        aria-hidden
      >
        {interval ?? " "}
      </span>
    </button>
  );
}
