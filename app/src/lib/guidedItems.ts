/**
 * Pure helpers of the Guided session's item screens.
 *
 * Nothing here reads a store, a flag or the network. The session (O1) owns the
 * queue and the records; these functions turn what it holds into what the
 * screens draw.
 */
import { senseLines, type LessonMember } from "./content";
import { displayGloss, verbatimGloss } from "./displayGloss";
import { RUN_SHOWN_FROM } from "./grammarBiteRun";
import type { GrammarSentence } from "./grammarCatalog";
import type { GrammarExerciseInstance, GrammarExerciseOption } from "./grammarExercises";

/** The authored limit of a wrong-answer line (UNIFIED-LESSON.md section 9.3, rule 4). */
export const GUIDED_FEEDBACK_MAX_WORDS = 20;

export type GuidedItemKind = "practice" | "cloze";

/** The option a choice item accepts, if it is a choice item with one right option. */
export function guidedCorrectOption(
  instance: GrammarExerciseInstance,
  options: readonly GrammarExerciseOption[] = instance.options ?? []
): GrammarExerciseOption | null {
  if (instance.contract.kind !== "option_ids" || instance.contract.correctOptionIds.length !== 1) return null;
  const id = instance.contract.correctOptionIds[0];
  return options.find((option) => option.optionId === id) ?? null;
}

/**
 * The item as it plays. A practice item plays as authored. A cloze sentence is
 * a choice blank with its options; with typing on it plays as its typed twin:
 * the same sentence and blank, the right option's form typed instead of chosen.
 * The twin keeps the item's id, so one sentence is one item whichever way it
 * is answered. A cloze whose right option cannot be read stays a choice.
 */
export function guidedPlayedInstance(
  kind: GuidedItemKind,
  instance: GrammarExerciseInstance,
  options: readonly GrammarExerciseOption[] | undefined,
  typing: boolean
): GrammarExerciseInstance {
  if (kind !== "cloze" || !typing || instance.capability !== "choice_blank") return instance;
  const correct = guidedCorrectOption(instance, options ?? instance.options ?? []);
  if (!correct || !correct.label.trim()) return instance;
  const { options: _options, distractors: _distractors, ...rest } = instance;
  return {
    ...rest,
    capability: "typed_blank",
    contract: { kind: "accepted_surfaces", acceptedAnswers: [correct.label] },
  };
}

/** An item with what it is drawn from. */
export interface GuidedPlayable {
  instance: GrammarExerciseInstance;
  sentence?: GrammarSentence;
  options?: readonly GrammarExerciseOption[];
}

/**
 * What plays for an item. A practice entry with a
 * choice twin plays as authored with typing on, and as its twin with typing
 * off: the rule of `guidedPracticeExercise` in `guidedPack.ts`. The parser
 * puts a twin on every typed item and on no other. The twin is a lesson item
 * of its own, with its own id, sentence and options. A cloze sentence follows
 * `guidedPlayedInstance`.
 *
 * The options given beside an item are kept for every item that is answered
 * by choosing (the pack stores them there; the item need not repeat them).
 * Only the typed form of a cloze has none.
 */
export function guidedPlayedItem(
  kind: GuidedItemKind,
  authored: GuidedPlayable,
  choiceTwin: GuidedPlayable | undefined,
  typing: boolean
): GuidedPlayable {
  if (kind === "practice") {
    return !typing && choiceTwin ? choiceTwin : authored;
  }
  const instance = guidedPlayedInstance(kind, authored.instance, authored.options, typing);
  return { instance, sentence: authored.sentence, options: instance.contract.kind === "option_ids" ? authored.options : undefined };
}

/**
 * The meaning shown for a tapped word: the first sense of its card, from the
 * card data the session loaded before its first screen. Null when the card
 * could not be loaded. No request is made. A lesson's fixed gloss for the word (a card-face token row) is shown
 * as written instead.
 */
