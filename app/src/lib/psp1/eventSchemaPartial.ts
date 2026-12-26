import { utf8Encode } from "./envelope";
import { instantMs } from "./eventSchema";
import type { EnvelopeView, RuleId } from "./eventSchema";

export const PARTIAL_KINDS: readonly string[] = [
  "review",
  "attempt",
  "set_relevance",
  "set_personal_adjustment",
  "mark_known",
  "mark_unknown",
  "report_error",
  "report_retract",
  "custom_add",
  "custom_remove",
  "progress_reset",
  "pedagogy_judgment",
  "curation_decision",
];

const PARTIAL_KIND_SET = new Set<string>(PARTIAL_KINDS);
const CLOCK_OFFSET_KINDS = new Set<string>(["review", "mark_known", "mark_unknown"]);

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/;
const GRAMMAR_LESSON_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REASON_RE = /^[a-z_]+\.[a-z_]+$/;
const CLOZE_SENTENCE_ID_RE = new RegExp("^sent" + "_[A-Za-z0-9._:-]{1,120}$");
const CLOZE_SENTENCE_REVISION_RE = /^srev_[A-Za-z0-9._:-]{1,120}$/;
const CLOZE_OCCURRENCE_ID_RE = /^occ_[A-Za-z0-9._:-]{1,120}$/;
const CLOZE_CONTENT_VERSION_RE = /^[0-9a-f]{64}$/;
const WORD_RE = /^\p{L}[\p{L}\p{M}]*(?:['’\-][\p{L}\p{M}]+)*$/u;

const ORDINARY_ATTEMPT_KEYS = new Set<string>([
  "context",
  "mode",
  "outcome",
  "rating",
  "selected_distractor",
  "hint_used",
  "typed_submissions",
  "response_ms",
  "graduation_misses",
  "confirmed_failure",
]);

const CLOZE_ATTEMPT_KEYS = new Set<string>([
  "context",
  "mode",
  "outcome",
  "sentence_id",
  "sentence_revision_id",
  "occurrence_id",
  "cloze_content_version",
  "answer_match",
  "typed_submissions",
  "response_ms",
  "hint_used",
  "hint_level",
  "surface",
  "soft_miss",
  "failure_class",
  "classification_source",
]);

const ORDINARY_ONLY_ATTEMPT_KEYS = new Set<string>([
  "rating",
  "selected_distractor",
  "graduation_misses",
  "confirmed_failure",
]);

const CLOZE_ONLY_ATTEMPT_KEYS = new Set<string>([
  "sentence_id",
  "sentence_revision_id",
  "occurrence_id",
  "cloze_content_version",
  "answer_match",
  "hint_level",
  "surface",
  "soft_miss",
  "failure_class",
  "classification_source",
]);

const ORDINARY_CONTEXTS = new Set<string>(["learn", "review", "practice"]);
const ORDINARY_MODES = new Set<string>([
  "flip_fwd",
  "flip_back",
  "mc_fwd",
  "mc_back",
  "typed",
  "gender",
]);
const ORDINARY_OUTCOMES = new Set<string>(["correct", "incorrect", "graded", "revealed"]);

const CLOZE_TYPED_MODES = new Set<string>(["typed", "cloze_typed"]);
const CLOZE_CHOICE_MODES = new Set<string>(["multiple_choice", "english_definition"]);
const ANSWER_MATCHES = new Set<string>([
  "exact",
  "accepted_variant",
  "optional_affix_variant",
  "diagnostic_form",
  "orthographic_near_match",
  "no_match",
]);
const CORRECT_MATCHES = new Set<string>([
  "exact",
  "accepted_variant",
  "optional_affix_variant",
]);
const CLOZE_OUTCOMES = new Set<string>(["correct", "incorrect", "revealed"]);
const CLOZE_FAILURE_CLASSES = new Set<string>([
  "target_recall",
  "form_production",
  "spelling",
  "surrounding_context",
  "defective_item",
]);
const CLASSIFICATION_SOURCES = new Set<string>(["system", "learner"]);

const REPORT_STRING_LIMITS: ReadonlyArray<readonly [string, number]> = [
  ["screen", 40],
  ["build", 40],
  ["route", 200],
  ["viewport", 20],
  ["ua", 200],
  ["sentence_id", 160],
  ["sentence_revision_id", 160],
  ["occurrence_id", 160],
  ["document_id", 160],
  ["section_id", 160],
];

const GRAMMAR_EXERCISE_TYPES = new Set<string>(["J2", "C1", "C3"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isInt(value: unknown, min?: number, max?: number): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    return false;
  }
  if (min !== undefined && value < min) return false;
  if (max !== undefined && value > max) return false;
  return true;
}

function isSafeInt(value: unknown, min?: number, max?: number): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isSafeInteger(value)) {
    return false;
  }
  if (min !== undefined && value < min) return false;
  if (max !== undefined && value > max) return false;
  return true;
}

function stringMatches(
  value: unknown,
  re: RegExp,
  maxU16?: number,
  minU16 = 0,
): value is string {
  return (
    typeof value === "string" &&
    value.length >= minU16 &&
    (maxU16 === undefined || value.length <= maxU16) &&
    re.test(value)
  );
}

