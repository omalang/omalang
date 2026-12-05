import { createCheckpointStore, type CheckpointDatabase } from "./checkpointStore";
import type { CheckpointContext } from "./checkpointIdentity";
import { fitReportNote, type ReportScreen } from "./reportReasons";
import { sanitizeOutboundEvent } from "./reportPrivacy";
import type { FeedbackLook } from "./feedback";
import { PRODUCT } from "./product";
import { openDB, type IDBPDatabase } from "idb";
import { ulid } from "./ulid";
import { lakeEventsSyncEnabled } from "./nextBuild";
import { getStoredLanguage } from "./content";
import { DAY_MS, MAX_OFFSET_DAYS, getClockOffsetDays } from "./clock";
import { MAX_HINT_LEVEL } from "./clozeHint";
import {
  accountOwnedStorageKey,
  getActiveAccountId,
  ANONYMOUS_ACCOUNT_ID,
  eventDatabaseName,
  type LocalAccountId,
} from "./localNamespace";
import { localStore } from "./safeStorage";

/**
 * Append-only progress event log (see././docs/event-log.md).
 *
 * Phase 1b only implements the self-graded flip review type, in both
 * directions, so `mode` is scoped to 'flip_fwd' | 'flip_back' here. The
 * on-disk/synced event shape from event-log.md is broader (`flip | typed |
 * mc`, plus non-review event types) — this narrower type is a valid subset
 * and future phases can widen it without migrating existing events.
 *
 * Phase 1c adds `SetRelevanceEvent` (type union + payload only, no UI yet)
 * and a per-event `synced` flag, which is how sync (src/lib/sync.ts) finds
 * unpushed events (loadUnsynced) without a separate cursor/meta store: each
 * event carries its own sync state, so "what's unpushed" is just a filter.
 *
 * Task 19 adds `MarkKnownEvent`: a non-FSRS "I already know this" marker.
 * Concepts with a mark_known event are permanently excluded from `dueNids`
 * (see scheduler.ts `knownMarkedSet`) — no FSRS card state is created or
 * touched, so this is a parallel "known" signal alongside the FSRS replay,
 * not a review outcome.
 *
 * The Learn gauntlet records bounded attempt evidence throughout. Its final
 * typed pass additionally appends a `review` event marked `payload.step`
 * plus `learning_step: 'graduation'`. That event anchors the pre-FSRS due
 * plan and never enters FSRS replay. An optional 15-minute review is marked
 * the same way with `learning_step: 'immediate_review'`; only the ordinary
 * outcome at the graduation-anchored 8-hour review initializes FSRS.
 *
 *  (review modes): review sessions in mc/typed
 * modes also append plain `mode: 'mc' | 'typed'` events with NO step flag —
 * exactly one per word per session, the final outcome once the word passes
 * (wrong answers append nothing and re-queue). Those feed FSRS replay just
 * like flip grades do. See src/lib/reviewEngine.ts for the rating rules.
 *
 * Cloze scheduling (spec: occurrence-keyed FSRS in its own lane) adds the
 * `cloze_typed` / `cloze_mc` modes. Their `concept` IS the revision-free
 * cloze_item_key, not a nid, and they replay in a separate lane; see
 * scheduler.ts isReplayableEvent / isClozeReviewEvent.
 */
export type ReviewMode =
  | "flip_fwd"
  | "flip_back"
  | "mc"
  | "typed"
  | "cloze_typed"
  | "cloze_mc";

/** True for a review event that belongs to the cloze lane. Cloze reviews
 *  carry `concept = cloze_item_key` and one of the cloze modes, so they are
 *  invisible to every flashcard replay consumer (scheduler.isReplayableEvent,
 *  the learning-step plan, the Learn-now auto-leave rule, unit-learn
 *  novelty) and are replayed only by the cloze lane. */
export function isClozeReviewEvent(ev: { mode: ReviewMode }): boolean {
  return ev.mode === "cloze_typed" || ev.mode === "cloze_mc";
}
export type Rating = 1 | 2 | 3 | 4;

export type LearningStepKind = "graduation" | "immediate_review";

export interface ReviewStepPayload {
  step?: boolean;
  learning_step?: LearningStepKind;
  /** Frozen into graduation evidence so replay never consults the device's
   * current preference when reconstructing the learning plan. */
  immediate_review?: boolean;
}

/**
 * EVENT PROVENANCE IS ALWAYS REAL TIME.
 *
 * `ts` and the ULID id are stamped from the real wall clock, never from the
 * admin fast-forward offset. Warped stamps produced future-dated events that
 * the Supabase write boundary rejects (`ts > clock_timestamp + 48 hours`),
 * which wedged the owner's entire push queue behind one poisoned event.
 */
function eventTimestamp(): string {
  return new Date().toISOString();
}

/**
 * Testing-lens provenance, recorded ONLY while the admin fast-forward is
 * active. The scheduler adds this back when replaying so a warped review
 * still advances the FSRS ladder (see scheduler.ts `effectiveReviewInstant`),
 * while the event itself remains a real, syncable, in-range record.
 *
 * A non-zero value also makes every test-generated review identifiable — and
 * therefore strippable later — without any separate bookkeeping.
 */
function clockOffsetProvenance(): { clock_offset_days?: number } {
  const offset = getClockOffsetDays();
  return offset > 0 ? { clock_offset_days: offset } : {};
}

/** True for an offset value this client is willing to honour during replay. */
export function isValidClockOffsetDays(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_OFFSET_DAYS
  );
}

/** Local-only quarantine marker. An event the server rejected for a
 *  per-event validation reason is parked here: it stays in local history and
 *  keeps feeding replay, but it is removed from the push queue so ONE bad
 *  event can never wedge the rest again (incident 2026-07-21). Never sent
 *  over the wire — see toWireFormat. */
export interface EventQuarantine {
  /** Real ISO UTC instant the event was parked. */
  at: string;
  /** Server rejection text, for the Settings notice and for forensics. */
  reason: string;
}

interface LocalEventFields {
  quarantined?: EventQuarantine;
}

/** Provenance carried only by cloze-lane reviews. `concept` duplicates
 *  `cloze_item_key` deliberately: the lane identity is the concept, and the
 *  explicit field keeps evidence self-describing after a pack revision. */
export interface ClozeReviewProvenance {
  cloze_item_key: string;
  occurrence_id: string;
  sentence_id: string;
  sentence_revision_id: string;
}

export interface ReviewEvent {
  id: string; // ULID, minted on-device
  device: string; // stable per-device identifier
  ts: string; // ISO UTC
  type: "review";
  /** Card ID (nid) for flashcards; the revision-free cloze_item_key for
   *  cloze-lane reviews (mode cloze_typed/cloze_mc). Never both shapes in one
   *  event: the mode selects which replay lane owns it. */
  concept: string;
  /** Target language of the session that produced this event. nids are
   *  language-agnostic notion ids, so FSRS state MUST be partitioned by
   *  language — knowing Swedish "sex" is not knowing Russian "шесть".
   *  Absent on legacy events (single-language era); the scheduler
   *  attributes those to Swedish (see scheduler.ts LEGACY_LANG). */
  lang?: string;
  mode: ReviewMode;
  rating: Rating;
  /** Cloze-lane provenance, present only on `cloze_typed` / `cloze_mc`.
   *  `concept` is the cloze_item_key; these fields record which occurrence
   *  was actually shown, so a translation revision cannot rewrite history.
   *  They never partition state — the key is the lane identity. */
  cloze_item_key?: string;
  occurrence_id?: string;
  sentence_id?: string;
  sentence_revision_id?: string;
  /** Type-specific extras. `step: true` is evidence-only and excluded from
   *  FSRS replay. Named learning steps also drive deterministic pre-FSRS due
   *  derivation. Wire format is already generic, so no schema migration is
   *  required. */
  payload?: ReviewStepPayload;
  /** Admin fast-forward offset in effect when this review was recorded, in
   *  whole days; absent (never 0) under a normal clock. `ts` stays REAL — the
   *  scheduler adds this back to derive the FSRS review instant, so a warped
   *  review advances intervals while remaining a truthful, syncable record.
   *  Syncs over the wire so replay is identical on every device. */
  clock_offset_days?: number;
  /** True once this event has been pushed to the progress repo. Local-only
   *  bookkeeping field — never sent over the wire (see toWireFormat). */
  synced?: boolean;
}

/** Per-lesson user-set relevance override (Phase 2 relevance editor).
 *  `lesson` is included alongside `theme` so a single event pinpoints which
 *  lesson's local override changed, while `theme` is kept for the future
 *  server-side theme-level reconciliation this was originally scoped for. */
export interface SetRelevanceEvent {
  id: string;
  device: string;
  ts: string;
  type: "set_relevance";
  payload: { theme: string; r: number; lesson: string };
  synced?: boolean;
}

/** Learner preference for placing one lesson sooner or later. New writes use
 *  this event without reinterpreting historical relevance values. */
export interface SetPersonalAdjustmentEvent {
  id: string;
  device: string;
  ts: string;
  type: "set_personal_adjustment";
  payload: { lesson: string; u: -2 | -1 | 0 | 1 | 2 };
  synced?: boolean;
}

/** "I already know this" marker (Task 19). Excludes a concept from `dueNids`
 *  forever, without ever creating/advancing FSRS card state. */
export interface MarkKnownEvent {
  id: string;
  device: string;
  ts: string;
  type: "mark_known";
  concept: string;
  /** Target language (see ReviewEvent.lang) — "known" is per language. */
  lang?: string;
  /** See ReviewEvent.clock_offset_days — the Already-knew seed interval is
   *  measured from the same effective instant. */
  clock_offset_days?: number;
  synced?: boolean;
}

/** Un-known marker (Bundle B — Known reversibility). The append-only inverse
 *  of MarkKnownEvent: it CANCELS the concept's "known" state (the immediate
 *  Undo affordance after marking Known, and the per-term un-know in Settings).
 *  Replay is last-writer-wins in (ts, id) order per concept+lang — a later
 *  mark_known re-hides normally. The log is never mutated. This is a NEW event
 *  type, so pre-Bundle-B clients simply ignore it during replay (they filter
 *  by the types they know), exactly like the schema handled mark_known's own
 *  introduction. */
export interface MarkUnknownEvent {
  id: string;
  device: string;
  ts: string;
  type: "mark_unknown";
  concept: string;
  /** Target language (see ReviewEvent.lang) — "known" is per language. */
  lang?: string;
  /** See ReviewEvent.clock_offset_days. */
  clock_offset_days?: number;
  synced?: boolean;
}

/**
 * User-reported card error: "Wrong Translation",
 *  "Wrong Synonym", or "Other" with free text. Reporting REMOVES the term
 *  from the system until resolved: the event carries a fingerprint of the
 *  card as seen (target + sorted synonyms), and the term stays hidden for
 *  this language while the CURRENT card still matches that fingerprint —
 *  so shipping a content fix automatically restores it, and an unfixed
 *  card stays hidden forever. Reports sync like any event, so once the
 *  GitHub sync is active they land in the progress repo for maintainer
 *  review; until then they're listed in /settings.
 */
export type ReportErrorKind =
  | "wrong_translation"
  | "wrong_synonym"
  | "too_early"
  /** Reports that an entry should not be taught as a vocabulary concept. */
  | "bad_notion"
  | "wrong_pos"
  | "other";

export type GrammarReportExerciseType = "J2" | "C1" | "C3";

export interface GrammarReportContext {
  lesson_id: string;
  exercise_index: number;
  exercise_type: GrammarReportExerciseType;
  sentence: string;
}

/**
 * Report a problem:
 *  the screen, stable reason codes and where the report was made. Older
 *  reports carry none of these.
 */
export interface ReportDetails {
  screen?: ReportScreen;
  reasons?: string[];
  /** r3: only on a vocabulary content report; true asks to remove the word. */
  remove?: boolean;
  build?: string;
  /** TB2 B: the look in force when the report was made (absent on older reports). */
  look?: FeedbackLook;
  /** New reports: a closed screen category (feedback.ts). Older reports: a path,
   *  which leaves the device only as its category (reportPrivacy.ts). */
  route?: string;
  viewport?: string;
  ua?: string;
  sentence_id?: string;
  sentence_revision_id?: string;
  occurrence_id?: string;
  document_id?: string;
  section_id?: string;
}

const REPORT_DETAIL_KEYS = [
  "screen", "reasons", "remove", "build", "look", "route", "viewport", "ua",
  "sentence_id", "sentence_revision_id", "occurrence_id", "document_id", "section_id",
] as const satisfies readonly (keyof ReportDetails)[];

function presentReportDetails(details: ReportDetails | undefined): ReportDetails {
  const present: Record<string, unknown> = {};
  for (const key of REPORT_DETAIL_KEYS) {
    const value = details?.[key];
    if (key === "remove") { if (value === true) present[key] = true; continue; }
    if (value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0)) present[key] = value;
  }
  return present as ReportDetails;
}

