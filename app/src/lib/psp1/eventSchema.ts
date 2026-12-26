import { GRAMMAR_SENTENCE_ID_RE } from "../grammarContracts";
import { utf8Encode } from "./envelope";

export const COMPLETE_KINDS: readonly string[] = [
  "grammar_lesson_completed",
  "grammar_step_completed",
  "grammar_attempt",
  "grammar_lesson_completed_v2",
  "grammar_concept_review_completed",
  "grammar_record_completed",
  "pathway_unlock",
  "pathway_reveal_seen",
  "checkpoint_reached",
  "checkpoint_seen",
  "checkpoint_words",
  "checkpoint_sentences",
  "sentence_exposed",
];

const COMPLETE_KIND_SET = new Set<string>(COMPLETE_KINDS);

export type EnvelopeView = { kind: string; ts: string; device: string };
export type RuleId = string;

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/;
const GRAMMAR_LESSON_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GRAMMAR_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GRAMMAR_CONCEPT_RE = /^[a-z]{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EXERCISE_INSTANCE_RE = /^gex_[a-f0-9]{16}$/;
const SENTENCE_ID_RE = new RegExp("^sent" + "_[A-Za-z0-9._:-]+$");
const SENTENCE_REVISION_RE = /^srev_[A-Za-z0-9._:-]+$/;
const PATHWAY_ID_RE = /^[a-z][a-z0-9_]{0,63}$/;
const SENTENCE_RELEASE_RE = /^[0-9a-f]{64}$/;
const NOVELTY_RE = /^[a-f0-9]{64}$/;
const RECORD_ID_RE = /^cr-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LAKE_EPOCH_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const LAKE_KEY_RE =
  /^([a-z]{2,3})\|(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)\|([0-9a-f]{16})\|([1-9]\d{0,3})$/;
const LAKE_UNLOCK_RE =
  /^(?:feature:(?:grammar|sentences|reader)|pathway:[a-z][a-z0-9_]{0,63})$/;
const CARD_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const READER_SECTION_RE = /^[A-Za-z0-9._:-]{1,128}$/;

const GRAMMAR_ANSWER_MODES = new Set<string>([
  "typed",
  "multiple_choice",
  "choice_blank",
  "meaning_discrimination",
  "form_identification",
  "ending_selection",
  "linked_blanks",
  "constrained_transformation",
  "word_order",
]);

const GRAMMAR_OUTCOMES = new Set<string>(["correct", "incorrect", "revealed"]);
const RATINGS = new Set<string>(["Again", "Hard", "Good", "Easy"]);
const SENTENCE_SOURCE_MODES = new Set<string>([
  "lesson_example",
  "lesson_check",
  "grammar_drill",
  "concept_review",
  "cloze",
]);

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

function stringLength(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.length >= min && value.length <= max;
}

function stringBytes(value: unknown, min: number, max: number): value is string {
  if (typeof value !== "string") return false;
  const length = utf8Encode(value).length;
  return length >= min && length <= max;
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

function stringsMatchArray(
  value: unknown,
  minLength: number,
  maxLength: number,
  re: RegExp,
): boolean {
  return (
    Array.isArray(value) &&
    value.length >= minLength &&
    value.length <= maxLength &&
    value.every((item) => typeof item === "string" && re.test(item))
  );
}

function stringBytesArray(value: unknown, maxLength: number, maxBytes: number): boolean {
  return (
    Array.isArray(value) &&
    value.length <= maxLength &&
    value.every((item) => typeof item === "string" && utf8Encode(item).length <= maxBytes)
  );
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysFromCivil(year: number, month: number, day: number): number {
  let y = year;
  y -= month <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function instantMs(s: string): number | null {
  if (typeof s !== "string" || !ISO_UTC_RE.test(s)) return null;

  const year = Number(s.slice(0, 4));
  const month = Number(s.slice(5, 7));
  const day = Number(s.slice(8, 10));
  const hour = Number(s.slice(11, 13));
  const minute = Number(s.slice(14, 16));
  const second = Number(s.slice(17, 19));
  const millisecond = Number(s.slice(20, 23));

  if (month < 1 || month > 12) return null;
  const daysInMonth = [
    31,
    isLeapYear(year) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  if (day < 1 || day > daysInMonth[month - 1]) return null;
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;
  if (second < 0 || second > 59) return null;
  if (millisecond < 0 || millisecond > 999) return null;

  return (
    daysFromCivil(year, month, day) * 86400000 +
    hour * 3600000 +
    minute * 60000 +
    second * 1000 +
    millisecond
  );
}

function commonRule(env: EnvelopeView, p: Record<string, unknown>): RuleId | null {
  if (!stringMatches(p.id, ULID_RE)) return "A.0.id";
  if (p.type !== env.kind) return "A.0.type";

  const ts = p.ts;
  if (
    typeof ts !== "string" ||
    !ISO_UTC_RE.test(ts) ||
    instantMs(ts) === null ||
    ts !== env.ts
  ) {
    return "A.0.ts";
  }

  if (p.device !== env.device) return "A.0.device";
  if (hasOwn(p, "clock_offset_days")) return "A.0.clock_offset_days";
  return null;
}

function checkGrammarLessonCompleted(p: Record<string, unknown>): RuleId | null {
  if (!stringMatches(p.lang, LANGUAGE_RE, 32)) return "A.12.lang";
  if (!stringMatches(p.lesson_id, GRAMMAR_LESSON_ID_RE, 256)) return "A.12.lesson_id";
  return null;
}

function checkGrammarStepCompleted(p: Record<string, unknown>): RuleId | null {
  if (typeof p.session_id !== "string" || p.session_id.length === 0) {
    return "A.13.session_id";
  }
  if (!stringMatches(p.lesson_id, GRAMMAR_SLUG_RE)) return "A.13.lesson_id";
  if (!stringLength(p.lesson_revision, 1, 64)) return "A.13.lesson_revision";
  if (!stringMatches(p.concept_id, GRAMMAR_CONCEPT_RE)) return "A.13.concept_id";
  if (!stringMatches(p.step_id, GRAMMAR_SLUG_RE)) return "A.13.step_id";
  if (!isInt(p.step_index, 0, 17)) return "A.13.step_index";
  if (!stringsMatchArray(p.facet_ids, 0, 16, GRAMMAR_SLUG_RE)) return "A.13.facet_ids";
  if (!stringsMatchArray(p.example_sentence_ids, 0, 32, GRAMMAR_SENTENCE_ID_RE)) {
    return "A.13.example_sentence_ids";
  }
  if (!stringMatches(p.completed_at, ISO_UTC_RE)) return "A.13.completed_at";
  return null;
}

function checkGrammarAttempt(p: Record<string, unknown>): RuleId | null {
  if (typeof p.session_id !== "string" || p.session_id.length === 0) {
    return "A.14.session_id";
  }
  if (typeof p.presentation_id !== "string" || p.presentation_id.length === 0) {
    return "A.14.presentation_id";
  }
  if (!stringMatches(p.exercise_instance_id, EXERCISE_INSTANCE_RE)) {
    return "A.14.exercise_instance_id";
  }
  if (!stringMatches(p.sentence_id, GRAMMAR_SENTENCE_ID_RE)) return "A.14.sentence_id";
  if (!stringMatches(p.sentence_revision_id, SENTENCE_REVISION_RE)) {
    return "A.14.sentence_revision_id";
  }
  if (!stringsMatchArray(p.concept_ids, 1, 16, GRAMMAR_CONCEPT_RE)) {
    return "A.14.concept_ids";
  }
  if (!stringsMatchArray(p.facet_ids, 0, 32, GRAMMAR_SLUG_RE)) return "A.14.facet_ids";
  if (typeof p.answer_mode !== "string" || !GRAMMAR_ANSWER_MODES.has(p.answer_mode)) {
    return "A.14.answer_mode";
  }
  if (typeof p.outcome !== "string" || !GRAMMAR_OUTCOMES.has(p.outcome)) {
    return "A.14.outcome";
  }
  if (typeof p.first_attempt !== "boolean") return "A.14.first_attempt";
  if (typeof p.assisted !== "boolean") return "A.14.assisted";
  if (typeof p.explanation_opened !== "boolean") return "A.14.explanation_opened";
  if (hasOwn(p, "hint_level") && !isInt(p.hint_level, 0, 8)) return "A.14.hint_level";
  if (!isInt(p.retry_count, 0, 10)) return "A.14.retry_count";
  if (!isInt(p.response_ms, 0, 600000)) return "A.14.response_ms";
  if (!stringMatches(p.attempted_at, ISO_UTC_RE)) return "A.14.attempted_at";
  return null;
}

function checkGrammarLessonCompletedV2(p: Record<string, unknown>): RuleId | null {
  if (typeof p.session_id !== "string" || p.session_id.length === 0) {
    return "A.15.session_id";
  }
  if (!stringMatches(p.lesson_id, GRAMMAR_SLUG_RE)) return "A.15.lesson_id";
  if (!stringLength(p.lesson_revision, 1, 64)) return "A.15.lesson_revision";
  if (!stringMatches(p.primary_concept_id, GRAMMAR_CONCEPT_RE)) {
    return "A.15.primary_concept_id";
  }
  if (!stringsMatchArray(p.covered_facets, 1, 16, GRAMMAR_SLUG_RE)) {
    return "A.15.covered_facets";
  }
  if (!stringMatches(p.completed_at, ISO_UTC_RE)) return "A.15.completed_at";
  if (!stringLength(p.coverage_transition_id, 8, 128)) {
    return "A.15.coverage_transition_id";
  }
  if (!isInt(p.base_concept_state_revision, 0)) {
    return "A.15.base_concept_state_revision";
  }
  return null;
}

function isRatingOrNull(value: unknown): boolean {
  return value === null || (typeof value === "string" && RATINGS.has(value));
}

function checkGrammarConceptReviewCompleted(p: Record<string, unknown>): RuleId | null {
  if (!stringMatches(p.concept_id, GRAMMAR_CONCEPT_RE)) return "A.16.concept_id";
  if (!stringLength(p.transition_id, 8, 128)) return "A.16.transition_id";
  if (!isInt(p.base_concept_state_revision, 0)) {
    return "A.16.base_concept_state_revision";
  }
  if (typeof p.scheduler_version !== "string" || p.scheduler_version.length === 0) {
    return "A.16.scheduler_version";
  }
  if (typeof p.policy_id !== "string" || p.policy_id.length === 0) {
    return "A.16.policy_id";
  }
  if (p.source !== "batch" && p.source !== "learner_action") return "A.16.source";

  if (p.source === "batch") {
    if (typeof p.batch_id !== "string") return "A.16B.batch_id";
    if (!Array.isArray(p.attempt_ids)) return "A.16B.attempt_ids";
    if (!isRatingOrNull(p.derived_rating)) return "A.16B.derived_rating";
    if (!isRatingOrNull(p.applied_rating)) return "A.16B.applied_rating";
    if (p.rating_source !== "derived" && p.rating_source !== "learner") {
      return "A.16B.rating_source";
    }
    if (typeof p.override !== "boolean") return "A.16B.override";
    if (!isInt(p.item_count)) return "A.16B.item_count";
    if (!stringMatches(p.completed_at, ISO_UTC_RE)) return "A.16B.completed_at";
    if (hasOwn(p, "learner_rating") && !isRatingOrNull(p.learner_rating)) {
      return "A.16B.learner_rating";
    }
  } else {
    if (p.action !== "review_much_later") return "A.16L.action";
    if (p.rating !== "Manual") return "A.16L.rating";
    if (p.interval_days !== 180) return "A.16L.interval_days";
    if (!stringMatches(p.action_at, ISO_UTC_RE) || instantMs(p.action_at as string) === null) {
      return "A.16L.action_at";
    }
    if (!stringMatches(p.target_due, ISO_UTC_RE) || instantMs(p.target_due as string) === null) {
      return "A.16L.target_due";
    }
    if (typeof p.action_session_id !== "string" || p.action_session_id.length === 0) {
      return "A.16L.action_session_id";
    }
    if (
      p.initialization_source !== "existing_card" &&
      p.initialization_source !== "easy_preview"
    ) {
      return "A.16L.initialization_source";
    }

    const actionMs = instantMs(p.action_at as string) as number;
    const targetMs = instantMs(p.target_due as string) as number;
    if (targetMs !== actionMs + 15552000000) return "A.16L.target_due";
  }

  return null;
}

function checkGrammarRecordCompleted(p: Record<string, unknown>): RuleId | null {
  if (!stringLength(p.session_id, 1, 128)) return "A.17.session_id";
  if (!stringMatches(p.record_id, RECORD_ID_RE)) return "A.17.record_id";
  if (!stringLength(p.curriculum_id, 1, 64)) return "A.17.curriculum_id";
  if (!stringsMatchArray(p.exercised_facets, 1, 16, GRAMMAR_SLUG_RE)) {
    return "A.17.exercised_facets";
  }
  if (!stringsMatchArray(p.exercise_instance_ids, 0, 64, EXERCISE_INSTANCE_RE)) {
    return "A.17.exercise_instance_ids";
  }
  if (!stringMatches(p.completed_at, ISO_UTC_RE)) return "A.17.completed_at";
  return null;
}

function checkPathwayUnlock(p: Record<string, unknown>): RuleId | null {
  if (!stringLength(p.lang, 1, 32)) return "A.18.lang";
  if (!stringMatches(p.pathway_id, PATHWAY_ID_RE)) return "A.18.pathway_id";
  if (p.source !== "frontier" && p.source !== "rollout") return "A.18.source";
  if (!stringLength(p.content_version, 1, 64)) return "A.18.content_version";
  if (!isInt(p.frontier_index, 0, 100000)) return "A.18.frontier_index";

  if (!hasOwn(p, "frontier_p")) return "A.18.frontier_p";
  const frontierP = p.frontier_p;
  if (frontierP !== null && (typeof frontierP !== "number" || !Number.isFinite(frontierP))) {
    return "A.18.frontier_p";
  }

  if (!hasOwn(p, "threshold_p")) return "A.18.threshold_p";
  const thresholdP = p.threshold_p;
  if (thresholdP !== null && (typeof thresholdP !== "number" || !Number.isFinite(thresholdP))) {
    return "A.18.threshold_p";
  }

  if (!isInt(p.release_index, 0, 100000)) return "A.18.release_index";
  if (hasOwn(p, "batch_id") && !stringMatches(p.batch_id, ULID_RE)) {
    return "A.18.batch_id";
  }
  return null;
}

function checkPathwayRevealSeen(p: Record<string, unknown>): RuleId | null {
  if (!stringLength(p.lang, 1, 32)) return "A.19.lang";
  if (!stringMatches(p.pathway_id, PATHWAY_ID_RE)) return "A.19.pathway_id";
  return null;
}

function checkCk(p: Record<string, unknown>): RuleId | null {
  if (typeof p.lang !== "string") return "CK.lang";
  if (typeof p.lake_key !== "string") return "CK.lake_key";

  const match = LAKE_KEY_RE.exec(p.lake_key);
  if (match === null) return "CK.lake_key";
  if (match[1] !== p.lang) return "CK.g1";
  return null;
}

function checkCheckpointReached(p: Record<string, unknown>): RuleId | null {
  const ck = checkCk(p);
  if (ck !== null) return ck;

  const lakeMatch = LAKE_KEY_RE.exec(p.lake_key as string);
  if (lakeMatch === null) return "CK.lake_key";

  const resetEpoch = p.reset_epoch;
  if (!stringMatches(resetEpoch, LAKE_EPOCH_RE) || resetEpoch !== lakeMatch[2]) {
    return "A.20.reset_epoch";
  }

  if (typeof p.schedule_id !== "string" || p.schedule_id !== lakeMatch[3]) {
    return "A.20.schedule_id";
  }

  if (!isInt(p.lake_index, 1, 9999) || String(p.lake_index) !== lakeMatch[4]) {
    return "A.20.lake_index";
  }

  if (!isInt(p.at, 1, 100000)) return "A.20.at";
  const at = p.at as number;
  if (!isInt(p.n, at, 100000)) return "A.20.n";

  if (!stringLength(p.content_version, 1, 64)) return "A.20.content_version";
  if (!stringsMatchArray(p.unlocks, 0, 20, LAKE_UNLOCK_RE)) return "A.20.unlocks";
  if (!stringsMatchArray(p.words, 0, 2000, CARD_ID_RE)) return "A.20.words";
  if (!isInt(p.words_total, 0, 1000000)) return "A.20.words_total";
  if (hasOwn(p, "words_parts") && !isInt(p.words_parts, 1, 100)) {
    return "A.20.words_parts";
  }

  if (!isRecord(p.snapshot)) return "A.20.snapshot";
  const snapshot = p.snapshot;
  if (!stringLength(snapshot.learned_digest, 1, 128)) {
    return "A.20.snapshot.learned_digest";
  }
  if (
    hasOwn(snapshot, "sentence_release") &&
    !stringLength(snapshot.sentence_release, 1, 128)
  ) {
    return "A.20.snapshot.sentence_release";
  }

  if (!stringsMatchArray(p.sentences_new, 0, 50, SENTENCE_ID_RE)) {
    return "A.20.sentences_new";
  }
  if (hasOwn(p, "sentences_new_count") && !isInt(p.sentences_new_count, 0, 1000000)) {
    return "A.20.sentences_new_count";
  }
  if (!stringsMatchArray(p.grammar_new, 0, 200, GRAMMAR_CONCEPT_RE)) {
    return "A.20.grammar_new";
  }
  if (!stringsMatchArray(p.reader_new, 0, 200, READER_SECTION_RE)) {
    return "A.20.reader_new";
  }
  if (hasOwn(p, "batch_id") && !stringMatches(p.batch_id, ULID_RE)) {
    return "A.20.batch_id";
  }

  return null;
}

function checkCheckpointSeen(p: Record<string, unknown>): RuleId | null {
  return checkCk(p);
}

function checkCheckpointWords(p: Record<string, unknown>): RuleId | null {
  const ck = checkCk(p);
  if (ck !== null) return ck;

  if (!stringMatches(p.reached_id, ULID_RE)) return "A.22.reached_id";
  if (!isInt(p.part, 1, 100)) return "A.22.part";
  if (!stringsMatchArray(p.words, 1, 2000, CARD_ID_RE)) return "A.22.words";
  return null;
}

function checkCheckpointSentences(p: Record<string, unknown>): RuleId | null {
  const ck = checkCk(p);
  if (ck !== null) return ck;

  if (!stringMatches(p.reached_id, ULID_RE)) return "A.23.reached_id";
  if (typeof p.deferred !== "boolean") return "A.23.deferred";
  if (!stringsMatchArray(p.ids, 0, 50, SENTENCE_ID_RE)) return "A.23.ids";

  const ids = p.ids as string[];

  if (p.deferred === true) {
    if (!hasOwn(p, "release") || p.release !== null) return "A.23D.release";
    if (!hasOwn(p, "ordinal_watermark") || p.ordinal_watermark !== null) {
      return "A.23D.ordinal_watermark";
    }
    if (p.count !== 0) return "A.23D.count";
    if (ids.length !== 0) return "A.23D.ids";
  } else {
    if (!stringMatches(p.release, SENTENCE_RELEASE_RE)) return "A.23.release";
    if (!isInt(p.ordinal_watermark, 0, 100000000)) {
      return "A.23.ordinal_watermark";
    }
    if (!isInt(p.count, ids.length, 1000000)) return "A.23.count";

    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) return "A.23.ids";
      seen.add(id);
    }
  }

  return null;
}

function checkSentenceExposed(p: Record<string, unknown>): RuleId | null {
  if (!stringMatches(p.lang, LANGUAGE_RE, 32)) return "A.24.lang";
  if (!stringBytes(p.session_id, 1, 128)) return "A.24.session_id";
  if (!stringBytes(p.presentation_id, 1, 128)) return "A.24.presentation_id";
  if (!stringMatches(p.sentence_id, SENTENCE_ID_RE)) return "A.24.sentence_id";
  if (!stringMatches(p.sentence_revision_id, SENTENCE_REVISION_RE)) {
    return "A.24.sentence_revision_id";
  }
  if (!stringMatches(p.novelty_key, NOVELTY_RE)) return "A.24.novelty_key";
  if (typeof p.source_mode !== "string" || !SENTENCE_SOURCE_MODES.has(p.source_mode)) {
    return "A.24.source_mode";
  }
  if (hasOwn(p, "concept_ids") && !stringBytesArray(p.concept_ids, 16, 128)) {
    return "A.24.concept_ids";
  }
  if (hasOwn(p, "facet_ids") && !stringBytesArray(p.facet_ids, 32, 64)) {
    return "A.24.facet_ids";
  }
  if (!stringMatches(p.exposed_at, ISO_UTC_RE)) return "A.24.exposed_at";
  return null;
}

export function completeRule(env: EnvelopeView, payload: unknown): RuleId | null {
  if (!COMPLETE_KIND_SET.has(env.kind)) {
    throw new TypeError(`Not a complete PSP1 event kind: ${env.kind}`);
  }
  if (!isRecord(payload)) return "A.0.id";

  const common = commonRule(env, payload);
  if (common !== null) return common;

  switch (env.kind) {
    case "grammar_lesson_completed":
      return checkGrammarLessonCompleted(payload);
    case "grammar_step_completed":
      return checkGrammarStepCompleted(payload);
    case "grammar_attempt":
      return checkGrammarAttempt(payload);
    case "grammar_lesson_completed_v2":
      return checkGrammarLessonCompletedV2(payload);
    case "grammar_concept_review_completed":
      return checkGrammarConceptReviewCompleted(payload);
    case "grammar_record_completed":
      return checkGrammarRecordCompleted(payload);
    case "pathway_unlock":
      return checkPathwayUnlock(payload);
    case "pathway_reveal_seen":
      return checkPathwayRevealSeen(payload);
    case "checkpoint_reached":
      return checkCheckpointReached(payload);
    case "checkpoint_seen":
      return checkCheckpointSeen(payload);
    case "checkpoint_words":
      return checkCheckpointWords(payload);
    case "checkpoint_sentences":
      return checkCheckpointSentences(payload);
    case "sentence_exposed":
      return checkSentenceExposed(payload);
    default:
      throw new TypeError(`Not a complete PSP1 event kind: ${env.kind}`);
  }
}

export function readComplete(
  env: EnvelopeView,
  payload: unknown,
): "validated_replay" | "quarantined:reader_failed" {
  return completeRule(env, payload) === null
    ? "validated_replay"
    : "quarantined:reader_failed";
}

const WRITER_KEY_SETS: Record<string, ReadonlySet<string>> = {
  grammar_lesson_completed: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "lesson_id",
  ]),
  grammar_step_completed: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "session_id",
    "lesson_id",
    "lesson_revision",
    "concept_id",
    "step_id",
    "step_index",
    "facet_ids",
    "example_sentence_ids",
    "completed_at",
  ]),
  grammar_attempt: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "session_id",
    "presentation_id",
    "exercise_instance_id",
    "sentence_id",
    "sentence_revision_id",
    "concept_ids",
    "facet_ids",
    "answer_mode",
    "outcome",
    "first_attempt",
    "assisted",
    "explanation_opened",
    "hint_level",
    "retry_count",
    "response_ms",
    "attempted_at",
  ]),
  grammar_lesson_completed_v2: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "session_id",
    "lesson_id",
    "lesson_revision",
    "primary_concept_id",
    "covered_facets",
    "completed_at",
    "coverage_transition_id",
    "base_concept_state_revision",
  ]),
  grammar_concept_review_completed: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "concept_id",
    "source",
    "transition_id",
    "base_concept_state_revision",
    "scheduler_version",
    "policy_id",
    "session_id",
    "batch_id",
    "attempt_ids",
    "derived_rating",
    "learner_rating",
    "applied_rating",
    "rating_source",
    "override",
    "item_count",
    "correct_first_attempt_count",
    "assisted_count",
    "facets_covered",
    "production_met",
    "completed_at",
    "action",
    "rating",
    "action_at",
    "interval_days",
    "target_due",
    "action_session_id",
    "initial_stability",
    "initial_difficulty",
    "initialization_source",
  ]),
  grammar_record_completed: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "session_id",
    "record_id",
    "curriculum_id",
    "exercised_facets",
    "exercise_instance_ids",
    "completed_at",
  ]),
  pathway_unlock: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "pathway_id",
    "source",
    "content_version",
    "frontier_index",
    "frontier_p",
    "threshold_p",
    "release_index",
    "batch_id",
  ]),
  pathway_reveal_seen: new Set(["id", "device", "ts", "type", "lang", "pathway_id"]),
  checkpoint_reached: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "lake_key",
    "lake_index",
    "at",
    "n",
    "schedule_id",
    "content_version",
    "reset_epoch",
    "unlocks",
    "words",
    "words_total",
    "words_parts",
    "snapshot",
    "sentences_new",
    "sentences_new_count",
    "grammar_new",
    "reader_new",
    "batch_id",
  ]),
  checkpoint_seen: new Set(["id", "device", "ts", "type", "lang", "lake_key"]),
  checkpoint_words: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "lake_key",
    "reached_id",
    "part",
    "words",
  ]),
  checkpoint_sentences: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "lake_key",
    "reached_id",
    "release",
    "ordinal_watermark",
    "count",
    "ids",
    "deferred",
  ]),
  sentence_exposed: new Set([
    "id",
    "device",
    "ts",
    "type",
    "lang",
    "session_id",
    "presentation_id",
    "sentence_id",
    "sentence_revision_id",
    "novelty_key",
    "source_mode",
    "concept_ids",
    "facet_ids",
    "exposed_at",
  ]),
};