export function guidedCardMeaning(member: LessonMember | null, fixed?: string): string | null {
  if (fixed !== undefined) return displayGloss(verbatimGloss(fixed));
  if (!member) return null;
  const line = senseLines(member)[0];
  return line ? displayGloss(line) : null;
}

/**
 * The item without its card look-ups. In a grammar lesson a word of the
 * sentence, an option or a tile opens its card, which is fetched when asked
 * for. A Guided session makes no request after its first screen, and every
 * word of an item is learned, introduced earlier in the session, or shown in
 * the tap-for-meaning row (`tap_gloss`). So the item is drawn as plain text:
 * the card ids that would make look-up controls are left out. Grading reads
 * none of them.
 */
export function guidedPlainItem<T extends GrammarExerciseOption>(
  instance: GrammarExerciseInstance,
  sentence: GrammarSentence | undefined,
  options: readonly T[] | undefined
): { instance: GrammarExerciseInstance; sentence: GrammarSentence | undefined; options: Array<Omit<T, "cardId" | "cardIds">> | undefined } {
  const plainOption = <O extends GrammarExerciseOption>(option: O) => {
    const { cardId: _cardId, cardIds: _cardIds, ...rest } = option as O & { cardIds?: unknown };
    return rest as Omit<O, "cardId" | "cardIds">;
  };
  const { links: _promptLinks, ...prompt } = instance.prompt;
  const { links: _feedbackLinks, ...feedback } = instance.feedback;
  return {
    instance: {
      ...instance,
      prompt,
      feedback,
      targetSpans: instance.targetSpans.map(({ cardId: _cardId, ...span }) => span),
      ...(instance.options ? { options: instance.options.map(plainOption) } : {}),
    },
    sentence: sentence
      ? { ...sentence, tokens: sentence.tokens.map(({ cardId: _cardId, ...token }) => ({ ...token, requiresCard: false })) }
      : undefined,
    options: options ? options.map(plainOption) : undefined,
  };
}

/**
 * The capabilities whose English line waits for the answer, because the translation is the answer
 * (the same two as `MEANING_IDENTIFICATION_CAPABILITIES` in `GrammarExerciseView`; a test keeps them equal).
 */
export const GUIDED_CUE_SKIPPED: ReadonlySet<string> = new Set(["meaning_discrimination", "form_identification"]);

/**
 * The line above an item and, for a whole-order choice, the sentence under it. An item that carries an authored
 * cue (`prompt.gloss`, Course's `semantic_cue`) shows the cue as its meaning line, where the view would show the
 * sentence's English; an authored `meaningConstraint` still wins, and the items whose translation is the answer
 * keep their rule. A `whole_sentence_mc` item whose right option is its own sentence is drawn without that
 * sentence (it would print the answer), with the cue, else the sentence's English, as its meaning line. Any
 * other item is returned as the same objects.
 */
export function guidedCueView(
  instance: GrammarExerciseInstance,
  sentence: GrammarSentence | undefined,
  options: readonly GrammarExerciseOption[] | undefined
): { instance: GrammarExerciseInstance; sentence: GrammarSentence | undefined } {
  if (GUIDED_CUE_SKIPPED.has(instance.capability)) return { instance, sentence };
  const right = instance.capability === "whole_sentence_mc" && sentence ? guidedCorrectOption(instance, options ?? instance.options ?? []) : null;
  const ownSentence = right !== null && sentence !== undefined && right.label.normalize("NFC") === sentence.displayText.normalize("NFC");
  const cue = instance.prompt.gloss?.trim() ?? "";
  const meaning = instance.prompt.meaningConstraint?.trim() || cue || (ownSentence ? (sentence?.englishText.trim() ?? "") : "");
  const next = meaning && meaning !== instance.prompt.meaningConstraint ? { ...instance, prompt: { ...instance.prompt, meaningConstraint: meaning } } : instance;
  return { instance: next, sentence: ownSentence ? undefined : sentence };
}

