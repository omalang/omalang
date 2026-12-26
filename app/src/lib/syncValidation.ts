import { isValidAttemptPayload, type WireEvent } from "./events";
import { GRAMMAR_SENTENCE_ID_RE } from "./grammarContracts";
import { isPersonalAdjustment } from "./placement";

/** Server-side sync ingestion limits. Byte counts are always UTF-8 bytes,
 *  never JavaScript string lengths, so multi-byte input cannot bypass a cap. */
import { isModeSetting, isSyncedSetting } from "./syncSettings";

export const MAX_SYNC_BODY_BYTES = 1024 * 1024;
export const MAX_SYNC_EVENTS = 500;
export const MAX_SYNC_EVENT_BYTES = 8 * 1024;
export const MAX_SYNC_REPORT_NOTE_BYTES = 2 * 1024;

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const EARLIEST_EVENT_MS = Date.parse("2020-01-01T00:00:00.000Z");
const FUTURE_ALLOWANCE_MS = 48 * 60 * 60 * 1000;
const encoder = new TextEncoder();

/** Event types accepted for sync. */
export const EVENT_TYPES = new Set<WireEvent["type"]>([
  "setting_changed",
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
  "grammar_lesson_completed",
  "grammar_step_completed",
  "grammar_attempt",
  "grammar_lesson_completed_v2",
  "grammar_concept_review_completed",
  "grammar_record_completed",
  "pathway_unlock",
  "pathway_reveal_seen",
  "lesson_reached",
  "checkpoint_reached",
  "checkpoint_seen",
  "checkpoint_words",
  "checkpoint_sentences",
  "sentence_exposed",
  "pedagogy_judgment",
  "curation_decision",
  "sentence_practice",
  "grammar_point_met",
  "grammar_point_learned",
  "guided_checked_card_completed",
]);

/** Event types that may carry admin fast-forward provenance (see events.ts).
 *  `attempt` is deliberately excluded — its exact key allowlist would reject
 *  the field, and attempts never feed FSRS replay anyway. */
const OFFSET_BEARING_TYPES = new Set<WireEvent["type"]>([
  "review",
  "mark_known",
  "mark_unknown",
]);
const MAX_CLOCK_OFFSET_DAYS = 365;

/** Every per-event rejection this validator and `ingest_events` raise is
 *  formatted `event <index>: <reason>`. Both push transports parse it to park
 *  exactly the offending event instead of failing the whole batch. */
const EVENT_REJECTION_RE = /event (\d+): (.+)$/;

export interface EventRejection {
  /** Zero-based index within the rejected batch, or null when unparseable. */
  index: number | null;
  reason: string;
}

export function parseEventRejection(message: string): EventRejection | null {
  const match = EVENT_REJECTION_RE.exec(message.trim());
  if (!match) return null;
  const index = Number(match[1]);
  return {
    index: Number.isSafeInteger(index) && index >= 0 ? index : null,
    reason: `event ${match[1]}: ${match[2]}`,
  };
}

export interface ValidatedSyncBody {
  device: string;
  events: WireEvent[];
}

export type SyncValidationResult =
  | { ok: true; body: ValidatedSyncBody }
  | { ok: false; error: string };

function byteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

const ATTEMPT_EVENT_KEYS = new Set(["id", "device", "ts", "type", "concept", "lang", "payload"]);
const LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/;
const GRAMMAR_COMPLETION_KEYS = new Set([
  "id",
  "device",
  "ts",
  "type",
  "lang",
  "lesson_id",
]);
const GRAMMAR_LESSON_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GRAMMAR_REPORT_KEYS = new Set([
  "lesson_id",
  "exercise_index",
  "exercise_type",
  "sentence",
]);
const GRAMMAR_REPORT_TYPES = new Set(["J2", "C1", "C3"]);

/** Report a problem (beta kit item 8): shape of the optional report keys.
 *  Codes and screens are checked for shape only, so a newer build's codes
 *  still sync to an older one. */
const REPORT_TEXT_KEYS: ReadonlyArray<readonly [string, number]> = [
  ["screen", 40], ["build", 40], ["route", 200], ["viewport", 20], ["ua", 200],
  ["sentence_id", 160], ["sentence_revision_id", 160], ["occurrence_id", 160],
  ["document_id", 160], ["section_id", 160],
];
function isValidReportDetails(event: Record<string, unknown>): boolean {
  for (const [key, max] of REPORT_TEXT_KEYS) {
    const value = event[key];
    if (value !== undefined && (typeof value !== "string" || value.length > max)) return false;
  }
  if (event.remove !== undefined && event.remove !== true) return false;
  const reasons = event.reasons;
  return reasons === undefined || (
    Array.isArray(reasons) && reasons.length <= 10 &&
    reasons.every((code) => typeof code === "string" && /^[a-z_]+\.[a-z_]+$/.test(code))
  );
}

