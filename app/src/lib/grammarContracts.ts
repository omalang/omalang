/**
 * Shared grammar contracts.
 *
 * Card ids only, never notion ids, for word links. Grammar concept ids are
 * language-scoped and stay separate from card ids. Card FSRS is untouched:
 * this module declares concept state, gates and the event shapes only.
 */

export const GRAMMAR_CONTRACT_VERSION = "grammar-contracts-v1";
export const GRAMMAR_EVENT_SCHEMA_VERSION = 1;
export const GRAMMAR_SCHEDULER_POLICY_ID = "grammar-fsrs-v1";
export const GRAMMAR_SCHEDULER_VERSION = "ts-fsrs-5.4.1";

export const GRAMMAR_DAY_MS = 86_400_000;
export const REVIEW_MUCH_LATER_INTERVAL_DAYS = 180;
export const GRAMMAR_DESIRED_RETENTION = 0.9;
export const GRAMMAR_MAX_INTERVAL_DAYS = 36_500;

export const TARGET_POOL_SIZE = 36;
export const HEALTHY_POOL_MIN = 60;
export const LIMITED_POOL_MIN = 6;
export const DEFAULT_REVIEW_BATCH_SIZE = 6;
export const MINIMUM_SCHEDULABLE_BATCH = 4;

export const GRAMMAR_LANGUAGES = ["da", "de", "ee", "es", "fi", "fr", "it", "no", "pt", "ru", "sv", "uk"] as const;