const SNAPSHOT_KEYS = new Set(["learned_digest", "sentence_release"]);

type WriterStringType = {
  readonly kind: "string";
  readonly minU16?: number;
  readonly maxU16?: number;
  readonly minBytes?: number;
  readonly maxBytes?: number;
  readonly pattern?: RegExp;
  readonly nonempty?: boolean;
  readonly nullable?: boolean;
};

type WriterEnumType = {
  readonly kind: "enum";
  readonly values: readonly string[];
  readonly nullable?: boolean;
};

type WriterNumberType = {
  readonly kind: "number";
  readonly integer?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly nullable?: boolean;
};

type WriterArrayType = {
  readonly kind: "array";
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly items?: WriterType;
};

type WriterObjectType = {
  readonly kind: "object";
};

type WriterBooleanType = {
  readonly kind: "boolean";
};

type WriterType =
  | WriterStringType
  | WriterEnumType
  | WriterNumberType
  | WriterArrayType
  | WriterObjectType
  | WriterBooleanType;

type WriterLevelSpec = {
  readonly alwaysWritten: readonly string[];
  readonly inactiveKeys?: readonly string[];
  readonly types: Readonly<Record<string, WriterType>>;
};

type WriterKindSpec = WriterLevelSpec & {
  readonly branches?: Readonly<Record<string, WriterLevelSpec>>;
  readonly nested?: Readonly<Record<string, WriterLevelSpec>>;
};