function isValidGrammarReport(event: Record<string, unknown>): boolean {
  const grammar = event.grammar;
  const card = event.card;
  if (
    typeof grammar !== "object" ||
    grammar === null ||
    Array.isArray(grammar) ||
    typeof card !== "object" ||
    card === null ||
    Array.isArray(card)
  ) {
    return false;
  }
  const context = grammar as Record<string, unknown>;
  const renderedCard = card as Record<string, unknown>;
  return (
    Object.keys(context).every((key) => GRAMMAR_REPORT_KEYS.has(key)) &&
    Object.keys(context).length === GRAMMAR_REPORT_KEYS.size &&
    typeof context.lesson_id === "string" &&
    context.lesson_id.length <= 256 &&
    GRAMMAR_LESSON_ID_RE.test(context.lesson_id) &&
    typeof context.exercise_index === "number" &&
    Number.isSafeInteger(context.exercise_index) &&
    context.exercise_index >= 0 &&
    context.exercise_index <= 10_000 &&
    typeof context.exercise_type === "string" &&
    GRAMMAR_REPORT_TYPES.has(context.exercise_type) &&
    typeof context.sentence === "string" &&
    context.sentence.trim() !== "" &&
    byteLength(context.sentence) <= MAX_SYNC_REPORT_NOTE_BYTES &&
    event.kind === "other" &&
    typeof event.note === "string" &&
    event.note.trim() !== "" &&
    event.concept === `grammar:${context.lesson_id}:${context.exercise_index}` &&
    Object.keys(renderedCard).every((key) => key === "target" || key === "syns") &&
    renderedCard.target === context.sentence &&
    Array.isArray(renderedCard.syns) &&
    renderedCard.syns.length === 0
  );
}

function isValidGrammarCompletion(event: Record<string, unknown>): boolean {
  return (
    Object.keys(event).every((key) => GRAMMAR_COMPLETION_KEYS.has(key)) &&
    typeof event.lang === "string" &&
    event.lang.length <= 32 &&
    LANGUAGE_RE.test(event.lang) &&
    typeof event.lesson_id === "string" &&
    event.lesson_id.length <= 256 &&
    GRAMMAR_LESSON_ID_RE.test(event.lesson_id)
  );
}

const SENTENCE_EXPOSED_KEYS = new Set([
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
]);
const SENTENCE_EXPOSURE_SOURCES = new Set([
  "lesson_example",
  "lesson_check",
  "grammar_drill",
  "concept_review",
  "cloze",
]);
const SENTENCE_ID_RE = /^sen[t]_[A-Za-z0-9._:-]+$/;
const SENTENCE_REVISION_RE = /^srev_[A-Za-z0-9._:-]+$/;

function stringArrayWithin(value: unknown, maxItems: number, maxBytes: number): boolean {
  return (
    Array.isArray(value) &&
    value.length <= maxItems &&
    value.every((item) => typeof item === "string" && byteLength(item) <= maxBytes)
  );
}

function isValidSentenceExposed(event: Record<string, unknown>): boolean {
  return (
    Object.keys(event).every((key) => SENTENCE_EXPOSED_KEYS.has(key)) &&
    typeof event.lang === "string" &&
    event.lang.length <= 32 &&
    LANGUAGE_RE.test(event.lang) &&
    typeof event.session_id === "string" &&
    event.session_id.length > 0 &&
    byteLength(event.session_id) <= 128 &&
    typeof event.presentation_id === "string" &&
    event.presentation_id.length > 0 &&
    byteLength(event.presentation_id) <= 128 &&
    typeof event.sentence_id === "string" &&
    SENTENCE_ID_RE.test(event.sentence_id) &&
    typeof event.sentence_revision_id === "string" &&
    SENTENCE_REVISION_RE.test(event.sentence_revision_id) &&
    typeof event.novelty_key === "string" &&
    /^[a-f0-9]{64}$/.test(event.novelty_key) &&
    typeof event.source_mode === "string" &&
    SENTENCE_EXPOSURE_SOURCES.has(event.source_mode) &&
    (event.concept_ids === undefined || stringArrayWithin(event.concept_ids, 16, 128)) &&
    (event.facet_ids === undefined || stringArrayWithin(event.facet_ids, 32, 64)) &&
    typeof event.exposed_at === "string" &&
    ISO_UTC_RE.test(event.exposed_at)
  );
}

