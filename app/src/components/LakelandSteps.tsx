"use client";

/**
 * Study steps share the word position, meaning slot and pinned 56 px action with the lesson.
 *
 * - A graded step (Choose the meaning, Choose the word, the article, Type it)
 *   keeps the See-it card's anchor. Its verdict takes the check row above the
 *   step label, the right answer arrives in the slot reserved for it (the
 *   meaning, or the word), the choices stay to compare, and Continue takes the
 *   one action slot "I already know this word" held. Nothing moves when the answer lands.
 *   Pace holds the answer, then Continue. Quick review, on inside a review,
 *   wins over Pace and stays live: a right answer moves on after its beat
 *   with no Continue, and a wrong one waits. With Quick review off, or
 *   outside a review, the step follows Pace.
 *   In a lesson's learn steps (See it to Type it), "I already know this word"
 *   never goes: it keeps one place at the bottom under the primary's slot
 *   (LearnActions), and Continue arrives in that slot.
 * - The review card is the See-it card in review (the synonyms that also
 *   count); "Show meaning", then the four grades in its
 *   place, and "I already know this word" on the quiet line under them.
 * - The Daily pause and the session's states (load, error, resume, round up,
 *   nothing to do) are one layout: a heading where the step label stands, a
 *   line of text, and the actions pinned as the session end's are.
 *
 * The exercises (GauntletCard, ReviewCard) keep their state, keys, events and
 * checkpoints; these only draw them. A chunk of its own (LakelandSessionViews
 * loads it), so none of this is in the lesson's first load.
 */

// The chunk fence at the top of LakelandSteps.module.css keeps this sheet in
// this chunk's own file (app/chunk-fence.css), wherever it is imported.
//
// The session controls come before the Lakeland lesson components below, so
// that every import order puts the Forest sheets before the Lakeland ones that
// restyle them (ForestStudy before LakelandLesson, SessionStage before
// LakelandHeader). A production build keeps only an order that holds in every
// import order; this file's was the one exception.
import { KEY_FLIP_HINT, TOUCH_FLIP_HINT } from "@/lib/flipHint";
import type { CardExample } from "@/lib/cardExample";
import { useDisplayOverridesRevision } from "@/lib/useDisplayOverridesRevision";
import { useReviewRatingGuide } from "./ReviewCard";
import { holdAnswerPauses } from "@/lib/answerPauseRuntime";
import { Button } from "./ui/Button";
import s from "./LakelandSteps.module.css";
import { useEffect, useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type Ref, type RefObject, type SyntheticEvent } from "react";
import Link from "next/link";
import { choiceMeaning, type Lesson, type LessonMember } from "@/lib/content";
import { displayGloss } from "@/lib/displayGloss";
import { englishMarks, markedText, startsWithTo, type EnglishMarks } from "@/lib/englishMarkers";
import type { Rating } from "@/lib/events";
import { cardTargetParts } from "@/lib/gender";
import { joinMarker } from "@/lib/joinedArticle";
import { announce } from "@/lib/announce";
import type { AnswerModality } from "@/lib/inputModality";
import {
  affirmationForIndex,
  type SessionFeedbackOutcome,
} from "@/lib/sessionFeedback";
import { useMarkBeat } from "@/hooks/useMarkBeat";
import { useOptionFit } from "@/hooks/useOptionFit";
import { useStudyPace } from "@/hooks/useStudyPace";
import { useReadingPause } from "@/hooks/useReadingPause";
import { againPauseMs } from "@/lib/studyPace";
import { withinMarkGuard, MARK_EASE_MS } from "@/lib/markBeat";
import { revealScrollDelta } from "@/lib/revealScroll";
import { countLines, faceBoxes, watchCardFit, type CardFitNode } from "@/lib/cardFitDom";
import { textScale } from "@/lib/textScale";
import type { SessionReturnTarget } from "@/lib/sessionNavigation";
import { SessionExitControl, SessionExitFailureAlert, type SessionExitState } from "@/components/SessionExitControl";
import { SessionStageBar } from "@/components/SessionStageBar";
import { ToastDock } from "@/components/ToastDock";
import { FitFace } from "@/components/FitFace";
import { MarkedText } from "@/components/MarkedEnglish";
import { FragmentLine, type FragmentPrompt } from "@/components/FragmentLine";
import { HeroWord, LakelandFlipCard, SenseText } from "@/components/LakelandLesson";
import { LessonMiniTrail } from "@/components/LakelandLessonHeader";
import { KnownSchedulingHint } from "@/components/KnownSchedulingHint";
import { CardAudioButton } from "@/components/CardAudioButton";
import { QuickReviewSwitch } from "@/components/Pace";
import { TargetText } from "@/components/TargetText";
import { hasUsageNote, UsageNoteSlot } from "@/components/WordUsageNotes";
import shellStyles from "@/components/LakelandLesson.module.css";
import { RaisedAction } from "./ui/visual/RaisedAction";
import { FeedbackMark } from "./ui/visual/FeedbackMark";
import visualStyles from "./ui/visual/VisualPrimitives.module.css";
import { lk, cx, LearnActions, Mark, useVerdict, CheckRow, MetaLine, Frames, useStartAtTop } from "./LakelandStepShared";

