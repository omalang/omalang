"use client";

/**
 * The Pattern card: a card type of the Learn session. A P item of a lesson's play order (a Pattern, or a phrase) plays three steps in the Learn session's
 * own card frame:
 * - its fragment card: the fragment on the front, the English on the back (the flip step, `FlipStep`);
 * - its example card: front, then back (the same flip step); the line is drawn by the session from the item's pool
 * the first example when none is given;
 * - the typed step: the English is shown and the learner types it (`TypedExercise`, the card typed step): a Pattern's
 *  drawn example line when one is given (the line its example card showed), else the fragment; a phrase its own card.
 *  FRAGMENT-TYPING: when the line carries a production (a pack Content marked, guidedPack.ts), the step shows
 *  the line with a blank and asks for the marked part only: typed (`TypedExercise` with the part as its card), or an
 *  authored choice (`McExercise` with the authored options). Either reports through `onTyped`, so the session
 *  records it as the same production step, with the same retry.
 * The explanation is never on the card face: a small circled "?" in the flag's place opens it as an overlay. A
 * Pattern card has no report flag and no "I already know this word": it is not a card of the course.
 * Nothing here records: the session that hosts the card moves on (`onContinue`, `onTyped`) and records.
 */

import { useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Lesson, LessonMember } from "@/lib/content";
import { GAUNTLET_STEP_LABELS, type GauntletStepKind } from "@/lib/gauntlet";
import type { GuidedItemPair, GuidedPItem } from "@/lib/guidedPack";
import type { PatternProduction } from "@/lib/patternProduction";
import type { FragmentPrompt } from "./FragmentLine";
import { FlipStep, McExercise, TypedExercise } from "./GauntletCard";
import { FRAGMENT_COPY } from "./patternProductionCopy";
import styles from "@/components/ForestStudy.module.css";
import lakelandStyles from "@/components/LakelandLesson.module.css";
import { useLakelandSteps } from "@/components/LakelandSessionViews";

/** The three steps of a Pattern card's first play. */
export type PatternCardStep = "fragment" | "example" | "typed";

/** The step meter of a Pattern card: three steps, drawn by `GauntletSteps` with `PATTERN_STEP_LABELS`. */
export const PATTERN_STEP_SEQUENCE: readonly GauntletStepKind[] = ["flip_fwd", "flip_back", "typed"];

export const PATTERN_STEP_LABELS: Readonly<Record<GauntletStepKind, string>> = { ...GAUNTLET_STEP_LABELS, flip_back: "Example" };

/** The meter's labels for a choice production: its typed step names the choice (FRAGMENT-TYPING). */
export const PATTERN_CHOICE_STEP_LABELS: Readonly<Record<GauntletStepKind, string>> = { ...PATTERN_STEP_LABELS, typed: FRAGMENT_COPY.chooseStepLabel };

/** The meter's step for a Pattern card step. */
export function patternMeterStep(step: PatternCardStep): GauntletStepKind {
  return step === "fragment" ? "flip_fwd" : step === "example" ? "flip_back" : "typed";
}

/**
 * The card a Pattern card's flip step draws: index 0 is the fragment card, 1 the example card (`example`, else the first
 * example). A phrase's
 * fragment card is the phrase's own card when it is loaded (so it is drawn exactly as the word card is); every other
 * side is a card-shaped record of the item's text, with no sound file, no notes and no history of its own.
 */
export function patternCardMember(item: GuidedPItem, index: 0 | 1, cards: ReadonlyMap<string, LessonMember>, example?: GuidedItemPair): LessonMember {
  if (index === 0 && item.kind === "phrase") {
    const own = cards.get(item.itemId);
    if (own) return own;
  }
  const pair = index === 0 ? { front: item.front, back: item.back } : example ?? item.firstExample;
  return { nid: `guided-item:${item.itemId}:${index}`, en: pair.back, target: pair.front.text, pos: "phrase", syns: [], extras: {} };
}

/**
 * The card the typed step asks for: the prompt is an English, the answer its target side. A phrase asks for its own
 * card; a Pattern has no card, so the step uses the card typed step's rules on a card-shaped record of the line its
 * example card showed, or of the fragment when none is given.
 */
export function patternTypingMember(item: GuidedPItem, cards: ReadonlyMap<string, LessonMember>, example?: GuidedItemPair): LessonMember {
  const own = item.kind === "phrase" ? cards.get(item.itemId) : undefined;
  // FRAGMENT-TYPING: a line with a production asks for its marked part only, every accepted surface counting on Check.
  const production = patternProductionOf(item, example);
  if (production) {
    const [target, ...syns] = production.accepted;
    return { nid: `guided-item:${item.itemId}`, en: production.frame.back, target, pos: "phrase", syns, extras: {} };
  }
  const pair = item.kind === "pattern" && example ? example : { front: item.front, back: item.back };
  return own ?? { nid: `guided-item:${item.itemId}`, en: pair.back, target: pair.front.text, pos: "phrase", syns: [], extras: {} };
}

/**
 * FRAGMENT-TYPING: the production the typed step plays: a Pattern's line's own, set only in a pack Content marked. A
 * phrase has none (it keeps its card rule), and so does a line of an unmarked pack (the step plays as before).
 */
export function patternProductionOf(item: GuidedPItem, example?: GuidedItemPair): PatternProduction | undefined {
  return item.kind === "pattern" ? example?.production : undefined;
}

/** FRAGMENT-TYPING: the line around the blank, and the words of the step's modality. */
export function patternFragmentPrompt(production: PatternProduction): FragmentPrompt {
  return {
    before: production.frame.before,
    after: production.frame.after,
    instruction: production.mode === "choice" ? FRAGMENT_COPY.chooseInstruction : FRAGMENT_COPY.typeInstruction,
    field: FRAGMENT_COPY.field,
    blank: FRAGMENT_COPY.blank,
  };
}