const CARD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const NOTION_ID_RE = /^notion_[A-Za-z0-9._:-]+$/;
const CONCEPT_ID_RE = /^[a-z]{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FACET_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LESSON_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EXERCISE_INSTANCE_RE = /^gex_[a-f0-9]{16}$/;
// Exposure history has a narrower contract than grammar checks.
export const GRAMMAR_SENTENCE_ID_RE = new RegExp(`^(?:sen[t]_[A-Za-z0-9._:-]+|(?:${GRAMMAR_LANGUAGES.join("|")})-gram-[0-9a-f]{12})$`);
const EXPOSURE_SENTENCE_ID_RE = /^(?:sen[t]_[A-Za-z0-9._:-]+|fi-gram-[0-9a-f]{12})$/;
const SENTENCE_REVISION_RE = /^srev_[A-Za-z0-9._:-]+$/;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export const GRAMMAR_EVENT_TYPES = [
  "grammar_step_completed",
  "grammar_attempt",
  "grammar_lesson_completed_v2",
  "grammar_concept_review_completed",
  "sentence_exposed",
] as const;
export type GrammarEventType = (typeof GRAMMAR_EVENT_TYPES)[number];

export const GRAMMAR_RATINGS = ["Again", "Hard", "Good", "Easy"] as const;
export type GrammarRating = (typeof GRAMMAR_RATINGS)[number];

export const EXERCISE_CAPABILITIES = [
  "typed_blank",
  "choice_blank",
  "whole_sentence_mc",
  "meaning_discrimination",
  "form_identification",
  "ending_selection",
  "linked_blanks",
  "constrained_transformation",
  "word_order",
] as const;
export type ExerciseCapability = (typeof EXERCISE_CAPABILITIES)[number];

/**
 * The single source of truth for which exercises a language supports.
 * Word order is enabled exactly when this list contains `word_order`; there is
 * deliberately no parallel boolean map that could diverge from it.
 */
export const LANGUAGE_EXERCISE_CAPABILITIES: Record<string, readonly ExerciseCapability[]> = Object.fromEntries(
  GRAMMAR_LANGUAGES.map((language) => [
    language,
    EXERCISE_CAPABILITIES.filter((capability) => language === "sv" || capability !== "word_order"),
  ]),
);

export const LANGUAGE_ORDER_AGNOSTIC_TYPED: Record<string, boolean> = Object.fromEntries(
  GRAMMAR_LANGUAGES.map((language) => [language, language === "fi"]),
);

export function languageSupportsExercise(language: string, capability: ExerciseCapability): boolean {
  return (LANGUAGE_EXERCISE_CAPABILITIES[language] ?? []).includes(capability);
}

/**
 * Capabilities the learner answers by typing. When the typing preference is
 * off, each instance must be served through its non-typed equivalent instead
 * (never dropped). `word_order` and the choice families need no substitute.
 */
export const TYPED_INPUT_CAPABILITIES = [
  "typed_blank",
  "form_identification",
  "ending_selection",
  "linked_blanks",
  "constrained_transformation",
] as const;

const TYPED_INPUT_SET: ReadonlySet<string> = new Set(TYPED_INPUT_CAPABILITIES);

export function isTypedInputCapability(capability: ExerciseCapability): boolean {
  return TYPED_INPUT_SET.has(capability);
}

export function assertWordOrderLicensed(language: string): void {
  if (!languageSupportsExercise(language, "word_order")) {
    throw new Error(`${language} word-order exercises are prohibited`);
  }
}

export interface ConceptProgress {
  conceptId: string;
  /** Epoch ms of the deterministic coverage transition; null before coverage. */
  coveredAt: number | null;
  coverageEventId: string | null;
  coverageRevision: number;
  /** Serialized ts-fsrs card; null until the first real scheduling event. */
  fsrsCard: (Record<string, unknown> & { due?: number | string }) | null;
  conceptStateRevision: number;
  lastTransitionId: string | null;
}

export function initialConceptDue(coveredAt: number | null): number | null {
  return coveredAt === null ? null : coveredAt + GRAMMAR_DAY_MS;
}

export function conceptDue(progress: ConceptProgress): number | null {
  if (progress.fsrsCard) {
    const due = progress.fsrsCard.due;
    if (typeof due === "number") return due;
    if (typeof due === "string") return Date.parse(due);
    throw new Error("grammar fsrs card due must serialize as epoch ms or ISO UTC");
  }
  return initialConceptDue(progress.coveredAt);
}

export function isCovered(
  evidence: { lessonIds: readonly string[]; facets: readonly string[] },
  requiredLessons: number,
  requiredFacets: readonly string[]
): boolean {
  const distinct = new Set(evidence.lessonIds);
  if (distinct.size < requiredLessons) return false;
  return requiredFacets.every((facet) => evidence.facets.includes(facet));
}

export function poolPolicyStatus(
  testableCount: number,
  detectionSupported = true
): "healthy" | "limited" | "insufficient" | "unsupported" {
  if (!detectionSupported) return "unsupported";
  if (testableCount >= HEALTHY_POOL_MIN) return "healthy";
  if (testableCount >= LIMITED_POOL_MIN) return "limited";
  return "insufficient";
}

export type GateState = "eligible" | "ineligible" | "pending";

export const GATE_REASONS = [
  "accepted_publication_required",
  "rights_invalid",
  "words_not_fully_linked",
  "report_fingerprint_current",
  "grammar_prerequisite_unmet",
  "lesson_sequence_blocked",
  "required_card_membership_missing",
  "all_gates_passed",
] as const;
export type GateReason = (typeof GATE_REASONS)[number];

export interface GateResult {
  state: GateState;
  reason: GateReason;
}

export interface SentenceGateInput {
  accepted: boolean;
  rightsValid: boolean;
  allWordsLinked: boolean;
  reportsCurrent: boolean;
  prerequisitesMet?: boolean;
  sequenceAllowed?: boolean;
  paced?: boolean;
  /** Default off: grammar introduces its content without prior flashcards. */
  cardGateEnabled?: boolean;
  cardsPresent?: boolean;
  published?: boolean;
}

export function sentenceGate(input: SentenceGateInput): GateResult {
  if (!(input.published ?? true) || !input.accepted) {
    return { state: "ineligible", reason: "accepted_publication_required" };
  }
  if (!input.rightsValid) return { state: "ineligible", reason: "rights_invalid" };
  if (!input.allWordsLinked) return { state: "ineligible", reason: "words_not_fully_linked" };
  if (!input.reportsCurrent) return { state: "ineligible", reason: "report_fingerprint_current" };
  if (input.paced && !(input.prerequisitesMet ?? true)) {
    return { state: "pending", reason: "grammar_prerequisite_unmet" };
  }
  if (input.paced && !(input.sequenceAllowed ?? true)) {
    return { state: "pending", reason: "lesson_sequence_blocked" };
  }
  if (input.cardGateEnabled && !(input.cardsPresent ?? true)) {
    return { state: "ineligible", reason: "required_card_membership_missing" };
  }
  return { state: "eligible", reason: "all_gates_passed" };
}

export function requireCardId(value: string, label = "card id"): string {
  if (!CARD_ID_RE.test(value)) throw new Error(`${label} must be a card realization id string`);
  if (NOTION_ID_RE.test(value)) throw new Error(`${label} must not be a notion id`);
  return value;
}

export function isValidCardId(value: string): boolean {
  return CARD_ID_RE.test(value) && !NOTION_ID_RE.test(value);
}

export function validateWordLinks(
  links: Record<number, string>,
  cardIds: ReadonlySet<string>
): void {
  for (const [token, card] of Object.entries(links)) {
    requireCardId(card, `link for token ${token}`);
    if (!cardIds.has(card)) throw new Error(`link ${card} is not a current course card`);
  }
}

function pushMissing(errors: string[], event: Record<string, unknown>, keys: readonly string[]): void {
  for (const key of keys) {
    if (!(key in event)) errors.push(`${key}: required`);
  }
}

function checkString(errors: string[], event: Record<string, unknown>, key: string, pattern?: RegExp, max?: number): void {
  const value = event[key];
  if (value === undefined) return;
  if (typeof value !== "string" || value.length === 0) {
    errors.push(`${key}: must be a nonempty string`);
    return;
  }
  if (pattern && !pattern.test(value)) errors.push(`${key}: invalid format`);
  if (max !== undefined && value.length > max) errors.push(`${key}: too long`);
}

function checkEnum(errors: string[], event: Record<string, unknown>, key: string, values: readonly string[]): void {
  const value = event[key];
  if (value === undefined) return;
  if (typeof value !== "string" || !values.includes(value)) errors.push(`${key}: invalid value`);
}

function checkStringArray(errors: string[], event: Record<string, unknown>, key: string, min = 0): void {
  const value = event[key];
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length < min || value.some((item) => typeof item !== "string")) {
    errors.push(`${key}: must be an array of strings`);
  }
}

