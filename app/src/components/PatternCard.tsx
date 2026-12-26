"use client";

/**
 * A Pattern or phrase in a lesson's play order plays three steps in the Learn session's
 * own card frame:
 * - its fragment card: the fragment on the front, the English on the back (the flip step, `FlipStep`);
 * - its example card: front, then back (the same flip step); the line is drawn by the session from the item's pool
 *   (patternExamplePool.ts), the first example when none is given;
 * - the typed step: a phrase uses its own card. An unmarked Pattern uses its own fragment and cue. When that fragment is
 *   a whole example, unmarked v1 waits and unmarked v2 has no typed step (`PATTERN_FLIPS_STEP_SEQUENCE`).
 *   When the line carries a production (marked in the pack, guidedPack.ts), the step shows
 *   the line with a blank and asks for the marked part only: typed (`TypedExercise` with the part as its card), or an
 *   authored choice (`McExercise` with the authored options). Either reports through `onTyped`, so the session
 *   records it as the same production step, with the same retry.
 * The explanation is never on the card face: a small circled "?" in the flag's place opens it in the help panel. A
 * Pattern card has no report flag and no "I already know this word": it is not a card of the course.
 * Nothing here records: the session that hosts the card moves on (`onContinue`, `onTyped`) and records.
 */

import { useRef, useState, type ReactElement, type ReactNode } from "react";
import { addedPronounAnswers } from "@/lib/addedPronoun";
import type { Lesson, LessonMember } from "@/lib/content";
import { verbatimGloss } from "@/lib/displayGloss";
import { GAUNTLET_STEP_LABELS, type GauntletStepKind } from "@/lib/gauntlet";
import type { GuidedItemPair, GuidedPItem } from "@/lib/guidedPack";
import { usableLegacyFragment, type PatternProduction } from "@/lib/patternProduction";
import type { FragmentPrompt } from "./FragmentLine";
import { FlipStep, McExercise, TypedExercise } from "./GauntletCard";
import { HelpPanel } from "./HelpPanel";
import { FRAGMENT_COPY } from "./patternProductionCopy";
import styles from "@/components/ForestStudy.module.css";
import lakelandStyles from "@/components/LakelandLesson.module.css";
import { useLakelandSteps } from "@/components/LakelandSessionViews";

/** The three steps of a Pattern card's first play. */
export type PatternCardStep = "fragment" | "example" | "typed";

/** The step meter of a Pattern card: three steps, drawn by `GauntletSteps` with `PATTERN_STEP_LABELS`. */
export const PATTERN_STEP_SEQUENCE: readonly GauntletStepKind[] = ["flip_fwd", "flip_back", "typed"];

/** The step meter of a flips-only Pattern card: See it, Example. */
export const PATTERN_FLIPS_STEP_SEQUENCE: readonly GauntletStepKind[] = PATTERN_STEP_SEQUENCE.slice(0, 2);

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
 * side is a card-shaped record of the item's text, with no sound file, no notes and no history of its own. Its English
 * is marked to show as the course wrote it: the dots between meanings belong to word cards.
 */
export function patternCardMember(item: GuidedPItem, index: 0 | 1, cards: ReadonlyMap<string, LessonMember>, example?: GuidedItemPair): LessonMember {
  if (index === 0 && item.kind === "phrase") {
    const own = cards.get(item.itemId);
    if (own) return own;
  }
  const pair = index === 0 ? { front: item.front, back: item.back } : example ?? item.firstExample;
  return { nid: `guided-item:${item.itemId}:${index}`, en: verbatimGloss(pair.back), target: pair.front.text, pos: "phrase", syns: [], extras: {} };
}

/**
 * The drawn example can supply a production. Its full text is never the typing target. With the course `language`, a
 * Pattern's typed answer also counts with its verb's subject pronoun added (lib/addedPronoun).
 */
export function patternTypingMember(item: GuidedPItem, cards: ReadonlyMap<string, LessonMember>, example?: GuidedItemPair, language?: string): LessonMember | null {
  const own = item.kind === "phrase" ? cards.get(item.itemId) : undefined;
  // FRAGMENT-TYPING: a line with a production asks for its marked part only, every accepted surface counting on Check.
  const production = patternProductionOf(item, example);
  if (production) {
    const [target, ...hidden_answers] = production.accepted;
    if (production.mode === "type") hidden_answers.push(...addedPronounAnswers(production.frame, production.accepted, language));
    return { nid: `guided-item:${item.itemId}`, en: verbatimGloss(production.frame.back), target, pos: "phrase", syns: [], hidden_answers, extras: {} };
  }
  if (item.kind === "pattern" && !usableLegacyFragment(item, example)) return null;
  const member: LessonMember = own ?? { nid: `guided-item:${item.itemId}`, en: verbatimGloss(item.back), target: item.front.text, pos: "phrase", syns: [], extras: {} };
  if (item.kind !== "pattern") return member;
  const added = addedPronounAnswers({ before: "", after: "", back: item.back }, [item.front.text], language);
  return added.length > 0 ? { ...member, hidden_answers: added } : member;
}

/**
 * The typed step uses the Pattern line's production only when the pack marks it. A
 * phrase has none (it keeps its card rule), and so does a line of an unmarked pack.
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

/** The circled "?" and the panel it opens: the item's explanation, never on the card face. */
export function PatternHelp({ kind, text, className }: { kind: GuidedPItem["kind"]; text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const label = kind === "phrase" ? "About this phrase" : "About this pattern";

  return (
    <>
      <button
        ref={opener}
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
      {open && <HelpPanel title={label} texts={[text]} opener={opener} onClose={() => setOpen(false)} data-pattern-help-overlay="" />}
    </>
  );
}

export function PatternUnavailable() {
  return <div data-pattern-unavailable="" role="status">This exercise isn’t available yet.</div>;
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
  /** The line shown on the example flip and the source of any active production. */
  example?: GuidedItemPair;
  /** Resolved by the screen for this render only. */
  typingMember?: LessonMember;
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
  typingMember,
  slots = {},
}: Pick<PatternCardProps, "item" | "lesson" | "cards" | "onTyped" | "affirmationIndex" | "example" | "typingMember"> & { slots?: { flag?: ReactNode; learn?: boolean } }): ReactElement {
  const production = patternProductionOf(item, example);
  const member = typingMember ?? patternTypingMember(item, cards, example);
  if (!member) return <PatternUnavailable />;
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
      standaloneFragment={item.kind === "pattern" && !production}
      prompt={production ? patternFragmentPrompt(production) : undefined}
      onResult={(result) => onTyped(result.correct)}
      affirmationIndex={affirmationIndex}
      {...slots}
    />
  );
}

/** One step of a Pattern card, in the Learn session's card frame. */
export function PatternCard({ item, step, lesson, cards, onContinue, onTyped, affirmationIndex = 0, example, typingMember }: PatternCardProps) {
  const { views } = useLakelandSteps();
  const help = (className?: string) => (item.explanation ? <PatternHelp kind={item.kind} text={item.explanation} className={className} /> : null);
  if (step === "typed") {
    const production = patternProductionOf(item, example);
    const exercise = patternTypedExercise({ item, lesson, cards, onTyped, affirmationIndex, example, typingMember, slots: views ? { flag: help(lakelandStyles.flag), learn: true } : {} });
    // The Lakeland card frame is drawn by the sibling rule `.steps + [data-lk-step] > div:first-of-type`
    // (LakelandLesson.module.css): the step must stay the direct next sibling of the step meter, as
    // GauntletCard returns it, so no wrapper element in that look.
    if (views || exercise.type === PatternUnavailable) return exercise;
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
