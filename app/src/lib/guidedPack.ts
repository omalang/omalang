/**
 * A Guided pack holds each lesson's cards, grammar points and examples.
 * Version 1 adds a fixed play order. Version 2 also supports checked cards.
 * The parser rejects unknown fields, missing fields and invalid values.
 */

import { FI08_KEY, FI08_PATTERN, FI18_CHECK, FI964, findNode, nodePlaces, type Fi964Gate } from "./guidedGateOwners";
import { bindReviewedSafety, type ReviewedSafety } from "./guidedSafetyReview";
import { verifySignoffMarker, verifyV2FragmentSignoff } from "./guidedFragmentSignoff";
import { canonicalJson } from "./canonicalJson";
import { COURSES } from "./courseLanguages.mjs";
import { parseGrammarExerciseInstance, parseGrammarSentence, type GrammarSentence } from "./grammarCatalog";
import type { GrammarExerciseInstance, GrammarExerciseOption } from "./grammarExercises";
import { FRAGMENT_PRODUCTION_CONTRACT, productionNames, validatePairProduction, type PatternProduction } from "./patternProduction";

export const GUIDED_PACK_SCHEMA = "guided-pack.v0";
export const GUIDED_PACK_SCHEMA_V1 = "guided-pack.v1";
export const GUIDED_PACK_SCHEMA_V2 = "guided-pack.v2";

/** The four evidence kinds a v1 word carries. */
export const GUIDED_LICENCE_KINDS: Readonly<Record<string, readonly string[]>> = {
  card: ["kind"],
  pattern_form: ["kind", "point_id"],
  name: ["kind"],
  supplied: ["kind", "point_id"],
};

/** The languages a Guided pack may be compiled for. A language plays Guided only when `GUIDED_LANGUAGES` (guidedLessons.ts) lists it too. */
export const GUIDED_PACK_LANGUAGES: readonly string[] = COURSES.map((row) => row.language);

/** The six exercise types of the unified lesson. */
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
   * that plays in the item's place when typed input is off.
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
 * Pattern node's `requiredCardIds` are the earlier cards it requires; Grammar mode opens the Pattern once all of them are learned. Non-guided mode plays no Pattern.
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
   * What the Pattern's typed step asks for on this pair (patternProduction.ts). Set only in a
   * marked pack, where every Pattern pair has one. Unmarked v1 uses the separate fragment or waits.
   */
  production?: PatternProduction;
}

/**
 * A P item of a v1 lesson: a Pattern (`itemId` = its point id) or a fixed
 * phrase (`itemId` = the phrase card's id). The first play is front, back, the first example's front and
 * back, then the learner types the front from the back. The explanation is an optional tap-through,
 * never needed to answer. Reviews draw one pair of `examples`, the bank, which includes the first example.
 */
export interface GuidedPItem {
  reviewedSafety?: ReviewedSafety;
  itemId: string;
  kind: "pattern" | "phrase";
  front: GuidedItemSide;
  back: string;
  explanation?: string;
  firstExample: GuidedItemPair;
  examples: GuidedItemPair[];
}

export interface CheckedCardOption {
  text: string;
  parts: GuidedFragmentPart[];
  keyed: boolean;
  feedback: string;
  feedbackSpans: GuidedItemSide[];
}

export type GuidedCheckedCard =
  | { kind: "checked_card"; itemId: string; status: "HOLD-PENDING-STAGE-G" }
  | {
      kind: "checked_card";
      itemId: string;
      status: "ready";
      reviewedSafety?: ReviewedSafety;
      evidence: { key: string; version: 1 };
      instruction: { id: string; canDo: string; explanation: string; explanationSpans: GuidedItemSide[]; text: string; spans: GuidedItemSide[] };
      workedExample: GuidedItemPair & { note: string };
      check: { id: string; interaction: "choice_blank"; context: GuidedItemPair; prompt: string; frame: GuidedItemSide; options: CheckedCardOption[]; key: string; link: string };
    };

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
  /** v2 checked-card items, resolved from the lesson's ordered item list. */
  checkedCards?: GuidedCheckedCard[];
  cardIds: string[];
  /** The lesson's cards and every early card its points introduce. Only these get new-word screens and card steps. */
  preloadCardIds: string[];
  /** Cards of earlier lessons that the lesson's fragments and practice items use. */
  glossCardIds: string[];
  points: GuidedPoint[];
  /**
   * Set only by `guidedCardOnly` in non-guided mode: the lesson plays its own cards with no point.
   * A pack file never carries it; `parseGuidedPack` does not read it.
   */
  cardsOnly?: true;
  /**
   * Set only by `guidedPatternOnly` (Grammar mode of non-guided mode): the lesson plays this one point and no card.
   * A pack file never carries it; `parseGuidedPack` does not read it.
   */
  patternOnly?: string;
  /** App projection for reviewing a standalone Pattern in its own checkpoint slot. */
  patternReview?: true;
}