function checkEnvelope(errors: string[], event: Record<string, unknown>): void {
  pushMissing(errors, event, ["id", "device", "ts", "type", "lang", "schema_version"]);
  checkString(errors, event, "id", ULID_RE);
  checkString(errors, event, "device", undefined, 128);
  checkString(errors, event, "ts", ISO_UTC_RE);
  checkString(errors, event, "lang", /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/);
  if (event.schema_version !== GRAMMAR_EVENT_SCHEMA_VERSION) {
    errors.push("schema_version: must be 1");
  }
  if (typeof event.type !== "string" || !GRAMMAR_EVENT_TYPES.includes(event.type as GrammarEventType)) {
    errors.push("type: unknown grammar event type");
  }
}

export function validateGrammarEvent(event: unknown): string[] {
  if (typeof event !== "object" || event === null || Array.isArray(event)) {
    return ["<root>: event must be an object"];
  }
  const value = event as Record<string, unknown>;
  const errors: string[] = [];
  checkEnvelope(errors, value);
  switch (value.type) {
    case "grammar_step_completed": {
      pushMissing(errors, value, [
        "session_id", "lesson_id", "lesson_revision", "concept_id", "step_id",
        "step_index", "facet_ids", "example_sentence_ids", "completed_at",
      ]);
      checkString(errors, value, "session_id", undefined, 128);
      checkString(errors, value, "lesson_id", LESSON_ID_RE);
      checkString(errors, value, "lesson_revision", undefined, 64);
      checkString(errors, value, "concept_id", CONCEPT_ID_RE);
      checkString(errors, value, "step_id", LESSON_ID_RE);
      checkString(errors, value, "completed_at", ISO_UTC_RE);
      checkStringArray(errors, value, "facet_ids");
      checkStringArray(errors, value, "example_sentence_ids");
      if (Array.isArray(value.example_sentence_ids) && value.example_sentence_ids.some(id =>
        typeof id !== "string" || !GRAMMAR_SENTENCE_ID_RE.test(id))) errors.push("example_sentence_ids: invalid format");
      if (typeof value.step_index !== "number" || !Number.isInteger(value.step_index) || value.step_index < 0 || value.step_index > 17) {
        errors.push("step_index: must be an integer 0-17");
      }
      break;
    }
    case "grammar_attempt": {
      pushMissing(errors, value, [
        "session_id", "presentation_id", "exercise_instance_id", "sentence_id",
        "sentence_revision_id", "concept_ids", "facet_ids", "answer_mode",
        "outcome", "first_attempt", "assisted", "explanation_opened",
        "retry_count", "response_ms", "attempted_at",
      ]);
      checkString(errors, value, "session_id", undefined, 128);
      checkString(errors, value, "presentation_id", undefined, 128);
      checkString(errors, value, "exercise_instance_id", EXERCISE_INSTANCE_RE);
      checkString(errors, value, "sentence_id", GRAMMAR_SENTENCE_ID_RE);
      checkString(errors, value, "sentence_revision_id", SENTENCE_REVISION_RE);
      checkStringArray(errors, value, "concept_ids", 1);
      checkStringArray(errors, value, "facet_ids");
      checkEnum(errors, value, "outcome", ["correct", "incorrect", "revealed"]);
      checkEnum(errors, value, "answer_mode", [
        "typed", "multiple_choice", "choice_blank", "meaning_discrimination",
        "form_identification", "ending_selection", "linked_blanks",
        "constrained_transformation", "word_order",
      ]);
      for (const key of ["first_attempt", "assisted", "explanation_opened"]) {
        if (typeof value[key] !== "boolean") errors.push(`${key}: must be a boolean`);
      }
      checkString(errors, value, "attempted_at", ISO_UTC_RE);
      if (typeof value.retry_count !== "number" || !Number.isInteger(value.retry_count) || value.retry_count < 0 || value.retry_count > 10) {
        errors.push("retry_count: must be an integer 0-10");
      }
      if (typeof value.response_ms !== "number" || !Number.isInteger(value.response_ms) || value.response_ms < 0 || value.response_ms > 600_000) {
        errors.push("response_ms: must be an integer 0-600000");
      }
      if (value.hint_level !== undefined && (typeof value.hint_level !== "number" || value.hint_level < 0 || value.hint_level > 8)) {
        errors.push("hint_level: must be an integer 0-8");
      }
      break;
    }
    case "grammar_lesson_completed_v2": {
      pushMissing(errors, value, [
        "session_id", "lesson_id", "lesson_revision", "primary_concept_id",
        "covered_facets", "completed_at", "coverage_transition_id",
        "base_concept_state_revision",
      ]);
      checkString(errors, value, "session_id", undefined, 128);
      checkString(errors, value, "lesson_id", LESSON_ID_RE);
      checkString(errors, value, "lesson_revision", undefined, 64);
      checkString(errors, value, "primary_concept_id", CONCEPT_ID_RE);
      checkStringArray(errors, value, "covered_facets", 1);
      checkString(errors, value, "completed_at", ISO_UTC_RE);
      checkString(errors, value, "coverage_transition_id", undefined, 128);
      if (typeof value.base_concept_state_revision !== "number" || value.base_concept_state_revision < 0) {
        errors.push("base_concept_state_revision: must be a nonnegative integer");
      }
      break;
    }
    case "grammar_concept_review_completed": {
      pushMissing(errors, value, [
        "concept_id", "source", "transition_id", "base_concept_state_revision",
        "scheduler_version", "policy_id",
      ]);
      checkString(errors, value, "concept_id", CONCEPT_ID_RE);
      checkString(errors, value, "transition_id", undefined, 128);
      checkString(errors, value, "scheduler_version");
      checkString(errors, value, "policy_id");
      if (typeof value.base_concept_state_revision !== "number" || value.base_concept_state_revision < 0) {
        errors.push("base_concept_state_revision: must be a nonnegative integer");
      }
      if (value.source === "batch") {
        pushMissing(errors, value, [
          "batch_id", "attempt_ids", "derived_rating", "learner_rating",
          "applied_rating", "rating_source", "override", "item_count",
          "correct_first_attempt_count", "assisted_count", "facets_covered",
          "production_met", "completed_at",
        ]);
        checkEnum(errors, value, "derived_rating", GRAMMAR_RATINGS);
        checkEnum(errors, value, "applied_rating", GRAMMAR_RATINGS);
        if (value.learner_rating !== null) checkEnum(errors, value, "learner_rating", GRAMMAR_RATINGS);
        checkEnum(errors, value, "rating_source", ["derived", "learner"]);
        if (typeof value.override !== "boolean") errors.push("override: must be a boolean");
        if (typeof value.item_count !== "number" || value.item_count < 1 || value.item_count > 64) {
          errors.push("item_count: must be 1-64");
        }
        checkString(errors, value, "completed_at", ISO_UTC_RE);
        checkStringArray(errors, value, "facets_covered");
        if (typeof value.production_met !== "boolean") errors.push("production_met: must be a boolean");
      } else if (value.source === "learner_action") {
        pushMissing(errors, value, [
          "action", "rating", "action_at", "interval_days", "target_due",
          "action_session_id", "initialization_source",
        ]);
        checkEnum(errors, value, "action", ["review_much_later"]);
        checkEnum(errors, value, "rating", ["Manual"]);
        checkEnum(errors, value, "initialization_source", ["existing_card", "easy_preview"]);
        checkString(errors, value, "action_at", ISO_UTC_RE);
        checkString(errors, value, "target_due", ISO_UTC_RE);
        checkString(errors, value, "action_session_id", undefined, 128);
        if (value.interval_days !== REVIEW_MUCH_LATER_INTERVAL_DAYS) {
          errors.push("interval_days: must be 180");
        } else if (
          typeof value.action_at === "string" &&
          typeof value.target_due === "string" &&
          Date.parse(value.target_due) !== Date.parse(value.action_at) + REVIEW_MUCH_LATER_INTERVAL_DAYS * GRAMMAR_DAY_MS
        ) {
          errors.push("target_due: must be action_at + 180 days");
        }
      } else {
        errors.push("source: must be batch or learner_action");
      }
      break;
    }
    case "sentence_exposed": {
      pushMissing(errors, value, [
        "session_id", "presentation_id", "sentence_id", "sentence_revision_id",
        "novelty_key", "source_mode", "exposed_at",
      ]);
      checkString(errors, value, "session_id", undefined, 128);
      checkString(errors, value, "presentation_id", undefined, 128);
      checkString(errors, value, "sentence_id", EXPOSURE_SENTENCE_ID_RE);
      checkString(errors, value, "sentence_revision_id", SENTENCE_REVISION_RE);
      checkString(errors, value, "novelty_key", SHA256_RE);
      checkEnum(errors, value, "source_mode", ["lesson_example", "lesson_check", "grammar_drill", "concept_review", "cloze"]);
      checkString(errors, value, "exposed_at", ISO_UTC_RE);
      checkStringArray(errors, value, "concept_ids");
      checkStringArray(errors, value, "facet_ids");
      break;
    }
  }
  return errors;
}

