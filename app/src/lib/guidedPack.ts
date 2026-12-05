/**
 * Read the versioned Guided lesson pack. Its parser validates the fields the client uses
 * before rendering the lesson.
 */

import { parseGrammarExerciseInstance, parseGrammarSentence, type GrammarSentence } from "./grammarCatalog";
import type { GrammarExerciseInstance, GrammarExerciseOption } from "./grammarExercises";
import { FRAGMENT_PRODUCTION_CONTRACT, productionNames, validatePairProduction, type PatternProduction } from "./patternProduction";

export const GUIDED_PACK_SCHEMA = "guided-pack.v0";
export const GUIDED_PACK_SCHEMA_V1 = "guided-pack.v1";

/** The four evidence kinds a v1 word carries (spec FOUNDATIONS-REBUILD 3.4). */
export const GUIDED_LICENCE_KINDS: Readonly<Record<string, readonly string[]>> = {
  card: ["kind"],
  pattern_form: ["kind", "point_id"],
  name: ["kind"],
  supplied: ["kind", "point_id"],
};

/** The languages a `guided-pack.v0` file may be compiled for. A language plays Guided only when `GUIDED_LANGUAGES` (guidedLessons.ts) lists it too. */
export const GUIDED_PACK_LANGUAGES: readonly string[] = ["fi", "sv"];

/** The six exercise types of the unified lesson (UNIFIED-LESSON.md section 5). */
export const GUIDED_EXERCISE_TYPES = [
  "meaning_discrimination",
  "choice_blank",
  "whole_sentence_mc",
  "typed_blank",
  "ending_selection",
  "word_order",
] as const;

export interface GuidedFragmentPart {
  surface: string;
  /** The word's card. A name or a number has none. */
  cardId?: string;
  status?: "name" | "number";
}

export interface GuidedFragment {
  id: string;
  text: string;
  english: string;
  parts: GuidedFragmentPart[];
}

export interface GuidedExplanation {
  text: string;
  /** Where the "More" link goes: a step of the grammar lesson on its concept page. */
  reference: { conceptId: string; anchor: string };
}

/** An exercise item as `GrammarExerciseView` takes it: the item, its sentence and its options. */
export interface GuidedExercise {
  instance: GrammarExerciseInstance;
  sentence: GrammarSentence;
  options: GrammarExerciseOption[];
}

/** The exercise types that need typed input. A practice item of one of them carries a choice twin. */
export const GUIDED_TYPED_TYPES = ["typed_blank", "ending_selection"] as const;

export interface GuidedPractice extends GuidedExercise {
  /** The one line shown after a wrong answer, to the item or to its choice twin, whichever plays (at most 20 words). */
  feedbackLine: string;
  /**
   * On a typed item only, and always there: its choice twin, a choice blank
   * that plays in the item's place when typed input is off
   * (UNIFIED-LESSON.md section 9.2).
   */
  choiceTwin?: GuidedExercise;
}

/** What a practice entry shows: its choice twin when typed input is off and it has one, else the item itself. */
export function guidedPracticeExercise(practice: GuidedPractice, typingEnabled: boolean): GuidedExercise {
  const played = !typingEnabled && practice.choiceTwin ? practice.choiceTwin : practice;
  return { instance: played.instance, sentence: played.sentence, options: played.options };
}

export interface GuidedCloze {
  sentenceId: string;
  /** The grammar point that the blank tests. */
  testsPoint: string;
  /** Every card of the sentence. */
  cardIds: string[];
  instance: GrammarExerciseInstance;
  sentence: GrammarSentence;
  options: GrammarExerciseOption[];
}

export interface GuidedPoint {
  pointId: string;
  /** Shown on the explanation card and in the lesson summary: 1 to 6 words, no full stop. */
  title: string;
  /** The cards the point uses from its host lesson or a later one. */
  introducedCardIds: string[];
  /** Those of them that come from a later lesson. */
  earlyCardIds: string[];
  fragments: GuidedFragment[];
  explanation: GuidedExplanation;
  practice: GuidedPractice[];
  cloze: GuidedCloze[];
}

/**
 * One node of a v1 lesson's play order. A card node with `phrase` is a phrase item: it plays as a P item. A
 * Pattern node's `requiredCardIds` are the earlier cards it requires; the separate Grammar mode (Product's
 * later work) opens the Pattern once all of them are learned. Non-guided mode plays no Pattern.
 */