export interface ReportErrorEvent extends ReportDetails {
  id: string;
  device: string;
  ts: string;
  type: "report_error";
  concept: string;
  lang?: string;
  kind: ReportErrorKind;
  note?: string;
  grammar?: GrammarReportContext;
  /**
   * The card as the user saw it. `en` added so
   *  English-side fixes also change the fingerprint; older events lack it
   *  and match via the legacy target+syns shape.
   */
  card: {
    target: string;
    syns: string[];
    en?: string;
    def?: string;
    teaching_cue_en?: string;
  };
  synced?: boolean;
}

/**
 * Report retraction.
 *  Append-only cancel: a retract cancels every report_error for the SAME
 *  concept+lang that precedes it in (ts, id) replay order — the reported
 *  card comes back into the system. A NEW report filed after the retract
 *  re-hides normally, because it now follows the retract in replay order.
 *  Never mutates or removes the original report events.
 */
export interface ReportRetractEvent {
  id: string;
  device: string;
  ts: string;
  type: "report_retract";
  concept: string;
  /** Target language (see ReviewEvent.lang) — reports are per language. */
  lang?: string;
  /** TB2 B: present only on a synced copy of a Reader retract that cancels
   *  several reports. Each entry is a per-report opaque concept
   *  ("reader:r:<report id>"); the copy's own concept is the latest of them.
   *  Older clients ignore it and cancel only that latest report. */
  cancels?: string[];
  synced?: boolean;
}

/**
 * "Learn now" custom-lesson membership: custom_add stages a concept into the language's virtual
 *  "Learn now" lesson, custom_remove takes it back out. Append-only like
 *  every event — the derived list is a replay (see src/lib/customLesson.ts:
 *  (ts,id) order, last event per nid wins, insertion order of winning adds;
 *  plus the auto-leave rule: a replayable review AFTER the latest add also
 *  evicts). Language-scoped: staging Finnish "kissa" says nothing about ru.
 */
/**
 * Where a staged concept came from.
 *
 *  "search" is the original hand-picked route and is what an ABSENT field
 *  means: every event written before this existed was a search hit, and the
 *  log is append-only so those cannot be restamped.
 *
 *  "reader" is a word marked while reading. It is kept separate because the
 *  two arrive at completely different rates — a first section can surface 247
 *  new headwords, where search adds one at a time — so mixing them would bury
 *  a deliberate pick under a chapter's worth of incidental ones.
 */
export type CustomAddSource = "search" | "reader";

export interface CustomAddEvent {
  id: string;
  device: string;
  ts: string;
  type: "custom_add";
  concept: string;
  /** Target language (see ReviewEvent.lang) — the list is per language. */
  lang?: string;
  /** Absent means "search": see CustomAddSource. */
  source?: CustomAddSource;
  /** The meaning (notion id) chosen in Search when the word has several.
   *  Absent: the word's first placement, as before. Scheduling stays per
   *  word; this only picks which card the Learn now session teaches. */
  notion?: string;
  synced?: boolean;
}

export interface CustomRemoveEvent {
  id: string;
  device: string;
  ts: string;
  type: "custom_remove";
  concept: string;
  lang?: string;
  synced?: boolean;
}

/**
 * Records an account-wide progress cutoff. It carries no language or concept. The latest
 * reset controls progress replay while the event log stays intact.
 */
export interface ProgressResetEvent {
  id: string;
  device: string;
  ts: string;
  type: "progress_reset";
  synced?: boolean;
}
/** Grammar-path completion. It is progress evidence, never an FSRS review.
 * Unknown event kinds remain safely ignorable to older replay clients. */
export interface GrammarLessonCompletedEvent {
  id: string;
  device: string;
  ts: string;
  type: "grammar_lesson_completed";
  lang: string;
  lesson_id: string;
  synced?: boolean;
}

export type SentenceExposureSource =
  | "lesson_example"
  | "lesson_check"
  | "grammar_drill"
  | "concept_review"
  | "cloze";

export type GrammarRating = "Again" | "Hard" | "Good" | "Easy";
export type GrammarAnswerMode =
  | "typed"
  | "multiple_choice"
  | "choice_blank"
  | "meaning_discrimination"
  | "form_identification"
  | "ending_selection"
  | "linked_blanks"
  | "constrained_transformation"
  | "word_order";

/** One teaching step completed. Exposure and coverage evidence, not an FSRS
 *  review: individual steps never carry scheduling state. */
export interface GrammarStepCompletedEvent {
  id: string;
  device: string;
  ts: string;
  type: "grammar_step_completed";
  lang: string;
  session_id: string;
  lesson_id: string;
  lesson_revision: string;
  concept_id: string;
  step_id: string;
  step_index: number;
  facet_ids: string[];
  example_sentence_ids: string[];
  completed_at: string;
  synced?: boolean;
}

/** One grammar exercise attempt. Separate from vocabulary attempts: the
 *  payload never enters the vocabulary scheduler's replay. */
export interface GrammarAttemptEvent {
  id: string;
  device: string;
  ts: string;
  type: "grammar_attempt";
  lang: string;
  session_id: string;
  presentation_id: string;
  exercise_instance_id: string;
  sentence_id: string;
  sentence_revision_id: string;
  concept_ids: string[];
  facet_ids: string[];
  answer_mode: GrammarAnswerMode;
  outcome: "correct" | "incorrect" | "revealed";
  first_attempt: boolean;
  assisted: boolean;
  explanation_opened: boolean;
  hint_level?: number;
  retry_count: number;
  response_ms: number;
  attempted_at: string;
  synced?: boolean;
}

/** Revisioned lesson completion. Coverage evidence only; `covered_at` and the
 *  nullable FSRS card are derived by the grammar reducer. */
export interface GrammarLessonCompletedV2Event {
  id: string;
  device: string;
  ts: string;
  type: "grammar_lesson_completed_v2";
  lang: string;
  session_id: string;
  lesson_id: string;
  lesson_revision: string;
  primary_concept_id: string;
  covered_facets: string[];
  completed_at: string;
  coverage_transition_id: string;
  base_concept_state_revision: number;
  /**
   * Optional: the lesson was passed by test-out (the closing round only), so
   * its word introductions were skipped. Written only as `true`, and only once
   * the sync validator and the PSP1 schema accept the key (reader first).
   */
  tested_out?: true;
  synced?: boolean;
}

/**
 * Completion of a zero-Y continuation record.
 * Evidence only: it carries the record id and the facets actually exercised,
 * and deliberately never takes the lesson-completion coverage path, so it can
 * neither teach a facet nor count toward a concept's required lessons.
 */
/**
 * A pathway released to the learner (course unlock cascade §4.3). Sticky: U,
 * the unlocked set, is every pathway_id with such an event for the language,
 * so a later tree cannot hide it again. Carries no lesson ids: the reveal's
 * destination and burst are resolved against the current tree.
 */
export interface PathwayUnlockEvent {
  id: string;
  device: string;
  ts: string;
  type: "pathway_unlock";
  lang: string;
  pathway_id: string;
  source: "frontier" | "rollout";
  content_version: string;
  frontier_index: number;
  /** null when Foundations is exhausted (frontier +infinity). */
  frontier_p: number | null;
  threshold_p: number | null;
  release_index: number;
  /** Shared by every unlock written in one evaluation, when there are several. */
  batch_id?: string;
  synced?: boolean;
}

/** A device showed this pathway's reveal; other devices do not replay it. */
export interface PathwayRevealSeenEvent {
  id: string;
  device: string;
  ts: string;
  type: "pathway_reveal_seen";
  lang: string;
  pathway_id: string;
  synced?: boolean;
}

/** The learner reached a course lesson (later display §3.4); syncs like other events. */
export interface LessonReachedEvent {
  id: string;
  device: string;
  ts: string;
  type: "lesson_reached";
  lang: string;
  payload: { lesson_id: string };
  synced?: boolean;
}

/**
 * A lake checkpoint the learner reached (LAKE-CHECKPOINTS §5.2).
 * - Access comes from `unlocks`: the earned grants are their union within the
 *   reset epoch.
 * - The other fields are the lake's stored reward identities: the words, new
 *   sentences, grammar topics and Reader sections to show when the lake is
 *   revisited. The first writer wins per lake_key.
 * - Local-only until the ingest migration is live (loadUnsynced).
 */
export interface CheckpointReachedEvent {
  id: string;
  device: string;
  ts: string;
  type: "checkpoint_reached";
  lang: string;
  /** `${lang}|${reset_epoch}|${schedule_id}|${lake_index}`; events dedupe on it. */
  lake_key: string;
  lake_index: number;
  at: number;
  /** Distinct lessons completed when the lake was reached. */
  n: number;
  schedule_id: string;
  content_version: string;
  reset_epoch: string;
  unlocks: string[];
  /** Cards learned since the previous lake; the rest are in checkpoint_words. */
  words: string[];
  words_total: number;
  /** How many checkpoint_words events carry the rest of the words. */
  words_parts?: number;
  snapshot: { learned_digest: string; sentence_release?: string };
  /** At most 50 ids; sentences_new_count holds the full count when larger. */
  sentences_new: string[];
  sentences_new_count?: number;
  grammar_new: string[];
  reader_new: string[];
  /** Shared by the lakes of one combined reach (a first run, a tree change). */
  batch_id?: string;
  synced?: boolean;
}

/** A device showed this lake's moment; others don't replay it (§4). */
export interface CheckpointSeenEvent {
  id: string;
  device: string;
  ts: string;
  type: "checkpoint_seen";
  lang: string;
  lake_key: string;
  synced?: boolean;
}

/** More of a lake's words, when they don't fit its checkpoint_reached event
 *  under the server's 8 KB event limit. */
export interface CheckpointWordsEvent {
  id: string;
  device: string;
  ts: string;
  type: "checkpoint_words";
  lang: string;
  lake_key: string;
  /** The checkpoint_reached event these words continue. Two devices can reach
   *  the same lake, and only the first writer's parts belong to its reward. */
  reached_id: string;
  /** 1-based; parts together with the first event's words make the list. */
  part: number;
  words: string[];
  synced?: boolean;
}

/** One lake's sentence reward (LAKE-CHECKPOINTS r2.6 §3.1, §5.2), written when
 *  its count completes, or deferred when no sentence release is known. First
 *  writer wins per reached_id; a pure function of stored data, so any device
 *  may write it. A deferred record (release and watermark null, count 0, no
 *  ids) does not advance the sentence snapshot. */
export interface CheckpointSentencesEvent {
  id: string;
  device: string;
  ts: string;
  type: "checkpoint_sentences";
  lang: string;
  lake_key: string;
  /** The checkpoint_reached event this reward belongs to. */
  reached_id: string;
  /** The sentence release root the count ran on; null when deferred. */
  release: string | null;
  /** That release's ordinal watermark W; null when deferred. */
  ordinal_watermark: number | null;
  /** All new sentences at this lake; `ids` lists at most 50 of them. */
  count: number;
  ids: string[];
  deferred: boolean;
  synced?: boolean;
}

export interface GrammarRecordCompletedEvent {
  id: string;
  device: string;
  ts: string;
  type: "grammar_record_completed";
  lang: string;
  session_id: string;
  record_id: string;
  curriculum_id: string;
  exercised_facets: string[];
  exercise_instance_ids: string[];
  completed_at: string;
  synced?: boolean;
}

/**
 * The learner finished the first fragment of a grammar point in a Guided
 * lesson. One lasting record per language and
 * point: it survives sessions and style switches, and the Grammar tab's
 * opening and its list read it.
 */
export interface GrammarPointMetEvent {
  id: string;
  device: string;
  ts: string;
  type: "grammar_point_met";
  lang: string;
  /** The grammar lesson's id (a Guided point's id is its lesson's id). */
  point_id: string;
  met_at: string;
  synced?: boolean;
}

/**
 * A grammar point learned in a Guided lesson: every one of its practice items
 * answered right. Read together with the grammar lesson completions as one
 * set by point id, so a point counts once however it was learned.
 */
export interface GrammarPointLearnedEvent {
  id: string;
  device: string;
  ts: string;
  type: "grammar_point_learned";
  lang: string;
  point_id: string;
  via: "guided";
  learned_at: string;
  synced?: boolean;
}

export interface GrammarConceptReviewCompletedEvent {
  id: string;
  device: string;
  ts: string;
  type: "grammar_concept_review_completed";
  lang: string;
  concept_id: string;
  source: "batch" | "learner_action";
  transition_id: string;
  base_concept_state_revision: number;
  scheduler_version: string;
  policy_id: string;
  session_id?: string;
  batch_id?: string;
  attempt_ids?: string[];
  derived_rating?: GrammarRating;
  learner_rating?: GrammarRating | null;
  applied_rating?: GrammarRating;
  rating_source?: "derived" | "learner";
  override?: boolean;
  item_count?: number;
  correct_first_attempt_count?: number;
  assisted_count?: number;
  facets_covered?: string[];
  production_met?: boolean;
  completed_at?: string;
  action?: "review_much_later";
  rating?: "Manual";
  action_at?: string;
  interval_days?: number;
  target_due?: string;
  action_session_id?: string;
  initial_stability?: number;
  initial_difficulty?: number;
  initialization_source?: "existing_card" | "easy_preview";
  synced?: boolean;
}

