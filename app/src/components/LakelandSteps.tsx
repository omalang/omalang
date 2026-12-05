"use client";

/** Render Lakeland exercise controls and feedback. The session owns exercise state and actions. */

// The chunk fence at the top of LakelandSteps.module.css keeps this sheet in
// this chunk's own file (app/chunk-fence.css), wherever it is imported.
//
// The session controls come before the Lakeland lesson components below, so
// that every import order puts the Forest sheets before the Lakeland ones that
// restyle them (ForestStudy before LakelandLesson, SessionStage before
// LakelandHeader). A production build keeps only an order that holds in every
// import order; this file's was the one exception.
import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import s from "./LakelandSteps.module.css";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type Ref, type RefObject } from "react";
import Link from "next/link";
import { teachingCue, type Lesson, type LessonMember } from "@/lib/content";
import { displayGloss } from "@/lib/displayGloss";
import type { Rating } from "@/lib/events";
import { cardTargetParts } from "@/lib/gender";
import { announce } from "@/lib/announce";
import { heroWordLayout, HERO_WORD_BASE, HERO_WORD_STEPS } from "@/lib/heroWord";
import { getStoredShowPos } from "@/lib/settings";
import type { AnswerModality } from "@/lib/inputModality";
import {
  affirmationForIndex,
  type SessionFeedbackOutcome,
} from "@/lib/sessionFeedback";
import { correctionAnnouncement } from "@/lib/studyPace";
import { useAnswerPause } from "@/hooks/useAnswerPause";
import { useMarkBeat } from "@/hooks/useMarkBeat";
import { MARK_EASE_MS } from "@/lib/markBeat";
import { revealScrollDelta } from "@/lib/revealScroll";
import type { SessionReturnTarget } from "@/lib/sessionNavigation";
import { SessionExitControl } from "@/components/SessionExitControl";
import { SessionStageBar } from "@/components/SessionStageBar";
import { ToastDock } from "@/components/ToastDock";
import { FitFace } from "@/components/FitFace";
import { FragmentLine, type FragmentPrompt } from "@/components/FragmentLine";
import { FlashFrame, HeroWord, LakelandFlipCard, SenseText } from "@/components/LakelandLesson";
import { LessonMiniTrail } from "@/components/LakelandLessonHeader";
import { KnownSchedulingHint } from "@/components/KnownSchedulingHint";
import { CardAudioButton } from "@/components/CardAudioButton";
import { QuickReviewSwitch } from "@/components/Pace";
import { posLabel } from "@/components/PosChip";
import { TargetText } from "@/components/TargetText";
import { registerLabel, registerVisible, validUsageFrames } from "@/components/WordUsageNotes";
import shellStyles from "@/components/LakelandLesson.module.css";
import { combineLessonStyles } from "./LakelandLessonCardStyles";
import { RaisedAction } from "./ui/visual/RaisedAction";
import { FeedbackStatus } from "./ui/visual/FeedbackStatus";
import { FeedbackMark } from "./ui/visual/FeedbackMark";
import visualStyles from "./ui/visual/VisualPrimitives.module.css";

const lk = combineLessonStyles(shellStyles);
const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

/** The See-it card comes with this chunk too, off the lesson's first load. */
export { LakelandFlipCard };

/**
 * See it and Recall it: the word anchor on the page
 * itself, no card. The step label above it is GauntletSteps'; the flag sits
 * at its right end. FlipStep keeps the state, the keys and the actions.
 */
export function SeeItView({
  member,
  lesson,
  lang,
  forward,
  revealed,
  exampleSentence,
  primaryLabel,
  onAdvance,
  flag,
  known,
}: {
  member: LessonMember;
  lesson: Lesson;
  lang: string;
  forward: boolean;
  revealed: boolean;
  exampleSentence: string | null;
  /** "Show meaning" or "Show the word", then "Continue". */
  primaryLabel: string;
  onAdvance: () => void;
  flag: ReactNode;
  /** "I already know this word", where the step offers it: there before and after the reveal. */
  known: ReactNode;
}) {
  const parts = cardTargetParts(member, lang);
  const displayText = [parts.article ?? parts.infinitiveMarker, parts.value].filter(Boolean).join(" ");
  return (
    <div className={lk.flip} data-lk-flip="">
      <CardAudioButton member={member} step={forward ? "seeit" : "recall"} targetFirst={forward} answered={revealed} lang={lang} text={displayText} className={s.audio} />
      {flag}
      <LakelandFlipCard
        member={member}
        lesson={lesson}
        lang={lang}
        forward={forward}
        revealed={revealed}
        exampleSentence={exampleSentence}
        onAdvance={onAdvance}
      />
      <LearnActions
        learn
        primary={
          <button type="button" onClick={onAdvance} aria-keyshortcuts="Enter Space" className={lk.primary}>
            <span>{primaryLabel}</span>
            <span className={lk.kbd} aria-hidden="true"><kbd>Space</kbd></span>
          </button>
        }
        known={known}
      />
    </div>
  );
}

/** The step's primary action and the already-known control stay in fixed positions below the exercise. */
type ChoiceActionFeedback = {
  status: ReactNode;
  outcome: SessionFeedbackOutcome | null;
  restored: boolean;
};

function LearnActions({ primary, known, room = false, className, learn = false, controls, feedback }: { primary?: ReactNode; known?: ReactNode; room?: boolean; className?: string; learn?: boolean; controls?: RefObject<HTMLElement | null>; feedback?: ChoiceActionFeedback }) {
  const group = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const primarySlot = (
    <div ref={top} className={s.primarySlot} data-lk-action="">
      {primary}
    </div>
  );
  return (
    <>
      <div ref={group} className={cx(lk.actions, !primary && s.slotOpen, className)} data-lk-learn-actions="">
        {feedback ? (
          <div
            className={cx(visualStyles.scope, visualStyles.choiceBanner)}
            data-ui869-choice-banner=""
            data-ui869-choice-row=""
            data-ui869-outcome={feedback.outcome ?? undefined}
            data-ui869-restored={feedback.restored ? "" : undefined}
          >
            {feedback.status}
            {primarySlot}
          </div>
        ) : primarySlot}
        {(known || room) && <div className={cx(s.knownSlot, room && s.knownRoom)}>{known}</div>}
        {!learn && <ToastDock dock={group} actions={controls ?? top} />}
      </div>
      {learn && <ToastDock dock={group} actions={controls ?? top} />}
    </>
  );
}