export type GuidedNode =
  | { type: "card"; cardId: string; notionId: string; secondSense: boolean; phrase: boolean }
  | { type: "pattern"; pointId: string; requiredCardIds: string[] };

/** A target-language side of a P item: its text and its words (a word's card, a name, or an untied form). */
export interface GuidedItemSide {
  text: string;
  parts: GuidedFragmentPart[];
}

/** One pair of a P item: the target side and its English. */
export interface GuidedItemPair {
  front: GuidedItemSide;
  back: string;
  /** Review-bank pairs only: the later card this pair uses; a review shows it once that card is played or learned. */
  availableAfterCard?: string;
  /**
   * FRAGMENT-TYPING: what the Pattern's typed step asks for on this pair (patternProduction.ts). Set only in a
   * pack that carries the `fragment_production` marker, where every Pattern pair has one; otherwise left out, and the
   * step plays as before.
   */
  production?: PatternProduction;
}

/**
 * A P item of a v1 lesson (spec FOUNDATIONS-REBUILD 3.5): a Pattern (`itemId` = its point id) or a fixed
 * phrase (`itemId` = the phrase card's id). The first play is front, back, the first example's front and
 * back, then the learner types the front from the back. The explanation is an optional tap-through,
 * never needed to answer. Reviews draw one pair of `examples`, the bank, which includes the first example.
 */
export interface GuidedPItem {
  itemId: string;
  kind: "pattern" | "phrase";
  front: GuidedItemSide;
  back: string;
  explanation?: string;
  firstExample: GuidedItemPair;
  examples: GuidedItemPair[];
}

export interface GuidedLesson {
  foundationsLessonId: string;
  position: number;
  /** v1 only: the lesson's Foundations ordinal (equal to its position). */
  ordinal?: number;
  /** v1 only: the sha256 of the resolved sequence; part of the resume fingerprint. */
  sequenceSha256?: string;
  /** v1 only: the play order. Its card nodes are `cardIds` and its P items are `items`, both in order. */
  nodes?: GuidedNode[];
  /** v1 only: the P items, one per Pattern node and per phrase card node, in node order. */
  items?: GuidedPItem[];
  cardIds: string[];
  /** The lesson's cards and every early card its points introduce. Only these get new-word screens and card steps. */
  preloadCardIds: string[];
  /** Cards of earlier lessons that the lesson's fragments and practice items use. */
  glossCardIds: string[];
  points: GuidedPoint[];
  /**
   * Set only by `guidedCardOnly`: the lesson plays its own cards with no point.
   * A pack file never carries it; `parseGuidedPack` does not read it.
   */
  cardsOnly?: true;
  /**
   * Set only by `guidedPatternOnly` (Grammar mode of non-guided mode): the lesson plays this one point and no card.
   * A pack file never carries it; `parseGuidedPack` does not read it.
   */
  patternOnly?: string;
}

export interface GuidedPack {
  schema: typeof GUIDED_PACK_SCHEMA | typeof GUIDED_PACK_SCHEMA_V1;
  language: string;
  courseVersion: string;
  checkerVersion: string;
  inputs: Record<string, string>;
  lessons: GuidedLesson[];
  /** v1 only: the served v0 pack this pack carries (spec FOUNDATIONS-REBUILD 3.5). */
  carriesV0?: { courseVersion: string; sha256: string };
  /**
   * v1 only, FRAGMENT-TYPING: Content's activation marker. Present only when Content has signed the pack's
   * productions off; the parser then requires a valid production on every Pattern pair and keeps them on the pairs.
   */
  fragmentProduction?: { contract: typeof FRAGMENT_PRODUCTION_CONTRACT; contentSignoff: string };
}

type Raw = Record<string, unknown>;

function fail(detail: string): never {
  throw new Error(`Invalid guided pack: ${detail}`);
}

function record(value: unknown, where: string, keys: readonly string[], optional: readonly string[] = []): Raw {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`${where} is not an object`);
  const raw = value as Raw;
  for (const key of keys) {
    if (!(key in raw)) fail(`${where} has no ${key}`);
  }
  for (const key of Object.keys(raw)) {
    if (!keys.includes(key) && !optional.includes(key)) fail(`${where} has an unknown field ${key}`);
  }
  return raw;
}