/** Visibility-boundary evidence: recorded when the sentence becomes visible,
 *  independently of answering or any scheduling. Cloze emits this too. */
export interface SentenceExposedEvent {
  id: string;
  device: string;
  ts: string;
  type: "sentence_exposed";
  lang: string;
  session_id: string;
  presentation_id: string;
  sentence_id: string;
  sentence_revision_id: string;
  novelty_key: string;
  source_mode: SentenceExposureSource;
  concept_ids?: string[];
  facet_ids?: string[];
  exposed_at: string;
  synced?: boolean;
}

export type AttemptContext = "learn" | "review" | "practice" | "cloze";
export type AttemptMode =
  | "flip_fwd"
  | "flip_back"
  | "mc_fwd"
  | "mc_back"
  | "typed"
  | "gender"
  | "multiple_choice"
  /** Cloze meaning choice (item 5): the learner picked what the missing word
   *  MEANS, from English glosses. Kept distinct from `multiple_choice`, which
   *  is a choice among target-language FORMS — the two are different recall
   *  demands and analysis must be able to separate them. */
  | "english_definition"
  | "cloze_typed";
export type AttemptOutcome = "correct" | "incorrect" | "graded" | "revealed";
export type ClozeAnswerMatch =
  | "exact"
  | "accepted_variant"
  /** Differs from the required form only by an optional affix the pack marked
   *  as free (Finnish enclitics). Correct, but recorded as its own tier. */
  | "optional_affix_variant"
  | "diagnostic_form"
  | "orthographic_near_match"
  | "no_match";
export type ClozeFailureClass =
  | "target_recall"
  | "form_production"
  | "spelling"
  | "surrounding_context"
  | "defective_item";
export type ClozeClassificationSource = "system" | "learner";

export type ClozeSoftMissEvidence =
  | { typed_text: string; normalized_text: string }
  | { typed_text?: never; normalized_text?: never };

/** The matches that mean the learner produced an acceptable answer. */
export type ClozeCorrectMatch =
  | "exact"
  | "accepted_variant"
  | "optional_affix_variant";
export const CLOZE_CORRECT_MATCHES: readonly ClozeCorrectMatch[] = [
  "exact",
  "accepted_variant",
  "optional_affix_variant",
];

/** Analytical recall evidence. Unlike ReviewEvent, an attempt never changes
 *  FSRS state directly. Learner-entered response text is excluded except for
 *  bounded, word-shaped soft-miss evidence when the learner presses the button. */
export interface OrdinaryAttemptPayload {
  context: Exclude<AttemptContext, "cloze">;
  mode: Exclude<
    AttemptMode,
    "cloze_typed" | "multiple_choice" | "english_definition"
  >;
  outcome: AttemptOutcome;
  rating?: Rating;
  selected_distractor?: string;
  hint_used?: boolean;
  typed_submissions?: number;
  response_ms?: number;
  graduation_misses?: number;
  confirmed_failure?: boolean;
}

interface ClozeAttemptIdentity {
  context: "cloze";
  sentence_id: string;
  sentence_revision_id: string;
  occurrence_id: string;
  cloze_content_version: string;
  response_ms: number;
  /** Whether the learner climbed the hint ladder before answering. Present
   *  only when a hint was taken, so existing evidence stays byte-identical. */
  hint_used?: boolean;
  /** How far up the ladder they climbed (1..MAX_HINT_LEVEL). */
  hint_level?: number;
  /** The blank's own normalized token (NFC, casefolded), never learner input.
   *  Optional so attempts recorded before the exposure lane stay valid. */
  surface?: string;
}

/** Cloze modes answered by picking an option rather than typing. They share
 *  every evidence rule (no `typed_submissions`, one submission), and differ
 *  only in WHAT is offered: target-language forms, or English meanings. */
export type ClozeChoiceMode = "multiple_choice" | "english_definition";

export type ClozeAttemptPayload =
  | (ClozeAttemptIdentity & {
      mode: "typed" | "cloze_typed";
      typed_submissions: 1 | 2;
      outcome: "correct";
      answer_match: ClozeCorrectMatch;
    })
  | (ClozeAttemptIdentity & {
      mode: "typed" | "cloze_typed";
      typed_submissions: 2;
      outcome: "incorrect" | "revealed";
      answer_match: Exclude<ClozeAnswerMatch, ClozeCorrectMatch>;
      soft_miss?: ClozeSoftMissEvidence;
    } & ClozeFailureEvidence)
  | (ClozeAttemptIdentity & {
      mode: ClozeChoiceMode;
      outcome: "correct";
      answer_match: ClozeCorrectMatch;
    })
  | (ClozeAttemptIdentity & {
      mode: ClozeChoiceMode;
      outcome: "incorrect" | "revealed";
      answer_match: Exclude<ClozeAnswerMatch, ClozeCorrectMatch>;
    } & ClozeFailureEvidence);

/** What made a wrong answer difficult: classified, or both keys absent when
 *  the learner did not say ("unclassified", migration 20260927140000). */
export type ClozeFailureEvidence =
  | { failure_class: ClozeFailureClass; classification_source: ClozeClassificationSource }
  | { failure_class?: never; classification_source?: never };

export type AttemptPayload = OrdinaryAttemptPayload | ClozeAttemptPayload;

export interface AttemptEvent {
  id: string;
  device: string;
  ts: string;
  type: "attempt";
  concept: string;
  lang?: string;
  payload: AttemptPayload;
  synced?: boolean;
}

export type AnyEvent = (
  | ReviewEvent
  | AttemptEvent
  | SetRelevanceEvent
  | SetPersonalAdjustmentEvent
  | MarkKnownEvent
  | MarkUnknownEvent
  | ReportErrorEvent
  | ReportRetractEvent
  | CustomAddEvent
  | CustomRemoveEvent
  | ProgressResetEvent
  | GrammarLessonCompletedEvent
  | GrammarStepCompletedEvent
  | GrammarAttemptEvent
  | GrammarLessonCompletedV2Event
  | GrammarConceptReviewCompletedEvent
  | GrammarRecordCompletedEvent
  | GrammarPointMetEvent
  | GrammarPointLearnedEvent
  | PathwayUnlockEvent
  | PathwayRevealSeenEvent
  | LessonReachedEvent
  | CheckpointReachedEvent
  | CheckpointSeenEvent
  | CheckpointWordsEvent
  | CheckpointSentencesEvent
  | SentenceExposedEvent
) &
  LocalEventFields;

/** One globally ordered IndexedDB read, partitioned for every replay consumer. */
export interface EventLogSnapshot {
  readonly reviews: readonly ReviewEvent[];
  readonly attempts: readonly AttemptEvent[];
  readonly markKnown: readonly MarkKnownEvent[];
  readonly markUnknown: readonly MarkUnknownEvent[];
  readonly setRelevance: readonly SetRelevanceEvent[];
  readonly reportErrors: readonly ReportErrorEvent[];
  readonly reportRetracts: readonly ReportRetractEvent[];
  readonly custom: readonly (CustomAddEvent | CustomRemoveEvent)[];
  readonly progressResets: readonly ProgressResetEvent[];
  readonly grammarCompletions: readonly GrammarLessonCompletedEvent[];
  readonly grammarSteps: readonly GrammarStepCompletedEvent[];
  readonly grammarAttempts: readonly GrammarAttemptEvent[];
  readonly grammarLessonCompletions: readonly GrammarLessonCompletedV2Event[];
  readonly grammarReviews: readonly GrammarConceptReviewCompletedEvent[];
  readonly grammarRecordCompletions: readonly GrammarRecordCompletedEvent[];
  readonly pathwayUnlocks: readonly PathwayUnlockEvent[];
  readonly pathwayRevealsSeen: readonly PathwayRevealSeenEvent[];
  readonly checkpointsReached: readonly CheckpointReachedEvent[];
  readonly checkpointsSeen: readonly CheckpointSeenEvent[];
  readonly checkpointWords: readonly CheckpointWordsEvent[];
  readonly exposures: readonly SentenceExposedEvent[];
  readonly lessonReached: readonly LessonReachedEvent[];
  readonly all: readonly AnyEvent[];
}

/** Shape sent to / received from the progress repo: no local `synced` flag. */
export type WireEvent =
  | Omit<ReviewEvent, "synced">
  | Omit<AttemptEvent, "synced">
  | Omit<SetRelevanceEvent, "synced">
  | Omit<SetPersonalAdjustmentEvent, "synced">
  | Omit<MarkKnownEvent, "synced">
  | Omit<MarkUnknownEvent, "synced">
  | Omit<ReportErrorEvent, "synced">
  | Omit<ReportRetractEvent, "synced">
  | Omit<CustomAddEvent, "synced">
  | Omit<CustomRemoveEvent, "synced">
  | Omit<ProgressResetEvent, "synced">
  | Omit<GrammarLessonCompletedEvent, "synced">
  | Omit<GrammarStepCompletedEvent, "synced">
  | Omit<GrammarAttemptEvent, "synced">
  | Omit<GrammarLessonCompletedV2Event, "synced">
  | Omit<GrammarConceptReviewCompletedEvent, "synced">
  | Omit<GrammarRecordCompletedEvent, "synced">
  | Omit<PathwayUnlockEvent, "synced">
  | Omit<PathwayRevealSeenEvent, "synced">
  | Omit<LessonReachedEvent, "synced">
  | Omit<CheckpointReachedEvent, "synced">
  | Omit<CheckpointSeenEvent, "synced">
  | Omit<CheckpointWordsEvent, "synced">
  | Omit<CheckpointSentencesEvent, "synced">
  | Omit<SentenceExposedEvent, "synced">;

/**
 * Session language lock: event writes and
 * scheduler reads used ambient getStoredLanguage, so a language switch in
 * another tab mid-session could write events into the wrong language
 * partition. An active session locks its language at mount; everything
 * event/scheduler-side resolves through getEventLanguage.
 */
let eventLanguageLock: string | null = null;

export function lockEventLanguage(lang: string): void {
  eventLanguageLock = lang;
}

export function unlockEventLanguage(): void {
  eventLanguageLock = null;
}

/** The language events/scheduler reads should attribute to right now: the
 *  active session's locked language, else the stored preference. */
export function getEventLanguage(): string {
  return eventLanguageLock ?? getStoredLanguage();
}