const WRITER_SPEC_TABLE: Readonly<Record<string, WriterKindSpec>> = {
  grammar_lesson_completed: {
    alwaysWritten: ["id", "device", "ts", "type", "lang", "lesson_id"],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string", maxU16: 32, pattern: LANGUAGE_RE },
      lesson_id: { kind: "string", maxU16: 256, pattern: GRAMMAR_LESSON_ID_RE },
    },
  },
  grammar_step_completed: {
    alwaysWritten: [
      "id",
      "device",
      "ts",
      "type",
      "lang",
      "session_id",
      "lesson_id",
      "lesson_revision",
      "concept_id",
      "step_id",
      "step_index",
      "facet_ids",
      "example_sentence_ids",
      "completed_at",
    ],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string" },
      session_id: { kind: "string", nonempty: true },
      lesson_id: { kind: "string", pattern: GRAMMAR_SLUG_RE },
      lesson_revision: { kind: "string", minU16: 1, maxU16: 64 },
      concept_id: { kind: "string", pattern: GRAMMAR_CONCEPT_RE },
      step_id: { kind: "string", pattern: GRAMMAR_SLUG_RE },
      step_index: { kind: "number", integer: true, min: 0, max: 17 },
      facet_ids: {
        kind: "array",
        maxItems: 16,
        items: { kind: "string", pattern: GRAMMAR_SLUG_RE },
      },
      example_sentence_ids: {
        kind: "array",
        maxItems: 32,
        items: { kind: "string", pattern: GRAMMAR_SENTENCE_ID_RE },
      },
      completed_at: { kind: "string", pattern: ISO_UTC_RE },
    },
  },
  grammar_attempt: {
    alwaysWritten: [
      "id",
      "device",
      "ts",
      "type",
      "lang",
      "session_id",
      "presentation_id",
      "exercise_instance_id",
      "sentence_id",
      "sentence_revision_id",
      "concept_ids",
      "facet_ids",
      "answer_mode",
      "outcome",
      "first_attempt",
      "assisted",
      "explanation_opened",
      "retry_count",
      "response_ms",
      "attempted_at",
    ],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string" },
      session_id: { kind: "string", nonempty: true },
      presentation_id: { kind: "string", nonempty: true },
      exercise_instance_id: { kind: "string", pattern: EXERCISE_INSTANCE_RE },
      sentence_id: { kind: "string", pattern: GRAMMAR_SENTENCE_ID_RE },
      sentence_revision_id: { kind: "string", pattern: SENTENCE_REVISION_RE },
      concept_ids: {
        kind: "array",
        minItems: 1,
        maxItems: 16,
        items: { kind: "string", pattern: GRAMMAR_CONCEPT_RE },
      },
      facet_ids: {
        kind: "array",
        maxItems: 32,
        items: { kind: "string", pattern: GRAMMAR_SLUG_RE },
      },
      answer_mode: {
        kind: "enum",
        values: [
          "typed",
          "multiple_choice",
          "choice_blank",
          "meaning_discrimination",
          "form_identification",
          "ending_selection",
          "linked_blanks",
          "constrained_transformation",
          "word_order",
        ],
      },
      outcome: { kind: "enum", values: ["correct", "incorrect", "revealed"] },
      first_attempt: { kind: "boolean" },
      assisted: { kind: "boolean" },
      explanation_opened: { kind: "boolean" },
      hint_level: { kind: "number", integer: true, min: 0, max: 8 },
      retry_count: { kind: "number", integer: true, min: 0, max: 10 },
      response_ms: { kind: "number", integer: true, min: 0, max: 600000 },
      attempted_at: { kind: "string", pattern: ISO_UTC_RE },
    },
  },
  grammar_lesson_completed_v2: {
    alwaysWritten: [
      "id",
      "device",
      "ts",
      "type",
      "lang",
      "session_id",
      "lesson_id",
      "lesson_revision",
      "primary_concept_id",
      "covered_facets",
      "completed_at",
      "coverage_transition_id",
      "base_concept_state_revision",
    ],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string" },
      session_id: { kind: "string", nonempty: true },
      lesson_id: { kind: "string", pattern: GRAMMAR_SLUG_RE },
      lesson_revision: { kind: "string", minU16: 1, maxU16: 64 },
      primary_concept_id: { kind: "string", pattern: GRAMMAR_CONCEPT_RE },
      covered_facets: {
        kind: "array",
        minItems: 1,
        maxItems: 16,
        items: { kind: "string", pattern: GRAMMAR_SLUG_RE },
      },
      completed_at: { kind: "string", pattern: ISO_UTC_RE },
      coverage_transition_id: { kind: "string", minU16: 8, maxU16: 128 },
      base_concept_state_revision: { kind: "number", integer: true, min: 0 },
    },
  },
  grammar_concept_review_completed: {
    alwaysWritten: [],
    types: {},
    branches: {
      batch: {
        alwaysWritten: [
          "id",
          "device",
          "ts",
          "type",
          "lang",
          "concept_id",
          "source",
          "transition_id",
          "base_concept_state_revision",
          "scheduler_version",
          "policy_id",
          "session_id",
          "batch_id",
          "attempt_ids",
          "derived_rating",
          "learner_rating",
          "applied_rating",
          "rating_source",
          "override",
          "item_count",
          "correct_first_attempt_count",
          "assisted_count",
          "facets_covered",
          "production_met",
          "completed_at",
        ],
        inactiveKeys: [
          "action",
          "rating",
          "action_at",
          "interval_days",
          "target_due",
          "action_session_id",
          "initialization_source",
          "initial_stability",
          "initial_difficulty",
        ],
        types: {
          id: { kind: "string", pattern: ULID_RE },
          device: { kind: "string" },
          ts: { kind: "string", pattern: ISO_UTC_RE },
          type: { kind: "string" },
          lang: { kind: "string" },
          concept_id: { kind: "string", pattern: GRAMMAR_CONCEPT_RE },
          source: { kind: "enum", values: ["batch", "learner_action"] },
          transition_id: { kind: "string", minU16: 8, maxU16: 128 },
          base_concept_state_revision: { kind: "number", integer: true, min: 0 },
          scheduler_version: { kind: "string", nonempty: true },
          policy_id: { kind: "string", nonempty: true },
          session_id: { kind: "string" },
          batch_id: { kind: "string" },
          attempt_ids: { kind: "array" },
          derived_rating: {
            kind: "enum",
            values: ["Again", "Hard", "Good", "Easy"],
            nullable: true,
          },
          learner_rating: {
            kind: "enum",
            values: ["Again", "Hard", "Good", "Easy"],
            nullable: true,
          },
          applied_rating: {
            kind: "enum",
            values: ["Again", "Hard", "Good", "Easy"],
            nullable: true,
          },
          rating_source: { kind: "enum", values: ["derived", "learner"] },
          override: { kind: "boolean" },
          item_count: { kind: "number", integer: true },
          correct_first_attempt_count: { kind: "number", integer: true, min: 0 },
          assisted_count: { kind: "number", integer: true, min: 0 },
          facets_covered: { kind: "array", items: { kind: "string" } },
          production_met: { kind: "boolean" },
          completed_at: { kind: "string", pattern: ISO_UTC_RE },
        },
      },
      learner_action: {
        alwaysWritten: [
          "id",
          "device",
          "ts",
          "type",
          "lang",
          "concept_id",
          "source",
          "transition_id",
          "base_concept_state_revision",
          "scheduler_version",
          "policy_id",
          "action",
          "rating",
          "interval_days",
          "action_at",
          "target_due",
          "action_session_id",
          "initialization_source",
          "initial_stability",
          "initial_difficulty",
        ],
        inactiveKeys: [
          "session_id",
          "batch_id",
          "attempt_ids",
          "derived_rating",
          "learner_rating",
          "applied_rating",
          "rating_source",
          "override",
          "item_count",
          "correct_first_attempt_count",
          "assisted_count",
          "facets_covered",
          "production_met",
          "completed_at",
        ],
        types: {
          id: { kind: "string", pattern: ULID_RE },
          device: { kind: "string" },
          ts: { kind: "string", pattern: ISO_UTC_RE },
          type: { kind: "string" },
          lang: { kind: "string" },
          concept_id: { kind: "string", pattern: GRAMMAR_CONCEPT_RE },
          source: { kind: "enum", values: ["batch", "learner_action"] },
          transition_id: { kind: "string", minU16: 8, maxU16: 128 },
          base_concept_state_revision: { kind: "number", integer: true, min: 0 },
          scheduler_version: { kind: "string", nonempty: true },
          policy_id: { kind: "string", nonempty: true },
          action: { kind: "enum", values: ["review_much_later"] },
          rating: { kind: "enum", values: ["Manual"] },
          interval_days: { kind: "number", min: 180, max: 180 },
          action_at: { kind: "string", pattern: ISO_UTC_RE },
          target_due: { kind: "string", pattern: ISO_UTC_RE },
          action_session_id: { kind: "string", nonempty: true },
          initialization_source: {
            kind: "enum",
            values: ["existing_card", "easy_preview"],
          },
          initial_stability: { kind: "number" },
          initial_difficulty: { kind: "number" },
        },
      },
    },
  },
  grammar_record_completed: {
    alwaysWritten: [
      "id",
      "device",
      "ts",
      "type",
      "lang",
      "session_id",
      "record_id",
      "curriculum_id",
      "exercised_facets",
      "exercise_instance_ids",
      "completed_at",
    ],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string" },
      session_id: { kind: "string", minU16: 1, maxU16: 128 },
      record_id: { kind: "string", pattern: RECORD_ID_RE },
      curriculum_id: { kind: "string", minU16: 1, maxU16: 64 },
      exercised_facets: {
        kind: "array",
        minItems: 1,
        maxItems: 16,
        items: { kind: "string", pattern: GRAMMAR_SLUG_RE },
      },
      exercise_instance_ids: {
        kind: "array",
        maxItems: 64,
        items: { kind: "string", pattern: EXERCISE_INSTANCE_RE },
      },
      completed_at: { kind: "string", pattern: ISO_UTC_RE },
    },
  },
  pathway_unlock: {
    alwaysWritten: [
      "id",
      "device",
      "ts",
      "type",
      "lang",
      "pathway_id",
      "source",
      "content_version",
      "frontier_index",
      "frontier_p",
      "threshold_p",
      "release_index",
    ],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string", minU16: 1, maxU16: 32 },
      pathway_id: { kind: "string", pattern: PATHWAY_ID_RE },
      source: { kind: "enum", values: ["frontier", "rollout"] },
      content_version: { kind: "string", minU16: 1, maxU16: 64 },
      frontier_index: { kind: "number", integer: true, min: 0, max: 100000 },
      frontier_p: { kind: "number", nullable: true },
      threshold_p: { kind: "number", nullable: true },
      release_index: { kind: "number", integer: true, min: 0, max: 100000 },
      batch_id: { kind: "string", pattern: ULID_RE },
    },
  },
  pathway_reveal_seen: {
    alwaysWritten: ["id", "device", "ts", "type", "lang", "pathway_id"],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string", minU16: 1, maxU16: 32 },
      pathway_id: { kind: "string", pattern: PATHWAY_ID_RE },
    },
  },
  checkpoint_reached: {
    alwaysWritten: [
      "id",
      "device",
      "ts",
      "type",
      "lang",
      "lake_key",
      "lake_index",
      "at",
      "n",
      "schedule_id",
      "content_version",
      "reset_epoch",
      "unlocks",
      "words",
      "words_total",
      "snapshot",
      "sentences_new",
      "grammar_new",
      "reader_new",
    ],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string" },
      lake_key: { kind: "string", pattern: LAKE_KEY_RE },
      lake_index: { kind: "number", integer: true, min: 1, max: 9999 },
      at: { kind: "number", integer: true, min: 1, max: 100000 },
      n: { kind: "number", integer: true, min: 1, max: 100000 },
      schedule_id: { kind: "string" },
      content_version: { kind: "string", minU16: 1, maxU16: 64 },
      reset_epoch: { kind: "string", pattern: LAKE_EPOCH_RE },
      unlocks: {
        kind: "array",
        maxItems: 20,
        items: { kind: "string", pattern: LAKE_UNLOCK_RE },
      },
      words: {
        kind: "array",
        maxItems: 2000,
        items: { kind: "string", pattern: CARD_ID_RE },
      },
      words_total: { kind: "number", integer: true, min: 0, max: 1000000 },
      words_parts: { kind: "number", integer: true, min: 1, max: 100 },
      snapshot: { kind: "object" },
      sentences_new: {
        kind: "array",
        maxItems: 50,
        items: { kind: "string", pattern: SENTENCE_ID_RE },
      },
      sentences_new_count: { kind: "number", integer: true, min: 0, max: 1000000 },
      grammar_new: {
        kind: "array",
        maxItems: 200,
        items: { kind: "string", pattern: GRAMMAR_CONCEPT_RE },
      },
      reader_new: {
        kind: "array",
        maxItems: 200,
        items: { kind: "string", pattern: READER_SECTION_RE },
      },
      batch_id: { kind: "string", pattern: ULID_RE },
    },
    nested: {
      snapshot: {
        alwaysWritten: ["learned_digest"],
        types: {
          learned_digest: { kind: "string", minU16: 1, maxU16: 128 },
          sentence_release: { kind: "string", minU16: 1, maxU16: 128 },
        },
      },
    },
  },
  checkpoint_seen: {
    alwaysWritten: ["id", "device", "ts", "type", "lang", "lake_key"],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string" },
      lake_key: { kind: "string", pattern: LAKE_KEY_RE },
    },
  },
  checkpoint_words: {
    alwaysWritten: [
      "id",
      "device",
      "ts",
      "type",
      "lang",
      "lake_key",
      "reached_id",
      "part",
      "words",
    ],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string" },
      lake_key: { kind: "string", pattern: LAKE_KEY_RE },
      reached_id: { kind: "string", pattern: ULID_RE },
      part: { kind: "number", integer: true, min: 1, max: 100 },
      words: {
        kind: "array",
        minItems: 1,
        maxItems: 2000,
        items: { kind: "string", pattern: CARD_ID_RE },
      },
    },
  },
  checkpoint_sentences: {
    alwaysWritten: [],
    types: {},
    branches: {
      deferred: {
        alwaysWritten: [
          "id",
          "device",
          "ts",
          "type",
          "lang",
          "lake_key",
          "reached_id",
          "release",
          "ordinal_watermark",
          "count",
          "ids",
          "deferred",
        ],
        inactiveKeys: [],
        types: {
          id: { kind: "string", pattern: ULID_RE },
          device: { kind: "string" },
          ts: { kind: "string", pattern: ISO_UTC_RE },
          type: { kind: "string" },
          lang: { kind: "string" },
          lake_key: { kind: "string", pattern: LAKE_KEY_RE },
          reached_id: { kind: "string", pattern: ULID_RE },
          release: { kind: "string", nullable: true },
          ordinal_watermark: {
            kind: "number",
            integer: true,
            min: 0,
            max: 100000000,
            nullable: true,
          },
          count: { kind: "number", integer: true, min: 0, max: 1000000 },
          ids: {
            kind: "array",
            maxItems: 50,
            items: { kind: "string", pattern: SENTENCE_ID_RE },
          },
          deferred: { kind: "boolean" },
        },
      },
      normal: {
        alwaysWritten: [
          "id",
          "device",
          "ts",
          "type",
          "lang",
          "lake_key",
          "reached_id",
          "release",
          "ordinal_watermark",
          "count",
          "ids",
          "deferred",
        ],
        inactiveKeys: [],
        types: {
          id: { kind: "string", pattern: ULID_RE },
          device: { kind: "string" },
          ts: { kind: "string", pattern: ISO_UTC_RE },
          type: { kind: "string" },
          lang: { kind: "string" },
          lake_key: { kind: "string", pattern: LAKE_KEY_RE },
          reached_id: { kind: "string", pattern: ULID_RE },
          release: { kind: "string", pattern: SENTENCE_RELEASE_RE },
          ordinal_watermark: { kind: "number", integer: true, min: 0, max: 100000000 },
          count: { kind: "number", integer: true, min: 0, max: 1000000 },
          ids: {
            kind: "array",
            maxItems: 50,
            items: { kind: "string", pattern: SENTENCE_ID_RE },
          },
          deferred: { kind: "boolean" },
        },
      },
    },
  },
  sentence_exposed: {
    alwaysWritten: [
      "id",
      "device",
      "ts",
      "type",
      "lang",
      "session_id",
      "presentation_id",
      "sentence_id",
      "sentence_revision_id",
      "novelty_key",
      "source_mode",
      "exposed_at",
    ],
    types: {
      id: { kind: "string", pattern: ULID_RE },
      device: { kind: "string" },
      ts: { kind: "string", pattern: ISO_UTC_RE },
      type: { kind: "string" },
      lang: { kind: "string", maxU16: 32, pattern: LANGUAGE_RE },
      session_id: { kind: "string", nonempty: true, maxBytes: 128 },
      presentation_id: { kind: "string", nonempty: true, maxBytes: 128 },
      sentence_id: { kind: "string", pattern: SENTENCE_ID_RE },
      sentence_revision_id: { kind: "string", pattern: SENTENCE_REVISION_RE },
      novelty_key: { kind: "string", pattern: NOVELTY_RE },
      source_mode: {
        kind: "enum",
        values: [
          "lesson_example",
          "lesson_check",
          "grammar_drill",
          "concept_review",
          "cloze",
        ],
      },
      concept_ids: {
        kind: "array",
        maxItems: 16,
        items: { kind: "string", maxBytes: 128 },
      },
      facet_ids: {
        kind: "array",
        maxItems: 32,
        items: { kind: "string", maxBytes: 64 },
      },
      exposed_at: { kind: "string", pattern: ISO_UTC_RE },
    },
  },
};