function stringBytesAtMost(value: unknown, maxBytes: number): value is string {
  return typeof value === "string" && utf8Encode(value).length <= maxBytes;
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function commonRule(env: EnvelopeView, p: Record<string, unknown>): RuleId | null {
  if (!hasOwn(p, "id") || !stringMatches(p.id, ULID_RE)) return "A.0.id";
  if (!hasOwn(p, "type") || p.type !== env.kind) return "A.0.type";

  if (!hasOwn(p, "ts") || typeof p.ts !== "string") return "A.0.ts";
  if (instantMs(p.ts) === null || p.ts !== env.ts) return "A.0.ts";

  if (!hasOwn(p, "device") || p.device !== env.device) return "A.0.device";

  if (hasOwn(p, "clock_offset_days")) {
    if (!CLOCK_OFFSET_KINDS.has(env.kind) || !isInt(p.clock_offset_days, 1, 365)) {
      return "A.0.clock_offset_days";
    }
  }

  return null;
}

function checkSetPersonalAdjustment(p: Record<string, unknown>): RuleId | null {
  const payload = hasOwn(p, "payload") ? p.payload : undefined;
  if (!isRecord(payload)) return "A.4.payload";

  for (const key of Object.keys(payload)) {
    if (key !== "lesson" && key !== "u") return "A.4.payload.extra_key";
  }

  const lesson = hasOwn(payload, "lesson") ? payload.lesson : undefined;
  if (typeof lesson !== "string" || lesson.length === 0) return "A.4.payload.lesson";

  if (!hasOwn(payload, "u") || !isInt(payload.u, -2, 2)) return "A.4.payload.u";

  return null;
}

function isClozeAttemptPayload(payload: Record<string, unknown>): boolean {
  return (
    (hasOwn(payload, "mode") && payload.mode === "cloze_typed") ||
    (hasOwn(payload, "context") && payload.context === "cloze")
  );
}

function checkOrdinaryAttemptPayload(payload: Record<string, unknown>): RuleId | null {
  for (const key of Object.keys(payload)) {
    if (!ORDINARY_ATTEMPT_KEYS.has(key)) return "A.2o.extra_key";
  }

  const context = hasOwn(payload, "context") ? payload.context : undefined;
  if (typeof context !== "string" || !ORDINARY_CONTEXTS.has(context)) {
    return "A.2o.context";
  }

  const mode = hasOwn(payload, "mode") ? payload.mode : undefined;
  if (typeof mode !== "string" || !ORDINARY_MODES.has(mode)) return "A.2o.mode";

  const outcome = hasOwn(payload, "outcome") ? payload.outcome : undefined;
  if (typeof outcome !== "string" || !ORDINARY_OUTCOMES.has(outcome)) {
    return "A.2o.outcome";
  }

  if (hasOwn(payload, "rating") && !isInt(payload.rating, 1, 4)) {
    return "A.2o.rating";
  }

  if (
    hasOwn(payload, "selected_distractor") &&
    !stringBytesAtMost(payload.selected_distractor, 256)
  ) {
    return "A.2o.selected_distractor";
  }

  if (hasOwn(payload, "hint_used") && typeof payload.hint_used !== "boolean") {
    return "A.2o.hint_used";
  }

  if (hasOwn(payload, "typed_submissions") && !isInt(payload.typed_submissions, 0, 20)) {
    return "A.2o.typed_submissions";
  }

  if (hasOwn(payload, "response_ms") && !isInt(payload.response_ms, 0, 600000)) {
    return "A.2o.response_ms";
  }

  if (hasOwn(payload, "graduation_misses") && !isInt(payload.graduation_misses, 0, 100)) {
    return "A.2o.graduation_misses";
  }

  if (hasOwn(payload, "confirmed_failure") && typeof payload.confirmed_failure !== "boolean") {
    return "A.2o.confirmed_failure";
  }

  return null;
}

function checkClozeAttemptPayload(payload: Record<string, unknown>): RuleId | null {
  for (const key of Object.keys(payload)) {
    if (!CLOZE_ATTEMPT_KEYS.has(key)) return "A.2c.extra_key";
  }

  const context = hasOwn(payload, "context") ? payload.context : undefined;
  if (context !== "cloze") return "A.2c.context";

  const mode = hasOwn(payload, "mode") ? payload.mode : undefined;
  if (
    typeof mode !== "string" ||
    (!CLOZE_TYPED_MODES.has(mode) && !CLOZE_CHOICE_MODES.has(mode))
  ) {
    return "A.2c.mode";
  }
  const typedMode = CLOZE_TYPED_MODES.has(mode);
  const choiceMode = CLOZE_CHOICE_MODES.has(mode);

  const sentenceId = hasOwn(payload, "sentence_id") ? payload.sentence_id : undefined;
  if (typeof sentenceId !== "string" || !CLOZE_SENTENCE_ID_RE.test(sentenceId)) {
    return "A.2c.sentence_id";
  }

  const sentenceRevisionId = hasOwn(payload, "sentence_revision_id")
    ? payload.sentence_revision_id
    : undefined;
  if (
    typeof sentenceRevisionId !== "string" ||
    !CLOZE_SENTENCE_REVISION_RE.test(sentenceRevisionId)
  ) {
    return "A.2c.sentence_revision_id";
  }

  const occurrenceId = hasOwn(payload, "occurrence_id") ? payload.occurrence_id : undefined;
  if (typeof occurrenceId !== "string" || !CLOZE_OCCURRENCE_ID_RE.test(occurrenceId)) {
    return "A.2c.occurrence_id";
  }

  const contentVersion = hasOwn(payload, "cloze_content_version")
    ? payload.cloze_content_version
    : undefined;
  if (typeof contentVersion !== "string" || !CLOZE_CONTENT_VERSION_RE.test(contentVersion)) {
    return "A.2c.cloze_content_version";
  }

  const answerMatch = hasOwn(payload, "answer_match") ? payload.answer_match : undefined;
  if (typeof answerMatch !== "string" || !ANSWER_MATCHES.has(answerMatch)) {
    return "A.2c.answer_match";
  }

  if (typedMode) {
    const typedSubmissions = hasOwn(payload, "typed_submissions")
      ? payload.typed_submissions
      : undefined;
    if (!isInt(typedSubmissions, 1, 2)) return "A.2c.typed_submissions";
  } else if (choiceMode) {
    if (hasOwn(payload, "typed_submissions")) return "A.2c.typed_submissions";
  }

  const responseMs = hasOwn(payload, "response_ms") ? payload.response_ms : undefined;
  if (!isInt(responseMs, 0, 600000)) return "A.2c.response_ms";

  if (hasOwn(payload, "hint_used") && typeof payload.hint_used !== "boolean") {
    return "A.2c.hint_used";
  }

  if (hasOwn(payload, "hint_level")) {
    const hintLevel = payload.hint_level;
    const hintUsedTrue = hasOwn(payload, "hint_used") && payload.hint_used === true;
    if (!isInt(hintLevel, 1, 3) || !hintUsedTrue) return "A.2c.hint_level";
  }

  if (hasOwn(payload, "surface")) {
    const surface = payload.surface;
    if (typeof surface !== "string") return "A.2c.surface";
    const length = codePointLength(surface);
    if (length < 1 || length > 64) return "A.2c.surface";
  }

  const outcome = hasOwn(payload, "outcome") ? payload.outcome : undefined;

  if (hasOwn(payload, "soft_miss")) {
    const softMiss = payload.soft_miss;
    if (
      !typedMode ||
      outcome !== "incorrect" ||
      answerMatch !== "no_match" ||
      payload.typed_submissions !== 2 ||
      hasOwn(payload, "failure_class") ||
      hasOwn(payload, "classification_source")
    ) {
      return "A.2c.soft_miss";
    }
    if (!isRecord(softMiss)) return "A.2c.soft_miss";

    for (const key of Object.keys(softMiss)) {
      if (key !== "typed_text" && key !== "normalized_text") return "A.2c.soft_miss";
    }

    const hasTypedText = hasOwn(softMiss, "typed_text");
    const hasNormalizedText = hasOwn(softMiss, "normalized_text");
    if (hasTypedText !== hasNormalizedText) return "A.2c.soft_miss";

    if (hasTypedText) {
      const typedText = softMiss.typed_text;
      const normalizedText = softMiss.normalized_text;
      if (
        typeof typedText !== "string" ||
        typeof normalizedText !== "string" ||
        !WORD_RE.test(typedText) ||
        !WORD_RE.test(normalizedText) ||
        utf8Encode(typedText).length > 128 ||
        utf8Encode(normalizedText).length > 128
      ) {
        return "A.2c.soft_miss";
      }
      if (typedText.normalize("NFC").toLocaleLowerCase("sv") !== normalizedText) {
        return "A.2c.soft_miss";
      }
    }
  }

  if (outcome === "correct") {
    if (!CORRECT_MATCHES.has(answerMatch)) return "A.2c.outcome_correct";
    if (hasOwn(payload, "failure_class") || hasOwn(payload, "classification_source")) {
      return "A.2c.outcome_correct";
    }
    return null;
  }

  if (outcome !== "incorrect" && outcome !== "revealed") return "A.2c.outcome";

  if (typedMode && payload.typed_submissions !== 2) return "A.2c.typed_two";

  const hasFailureClass = hasOwn(payload, "failure_class");
  const hasClassificationSource = hasOwn(payload, "classification_source");

  if (!hasFailureClass && !hasClassificationSource) {
    if (CORRECT_MATCHES.has(answerMatch)) return "A.2c.uncorrect_match";
    return null;
  }

  if (hasFailureClass !== hasClassificationSource) return "A.2c.classification_pair";

  const failureClass = payload.failure_class;
  if (typeof failureClass !== "string" || !CLOZE_FAILURE_CLASSES.has(failureClass)) {
    return "A.2c.failure_class";
  }

  const classificationSource = payload.classification_source;
  if (
    typeof classificationSource !== "string" ||
    !CLASSIFICATION_SOURCES.has(classificationSource)
  ) {
    return "A.2c.classification_source";
  }

  if (CORRECT_MATCHES.has(answerMatch)) return "A.2c.uncorrect_match";

  if (classificationSource === "learner") return null;

  if (classificationSource === "system") {
    if (
      (answerMatch === "diagnostic_form" && failureClass === "form_production") ||
      (answerMatch === "orthographic_near_match" && failureClass === "spelling")
    ) {
      return null;
    }
  }

  return "A.2c.system_pair";
}

function checkAttempt(p: Record<string, unknown>): RuleId | null {
  const concept = hasOwn(p, "concept") ? p.concept : undefined;
  if (!isNonBlankString(concept) || utf8Encode(concept).length > 256) {
    return "A.2.concept";
  }

  const payload = hasOwn(p, "payload") ? p.payload : undefined;
  if (!isRecord(payload)) return "A.2.payload";

  if (hasOwn(p, "lang") && !stringMatches(p.lang, LANGUAGE_RE, 32)) return "A.2.lang";

  if (
    hasOwn(payload, "context") &&
    payload.context === "cloze" &&
    !hasOwn(p, "lang")
  ) {
    return "A.2.lang_cloze";
  }

  if (isClozeAttemptPayload(payload)) return checkClozeAttemptPayload(payload);
  return checkOrdinaryAttemptPayload(payload);
}

function checkReportError(p: Record<string, unknown>): RuleId | null {
  for (const [key, max] of REPORT_STRING_LIMITS) {
    if (hasOwn(p, key)) {
      const value = p[key];
      if (typeof value !== "string" || value.length > max) return `A.7.${key}`;
    }
  }

  if (hasOwn(p, "remove") && p.remove !== true) return "A.7.remove";

  if (hasOwn(p, "reasons")) {
    const reasons = p.reasons;
    if (
      !Array.isArray(reasons) ||
      reasons.length > 10 ||
      !reasons.every((item) => typeof item === "string" && REASON_RE.test(item))
    ) {
      return "A.7.reasons";
    }
  }

  if (hasOwn(p, "note") && !stringBytesAtMost(p.note, 2048)) return "A.7.note";

  const grammarPresent = hasOwn(p, "grammar");
  const concept = hasOwn(p, "concept") ? p.concept : undefined;
  const conceptStartsWithGrammar =
    typeof concept === "string" && concept.startsWith("grammar:");

  if (!grammarPresent && !conceptStartsWithGrammar) return null;

  if (!grammarPresent || !isRecord(p.grammar)) return "A.7GR.grammar";
  const grammar = p.grammar;

  const lessonId = hasOwn(grammar, "lesson_id") ? grammar.lesson_id : undefined;
  if (
    typeof lessonId !== "string" ||
    lessonId.length > 256 ||
    !GRAMMAR_LESSON_ID_RE.test(lessonId)
  ) {
    return "A.7GR.lesson_id";
  }

  const exerciseIndex = hasOwn(grammar, "exercise_index")
    ? grammar.exercise_index
    : undefined;
  if (!isSafeInt(exerciseIndex, 0, 10000)) return "A.7GR.exercise_index";

  const exerciseType = hasOwn(grammar, "exercise_type")
    ? grammar.exercise_type
    : undefined;
  if (typeof exerciseType !== "string" || !GRAMMAR_EXERCISE_TYPES.has(exerciseType)) {
    return "A.7GR.exercise_type";
  }

  const sentence = hasOwn(grammar, "sentence") ? grammar.sentence : undefined;
  if (!isNonBlankString(sentence) || utf8Encode(sentence).length > 2048) {
    return "A.7GR.sentence";
  }

  const kind = hasOwn(p, "kind") ? p.kind : undefined;
  if (kind !== "other") return "A.7GR.kind";

  const note = hasOwn(p, "note") ? p.note : undefined;
  if (!isNonBlankString(note)) return "A.7GR.note";

  if (typeof concept !== "string") return "A.7GR.concept";
  const expectedConcept = `grammar:${lessonId}:${exerciseIndex}`;
  if (concept !== expectedConcept) return "A.7GR.concept";

  const card = hasOwn(p, "card") ? p.card : undefined;
  if (!isRecord(card)) return "A.7GR.card";

  const target = hasOwn(card, "target") ? card.target : undefined;
  if (target !== sentence) return "A.7GR.card.target";

  const syns = hasOwn(card, "syns") ? card.syns : undefined;
  if (!Array.isArray(syns) || syns.length !== 0) return "A.7GR.card.syns";

  return null;
}

export function partialRule(env: EnvelopeView, payload: unknown): RuleId | null {
  if (!PARTIAL_KIND_SET.has(env.kind)) {
    throw new TypeError(`Unsupported PSP1 partial event kind: ${env.kind}`);
  }

  if (!isRecord(payload)) return "A.0.id";

  const common = commonRule(env, payload);
  if (common !== null) return common;

  switch (env.kind) {
    case "attempt":
      return checkAttempt(payload);
    case "set_personal_adjustment":
      return checkSetPersonalAdjustment(payload);
    case "report_error":
      return checkReportError(payload);
    default:
      return null;
  }
}

export function readPartial(
  env: EnvelopeView,
  payload: unknown,
): "validated_replay" | "quarantined:reader_failed" {
  return partialRule(env, payload) === null
    ? "validated_replay"
    : "quarantined:reader_failed";
}

type WriterTypeSpec =
  | {
      kind: "string";
      nonempty?: boolean;
      minU16?: number;
      maxU16?: number;
      maxBytes?: number;
      pattern?: RegExp;
    }
  | { kind: "number"; integer?: boolean; min?: number; max?: number }
  | { kind: "boolean" }
  | { kind: "enum"; values: readonly string[] }
  | { kind: "stringOrNull" }
  | {
      kind: "array";
      items?: WriterTypeSpec;
      minItems?: number;
      maxItems?: number;
    }
  | { kind: "object" };

const PARTIAL_WRITER_KINDS: readonly string[] = [
  "review",
  "attempt",
  "mark_known",
  "mark_unknown",
  "report_error",
  "report_retract",
  "custom_add",
  "custom_remove",
  "progress_reset",
  "pedagogy_judgment",
  "curation_decision",
];

const PARTIAL_WRITER_KIND_SET = new Set<string>(PARTIAL_WRITER_KINDS);

const REVIEW_MODE_VALUES = [
  "flip_fwd",
  "flip_back",
  "mc",
  "typed",
  "cloze_typed",
  "cloze_mc",
] as const;
const ORDINARY_CONTEXT_VALUES = ["learn", "review", "practice"] as const;
const ORDINARY_MODE_VALUES = [
  "flip_fwd",
  "flip_back",
  "mc_fwd",
  "mc_back",
  "typed",
  "gender",
] as const;
const ORDINARY_OUTCOME_VALUES = ["correct", "incorrect", "graded", "revealed"] as const;
const CLOZE_MODE_VALUES = [
  "typed",
  "cloze_typed",
  "multiple_choice",
  "english_definition",
] as const;
const CLOZE_OUTCOME_VALUES = ["correct", "incorrect", "revealed"] as const;
const CLOZE_FAILURE_CLASS_VALUES = [
  "target_recall",
  "form_production",
  "spelling",
  "surrounding_context",
  "defective_item",
] as const;
const CLASSIFICATION_SOURCE_VALUES = ["system", "learner"] as const;
const GRAMMAR_EXERCISE_TYPE_VALUES = ["J2", "C1", "C3"] as const;
const REPORT_ERROR_KIND_VALUES = [
  "wrong_translation",
  "wrong_synonym",
  "too_early",
  "bad_notion",
  "wrong_pos",
  "other",
] as const;
const REPORT_SCREEN_VALUES = [
  "vocab_card",
  "sentence",
  "grammar_exercise",
  "grammar_explanation",
  "reader",
  "app",
] as const;
const CUSTOM_ADD_SOURCE_VALUES = ["reader"] as const;
const PEDAGOGY_FORMAT_VALUES = ["pairwise-v1"] as const;
const CURATION_KIND_VALUES = ["grade_blocked", "conflict"] as const;

const REVIEW_TOP_KEYS = new Set<string>([
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
  "mode",
  "rating",
  "payload",
  "cloze_item_key",
  "occurrence_id",
  "sentence_id",
  "sentence_revision_id",
  "clock_offset_days",
]);
const REVIEW_ALWAYS = [
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
  "mode",
  "rating",
] as const;
const REVIEW_CLOZE_KEYS = [
  "cloze_item_key",
  "occurrence_id",
  "sentence_id",
  "sentence_revision_id",
] as const;
const REVIEW_PAYLOAD_KEYS = new Set<string>([
  "step",
  "learning_step",
  "immediate_review",
]);

const ATTEMPT_TOP_KEYS = new Set<string>([
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
  "payload",
]);
const ATTEMPT_ALWAYS = ["id", "device", "ts", "type", "concept", "payload"] as const;
const ORDINARY_PAYLOAD_ALWAYS = ["context", "mode", "outcome"] as const;
const CLOZE_PAYLOAD_ALWAYS = [
  "context",
  "mode",
  "outcome",
  "sentence_id",
  "sentence_revision_id",
  "occurrence_id",
  "cloze_content_version",
  "answer_match",
  "response_ms",
] as const;

const MARK_TOP_KEYS = new Set<string>([
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
  "clock_offset_days",
]);
const MARK_ALWAYS = ["id", "device", "ts", "type", "concept", "lang"] as const;

const REPORT_ERROR_TOP_KEYS = new Set<string>([
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
  "kind",
  "card",
  "note",
  "grammar",
  "screen",
  "reasons",
  "remove",
  "build",
  "route",
  "viewport",
  "ua",
  "sentence_id",
  "sentence_revision_id",
  "occurrence_id",
  "document_id",
  "section_id",
]);
const REPORT_ERROR_ALWAYS = [
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
  "kind",
  "card",
] as const;
const REPORT_CARD_KEYS = new Set<string>([
  "target",
  "syns",
  "en",
  "def",
  "teaching_cue_en",
]);
const REPORT_CARD_GR_KEYS = new Set<string>(["target", "syns"]);
const GRAMMAR_KEYS = new Set<string>([
  "lesson_id",
  "exercise_index",
  "exercise_type",
  "sentence",
]);

const REPORT_RETRACT_TOP_KEYS = new Set<string>([
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
]);
const REPORT_RETRACT_ALWAYS = [
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
] as const;

const CUSTOM_ADD_TOP_KEYS = new Set<string>([
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
  "source",
  "notion",
]);
const CUSTOM_ADD_ALWAYS = [
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
] as const;

const CUSTOM_REMOVE_TOP_KEYS = new Set<string>([
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
]);
const CUSTOM_REMOVE_ALWAYS = [
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
] as const;

const PROGRESS_RESET_TOP_KEYS = new Set<string>(["id", "device", "ts", "type", "lang"]);
const PROGRESS_RESET_ALWAYS = ["id", "device", "ts", "type"] as const;

const PEDAGOGY_TOP_KEYS = new Set<string>([
  "id",
  "device",
  "ts",
  "type",
  "format",
  "setId",
  "nids",
  "firstNid",
  "lastNid",
  "skipped",
  "isRepeat",
  "seed",
]);
const PEDAGOGY_ALWAYS = [
  "id",
  "device",
  "ts",
  "type",
  "setId",
  "nids",
  "seed",
] as const;

const CURATION_TOP_KEYS = new Set<string>([
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
  "kind",
  "current",
  "proposed",
  "chosen",
  "note",
]);
const CURATION_ALWAYS = [
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "lang",
  "kind",
  "current",
  "proposed",
  "chosen",
] as const;

const STRING_TYPE: WriterTypeSpec = { kind: "string" };
const BOOLEAN_TYPE: WriterTypeSpec = { kind: "boolean" };

const REVIEW_TYPES = new Map<string, WriterTypeSpec>([
  ["id", STRING_TYPE],
  ["device", STRING_TYPE],
  ["ts", STRING_TYPE],
  ["type", { kind: "enum", values: ["review"] }],
  ["concept", STRING_TYPE],
  ["lang", STRING_TYPE],
  ["mode", { kind: "enum", values: REVIEW_MODE_VALUES }],
  ["rating", { kind: "number", integer: true, min: 1, max: 4 }],
  ["payload", { kind: "object" }],
  ["cloze_item_key", STRING_TYPE],
  ["occurrence_id", STRING_TYPE],
  ["sentence_id", STRING_TYPE],
  ["sentence_revision_id", STRING_TYPE],
  ["clock_offset_days", { kind: "number", integer: true, min: 1, max: 365 }],
]);

const REVIEW_PAYLOAD_TYPES = new Map<string, WriterTypeSpec>([
  ["step", BOOLEAN_TYPE],
  ["learning_step", { kind: "enum", values: ["graduation", "immediate_review"] }],
  ["immediate_review", BOOLEAN_TYPE],
]);

const PROGRESS_RESET_TYPES = new Map<string, WriterTypeSpec>([
  ["id", STRING_TYPE],
  ["device", STRING_TYPE],
  ["ts", STRING_TYPE],
  ["type", { kind: "enum", values: ["progress_reset"] }],
  ["lang", { kind: "string", maxU16: 32, pattern: LANGUAGE_RE }],
]);
const ATTEMPT_TOP_TYPES = new Map<string, WriterTypeSpec>([
  ["id", STRING_TYPE],
  ["device", STRING_TYPE],
  ["ts", STRING_TYPE],
  ["type", { kind: "enum", values: ["attempt"] }],
  ["concept", { kind: "string", nonempty: true, maxBytes: 256 }],
  ["lang", { kind: "string", maxU16: 32, pattern: LANGUAGE_RE }],
  ["payload", { kind: "object" }],
]);

const ORDINARY_PAYLOAD_TYPES = new Map<string, WriterTypeSpec>([
  ["context", { kind: "enum", values: ORDINARY_CONTEXT_VALUES }],
  ["mode", { kind: "enum", values: ORDINARY_MODE_VALUES }],
  ["outcome", { kind: "enum", values: ORDINARY_OUTCOME_VALUES }],
  ["rating", { kind: "number", integer: true, min: 1, max: 4 }],
  ["selected_distractor", { kind: "string", maxBytes: 256 }],
  ["hint_used", BOOLEAN_TYPE],
  ["typed_submissions", { kind: "number", integer: true, min: 0, max: 20 }],
  ["response_ms", { kind: "number", integer: true, min: 0, max: 600000 }],
  ["graduation_misses", { kind: "number", integer: true, min: 0, max: 100 }],
  ["confirmed_failure", BOOLEAN_TYPE],
]);

const CLOZE_PAYLOAD_TYPES = new Map<string, WriterTypeSpec>([
  ["context", { kind: "enum", values: ["cloze"] }],
  ["mode", { kind: "enum", values: CLOZE_MODE_VALUES }],
  ["outcome", { kind: "enum", values: CLOZE_OUTCOME_VALUES }],
  ["sentence_id", { kind: "string", pattern: CLOZE_SENTENCE_ID_RE }],
  ["sentence_revision_id", { kind: "string", pattern: CLOZE_SENTENCE_REVISION_RE }],
  ["occurrence_id", { kind: "string", pattern: CLOZE_OCCURRENCE_ID_RE }],
  ["cloze_content_version", { kind: "string", pattern: CLOZE_CONTENT_VERSION_RE }],
  ["answer_match", { kind: "enum", values: ["exact", "accepted_variant", "optional_affix_variant", "diagnostic_form", "orthographic_near_match", "no_match"] }],
  ["typed_submissions", { kind: "number", integer: true, min: 1, max: 2 }],
  ["response_ms", { kind: "number", integer: true, min: 0, max: 600000 }],
  ["hint_used", BOOLEAN_TYPE],
  ["hint_level", { kind: "number", integer: true, min: 1, max: 3 }],
  ["surface", STRING_TYPE],
  ["soft_miss", { kind: "object" }],
  ["failure_class", { kind: "enum", values: CLOZE_FAILURE_CLASS_VALUES }],
  ["classification_source", { kind: "enum", values: CLASSIFICATION_SOURCE_VALUES }],
]);

const MARK_TYPES = new Map<string, WriterTypeSpec>([
  ["id", STRING_TYPE],
  ["device", STRING_TYPE],
  ["ts", STRING_TYPE],
  ["type", { kind: "enum", values: ["mark_known", "mark_unknown"] }],
  ["concept", STRING_TYPE],
  ["lang", STRING_TYPE],
  ["clock_offset_days", { kind: "number", integer: true, min: 1, max: 365 }],
]);

const REPORT_ERROR_TOP_TYPES = new Map<string, WriterTypeSpec>([
  ["id", STRING_TYPE],
  ["device", STRING_TYPE],
  ["ts", STRING_TYPE],
  ["type", { kind: "enum", values: ["report_error"] }],
  ["concept", STRING_TYPE],
  ["lang", STRING_TYPE],
  ["kind", { kind: "enum", values: REPORT_ERROR_KIND_VALUES }],
  ["card", { kind: "object" }],
  ["note", STRING_TYPE],
  ["grammar", { kind: "object" }],
  ["screen", { kind: "enum", values: REPORT_SCREEN_VALUES }],
  ["reasons", { kind: "array", items: STRING_TYPE }],
  ["remove", BOOLEAN_TYPE],
  ["build", STRING_TYPE],
  ["route", STRING_TYPE],
  ["viewport", STRING_TYPE],
  ["ua", STRING_TYPE],
  ["sentence_id", STRING_TYPE],
  ["sentence_revision_id", STRING_TYPE],
  ["occurrence_id", STRING_TYPE],
  ["document_id", STRING_TYPE],
  ["section_id", STRING_TYPE],
]);

const REPORT_CARD_TYPES = new Map<string, WriterTypeSpec>([
  ["target", STRING_TYPE],
  ["syns", { kind: "array", items: STRING_TYPE }],
  ["en", STRING_TYPE],
  ["def", STRING_TYPE],
  ["teaching_cue_en", STRING_TYPE],
]);

const GRAMMAR_TYPES = new Map<string, WriterTypeSpec>([
  ["lesson_id", { kind: "string", maxU16: 256, pattern: GRAMMAR_LESSON_ID_RE }],
  ["exercise_index", { kind: "number", integer: true, min: 0, max: 10000 }],
  ["exercise_type", { kind: "enum", values: GRAMMAR_EXERCISE_TYPE_VALUES }],
  ["sentence", { kind: "string", nonempty: true, maxBytes: 2048 }],
]);

const REPORT_RETRACT_TYPES = new Map<string, WriterTypeSpec>([
  ["id", STRING_TYPE],
  ["device", STRING_TYPE],
  ["ts", STRING_TYPE],
  ["type", { kind: "enum", values: ["report_retract"] }],
  ["concept", STRING_TYPE],
  ["lang", STRING_TYPE],
]);

const CUSTOM_ADD_TYPES = new Map<string, WriterTypeSpec>([
  ["id", STRING_TYPE],
  ["device", STRING_TYPE],
  ["ts", STRING_TYPE],
  ["type", { kind: "enum", values: ["custom_add"] }],
  ["concept", STRING_TYPE],
  ["lang", STRING_TYPE],
  ["source", { kind: "enum", values: CUSTOM_ADD_SOURCE_VALUES }],
  ["notion", STRING_TYPE],
]);

const CUSTOM_REMOVE_TYPES = new Map<string, WriterTypeSpec>([
  ["id", STRING_TYPE],
  ["device", STRING_TYPE],
  ["ts", STRING_TYPE],
  ["type", { kind: "enum", values: ["custom_remove"] }],
  ["concept", STRING_TYPE],
  ["lang", STRING_TYPE],
]);

const PEDAGOGY_TYPES = new Map<string, WriterTypeSpec>([
  ["id", STRING_TYPE],
  ["device", STRING_TYPE],
  ["ts", STRING_TYPE],
  ["type", { kind: "enum", values: ["pedagogy_judgment"] }],
  ["format", { kind: "enum", values: PEDAGOGY_FORMAT_VALUES }],
  ["setId", STRING_TYPE],
  ["nids", { kind: "array", items: STRING_TYPE }],
  ["firstNid", STRING_TYPE],
  ["lastNid", STRING_TYPE],
  ["skipped", BOOLEAN_TYPE],
  ["isRepeat", BOOLEAN_TYPE],
  ["seed", STRING_TYPE],
]);

const CURATION_TYPES = new Map<string, WriterTypeSpec>([
  ["id", STRING_TYPE],
  ["device", STRING_TYPE],
  ["ts", STRING_TYPE],
  ["type", { kind: "enum", values: ["curation_decision"] }],
  ["concept", STRING_TYPE],
  ["lang", STRING_TYPE],
  ["kind", { kind: "enum", values: CURATION_KIND_VALUES }],
  ["current", STRING_TYPE],
  ["proposed", STRING_TYPE],
  ["chosen", { kind: "stringOrNull" }],
  ["note", STRING_TYPE],
]);

export const PARTIAL_WRITER_SPEC: Readonly<Record<string, unknown>> = (() => {
  const spec = Object.create(null) as Record<string, unknown>;
  spec.review = {
    topKeys: REVIEW_TOP_KEYS,
    alwaysWritten: REVIEW_ALWAYS,
    types: REVIEW_TYPES,
    nested: {
      payload: { keys: REVIEW_PAYLOAD_KEYS, types: REVIEW_PAYLOAD_TYPES },
    },
    clozeKeys: REVIEW_CLOZE_KEYS,
  };
  spec.attempt = {
    topKeys: ATTEMPT_TOP_KEYS,
    alwaysWritten: ATTEMPT_ALWAYS,
    types: ATTEMPT_TOP_TYPES,
    nested: {
      ordinary: {
        keys: ORDINARY_ATTEMPT_KEYS,
        alwaysWritten: ORDINARY_PAYLOAD_ALWAYS,
        types: ORDINARY_PAYLOAD_TYPES,
      },
      cloze: {
        keys: CLOZE_ATTEMPT_KEYS,
        alwaysWritten: CLOZE_PAYLOAD_ALWAYS,
        types: CLOZE_PAYLOAD_TYPES,
      },
    },
  };
  spec.mark_known = {
    topKeys: MARK_TOP_KEYS,
    alwaysWritten: MARK_ALWAYS,
    types: MARK_TYPES,
  };
  spec.mark_unknown = {
    topKeys: MARK_TOP_KEYS,
    alwaysWritten: MARK_ALWAYS,
    types: MARK_TYPES,
  };
  spec.report_error = {
    topKeys: REPORT_ERROR_TOP_KEYS,
    alwaysWritten: REPORT_ERROR_ALWAYS,
    types: REPORT_ERROR_TOP_TYPES,
    nested: {
      card: {
        keys: REPORT_CARD_KEYS,
        grKeys: REPORT_CARD_GR_KEYS,
        types: REPORT_CARD_TYPES,
      },
      grammar: { keys: GRAMMAR_KEYS, types: GRAMMAR_TYPES },
    },
  };
  spec.report_retract = {
    topKeys: REPORT_RETRACT_TOP_KEYS,
    alwaysWritten: REPORT_RETRACT_ALWAYS,
    types: REPORT_RETRACT_TYPES,
  };
  spec.custom_add = {
    topKeys: CUSTOM_ADD_TOP_KEYS,
    alwaysWritten: CUSTOM_ADD_ALWAYS,
    types: CUSTOM_ADD_TYPES,
  };
  spec.custom_remove = {
    topKeys: CUSTOM_REMOVE_TOP_KEYS,
    alwaysWritten: CUSTOM_REMOVE_ALWAYS,
    types: CUSTOM_REMOVE_TYPES,
  };
  spec.progress_reset = {
    topKeys: PROGRESS_RESET_TOP_KEYS,
    alwaysWritten: PROGRESS_RESET_ALWAYS,
    types: PROGRESS_RESET_TYPES,
  };
  spec.pedagogy_judgment = {
    topKeys: PEDAGOGY_TOP_KEYS,
    alwaysWritten: PEDAGOGY_ALWAYS,
    types: PEDAGOGY_TYPES,
  };
  spec.curation_decision = {
    topKeys: CURATION_TOP_KEYS,
    alwaysWritten: CURATION_ALWAYS,
    types: CURATION_TYPES,
  };
  return Object.freeze(spec);
})();

function isReviewClozeMode(mode: unknown): boolean {
  return mode === "cloze_typed" || mode === "cloze_mc";
}

function hasAll(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  for (const key of keys) {
    if (!hasOwn(obj, key)) return false;
  }
  return true;
}

function allKeysIn(obj: Record<string, unknown>, keys: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!keys.has(key)) return false;
  }
  return true;
}