const ATTEMPT_ENCODER = new TextEncoder();
export const ORDINARY_ATTEMPT_KEYS = new Set([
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
export const CLOZE_ATTEMPT_KEYS = new Set([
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
  "failure_class",
  "classification_source",
  "hint_used",
  "hint_level",
  "surface",
  "soft_miss",
]);
const ORDINARY_CONTEXTS = new Set(["learn", "review", "practice"]);
const ORDINARY_MODES = new Set([
  "flip_fwd",
  "flip_back",
  "mc_fwd",
  "mc_back",
  "typed",
  "gender",
]);
const ATTEMPT_OUTCOMES = new Set(["correct", "incorrect", "graded", "revealed"]);
export const CLOZE_ANSWER_MATCHES = new Set<ClozeAnswerMatch>([
  "exact",
  "accepted_variant",
  "optional_affix_variant",
  "diagnostic_form",
  "orthographic_near_match",
  "no_match",
]);
export const CLOZE_CHOICE_MODES = new Set<ClozeChoiceMode>([
  "multiple_choice",
  "english_definition",
]);
const CLOZE_FAILURE_CLASSES = new Set<ClozeFailureClass>([
  "target_recall",
  "form_production",
  "spelling",
  "surrounding_context",
  "defective_item",
]);
const CLOZE_CLASSIFICATION_SOURCES =
  new Set<ClozeClassificationSource>(["system", "learner"]);
const SENTENCE_ID_RE = /^sent[_][A-Za-z0-9._:-]{1,120}$/;
const SENTENCE_REVISION_ID_RE = /^srev_[A-Za-z0-9._:-]{1,120}$/;
const OCCURRENCE_ID_RE = /^occ_[A-Za-z0-9._:-]{1,120}$/;
const CLOZE_VERSION_RE = /^[0-9a-f]{64}$/;

function boundedInteger(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function boundedText(value: unknown, maxBytes: number): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    ATTEMPT_ENCODER.encode(value).byteLength <= maxBytes
  );
}

/** Code-point length, matching the server's `length()` on text (the server
 *  allowlist bounds `surface` at 1..64 characters). */
function boundedCharacters(value: unknown, min: number, max: number): value is string {
  if (typeof value !== "string") return false;
  const length = [...value].length;
  return length >= min && length <= max;
}

function isOrdinaryAttemptPayload(
  fields: Record<string, unknown>
): boolean {
  if (Object.keys(fields).some((key) => !ORDINARY_ATTEMPT_KEYS.has(key))) {
    return false;
  }
  if (!ORDINARY_CONTEXTS.has(fields.context as string)) return false;
  if (!ORDINARY_MODES.has(fields.mode as string)) return false;
  if (!ATTEMPT_OUTCOMES.has(fields.outcome as string)) return false;
  if (fields.rating !== undefined && !boundedInteger(fields.rating, 1, 4)) {
    return false;
  }
  if (
    fields.selected_distractor !== undefined &&
    (typeof fields.selected_distractor !== "string" ||
      ATTEMPT_ENCODER.encode(fields.selected_distractor).byteLength > 256)
  ) {
    return false;
  }
  if (fields.hint_used !== undefined && typeof fields.hint_used !== "boolean") {
    return false;
  }
  if (
    fields.typed_submissions !== undefined &&
    !boundedInteger(fields.typed_submissions, 0, 20)
  ) {
    return false;
  }
  if (
    fields.response_ms !== undefined &&
    !boundedInteger(fields.response_ms, 0, 600_000)
  ) {
    return false;
  }
  if (
    fields.graduation_misses !== undefined &&
    !boundedInteger(fields.graduation_misses, 0, 100)
  ) {
    return false;
  }
  if (
    fields.confirmed_failure !== undefined &&
    typeof fields.confirmed_failure !== "boolean"
  ) {
    return false;
  }
  return true;
}

function validSystemClassification(fields: Record<string, unknown>): boolean {
  return (
    (fields.answer_match === "diagnostic_form" &&
      fields.failure_class === "form_production") ||
    (fields.answer_match === "orthographic_near_match" &&
      fields.failure_class === "spelling")
  );
}

function isClozeAttemptPayload(
  fields: Record<string, unknown>
): boolean {
  if (Object.keys(fields).some((key) => !CLOZE_ATTEMPT_KEYS.has(key))) {
    return false;
  }
  const typedMode = fields.mode === "typed" || fields.mode === "cloze_typed";
  if (fields.soft_miss !== undefined) {
    const value = fields.soft_miss;
    if (
      !typedMode ||
      fields.outcome !== "incorrect" ||
      fields.answer_match !== "no_match" ||
      fields.typed_submissions !== 2 ||
      fields.failure_class !== undefined ||
      fields.classification_source !== undefined ||
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value)
    ) return false;

    const soft = value as Record<string, unknown>;
    if (Object.keys(soft).some((key) => key !== "typed_text" && key !== "normalized_text")) {
      return false;
    }
    if (soft.typed_text !== undefined || soft.normalized_text !== undefined) {
      const word = (text: unknown): text is string =>
        typeof text === "string" &&
        /^\p{L}[\p{L}\p{M}]*(?:['’\-][\p{L}\p{M}]+)*$/u.test(text) &&
        new TextEncoder().encode(text).byteLength <= 128;
      if (
        !word(soft.typed_text) ||
        !word(soft.normalized_text) ||
        soft.typed_text.normalize("NFC").toLocaleLowerCase("sv") !== soft.normalized_text
      ) return false;
    }
  }
  // Both choice modes (target-language forms, English meanings) validate
  // identically — one submission, no typed_submissions.
  const choiceMode = CLOZE_CHOICE_MODES.has(fields.mode as ClozeChoiceMode);
  if (fields.context !== "cloze" || (!typedMode && !choiceMode)) {
    return false;
  }
  if (!SENTENCE_ID_RE.test(fields.sentence_id as string)) return false;
  if (!SENTENCE_REVISION_ID_RE.test(fields.sentence_revision_id as string)) {
    return false;
  }
  if (!OCCURRENCE_ID_RE.test(fields.occurrence_id as string)) return false;
  if (!CLOZE_VERSION_RE.test(fields.cloze_content_version as string)) return false;
  if (!CLOZE_ANSWER_MATCHES.has(fields.answer_match as ClozeAnswerMatch)) {
    return false;
  }
  if (typedMode && !boundedInteger(fields.typed_submissions, 1, 2)) return false;
  if (choiceMode && fields.typed_submissions !== undefined) return false;
  if (!boundedInteger(fields.response_ms, 0, 600_000)) return false;
  if (fields.hint_used !== undefined && typeof fields.hint_used !== "boolean") {
    return false;
  }
  if (
    fields.hint_level !== undefined &&
    (!boundedInteger(fields.hint_level, 1, MAX_HINT_LEVEL) ||
      fields.hint_used !== true)
  ) {
    return false;
  }
  if (fields.surface !== undefined && !boundedCharacters(fields.surface, 1, 64)) {
    return false;
  }

  if (fields.outcome === "correct") {
    return (
      CLOZE_CORRECT_MATCHES.includes(fields.answer_match as ClozeCorrectMatch) &&
      fields.failure_class === undefined &&
      fields.classification_source === undefined
    );
  }
  if (fields.outcome !== "incorrect" && fields.outcome !== "revealed") {
    return false;
  }
  if (typedMode && fields.typed_submissions !== 2) return false;
  // Unclassified: the learner did not say what made it difficult. Both keys
  // absent together (server: migration 20260927140000); one alone is invalid.
  if (fields.failure_class === undefined && fields.classification_source === undefined) {
    return !CLOZE_CORRECT_MATCHES.includes(fields.answer_match as ClozeCorrectMatch);
  }
  if (!CLOZE_FAILURE_CLASSES.has(fields.failure_class as ClozeFailureClass)) {
    return false;
  }
  if (
    !CLOZE_CLASSIFICATION_SOURCES.has(
      fields.classification_source as ClozeClassificationSource
    )
  ) {
    return false;
  }
  if (CLOZE_CORRECT_MATCHES.includes(fields.answer_match as ClozeCorrectMatch)) {
    return false;
  }
  return (
    fields.classification_source === "learner" ||
    validSystemClassification(fields)
  );
}

export function isValidAttemptPayload(value: unknown): value is AttemptPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const fields = value as Record<string, unknown>;
  return fields.mode === "cloze_typed" || fields.context === "cloze"
    ? isClozeAttemptPayload(fields)
    : isOrdinaryAttemptPayload(fields);
}

const DB_VERSION = 3;
const STORE_NAME = "events";
const DEVICE_ID_KEY = "language-app-device-id";

interface EventDBSchema extends CheckpointDatabase {
  events: {
    key: string;
    value: AnyEvent;
    indexes: { "by-concept": string; "by-ts": string };
  };
}

let dbPromise: Promise<IDBPDatabase<EventDBSchema>> | null = null;
let openDatabaseName: string | null = null;
let snapshotPromise: Promise<EventLogSnapshot> | null = null;

function compareEventKey(a: { ts: string; id: string }, b: { ts: string; id: string }): number {
  if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function invalidateSnapshot(): void {
  snapshotPromise = null;
}

function openEventDatabase(name: string): Promise<IDBPDatabase<EventDBSchema>> {
  let opened: IDBPDatabase<EventDBSchema> | null = null;
  return openDB<EventDBSchema>(name, DB_VERSION, {
    upgrade(db, oldVersion, _newVersion, transaction) {
      // openDB reports an aborted migration through its open promise. Observe
      // the parallel transaction promise too so it cannot reject unhandled.
      void transaction.done.catch(() => {});
      if (oldVersion < 1) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("by-concept", "concept");
        store.createIndex("by-ts", "ts");
      }
      if (oldVersion < 3) {
        db.createObjectStore("sessionCheckpoints", { keyPath: "key" });
      }
      // Version 2 only widened the stored value type (AnyEvent) and added
      // the `synced` field to existing records implicitly (missing ==
      // falsy, handled by loadUnsynced's `!ev.synced` check) — no schema
      // migration needed for the object store itself.
    },
    blocking() {
      // Let a claim/delete from another tab finish instead of retaining a
      // stale anonymous connection that could accept post-claim writes.
      opened?.close();
    },
  }).then((db) => {
    opened = db;
    return db;
  });
}

type EventOwner = Pick<CheckpointContext, "product" | "accountId">;

function assertEventOwner(owner?: EventOwner): void {
  if (owner && (owner.product !== PRODUCT.id || owner.accountId !== getActiveAccountId())) {
    throw new Error("Checkpoint owner changed");
  }
}

function getDB(owner?: EventOwner): Promise<IDBPDatabase<EventDBSchema>> {
  assertEventOwner(owner);
  const name = eventDatabaseName(owner?.accountId);
  if (dbPromise && openDatabaseName !== name) {
    throw new Error("Event namespace changed before the previous store was closed");
  }
  if (!dbPromise) {
    openDatabaseName = name;
    const pending = openEventDatabase(name);
    dbPromise = pending;
    // A rejected open/migration is not a reusable database handle. Keep the
    // rejection visible to this caller, but allow a later explicit retry.
    void pending.catch(() => {
      if (dbPromise === pending) {
        dbPromise = null;
        openDatabaseName = null;
      }
    });
  }
  return dbPromise;
}

/** Close the current account's IndexedDB handle and discard its raw snapshot. */
export async function closeEventStore(): Promise<void> {
  const pending = dbPromise;
  dbPromise = null;
  openDatabaseName = null;
  invalidateSnapshot();
  // Closing a failed open still completes: there is no handle to close.
  const db = pending ? await pending.catch(() => null) : null;
  db?.close();
}

/** Drop the cached raw event snapshot without closing the open database handle. */
export function discardEventLogSnapshot(): void {
  invalidateSnapshot();
}

async function deleteEventDatabase(
  name: string,
  allowBlockedCompletion: boolean = false
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    // Another tab can temporarily retain an empty source connection. Its data
    // was already cleared after the committed move, so the claim is complete
    // and the pending delete will finish when that tab closes its handle.
    request.onblocked = () => {
      if (allowBlockedCompletion) resolve();
      else reject(new Error(`database ${name} is still open in another tab`));
    };
  });
}

/** Close and delete one account/product event database. */
export async function deleteAccountEventStore(
  accountId: Exclude<LocalAccountId, "anonymous">
): Promise<void> {
  const name = eventDatabaseName(accountId);
  if (openDatabaseName === name) await closeEventStore();
  await deleteEventDatabase(name);
}

/** Close and delete the complete anonymous event database, including checkpoints. */
export async function deleteAnonymousEventStore(): Promise<void> {
  const name = eventDatabaseName(ANONYMOUS_ACCOUNT_ID);
  if (openDatabaseName === name) await closeEventStore();
  await deleteEventDatabase(name);
}

/** Number of legacy/signed-out events available for an explicit account claim. */
export async function anonymousEventCount(): Promise<number> {
  const db = await openEventDatabase(eventDatabaseName(ANONYMOUS_ACCOUNT_ID));
  try {
    return await db.count(STORE_NAME);
  } finally {
    db.close();
  }
}

/** The signed-out device's own answers, read from the anonymous database only
 *  (never an account's), for the guest language lock. */
export async function anonymousAnswerHistory(): Promise<Pick<EventLogSnapshot, "reviews" | "attempts" | "grammarAttempts">> {
  const db = await openEventDatabase(eventDatabaseName(ANONYMOUS_ACCOUNT_ID));
  try {
    const all = await db.getAll(STORE_NAME);
    return {
      reviews: all.filter((ev): ev is ReviewEvent => ev.type === "review"),
      attempts: all.filter((ev): ev is AttemptEvent => ev.type === "attempt"),
      grammarAttempts: all.filter((ev): ev is GrammarAttemptEvent => ev.type === "grammar_attempt"),
    };
  } finally {
    db.close();
  }
}

/**
 * Move (never copy) the anonymous event log into one account namespace. The
 * source is cleared only after the target transaction commits, then its
 * pre-accounts database is deleted so a later account cannot claim it again.
 */
export async function moveAnonymousEventsToAccount(
  accountId: Exclude<LocalAccountId, "anonymous">
): Promise<number> {
  const sourceName = eventDatabaseName(ANONYMOUS_ACCOUNT_ID);
  const targetName = eventDatabaseName(accountId);
  const source = await openEventDatabase(sourceName);
  const target = await openEventDatabase(targetName);
  let moved = false;
  try {
    const events = await source.getAll(STORE_NAME);
    const targetTx = target.transaction(STORE_NAME, "readwrite");
    for (const event of events) {
      if (!(await targetTx.store.get(event.id))) await targetTx.store.add(event);
    }
    await targetTx.done;
    await source.clear(STORE_NAME);
    moved = true;
    return events.length;
  } finally {
    source.close();
    target.close();
    if (moved) await deleteEventDatabase(sourceName, true);
  }
}

/** Build or reuse the raw event-log snapshot. Concurrent readers share the
 *  same single getAll and the same immutable-by-contract snapshot object. */