/**
 * The on-screen keyboard's height, while one is open, as --lk-kb on the root
 * (LakelandLesson.module.css ends the page there and pins the actions to it):
 * Type it's Check or Continue rides just above the keyboard, in its slot.
 * Chosen over the viewport meta's `interactive-widget=resizes-content`, which
 * only Chrome on Android honours (iOS Safari ignores it) and which would change
 * every screen; window.visualViewport reports the keyboard on both, and where a
 * browser does resize the layout itself the inset reads zero and this steps aside.
 */
function useKeyboardInset(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const update = () => {
      // A pinch-zoom shrinks the visual viewport too; a bar sliding away is under 100 px.
      const inset = viewport.scale > 1.01 ? 0 : root.clientHeight - viewport.height - viewport.offsetTop;
      const height = inset >= 100 ? Math.round(inset) : 0;
      if (height > 0) {
        root.style.setProperty("--lk-kb", `${height}px`);
        root.setAttribute("data-lk-keyboard", "");
      } else {
        root.style.removeProperty("--lk-kb");
        root.removeAttribute("data-lk-keyboard");
      }
      setOpen(height > 0);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      root.style.removeProperty("--lk-kb");
      root.removeAttribute("data-lk-keyboard");
    };
  }, []);
  return open;
}

/** Classes the static callers give the pieces they render into these views. */
export const stepClasses = { known: s.known };

/* ── Marks and the check row ───────────────────────────────────────────── */

function Mark({ kind }: { kind: SessionFeedbackOutcome }) {
  return (
    <svg className={s.mark} data-mark={kind === "correct" ? "right" : "wrong"} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {kind === "correct" ? (
        <>
          <circle cx="12" cy="12" r="12" />
          <path d="M7.4 12.3l3.1 3.1 6.2-6.6" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="11.4" />
          <path d="M8.6 8.6l6.8 6.8M15.4 8.6l-6.8 6.8" />
        </>
      )}
    </svg>
  );
}

/**
 * The answer's verdict and its one way on. Quick review wins inside a review
 * and stays live: a right answer moves on after its beat, with no Continue,
 * and a wrong one waits. Otherwise the step follows Pace (the duration fixed
 * when the answer lands). Announced through the page's live region.
 */
/**
 * The pause's one announcement for an answer. With `restoredNote` (look-on
 * Choose, where "Answer restored." is only visually hidden) the note follows
 * the verdict in the same message, because announce replaces whatever the
 * live region held: a second call would drop the verdict.
 */
export function verdictAnnouncement(
  outcome: SessionFeedbackOutcome | null,
  affirmationIndex: number,
  correctText: string,
  restoredNote = false,
): string {
  const verdict = outcome === "correct" ? affirmationForIndex(affirmationIndex) : correctionAnnouncement(correctText.trim());
  return restoredNote && outcome !== null ? `${verdict} Answer restored.` : verdict;
}

function useVerdict({
  outcome,
  restored,
  affirmationIndex,
  correctText,
  modality,
  onAdvance,
  settleMs = 0,
  typing = false,
  restoredNote = false,
}: {
  outcome: SessionFeedbackOutcome | null;
  restored: boolean;
  affirmationIndex: number;
  correctText: string;
  modality: AnswerModality;
  onAdvance: () => void;
  settleMs?: number;
  typing?: boolean;
  /** Add " Answer restored." to the verdict's announcement (look-on Choose only). */
  restoredNote?: boolean;
}) {
  const correct = correctText.trim();
  const announcement = verdictAnnouncement(outcome, affirmationIndex, correct, restoredNote && restored);
  const pause = useAnswerPause({ outcome, restored, correctText: outcome === "wrong" ? correct : "", announcement, modality, onAdvance, settleMs, typing });
  return { showContinue: outcome !== null && pause.showContinue, continueRef: pause.continueRef, resolve: pause.resolve, attrs: pause.attrs, held: pause.phase === "held" };
}

function CheckRow({
  outcome,
  affirmationIndex,
  restored,
  presentation = false,
  reduced = false,
}: {
  outcome: SessionFeedbackOutcome | null;
  affirmationIndex: number;
  restored: boolean;
  presentation?: boolean;
  reduced?: boolean;
}) {
  return (
    <p className={s.checkRow} data-lk-check-row="">
      {outcome && (
        presentation ? (
          <FeedbackStatus
            outcome={outcome}
            label={outcome === "correct" ? affirmationForIndex(affirmationIndex) : "Not quite"}
            restored={restored}
            animate={false}
            variant="row"
            className={s.verdict}
            spark={outcome === "correct" && !reduced}
          >
            {restored && <span className={s.restored}>Answer restored.</span>}
          </FeedbackStatus>
        ) : (
          <span className={s.verdict}>
            <Mark kind={outcome} />
            <span>{outcome === "correct" ? affirmationForIndex(affirmationIndex) : "Not quite"}</span>
            {restored && <span className={s.restored}>Answer restored.</span>}
          </span>
        )
      )}
    </p>
  );
}

/* ── The anchor's meta line and "Used as" ──────────────────────────────── */

const registerTitle = (label: string) => `Register: ${label.toLowerCase()} in this meaning`;

/**
 * The card's labels on one quiet line, as the See-it card's meta: a strong
 * register from the start, the rest once answered (laid out unseen before,
 * so the line never rewraps as it arrives).
 */
function MetaLine({ parts, member, revealed }: { parts: (string | null)[]; member: LessonMember; revealed: boolean }) {
  const register = registerLabel(member.rg);
  const early = registerVisible(member.rg, false) ? register : null;
  const late = register && !early ? register : null;
  const text = parts.filter(Boolean).join(" · ");
  if (!text && !register) return null;
  return (
    <p className={cx(lk.meta, s.metaCompact)} data-lk-meta="">
      {text && <span>{text}</span>}
      {early && (
        <span className={lk.register} title={registerTitle(early)}>
          {early}
        </span>
      )}
      {late && (
        <span className={cx(lk.register, !revealed && s.concealed)} aria-hidden={revealed ? undefined : true} title={registerTitle(late)}>
          {late}
        </span>
      )}
    </p>
  );
}