function matchesWriterType(value: unknown, type: WriterTypeSpec): boolean {
  switch (type.kind) {
    case "string": {
      if (typeof value !== "string") return false;
      if (type.nonempty === true && value.length === 0) return false;
      if (type.minU16 !== undefined && value.length < type.minU16) return false;
      if (type.maxU16 !== undefined && value.length > type.maxU16) return false;
      if (type.maxBytes !== undefined && utf8Encode(value).length > type.maxBytes) {
        return false;
      }
      if (type.pattern !== undefined && !type.pattern.test(value)) return false;
      return true;
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return false;
      if (type.integer === true && !Number.isInteger(value)) return false;
      if (type.min !== undefined && value < type.min) return false;
      if (type.max !== undefined && value > type.max) return false;
      return true;
    }
    case "boolean":
      return typeof value === "boolean";
    case "enum":
      return typeof value === "string" && type.values.includes(value);
    case "stringOrNull":
      return value === null || typeof value === "string";
    case "array": {
      if (!Array.isArray(value)) return false;
      if (type.minItems !== undefined && value.length < type.minItems) return false;
      if (type.maxItems !== undefined && value.length > type.maxItems) return false;
      const items = type.items;
      if (items !== undefined) {
        for (const item of value) {
          if (!matchesWriterType(item, items)) return false;
        }
      }
      return true;
    }
    case "object":
      return isRecord(value);
  }
  return false;
}