/**
 * The right form to show after a miss, when the answer is a form in the
 * lesson's language (PLAYER.md mechanic 6: "the right form shown, one
 * reason"). A meaning choice has no form to show; its reason line says it.
 */
export function guidedRightForm(
  instance: GrammarExerciseInstance,
  options: readonly GrammarExerciseOption[] = instance.options ?? []
): string | null {
  const contract = instance.contract;
  if (contract.kind === "accepted_surfaces" || contract.kind === "verified_output") return contract.acceptedAnswers[0] ?? null;
  if (contract.kind === "licensed_surface") return contract.licensedEndings[0] ? `${contract.stem}${contract.licensedEndings[0]}` : null;
  const correct = guidedCorrectOption(instance, options);
  if (!correct) return null;
  return (correct.language ?? instance.language) === instance.language ? correct.label : null;
}

/**
 * The run after an answer (PLAYER.md mechanic 2): first-try answers only. A
 * right second chance leaves the run as it is; any miss resets it.
 */
export function guidedRunAfter(run: number, correct: boolean, secondChance: boolean): number {
  if (!correct) return 0;
  return secondChance ? run : run + 1;
}

export interface GuidedBar {
  /** One segment per item of the session, requeued ones included. */
  segments: number;
  filled: number;
  /** `sparse` up to 30 segments, `dense` up to 60, `solid` above: how the bar draws its gaps. */
  density: "sparse" | "dense" | "solid";
}

/**
 * The lesson bar (UNIFIED-LESSON.md section 3.3): one segment per item. The
 * session gives the items done and the items still ahead, the current one and
 * every requeued one included; a requeued item therefore adds a segment.
 */
export function guidedBar(done: number, ahead: number): GuidedBar {
  const filled = Math.max(0, Math.floor(done));
  const segments = filled + Math.max(0, Math.floor(ahead));
  return { segments, filled, density: segments <= 30 ? "sparse" : segments <= 60 ? "dense" : "solid" };
}

export interface GuidedSummaryPoint {
  pointId: string;
  /** The point's can-do title ("Say who you and others are"). */
  title: string;
  reference: { conceptId: string; anchor: string };
}

/** What the session recorded, as its readers give it: ids, possibly repeated (one record per key counts). */
export interface GuidedSummaryRecords {
  /** Cards that became learned in this session. */
  wordsLearned: readonly string[];
  /** Points with a `grammar_point_met` record. */
  pointsMet: readonly string[];
  /** Points with a learned record (`grammar_point_learned` or the lesson's completion). */
  pointsLearned: readonly string[];
}

export interface GuidedSummaryFigures {
  wordsLearned: number;
  pointsLearned: number;
  /** The lesson's points the learner has met or learned, in the lesson's order. */
  points: Array<GuidedSummaryPoint & { learned: boolean }>;
}

/**
 * The lesson summary's figures (UNIFIED-LESSON.md section 3.3): words learned,
 * grammar points learned, and the "More" links of the points met. Each record
 * counts once per key; a point outside the lesson is not listed.
 */
export function guidedSummaryFigures(
  lessonCardIds: readonly string[],
  lessonPoints: readonly GuidedSummaryPoint[],
  records: GuidedSummaryRecords
): GuidedSummaryFigures {
  const cards = new Set(lessonCardIds);
  const words = new Set(records.wordsLearned.filter((id) => cards.has(id)));
  const met = new Set(records.pointsMet);
  const learned = new Set(records.pointsLearned);
  const points = lessonPoints
    .filter((point) => met.has(point.pointId) || learned.has(point.pointId))
    .map((point) => ({ ...point, learned: learned.has(point.pointId) }));
  return { wordsLearned: words.size, pointsLearned: points.filter((point) => point.learned).length, points };
}

/** Whether the run chip shows (from 3 in a row, as in a bite). */
export function guidedRunShown(run: number): boolean {
  return run >= RUN_SHOWN_FROM;
}