function Frames({ member, lang, revealed }: { member: LessonMember; lang: string; revealed: boolean }) {
  const frames = validUsageFrames(member.fr);
  if (!frames.length) return null;
  return (
    <div className={cx(s.frames, revealed ? lk.arrive : s.concealed)} aria-hidden={revealed ? undefined : true} data-usage-frame="">
      <p className={s.framesLabel}>Used as</p>
      {frames.map((frame, index) => (
        <div key={index}>
          <p lang={lang} className={s.frameText}>{frame.text}</p>
          {frame.example && <p lang={lang} className={s.frameExample}>{frame.example}</p>}
          {frame.example && frame.en && <p lang="en" className={s.frameEn}>{frame.en}</p>}
        </div>
      ))}
    </div>
  );
}

const posOf = (member: LessonMember) => (getStoredShowPos() ? posLabel(member.npos) : null);

/* ── Choose the meaning / Choose the word ──────────────────────────────── */

export interface ChooseViewProps {
  member: LessonMember;
  lesson: Lesson;
  lang: string;
  /** Choose the meaning (the word shown) or Choose the word (the meaning shown). */
  forward: boolean;
  options: readonly string[];
  correctIndex: number;
  picked: number | null;
  result: { correct: boolean } | null;
  restored: boolean;
  affirmationIndex: number;
  /** "Pick the English meaning", "Pick the Finnish word". */
  hint: string;
  onPick: (index: number) => void;
  onAdvance: () => void;
  flag?: ReactNode;
  known?: ReactNode;
  /**
   * A lesson's learn step: `known` stays after the answer, in its row under
   * Continue's slot (LearnActions). A review's is offered before the answer only.
   */
  learn?: boolean;
  /** Captured with the answer. Pointer unless a key gave it. */
  modality?: AnswerModality;
  /** FRAGMENT-TYPING: the line around the blank under the cue; the options fill the blank. */
  prompt?: FragmentPrompt;
}