function checkTypeMap(
  obj: Record<string, unknown>,
  types: ReadonlyMap<string, WriterTypeSpec>,
): boolean {
  for (const key of Object.keys(obj)) {
    const type = types.get(key);
    if (type !== undefined && !matchesWriterType(obj[key], type)) return false;
  }
  return true;
}

function writerKeysOk(kind: string, p: Record<string, unknown>): boolean {
  switch (kind) {
    case "review": {
      if (!hasAll(p, REVIEW_ALWAYS)) return false;
      const cloze = isReviewClozeMode(hasOwn(p, "mode") ? p.mode : undefined);
      for (const key of REVIEW_CLOZE_KEYS) {
        if (cloze) {
          if (!hasOwn(p, key)) return false;
        } else if (hasOwn(p, key)) {
          return false;
        }
      }
      return true;
    }
    case "attempt": {
      if (!hasAll(p, ATTEMPT_ALWAYS)) return false;
      const payload = hasOwn(p, "payload") ? p.payload : undefined;
      if (isRecord(payload)) {
        if (isClozeAttemptPayload(payload)) {
          if (!hasAll(payload, CLOZE_PAYLOAD_ALWAYS)) return false;
          for (const key of ORDINARY_ONLY_ATTEMPT_KEYS) {
            if (hasOwn(payload, key)) return false;
          }
          const mode = hasOwn(payload, "mode") ? payload.mode : undefined;
          if (typeof mode === "string" && CLOZE_TYPED_MODES.has(mode)) {
            if (!hasOwn(payload, "typed_submissions")) return false;
          } else if (typeof mode === "string" && CLOZE_CHOICE_MODES.has(mode)) {
            if (
              hasOwn(payload, "typed_submissions") ||
              hasOwn(payload, "soft_miss")
            ) {
              return false;
            }
          }
        } else {
          if (!hasAll(payload, ORDINARY_PAYLOAD_ALWAYS)) return false;
          for (const key of CLOZE_ONLY_ATTEMPT_KEYS) {
            if (hasOwn(payload, key)) return false;
          }
        }
      }
      return true;
    }
    case "mark_known":
    case "mark_unknown":
      return hasAll(p, MARK_ALWAYS);
    case "report_error": {
      if (!hasAll(p, REPORT_ERROR_ALWAYS)) return false;
      const grammarActive =
        hasOwn(p, "grammar") ||
        (typeof p.concept === "string" && p.concept.startsWith("grammar:"));
      const card = hasOwn(p, "card") ? p.card : undefined;
      if (isRecord(card)) {
        if (!hasOwn(card, "target") || !hasOwn(card, "syns")) return false;
        if (grammarActive) {
          for (const key of REPORT_CARD_KEYS) {
            if (!REPORT_CARD_GR_KEYS.has(key) && hasOwn(card, key)) {
              return false;
            }
          }
        }
      }
      const grammar = hasOwn(p, "grammar") ? p.grammar : undefined;
      if (isRecord(grammar)) {
        for (const key of GRAMMAR_KEYS) {
          if (!hasOwn(grammar, key)) return false;
        }
      }
      return true;
    }
    case "report_retract":
      return hasAll(p, REPORT_RETRACT_ALWAYS);
    case "custom_add":
      return hasAll(p, CUSTOM_ADD_ALWAYS);
    case "custom_remove":
      return hasAll(p, CUSTOM_REMOVE_ALWAYS);
    case "progress_reset":
      return hasAll(p, PROGRESS_RESET_ALWAYS);
    case "pedagogy_judgment":
      return hasAll(p, PEDAGOGY_ALWAYS);
    case "curation_decision":
      return hasAll(p, CURATION_ALWAYS);
    default:
      return false;
  }
}