export { verdictAnnouncement, respelledPause } from "./LakelandStepShared";
export { TypeView, type TypeViewProps } from "./TypeView";

/** The See-it card comes with this chunk too, off the lesson's first load. */
export { LakelandFlipCard };

/**
 * See it and Recall it (Phone Lesson v3, 3c/3d): the word anchor on the page
 * itself, no card. The step label above it is GauntletSteps'; the flag sits
 * at its right end. FlipStep keeps the state, the keys and the actions.
 */
export function SeeItView({
  member,
  lesson,
  lang,
  forward,
  revealed,
  example,
  primaryLabel,
  onAdvance,
  onCardAdvance,
  continueRef,
  pauseAttrs,
  flag,
  known,
}: {
  member: LessonMember;
  lesson: Lesson;
  lang: string;
  forward: boolean;
  revealed: boolean;
  example: CardExample | null;
  /** "Show meaning" or "Show the word", then "Continue". */
  primaryLabel: string;
  onAdvance: () => void;
  /** A tap on the card itself (kept separate so a held card's card tap can hold). */
  onCardAdvance?: () => void;
  continueRef?: Ref<HTMLButtonElement>;
  pauseAttrs?: Record<string, string>;
  flag: ReactNode;
  /** "I already know this word", where the step offers it: there before and after the reveal. */
  known: ReactNode;
}) {
  const parts = cardTargetParts(member, lang);
  const displayText = joinMarker(parts.article ?? parts.infinitiveMarker, parts.value);
  useStartAtTop(`${member.nid}:${forward}`);
  return (
    <div {...pauseAttrs} className={lk.flip} data-lk-flip="">
      <CardAudioButton member={member} step={forward ? "seeit" : "recall"} targetFirst={forward} answered={revealed} lang={lang} text={displayText} className={s.audio} />
      {flag}
      <LakelandFlipCard
        member={member}
        lesson={lesson}
        lang={lang}
        forward={forward}
        revealed={revealed}
        example={example}
        onAdvance={onCardAdvance ?? onAdvance}
      />
      <LearnActions
        learn
        primary={
          <button ref={continueRef} type="button" onClick={onAdvance} aria-keyshortcuts="Enter Space" className={lk.primary}>
            <span>{primaryLabel}</span>
            <span className={lk.kbd} aria-hidden="true"><kbd>Space</kbd></span>
          </button>
        }
        known={known}
        // Kept when there is none (a grammar card), so the main button stays where every other step has it.
        room
      />
    </div>
  );
}

/** Classes the static callers give the pieces they render into these views. */
export const stepClasses = { known: s.known, eyebrowRow: s.eyebrowRow, eyebrowPace: s.eyebrowPace };

/* ── Choose the meaning / Choose the word ──────────────────────────────── */

/** The fit to the screen's height makes the learned word and a meaning no smaller than this, in px as the learner sees them. */
const HEIGHT_FIT_MIN = { target: 28, meaning: 16 };
/** More rounds than any card needs (two faces of at most 76 px, a px at a time): a last guard, the loop ends by itself. */
const HEIGHT_FIT_ROUNDS = 300;

/**
 * All the answers stay whole on a short screen. Only where the page is taller than the screen: the
 * card first gives up its free space (data-lk-tight, LakelandLesson and LakelandSteps), and only if that isn't enough
 * may a word shrink, and only a long text (one standing on two lines, width-fitted smaller, or several meanings), or
 * when a choice stands on two lines, or the learner's text enlargement is on; then as far as needed, a px at a time,
 * down to HEIGHT_FIT_MIN. A short word with one-line choices is never shrunk, whatever the page's height. If the page
 * is still too tall at the minimum, every word gets its full size back and the page scrolls. It counts down from the
 * size it set itself to avoid applying text scaling twice. A face that already fits below its minimum stays as it is. The calculation runs after faces fit
 * their width (a child's effects and watchers come first), and again when they fit again. `drawn` names what stands on
 * the card (the card, and the options as useOptionFit left them): when it changes the card is put back as it was and
 * measured anew, so call this after useOptionFit.
 */