function text(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim() === "") fail(`${where} is not a text`);
  return value;
}

function list(value: unknown, where: string, min = 0, max = Number.POSITIVE_INFINITY): unknown[] {
  if (!Array.isArray(value)) fail(`${where} is not a list`);
  if (value.length < min || value.length > max) fail(`${where} has ${value.length} entries`);
  return value;
}

const CARD_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const POINT_ID = /^[a-z]{2}[0-9]{3}[a-z]?$/;

function cardIds(value: unknown, where: string, min = 0, max = Number.POSITIVE_INFINITY): string[] {
  const ids = list(value, where, min, max).map((entry, index) => {
    if (typeof entry !== "string" || !CARD_ID.test(entry)) fail(`${where}[${index}] is not a card id`);
    return entry;
  });
  if (new Set(ids).size !== ids.length) fail(`${where} names a card twice`);
  return ids;
}

function pointId(value: unknown, where: string): string {
  if (typeof value !== "string" || !POINT_ID.test(value)) fail(`${where} is not a point id`);
  return value;
}

function parseOption(value: unknown, where: string): GrammarExerciseOption {
  const raw = record(value, where, ["option_id", "label"], ["language", "card_id"]);
  return {
    optionId: text(raw.option_id, `${where}.option_id`),
    label: text(raw.label, `${where}.label`),
    language: raw.language === undefined ? undefined : text(raw.language, `${where}.language`),
    cardId: raw.card_id === undefined ? undefined : text(raw.card_id, `${where}.card_id`),
  };
}

const INSTANCE_FIELDS = [
  "exercise_instance_id",
  "language",
  "capability",
  "sentence_id",
  "sentence_revision_id",
  "tested",
  "target_spans",
  "prompt",
  "contract",
  "feedback",
] as const;

function parseInstance(value: unknown, where: string, language: string): GrammarExerciseInstance {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`${where} is not an object`);
  const raw = value as Raw;
  for (const key of INSTANCE_FIELDS) {
    if (!(key in raw)) fail(`${where} has no ${key}`);
  }
  const id = text(raw.exercise_instance_id, `${where}.exercise_instance_id`);
  if (raw.language !== language) fail(`${where}.language is not ${language}`);
  if (!(GUIDED_EXERCISE_TYPES as readonly unknown[]).includes(raw.capability)) {
    fail(`${where} has an unknown exercise type ${String(raw.capability)}`);
  }
  text(raw.sentence_id, `${where}.sentence_id`);
  list(raw.tested, `${where}.tested`);
  list(raw.target_spans, `${where}.target_spans`, 1);
  const prompt = raw.prompt;
  if (typeof prompt !== "object" || prompt === null) fail(`${where}.prompt is not an object`);
  text((prompt as Raw).text, `${where}.prompt.text`);
  const feedback = raw.feedback;
  if (typeof feedback !== "object" || feedback === null || typeof (feedback as Raw).explanation_ref !== "object" || (feedback as Raw).explanation_ref === null) {
    fail(`${where}.feedback has no explanation_ref`);
  }
  try {
    return parseGrammarExerciseInstance(id, raw);
  } catch (error) {
    fail(`${where}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseLicence(value: unknown, where: string): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`${where} is not a licence`);
  const raw = value as Raw;
  const keys = typeof raw.kind === "string" ? GUIDED_LICENCE_KINDS[raw.kind] : undefined;
  if (!keys) fail(`${where} has no known kind`);
  record(raw, where, keys);
  if (keys.includes("point_id")) pointId(raw.point_id, `${where}.point_id`);
  return raw.kind as string;
}

function parseSentence(value: unknown, where: string, instance: GrammarExerciseInstance): GrammarSentence {
  const raw = record(value, where, ["sentence_id", "sentence_revision_id", "display_text", "english_text", "tokens"]);
  const id = text(raw.sentence_id, `${where}.sentence_id`);
  if (id !== instance.sentenceId) fail(`${where} is not the sentence of its item (${instance.sentenceId})`);
  list(raw.tokens, `${where}.tokens`, 1).forEach((value, index) => {
    const at = `${where}.tokens[${index}]`;
    const token = record(value, at, [
      "token_index", "display_surface", "char_start", "char_end", "whitespace_after", "token_kind", "requires_card", "supplied",
    ], ["card_id"]);
    for (const [key, minimum] of Object.entries({ token_index: 0, char_start: 0, char_end: 1 })) {
      const offset = token[key];
      if (typeof offset !== "number" || !Number.isInteger(offset) || offset < minimum) fail(`${at}.${key} is not an integer of at least ${minimum}`);
    }
    for (const key of ["display_surface", "token_kind"]) {
      const value = token[key];
      if (typeof value !== "string" || value.length === 0) fail(`${at}.${key} is not a nonempty string`);
    }
    if (typeof token.whitespace_after !== "string") fail(`${at}.whitespace_after is not a string`);
    if (typeof token.requires_card !== "boolean") fail(`${at}.requires_card is not a boolean`);
    if (typeof token.supplied !== "boolean") fail(`${at}.supplied is not a boolean`);
    if ("card_id" in token && (typeof token.card_id !== "string" || !CARD_ID.test(token.card_id))) fail(`${at}.card_id is not a card id`);
  });
  let sentence: GrammarSentence;
  try {
    sentence = parseGrammarSentence(id, raw);
  } catch (error) {
    fail(`${where}: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const span of instance.targetSpans) {
    if (!(span.tokenStart >= 0 && span.tokenStart < span.tokenEnd && span.tokenEnd <= sentence.tokens.length)) {
      fail(`${where}: a target span of the item is outside the sentence`);
    }
  }
  return sentence;
}