export function noveltyKey(displayText: string): Promise<string> {
  return sha256Hex(displayText.normalize("NFC"));
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function deriveBatchRating(input: {
  itemCount: number;
  correctFirstAttempt: number;
  requiredFacetsCovered: boolean;
  /** Every required facet the batch tested had an unassisted success. */
  requiredFacetUnassistedSuccess: boolean;
  anyAssistance: boolean;
  productionMet: boolean;
}): GrammarRating {
  if (input.itemCount < MINIMUM_SCHEDULABLE_BATCH) {
    throw new Error("batches smaller than four items are not schedulable");
  }
  const ratio = input.correctFirstAttempt / input.itemCount;
  if (ratio < 0.6 || !input.requiredFacetUnassistedSuccess) return "Again";
  if (ratio < 0.8 || input.anyAssistance) return "Hard";
  if (input.requiredFacetsCovered && input.productionMet) return "Easy";
  return "Good";
}

export function appliedRating(
  derived: GrammarRating,
  learner: GrammarRating | null
): { applied: GrammarRating; source: "derived" | "learner"; override: boolean } {
  if (learner !== null) {
    if (!GRAMMAR_RATINGS.includes(learner)) throw new Error("learner rating must be a grammar rating");
    return { applied: learner, source: "learner", override: learner !== derived };
  }
  return { applied: derived, source: "derived", override: false };
}