const GRAMMAR_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GRAMMAR_CONCEPT_RE = /^[a-z]{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EXERCISE_INSTANCE_RE = /^gex_[a-f0-9]{16}$/;
const GRAMMAR_RATINGS = new Set(["Again", "Hard", "Good", "Easy"]);
const GRAMMAR_ANSWER_MODES = new Set([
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

const GRAMMAR_STEP_KEYS = new Set([
  "id", "device", "ts", "type", "lang", "session_id", "lesson_id", "lesson_revision",
  "concept_id", "step_id", "step_index", "facet_ids", "example_sentence_ids", "completed_at",
]);
const GRAMMAR_ATTEMPT_KEYS = new Set([
  "id", "device", "ts", "type", "lang", "session_id", "presentation_id",
  "exercise_instance_id", "sentence_id", "sentence_revision_id", "concept_ids",
  "facet_ids", "answer_mode", "outcome", "first_attempt", "assisted",
  "explanation_opened", "hint_level", "retry_count", "response_ms", "attempted_at",
]);
const GRAMMAR_LESSON_KEYS = new Set([
  "id", "device", "ts", "type", "lang", "session_id", "lesson_id", "lesson_revision",
  "primary_concept_id", "covered_facets", "completed_at", "coverage_transition_id",
  "base_concept_state_revision",
]);
const PATHWAY_UNLOCK_KEYS = new Set([
  "id", "device", "ts", "type", "lang", "pathway_id", "source", "content_version",
  "frontier_index", "frontier_p", "threshold_p", "release_index", "batch_id",
]);
const PATHWAY_REVEAL_SEEN_KEYS = new Set(["id", "device", "ts", "type", "lang", "pathway_id"]);
const PATHWAY_ID_RE = /^[a-z][a-z0-9_]{0,63}$/;
const nullableNumber = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value));
const indexNumber = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100000;

function isPathwayUnlock(event: Record<string, unknown>): boolean {
  return (
    Object.keys(event).every((key) => PATHWAY_UNLOCK_KEYS.has(key)) &&
    typeof event.lang === "string" && event.lang.length > 0 && event.lang.length <= 32 &&
    typeof event.pathway_id === "string" && PATHWAY_ID_RE.test(event.pathway_id) &&
    (event.source === "frontier" || event.source === "rollout") &&
    typeof event.content_version === "string" && event.content_version.length > 0 && event.content_version.length <= 64 &&
    indexNumber(event.frontier_index) && indexNumber(event.release_index) &&
    nullableNumber(event.frontier_p) && nullableNumber(event.threshold_p) &&
    (event.batch_id === undefined || (typeof event.batch_id === "string" && ULID_RE.test(event.batch_id)))
  );
}

function isPathwayRevealSeen(event: Record<string, unknown>): boolean {
  return (
    Object.keys(event).every((key) => PATHWAY_REVEAL_SEEN_KEYS.has(key)) &&
    typeof event.lang === "string" && event.lang.length > 0 && event.lang.length <= 32 &&
    typeof event.pathway_id === "string" && PATHWAY_ID_RE.test(event.pathway_id)
  );
}

// A lesson event carries only the lesson id in its payload.
const LESSON_REACHED_KEYS = new Set(["id", "device", "ts", "type", "lang", "payload"]);

function isLessonReached(event: Record<string, unknown>): boolean {
  const payload = event.payload;
  if (
    !Object.keys(event).every((key) => LESSON_REACHED_KEYS.has(key)) ||
    typeof event.lang !== "string" || event.lang.length === 0 || event.lang.length > 32 ||
    typeof payload !== "object" || payload === null || Array.isArray(payload)
  ) {
    return false;
  }
  const body = payload as Record<string, unknown>;
  return (
    Object.keys(body).every((key) => key === "lesson_id") &&
    typeof body.lesson_id === "string" &&
    body.lesson_id.length > 0 &&
    body.lesson_id.length <= 64
  );
}

// The payload contains the practice result and an optional mode.
const SENTENCE_PRACTICE_KEYS = new Set(["id", "device", "ts", "type", "lang", "payload"]);

function isSentencePractice(event: Record<string, unknown>): boolean {
  const payload = event.payload;
  if (
    !Object.keys(event).every((key) => SENTENCE_PRACTICE_KEYS.has(key)) ||
    typeof event.lang !== "string" || event.lang.length === 0 || Array.from(event.lang).length > 32 ||
    typeof payload !== "object" || payload === null || Array.isArray(payload)
  ) {
    return false;
  }
  const body = payload as Record<string, unknown>;
  return (
    Object.keys(body).every((key) => key === "result" || key === "mode") &&
    (body.result === "served" || body.result === "none_open" || body.result === "all_done") &&
    (!("mode" in body) || body.mode === "review" || body.mode === "learn")
  );
}

// Each completed grammar card record must have exactly the listed keys.
const GRAMMAR_CARD_KEYS: ReadonlyMap<unknown, readonly string[]> = new Map([
  ["grammar_point_met", ["id", "device", "ts", "type", "lang", "point_id", "met_at"]],
  ["grammar_point_learned", ["id", "device", "ts", "type", "lang", "point_id", "via", "learned_at"]],
  ["guided_checked_card_completed", ["id", "device", "ts", "type", "lang", "evidence_key",
    "evidence_version", "lesson_ordinal", "node_index", "card_id"]],
]);
const CHECK_EVIDENCE_KEY_RE = /^[A-Z]{2}[0-9]{2,3}[a-z]?\.L[0-9]{1,2}$/;
const CHECK_CARD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function isGrammarRecord(event: Record<string, unknown>): boolean {
  const keys = GRAMMAR_CARD_KEYS.get(event.type);
  const matches = (value: unknown, form: RegExp) => typeof value === "string" && form.test(value);
  if (
    !keys || Object.keys(event).length !== keys.length || !keys.every((key) => Object.hasOwn(event, key)) ||
    !matches(event.lang, LANGUAGE_RE) || (event.lang as string).length > 32
  ) {
    return false;
  }
  if (event.type === "guided_checked_card_completed") {
    return (
      matches(event.evidence_key, CHECK_EVIDENCE_KEY_RE) &&
      event.evidence_version === 1 &&
      intBetween(event.lesson_ordinal, 1, 100_000) &&
      intBetween(event.node_index, 0, 100_000) &&
      matches(event.card_id, CHECK_CARD_ID_RE)
    );
  }
  if (!matches(event.point_id, GRAMMAR_SLUG_RE) || (event.point_id as string).length > 128) return false;
  return event.type === "grammar_point_met"
    ? matches(event.met_at, ISO_UTC_RE)
    : event.via === "guided" && matches(event.learned_at, ISO_UTC_RE);
}

// Lake checkpoint records.
const CHECKPOINT_REACHED_KEYS = new Set([
  "id", "device", "ts", "type", "lang", "lake_key", "lake_index", "at", "n", "schedule_id",
  "content_version", "reset_epoch", "unlocks", "words", "words_total", "words_parts", "snapshot",
  "sentences_new", "sentences_new_count", "grammar_new", "reader_new", "batch_id",
]);
const CHECKPOINT_SEEN_KEYS = new Set(["id", "device", "ts", "type", "lang", "lake_key"]);
const CHECKPOINT_WORDS_KEYS = new Set(["id", "device", "ts", "type", "lang", "lake_key", "reached_id", "part", "words"]);
const CHECKPOINT_SENTENCES_KEYS = new Set([
  "id", "device", "ts", "type", "lang", "lake_key", "reached_id", "release", "ordinal_watermark", "count", "ids", "deferred",
]);
const SENTENCE_RELEASE_RE = /^[0-9a-f]{64}$/;
const LAKE_EPOCH = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z`;
const LAKE_EPOCH_RE = new RegExp(`^${LAKE_EPOCH}$`);
/** `${lang}|${reset_epoch}|${schedule_id}|${lake_index}` */
const LAKE_KEY_RE = new RegExp(String.raw`^([a-z]{2,3})\|(${LAKE_EPOCH})\|([0-9a-f]{16})\|([1-9]\d{0,3})$`);
const LAKE_UNLOCK_RE = /^(?:feature:(?:grammar|sentences|reader)|pathway:[a-z][a-z0-9_]{0,63})$/;
const CARD_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const READER_SECTION_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const intBetween = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const stringsMatching = (value: unknown, re: RegExp, max: number) =>
  Array.isArray(value) && value.length <= max && value.every((item) => typeof item === "string" && re.test(item));

/** The lake key's parts, when it is well formed and names this language. */
function lakeKeyParts(event: Record<string, unknown>): RegExpExecArray | null {
  if (typeof event.lake_key !== "string" || typeof event.lang !== "string") return null;
  const parts = LAKE_KEY_RE.exec(event.lake_key);
  return parts && parts[1] === event.lang ? parts : null;
}

function isCheckpointReached(event: Record<string, unknown>): boolean {
  const parts = lakeKeyParts(event);
  const snapshot = event.snapshot as Record<string, unknown> | null | undefined;
  return (
    Object.keys(event).every((key) => CHECKPOINT_REACHED_KEYS.has(key)) &&
    parts !== null &&
    // The key names this lake: its epoch, schedule and index.
    parts[2] === event.reset_epoch && parts[3] === event.schedule_id && parts[4] === String(event.lake_index) &&
    typeof event.reset_epoch === "string" && LAKE_EPOCH_RE.test(event.reset_epoch) &&
    intBetween(event.lake_index, 1, 9999) &&
    intBetween(event.at, 1, 100000) &&
    intBetween(event.n, event.at, 100000) &&
    typeof event.content_version === "string" && event.content_version.length > 0 && event.content_version.length <= 64 &&
    stringsMatching(event.unlocks, LAKE_UNLOCK_RE, 20) &&
    stringsMatching(event.words, CARD_ID_RE, 2000) &&
    intBetween(event.words_total, 0, 1_000_000) &&
    (event.words_parts === undefined || intBetween(event.words_parts, 1, 100)) &&
    !!snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) &&
    Object.keys(snapshot).every((key) => key === "learned_digest" || key === "sentence_release") &&
    typeof snapshot.learned_digest === "string" && snapshot.learned_digest.length > 0 && snapshot.learned_digest.length <= 128 &&
    (snapshot.sentence_release === undefined ||
      (typeof snapshot.sentence_release === "string" && snapshot.sentence_release.length > 0 && snapshot.sentence_release.length <= 128)) &&
    stringsMatching(event.sentences_new, SENTENCE_ID_RE, 50) &&
    (event.sentences_new_count === undefined || intBetween(event.sentences_new_count, 0, 1_000_000)) &&
    stringsMatching(event.grammar_new, GRAMMAR_CONCEPT_RE, 200) &&
    stringsMatching(event.reader_new, READER_SECTION_RE, 200) &&
    (event.batch_id === undefined || (typeof event.batch_id === "string" && ULID_RE.test(event.batch_id)))
  );
}

function isCheckpointSeen(event: Record<string, unknown>): boolean {
  return Object.keys(event).every((key) => CHECKPOINT_SEEN_KEYS.has(key)) && lakeKeyParts(event) !== null;
}

function isCheckpointWords(event: Record<string, unknown>): boolean {
  return (
    Object.keys(event).every((key) => CHECKPOINT_WORDS_KEYS.has(key)) &&
    lakeKeyParts(event) !== null &&
    typeof event.reached_id === "string" && ULID_RE.test(event.reached_id) &&
    intBetween(event.part, 1, 100) &&
    Array.isArray(event.words) && event.words.length > 0 &&
    stringsMatching(event.words, CARD_ID_RE, 2000)
  );
}

/** A lake's sentence reward (r2.6 §3.1). Deferred: no release, no watermark,
 *  nothing counted. Otherwise: the release root, its watermark, the count and
 *  at most 50 ids, never more ids than the count. */
function isCheckpointSentences(event: Record<string, unknown>): boolean {
  if (
    !Object.keys(event).every((key) => CHECKPOINT_SENTENCES_KEYS.has(key)) ||
    lakeKeyParts(event) === null ||
    typeof event.reached_id !== "string" || !ULID_RE.test(event.reached_id) ||
    typeof event.deferred !== "boolean" ||
    !stringsMatching(event.ids, SENTENCE_ID_RE, 50)
  ) return false;
  if (event.deferred) {
    return event.release === null && event.ordinal_watermark === null && event.count === 0 && (event.ids as string[]).length === 0;
  }
  return (
    typeof event.release === "string" && SENTENCE_RELEASE_RE.test(event.release) &&
    intBetween(event.ordinal_watermark, 0, 100_000_000) &&
    intBetween(event.count, (event.ids as string[]).length, 1_000_000) &&
    new Set(event.ids as string[]).size === (event.ids as string[]).length
  );
}

const GRAMMAR_RECORD_KEYS = new Set([
  "id", "device", "ts", "type", "lang", "session_id", "record_id", "curriculum_id",
  "exercised_facets", "exercise_instance_ids", "completed_at",
]);
const GRAMMAR_REVIEW_KEYS = new Set([
  "id", "device", "ts", "type", "lang", "concept_id", "source", "transition_id",
  "base_concept_state_revision", "scheduler_version", "policy_id", "session_id",
  "batch_id", "attempt_ids", "derived_rating", "learner_rating", "applied_rating",
  "rating_source", "override", "item_count", "correct_first_attempt_count",
  "assisted_count", "facets_covered", "production_met", "completed_at", "action",
  "rating", "action_at", "interval_days", "target_due", "action_session_id",
  "initial_stability", "initial_difficulty", "initialization_source",
]);

function slugArray(value: unknown, pattern: RegExp, maxItems: number): boolean {
  return (
    Array.isArray(value) &&
    value.length <= maxItems &&
    value.every((item) => typeof item === "string" && pattern.test(item))
  );
}

function isGrammarStepCompleted(event: Record<string, unknown>): boolean {
  return (
    Object.keys(event).every((key) => GRAMMAR_STEP_KEYS.has(key)) &&
    typeof event.session_id === "string" &&
    event.session_id.length > 0 &&
    typeof event.lesson_id === "string" &&
    GRAMMAR_SLUG_RE.test(event.lesson_id) &&
    typeof event.lesson_revision === "string" &&
    event.lesson_revision.length > 0 &&
    event.lesson_revision.length <= 64 &&
    typeof event.concept_id === "string" &&
    GRAMMAR_CONCEPT_RE.test(event.concept_id) &&
    typeof event.step_id === "string" &&
    GRAMMAR_SLUG_RE.test(event.step_id) &&
    Number.isInteger(event.step_index) &&
    (event.step_index as number) >= 0 &&
    (event.step_index as number) <= 17 &&
    slugArray(event.facet_ids, GRAMMAR_SLUG_RE, 16) &&
    slugArray(event.example_sentence_ids, GRAMMAR_SENTENCE_ID_RE, 32) &&
    typeof event.completed_at === "string" &&
    ISO_UTC_RE.test(event.completed_at)
  );
}

function isGrammarAttempt(event: Record<string, unknown>): boolean {
  return (
    Object.keys(event).every((key) => GRAMMAR_ATTEMPT_KEYS.has(key)) &&
    typeof event.session_id === "string" &&
    event.session_id.length > 0 &&
    typeof event.presentation_id === "string" &&
    event.presentation_id.length > 0 &&
    typeof event.exercise_instance_id === "string" &&
    EXERCISE_INSTANCE_RE.test(event.exercise_instance_id) &&
    typeof event.sentence_id === "string" &&
    GRAMMAR_SENTENCE_ID_RE.test(event.sentence_id) &&
    typeof event.sentence_revision_id === "string" &&
    SENTENCE_REVISION_RE.test(event.sentence_revision_id) &&
    slugArray(event.concept_ids, GRAMMAR_CONCEPT_RE, 16) &&
    Array.isArray(event.concept_ids) &&
    event.concept_ids.length > 0 &&
    slugArray(event.facet_ids, GRAMMAR_SLUG_RE, 32) &&
    typeof event.answer_mode === "string" &&
    GRAMMAR_ANSWER_MODES.has(event.answer_mode) &&
    (event.outcome === "correct" || event.outcome === "incorrect" || event.outcome === "revealed") &&
    typeof event.first_attempt === "boolean" &&
    typeof event.assisted === "boolean" &&
    typeof event.explanation_opened === "boolean" &&
    (event.hint_level === undefined ||
      (Number.isInteger(event.hint_level) && (event.hint_level as number) >= 0 && (event.hint_level as number) <= 8)) &&
    Number.isInteger(event.retry_count) &&
    (event.retry_count as number) >= 0 &&
    (event.retry_count as number) <= 10 &&
    Number.isInteger(event.response_ms) &&
    (event.response_ms as number) >= 0 &&
    (event.response_ms as number) <= 600_000 &&
    typeof event.attempted_at === "string" &&
    ISO_UTC_RE.test(event.attempted_at)
  );
}

function isGrammarLessonCompletedV2(event: Record<string, unknown>): boolean {
  return (
    Object.keys(event).every((key) => GRAMMAR_LESSON_KEYS.has(key)) &&
    typeof event.session_id === "string" &&
    event.session_id.length > 0 &&
    typeof event.lesson_id === "string" &&
    GRAMMAR_SLUG_RE.test(event.lesson_id) &&
    typeof event.lesson_revision === "string" &&
    event.lesson_revision.length > 0 &&
    event.lesson_revision.length <= 64 &&
    typeof event.primary_concept_id === "string" &&
    GRAMMAR_CONCEPT_RE.test(event.primary_concept_id) &&
    slugArray(event.covered_facets, GRAMMAR_SLUG_RE, 16) &&
    Array.isArray(event.covered_facets) &&
    event.covered_facets.length > 0 &&
    typeof event.completed_at === "string" &&
    ISO_UTC_RE.test(event.completed_at) &&
    typeof event.coverage_transition_id === "string" &&
    event.coverage_transition_id.length >= 8 &&
    event.coverage_transition_id.length <= 128 &&
    Number.isInteger(event.base_concept_state_revision) &&
    (event.base_concept_state_revision as number) >= 0
  );
}

function isGrammarRecordCompleted(event: Record<string, unknown>): boolean {
  return (
    Object.keys(event).every((key) => GRAMMAR_RECORD_KEYS.has(key)) &&
    typeof event.session_id === "string" &&
    event.session_id.length > 0 &&
    event.session_id.length <= 128 &&
    typeof event.record_id === "string" &&
    /^cr-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(event.record_id) &&
    typeof event.curriculum_id === "string" &&
    event.curriculum_id.length > 0 &&
    event.curriculum_id.length <= 64 &&
    slugArray(event.exercised_facets, GRAMMAR_SLUG_RE, 16) &&
    Array.isArray(event.exercised_facets) &&
    event.exercised_facets.length > 0 &&
    Array.isArray(event.exercise_instance_ids) &&
    event.exercise_instance_ids.length <= 64 &&
    event.exercise_instance_ids.every((id) => typeof id === "string" && /^gex_[a-f0-9]{16}$/.test(id)) &&
    typeof event.completed_at === "string" &&
    ISO_UTC_RE.test(event.completed_at)
  );
}

function isGrammarReviewCompleted(event: Record<string, unknown>): boolean {
  if (!Object.keys(event).every((key) => GRAMMAR_REVIEW_KEYS.has(key))) return false;
  if (typeof event.concept_id !== "string" || !GRAMMAR_CONCEPT_RE.test(event.concept_id)) return false;
  if (
    typeof event.transition_id !== "string" ||
    event.transition_id.length < 8 ||
    event.transition_id.length > 128
  ) {
    return false;
  }
  if (!Number.isInteger(event.base_concept_state_revision) || (event.base_concept_state_revision as number) < 0) return false;
  if (typeof event.scheduler_version !== "string" || event.scheduler_version.length === 0) return false;
  if (typeof event.policy_id !== "string" || event.policy_id.length === 0) return false;
  if (event.source === "batch") {
    if (
      typeof event.batch_id !== "string" ||
      !Array.isArray(event.attempt_ids) ||
      event.derived_rating === undefined ||
      event.applied_rating === undefined ||
      event.rating_source === undefined ||
      typeof event.override !== "boolean" ||
      !Number.isInteger(event.item_count) ||
      typeof event.completed_at !== "string" ||
      !ISO_UTC_RE.test(event.completed_at)
    ) {
      return false;
    }
    const ratings = [event.derived_rating, event.applied_rating, event.learner_rating].filter(
      (value) => value !== undefined && value !== null
    );
    if (ratings.some((value) => typeof value !== "string" || !GRAMMAR_RATINGS.has(value))) return false;
    if (event.learner_rating !== null && event.learner_rating !== undefined && typeof event.learner_rating !== "string") return false;
    if (event.rating_source !== "derived" && event.rating_source !== "learner") return false;
    return true;
  }
  if (event.source === "learner_action") {
    if (
      event.action !== "review_much_later" ||
      event.rating !== "Manual" ||
      event.interval_days !== 180 ||
      typeof event.action_at !== "string" ||
      !ISO_UTC_RE.test(event.action_at) ||
      typeof event.target_due !== "string" ||
      !ISO_UTC_RE.test(event.target_due) ||
      typeof event.action_session_id !== "string" ||
      event.action_session_id.length === 0
    ) {
      return false;
    }
    if (
      event.initialization_source !== "existing_card" &&
      event.initialization_source !== "easy_preview"
    ) {
      return false;
    }
    return Date.parse(event.target_due) === Date.parse(event.action_at) + 180 * 86_400_000;
  }
  return false;
}

function isValidAttempt(event: Record<string, unknown>): boolean {
  if (Object.keys(event).some((key) => !ATTEMPT_EVENT_KEYS.has(key))) return false;
  if (
    typeof event.concept !== "string" ||
    event.concept.trim() === "" ||
    byteLength(event.concept) > 256
  ) {
    return false;
  }
  const payload = event.payload;
  if (!isValidAttemptPayload(payload)) return false;
  const isCloze = payload.context === "cloze";
  if (
    event.lang !== undefined &&
    (typeof event.lang !== "string" ||
      event.lang.length > 32 ||
      !LANGUAGE_RE.test(event.lang))
  ) {
    return false;
  }
  return !isCloze || event.lang !== undefined;
}

/** Validate one complete POST body before the route appends any JSONL lines.
 *  Event payloads remain opaque after these wire-envelope checks. */
export function validateSyncPayload(
  text: string,
  nowMs: number = Date.now()
): SyncValidationResult {
  if (byteLength(text) > MAX_SYNC_BODY_BYTES) {
    return { ok: false, error: "body too large" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "invalid json" };
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    typeof (parsed as Record<string, unknown>).device !== "string" ||
    !Array.isArray((parsed as Record<string, unknown>).events)
  ) {
    return { ok: false, error: "expected {device, events[]}" };
  }

  const candidate = parsed as { device: string; events: unknown[] };
  if (candidate.events.length > MAX_SYNC_EVENTS) {
    return { ok: false, error: `too many events (max ${MAX_SYNC_EVENTS})` };
  }

  for (let index = 0; index < candidate.events.length; index++) {
    const value = candidate.events[index];
    const prefix = `event ${index}: `;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { ok: false, error: `${prefix}expected object` };
    }

    if (byteLength(JSON.stringify(value)) > MAX_SYNC_EVENT_BYTES) {
      return { ok: false, error: `${prefix}event too large` };
    }

    const event = value as Record<string, unknown>;
    if (typeof event.id !== "string" || !ULID_RE.test(event.id)) {
      return { ok: false, error: `${prefix}invalid id` };
    }
    if (typeof event.type !== "string" || !EVENT_TYPES.has(event.type as WireEvent["type"])) {
      return { ok: false, error: `${prefix}unknown type` };
    }
    if (typeof event.ts !== "string" || !ISO_UTC_RE.test(event.ts)) {
      return { ok: false, error: `${prefix}invalid timestamp` };
    }
    const timestamp = Date.parse(event.ts);
    if (
      Number.isNaN(timestamp) ||
      timestamp < EARLIEST_EVENT_MS ||
      timestamp > nowMs + FUTURE_ALLOWANCE_MS
    ) {
      return { ok: false, error: `${prefix}timestamp out of range` };
    }
    if (event.device !== candidate.device) {
      return { ok: false, error: `${prefix}device mismatch` };
    }
    // Admin fast-forward provenance (see events.ts). Present only on the
    // scheduling event types, and only as a positive whole-day value inside
    // the supported range.
    if (event.clock_offset_days !== undefined) {
      if (
        typeof event.clock_offset_days !== "number" ||
        !Number.isInteger(event.clock_offset_days) ||
        event.clock_offset_days < 1 ||
        event.clock_offset_days > MAX_CLOCK_OFFSET_DAYS ||
        !OFFSET_BEARING_TYPES.has(event.type as WireEvent["type"])
      ) {
        return { ok: false, error: `${prefix}invalid clock offset` };
      }
    }
    if (event.type === "setting_changed" && (
      !(isSyncedSetting(event.payload) || isModeSetting(event.payload)) ||
      Object.keys(event).some((key) => !["id", "device", "ts", "type", "payload"].includes(key))
    )) {
      return { ok: false, error: `${prefix}invalid setting change` };
    }
    if (event.type === "progress_reset" && (
      Object.keys(event).some(key => !["id", "device", "ts", "type", "lang"].includes(key)) ||
      ("lang" in event && (typeof event.lang !== "string" || event.lang.length > 32 || !LANGUAGE_RE.test(event.lang)))
    )) return { ok: false, error: `${prefix}invalid progress reset` };
    if (event.type === "attempt" && !isValidAttempt(event)) {
      return { ok: false, error: `${prefix}invalid attempt` };
    }
    if (
      event.type === "grammar_lesson_completed" &&
      !isValidGrammarCompletion(event)
    ) {
      return { ok: false, error: `${prefix}invalid grammar completion` };
    }
    if (event.type === "grammar_step_completed" && !isGrammarStepCompleted(event)) {
      return { ok: false, error: `${prefix}invalid grammar step` };
    }
    if (event.type === "grammar_attempt" && !isGrammarAttempt(event)) {
      return { ok: false, error: `${prefix}invalid grammar attempt` };
    }
    if (event.type === "grammar_lesson_completed_v2" && !isGrammarLessonCompletedV2(event)) {
      return { ok: false, error: `${prefix}invalid grammar lesson completion` };
    }
    if (event.type === "grammar_concept_review_completed" && !isGrammarReviewCompleted(event)) {
      return { ok: false, error: `${prefix}invalid grammar review completion` };
    }
    if (event.type === "grammar_record_completed" && !isGrammarRecordCompleted(event)) {
      return { ok: false, error: `${prefix}invalid grammar record completion` };
    }
    if (event.type === "pathway_unlock" && !isPathwayUnlock(event)) {
      return { ok: false, error: `${prefix}invalid pathway unlock` };
    }
    if (event.type === "pathway_reveal_seen" && !isPathwayRevealSeen(event)) {
      return { ok: false, error: `${prefix}invalid pathway reveal` };
    }
    if (event.type === "lesson_reached" && !isLessonReached(event)) {
      return { ok: false, error: `${prefix}invalid lesson reached` };
    }
    if (event.type === "sentence_practice" && !isSentencePractice(event)) {
      return { ok: false, error: `${prefix}invalid sentence practice` };
    }
    if (GRAMMAR_CARD_KEYS.has(event.type) && !isGrammarRecord(event)) {
      return { ok: false, error: `${prefix}invalid grammar record` };
    }
    if (event.type === "checkpoint_reached" && !isCheckpointReached(event)) {
      return { ok: false, error: `${prefix}invalid checkpoint` };
    }
    if (event.type === "checkpoint_seen" && !isCheckpointSeen(event)) {
      return { ok: false, error: `${prefix}invalid checkpoint` };
    }
    if (event.type === "checkpoint_words" && !isCheckpointWords(event)) {
      return { ok: false, error: `${prefix}invalid checkpoint` };
    }
    if (event.type === "checkpoint_sentences" && !isCheckpointSentences(event)) {
      return { ok: false, error: `${prefix}invalid checkpoint` };
    }
    if (event.type === "sentence_exposed" && !isValidSentenceExposed(event)) {
      return { ok: false, error: `${prefix}invalid sentence exposure` };
    }
    if (event.type === "set_personal_adjustment") {
      const payload = event.payload;
      if (
        typeof payload !== "object" ||
        payload === null ||
        Array.isArray(payload) ||
        typeof (payload as Record<string, unknown>).lesson !== "string" ||
        (payload as Record<string, unknown>).lesson === "" ||
        !isPersonalAdjustment((payload as Record<string, unknown>).u) ||
        Object.keys(payload).some((key) => key !== "lesson" && key !== "u")
      ) {
        return { ok: false, error: `${prefix}invalid personal adjustment` };
      }
    }
    if (event.type === "report_error" && !isValidReportDetails(event)) {
      return { ok: false, error: `${prefix}invalid report details` };
    }
    if (event.type === "report_error" && event.note !== undefined) {
      if (typeof event.note !== "string") {
        return { ok: false, error: `${prefix}report_error note must be a string` };
      }
      if (byteLength(event.note) > MAX_SYNC_REPORT_NOTE_BYTES) {
        return { ok: false, error: `${prefix}report_error note too large` };
      }
    }
    if (
      event.type === "report_error" &&
      (event.grammar !== undefined ||
        (typeof event.concept === "string" && event.concept.startsWith("grammar:"))) &&
      !isValidGrammarReport(event)
    ) {
      return { ok: false, error: `${prefix}invalid grammar report` };
    }
  }

  return { ok: true, body: candidate as ValidatedSyncBody };
}