function useCardOnScreen(step: RefObject<HTMLElement | null>, drawn: string) {
  useLayoutEffect(function cardOnScreen() {
    const node = step.current;
    const page = node?.closest("main");
    if (!node || !page) return;
    const shrunk = new Map<HTMLElement, { was: string[]; set: string }>();
    // The page's own box: a step's entry animation moves what is in it, not this.
    const tooHigh = () => page.getBoundingClientRect().bottom + window.scrollY - window.innerHeight > 0.5;
    const putBack = () => {
      for (const [face, { was, set }] of shrunk) {
        // A face that has been fitted anew keeps the size that fit gave it. The box height is only ever set here.
        if (face.style.fontSize === set) [face.style.fontSize, face.style.lineHeight] = was;
        face.style.minHeight = was[2];
      }
      shrunk.clear();
    };
    const restore = () => {
      node.removeAttribute("data-lk-tight");
      putBack();
    };
    const standsOnTwoLines = (face: HTMLElement, seen: number) => {
      const rows = typeof face.querySelectorAll === "function" ? face.querySelectorAll("[data-card-line]").length : 0;
      if (rows >= 2) return true;
      if (face.ownerDocument) {
        try {
          if (countLines(faceBoxes(face as unknown as CardFitNode), seen) > 1) return true;
        } catch {
          // Not a laid-out face: fall through.
        }
      } else if (typeof face.offsetHeight === "number" && face.offsetHeight > seen * 1.5) {
        return true;
      }
      return false;
    };
    const widthFitMadeSmaller = (face: HTMLElement) => {
      if (face.style.fontSize !== "") return true;
      try {
        if (face.matches?.("[data-fit]") || (typeof face.querySelector === "function" && face.querySelector("[data-fit]"))) return true;
      } catch {
        // Not a DOM element (a unit test's stub face).
      }
      return false;
    };
    const longText = (face: HTMLElement, seen: number) => standsOnTwoLines(face, seen) || widthFitMadeSmaller(face);
    const choiceOnTwoLines = () => {
      if (typeof node.querySelectorAll !== "function" || typeof document === "undefined") return false;
      const choices = Array.from(node.querySelectorAll<HTMLElement>("[data-choice-number]"));
      for (const choice of choices) {
        const text = choice?.firstElementChild;
        if (!text || typeof choice.querySelector !== "function") continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        const rects = typeof range.getClientRects === "function" ? Array.from(range.getClientRects()).filter((rect) => rect.width > 0) : [];
        if (new Set(rects.map((rect) => Math.round(rect.top))).size > 1) return true;
      }
      return false;
    };
    let live = true; // fonts.ready can't be cancelled
    const fit = () => {
      if (!live) return;
      restore();
      if (!tooHigh()) return;
      node.setAttribute("data-lk-tight", "");
      // Each face with its size in the style sheet's px (`size`) and the least it may have in the same px (`least`).
      const faces = [...node.querySelectorAll<HTMLElement>("[data-lk-word-size], h2, [data-lk-answer]")].flatMap((face) => {
        const seen = parseFloat(getComputedStyle(face).fontSize);
        const min = face.hasAttribute("data-lk-word-size") ? HEIGHT_FIT_MIN.target : HEIGHT_FIT_MIN.meaning;
        if (!(seen > min)) return [];
        const scale = textScale(face, seen);
        // Whole hundredths where the text is scaled; the minimum is rounded up, so what is seen is never under it.
        return [{
          face,
          seen,
          scale,
          size: scale === 1 ? seen : Math.round((seen / scale) * 100) / 100,
          least: scale === 1 ? min : Math.ceil((min / scale) * 100) / 100,
        }];
      });
      const rootEnlarged = typeof document !== "undefined" && parseFloat(getComputedStyle(document.documentElement).fontSize) > 16.5;
      const enlarged = rootEnlarged || faces.some((one) => one.scale > 1.001);
      const choiceExpanded = choiceOnTwoLines();
      const allowed = new Map<HTMLElement, boolean>(faces.map((one) => [one.face, enlarged || choiceExpanded || longText(one.face, one.seen)] as const));
      for (let round = 0; round < HEIGHT_FIT_ROUNDS && tooHigh(); round++) {
        let next: (typeof faces)[number] | undefined;
        for (const one of faces) if (allowed.get(one.face) && one.size > one.least && (!next || one.face.offsetHeight > next.face.offsetHeight)) next = one;
        if (!next) break;
        const { face } = next;
        const was = shrunk.get(face)?.was ?? [face.style.fontSize, face.style.lineHeight, face.style.minHeight];
        next.size = Math.max(next.least, Math.ceil(next.size) - 1);
        const set = `${next.size}px`;
        Object.assign(face.style, { fontSize: set, lineHeight: "", minHeight: "0px" });
        shrunk.set(face, { was, set });
        // Not drawn smaller (the browser's own smallest size): this face has no more to give.
        const seen = parseFloat(getComputedStyle(face).fontSize);
        if (!(seen < next.seen)) next.least = next.size;
        next.seen = seen;
      }
      // Still too tall at the minimum: every word gets its full size back and the page scrolls.
      if (tooHigh() && shrunk.size > 0) putBack();
    };
    fit();
    let width = node.clientWidth;
    const stop = watchCardFit(node, {
      resize: () => { if (node.clientWidth !== width) { width = node.clientWidth; fit(); } },
      change: fit,
    });
    window.addEventListener("resize", fit);
    return () => {
      live = false;
      stop();
      window.removeEventListener("resize", fit);
      restore();
    };
  }, [step, drawn]);
}