export function ChooseView({
  member,
  lang,
  forward,
  options,
  correctIndex,
  picked,
  result,
  restored,
  affirmationIndex,
  hint,
  onPick,
  onAdvance,
  flag,
  known,
  learn = false,
  modality = "pointer",
  prompt,
}: ChooseViewProps) {
  const controls = useRef<HTMLDivElement>(null);
  const promptId = useId();
  useDisplayOverridesRevision();
  const parts = cardTargetParts(member, lang);
  const displayText = [parts.article ?? parts.infinitiveMarker, parts.value].filter(Boolean).join(" ");
  const { shown, pending, reduced, style } = useMarkBeat(result, { skip: restored });
  const revealed = shown !== null;
  const outcome: SessionFeedbackOutcome | null = shown ? (shown.correct ? "correct" : "wrong") : null;
  const answer = forward ? displayGloss(options[correctIndex] ?? "") : options[correctIndex] ?? "";
  // r3 A200: at large text the sticky actions group (banner + known
  // slot) can cover the revealed correct choice. Once per reveal, after layout,
  // scroll the least amount that shows it above the group; no scroll at all
  // when it is already visible, instant (no smooth scroll), no focus change.
  useLayoutEffect(function revealScroll() {
    if (!revealed || typeof window === "undefined" || typeof window.scrollBy !== "function") return;
    const group = controls.current;
    if (!group) return;
    const choice = group.querySelector<HTMLElement>('[data-reveal="correct"]');
    const cover = group.closest('[data-lk-step="choose"]')?.querySelector<HTMLElement>("[data-lk-learn-actions]");
    if (!choice || !cover) return;
    const box = choice.getBoundingClientRect();
    const delta = revealScrollDelta({
      choiceTop: box.top,
      choiceBottom: box.bottom,
      coverTop: cover.getBoundingClientRect().top,
      minTop: 0,
    });
    if (delta > 0) window.scrollBy({ top: delta, behavior: "auto" });
  }, [revealed]);
  // ChooseView mounts only under useNextBuild() (LakelandStepsProvider), including
  // a kill-switch build with the device override, so it has no flag-off branch.
  // The compact banner keeps "Answer restored." visually hidden, so screen
  // readers hear it in the pause's one announcement, after the verdict
  
  const verdict = useVerdict({ outcome, restored, affirmationIndex, correctText: answer, modality, onAdvance, settleMs: reduced ? 0 : MARK_EASE_MS, restoredNote: restored });
  const continueButton = revealed && verdict.showContinue && (
    <RaisedAction ref={verdict.continueRef} type="button" className={s.primary} onClick={verdict.resolve} data-lk-held={verdict.held ? "" : undefined} tone={outcome === "wrong" ? "wrong" : "primary"}>
      Continue
    </RaisedAction>
  );
  return (
    <div className={s.step} data-lk-step="choose" style={style} data-lk-restored={restored ? "" : undefined} {...verdict.attrs}>
      <CardAudioButton member={member} step={forward ? "choose-meaning" : "choose-word"} targetFirst={forward} answered={revealed} lang={lang} text={displayText} className={s.audio} restored={restored} />
      {flag}
      <div className={s.anchor}>
        {/* As the flashcard: the prompt with its meta line under it, the
            hairline, then the answer's slot. Choose the meaning: the word is
            the prompt and the meaning's slot waits under the hairline. Choose
            the word: the cue is the prompt, and the word's slot waits, sized,
            for the answer. Centred in the space above the choices. */}
        {forward ? (
          <HeroWord member={member} lang={lang} shown appear={false} />
        ) : (
          <FitFace as="h2" className={cx(lk.cue, s.chooseCue)} fitKey={displayGloss(teachingCue(member))} id={prompt ? `${promptId}-cue` : undefined}>
            <SenseText text={displayGloss(teachingCue(member))} />
          </FitFace>
        )}
        {prompt && <FragmentLine prompt={prompt} lang={lang} id={`${promptId}-line`} className={s.label} />}
        <MetaLine parts={[posOf(member)]} member={member} revealed={revealed} />
        <div className={cx(lk.rest, s.restCompact)} data-lk-rest="">
          <div className={lk.meaning} data-lk-meaning="">
            {forward ? (
              <FitFace
                as="p"
                className={cx(lk.meaningText, revealed ? lk.arrive : s.concealed)}
                fitKey={answer}
                aria-hidden={revealed ? undefined : true}
                data-lk-answer=""
              >
                <SenseText text={answer} />
              </FitFace>
            ) : (
              <HeroWord member={member} lang={lang} shown={revealed} appear={revealed} heading={false} />
            )}
          </div>
          <Frames member={member} lang={lang} revealed={revealed} />
        </div>
      </div>
      <div className={s.thumb}>
        <p className={s.label}>{hint}</p>
        <div ref={controls} className={cx(s.choices, visualStyles.scope)} role="group" data-numbered-choices aria-label="Answer choices" aria-describedby={prompt ? `${promptId}-cue ${promptId}-line` : undefined} data-toast-controls="">
          {options.map((option, index) => {
            const state = revealed ? (index === correctIndex ? "correct" : index === picked ? "picked" : "other") : undefined;
            return (
              <button
                key={option + index}
                type="button"
                disabled={revealed || pending}
                onClick={() => { if (result === null) onPick(index); }}
                data-choice-number={index + 1}
                data-lk-pressed={pending && index === picked ? "" : undefined}
                data-reveal={state}
                aria-keyshortcuts={String(index + 1)}
                className={s.choice}
              >
                <span className={s.choiceText}>
                  {forward ? <SenseText text={displayGloss(option)} /> : <TargetText lang={lang} text={option} />}
                  {state === "correct" && <span className="sr-only">, Correct response</span>}
                  {state === "picked" && <span className="sr-only">, Your answer</span>}
                </span>
                <span className={s.kbd} aria-hidden="true"><kbd>{index + 1}</kbd></span>
                <span className={s.choiceMark} aria-hidden="true">
                  {state === "correct" && <FeedbackMark outcome="correct" className={s.mark} restored={restored} />}
                  {state === "picked" && <FeedbackMark outcome="wrong" className={s.mark} restored={restored} />}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <LearnActions
        primary={continueButton}
        known={learn || !revealed ? known : null}
        room
        className={s.afterThumb}
        learn={learn}
        controls={controls}
        feedback={{
          status: <CheckRow outcome={outcome} affirmationIndex={affirmationIndex} restored={restored} presentation reduced={reduced} />,
          outcome,
          restored,
        }}
      />
    </div>
  );
}

/* ── Choose the article (or the gender) ────────────────────────────────── */

export interface ArticleViewProps {
  member: LessonMember;
  lang: string;
  /** The bare noun the question is about. */
  question: string;
  options: readonly string[];
  answer: string;
  /** Accepted alternate answers; an alternate the learner picked shows as correct. */
  alternates?: readonly string[];
  selected: string | null;
  result: { correct: boolean } | null;
  restored: boolean;
  affirmationIndex: number;
  /** "Choose the article" or "Choose the gender". */
  label: string;
  /** "Article choices" or "Gender choices". */
  groupLabel: string;
  onChoose: (option: string) => void;
  onAdvance: () => void;
  flag?: ReactNode;
  known?: ReactNode;
  /** Captured with the answer. Pointer unless a key gave it. */
  modality?: AnswerModality;
}

export function ArticleView({
  member,
  lang,
  question,
  options,
  answer,
  alternates,
  selected,
  result,
  restored,
  affirmationIndex,
  label,
  groupLabel,
  onChoose,
  onAdvance,
  flag,
  known,
  modality = "pointer",
}: ArticleViewProps) {
  const controls = useRef<HTMLDivElement>(null);
  useDisplayOverridesRevision();
  const parts = cardTargetParts(member, lang);
  const displayText = [parts.article ?? parts.infinitiveMarker, parts.value].filter(Boolean).join(" ");
  const { shown, pending, reduced, style } = useMarkBeat(result, { skip: restored });
  const revealed = shown !== null;
  const outcome: SessionFeedbackOutcome | null = shown ? (shown.correct ? "correct" : "wrong") : null;
  const displayOption = (option: string) => option.replaceAll("-", " ");
  const genderNote = member.gender_note_en?.trim();
  const verdict = useVerdict({ outcome, restored, affirmationIndex, correctText: displayOption(answer), modality, onAdvance, settleMs: reduced ? 0 : MARK_EASE_MS });
  return (
    <div className={s.step} data-lk-step="article" style={style} data-lk-restored={restored ? "" : undefined} {...verdict.attrs}>
      <CheckRow outcome={outcome} affirmationIndex={affirmationIndex} restored={restored} />
      <CardAudioButton member={member} step="article" targetFirst={false} answered={revealed} lang={lang} text={displayText} className={s.audio} restored={restored} />
      {flag}
      <div className={s.anchor}>
        <HeroWord member={member} lang={lang} shown appear={false} text={question} />
        <div className={lk.meaning} data-lk-meaning="">
          <FitFace as="p" className={lk.meaningText} fitKey={displayGloss(teachingCue(member))}>
            <SenseText text={displayGloss(teachingCue(member))} />
          </FitFace>
        </div>
        {genderNote ? (
          <p className={s.label} data-lk-gender-note="" lang="en" style={revealed ? undefined : { visibility: "hidden" }} aria-hidden={revealed ? undefined : true}>{genderNote}</p>
        ) : null}
      </div>
      <div className={s.thumb}>
        <p className={s.label}>{label}</p>
        {/* One column per option up to three ("en", "ett"), else two rows of two. */}
        <div ref={controls} className={s.choices} role="group" data-numbered-choices aria-label={groupLabel} data-columns={options.length <= 3 ? options.length : 2} data-toast-controls="">
          {options.map((option, index) => {
            const state = revealed ? (option === answer || (alternates?.includes(option) && option === selected) ? "correct" : option === selected ? "picked" : "other") : undefined;
            return (
              <button
                key={option}
                type="button"
                disabled={revealed || pending}
                onClick={() => { if (result === null) onChoose(option); }}
                data-choice-number={index + 1}
                data-lk-pressed={pending && option === selected ? "" : undefined}
                data-reveal={state}
                aria-keyshortcuts={String(index + 1)}
                className={s.choice}
              >
                <span className={s.choiceText} lang={lang}>
                  {displayOption(option)}
                  {state === "correct" && <span className="sr-only">, Correct response</span>}
                  {state === "picked" && <span className="sr-only">, Your answer</span>}
                </span>
                <span className={s.choiceMark} aria-hidden="true">
                  {state === "correct" && <Mark kind="correct" />}
                  {state === "picked" && <Mark kind="wrong" />}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <LearnActions
        primary={
          revealed &&
          verdict.showContinue && (
            <button ref={verdict.continueRef} type="button" className={s.primary} onClick={verdict.resolve} data-lk-held={verdict.held ? "" : undefined}>
              Continue
            </button>
          )
        }
        known={revealed ? null : known}
        room
        className={s.afterThumb}
        controls={controls}
      />
    </div>
  );
}

/* ── Type it ───────────────────────────────────────────────────────────── */

/**
 * The typed word at the card word's ceiling, stepping down as the hero
 * word does when it outgrows the field (lib/heroWord.ts, whose widths are at
 * HERO_WORD_BASE: the copy measured at 46 is scaled to it); the line box
 * stays 64 px, so nothing under it moves while typing.
 */
const TYPED_WORD_BASE = 46;
const TYPED_WORD_STEPS = [TYPED_WORD_BASE, ...HERO_WORD_STEPS.filter((step) => step < TYPED_WORD_BASE)];

function useTypedSize(value: string) {
  const box = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState(TYPED_WORD_BASE);
  useLayoutEffect(() => {
    const boxNode = box.current;
    const measureNode = measure.current;
    if (!boxNode || !measureNode) return;
    const width = measureNode.getBoundingClientRect().width;
    const atBase = (width * HERO_WORD_BASE) / TYPED_WORD_BASE;
    const next = value ? Math.min(TYPED_WORD_BASE, heroWordLayout({ width: atBase, longest: atBase, available: boxNode.clientWidth - 4, steps: TYPED_WORD_STEPS }).size) : TYPED_WORD_BASE;
    setSize((previous) => (previous === next ? previous : next));
  }, [value]);
  return { box, measure, size };
}

export interface TypeViewProps {
  member: LessonMember;
  lang: string;
  value: string;
  result: { correct: boolean } | null;
  /** The parent accepted this answer after the typed quiet grace. */
  autoAccepted?: boolean;
  hintUsed: boolean;
  restored: boolean;
  affirmationIndex: number;
  inputRef: RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
  onSubmit: (event?: FormEvent) => void;
  onHint: () => void;
  onAdvance: () => void;
  flag?: ReactNode;
  known?: ReactNode;
  /** A lesson's learn step: `known` stays, pinned where the other steps have it (LearnActions). */
  learn?: boolean;
  /** Captured with the answer. Pointer unless a key gave it. */
  modality?: AnswerModality;
  /** FRAGMENT-TYPING: the line around the field and the step's own words; `member` is the part alone. */
  prompt?: FragmentPrompt;
}

export function TypeView({
  member,
  lang,
  value,
  result,
  autoAccepted = false,
  hintUsed,
  restored,
  affirmationIndex,
  inputRef,
  onChange,
  onSubmit,
  onHint,
  onAdvance,
  flag,
  known,
  learn = false,
  modality = "pointer",
  prompt,
}: TypeViewProps) {
  const controls = useRef<HTMLFormElement>(null);
  const promptId = useId();
  useDisplayOverridesRevision();
  const { shown, pending, reduced, style } = useMarkBeat(result, { skip: restored || autoAccepted });
  const revealed = shown !== null;
  const outcome: SessionFeedbackOutcome | null = shown ? (shown.correct ? "correct" : "wrong") : null;
  const parts = cardTargetParts(member, lang);
  const correctText = [parts.article ?? parts.infinitiveMarker, parts.value].filter(Boolean).join(" ");
  const verdict = useVerdict({ outcome, restored, affirmationIndex, correctText, modality, onAdvance, settleMs: reduced ? 0 : MARK_EASE_MS, typing: true });
  const typed = useTypedSize(value);
  const keyboard = useKeyboardInset();
  // Check lives in the pinned slot, outside the form: it submits it by id.
  const formId = useId();
  const field = (
    <form ref={controls} id={formId} onSubmit={(event) => { if (result === null) onSubmit(event); else event.preventDefault(); }} className={s.form} data-toast-controls="">
        <div ref={typed.box} className={s.fieldBox} data-lk-field="" data-answered={revealed ? "" : undefined}>
          {revealed ? (
            // The answer written into place: what was typed when it was
            // right, the word itself when it was not.
            <>
              <span className="sr-only">{shown.correct ? "Your answer" : "Correct response"}</span>
              <HeroWord member={member} lang={lang} shown appear={false} heading={false} text={shown.correct ? value || undefined : undefined} />
            </>
          ) : (
            <>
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
                onChange={(event) => { if (result === null) onChange(event.target.value); }}
                placeholder="Type here…"
                className={s.field}
                style={{ fontSize: `${typed.size}px` }}
              />
              <span aria-hidden="true" className={s.fieldMeasureBox}>
                <span ref={typed.measure} className={s.fieldMeasure}>{value}</span>
              </span>
            </>
          )}
        </div>
    </form>
  );
  return (
    <div className={s.step} data-lk-step="type" style={style} data-lk-restored={restored ? "" : undefined} {...verdict.attrs}>
      <CheckRow outcome={outcome} affirmationIndex={affirmationIndex} restored={restored} />
      <CardAudioButton member={member} step="type" targetFirst={false} answered={revealed} lang={lang} text={shown?.correct && value.trim() ? value : correctText} className={s.audio} restored={restored} />
      {flag}
      {/* The flashcard frame, as See it and Recall it have: the English cue
          is the prompt in the top half, the field the answer in the bottom. */}
      <FlashFrame
        revealed={revealed}
        prompt={
          <>
            <FitFace as="h2" className={lk.cue} fitKey={displayGloss(teachingCue(member))} data-lk-prompt="" id={prompt ? `${promptId}-cue` : undefined}>
              <SenseText text={displayGloss(teachingCue(member))} />
            </FitFace>
            {prompt && <FragmentLine prompt={prompt} lang={lang} id={`${promptId}-line`} className={s.label} />}
          </>
        }
        meta={<MetaLine parts={[prompt ? prompt.instruction : "Type the word", posOf(member)]} member={member} revealed={revealed} />}
        answer={field}
        more={
          <div className={s.typeMore}>
            <p className={s.answerLine} data-lk-answer-line="">
              {revealed && !shown.correct && (
                <>
                  <span>Your answer</span>
                  <s lang={lang}>{value || "No answer"}</s>
                </>
              )}
            </p>
            {/* Hint before the answer, "Used as" after it: one box, so nothing moves. */}
            <div className={s.typeUnder}>
              <div className={cx(s.typeHint, revealed && s.concealed)} aria-hidden={revealed ? true : undefined}>
                <button
                  type="button"
                  onClick={() => { if (result === null) onHint(); }}
                  disabled={pending}
                  className={s.quiet}
                  data-used={hintUsed ? "" : undefined}
                  title={hintUsed ? "Another hint counts as a miss" : "Fill in the next letter"}
                >
                  Hint
                </button>
              </div>
              <Frames member={member} lang={lang} revealed={revealed} />
            </div>
          </div>
        }
      />
      {/* Check, then Continue, in the pinned slot every step has, riding above
          the keyboard while it is open (useKeyboardInset); "I already know this
          word" waits under it, and stays out of the keyboard's way. */}
      <LearnActions
        learn={learn}
        primary={
          pending ? null : revealed ? (
            verdict.showContinue && (
              <button ref={verdict.continueRef} type="button" className={s.primary} onClick={verdict.resolve} data-lk-held={verdict.held ? "" : undefined}>
                Continue
              </button>
            )
          ) : (
            <button type="submit" form={formId} disabled={!value.trim()} className={s.primary}>
              Check
            </button>
          )
        }
        known={keyboard || (revealed && !learn) ? null : known}
        room={!keyboard}
        controls={controls}
      />
    </div>
  );
}

/* ── A review: the eyebrow row, the card, its grades ───────────────────── */

/** Quick review, where a lesson's step label stands: visible while practising. */
export function ReviewEyebrow({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className={s.eyebrowRow} data-lk-eyebrow-row="">
      <QuickReviewSwitch on={on} onChange={onChange} classNames={{ button: s.switch, track: s.track, thumb: s.thumbDot }} />
    </div>
  );
}

const GRADES: readonly { rating: Rating; label: string }[] = [
  { rating: 1, label: "Again" },
  { rating: 2, label: "Hard" },
  { rating: 3, label: "Good" },
  { rating: 4, label: "Easy" },
];

function Grades({ intervals, onGrade }: { intervals: Record<Rating, string> | null; onGrade: (rating: Rating) => void }) {
  return (
    <div className={s.grades} role="group" data-numbered-choices aria-label="Review grades">
      {GRADES.map(({ rating, label }) => {
        const interval = intervals?.[rating];
        return (
          <button
            key={rating}
            type="button"
            onClick={() => onGrade(rating)}
            data-choice-number={rating}
            aria-keyshortcuts={String(rating)}
            aria-label={interval ? `${label} — next review in ${interval}` : label}
            className={s.grade}
          >
            <b aria-hidden="true">{label}</b>
            <span aria-hidden="true">{interval ?? " "}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * The rating guide, until "Got it" (Paja 512): taught before the first card
 * turns, on a screen of its own, with Got it pinned in the thumb zone below
 * it (under Show meaning's place, so a second tap never turns the card). A
 * short phone has no room for the revealed card, the guide and the grades
 * together, and the grades stay pinned where every later card has them, so
 * the guide never shares the screen with them.
 */
function Guide({ note, onDismiss }: { note: string; onDismiss: () => void }) {
  const actions = useRef<HTMLDivElement>(null);
  return (
    <div className={lk.flip} data-lk-review-flip="" data-lk-review-guide="">
      <aside aria-label="Review rating guide" className={s.guide}>
        <h2 className={s.guideTitle}>Choose how recall felt</h2>
        <dl className={s.guideList}>
          <div>
            <dt>Again</dt>
            <dd>You could not recall it.</dd>
          </div>
          <div>
            <dt>Hard</dt>
            <dd>You recalled it with difficulty.</dd>
          </div>
          <div>
            <dt>Good</dt>
            <dd>You recalled it correctly.</dd>
          </div>
          <div>
            <dt>Easy</dt>
            <dd>Recall felt immediate.</dd>
          </div>
        </dl>
        <p className={s.guideNote}>{note}</p>
      </aside>
      <div ref={actions} className={lk.actions}>
        <button type="button" onClick={onDismiss} aria-keyshortcuts="Enter Space" className={lk.primary}>
          <span>Got it</span>
          <span className={lk.kbd} aria-hidden="true"><kbd>Space</kbd></span>
        </button>
        <ToastDock dock={actions} actions={actions} />
      </div>
    </div>
  );
}

/** Continue in the primary's place, focused, with its line under it. */
function RestingContinue({ onContinue, line, announcement }: { onContinue: () => void; line: string; announcement?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    if (announcement) announce(announcement);
  }, [announcement]);
  return (
    <>
      <button ref={ref} type="button" onClick={onContinue} className={lk.primary}>
        Continue
      </button>
      <p className={s.hintLine}>{line}</p>
    </>
  );
}

export interface ReviewFlipViewProps {
  member: LessonMember;
  lesson: Lesson;
  lang: string;
  forward: boolean;
  flipped: boolean;
  exampleSentence: string | null;
  /** A grade already committed before a reload: it rests until Continue. */
  feedbackRating: Rating | null;
  /** Calm pace: after Again, the answer stays up until Continue. */
  againHeld: boolean;
  intervals: Record<Rating, string> | null;
  showGuide: boolean;
  guideNote: string;
  /** The committed grade came back with a reload ("Answer restored."). */
  restored: boolean;
  affirmationIndex: number;
  onFlip: () => void;
  onGrade: (rating: Rating) => void;
  onKnown: () => void;
  onAgainContinue: () => void;
  onFeedbackAdvance: () => void;
  onDismissGuide: () => void;
  flag?: ReactNode;
}

export function ReviewFlipView({
  member,
  lesson,
  lang,
  forward,
  flipped,
  exampleSentence,
  feedbackRating,
  againHeld,
  intervals,
  showGuide,
  guideNote,
  restored,
  affirmationIndex,
  onFlip,
  onGrade,
  onKnown,
  onAgainContinue,
  onFeedbackAdvance,
  onDismissGuide,
  flag,
}: ReviewFlipViewProps) {
  const dock = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const parts = cardTargetParts(member, lang);
  const displayText = [parts.article ?? parts.infinitiveMarker, parts.value].filter(Boolean).join(" ");
  // The guide comes first, before this card turns; a grade already committed
  // (a reload resting on it) is never held back behind it.
  const guide = showGuide && feedbackRating === null;
  const hadGuide = useRef(guide);
  useEffect(() => {
    // Got it takes its button away: the card's prompt has focus next, as a new card's does.
    if (hadGuide.current && !guide) {
      const prompt = document.querySelector<HTMLElement>("main h2");
      if (prompt) {
        if (!prompt.hasAttribute("tabindex")) prompt.setAttribute("tabindex", "-1");
        prompt.focus({ preventScroll: true });
      }
    }
    hadGuide.current = guide;
  }, [guide]);
  if (guide) return <Guide note={guideNote} onDismiss={onDismissGuide} />;
  return (
    <div className={lk.flip} data-lk-review-flip="" data-revealed={flipped}>
      <CardAudioButton member={member} step={forward ? "review-fwd" : "review-back"} targetFirst={forward} answered={flipped} lang={lang} text={displayText} className={s.audio} restored={restored} />
      {flag}
      <LakelandFlipCard
        member={member}
        lesson={lesson}
        lang={lang}
        forward={forward}
        revealed={flipped}
        exampleSentence={exampleSentence}
        onAdvance={onFlip}
        review
      />
      {/* The grades' stack is the tallest state of this group. Its room is kept,
          unseen, in every state and the live state rests at the bottom of it, so
          the flashcard above (centred in what is left) moves nothing when the
          card flips, and Show meaning and Continue keep the learn steps' place. */}
      <div ref={dock} className={cx(lk.actions, s.reviewActions)}>
        <div className={s.actionsSizer} aria-hidden="true">
          <div className={s.gradesSizer} />
          <span className={s.known}>
            <span>Already knew</span>
            <span aria-hidden="true"><kbd>5</kbd></span>
            <KnownSchedulingHint />
          </span>
        </div>
        <div ref={controls} className={s.actionsLive} data-toast-controls="">
          {!flipped ? (
            <>
              <button type="button" onClick={onFlip} aria-keyshortcuts="Enter Space" className={lk.primary}>
                <span>{forward ? "Show meaning" : "Show the word"}</span>
                <span className={lk.kbd} aria-hidden="true"><kbd>Space</kbd></span>
              </button>
              <p className={s.hintLine}>Tap — or Space / Enter — to flip</p>
            </>
          ) : feedbackRating !== null ? (
            <RestingContinue
              onContinue={onFeedbackAdvance}
              line={restored ? "Answer restored." : ""}
              announcement={affirmationForIndex(affirmationIndex)}
            />
          ) : againHeld ? (
            <RestingContinue onContinue={onAgainContinue} line="Again: this word comes back soon." />
          ) : (
            <>
              <Grades intervals={intervals} onGrade={onGrade} />
              <button type="button" onClick={onKnown} aria-keyshortcuts="5" className={s.known}>
                <span>Already knew</span>
                <span aria-hidden="true"><kbd>5</kbd></span>
                <KnownSchedulingHint />
              </button>
            </>
          )}
        </div>
        <ToastDock dock={dock} actions={controls} />
      </div>
    </div>
  );
}

/* ── The Daily pause ───────────────────────────────────────────────────── */

export interface DailyPauseViewProps {
  reviewed: number;
  newWords: number;
  progress: { completed: number; total: number };
  returnTarget: SessionReturnTarget;
  onBeforeExit: () => Promise<void>;
  headingRef: Ref<HTMLHeadingElement>;
  failed: boolean;
  leaving: boolean;
  onStart: () => void;
  onDone: () => void;
}

/** "Reviews done": the words reviewed and the new words waiting; stopping is as much a choice as going on. */
export function DailyPauseView({
  reviewed,
  newWords,
  progress,
  returnTarget,
  onBeforeExit,
  headingRef,
  failed,
  leaving,
  onStart,
  onDone,
}: DailyPauseViewProps) {
  return (
    <main className={lk.page} data-lk-page="pause" data-settled="session-pause">
      <header className={lk.head}>
        <SessionStageBar
          lakeland
          exit={<SessionExitControl target={returnTarget} onBeforeExit={onBeforeExit} variant="lakeland" />}
          progress={<LessonMiniTrail completed={progress.completed} total={progress.total} />}
        />
      </header>
      <section className={s.state} aria-labelledby="daily-pause-title">
        <h1 id="daily-pause-title" ref={headingRef} tabIndex={-1} className={s.title}>
          Reviews done
        </h1>
        <p className={s.text}>
          {reviewed} reviewed · {newWords} new {newWords === 1 ? "word" : "words"} ready.
        </p>
        {failed && (
          <p role="alert" className={s.alert}>
            Your place could not be saved. Try again.
          </p>
        )}
      </section>
      <div className={s.dock}>
        <button type="button" onClick={onStart} className={s.primary}>
          Start new words
        </button>
        <button type="button" onClick={onDone} aria-disabled={leaving} className={s.secondary}>
          Done for now
        </button>
      </div>
    </main>
  );
}

/* ── The session's states ──────────────────────────────────────────────── */

function CheckGlyph() {
  return (
    <svg className={s.glyph} viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-mark="right">
      <circle cx="12" cy="12" r="12" fill="var(--lk-lake-fill)" />
      <path d="M7.4 12.3l3.1 3.1 6.2-6.6" fill="none" stroke="var(--lk-lake-ink)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export interface SessionStateViewProps {
  /** The header's × (SessionExitControl, variant "lakeland"); none leaves the header out. */
  exit?: ReactNode;
  eyebrow?: ReactNode;
  title?: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
  /** A message on its own, where there is no heading (an error). */
  message?: ReactNode;
  text?: ReactNode;
  /** The heading and text are an alert (a load that failed). */
  alert?: boolean;
  note?: ReactNode;
  /** A line that is itself an alert (a choice that failed). */
  alertLine?: ReactNode;
  glyph?: "check";
  extra?: ReactNode;
  actions?: ReactNode;
  dockNote?: ReactNode;
  page?: string;
}

export function SessionStateView({
  exit,
  eyebrow,
  title,
  titleRef,
  message,
  text,
  alert = false,
  note,
  alertLine,
  glyph,
  extra,
  actions,
  dockNote,
  page = "state",
}: SessionStateViewProps) {
  const titleId = useId();
  return (
    <main className={lk.page} data-lk-page={page} data-settled={page === "state" ? undefined : "session-state"}>
      {exit !== undefined && (
        <header className={lk.head}>
          <SessionStageBar lakeland exit={exit} progress={null} />
        </header>
      )}
      <section className={cx(s.state, exit === undefined && s.stateBare)} aria-labelledby={title ? titleId : undefined}>
        {glyph === "check" && <CheckGlyph />}
        <div role={alert ? "alert" : undefined}>
          {eyebrow && <p className={s.stateEyebrow}>{eyebrow}</p>}
          {title && (
            <h1 id={titleId} ref={titleRef} tabIndex={titleRef ? -1 : undefined} className={s.title}>
              {title}
            </h1>
          )}
          {message && <p className={s.message}>{message}</p>}
          {text && <p className={s.text}>{text}</p>}
        </div>
        {note && <p className={s.note}>{note}</p>}
        {alertLine && (
          <p role="alert" className={s.alert}>
            {alertLine}
          </p>
        )}
        {extra && <div className={s.extra}>{extra}</div>}
      </section>
      {(actions || dockNote) && (
        <div className={s.dock}>
          {actions}
          {dockNote && <p className={s.dockNote}>{dockNote}</p>}
        </div>
      )}
    </main>
  );
}

/** A way back, where a state offers nothing else: the return target's own words. */
function ReturnLink({ target }: { target: SessionReturnTarget }) {
  return (
    <Link href={target.href} className={s.primary}>
      {target.label}
    </Link>
  );
}

const exitTo = (target: SessionReturnTarget, statusText?: string) => (
  <SessionExitControl target={target} statusText={statusText} variant="lakeland" />
);

/** A session that could not load: Try again when it may work, else the way back. */
export function LoadErrorView({
  target,
  note,
  message,
  onRetry,
}: {
  target: SessionReturnTarget;
  note?: string;
  /** The reason, when trying again cannot help; none offers Try again. */
  message?: string;
  onRetry: () => void;
}) {
  if (message !== undefined) {
    return <SessionStateView page="error" exit={exitTo(target, note)} message={message} actions={<ReturnLink target={target} />} dockNote={note} />;
  }
  return (
    <SessionStateView
      page="error"
      exit={exitTo(target, note)}
      alert
      title="This session couldn’t load"
      text="We couldn’t access the content or saved progress for this session. Try again, or exit and return later."
      actions={
        <button type="button" className={s.primary} onClick={onRetry}>
          Try again
        </button>
      }
      dockNote={note}
    />
  );
}

/** A session that could not set up its place: the reason, room to make, Retry. */
export function CheckpointErrorView({
  target,
  message,
  recovery,
  onRetry,
}: {
  target: SessionReturnTarget;
  message: string;
  recovery?: ReactNode;
  onRetry: () => void;
}) {
  return (
    <SessionStateView
      page="error"
      exit={exitTo(target)}
      message={message}
      extra={recovery || undefined}
      actions={
        <button type="button" className={s.primary} onClick={onRetry}>
          Retry
        </button>
      }
    />
  );
}

/** Nothing to do here: no reviews due, or no new words left in the lesson. */
export function EmptySessionView({
  target,
  learn,
  practice = false,
}: {
  target: SessionReturnTarget;
  /** A learn session with no new words left; otherwise a review with none due. */
  learn: boolean;
  practice?: boolean;
}) {
  return (
    <SessionStateView
      page="empty"
      exit={exitTo(target)}
      glyph="check"
      eyebrow={practice ? "Practice — does not change your schedule." : undefined}
      title={learn ? "Nothing here" : "No reviews due in this lesson."}
      text={learn ? "No new words left to learn in this lesson." : undefined}
      actions={<ReturnLink target={target} />}
    />
  );
}

/** Resume an unfinished session, or start it fresh. */
export function ResumeView({
  target,
  heading,
  detail,
  error,
  busy,
  resumable,
  onResume,
  onStartFresh,
}: {
  target: SessionReturnTarget;
  heading: string;
  detail: string;
  error: string | null;
  busy: boolean;
  resumable: boolean;
  onResume: () => void;
  onStartFresh: () => void;
}) {
  const note = "Your saved session stays unchanged.";
  return (
    <SessionStateView
      page="resume"
      exit={exitTo(target, note)}
      title={heading}
      text={detail}
      note="Saved in this browser."
      alertLine={error}
      actions={
        <>
          {resumable && (
            <button type="button" disabled={busy} onClick={onResume} className={s.primary}>
              Resume
            </button>
          )}
          <button type="button" disabled={busy} onClick={onStartFresh} className={s.secondary}>
            {busy ? "Preparing…" : "Start fresh"}
          </button>
        </>
      }
      dockNote={note}
    />
  );
}

/** A batch that would strand a word or two: round up, or keep the batch. */
export function RoundUpView({
  roundUpTo,
  remaining,
  groupLabel,
  standardSize,
  onAccept,
  onDecline,
}: {
  roundUpTo: number;
  remaining: number;
  groupLabel: string;
  standardSize: number;
  onAccept: () => void;
  onDecline: () => void;
}) {
  return (
    <SessionStateView
      page="round-up"
      eyebrow="Round up?"
      title={`Round up to ${roundUpTo}?`}
      text={`Only ${remaining} left in this ${groupLabel} after this session.`}
      actions={
        <>
          <button type="button" onClick={onAccept} className={s.primary}>
            Round up
          </button>
          <button type="button" onClick={onDecline} className={s.secondary}>
            Keep {standardSize}
          </button>
        </>
      }
    />
  );
}