function parseFragment(value: unknown, where: string): GuidedFragment {
  const raw = record(value, where, ["id", "text", "english", "parts"]);
  return {
    id: text(raw.id, `${where}.id`),
    text: text(raw.text, `${where}.text`),
    english: text(raw.english, `${where}.english`),
    parts: list(raw.parts, `${where}.parts`, 2, 5).map((entry, index) => {
      const part = record(entry, `${where}.parts[${index}]`, ["surface"], ["card_id", "status"]);
      const surface = text(part.surface, `${where}.parts[${index}].surface`);
      if (typeof part.card_id === "string" && CARD_ID.test(part.card_id) && part.status === undefined) {
        return { surface, cardId: part.card_id };
      }
      if ((part.status === "name" || part.status === "number") && part.card_id === undefined) {
        return { surface, status: part.status };
      }
      return fail(`${where}.parts[${index}] is not a card, a name or a number`);
    }),
  };
}

function parseChoiceTwin(value: unknown, where: string, language: string): GuidedExercise {
  const raw = record(value, where, ["instance", "sentence", "options"]);
  const instance = parseInstance(raw.instance, `${where}.instance`, language);
  if (instance.capability !== "choice_blank") fail(`${where}.instance is not a choice blank`);
  return {
    instance,
    sentence: parseSentence(raw.sentence, `${where}.sentence`, instance),
    options: list(raw.options, `${where}.options`, 2).map((entry, index) => parseOption(entry, `${where}.options[${index}]`)),
  };
}

function parsePractice(value: unknown, where: string, language: string): GuidedPractice {
  const raw = record(value, where, ["instance", "sentence", "options", "feedback_line"], ["choice_twin"]);
  const instance = parseInstance(raw.instance, `${where}.instance`, language);
  if (typeof raw.feedback_line !== "string") fail(`${where}.feedback_line is not a text`);
  const practice: GuidedPractice = {
    instance,
    sentence: parseSentence(raw.sentence, `${where}.sentence`, instance),
    options: list(raw.options, `${where}.options`).map((entry, index) => parseOption(entry, `${where}.options[${index}]`)),
    feedbackLine: raw.feedback_line,
  };
  const typed = (GUIDED_TYPED_TYPES as readonly string[]).includes(instance.capability);
  if (typed && raw.choice_twin === undefined) fail(`${where} is a typed item and has no choice_twin`);
  if (!typed && raw.choice_twin !== undefined) fail(`${where} is not a typed item and has a choice_twin`);
  if (typed) practice.choiceTwin = parseChoiceTwin(raw.choice_twin, `${where}.choice_twin`, language);
  return practice;
}