export function loadEventLog(): Promise<EventLogSnapshot> {
  if (snapshotPromise) return snapshotPromise;
  const promise = getDB()
    .then((db) => db.getAll(STORE_NAME))
    .then((events) => {
      const all = events.sort(compareEventKey);
      return {
        reviews: all.filter((ev): ev is ReviewEvent => ev.type === "review"),
        attempts: all.filter((ev): ev is AttemptEvent => ev.type === "attempt"),
        markKnown: all.filter((ev): ev is MarkKnownEvent => ev.type === "mark_known"),
        markUnknown: all.filter((ev): ev is MarkUnknownEvent => ev.type === "mark_unknown"),
        setRelevance: all.filter((ev): ev is SetRelevanceEvent => ev.type === "set_relevance"),
        reportErrors: all.filter((ev): ev is ReportErrorEvent => ev.type === "report_error"),
        reportRetracts: all.filter((ev): ev is ReportRetractEvent => ev.type === "report_retract"),
        custom: all.filter(
          (ev): ev is CustomAddEvent | CustomRemoveEvent =>
            ev.type === "custom_add" || ev.type === "custom_remove"
        ),
        progressResets: all.filter(
          (ev): ev is ProgressResetEvent => ev.type === "progress_reset"
        ),
        grammarCompletions: all.filter(
          (ev): ev is GrammarLessonCompletedEvent =>
            ev.type === "grammar_lesson_completed"
        ),
        grammarSteps: all.filter(
          (ev): ev is GrammarStepCompletedEvent => ev.type === "grammar_step_completed"
        ),
        grammarAttempts: all.filter(
          (ev): ev is GrammarAttemptEvent => ev.type === "grammar_attempt"
        ),
        grammarLessonCompletions: all.filter(
          (ev): ev is GrammarLessonCompletedV2Event => ev.type === "grammar_lesson_completed_v2"
        ),
        grammarReviews: all.filter(
          (ev): ev is GrammarConceptReviewCompletedEvent =>
            ev.type === "grammar_concept_review_completed"
        ),
        pathwayUnlocks: all.filter(
          (ev): ev is PathwayUnlockEvent => ev.type === "pathway_unlock"
        ),
        pathwayRevealsSeen: all.filter(
          (ev): ev is PathwayRevealSeenEvent => ev.type === "pathway_reveal_seen"
        ),
        checkpointsReached: all.filter(
          (ev): ev is CheckpointReachedEvent => ev.type === "checkpoint_reached"
        ),
        checkpointsSeen: all.filter(
          (ev): ev is CheckpointSeenEvent => ev.type === "checkpoint_seen"
        ),
        checkpointWords: all.filter(
          (ev): ev is CheckpointWordsEvent => ev.type === "checkpoint_words"
        ),
        grammarRecordCompletions: all.filter(
          (ev): ev is GrammarRecordCompletedEvent => ev.type === "grammar_record_completed"
        ),
        exposures: all.filter(
          (ev): ev is SentenceExposedEvent => ev.type === "sentence_exposed"
        ),
        lessonReached: all.filter(
          (ev): ev is LessonReachedEvent => ev.type === "lesson_reached"
        ),
        all,
      } satisfies EventLogSnapshot;
    })
    .catch((err) => {
      if (snapshotPromise === promise) snapshotPromise = null;
      throw err;
    });
  snapshotPromise = promise;
  return promise;
}

/** Re-read the authoritative event store after another writer has changed it.
 *  Normal callers share the cached snapshot; recovery fences use this path
 *  after detecting progress that may have arrived through another tab. */
export function refreshEventLog(): Promise<EventLogSnapshot> {
  invalidateSnapshot();
  return loadEventLog();
}

/**
 * ACCOUNT data: stable per-account + product device identifier. Anonymous
 * uses the exact historical key, preserving legacy-mode identity.
 */
export function getDeviceId(): string {
  if (typeof window === "undefined") return "server";
  const key = accountOwnedStorageKey(DEVICE_ID_KEY);
  let id = localStore().getItem(key);
  if (!id) {
    id = ulid();
    localStore().setItem(key, id);
  }
  return id;
}

/** Pure event constructors used by atomic session transactions. Standalone
 *  append helpers below delegate to these so event shape and provenance stay
 *  byte-for-byte identical across both paths. */
export function buildReviewEvent(params: {
  concept: string;
  mode: ReviewMode;
  rating: Rating;
  payload?: ReviewStepPayload;
  /** Required for cloze modes; rejected for every other mode so a flashcard
   *  review can never leak into the cloze lane (or vice versa). */
  cloze?: ClozeReviewProvenance;
}): ReviewEvent {
  const clozeMode =
    params.mode === "cloze_typed" || params.mode === "cloze_mc";
  if (clozeMode !== (params.cloze !== undefined)) {
    throw new Error("Cloze review provenance must match the review mode");
  }
  if (params.cloze && params.cloze.cloze_item_key !== params.concept) {
    throw new Error("Cloze review concept must be its cloze_item_key");
  }
  return {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "review",
    concept: params.concept,
    lang: getEventLanguage(),
    mode: params.mode,
    rating: params.rating,
    ...(params.payload ? { payload: params.payload } : {}),
    ...(params.cloze ?? {}),
    ...clockOffsetProvenance(),
    synced: false,
  };
}

/** Append a new review event to the log. Append-only: never mutated or removed.
 *  Pass `payload: {step: true}` for a gauntlet-step event (Task 20) that
 *  should be kept for stats but excluded from FSRS replay. */