export const WRITER_SPEC: Readonly<Record<string, unknown>> = WRITER_SPEC_TABLE;

function writerLevelFor(
  kind: string,
  payload: Record<string, unknown>,
): WriterLevelSpec | undefined {
  const spec = WRITER_SPEC_TABLE[kind];
  if (spec === undefined) return undefined;

  if (kind === "grammar_concept_review_completed") {
    const source = payload.source;
    if (source === "batch" || source === "learner_action") {
      return spec.branches?.[source];
    }
    return undefined;
  }

  if (kind === "checkpoint_sentences") {
    const branch = payload.deferred === true ? "deferred" : "normal";
    return spec.branches?.[branch] ?? spec;
  }

  return spec;
}

function writerKeysOk(kind: string, payload: Record<string, unknown>): boolean {
  const level = writerLevelFor(kind, payload);
  if (level === undefined) return false;

  for (const key of level.alwaysWritten) {
    if (!hasOwn(payload, key)) return false;
  }

  const inactiveKeys = level.inactiveKeys;
  if (inactiveKeys !== undefined) {
    for (const key of inactiveKeys) {
      if (hasOwn(payload, key)) return false;
    }
  }

  if (kind === "checkpoint_reached") {
    const snapshotSpec = WRITER_SPEC_TABLE[kind]?.nested?.snapshot;
    const snapshot = payload.snapshot;
    if (snapshotSpec !== undefined && isRecord(snapshot)) {
      for (const key of snapshotSpec.alwaysWritten) {
        if (!hasOwn(snapshot, key)) return false;
      }
      const nestedInactive = snapshotSpec.inactiveKeys;
      if (nestedInactive !== undefined) {
        for (const key of nestedInactive) {
          if (hasOwn(snapshot, key)) return false;
        }
      }
    }
  }

  return true;
}