function parseCloze(value: unknown, where: string, language: string): GuidedCloze {
  const raw = record(value, where, ["sentence_id", "tests_point", "card_ids", "instance", "sentence", "options"]);
  const instance = parseInstance(raw.instance, `${where}.instance`, language);
  if (instance.capability !== "choice_blank") fail(`${where}.instance is not a choice blank`);
  const sentenceId = text(raw.sentence_id, `${where}.sentence_id`);
  if (sentenceId !== instance.sentenceId) fail(`${where}.sentence_id is not the sentence of its item`);
  return {
    sentenceId,
    testsPoint: pointId(raw.tests_point, `${where}.tests_point`),
    cardIds: cardIds(raw.card_ids, `${where}.card_ids`, 1),
    instance,
    sentence: parseSentence(raw.sentence, `${where}.sentence`, instance),
    options: list(raw.options, `${where}.options`, 2, 4).map((entry, index) => parseOption(entry, `${where}.options[${index}]`)),
  };
}

function parsePoint(value: unknown, where: string, language: string): GuidedPoint {
  const raw = record(value, where, ["point_id", "title", "introduced_card_ids", "early_card_ids", "fragments", "explanation", "practice", "cloze"]);
  const explanation = record(raw.explanation, `${where}.explanation`, ["text", "reference"]);
  const reference = record(explanation.reference, `${where}.explanation.reference`, ["concept_id", "anchor"]);
  const anchor = reference.anchor;
  if (typeof anchor !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(anchor)) fail(`${where}.explanation.reference.anchor is not a step id`);
  return {
    pointId: pointId(raw.point_id, `${where}.point_id`),
    title: text(raw.title, `${where}.title`),
    introducedCardIds: cardIds(raw.introduced_card_ids, `${where}.introduced_card_ids`, 0, 6),
    earlyCardIds: cardIds(raw.early_card_ids, `${where}.early_card_ids`, 0, 2),
    fragments: list(raw.fragments, `${where}.fragments`, 2, 4).map((entry, index) => parseFragment(entry, `${where}.fragments[${index}]`)),
    explanation: {
      text: text(explanation.text, `${where}.explanation.text`),
      reference: {
        conceptId: text(reference.concept_id, `${where}.explanation.reference.concept_id`),
        anchor,
      },
    },
    practice: list(raw.practice, `${where}.practice`, 2, 4).map((entry, index) => parsePractice(entry, `${where}.practice[${index}]`, language)),
    cloze: list(raw.cloze, `${where}.cloze`).map((entry, index) => parseCloze(entry, `${where}.cloze[${index}]`, language)),
  };
}

/**
 * The closings of a lesson (the `cloze` lists of its points) are found by the screen through their sentence id
 * across the whole lesson, and the screen names the point a closing tests from that lesson. So every closing
 * tests a point of its own lesson, and no two closings of a lesson share a sentence id. A pack that breaks
 * either is refused here, so the language plays as the Learn session. The message names ids only, never text.
 */
function checkClosings(lesson: GuidedLesson, where: string): void {
  const pointIds = new Set(lesson.points.map((point) => point.pointId));
  const seen = new Set<string>();
  for (const point of lesson.points) {
    for (const closing of point.cloze) {
      if (!pointIds.has(closing.testsPoint)) {
        fail(`${where} (lesson ${lesson.foundationsLessonId}): the closing ${closing.sentenceId} tests ${closing.testsPoint}, which is not a point of the lesson`);
      }
      if (seen.has(closing.sentenceId)) fail(`${where} (lesson ${lesson.foundationsLessonId}): two closings have the sentence id ${closing.sentenceId}`);
      seen.add(closing.sentenceId);
    }
  }
}

const V0_LESSON_FIELDS = ["foundations_lesson_id", "position", "card_ids", "preload_card_ids", "gloss_card_ids", "points"] as const;
const V1_LESSON_FIELDS = ["foundations_lesson_id", "position", "ordinal", "sequence_sha256", "nodes", "card_ids", "preload_card_ids", "gloss_card_ids", "items"] as const;