export async function appendReview(params: {
  concept: string;
  mode: ReviewMode;
  rating: Rating;
  payload?: ReviewStepPayload;
  cloze?: ClozeReviewProvenance;
}): Promise<ReviewEvent> {
  const event = buildReviewEvent(params);
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

export function buildMarkKnownEvent(params: {
  concept: string;
  lang?: string;
}): MarkKnownEvent {
  return {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "mark_known",
    concept: params.concept,
    lang: params.lang ?? getEventLanguage(),
    ...clockOffsetProvenance(),
    synced: false,
  };
}

/** Prepare bounded analytical evidence without writing it. */
export function buildAttemptEvent(params: {
  concept: string;
  payload: AttemptPayload;
}): AttemptEvent {
  if (!boundedText(params.concept, 256) || !isValidAttemptPayload(params.payload)) {
    throw new Error("Invalid attempt payload");
  }
  return {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "attempt",
    concept: params.concept,
    lang: getEventLanguage(),
    payload: params.payload,
    synced: false,
  };
}

/** Append a previously frozen attempt once, preserving an existing sync flag. */
export async function appendPreparedAttempt(event: AttemptEvent): Promise<AttemptEvent> {
  if (
    event.type !== "attempt" ||
    !boundedText(event.concept, 256) ||
    !isValidAttemptPayload(event.payload)
  ) throw new Error("Invalid attempt payload");

  const db = await getDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  let existing: AttemptEvent | undefined;
  try {
    const stored = await tx.store.get(event.id);
    if (stored !== undefined) {
      if (
        stored.type !== "attempt" ||
        stored.device !== event.device ||
        stored.ts !== event.ts ||
        stored.concept !== event.concept ||
        stored.lang !== event.lang ||
        JSON.stringify(stored.payload) !== JSON.stringify(event.payload)
      ) throw new Error("Attempt id already belongs to a different event");
      existing = stored;
    } else {
      await tx.store.add(event);
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* already completed or aborted */ }
    await tx.done.catch(() => undefined);
    throw error;
  }
  invalidateSnapshot();
  return existing ?? event;
}

/** Append bounded analytical evidence for one learner attempt. This event is
 *  observational only; schedulers must continue to consume ReviewEvent. */
export async function appendAttempt(params: {
  concept: string;
  payload: AttemptPayload;
}): Promise<AttemptEvent> {
  const event = buildAttemptEvent(params);
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/** Record analytical evidence without making the learner wait on it. Attempt
 *  telemetry must never block a Learn/Review transition; replayable review
 *  events remain the authoritative scheduling write. */
export function recordAttempt(params: {
  concept: string;
  payload: AttemptPayload;
}): void {
  void appendAttempt(params).catch(() => {
    // A later attempt can still provide useful evidence. Do not strand the
    // active card because optional analytics could not be persisted.
  });
}

/** Append a new mark_known event. Append-only, no FSRS state created/touched. */
export async function appendMarkKnown(params: {
  concept: string;
  /** Pass explicitly when marking from outside an active session — see the
   *  note on appendCustomAdd. Mirrors appendMarkUnknown, which has always
   *  accepted one. */
  lang?: string;
}): Promise<MarkKnownEvent> {
  const event = buildMarkKnownEvent(params);
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

export function buildReportErrorEvent(params: {
  concept: string;
  kind: ReportErrorKind;
  note?: string;
  grammar?: GrammarReportContext;
  card: {
    target: string;
    syns: string[];
    en?: string;
    def?: string;
    teaching_cue_en?: string;
  };
  details?: ReportDetails;
}): ReportErrorEvent {
  // The server refuses an event over 8,192 bytes: the note gives way first.
  return fitReportNote({
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "report_error",
    concept: params.concept,
    lang: getEventLanguage(),
    kind: params.kind,
    ...(params.note ? { note: params.note } : {}),
    ...(params.grammar ? { grammar: params.grammar } : {}),
    card: params.card,
    ...presentReportDetails(params.details),
    synced: false,
  });
}

export function buildMarkUnknownEvent(params: {
  concept: string;
  lang?: string;
}): MarkUnknownEvent {
  return {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "mark_unknown",
    concept: params.concept,
    lang: params.lang ?? getEventLanguage(),
    ...clockOffsetProvenance(),
    synced: false,
  };
}

/** Append a new mark_unknown event — the append-only inverse of mark_known
 *  (Bundle B Known reversibility). Pass an explicit `lang` when un-knowing
 *  from OUTSIDE an active session (e.g. an Undo toast that outlives the
 *  session, or the Settings management list); it defaults to the current
 *  event language otherwise. */
export async function appendMarkUnknown(params: {
  concept: string;
  lang?: string;
}): Promise<MarkUnknownEvent> {
  const event = buildMarkUnknownEvent(params);
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/** Load every mark_unknown event, ordered by (ts, id). Merged with the
 *  mark_known stream by scheduler.ts to derive the EFFECTIVE known set
 *  (last-writer-wins per concept). */
export async function loadMarkUnknown(): Promise<MarkUnknownEvent[]> {
  return [...(await loadEventLog()).markUnknown];
}

/** Append a new report_error event (card-error report; hides the term while
 *  the current card matches the reported fingerprint). */
export async function appendReportError(params: {
  concept: string;
  kind: ReportErrorKind;
  note?: string;
  grammar?: GrammarReportContext;
  card: {
    target: string;
    syns: string[];
    en?: string;
    def?: string;
    teaching_cue_en?: string;
  };
  details?: ReportDetails;
}): Promise<ReportErrorEvent> {
  const event = buildReportErrorEvent(params);
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

const GRAMMAR_REPORT_LESSON_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GRAMMAR_REPORT_TYPES = new Set<GrammarReportExerciseType>([
  "J2",
  "C1",
  "C3",
]);
const GRAMMAR_REPORT_TEXT_MAX_BYTES = 2 * 1024;

/** Append a grammar exercise report without feeding vocabulary-card hiding. */
export async function appendGrammarReportError(params: {
  lessonId: string;
  exerciseIndex: number;
  exerciseType: GrammarReportExerciseType;
  sentence: string;
  note: string;
}): Promise<ReportErrorEvent> {
  const sentence = params.sentence.trim();
  const note = params.note.trim();
  const byteLength = (value: string) => new TextEncoder().encode(value).byteLength;
  if (
    !GRAMMAR_REPORT_LESSON_RE.test(params.lessonId) ||
    !Number.isSafeInteger(params.exerciseIndex) ||
    params.exerciseIndex < 0 ||
    params.exerciseIndex > 10_000 ||
    !GRAMMAR_REPORT_TYPES.has(params.exerciseType) ||
    !sentence ||
    byteLength(sentence) > GRAMMAR_REPORT_TEXT_MAX_BYTES ||
    !note ||
    byteLength(note) > GRAMMAR_REPORT_TEXT_MAX_BYTES
  ) {
    throw new Error("Invalid grammar report");
  }

  const grammar: GrammarReportContext = {
    lesson_id: params.lessonId,
    exercise_index: params.exerciseIndex,
    exercise_type: params.exerciseType,
    sentence,
  };
  return appendReportError({
    concept: `grammar:${params.lessonId}:${params.exerciseIndex}`,
    kind: "other",
    note,
    grammar,
    card: { target: sentence, syns: [] },
  });
}

/** Load every report_error event, ordered by (ts, id). */
export async function loadReportErrors(): Promise<ReportErrorEvent[]> {
  return [...(await loadEventLog()).reportErrors];
}

/** Append a new report_retract event: un-report a card. Cancels every
 *  earlier report_error for the same concept+lang (see ReportRetractEvent);
 *  append-only — the original reports stay in the log untouched. */
export async function appendReportRetract(params: {
  concept: string;
}): Promise<ReportRetractEvent> {
  const event: ReportRetractEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "report_retract",
    concept: params.concept,
    lang: getEventLanguage(),
    synced: false,
  };
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/** Load every report_retract event, ordered by (ts, id). */
export async function loadReportRetracts(): Promise<ReportRetractEvent[]> {
  return [...(await loadEventLog()).reportRetracts];
}

/** Append a new custom_add event: stage a concept into the current
 *  language's "Learn now" custom lesson. Append-only — removal is a
 *  custom_remove event, never a mutation. */
export async function appendCustomAdd(params: {
  concept: string;
  source?: CustomAddSource;
  /** Pass explicitly when staging from OUTSIDE the active session — the
   *  reader is reading a document whose language is its own property and has
   *  nothing to do with whichever language the app is currently set to.
   *  Realization ids are language-scoped, so getting this wrong files a
   *  Finnish word under Swedish, where it will either fail to hydrate or
   *  hydrate something else entirely. Defaults to the current event language,
   *  which is right for search. */
  lang?: string;
  /** Chosen meaning; see CustomAddEvent.notion. */
  notion?: string;
}): Promise<CustomAddEvent> {
  const event: CustomAddEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "custom_add",
    concept: params.concept,
    lang: params.lang ?? getEventLanguage(),
    // Written only when it is not the default, so the log keeps reading the
    // same as it did before for every search-staged concept.
    ...(params.source && params.source !== "search" ? { source: params.source } : {}),
    ...(params.notion ? { notion: params.notion } : {}),
    synced: false,
  };
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/** Append a new custom_remove event: take a concept back out of the current
 *  language's "Learn now" custom lesson. */
export async function appendCustomRemove(params: {
  concept: string;
  /** Pass explicitly when un-staging from outside the active session — see
   *  the note on appendCustomAdd. A remove filed under the wrong language
   *  matches no add and silently does nothing. */
  lang?: string;
}): Promise<CustomRemoveEvent> {
  const event: CustomRemoveEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "custom_remove",
    concept: params.concept,
    lang: params.lang ?? getEventLanguage(),
    synced: false,
  };
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/** Load every custom_add/custom_remove event, ordered by (ts, id) per the
 *  replay contract. src/lib/customLesson.ts derives the "Learn now" list. */
export async function loadCustomEvents(): Promise<(CustomAddEvent | CustomRemoveEvent)[]> {
  return [...(await loadEventLog()).custom];
}

/** Legacy relevance event writer retained only for old-client compatibility. */
export async function appendSetRelevance(params: {
  lesson: string;
  theme: string;
  r: number;
}): Promise<SetRelevanceEvent> {
  const event: SetRelevanceEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "set_relevance",
    payload: { theme: params.theme, r: params.r, lesson: params.lesson },
    synced: false,
  };
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/** Append a global progress_reset event (Settings "Reset all progress").
 *  Langless/conceptless — see ProgressResetEvent. Append-only; syncs like any
 *  event and the scheduler treats the latest one's ts as the progress epoch. */
export async function appendProgressReset(): Promise<ProgressResetEvent> {
  const event: ProgressResetEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "progress_reset",
    synced: false,
  };
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}
/** Append one replay-tolerant grammar completion event. */
export async function appendGrammarLessonCompleted(params: {
  lessonId: string;
  lang?: string;
}): Promise<GrammarLessonCompletedEvent> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(params.lessonId)) {
    throw new Error("Invalid grammar lesson id");
  }
  const event: GrammarLessonCompletedEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "grammar_lesson_completed",
    lang: params.lang ?? getEventLanguage(),
    lesson_id: params.lessonId,
    synced: false,
  };
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

const GRAMMAR_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GRAMMAR_CONCEPT_RE = /^[a-z]{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EXERCISE_INSTANCE_RE = /^gex_[a-f0-9]{16}$/;

/** Append one completed teaching step. */
export async function appendGrammarStepCompleted(params: {
  sessionId: string;
  lessonId: string;
  lessonRevision: string;
  conceptId: string;
  stepId: string;
  stepIndex: number;
  facetIds: string[];
  exampleSentenceIds: string[];
  completedAt?: string;
  lang?: string;
}): Promise<GrammarStepCompletedEvent> {
  if (!GRAMMAR_SLUG_RE.test(params.lessonId) || !GRAMMAR_CONCEPT_RE.test(params.conceptId)) {
    throw new Error("Invalid grammar step identity");
  }
  // Idempotent per session and step (Paja 511): a retried or restored lesson
  // completion never records the same step twice.
  const snapshot = await loadEventLog();
  const existing = snapshot.grammarSteps.find(
    (event) =>
      event.session_id === params.sessionId &&
      event.lesson_id === params.lessonId &&
      event.step_id === params.stepId
  );
  if (existing) return existing;
  const event: GrammarStepCompletedEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "grammar_step_completed",
    lang: params.lang ?? getEventLanguage(),
    session_id: params.sessionId,
    lesson_id: params.lessonId,
    lesson_revision: params.lessonRevision,
    concept_id: params.conceptId,
    step_id: params.stepId,
    step_index: params.stepIndex,
    facet_ids: [...params.facetIds],
    example_sentence_ids: [...params.exampleSentenceIds],
    completed_at: params.completedAt ?? eventTimestamp(),
    synced: false,
  };
  return insertUniqueEvent(
    event,
    (candidate) =>
      candidate.type === "grammar_step_completed" &&
      candidate.session_id === params.sessionId &&
      candidate.lesson_id === params.lessonId &&
      candidate.step_id === params.stepId
  );
}

/**
 * Insert `event` unless an event matching `same` is already stored, in one
 * readwrite transaction. IndexedDB runs readwrite transactions on a store one
 * at a time, across tabs too, so two tabs finishing the same lesson session
 * cannot both insert (Paja 511). The snapshot check before it is only the
 * fast path. Returns the stored event.
 */
async function insertUniqueEvent<T extends AnyEvent>(event: T, same: (candidate: AnyEvent) => boolean, owner?: EventOwner): Promise<T> {
  const db = await getDB(owner);
  assertEventOwner(owner);
  const tx = db.transaction(STORE_NAME, "readwrite");
  let existing: T | undefined;
  try {
    existing = (await tx.store.getAll()).find(same) as T | undefined;
    assertEventOwner(owner);
    if (!existing) await tx.store.add(event);
    assertEventOwner(owner);
    await tx.done;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // The failed request may have already aborted the transaction.
    }
    await tx.done.catch(() => undefined);
    throw error;
  }
  assertEventOwner(owner);
  if (existing) return existing;
  invalidateSnapshot();
  return event;
}

/** Append one grammar exercise attempt. */
export async function appendGrammarAttempt(params: {
  sessionId: string;
  presentationId: string;
  exerciseInstanceId: string;
  sentenceId: string;
  sentenceRevisionId: string;
  conceptIds: string[];
  facetIds: string[];
  answerMode: GrammarAnswerMode;
  outcome: "correct" | "incorrect" | "revealed";
  firstAttempt: boolean;
  assisted: boolean;
  explanationOpened: boolean;
  hintLevel?: number;
  retryCount: number;
  responseMs: number;
  attemptedAt?: string;
  lang?: string;
  /**
   * One record per (session, presentation): a second write with the same two
   * ids stores nothing and returns the first record. The Guided session
   * writes its attempts this way, so a write repeated after a reload or a
   * failed save leaves one record.
   */
  oncePerPresentation?: boolean;
}, owner?: EventOwner): Promise<GrammarAttemptEvent> {
  assertEventOwner(owner);
  if (!EXERCISE_INSTANCE_RE.test(params.exerciseInstanceId)) {
    throw new Error("Invalid grammar exercise instance id");
  }
  if (!SENTENCE_ID_RE.test(params.sentenceId) || !SENTENCE_REVISION_ID_RE.test(params.sentenceRevisionId)) {
    throw new Error("Invalid grammar attempt sentence identity");
  }
  if (!params.conceptIds.length) throw new Error("A grammar attempt needs at least one concept");
  const event: GrammarAttemptEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "grammar_attempt",
    lang: params.lang ?? getEventLanguage(),
    session_id: params.sessionId,
    presentation_id: params.presentationId,
    exercise_instance_id: params.exerciseInstanceId,
    sentence_id: params.sentenceId,
    sentence_revision_id: params.sentenceRevisionId,
    concept_ids: [...params.conceptIds],
    facet_ids: [...params.facetIds],
    answer_mode: params.answerMode,
    outcome: params.outcome,
    first_attempt: params.firstAttempt,
    assisted: params.assisted,
    explanation_opened: params.explanationOpened,
    ...(params.hintLevel ? { hint_level: params.hintLevel } : {}),
    retry_count: params.retryCount,
    response_ms: params.responseMs,
    attempted_at: params.attemptedAt ?? eventTimestamp(),
    synced: false,
  };
  if (params.oncePerPresentation || owner) {
    return insertUniqueEvent(
      event,
      (candidate) =>
        params.oncePerPresentation === true &&
        candidate.type === "grammar_attempt" &&
        candidate.lang === event.lang &&
        candidate.session_id === event.session_id &&
        candidate.presentation_id === event.presentation_id,
      owner
    );
  }
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/**
 * Record that the learner met a grammar point: one record per language and
 * point. Writing it again stores nothing and returns the first record.
 */
export async function appendGrammarPointMet(params: {
  pointId: string;
  metAt?: string;
  lang?: string;
}, owner?: EventOwner): Promise<GrammarPointMetEvent> {
  assertEventOwner(owner);
  if (!GRAMMAR_SLUG_RE.test(params.pointId)) throw new Error("Invalid grammar point id");
  const event: GrammarPointMetEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "grammar_point_met",
    lang: params.lang ?? getEventLanguage(),
    point_id: params.pointId,
    met_at: params.metAt ?? eventTimestamp(),
    synced: false,
  };
  return insertUniqueEvent(
    event,
    (candidate) =>
      candidate.type === "grammar_point_met" &&
      candidate.lang === event.lang &&
      candidate.point_id === event.point_id,
    owner
  );
}

/**
 * Record a grammar point learned in a Guided lesson: one record per language
 * and point. Writing it again stores nothing and returns the first record.
 */
export async function appendGrammarPointLearned(params: {
  pointId: string;
  learnedAt?: string;
  lang?: string;
}, owner?: EventOwner): Promise<GrammarPointLearnedEvent> {
  assertEventOwner(owner);
  if (!GRAMMAR_SLUG_RE.test(params.pointId)) throw new Error("Invalid grammar point id");
  const event: GrammarPointLearnedEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "grammar_point_learned",
    lang: params.lang ?? getEventLanguage(),
    point_id: params.pointId,
    via: "guided",
    learned_at: params.learnedAt ?? eventTimestamp(),
    synced: false,
  };
  return insertUniqueEvent(
    event,
    (candidate) =>
      candidate.type === "grammar_point_learned" &&
      candidate.lang === event.lang &&
      candidate.point_id === event.point_id,
    owner
  );
}

/** Append one revisioned lesson completion. Idempotent by coverage transition id. */
export async function appendGrammarLessonCompletedV2(params: {
  sessionId: string;
  lessonId: string;
  lessonRevision: string;
  primaryConceptId: string;
  coveredFacets: string[];
  coverageTransitionId: string;
  baseConceptStateRevision: number;
  completedAt?: string;
  lang?: string;
  /** Marks a completion by test-out; the key is left out otherwise. */
  testedOut?: boolean;
}): Promise<GrammarLessonCompletedV2Event> {
  if (!GRAMMAR_SLUG_RE.test(params.lessonId) || !GRAMMAR_CONCEPT_RE.test(params.primaryConceptId)) {
    throw new Error("Invalid grammar lesson identity");
  }
  const snapshot = await loadEventLog();
  const existing = snapshot.grammarLessonCompletions.find(
    (event) => event.coverage_transition_id === params.coverageTransitionId
  );
  if (existing) return existing;
  const event: GrammarLessonCompletedV2Event = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "grammar_lesson_completed_v2",
    lang: params.lang ?? getEventLanguage(),
    session_id: params.sessionId,
    lesson_id: params.lessonId,
    lesson_revision: params.lessonRevision,
    primary_concept_id: params.primaryConceptId,
    covered_facets: [...params.coveredFacets],
    completed_at: params.completedAt ?? eventTimestamp(),
    coverage_transition_id: params.coverageTransitionId,
    base_concept_state_revision: params.baseConceptStateRevision,
    ...(params.testedOut ? { tested_out: true as const } : {}),
    synced: false,
  };
  return insertUniqueEvent(
    event,
    (candidate) =>
      candidate.type === "grammar_lesson_completed_v2" &&
      candidate.coverage_transition_id === params.coverageTransitionId
  );
}

/**
 * Append a continuation record completion. Idempotent per session and
 * record: a retried finish does not duplicate evidence.
 */