function writerTypesOk(kind: string, p: Record<string, unknown>): boolean {
  switch (kind) {
    case "review": {
      if (!checkTypeMap(p, REVIEW_TYPES)) return false;
      const payload = hasOwn(p, "payload") ? p.payload : undefined;
      if (isRecord(payload) && !checkTypeMap(payload, REVIEW_PAYLOAD_TYPES)) {
        return false;
      }
      return true;
    }
    case "attempt": {
      if (!checkTypeMap(p, ATTEMPT_TOP_TYPES)) return false;
      const payload = hasOwn(p, "payload") ? p.payload : undefined;
      if (isRecord(payload)) {
        if (isClozeAttemptPayload(payload)) {
          if (!checkTypeMap(payload, CLOZE_PAYLOAD_TYPES)) return false;
        } else if (!checkTypeMap(payload, ORDINARY_PAYLOAD_TYPES)) {
          return false;
        }
      }
      return true;
    }
    case "mark_known":
    case "mark_unknown":
      return checkTypeMap(p, MARK_TYPES);
    case "report_error": {
      if (!checkTypeMap(p, REPORT_ERROR_TOP_TYPES)) return false;
      const card = hasOwn(p, "card") ? p.card : undefined;
      if (isRecord(card) && !checkTypeMap(card, REPORT_CARD_TYPES)) return false;
      const grammar = hasOwn(p, "grammar") ? p.grammar : undefined;
      if (isRecord(grammar) && !checkTypeMap(grammar, GRAMMAR_TYPES)) return false;
      return true;
    }
    case "report_retract":
      return checkTypeMap(p, REPORT_RETRACT_TYPES);
    case "custom_add":
      return checkTypeMap(p, CUSTOM_ADD_TYPES);
    case "custom_remove":
      return checkTypeMap(p, CUSTOM_REMOVE_TYPES);
    case "progress_reset":
      return checkTypeMap(p, PROGRESS_RESET_TYPES);
    case "pedagogy_judgment":
      return checkTypeMap(p, PEDAGOGY_TYPES);
    case "curation_decision":
      return checkTypeMap(p, CURATION_TYPES);
    default:
      return false;
  }
}