function matchesWriterType(value: unknown, type: WriterType): boolean {
  switch (type.kind) {
    case "string": {
      if (value === null && type.nullable === true) return true;
      if (typeof value !== "string") return false;
      if (type.nonempty === true && value.length === 0) return false;
      if (type.minU16 !== undefined && value.length < type.minU16) return false;
      if (type.maxU16 !== undefined && value.length > type.maxU16) return false;
      if (type.minBytes !== undefined || type.maxBytes !== undefined) {
        const bytes = utf8Encode(value).length;
        if (type.minBytes !== undefined && bytes < type.minBytes) return false;
        if (type.maxBytes !== undefined && bytes > type.maxBytes) return false;
      }
      if (type.pattern !== undefined && !type.pattern.test(value)) return false;
      return true;
    }
    case "enum": {
      if (value === null && type.nullable === true) return true;
      return typeof value === "string" && type.values.includes(value);
    }
    case "number": {
      if (value === null && type.nullable === true) return true;
      if (typeof value !== "number" || !Number.isFinite(value)) return false;
      if (type.integer === true && !Number.isInteger(value)) return false;
      if (type.min !== undefined && value < type.min) return false;
      if (type.max !== undefined && value > type.max) return false;
      return true;
    }
    case "boolean":
      return typeof value === "boolean";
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
}

function writerTypesOk(kind: string, payload: Record<string, unknown>): boolean {
  const level = writerLevelFor(kind, payload);
  if (level === undefined) return false;

  for (const key of Object.keys(payload)) {
    if (!hasOwn(level.types, key)) continue;
    const type = level.types[key];
    if (type !== undefined && !matchesWriterType(payload[key], type)) return false;
  }

  if (kind === "checkpoint_reached") {
    const snapshotSpec = WRITER_SPEC_TABLE[kind]?.nested?.snapshot;
    const snapshot = payload.snapshot;
    if (snapshotSpec !== undefined && isRecord(snapshot)) {
      for (const key of Object.keys(snapshot)) {
        if (!hasOwn(snapshotSpec.types, key)) continue;
        const type = snapshotSpec.types[key];
        if (type !== undefined && !matchesWriterType(snapshot[key], type)) return false;
      }
    }
  }

  return true;
}

function closedKeysOk(kind: string, payload: Record<string, unknown>): boolean {
  const keys = WRITER_KEY_SETS[kind];
  if (keys === undefined) return false;

  for (const key of Object.keys(payload)) {
    if (!keys.has(key)) return false;
  }

  if (kind === "checkpoint_reached") {
    const snapshot = payload.snapshot;
    if (isRecord(snapshot)) {
      for (const key of Object.keys(snapshot)) {
        if (!SNAPSHOT_KEYS.has(key)) return false;
      }
    }
  }

  return true;
}

export function writeComplete(
  env: EnvelopeView,
  payloadText: string,
  nowMs: number,
): "accepted" | `rejected:${string}` {
  if (utf8Encode(payloadText).length > 8192) return "rejected:W.max_bytes";

  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadText);
  } catch {
    return "rejected:A.0.type";
  }

  if (!isRecord(parsed)) return "rejected:A.0.type";

  const rule = completeRule(env, parsed);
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