export async function appendGrammarRecordCompleted(params: {
  sessionId: string;
  recordId: string;
  curriculumId: string;
  exercisedFacets: string[];
  exerciseInstanceIds: string[];
  completedAt?: string;
  lang?: string;
}): Promise<GrammarRecordCompletedEvent> {
  if (!/^cr-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(params.recordId) || params.exercisedFacets.length === 0) {
    throw new Error("Invalid grammar record completion");
  }
  const snapshot = await loadEventLog();
  const existing = snapshot.grammarRecordCompletions.find(
    (event) => event.session_id === params.sessionId && event.record_id === params.recordId
  );
  if (existing) return existing;
  const event: GrammarRecordCompletedEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "grammar_record_completed",
    lang: params.lang ?? getEventLanguage(),
    session_id: params.sessionId,
    record_id: params.recordId,
    curriculum_id: params.curriculumId,
    exercised_facets: [...params.exercisedFacets],
    exercise_instance_ids: [...params.exerciseInstanceIds],
    completed_at: params.completedAt ?? eventTimestamp(),
    synced: false,
  };
  const db = await getDB();
  await db.put(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/**
 * U for a language: every pathway with a frontier pathway_unlock event (a
 * set). Rollout unlocks are ignored, local or synced; the log keeps them, but they never unlock anything.
 */
export function unlockedPathwaySet(snapshot: Pick<EventLogSnapshot, "pathwayUnlocks">, lang: string): Set<string> {
  return new Set(snapshot.pathwayUnlocks.filter((ev) => ev.lang === lang && ev.source !== "rollout").map((ev) => ev.pathway_id));
}

/** Pathways whose reveal was already shown on some device, for a language. */
export function revealedPathwaySet(snapshot: Pick<EventLogSnapshot, "pathwayRevealsSeen">, lang: string): Set<string> {
  return new Set(snapshot.pathwayRevealsSeen.filter((ev) => ev.lang === lang).map((ev) => ev.pathway_id));
}

/**
 * Record the pathways one gating evaluation released (§4.3). Pathways already
 * in U are skipped, so a repeated evaluation writes nothing; several unlocks
 * in one evaluation share a batch_id.
 */
export async function appendPathwayUnlocks(params: {
  lang: string;
  contentVersion: string;
  frontierIndex: number;
  frontierP: number;
  unlocks: readonly { pathwayId: string; source: "frontier"; thresholdP: number; releaseIndex: number }[];
}): Promise<PathwayUnlockEvent[]> {
  const snapshot = await loadEventLog();
  const already = unlockedPathwaySet(snapshot, params.lang);
  const fresh = params.unlocks.filter((unlock) => !already.has(unlock.pathwayId));
  if (fresh.length === 0) return [];
  const batchId = fresh.length > 1 ? ulid() : undefined;
  const finite = (value: number) => (Number.isFinite(value) ? value : null);
  const events: PathwayUnlockEvent[] = fresh.map((unlock) => ({
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "pathway_unlock",
    lang: params.lang,
    pathway_id: unlock.pathwayId,
    source: unlock.source,
    content_version: params.contentVersion,
    frontier_index: params.frontierIndex,
    frontier_p: finite(params.frontierP),
    threshold_p: finite(unlock.thresholdP),
    release_index: unlock.releaseIndex,
    ...(batchId ? { batch_id: batchId } : {}),
    synced: false,
  }));
  const db = await getDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  for (const event of events) await tx.store.put(event);
  await tx.done;
  invalidateSnapshot();
  return events;
}

/** Record that this device showed a pathway's reveal (idempotent per pathway). */
export async function appendPathwayRevealSeen(params: { lang: string; pathwayId: string }): Promise<void> {
  const snapshot = await loadEventLog();
  if (revealedPathwaySet(snapshot, params.lang).has(params.pathwayId)) return;
  const event: PathwayRevealSeenEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "pathway_reveal_seen",
    lang: params.lang,
    pathway_id: params.pathwayId,
    synced: false,
  };
  const db = await getDB();
  await db.put(STORE_NAME, event);
  invalidateSnapshot();
}

/** The byte budget one checkpoint event may use, under the server's 8,192. */
export const CHECKPOINT_EVENT_BUDGET = 7600;

const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * Split words so that each event carrying them stays within the budget: the
 * first slice fills what the reached event leaves, and the rest go in
 * checkpoint_words parts.
 */
export function packCheckpointWords(words: readonly string[], firstBudget: number, partBudget: number): string[][] {
  const slices: string[][] = [[]];
  let used = 2; // "[]"
  let budget = firstBudget;
  for (const word of words) {
    const cost = jsonBytes(word) + 1;
    if (used + cost > budget && slices[slices.length - 1].length > 0) {
      slices.push([]);
      used = 2;
      budget = partBudget;
    }
    slices[slices.length - 1].push(word);
    used += cost;
  }
  return slices;
}

/**
 * Record lakes the learner reached (§5.2): one checkpoint_reached per lake,
 * plus checkpoint_words parts when a lake's words don't fit. A lake whose
 * lake_key is already in the log, from any device, is skipped, so a repeated
 * evaluation writes nothing. Several lakes reached at once share a batch_id.
 *
 * The log orders events by (ts, id), and ULIDs minted in the same millisecond
 * aren't monotonic. So a batch shares one timestamp, and takes its ids already
 * sorted in lake order: replay then sees the lakes in lake order.
 */
export async function appendCheckpointsReached(
  lakes: readonly Omit<CheckpointReachedEvent, "id" | "device" | "ts" | "type" | "words_parts" | "batch_id" | "synced">[]
): Promise<CheckpointReachedEvent[]> {
  const snapshot = await loadEventLog();
  const known = new Set(snapshot.checkpointsReached.map((ev) => ev.lake_key));
  const fresh = lakes.filter((lake) => !known.has(lake.lake_key)).sort((a, b) => a.lake_index - b.lake_index);
  if (fresh.length === 0) return [];
  const batchId = fresh.length > 1 ? ulid() : undefined;
  const device = getDeviceId();
  const ts = eventTimestamp();
  const ids = fresh.map(() => ulid()).sort();
  const written: AnyEvent[] = [];
  const reached: CheckpointReachedEvent[] = [];
  for (const [position, lake] of fresh.entries()) {
    const base: CheckpointReachedEvent = {
      id: ids[position],
      device,
      ts,
      type: "checkpoint_reached",
      ...lake,
      words: [],
      ...(batchId ? { batch_id: batchId } : {}),
      synced: false,
    };
    const [first, ...parts] = packCheckpointWords(
      lake.words,
      CHECKPOINT_EVENT_BUDGET - jsonBytes({ ...base, words_parts: 99 }),
      CHECKPOINT_EVENT_BUDGET - jsonBytes({
        id: base.id, device, ts: base.ts, type: "checkpoint_words", lang: lake.lang, lake_key: lake.lake_key, reached_id: base.id, part: 99, words: [],
      }),
    );
    const event: CheckpointReachedEvent = { ...base, words: first, ...(parts.length ? { words_parts: parts.length } : {}) };
    reached.push(event);
    written.push(event);
    parts.forEach((words, i) => written.push({
      id: ulid(),
      device,
      ts: eventTimestamp(),
      type: "checkpoint_words",
      lang: lake.lang,
      lake_key: lake.lake_key,
      reached_id: base.id,
      part: i + 1,
      words,
      synced: false,
    }));
  }
  const db = await getDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  for (const event of written) await tx.store.put(event);
  await tx.done;
  invalidateSnapshot();
  return reached;
}

/** Record that this device showed a lake's moment (idempotent per lake_key). */
export async function appendCheckpointSeen(params: { lang: string; lakeKey: string }): Promise<void> {
  const snapshot = await loadEventLog();
  if (snapshot.checkpointsSeen.some((ev) => ev.lake_key === params.lakeKey)) return;
  const event: CheckpointSeenEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "checkpoint_seen",
    lang: params.lang,
    lake_key: params.lakeKey,
    synced: false,
  };
  const db = await getDB();
  await db.put(STORE_NAME, event);
  invalidateSnapshot();
}