function parseNode(value: unknown, where: string): GuidedNode {
  if (typeof value === "object" && value !== null && (value as Raw).type === "pattern") {
    const raw = record(value, where, ["type", "point_id", "required_card_ids"]);
    return { type: "pattern", pointId: pointId(raw.point_id, `${where}.point_id`), requiredCardIds: cardIds(raw.required_card_ids, `${where}.required_card_ids`) };
  }
  const raw = record(value, where, ["type", "card_id", "notion_id", "second_sense", "phrase"]);
  if (raw.type !== "card") fail(`${where} is not a card or pattern node`);
  if (typeof raw.card_id !== "string" || !CARD_ID.test(raw.card_id)) fail(`${where}.card_id is not a card id`);
  if (typeof raw.notion_id !== "string" || !CARD_ID.test(raw.notion_id)) fail(`${where}.notion_id is not a notion id`);
  if (typeof raw.second_sense !== "boolean") fail(`${where}.second_sense is not a boolean`);
  if (typeof raw.phrase !== "boolean") fail(`${where}.phrase is not a boolean`);
  return { type: "card", cardId: raw.card_id, notionId: raw.notion_id, secondSense: raw.second_sense, phrase: raw.phrase };
}

function parseSide(value: unknown, where: string): GuidedItemSide {
  const raw = record(value, where, ["text", "tokens"]);
  const parts = list(raw.tokens, `${where}.tokens`, 1).map((entry, index): GuidedFragmentPart => {
    const at = `${where}.tokens[${index}]`;
    const token = record(entry, at, ["surface"], ["card_id", "licence"]);
    const surface = text(token.surface, `${at}.surface`);
    const kind = "licence" in token ? parseLicence(token.licence, `${at}.licence`) : undefined;
    if (token.card_id !== undefined) {
      if (typeof token.card_id !== "string" || !CARD_ID.test(token.card_id)) fail(`${at}.card_id is not a card id`);
      return { surface, cardId: token.card_id };
    }
    if (kind === "name") return { surface, status: "name" };
    if (kind === "card") fail(`${at} has a card licence and no card`);
    return { surface };
  });
  return { text: text(raw.text, `${where}.text`), parts };
}

/**
 * FRAGMENT-TYPING: the pack's language, whether its marker activates the productions, and the counts the
 * marker is checked against (counts only: no message names an id or a text).
 */
interface FragmentScope {
  language: string;
  active: boolean;
  pairs: number;
  missing: number;
}

function parsePair(value: unknown, where: string, bank = false, fragment?: { scope: FragmentScope; pattern: boolean }): GuidedItemPair {
  const optional = [...(bank ? ["available_after_card"] : []), ...(fragment ? ["production"] : [])];
  const raw = record(value, where, ["front", "back"], optional);
  const pair: GuidedItemPair = { front: parseSide(raw.front, `${where}.front`), back: text(raw.back, `${where}.back`) };
  if ("available_after_card" in raw) pair.availableAfterCard = cardIds([raw.available_after_card], `${where}.available_after_card`)[0];
  if (!fragment) return pair;
  if (fragment.pattern) fragment.scope.pairs += 1;
  if (!("production" in raw)) {
    if (fragment.pattern) fragment.scope.missing += 1;
    return pair;
  }
  if (!fragment.pattern) fail(`${where}.production is only for a Pattern pair`);
  // R3-01: names from the pack's own tokens (productionNames), so a name token that also carries a card id counts.
  const names = productionNames((raw.front as Raw).tokens);
  const result = validatePairProduction(fragment.scope.language, { text: pair.front.text, back: pair.back, names }, raw.production);
  if (!result.ok) fail(`${where}.production is not valid: ${result.errors.join(",")}`);
  // No marker: the production is checked and then left out, so the step plays exactly as before (B1).
  if (fragment.scope.active) pair.production = result.production;
  return pair;
}

function parseItem(value: unknown, where: string, scope?: FragmentScope): GuidedPItem {
  const raw = record(value, where, ["item_id", "kind", "front", "back", "first_example", "examples"], ["explanation"]);
  if (raw.kind !== "pattern" && raw.kind !== "phrase") fail(`${where}.kind is not pattern or phrase`);
  const itemId = raw.kind === "pattern" ? pointId(raw.item_id, `${where}.item_id`) : cardIds([raw.item_id], `${where}.item_id`)[0];
  const fragment = scope ? { scope, pattern: raw.kind === "pattern" } : undefined;
  const item: GuidedPItem = {
    itemId,
    kind: raw.kind,
    front: parseSide(raw.front, `${where}.front`),
    back: text(raw.back, `${where}.back`),
    firstExample: parsePair(raw.first_example, `${where}.first_example`, false, fragment),
    examples: list(raw.examples, `${where}.examples`, 1, 50).map((entry, index) => parsePair(entry, `${where}.examples[${index}]`, true, fragment)),
  };
  if ("explanation" in raw) {
    const explanation = text(raw.explanation, `${where}.explanation`);
    if (explanation.trim().split(/\s+/).length > 35) fail(`${where}.explanation has more than 35 words`);
    item.explanation = explanation;
  }
  return item;
}