export interface GuidedPack {
  schema: typeof GUIDED_PACK_SCHEMA | typeof GUIDED_PACK_SCHEMA_V1 | typeof GUIDED_PACK_SCHEMA_V2;
  patternGates?: { [FI964]: Fi964Gate };
  language: string;
  courseVersion: string;
  checkerVersion: string;
  inputs: Record<string, string>;
  lessons: GuidedLesson[];
  /** v1 only: the served v0 pack this pack carries. */
  carriesV0?: { courseVersion: string; sha256: string };
  /**
   * A signed pack requires a valid production on every Pattern pair.
   */
  fragmentProduction?: { contract: typeof FRAGMENT_PRODUCTION_CONTRACT; contentSignoff: string };
  /**
   * v2 only: the file has no marker, but at least one Pattern pair carried a production. The pack is damaged:
   * the parser drops the productions, and no Pattern is playable (guidedFragmentSignoff.ts).
   */
  unsignedProductions?: true;
}

type Raw = Record<string, unknown>;

export type GuidedPackFailureReason =
  | "invalid Guided pack"
  | "the pack has an unknown field"
  | "unknown exercise type"
  | "unknown answer contract"
  | "invalid exercise instance"
  | "is not the sentence of its item"
  | "invalid sentence"
  | "a closing tests a point outside the lesson"
  | "two closings share a sentence id"
  | "the schema is unsupported"
  | "the language has no Guided lessons"
  | "an input digest is not a sha256"
  | "fragment_production has an unknown field"
  | "invalid reviewed_safety evidence";

// Only errors registered here can supply a specific reason to the loader.
const failureReasons = new WeakMap<Error, GuidedPackFailureReason>();

export function guidedPackFailureReason(error: unknown): GuidedPackFailureReason {
  return error instanceof Error ? failureReasons.get(error) ?? "invalid Guided pack" : "invalid Guided pack";
}

function fail(detail: string, reason: GuidedPackFailureReason = "invalid Guided pack"): never {
  const error = new Error(`Invalid guided pack: ${detail}`);
  failureReasons.set(error, reason);
  throw error;
}