const HELP_CLASS =
  "header-action absolute right-3 top-3 z-10 flex h-[44px] w-[44px] items-center justify-center rounded-xl text-(--color-text-faint) transition-colors hover:text-(--color-text)";

/** The circled "?" and the overlay it opens: the item's explanation, never on the card face. */
export function PatternHelp({ kind, text, className }: { kind: GuidedPItem["kind"]; text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  const label = kind === "phrase" ? "About this phrase" : "About this Pattern";

  useEffect(() => {
    if (!open) return;
    close.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        data-pattern-help=""
        className={className ?? HELP_CLASS}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
          <path d="M12 17h.01" />
        </svg>
      </button>
      {open && <PatternHelpInBody label={label} text={text} closeRef={close} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The overlay drawn straight into the page body (GL-5): a card's flip wrapper has a transform, which would make it
 * the containing block of the backdrop's `fixed inset-0`. In the body the backdrop covers the viewport and sits
 * above the stage bar and the dev strip, as the dialog says (modal).
 */
export function PatternHelpInBody(props: { label: string; text: string; closeRef?: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  return createPortal(<PatternHelpOverlay {...props} />, document.body);
}

/** The overlay of a Pattern card's explanation: the text and Close. A tap outside the panel closes it too. */
export function PatternHelpOverlay({ label, text, closeRef, onClose }: { label: string; text: string; closeRef?: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-pattern-help-overlay=""
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 px-4 pb-6 pt-16 sm:items-center"
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex w-full max-w-md flex-col gap-4 rounded-[18px] bg-(--color-surface) p-5 text-left text-(--color-text) shadow-lg">
        <p className="text-base font-medium leading-relaxed">{text}</p>
        <button ref={closeRef} type="button" className="min-h-[44px] self-end rounded-xl px-4 font-extrabold" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

export interface PatternCardProps {
  item: GuidedPItem;
  step: PatternCardStep;
  /** The lesson as the Learn session has it (the flip step reads it). */
  lesson: Lesson;
  /** The lesson's loaded cards: a phrase's own card. */
  cards: ReadonlyMap<string, LessonMember>;
  /** The flip steps: the learner has seen both sides and moves on. */
  onContinue: () => void;
  /** The typed step's verdict. */
  onTyped: (correct: boolean) => void;
  affirmationIndex?: number;
  /** The line of this play, drawn from the item's pool by the session (`playOrderExample`): the example card shows it and a
   * Pattern's typed step asks for it. The first example and the fragment when left out. */
  example?: GuidedItemPair;
}

/**
 * The typed step's exercise (no hooks, so the suites can read its callbacks): the card typed step, or, for a choice
 * production, the authored choice. Both report the verdict through `onTyped`, the one callback the session records.
 */
export function patternTypedExercise({
  item,
  lesson,
  cards,
  onTyped,
  affirmationIndex = 0,
  example,
  slots = {},
}: Pick<PatternCardProps, "item" | "lesson" | "cards" | "onTyped" | "affirmationIndex" | "example"> & { slots?: { flag?: ReactNode; learn?: boolean } }): ReactElement {
  const production = patternProductionOf(item, example);
  const member = patternTypingMember(item, cards, example);
  if (production?.mode === "choice" && production.choice) {
    return (
      <McExercise
        member={member}
        lesson={lesson}
        forward={false}
        mcPool={[]}
        authored={{ options: production.choice.options, correctIndex: production.choice.correct }}
        prompt={patternFragmentPrompt(production)}
        onResult={(result) => onTyped(result.correct)}
        affirmationIndex={affirmationIndex}
        {...slots}
      />
    );
  }
  return (
    <TypedExercise
      member={member}
      prompt={production ? patternFragmentPrompt(production) : undefined}
      onResult={(result) => onTyped(result.correct)}
      affirmationIndex={affirmationIndex}
      {...slots}
    />
  );
}

/** One step of a Pattern card, in the Learn session's card frame. */
export function PatternCard({ item, step, lesson, cards, onContinue, onTyped, affirmationIndex = 0, example }: PatternCardProps) {
  const { views } = useLakelandSteps();
  const help = (className?: string) => (item.explanation ? <PatternHelp kind={item.kind} text={item.explanation} className={className} /> : null);
  if (step === "typed") {
    const production = patternProductionOf(item, example);
    const exercise = patternTypedExercise({ item, lesson, cards, onTyped, affirmationIndex, example, slots: views ? { flag: help(lakelandStyles.flag), learn: true } : {} });
    // The Lakeland card frame is drawn by the sibling rule `.steps + [data-lk-step] > div:first-of-type`
    // (LakelandLesson.module.css): the step must stay the direct next sibling of the step meter, as
    // GauntletCard returns it, so no wrapper element in that look (GL-5).
    if (views) return exercise;
    return (
      <div className="contents" data-pattern-card="typed" data-pattern-kind={item.kind} data-pattern-production={production?.mode}>
        <div className={`${styles.exercise} relative flex flex-1 flex-col gap-2`}>{help()}{exercise}</div>
      </div>
    );
  }
  const index = step === "fragment" ? 0 : 1;
  const flip = <FlipStep member={patternCardMember(item, index, cards, example)} lesson={lesson} forward renderFlag={help} onDone={() => onContinue()} />;
  if (views) return flip;
  return (
    <div className="contents" data-pattern-card={step} data-pattern-kind={item.kind}>
      {flip}
    </div>
  );
}