export interface ChooseViewProps {
  member: LessonMember;
  lesson: Lesson;
  lang: string;
  /** Choose the meaning (the word shown) or Choose the word (the meaning shown). */
  forward: boolean;
  options: readonly string[];
  /** Each option's own card marks (its English article); `options` stays plain text. */
  optionMarks?: readonly (EnglishMarks | undefined)[];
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
  optionMarks,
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
  const step = useRef<HTMLDivElement>(null);
  const promptId = useId();
  // Before the rest: a new card starts at the top, then fits and reveals from there.
  useStartAtTop(`${member.nid}:${forward}`);
  useDisplayOverridesRevision();
  const parts = cardTargetParts(member, lang);
  const displayText = joinMarker(parts.article ?? parts.infinitiveMarker, parts.value);
  const { shown, pending, reduced, style } = useMarkBeat(result, { skip: restored });
  const revealed = shown !== null;
  const outcome: SessionFeedbackOutcome | null = shown ? (shown.correct ? "correct" : "wrong") : null;
  const answer = forward ? displayGloss(options[correctIndex] ?? "") : options[correctIndex] ?? "";
  const ask = displayGloss(choiceMeaning(member));
  const askMarks = englishMarks(member, 0, ask, lang);
  const answerMarks = forward ? englishMarks(member, 0, answer, lang) : undefined;
  const greyTo = forward && !!answerMarks?.to && options.every((option) => startsWithTo(displayGloss(option)));
  const optionArticles = forward && !greyTo ? optionMarks?.map((marks) => marks?.article ?? null) : undefined;
  const measured = forward
    ? options.map((option, index) => `${displayGloss(option)}${optionMarks?.[index]?.mark ?? ""}`)
    : options;
  const fit = useOptionFit(controls, measured, { cut: forward, textClass: s.choiceText, probeClass: s.optionProbe, articles: optionArticles });
  useCardOnScreen(step, `${member.nid}:${forward}:${fit.size ?? ""}:${fit.drawn.map((one) => one.text).join("|")}`);
  // At large text the sticky actions group (banner + known
  // slot) can cover the revealed correct choice. Once per reveal, after layout,
  // scroll the least amount that shows it above the group; no scroll at all
  // when the choice is already in sight (whole, above the group, however near),
  // instant (no smooth scroll), no focus change.
  useLayoutEffect(function revealScroll() {
    if (!revealed || typeof window === "undefined" || typeof window.scrollBy !== "function") return;
    const group = controls.current;
    if (!group) return;
    const choice = group.querySelector<HTMLElement>('[data-reveal="correct"]');
    const cover = group.closest('[data-lk-step="choose"]')?.querySelector<HTMLElement>("[data-lk-learn-actions]");
    if (!choice || !cover) return;
    const box = choice.getBoundingClientRect();
    const coverTop = cover.getBoundingClientRect().top;
    if (box.bottom <= coverTop) return;
    const delta = revealScrollDelta({ choiceTop: box.top, choiceBottom: box.bottom, coverTop, minTop: 0 });
    if (delta > 0) window.scrollBy({ top: delta, behavior: "auto" });
  }, [revealed]);
  // ChooseView mounts only under useNextBuild() (LakelandStepsProvider), including
  // a kill-switch build with the device override, so it has no flag-off branch.
  // The compact banner keeps "Answer restored." visually hidden, so screen
  // readers hear it once after the verdict.
  const verdict = useVerdict({ outcome, restored, affirmationIndex, correctText: answer, modality, onAdvance, settleMs: reduced ? 0 : MARK_EASE_MS, restoredNote: restored });
  const continueButton = revealed && verdict.showContinue && (
    <RaisedAction ref={verdict.continueRef} type="button" className={`${s.primary} ${s.verdictAction}`} onClick={verdict.resolve} data-lk-held={verdict.held ? "" : undefined} tone={outcome === "wrong" ? "wrong" : "primary"}>
      Continue
    </RaisedAction>
  );
  return (
    <div ref={step} className={s.step} data-lk-step="choose" style={style} data-lk-restored={restored ? "" : undefined} {...verdict.attrs}>
      <CardAudioButton member={member} step={forward ? "choose-meaning" : "choose-word"} targetFirst={forward} answered={revealed} lang={lang} text={displayText} className={s.audio} restored={restored} />
      {flag}
      <div className={s.anchor}>
        {/* As the flashcard: the prompt with its meta line under it, the
            hairline, then the answer's slot. Choose the meaning: the word is
            the prompt and the meaning's slot waits under the hairline. Choose
            the word: the cue is the prompt, and the word's slot waits, sized,
            for the answer. Two equal halves in the space above the choices. */}
        <div data-lk-half="prompt">
        {forward ? (
          <HeroWord member={member} lang={lang} shown appear={false} front />
        ) : (
          <FitFace as="h2" className={cx(lk.cue, s.chooseCue)} fitKey={markedText(ask, askMarks)} id={prompt ? `${promptId}-cue` : undefined}>
            <SenseText text={ask} marks={askMarks} />
          </FitFace>
        )}
        {prompt && <FragmentLine prompt={prompt} lang={lang} id={`${promptId}-line`} className={s.label} />}
        <MetaLine member={member} revealed={revealed} />
        </div>
        <div className={lk.rule} aria-hidden="true" data-lk-rule="" />
        <div className={cx(lk.rest, s.restCompact)} data-lk-rest="">
          <div className={lk.meaning} data-lk-meaning="">
            {forward ? (
              <FitFace
                as="p"
                className={cx(lk.meaningText, revealed ? lk.arrive : s.concealed)}
                fitKey={markedText(answer, answerMarks)}
                aria-hidden={revealed ? undefined : true}
                data-lk-answer=""
              >
                <SenseText text={answer} marks={answerMarks} />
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
        <div ref={controls} className={cx(s.choices, visualStyles.scope)} role="group" data-numbered-choices aria-label="Answer choices" aria-describedby={prompt ? `${promptId}-cue ${promptId}-line` : undefined} data-toast-controls="" style={fit.size === null ? undefined : { "--lk-option-size": `${fit.size}px` } as CSSProperties}>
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
                  {forward ? (
                    greyTo ? (
                      <span><MarkedText text={fit.drawn[index].text} marks={{ ...(optionMarks?.[index] ?? {}), article: null, to: true }} plain /></span>
                    ) : (optionMarks?.[index]?.article || optionMarks?.[index]?.question) ? (
                      <MarkedText
                        text={fit.drawn[index].text}
                        marks={optionMarks[index]}
                        articleAriaHidden
                        plain
                      />
                    ) : fit.drawn[index].text
                  ) : <TargetText lang={lang} text={option} />}
                  {/* Meanings left out for want of room: unseen, in the text for screen readers. */}
                  {forward && fit.drawn[index].rest && <span className={s.optionRest}>{fit.drawn[index].rest}</span>}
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
  useStartAtTop(member.nid);
  useDisplayOverridesRevision();
  const parts = cardTargetParts(member, lang);
  const displayText = joinMarker(parts.article ?? parts.infinitiveMarker, parts.value);
  const { shown, pending, reduced, style } = useMarkBeat(result, { skip: restored });
  const revealed = shown !== null;
  const outcome: SessionFeedbackOutcome | null = shown ? (shown.correct ? "correct" : "wrong") : null;
  const displayOption = (option: string) => option.replaceAll("-", " ");
  const ask = displayGloss(choiceMeaning(member));
  const askMarks = englishMarks(member, 0, ask, lang);
  const verdict = useVerdict({ outcome, restored, affirmationIndex, correctText: displayOption(answer), modality, onAdvance, settleMs: reduced ? 0 : MARK_EASE_MS, restoredNote: restored });
  return (
    <div className={s.step} data-lk-step="article" style={style} data-lk-restored={restored ? "" : undefined} {...verdict.attrs}>
      <CheckRow outcome={outcome} affirmationIndex={affirmationIndex} restored={restored} />
      <CardAudioButton member={member} step="article" targetFirst={false} answered={revealed} lang={lang} text={displayText} className={s.audio} restored={restored} />
      {flag}
      <div className={s.anchor}>
        <HeroWord member={member} lang={lang} shown appear={false} text={question} front />
        <div className={lk.meaning} data-lk-meaning="">
          <FitFace as="p" className={lk.meaningText} fitKey={markedText(ask, askMarks)}>
            <SenseText text={ask} marks={askMarks} />
          </FitFace>
        </div>
        <p className={lk.meta} data-lk-meta="">
          {hasUsageNote(member) && <UsageNoteSlot member={member} revealed={revealed} />}
        </p>
      </div>
      <div className={s.thumb}>
        <p className={s.label}>{label}</p>
        {/* One column per option up to three ("en", "ett"), else two rows of two. */}
        <div ref={controls} className={cx(s.choices, visualStyles.scope)} role="group" data-numbered-choices aria-label={groupLabel} data-columns={options.length <= 3 ? options.length : 2} data-toast-controls="">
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

/* ── A review: the eyebrow row, the card, its grades ───────────────────── */

/** Quick review, where a lesson's step label stands: visible while practising. */
export function ReviewEyebrow({ on, onChange, paceLabel, hint, buttonRef }: {
  buttonRef?: Ref<HTMLButtonElement>;
  on: boolean;
  onChange: (on: boolean) => void;
  paceLabel?: string;
  hint?: string;
}) {
  return (
    <div className={s.eyebrowRow} data-lk-eyebrow-row="">
      <QuickReviewSwitch buttonRef={buttonRef} on={on} onChange={onChange} hint={hint} classNames={{ button: s.switch, track: s.track, thumb: s.thumbDot }} />
      {paceLabel && <span className={s.eyebrowPace} data-lk-review-pace="">{paceLabel}</span>}
    </div>
  );
}

const KEYS_LINE = "Use 1–4 to rate, or Tab and Enter.";

const GRADES: readonly { rating: Rating; label: string; cue: string }[] = [
  { rating: 1, label: "Again", cue: "I missed it" },
  { rating: 2, label: "Hard", cue: "I struggled" },
  { rating: 3, label: "Good", cue: "I recalled it" },
  { rating: 4, label: "Easy", cue: "I knew it instantly" },
];

const noopGrade = () => {};

/** Each button draws its name and time; the cue stays in its aria-label, and in the unseen sizer too. */
function Grades({ intervals, onGrade, sizer = false, reserveInterval = false }: {
  intervals: Record<Rating, string> | null;
  onGrade: (rating: Rating, pointer: boolean) => void;
  sizer?: boolean;
  reserveInterval?: boolean;
}) {
  const titleId = useId();
  return (
    <div className={s.gradesBlock}>
      <p id={sizer ? undefined : titleId} className={s.gradesTitle}>How did you remember it?</p>
      <div className={cx(s.grades, visualStyles.scope)} {...(sizer ? {} : { role: "group", "aria-labelledby": titleId, "data-numbered-choices": true })}>
        {GRADES.map(({ rating, label, cue }) => {
          const interval = intervals?.[rating];
          const hidden = sizer ? undefined : true;
          const content = (
            <>
              <b aria-hidden={hidden}>{label}</b>
              {(interval || (sizer && reserveInterval)) && (
                <span aria-hidden={hidden} className={s.gradeInterval}>{interval || "\u00a0"}</span>
              )}
            </>
          );
          if (sizer) return <span key={rating} className={s.grade}>{content}</span>;
          return (
            <button key={rating} type="button" className={s.grade}
              onClick={event => onGrade(rating, event.detail > 0)}
              data-choice-number={rating} aria-keyshortcuts={String(rating)}
              aria-label={interval ? `${label}, ${cue}, next review in ${interval}` : `${label}, ${cue}`}>
              {content}
              <span className={s.kbd} aria-hidden="true"><kbd>{rating}</kbd></span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The rating guide, until "Got it": taught before the first card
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

/** "How ratings work" in a review's ⋯ menu: offered while the current review can open the guide, and closes the menu. */
export function ReviewRatingGuideMenuItem() {
  const guide = useReviewRatingGuide();
  if (!guide || !guide.available || guide.open) return null;
  return (
    <Button
      tone="quiet"
      onClick={(event) => {
        const details = event.currentTarget.closest("details");
        if (details) (details as HTMLDetailsElement).open = false;
        if (typeof event.currentTarget.blur === "function") event.currentTarget.blur();
        guide.show();
      }}
    >
      How ratings work
    </Button>
  );
}

type SavedGuideField =
  | {
    kind: "input";
    el: HTMLInputElement | HTMLTextAreaElement;
    start: number | null;
    end: number | null;
    direction: "forward" | "backward" | "none" | null;
    scrollLeft: number;
    scrollTop: number;
  }
  | { kind: "editable"; el: HTMLElement; range: Range | null };

function guideField(target: EventTarget | null): HTMLElement | null {
  if (!target || typeof target !== "object") return null;
  const node = target as HTMLElement;
  const closest = typeof (node as Element).closest === "function"
    ? (node as Element).closest("input, textarea, [contenteditable='true'], [contenteditable='']")
    : null;
  const el = (closest ?? node) as HTMLElement;
  if (!el || typeof el !== "object") return null;
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") return el;
  if (el.isContentEditable === true || el.getAttribute?.("contenteditable") === "true" || el.getAttribute?.("contenteditable") === "") return el;
  return null;
}

/**
 * The one rating guide screen for every review kind: the card area stays mounted behind it, hidden, inert and
 * aria-hidden, so a half-written answer, its cursor, the audio control's autoplay latch and the card's state stay.
 */
export function ReviewRatingGuideArea({ note, children }: { note: string; children: ReactNode }) {
  const guide = useReviewRatingGuide();
  const open = Boolean(guide?.open);
  const area = useRef<HTMLDivElement>(null);
  const lastField = useRef<SavedGuideField | null>(null);
  const wasOpen = useRef(false);

  const remember = (target: EventTarget | null) => {
    const el = guideField(target);
    if (!el || typeof area.current?.contains !== "function" || !area.current.contains(el)) return;
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      const field = el as HTMLInputElement | HTMLTextAreaElement;
      let start: number | null = null;
      let end: number | null = null;
      let direction: "forward" | "backward" | "none" | null = null;
      try {
        start = field.selectionStart;
        end = field.selectionEnd;
        direction = field.selectionDirection;
      } catch {
        // Some input types have no selection.
      }
      lastField.current = {
        kind: "input",
        el: field,
        start,
        end,
        direction,
        scrollLeft: field.scrollLeft,
        scrollTop: field.scrollTop,
      };
      return;
    }
    let range: Range | null = null;
    try {
      const selection = window.getSelection?.();
      if (selection && selection.rangeCount > 0 && el.contains(selection.anchorNode)) range = selection.getRangeAt(0).cloneRange();
    } catch {
      // A missing selection leaves focus alone.
    }
    lastField.current = { kind: "editable", el, range };
  };

  useEffect(() => {
    if (wasOpen.current && !open) {
      const saved = lastField.current;
      const region = area.current;
      const connected = saved && (saved.el as HTMLElement & { isConnected?: boolean }).isConnected !== false;
      const inside = saved && region && typeof region.contains === "function" && region.contains(saved.el);
      if (saved && connected && inside) {
        try {
          saved.el.focus({ preventScroll: true });
          if (saved.kind === "input") {
            const field = saved.el;
            if (saved.start !== null && saved.end !== null) {
              try {
                field.setSelectionRange(saved.start, saved.end, saved.direction ?? undefined);
              } catch {
                // A field type without selection keeps its focus.
              }
            }
            field.scrollLeft = saved.scrollLeft;
            field.scrollTop = saved.scrollTop;
          } else if (saved.range) {
            const selection = window.getSelection?.();
            if (selection) {
              selection.removeAllRanges();
              selection.addRange(saved.range);
            }
          }
        } catch {
          // Focus never blocks the card.
        }
      } else {
        const prompt = document.querySelector<HTMLElement>("main h2");
        if (prompt) {
          if (!prompt.hasAttribute("tabindex")) prompt.setAttribute("tabindex", "-1");
          prompt.focus({ preventScroll: true });
        }
      }
    }
    wasOpen.current = open;
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    return holdAnswerPauses();
  }, [open]);

  useEffect(() => {
    if (!open || !guide) return;
    const onKey = (event: KeyboardEvent) => {
      const confirm = event.key === "Enter" || event.key === " " || event.code === "Enter" ||
        event.code === "Space" || event.code === "NumpadEnter";
      const dismiss = event.key === "Escape" || event.key === "Esc" || event.code === "Escape";
      const number = /^(?:Digit|Numpad)[1-5]$/.test(event.code);
      if (!confirm && !dismiss && !number) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (confirm || dismiss) guide.hide();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, guide]);

  const mark = (event: SyntheticEvent) => remember(event.target);
  if (!guide) return <>{children}</>;
  return (
    <>
      {open && <Guide note={note} onDismiss={guide.hide} />}
      <div
        ref={area}
        data-lk-review-area=""
        hidden={open || undefined}
        inert={open ? true : undefined}
        aria-hidden={open ? true : undefined}
        style={{ display: open ? "none" : "contents" }}
        onFocusCapture={mark}
        onBlurCapture={mark}
        onInputCapture={mark}
        onSelectCapture={mark}
        onKeyUpCapture={mark}
        onMouseUpCapture={mark}
        onTouchEndCapture={mark}
      >
        {children}
      </div>
    </>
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
  reserveInterval?: boolean;
  member: LessonMember;
  lesson: Lesson;
  lang: string;
  forward: boolean;
  flipped: boolean;
  example: CardExample | null;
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
  /** The button under the grades in place of the one for a known word (its press goes to `onKnown`). Null: none. */
  secondary?: { readonly label: string } | null;
  /** What the card's texts call it. Anything but a word (a grammar card) turns over with "Show the answer". */
  subject?: string;
}

export function ReviewFlipView({
  reserveInterval = false,
  member,
  lesson,
  lang,
  forward,
  flipped,
  example,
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
  secondary,
  subject = "word",
}: ReviewFlipViewProps) {
  const underGrades = (
    <>
      <span>{secondary?.label ?? "I already know this word"}</span>
      <span aria-hidden="true"><kbd>5</kbd></span>
      {!secondary && <KnownSchedulingHint />}
    </>
  );
  const pointerFlipAt = useRef<number | null>(null);
  const dock = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  useStartAtTop(`${member.nid}:${forward}`);
  const parts = cardTargetParts(member, lang);
  const displayText = joinMarker(parts.article ?? parts.infinitiveMarker, parts.value);
  const againLine = `Again: this ${subject} comes back soon.`;
  // The guide comes first, before this card turns; a grade already committed
  // (a reload resting on it) is never held back behind it.
  const guide = showGuide && feedbackRating === null;
  const pace = useStudyPace();
  const againPause = useReadingPause({
    ms: againPauseMs(pace),
    ready: againHeld && feedbackRating === null && !guide,
    onAdvance: onAgainContinue,
    text: againLine,
    sound: true,
  });
  useEffect(() => {
    const el = dock.current;
    const root = document.documentElement;
    if (!el || typeof ResizeObserver === "undefined") return;
    let last = "";
    const write = () => {
      const next = `${Math.ceil(el.getBoundingClientRect().height)}px`;
      if (next !== last) {
        last = next;
        root.style.setProperty("--lk-dock-h", next);
      }
    };
    write();
    const observer = new ResizeObserver(write);
    observer.observe(el, { box: "border-box" });
    return () => {
      observer.disconnect();
      root.style.removeProperty("--lk-dock-h");
    };
  }, [guide]);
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
    <div {...againPause.attrs} className={lk.flip} data-lk-review-flip="" data-revealed={flipped}>
      <CardAudioButton member={member} step={forward ? "review-fwd" : "review-back"} targetFirst={forward} answered={flipped} lang={lang} text={displayText} className={s.audio} restored={restored} />
      {flag}
      <LakelandFlipCard
        member={member}
        lesson={lesson}
        lang={lang}
        forward={forward}
        revealed={flipped}
        example={example}
        onAdvance={() => { if (!flipped) pointerFlipAt.current = Date.now(); onFlip(); }}
        review
      />
      {/* The grades' stack is the tallest state of this group. Its room is kept,
          unseen, in every state and the live state rests at the bottom of it, so
          the flashcard above (centred in what is left) moves nothing when the
          card flips, and Show meaning and Continue keep the learn steps' place. */}
      <div ref={dock} className={cx(lk.actions, s.reviewActions)} data-lk-review-actions="">
        <div className={s.actionsSizer} aria-hidden="true" inert>
          <Grades intervals={intervals} onGrade={noopGrade} sizer reserveInterval={reserveInterval} />
          {secondary !== null && <span className={s.known}>{underGrades}</span>}
          <p className={s.keysLine}>{KEYS_LINE}</p>
        </div>
        <div ref={controls} className={s.actionsLive} data-toast-controls="">
          {!flipped ? (
            <>
              <button type="button" onClick={e => { if (e.detail > 0) pointerFlipAt.current = Date.now(); onFlip(); }} aria-keyshortcuts="Enter Space" className={lk.primary}>
                <span>{subject !== "word" ? "Show the answer" : forward ? "Show meaning" : "Show the word"}</span>
                <span className={lk.kbd} aria-hidden="true"><kbd>Space</kbd></span>
              </button>
              <p className={s.hintLine}>
                <span className={shellStyles.touchHint}>{TOUCH_FLIP_HINT}</span>
                <span className={shellStyles.keyHint}>{KEY_FLIP_HINT}</span>
              </p>
            </>
          ) : feedbackRating !== null ? (
            <RestingContinue
              onContinue={onFeedbackAdvance}
              line={restored ? "Answer restored." : ""}
              announcement={affirmationForIndex(affirmationIndex)}
            />
          ) : againHeld ? (
            <RestingContinue onContinue={againPause.resolve} line={againLine} />
          ) : (
            <>
              <Grades intervals={intervals} onGrade={(rating, pointer) => {
                if (pointer && withinMarkGuard(pointerFlipAt.current, Date.now())) return;
                onGrade(rating);
              }} />
              {secondary !== null && <button type="button" onClick={onKnown} aria-keyshortcuts="5" className={s.known}>{underGrades}</button>}
              <p className={s.keysLine} data-lk-keys-line="">{KEYS_LINE}</p>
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
  exitState?: SessionExitState;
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
  exitState,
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
          exit={<SessionExitControl exit={exitState} target={returnTarget} onBeforeExit={onBeforeExit} variant="lakeland" />}
          progress={<LessonMiniTrail completed={progress.completed} total={progress.total} />}
        />
        {exitState && <SessionExitFailureAlert exit={exitState} />}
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
      <rect width="24" height="24" rx="12" fill="var(--lk-lake-fill)" />
      <path d="M7.4 12.3l3.1 3.1 6.2-6.6" fill="none" stroke="var(--lk-lake-ink)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export interface SessionStateViewProps {
  /** The header's × (SessionExitControl, variant "lakeland"); none leaves the header out. */
  exit?: ReactNode;
  /** The header's progress, where the screen stands in a counted run. */
  progress?: ReactNode;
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
  progress = null,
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
          <SessionStageBar lakeland exit={exit} progress={progress} />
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

/** The end of a set: in this chunk, so the lesson's first load does not grow. */
export { SetEndView } from "./SetEndView";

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