function parseLesson(value: unknown, where: string, language: string, v1 = false, scope?: FragmentScope): GuidedLesson {
  const raw = record(value, where, v1 ? V1_LESSON_FIELDS : V0_LESSON_FIELDS);
  if (typeof raw.position !== "number" || !Number.isInteger(raw.position) || raw.position < 1) fail(`${where}.position is not a lesson position`);
  const lesson: GuidedLesson = {
    foundationsLessonId: text(raw.foundations_lesson_id, `${where}.foundations_lesson_id`),
    position: raw.position,
    cardIds: cardIds(raw.card_ids, `${where}.card_ids`),
    preloadCardIds: cardIds(raw.preload_card_ids, `${where}.preload_card_ids`),
    glossCardIds: cardIds(raw.gloss_card_ids, `${where}.gloss_card_ids`),
    points: v1 ? [] : list(raw.points, `${where}.points`, 1).map((entry, index) => parsePoint(entry, `${where}.points[${index}]`, language)),
  };
  checkClosings(lesson, where);
  if (!v1) return lesson;
  if (raw.ordinal !== raw.position) fail(`${where}.ordinal is not its position`);
  if (typeof raw.sequence_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(raw.sequence_sha256)) fail(`${where}.sequence_sha256 is not a sha256`);
  const nodes = list(raw.nodes, `${where}.nodes`, 1).map((entry, index) => parseNode(entry, `${where}.nodes[${index}]`));
  const items = list(raw.items, `${where}.items`).map((entry, index) => parseItem(entry, `${where}.items[${index}]`, scope));
  const cards = nodes.flatMap((node) => (node.type === "card" ? [node.cardId] : []));
  const wanted = nodes.flatMap((node) => (node.type === "pattern" ? [`pattern:${node.pointId}`] : node.phrase ? [`phrase:${node.cardId}`] : []));
  if (cards.join("\n") !== lesson.cardIds.join("\n")) fail(`${where}.card_ids are not the card nodes in order`);
  if (wanted.join("\n") !== items.map((item) => `${item.kind}:${item.itemId}`).join("\n")) fail(`${where}.items are not the Pattern and phrase nodes in order`);
  if (!lesson.cardIds.every((cardId) => lesson.preloadCardIds.includes(cardId))) fail(`${where}.preload_card_ids lacks a card of the lesson`);
  nodes.forEach((node, index) => {
    if (node.type !== "pattern") return;
    const before = new Set(nodes.slice(0, index).flatMap((entry) => (entry.type === "card" ? [entry.cardId] : [])));
    if (node.requiredCardIds.some((cardId) => cards.includes(cardId) && !before.has(cardId))) fail(`${where}.nodes[${index}].required_card_ids names a card that comes after the Pattern`);
  });
  return { ...lesson, ordinal: raw.position, sequenceSha256: raw.sequence_sha256, nodes, items };
}

/**
 * FRAGMENT-TYPING: the active pack's own pair for a line remembered from a draw (patternExamplePool.ts).
 * The remembered object may come from another revision of the pack (the marker added or removed, or a pack read again
 * on the same page after `resetGuidedLessons`), and its `production` is that revision's. The typed step plays the
 * active pack's pair with the same line and English, so a marked pack always asks for its part and an unmarked one
 * for the full line; undefined when the active item has no such line (the session then draws again).
 */
export function guidedActivePair(item: GuidedPItem, remembered: GuidedItemPair | null | undefined): GuidedItemPair | undefined {
  if (!remembered) return undefined;
  const pairs = [item.firstExample, ...item.examples];
  if (pairs.includes(remembered)) return remembered;
  return pairs.find((pair) => pair.front.text === remembered.front.text && pair.back === remembered.back);
}