function closedKeysOk(kind: string, p: Record<string, unknown>): boolean {
  switch (kind) {
    case "review": {
      if (!allKeysIn(p, REVIEW_TOP_KEYS)) return false;
      const payload = hasOwn(p, "payload") ? p.payload : undefined;
      if (isRecord(payload) && !allKeysIn(payload, REVIEW_PAYLOAD_KEYS)) return false;
      return true;
    }
    case "attempt": {
      if (!allKeysIn(p, ATTEMPT_TOP_KEYS)) return false;
      const payload = hasOwn(p, "payload") ? p.payload : undefined;
      if (isRecord(payload)) {
        const keys = isClozeAttemptPayload(payload)
          ? CLOZE_ATTEMPT_KEYS
          : ORDINARY_ATTEMPT_KEYS;
        if (!allKeysIn(payload, keys)) return false;
      }
      return true;
    }
    case "mark_known":
    case "mark_unknown":
      return allKeysIn(p, MARK_TOP_KEYS);
    case "report_error": {
      if (!allKeysIn(p, REPORT_ERROR_TOP_KEYS)) return false;
      const grammarActive =
        hasOwn(p, "grammar") ||
        (typeof p.concept === "string" && p.concept.startsWith("grammar:"));
      const card = hasOwn(p, "card") ? p.card : undefined;
      if (isRecord(card)) {
        const cardKeys = grammarActive ? REPORT_CARD_GR_KEYS : REPORT_CARD_KEYS;
        if (!allKeysIn(card, cardKeys)) return false;
      }
      const grammar = hasOwn(p, "grammar") ? p.grammar : undefined;
      if (isRecord(grammar) && !allKeysIn(grammar, GRAMMAR_KEYS)) return false;
      return true;
    }
    case "report_retract":
      return allKeysIn(p, REPORT_RETRACT_TOP_KEYS);
    case "custom_add":
      return allKeysIn(p, CUSTOM_ADD_TOP_KEYS);
    case "custom_remove":
      return allKeysIn(p, CUSTOM_REMOVE_TOP_KEYS);
    case "progress_reset":
      return allKeysIn(p, PROGRESS_RESET_TOP_KEYS);
    case "pedagogy_judgment":
      return allKeysIn(p, PEDAGOGY_TOP_KEYS);
    case "curation_decision":
      return allKeysIn(p, CURATION_TOP_KEYS);
    default:
      return false;
  }
}

export function writePartial(
  env: EnvelopeView,
  payloadText: string,
  nowMs: number,
): "accepted" | `rejected:${string}` {
  if (!PARTIAL_WRITER_KIND_SET.has(env.kind)) {
    throw new TypeError(`Unsupported PSP1 partial writer kind: ${env.kind}`);
  }

  if (utf8Encode(payloadText).length > 8192) return "rejected:W.max_bytes";

  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadText);
  } catch {
    return "rejected:A.0.type";
  }

  if (!isRecord(parsed)) return "rejected:A.0.type";

  const rule = partialRule(env, parsed);
  if (rule !== null) return `rejected:${rule}`;

  if (!writerKeysOk(env.kind, parsed)) return "rejected:W.writer_keys";
  if (!writerTypesOk(env.kind, parsed)) return "rejected:W.writer_type";
  if (!closedKeysOk(env.kind, parsed)) return "rejected:W.closed_keys";

  const tsMs = instantMs(env.ts);
  const lower = instantMs("2020-01-01T00:00:00.000Z");
  const upper = nowMs + 48 * 60 * 60 * 1000;
  if (tsMs === null || lower === null || tsMs < lower || tsMs > upper) {
    return "rejected:W.ts_window";
  }

  return "accepted";
}