function record(value: unknown, where: string, keys: readonly string[], optional: readonly string[] = []): Raw {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`${where} is not an object`);
  const raw = value as Raw;
  for (const key of keys) {
    if (!(key in raw)) fail(`${where} has no ${key}`);
  }
  for (const key of Object.keys(raw)) {
    if (!keys.includes(key) && !optional.includes(key)) {
      fail(`${where} has an unknown field`, where === "the pack" ? "the pack has an unknown field" : "invalid Guided pack");
    }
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
    fail(`${where} has an unknown exercise type`, "unknown exercise type");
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
    if (error instanceof Error && error.message.startsWith("Invalid grammar catalogue: unknown answer contract ")) {
      fail(`${where}: unknown answer contract`, "unknown answer contract");
    }
    fail(`${where}: invalid exercise instance`, "invalid exercise instance");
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
  if (id !== instance.sentenceId) fail(`${where} is not the sentence of its item`, "is not the sentence of its item");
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
  } catch {
    fail(`${where}: invalid sentence`, "invalid sentence");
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
 * either is refused here, so the language plays as the Learn session. Report only the lesson path and reason.
 */
function checkClosings(lesson: GuidedLesson, where: string): void {
  const pointIds = new Set(lesson.points.map((point) => point.pointId));
  const seen = new Set<string>();
  for (const point of lesson.points) {
    for (const closing of point.cloze) {
      if (!pointIds.has(closing.testsPoint)) {
        fail(`${where}: a closing tests a point outside the lesson`, "a closing tests a point outside the lesson");
      }
      if (seen.has(closing.sentenceId)) fail(`${where}: two closings share a sentence id`, "two closings share a sentence id");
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
 * The pack's language, whether its marker activates the productions, and the counts the
 * marker is checked against (counts only: no message names an id or a text).
 */
interface FragmentScope {
  language: string;
  active: boolean;
  pairs: number;
  missing: number;
  rows?: ProductionRow[];
}

export type ProductionRow = [string, "first" | number, string, string, string[], unknown];
interface FragmentOwner {
  scope: FragmentScope;
  pattern: boolean;
  itemId: string;
  twins?: Map<string, string>;
}

function parsePair(value: unknown, where: string, slot: "first" | number = "first", fragment?: FragmentOwner): GuidedItemPair {
  const optional = [...(slot !== "first" ? ["available_after_card"] : []), ...(fragment ? ["production"] : [])];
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
  if (fragment.scope.rows && fragment.twins) {
    const key = JSON.stringify([pair.front.text, pair.back]);
    const production = canonicalJson(raw.production);
    if (fragment.twins.has(key) && fragment.twins.get(key) !== production) fail("fragment_production has conflicting twins");
    fragment.twins.set(key, production);
    fragment.scope.rows.push([fragment.itemId, slot, pair.front.text, pair.back, names, raw.production]);
  }
  // Unmarked v1 validates the production but drops it. Its typing target comes from the item.
  if (fragment.scope.active) pair.production = result.production;
  return pair;
}

function parseItem(value: unknown, where: string, scope?: FragmentScope): GuidedPItem {
  const raw = record(value, where, ["item_id", "kind", "front", "back", "first_example", "examples"], ["explanation"]);
  if (raw.kind !== "pattern" && raw.kind !== "phrase") fail(`${where}.kind is not pattern or phrase`);
  const itemId = raw.kind === "pattern" ? pointId(raw.item_id, `${where}.item_id`) : cardIds([raw.item_id], `${where}.item_id`)[0];
  const fragment = scope ? { scope, pattern: raw.kind === "pattern", itemId, twins: scope.rows ? new Map<string, string>() : undefined } : undefined;
  const item: GuidedPItem = {
    itemId,
    kind: raw.kind,
    front: parseSide(raw.front, `${where}.front`),
    back: text(raw.back, `${where}.back`),
    firstExample: parsePair(raw.first_example, `${where}.first_example`, "first", fragment),
    examples: list(raw.examples, `${where}.examples`, 1, 50).map((entry, index) => parsePair(entry, `${where}.examples[${index}]`, index, fragment)),
  };
  if ("explanation" in raw) {
    const explanation = text(raw.explanation, `${where}.explanation`);
    if (explanation.trim().split(/\s+/).length > 35) fail(`${where}.explanation has more than 35 words`);
    item.explanation = explanation;
  }
  return item;
}

function parseCheckedCard(value: unknown, where: string): GuidedCheckedCard {
  const identity = ["kind", "item_id", "status"];
  const status = (value as Raw).status;
  const itemId = cardIds([(value as Raw).item_id], `${where}.item_id`)[0];
  const kind = "checked_card";
  if (status === "HOLD-PENDING-STAGE-G") {
    record(value, where, identity);
    return { kind, itemId, status };
  }
  if (status !== "ready") fail(`${where}.status is not a checked-card status`);
  const raw = record(value, where, identity.concat("completion_evidence", "instruction", "worked_example", "check"));
  const evidence = record(raw.completion_evidence, `${where}.completion_evidence`, ["key", "version"]);
  if (evidence.version !== 1 || typeof evidence.key !== "string" || !/^[A-Z]{2}[0-9]{2,3}[a-z]?\.L[0-9]{1,2}$/.test(evidence.key)) fail(`${where} has invalid completion evidence`);

  const spans = (value: unknown, at: string) => list(value, at).map((entry, index) => parseSide(entry, `${at}[${index}]`));
  const instruction = record(raw.instruction, `${where}.instruction`, ["id", "can_do", "explanation", "explanation_spans", "text", "spans"]);
  const instructionId = cardIds([instruction.id], `${where}.instruction.id`)[0];
  const example = record(raw.worked_example, `${where}.worked_example`, ["front", "back", "note"]);
  const check = record(raw.check, `${where}.check`, ["id", "interaction", "context", "prompt", "frame", "options", "key", "link"]);
  if (check.interaction !== "choice_blank" || check.link !== `#${instructionId}`) fail(`${where} has an invalid check interaction or instruction link`);
  const options = list(check.options, `${where}.check.options`, 2, 2).map((entry, index): CheckedCardOption => {
    const at = `${where}.check.options[${index}]`;
    const option = record(entry, at, ["text", "tokens", "keyed", "feedback", "feedback_spans"]);
    const side = parseSide({ text: option.text, tokens: option.tokens }, at);
    if (typeof option.keyed !== "boolean") fail(`${at}.keyed is not a boolean`);
    return { ...side, keyed: option.keyed, feedback: text(option.feedback, `${at}.feedback`), feedbackSpans: spans(option.feedback_spans, `${at}.feedback_spans`) };
  });
  const keyed = options.filter((option) => option.keyed);
  if (keyed.length !== 1 || keyed[0].text !== check.key || options[0].text === options[1].text) fail(`${where} has an invalid answer key`);
  return {
    kind, itemId, status,
    evidence: { key: evidence.key, version: evidence.version },
    instruction: {
      id: instructionId,
      canDo: text(instruction.can_do, `${where}.instruction.can_do`),
      explanation: text(instruction.explanation, `${where}.instruction.explanation`),
      explanationSpans: spans(instruction.explanation_spans, `${where}.instruction.explanation_spans`),
      text: text(instruction.text, `${where}.instruction.text`),
      spans: spans(instruction.spans, `${where}.instruction.spans`),
    },
    workedExample: {
      front: parseSide(example.front, `${where}.worked_example.front`),
      back: text(example.back, `${where}.worked_example.back`),
      note: text(example.note, `${where}.worked_example.note`),
    },
    check: {
      id: cardIds([check.id], `${where}.check.id`)[0],
      interaction: check.interaction,
      context: parsePair(check.context, `${where}.check.context`),
      prompt: text(check.prompt, `${where}.check.prompt`),
      frame: parseSide(check.frame, `${where}.check.frame`),
      options,
      key: keyed[0].text,
      link: check.link,
    },
  };
}

function parseFi964Gate(value: unknown): NonNullable<GuidedPack["patternGates"]> {
  const gates = record(value, "pattern_gates", [FI964]);
  const path = `pattern_gates.${FI964}`;
  const gate = record(gates[FI964], path, ["lesson_ordinal", "node_index", "all_of"]);
  const [checked, prerequisite] = list(gate.all_of, `${path}.all_of`, 2, 2);
  const fields = ["key", "version", "lesson_ordinal", "node_index", "card_id"] as const;
  const owner = record(checked, `${path}.all_of[0]`, fields);
  const other = record(prerequisite, `${path}.all_of[1]`, ["key"]);
  const target = gatePosition(gate);
  const check = gatePosition(owner);
  if (!target || !check || !isBefore(check, target) || other.key !== FI08_KEY ||
      owner.key !== FI18_CHECK.key || owner.version !== FI18_CHECK.version || owner.card_id !== FI18_CHECK.card_id) failGate();
  return { [FI964]: { ...target, all_of: [{ ...FI18_CHECK, ...check }, { key: FI08_KEY }] } };
}

type GatePosition = Pick<Fi964Gate, "lesson_ordinal" | "node_index">;

function failGate(): never {
  fail(`pattern_gates.${FI964} does not match the evidence contract`);
}

function gatePosition({ lesson_ordinal, node_index }: Raw): GatePosition | null {
  return typeof lesson_ordinal === "number" && Number.isInteger(lesson_ordinal) && lesson_ordinal >= 1 && lesson_ordinal <= 200 &&
    typeof node_index === "number" && Number.isSafeInteger(node_index) && node_index >= 0 ? { lesson_ordinal, node_index } : null;
}

const isBefore = (a: GatePosition, b: GatePosition) =>
  a.lesson_ordinal < b.lesson_ordinal || (a.lesson_ordinal === b.lesson_ordinal && a.node_index < b.node_index);

/**
 * The gated items that are in the lessons must be there once, where the gate says, and in order. A missing item is no
 * error here, because small test packs leave them out: the publisher and the release checks refuse it.
 */
function checkFi964Places(lessons: GuidedLesson[], gate: Fi964Gate) {
  const place = (id: string): GatePosition | null => {
    if (!nodePlaces({ lessons }, id).length) return null;
    const found = findNode({ lessons }, id);
    if (!found) failGate();
    return { lesson_ordinal: found.lesson.ordinal!, node_index: found.nodeIndex };
  };
  const same = (a: GatePosition, b: GatePosition) => a.lesson_ordinal === b.lesson_ordinal && a.node_index === b.node_index;
  const target = place(FI964);
  const check = place(FI18_CHECK.card_id);
  const prerequisite = place(FI08_PATTERN);
  if ((target && !same(target, gate)) || (check && !same(check, gate.all_of[0]))) failGate();
  if (target && [check, prerequisite].some((owner) => owner && !isBefore(owner, target))) failGate();
}

function parseLesson(value: unknown, where: string, language: string, fixed = false, scope?: FragmentScope, v2 = false): GuidedLesson {
  const raw = record(value, where, fixed ? V1_LESSON_FIELDS : V0_LESSON_FIELDS, v2 ? ["checked_card_ids"] : []);
  if (typeof raw.position !== "number" || !Number.isInteger(raw.position) || raw.position < 1) fail(`${where}.position is not a lesson position`);
  const lesson: GuidedLesson = {
    foundationsLessonId: text(raw.foundations_lesson_id, `${where}.foundations_lesson_id`),
    position: raw.position,
    cardIds: cardIds(raw.card_ids, `${where}.card_ids`),
    preloadCardIds: cardIds(raw.preload_card_ids, `${where}.preload_card_ids`),
    glossCardIds: cardIds(raw.gloss_card_ids, `${where}.gloss_card_ids`),
    points: fixed ? [] : list(raw.points, `${where}.points`, 1).map((entry, index) => parsePoint(entry, `${where}.points[${index}]`, language)),
  };
  checkClosings(lesson, where);
  if (!fixed) return lesson;
  if (raw.ordinal !== raw.position) fail(`${where}.ordinal is not its position`);
  if (typeof raw.sequence_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(raw.sequence_sha256)) fail(`${where}.sequence_sha256 is not a sha256`);
  const nodes = list(raw.nodes, `${where}.nodes`, 1).map((entry, index) => parseNode(entry, `${where}.nodes[${index}]`));
  const checkedIds = "checked_card_ids" in raw ? cardIds(raw.checked_card_ids, `${where}.checked_card_ids`, 1) : [];
  const allItems = list(raw.items, `${where}.items`).map((entry, index) => {
    const at = `${where}.items[${index}]`;
    return v2 && (entry as Raw | null)?.kind === "checked_card" ? parseCheckedCard(entry, at) : parseItem(entry, at, scope);
  });
  const items = allItems.filter((item): item is GuidedPItem => item.kind !== "checked_card");
  if (v2 && new Set(items.map(item => item.itemId)).size !== items.length) fail("v2 items repeat an id");
  const checkedCards = allItems.filter((item): item is GuidedCheckedCard => item.kind === "checked_card");
  const cards = nodes.flatMap((node) => (node.type === "card" ? [node.cardId] : []));
  if (checkedIds.join("\n") !== checkedCards.map((item) => item.itemId).join("\n")) fail(`${where}.checked_card_ids do not match its checked items`);
  const wanted = nodes.flatMap((node) => {
    if (node.type === "pattern") return [`pattern:${node.pointId}`];
    if (checkedIds.includes(node.cardId) && !node.phrase) return [`checked_card:${node.cardId}`];
    return node.phrase ? [`phrase:${node.cardId}`] : [];
  });
  if (cards.join("\n") !== lesson.cardIds.join("\n")) fail(`${where}.card_ids are not the card nodes in order`);
  if (wanted.join("\n") !== allItems.map((item) => `${item.kind}:${item.itemId}`).join("\n")) fail(`${where}.items are not the Pattern and phrase nodes in order`);
  if (!lesson.cardIds.every((cardId) => lesson.preloadCardIds.includes(cardId))) fail(`${where}.preload_card_ids lacks a card of the lesson`);
  nodes.forEach((node, index) => {
    if (node.type !== "pattern") return;
    const before = new Set(nodes.slice(0, index).flatMap((entry) => (entry.type === "card" ? [entry.cardId] : [])));
    if (node.requiredCardIds.some((cardId) => cards.includes(cardId) && !before.has(cardId))) fail(`${where}.nodes[${index}].required_card_ids names a card that comes after the Pattern`);
  });
  return { ...lesson, ordinal: raw.position, sequenceSha256: raw.sequence_sha256, nodes, items, ...(checkedCards.length ? { checkedCards } : {}) };
}

/**
 * The active pack's own pair for a line remembered from a draw (patternExamplePool.ts).
 * The remembered object may come from another revision of the pack (the marker added or removed, or a pack read again
 * on the same page after `resetGuidedLessons()`), and its `production` is that revision's. The typed step plays the
 * active production for the same line and English. Unmarked v1 asks for the separate fragment or waits.
 * If the active item has no such line, return undefined so the session draws again.
 */
export function guidedActivePair(item: GuidedPItem, remembered: GuidedItemPair | null | undefined): GuidedItemPair | undefined {
  if (!remembered) return undefined;
  const pairs = [item.firstExample, ...item.examples];
  if (pairs.includes(remembered)) return remembered;
  return pairs.find((pair) => pair.front.text === remembered.front.text && pair.back === remembered.back);
}

/** Reads a supported Guided pack. Throws on a file that does not match its schema. */
export function parseGuidedPack(value: unknown, options: { firstLesson?: true } = {}): GuidedPack {
  const v2 = (value as Raw | null)?.schema === GUIDED_PACK_SCHEMA_V2;
  const raw = record(value, "the pack", ["schema", "language", "course_version", "checker_version", "inputs", "lessons"], ["carries_v0", "fragment_production", "reviewed_safety", ...(v2 ? ["pattern_gates"] : [])]);
  if (raw.schema !== GUIDED_PACK_SCHEMA && raw.schema !== GUIDED_PACK_SCHEMA_V1 && raw.schema !== GUIDED_PACK_SCHEMA_V2) {
    fail("the schema is unsupported", "the schema is unsupported");
  }
  const fixed = raw.schema !== GUIDED_PACK_SCHEMA;
  let carriesV0: { courseVersion: string; sha256: string } | undefined;
  if ("carries_v0" in raw) {
    if (!fixed) fail("carries_v0 is a guided-pack.v1 field");
    const carried = record(raw.carries_v0, "carries_v0", ["course_version", "sha256"]);
    if (typeof carried.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(carried.sha256)) fail("carries_v0.sha256 is not a sha256");
    carriesV0 = { courseVersion: text(carried.course_version, "carries_v0.course_version"), sha256: carried.sha256 };
  }
  const language = raw.language;
  if (typeof language !== "string" || !GUIDED_PACK_LANGUAGES.includes(language)) {
    fail("the language has no Guided lessons", "the language has no Guided lessons");
  }
  if (typeof raw.inputs !== "object" || raw.inputs === null || Array.isArray(raw.inputs)) fail("inputs is not an object");
  const inputs: Record<string, string> = {};
  for (const [path, digest] of Object.entries(raw.inputs as Raw)) {
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) fail("an input digest is not a sha256", "an input digest is not a sha256");
    inputs[path] = digest;
  }
  if (!fixed && "fragment_production" in inputs) fail("fragment_production requires a fixed pack");
  const reviewed = "reviewed_safety" in raw;
  if ((options.firstLesson ? reviewed : reviewed !== Object.hasOwn(inputs, "reviewed_safety")) || (reviewed && !fixed)) fail("invalid reviewed_safety binding");
  let fragmentProduction: GuidedPack["fragmentProduction"];
  if ("fragment_production" in raw) {
    if (!fixed) fail("fragment_production requires a fixed pack");
    // R2-02: keep pack-supplied keys out of both local diagnostics and warning reasons.
    const value = raw.fragment_production;
    if (typeof value !== "object" || value === null || Array.isArray(value)) fail("fragment_production is not an object");
    const marker = value as Raw;
    for (const key of ["contract", "content_signoff"]) if (!(key in marker)) fail(`fragment_production has no ${key}`);
    if (Object.keys(marker).some((key) => key !== "contract" && key !== "content_signoff")) {
      fail("fragment_production has an unknown field", "fragment_production has an unknown field");
    }
    if (marker.contract !== FRAGMENT_PRODUCTION_CONTRACT) fail(`fragment_production.contract is not ${FRAGMENT_PRODUCTION_CONTRACT}`);
    fragmentProduction = { contract: FRAGMENT_PRODUCTION_CONTRACT, contentSignoff: text(marker.content_signoff, "fragment_production.content_signoff") };
  }
  if (v2 && !Object.hasOwn(inputs, "card_steps")) fail("v2 inputs have no card_steps digest");
  if (v2 && language !== "fi" && "pattern_gates" in raw) fail("pattern_gates is Finnish only");
  const patternGates = v2 && language === "fi" ? parseFi964Gate(raw.pattern_gates) : undefined;
  const scope: FragmentScope | undefined = fixed ? {
    language, active: fragmentProduction !== undefined, pairs: 0, missing: 0,
    rows: fragmentProduction ? [] : undefined,
  } : undefined;
  const lessons = list(raw.lessons, "lessons", 1).map((entry, index) => parseLesson(entry, `lessons[${index}]`, language, fixed, scope, v2));
  if (options.firstLesson && (lessons.length !== 1 || lessons[0].position !== 1)) fail("a first-lesson pack holds one lesson");
  if (fixed && new Set(lessons.map((lesson) => lesson.position)).size !== lessons.length) fail("lessons repeat a position");
  if (patternGates) checkFi964Places(lessons, patternGates[FI964]);
  // The marker holds only with a production on every Pattern pair (B1): counts only, never an id or a text.
  if (scope?.active && (scope.missing > 0 || (!options.firstLesson && scope.pairs === 0))) fail(`fragment_production: ${scope.missing} of ${scope.pairs} Pattern pairs have no production`);
  const pack: GuidedPack = {
    schema: raw.schema,
    ...(patternGates ? { patternGates } : {}),
    language,
    courseVersion: text(raw.course_version, "course_version"),
    checkerVersion: text(raw.checker_version, "checker_version"),
    inputs,
    lessons,
    ...(carriesV0 ? { carriesV0 } : {}),
    ...(fragmentProduction ? { fragmentProduction } : {}),
    ...(v2 && !fragmentProduction && scope && scope.pairs > scope.missing ? { unsignedProductions: true as const } : {}),
  };
  if (options.firstLesson) {
    if (fragmentProduction && !verifySignoffMarker(fragmentProduction.contentSignoff, "course", inputs.fragment_production)) {
      fail("invalid or stale fragment_production sign-off");
    }
  } else {
    const digest = v2 || reviewed || fragmentProduction || Object.hasOwn(inputs, "fragment_production") ? verifyV2FragmentSignoff(pack, scope?.rows) : undefined;
    if (reviewed) {
      try {
        bindReviewedSafety(pack, raw, digest);
      } catch (error) {
        if (error instanceof Error && error.message === "Invalid guided pack: invalid reviewed_safety evidence") {
          failureReasons.set(error, "invalid reviewed_safety evidence");
        }
        throw error;
      }
    }
  }
  return pack;
}

/** The lesson of the pack for a Foundations lesson id, or null. */
export function guidedLessonOf(pack: GuidedPack, foundationsLessonId: string): GuidedLesson | null {
  return pack.lessons.find((lesson) => lesson.foundationsLessonId === foundationsLessonId) ?? null;
}