/** Reads a `guided-pack.v0` or `guided-pack.v1` file. Throws on a file that does not match its schema. */
export function parseGuidedPack(value: unknown): GuidedPack {
  const raw = record(value, "the pack", ["schema", "language", "course_version", "checker_version", "inputs", "lessons"], ["carries_v0", "fragment_production"]);
  if (raw.schema !== GUIDED_PACK_SCHEMA && raw.schema !== GUIDED_PACK_SCHEMA_V1) fail(`the schema is ${String(raw.schema)}, not ${GUIDED_PACK_SCHEMA} or ${GUIDED_PACK_SCHEMA_V1}`);
  const v1 = raw.schema === GUIDED_PACK_SCHEMA_V1;
  let carriesV0: { courseVersion: string; sha256: string } | undefined;
  if ("carries_v0" in raw) {
    if (!v1) fail("carries_v0 is a guided-pack.v1 field");
    const carried = record(raw.carries_v0, "carries_v0", ["course_version", "sha256"]);
    if (typeof carried.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(carried.sha256)) fail("carries_v0.sha256 is not a sha256");
    carriesV0 = { courseVersion: text(carried.course_version, "carries_v0.course_version"), sha256: carried.sha256 };
  }
  const language = raw.language;
  if (typeof language !== "string" || !GUIDED_PACK_LANGUAGES.includes(language)) fail(`the language ${String(language)} has no Guided lessons`);
  if (typeof raw.inputs !== "object" || raw.inputs === null || Array.isArray(raw.inputs)) fail("inputs is not an object");
  const inputs: Record<string, string> = {};
  for (const [path, digest] of Object.entries(raw.inputs as Raw)) {
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) fail(`inputs.${path} is not a sha256`);
    inputs[path] = digest;
  }
  let fragmentProduction: GuidedPack["fragmentProduction"];
  if ("fragment_production" in raw) {
    if (!v1) fail("fragment_production is a guided-pack.v1 field");
    // R2-02: fixed messages only. `record()` names an unknown key verbatim, and the loader hands the message to the
    // warning sink (guidedLessons.ts), so a malformed key could carry an id or pack text there.
    const value = raw.fragment_production;
    if (typeof value !== "object" || value === null || Array.isArray(value)) fail("fragment_production is not an object");
    const marker = value as Raw;
    for (const key of ["contract", "content_signoff"]) if (!(key in marker)) fail(`fragment_production has no ${key}`);
    if (Object.keys(marker).some((key) => key !== "contract" && key !== "content_signoff")) fail("fragment_production has an unknown field");
    if (marker.contract !== FRAGMENT_PRODUCTION_CONTRACT) fail(`fragment_production.contract is not ${FRAGMENT_PRODUCTION_CONTRACT}`);
    fragmentProduction = { contract: FRAGMENT_PRODUCTION_CONTRACT, contentSignoff: text(marker.content_signoff, "fragment_production.content_signoff") };
  }
  const scope: FragmentScope | undefined = v1 ? { language, active: fragmentProduction !== undefined, pairs: 0, missing: 0 } : undefined;
  const lessons = list(raw.lessons, "lessons", 1).map((entry, index) => parseLesson(entry, `lessons[${index}]`, language, v1, scope));
  if (v1 && new Set(lessons.map((lesson) => lesson.position)).size !== lessons.length) fail("lessons repeat a position");
  // The marker holds only with a production on every Pattern pair (B1): counts only, never an id or a text.
  if (scope?.active && (scope.pairs === 0 || scope.missing > 0)) fail(`fragment_production: ${scope.missing} of ${scope.pairs} Pattern pairs have no production`);
  return {
    schema: v1 ? GUIDED_PACK_SCHEMA_V1 : GUIDED_PACK_SCHEMA,
    language,
    courseVersion: text(raw.course_version, "course_version"),
    checkerVersion: text(raw.checker_version, "checker_version"),
    inputs,
    lessons,
    ...(carriesV0 ? { carriesV0 } : {}),
    ...(fragmentProduction ? { fragmentProduction } : {}),
  };
}

/** The lesson of the pack for a Foundations lesson id, or null. */
export function guidedLessonOf(pack: GuidedPack, foundationsLessonId: string): GuidedLesson | null {
  return pack.lessons.find((lesson) => lesson.foundationsLessonId === foundationsLessonId) ?? null;
}