/** Append one concept scheduling event. Idempotent by deterministic transition id. */
export async function appendGrammarConceptReviewCompleted(
  params: Omit<GrammarConceptReviewCompletedEvent, "id" | "device" | "ts" | "type" | "synced">
): Promise<GrammarConceptReviewCompletedEvent> {
  if (!GRAMMAR_CONCEPT_RE.test(params.concept_id)) {
    throw new Error("Invalid grammar concept id");
  }
  const snapshot = await loadEventLog();
  const existing = snapshot.grammarReviews.find(
    (event) => event.transition_id === params.transition_id
  );
  if (existing) return existing;
  const event: GrammarConceptReviewCompletedEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "grammar_concept_review_completed",
    ...params,
    synced: false,
  };
  const db = await getDB();
  await db.put(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/**
 * Append visibility-boundary exposure evidence. Cloze and grammar both emit
 * this when a sentence becomes visible; it is independent of attempts and of
 * any scheduling capability.
 */
export async function appendSentenceExposed(params: {
  sessionId: string;
  presentationId: string;
  sentenceId: string;
  sentenceRevisionId: string;
  noveltyKey: string;
  sourceMode: SentenceExposureSource;
  conceptIds?: string[];
  facetIds?: string[];
  lang?: string;
}): Promise<SentenceExposedEvent> {
  if (!params.sessionId || !params.presentationId) {
    throw new Error("Sentence exposure needs a session and presentation id");
  }
  if (!/^sent[_][A-Za-z0-9._:-]+$/.test(params.sentenceId)) {
    throw new Error("Invalid exposed sentence id");
  }
  if (!/^srev_[A-Za-z0-9._:-]+$/.test(params.sentenceRevisionId)) {
    throw new Error("Invalid exposed sentence revision id");
  }
  if (!/^[a-f0-9]{64}$/.test(params.noveltyKey)) {
    throw new Error("Invalid exposure novelty key");
  }
  const event: SentenceExposedEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "sentence_exposed",
    lang: params.lang ?? getEventLanguage(),
    session_id: params.sessionId,
    presentation_id: params.presentationId,
    sentence_id: params.sentenceId,
    sentence_revision_id: params.sentenceRevisionId,
    novelty_key: params.noveltyKey,
    source_mode: params.sourceMode,
    ...(params.conceptIds?.length ? { concept_ids: [...params.conceptIds] } : {}),
    ...(params.facetIds?.length ? { facet_ids: [...params.facetIds] } : {}),
    exposed_at: eventTimestamp(),
    synced: false,
  };
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/** Load every progress_reset event, ordered by (ts, id). The scheduler takes
 *  the LATEST as the progress epoch (see scheduler.ts progressEpoch). */
export async function loadProgressResets(): Promise<ProgressResetEvent[]> {
  return [...(await loadEventLog()).progressResets];
}

/** Load every event in the log, ordered by (ts, id) per the replay contract. */
export async function loadAll(): Promise<ReviewEvent[]> {
  return [...(await loadEventLog()).reviews];
}

/** Load every mark_known event, ordered by (ts, id). Used by scheduler.ts to
 *  build `knownMarkedSet` — a parallel "known" signal that never touches
 *  FSRS card state. */
export async function loadMarkKnown(): Promise<MarkKnownEvent[]> {
  return [...(await loadEventLog()).markKnown];
}

/**
 * Sync support (src/lib/sync.ts). Kept in this module because it shares the
 * IndexedDB connection/schema with the rest of the event log.
 */

/** Number of events in the active account/product IndexedDB namespace. */
export async function countRawEvents(): Promise<number> {
  return (await getDB()).count(STORE_NAME);
}

/**
 * Read one primary-key-ordered event batch without materializing the full log.
 * `afterId` is the last committed migration checkpoint and is excluded.
 */
export async function loadRawBatch(
  afterId: string | null,
  limit: number
): Promise<AnyEvent[]> {
  if (limit <= 0) return [];
  const db = await getDB();
  const tx = db.transaction(STORE_NAME, 'readonly');
  const range = afterId === null ? undefined : IDBKeyRange.lowerBound(afterId, true);
  const events: AnyEvent[] = [];
  let cursor = await tx.store.openCursor(range);
  while (cursor && events.length < limit) {
    events.push(cursor.value);
    cursor = await cursor.continue();
  }
  await tx.done;
  return events;
}

/** All locally stored events (any type), ordered by (ts, id). */
export async function loadAllRaw(): Promise<AnyEvent[]> {
  return [...(await loadEventLog()).all];
}

/** Events not yet pushed to the server, in order. Quarantined events are
 *  excluded: they stay in local history and keep feeding replay, but they are
 *  out of the push queue permanently so one rejected event cannot wedge it. */
export async function loadUnsynced(): Promise<AnyEvent[]> {
  // Lake events sync with the next build (on by default; its ingest migrations
  // are live). Under the kill switch they stay on the device, even with the
  // device override: an older server would reject them as unknown types.
  const lakes = lakeEventsSyncEnabled();
  return (await loadEventLog()).all.filter((ev) =>
    !ev.synced && !ev.quarantined && (lakes || !LAKE_EVENT_TYPES.has(ev.type))
  );
}

/** The lake checkpoint event types (LAKE-CHECKPOINTS §5.2). */
// checkpoint_sentences (r2.6) needs its own ingest migration (20260928090000) applied too before this
// switch lets lake events sync.
export const LAKE_EVENT_TYPES: ReadonlySet<string> = new Set([
  "checkpoint_reached", "checkpoint_seen", "checkpoint_words", "checkpoint_sentences",
]);

/** Enable only after the point-event ingest migration and release gate pass. */
export const GUIDED_POINT_EVENTS_SYNC_ENABLED: boolean = false;

export function filterGuidedPointEventsForPush(events: AnyEvent[], enabled: boolean): AnyEvent[] {
  return enabled ? events : events.filter(({ type }) => type !== "grammar_point_met" && type !== "grammar_point_learned");
}

/** Every locally quarantined event, in order. Surfaced by Settings and by the
 *  non-blocking sync notice; never pushed. */
export async function loadQuarantined(): Promise<AnyEvent[]> {
  return (await loadEventLog()).all.filter((ev) => ev.quarantined !== undefined);
}

/**
 * Park events the server rejected for a per-event validation reason.
 *
 * Push is a batch RPC and `ingest_events` fails the WHOLE batch on the first
 * bad event, so before this existed a single unsyncable event blocked every
 * later event forever (incident 2026-07-21, "event 12: timestamp out of
 * range"). Quarantining is deliberately local-only and non-destructive: the
 * event keeps its place in the append-only log and in FSRS replay, it simply
 * stops being offered to the server.
 */
export async function quarantineEvents(
  ids: string[],
  reason: string
): Promise<number> {
  if (ids.length === 0) return 0;
  const at = new Date().toISOString();
  const bounded = reason.slice(0, 1024);
  const db = await getDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  let parked = 0;
  for (const id of ids) {
    const existing = await tx.store.get(id);
    if (!existing || existing.quarantined) continue;
    await tx.store.put({ ...existing, quarantined: { at, reason: bounded } });
    parked++;
  }
  await tx.done;
  if (parked > 0) invalidateSnapshot();
  return parked;
}

/**
 * Permanently drop parked events. Returns the number removed.
 *
 * The escape hatch for an event the server will never accept. Quarantine keeps
 * such an event out of the way but never removes it, so the "set aside" notice
 * persists forever with no way to act on it — which is exactly what happened
 * with a malformed `attempt`. The event is already unsyncable, so discarding it
 * loses nothing that was not already lost; it just stops the nagging.
 */
export async function discardQuarantined(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const db = await getDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  let removed = 0;
  for (const id of ids) {
    const existing = await tx.store.get(id);
    if (existing?.quarantined) {
      await tx.store.delete(id);
      removed++;
    }
  }
  await tx.done;
  if (removed > 0) invalidateSnapshot();
  return removed;
}

/**
 * Un-park quarantined events so the next push retries them.
 *
 * Quarantine is sticky by design — a permanently invalid event must not block
 * the queue forever. But most quarantines are not the EVENT's fault: an event
 * type the client emits and the server's allowlist has not learned yet parks
 * every instance, and stays parked after the server is fixed, because nothing
 * ever reconsiders a parked event.
 *
 * Returns the number released. Safe to call when nothing is parked.
 */
export async function releaseQuarantined(): Promise<number> {
  const db = await getDB();
  const parked = (await loadEventLog()).all.filter(
    (ev) => ev.quarantined !== undefined
  );
  if (parked.length === 0) return 0;
  const tx = db.transaction(STORE_NAME, "readwrite");
  for (const ev of parked) {
    const { quarantined: _quarantined, ...rest } = ev;
    await tx.store.put({ ...rest, synced: false } as AnyEvent);
  }
  await tx.done;
  invalidateSnapshot();
  return parked.length;
}

/** Mark a batch of local events (by id) as synced after a successful push. */
export async function markSynced(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  for (const id of ids) {
    const existing = await tx.store.get(id);
    if (existing && !existing.synced) {
      await tx.store.put({ ...existing, synced: true });
    }
  }
  await tx.done;
  invalidateSnapshot();
}

/** Mirror of the server write boundary's timestamp window (see
 *  syncValidation.ts and supabase/migrations/20260720220000_*.sql). An event
 *  outside this window is rejected by `ingest_events` and can never sync. */
export const EARLIEST_EVENT_MS = Date.parse("2020-01-01T00:00:00.000Z");
export const EVENT_FUTURE_ALLOWANCE_MS = 48 * 60 * 60 * 1000;

const OFFSET_BEARING_TYPES = new Set(["review", "mark_known", "mark_unknown"]);

export interface TimestampHealResult {
  scanned: number;
  repaired: number;
  repairedIds: string[];
  /** Repaired events whose timestamp quarantine was lifted, returning them to
   *  the push queue. Normally 0 — heal runs before push. */
  requeued: number;
}

/**
 * STARTUP HEAL for events poisoned by the old warped clock (incident
 * 2026-07-21).
 *
 * Before the fast-forward offset became a pure scheduling lens, every event
 * appended under warp was stamped `Date.now() + offset`. Those events are
 * permanently unsyncable — `ingest_events` rejects anything newer than real
 * now + 48h — and because push is all-or-nothing and Danger Zone "reset" only
 * APPENDS a progress_reset, no in-app action could ever clear them. Devices
 * that studied under warp are wedged until their local log is repaired.
 *
 * The repair is loss-free and replay-preserving. For a future-dated event we
 * recover the offset that must have produced it and rewrite the event into the
 * NEW representation — real `ts` plus explicit `clock_offset_days` — chosen so
 * that `ts + clock_offset_days` equals the original stamp exactly. FSRS replay
 * therefore produces bit-identical card state before and after the heal, while
 * the event becomes a truthful, in-range, pushable record.
 *
 * Events that cannot be expressed that way (offset beyond the supported range,
 * an event type that carries no offset, an unparseable or pre-2020 stamp) are
 * clamped into the valid window instead. Ids are never touched, so server-side
 * dedup and cross-device union are unaffected.
 *
 * Idempotent: a second run finds nothing to repair. Runs on every boot rather
 * than behind a one-shot flag, so a wedged device heals on a plain reload with
 * no devtools work.
 */
export async function healOutOfRangeEventTimestamps(
  nowMs: number = Date.now()
): Promise<TimestampHealResult> {
  const all = (await loadEventLog()).all;
  const latestAllowed = nowMs + EVENT_FUTURE_ALLOWANCE_MS;
  const pending: AnyEvent[] = [];
  let requeued = 0;

  /**
   * Lift a quarantine the repair has just invalidated.
   *
   * SyncBoot heals before it pushes, so normally a poisoned event is fixed
   * before the server ever sees it. But if a heal fails on one boot (the call
   * is deliberately non-fatal) the push that follows parks the event, and
   * without this it would stay parked forever even though the next boot
   * repairs it. Only timestamp rejections are lifted — those are exactly the
   * ones this repair addresses. Any other reason (an invalid attempt, say) is
   * untouched by a `ts` rewrite, so re-queueing it would just earn the same
   * rejection again.
   */
  function requeueIfTimestampParked<T extends AnyEvent>(ev: T): T {
    if (!ev.quarantined || !/timestamp/i.test(ev.quarantined.reason)) return ev;
    const { quarantined: _lifted, ...rest } = ev;
    requeued++;
    return rest as T;
  }

  for (const ev of all) {
    // never rewrite an event the server already accepted. The
    // warp poison this repairs only ever came from LOCAL appends; a synced
    // event passed the server's window when it was ingested, so if it now
    // looks future-dated the device clock is behind, and rewriting it would
    // silently diverge the local copy from the server's (it keeps synced:true).
    if (ev.synced === true) continue;
    const parsed = Date.parse(ev.ts);
    const unparseable = Number.isNaN(parsed);
    if (!unparseable && parsed <= latestAllowed && parsed >= EARLIEST_EVENT_MS) {
      continue;
    }

    if (unparseable) {
      pending.push({ ...ev, ts: new Date(nowMs).toISOString() });
      continue;
    }
    if (parsed < EARLIEST_EVENT_MS) {
      pending.push({ ...ev, ts: new Date(EARLIEST_EVENT_MS).toISOString() });
      continue;
    }

    // Future-dated: fold the warp out of `ts` and into explicit provenance.
    const shiftDays = Math.ceil((parsed - nowMs) / DAY_MS);
    const existingOffset =
      "clock_offset_days" in ev && isValidClockOffsetDays(ev.clock_offset_days)
        ? ev.clock_offset_days
        : 0;
    const totalOffset = existingOffset + shiftDays;
    const recoverable =
      OFFSET_BEARING_TYPES.has(ev.type) &&
      totalOffset <= MAX_OFFSET_DAYS &&
      parsed - shiftDays * DAY_MS >= EARLIEST_EVENT_MS;

    if (recoverable) {
      pending.push({
        ...ev,
        ts: new Date(parsed - shiftDays * DAY_MS).toISOString(),
        clock_offset_days: totalOffset,
      } as AnyEvent);
    } else {
      const { clock_offset_days: _dropped, ...rest } = ev as AnyEvent & {
        clock_offset_days?: number;
      };
      pending.push({ ...rest, ts: new Date(nowMs).toISOString() } as AnyEvent);
    }
  }

  if (pending.length === 0) {
    // Nothing was rewritten, so no quarantine could have been lifted either.
    return { scanned: all.length, repaired: 0, repairedIds: [], requeued: 0 };
  }

  const db = await getDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  for (const ev of pending) await tx.store.put(requeueIfTimestampParked(ev));
  await tx.done;
  invalidateSnapshot();
  return {
    scanned: all.length,
    repaired: pending.length,
    repairedIds: pending.map((ev) => ev.id),
    requeued,
  };
}

/**
 * Strip local-only bookkeeping fields before sending an event over the wire.
 *
 * TB2 B: a report_error or report_retract leaves as a sanitized COPY
 * (reportPrivacy.ts); the stored record is never rewritten. This single-event
 * form has no report history, so a Reader retract it cannot map gets an
 * opaque concept of its own; the push paths use toWireBatch with the stored
 * report history so a Reader retract keeps cancelling its reports.
 */
export function toWireFormat(ev: AnyEvent): WireEvent {
  return sanitizeOutboundEvent(stripLocalFields(ev)) as unknown as WireEvent;
}

/** One push batch in wire form. `reportHistory` is this namespace's stored
 *  report_error log (loadReportHistory), used only to map a Reader retract to
 *  the opaque concepts of the reports it cancels. Inputs are never mutated. */
export function toWireBatch(
  events: readonly AnyEvent[],
  reportHistory: readonly AnyEvent[] = []
): WireEvent[] {
  const history = reportHistory as unknown as readonly Record<string, unknown>[];
  return events.map(
    (ev) => sanitizeOutboundEvent(stripLocalFields(ev), history) as unknown as WireEvent
  );
}

/** Every stored report_error of the active namespace, in (ts, id) order. */
export async function loadReportHistory(): Promise<ReportErrorEvent[]> {
  return [...(await loadEventLog()).reportErrors];
}

function stripLocalFields(ev: AnyEvent): Record<string, unknown> {
  const { synced: _synced, quarantined: _quarantined, ...rest } = ev;
  return rest as unknown as Record<string, unknown>;
}

/**
 * Insert an event pulled from the server if not already present locally.
 * Pulled events are marked synced: true (they already live on the server).
 * Append-only union, deduped by id — never overwrites an existing event.
 */
export async function insertIfMissing(ev: WireEvent): Promise<boolean> {
  const db = await getDB();
  const existing = await db.get(STORE_NAME, ev.id);
  if (existing) return false;
  await db.add(STORE_NAME, { ...ev, synced: true } as AnyEvent);
  invalidateSnapshot();
  return true;
}

/** Insert a pulled batch as one atomic append-only union. Each id is checked
 *  inside the same readwrite transaction, so duplicate server entries and
 *  events already present locally are skipped without overwriting either. */
export async function insertManyIfMissing(events: WireEvent[]): Promise<number> {
  if (events.length === 0) return 0;
  const db = await getDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  let inserted = 0;
  for (const ev of events) {
    const existing = await tx.store.get(ev.id);
    if (existing) continue;
    await tx.store.add({ ...ev, synced: true } as AnyEvent);
    inserted++;
  }
  await tx.done;
  if (inserted > 0) invalidateSnapshot();
  return inserted;
}

/** Append one locally created event through the shared store and invalidate its snapshot. */
export async function appendLocalEvent(ev: AnyEvent): Promise<void> {
  const db = await getDB();
  await db.add(STORE_NAME, ev);
  invalidateSnapshot();
}

/** Account-bound session transitions share the existing durable event database. */
let sessionCheckpointStore: ReturnType<typeof createCheckpointStore> | null = null;
export function getSessionCheckpointStore() {
  sessionCheckpointStore ??= createCheckpointStore({
    database: getDB,
    owner: () => ({ product: PRODUCT.id, accountId: getActiveAccountId() }),
    onEventsCommitted: invalidateSnapshot,
  });
  return sessionCheckpointStore;
}
