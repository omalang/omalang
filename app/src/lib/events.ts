import { localInstalled, validInstalledJournal, validTarget } from "./installedIdentity";
import { InstalledMoveError } from "./installedMoveLock";
import { START_FRESH_MARKER_KEY } from "./startFreshMarker";
import { PROGRESS_EVENT_TYPES, resetEpochFor } from "@/lib/progressBoundary";
import { eventsForAccount } from "./guestMoveEvents";
import {
  createCheckpointStore, isPatternSlotMode, readProjectionScope, type CheckpointDatabase,
  type QuarantinedCheckpointRow, type StoredCheckpointRow,
} from "./checkpointStore";
import type { CheckpointContext } from "./checkpointIdentity";
import { fitReportNote, type ReportScreen } from "./reportReasons";
import { sanitizeOutboundEvent } from "./reportPrivacy";
import type { FeedbackLook } from "./feedback";
import { syncInstance } from "./newCourseData";
import { PRODUCT } from "./product";
import { openDB, type IDBPDatabase, type IDBPObjectStore } from "idb";
import { ulid } from "./ulid";
import { lakeEventsSyncEnabled } from "./nextBuild";
import { accountsConfigured } from "./previewBuild";
import { getStoredLanguage } from "./content";
import { DAY_MS, MAX_OFFSET_DAYS, getClockOffsetDays } from "./clock";
import { boundedResponseMs, clampLegacyGrammarResponseMs } from "./responseTime";
import { GRAMMAR_SENTENCE_ID_RE } from "./grammarContracts";
import { MAX_HINT_LEVEL } from "./clozeHint";
import {
  accountChanges,
  accountOwnedStorageKey,
  getActiveAccountId,
  ANONYMOUS_ACCOUNT_ID,
  eventDatabaseName,
  forgetEventDatabase,
  oldCourseDatabaseName,
  rememberEventDatabase,
  type LocalAccountId,
} from "./localNamespace";
import { localStore, readPersistedLocalItem } from "./safeStorage";
import { isModeSetting, isSyncedSetting, type ModeSetting, type SyncedSetting } from "./syncSettings";

/**
 * Append-only progress event log (see ../../docs/event-log.md).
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
 * Review sessions in mc/typed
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

/** Event timestamps and ids use the wall clock. Scheduling offsets are stored separately. */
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
 *  event can never wedge the rest again. Never sent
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

/** User-reported card error: "Wrong Translation",
 *  "Wrong Synonym", or "Other" with free text. Reporting REMOVES the term
 *  from the system until resolved: the event carries a fingerprint of the
 *  card as seen (target + sorted synonyms), and the term stays hidden for
 *  this language while the CURRENT card still matches that fingerprint —
 *  so shipping a content fix automatically restores it, and an unfixed
 *  card stays hidden forever. Reports sync like any event, so once the
 *  GitHub sync is active they land in the progress repo for maintainer
 *  review; until then they're listed in /settings. */
export type ReportErrorKind =
  | "wrong_translation"
  | "wrong_synonym"
  | "too_early"
  /** The entry should not be a taught concept at all — a sentence, a fragment,
   *  foreign text, an artifact. Raised from the calibrator, where concepts are
   *  read in isolation and the question "is this even a word worth teaching?"
   *  is answerable in a way it is not while reviewing a deck. */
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

/** Report a problem:
 *  the screen, stable reason codes and where the report was made. Older
 *  reports carry none of these. */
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
  /** The card as the user saw it. Including `en` means
   *  English-side fixes also change the fingerprint; older events lack it
   *  and match via the legacy target+syns shape. */
  card: {
    target: string;
    syns: string[];
    en?: string;
    def?: string;
    teaching_cue_en?: string;
  };
  synced?: boolean;
}

/** Records which notions to introduce first and last. Repeats measure consistency. */
export interface PedagogyJudgmentEvent {
  id: string;
  device: string;
  ts: string;
  type: "pedagogy_judgment";
  /** New events are pairwise; absent means a legacy five-notion judgment. */
  format?: "pairwise-v1";
  /** Derived from the displayed notion ids. */
  setId: string;
  /** Two notions for pairwise-v1; five for legacy best-worst events. */
  nids: string[];
  /** Meet first / meet last. Both absent when the set was skipped. */
  firstNid?: string;
  lastNid?: string;
  skipped?: boolean;
  isRepeat?: boolean;
  /** Session seed — sampling is deterministic, so a session replays exactly. */
  seed: string;
  synced?: boolean;
}

/** A proposed change needs review when it overrides a verified choice or conflicts with another proposal. */
export type CurationDecisionKind = "grade_blocked" | "conflict";

export interface CurationDecisionEvent {
  id: string;
  device: string;
  ts: string;
  type: "curation_decision";
  /** Notion the proposal is about. */
  concept: string;
  /** Realization language the proposal reorders. */
  lang: string;
  kind: CurationDecisionKind;
  /** The word leading today. */
  current: string;
  /** The word the models proposed instead. */
  proposed: string;
  /** The selected word — `current`, `proposed`, or any other word already
   *  on the notion. `null` records "skip, decide later" so the item can be
   *  re-served without looking undecided. */
  chosen: string | null;
  /** Optional free text. The reasoning is often the valuable part. */
  note?: string;
  synced?: boolean;
}

/** Report retraction.
 *  Append-only cancel: a retract cancels every report_error for the SAME
 *  concept+lang that precedes it in (ts, id) replay order — the reported
 *  card comes back into the system. A NEW report filed after the retract
 *  re-hides normally, because it now follows the retract in replay order.
 *  Never mutates or removes the original report events. */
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

/** Replay additions and removals in timestamp and id order for each language.
 *  A review after the last addition also removes the concept from "Learn now". */
/** Where a staged concept came from.
 *
 *  "search" is the original hand-picked route and is what an ABSENT field
 *  means: every event written before this existed was a search hit, and the
 *  log is append-only so those cannot be restamped.
 *
 *  "reader" is a word marked while reading. It is kept separate because the
 *  two arrive at completely different rates — a first section can surface 247
 *  new headwords, where search adds one at a time — so mixing them would bury
 *  a deliberate pick under a chapter's worth of incidental ones. */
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

/** Append-only reset for one language, or all languages for legacy markers. */
export interface ProgressResetEvent {
  id: string;
  device: string;
  ts: string;
  type: "progress_reset";
  lang?: string;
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

export type SentencePracticeResult = "served" | "none_open" | "all_done";
/** Sentence-practice record (sentence-choice build): what an open found and the mode used. Syncs like progress. */
export interface SentencePracticeEvent {
  id: string; device: string; ts: string; type: "sentence_practice"; lang: string;
  payload: { result: SentencePracticeResult; mode?: "review" | "learn" };
  synced?: boolean;
}

/**
 * A lake checkpoint the learner reached.
 * - Access comes from `unlocks`: the earned grants are their union within the
 *   reset epoch.
 * - The other fields are the lake's stored reward identities: the words, new
 *   sentences, grammar topics and Reader sections to show when the lake is
 *   revisited. The first writer wins per lake_key.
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

/** One lake's sentence reward, written when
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

/** Local assessed evidence. Its owner is a specific node of the play order. */
export interface GuidedCheckedCardCompletedEvent {
  id: string;
  device: string;
  ts: string;
  type: "guided_checked_card_completed";
  lang: string;
  evidence_key: string;
  evidence_version: 1;
  lesson_ordinal: number;
  node_index: number;
  card_id: string;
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
  /** Only on a typed, correct attempt that was right because of a hidden variant: the course file's own form,
   *  never learner input. Evidence only; absent otherwise. */
  hidden_variant?: string;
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
      /** As on an ordinary attempt; only with `accepted_variant`. */
      hidden_variant?: string;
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
 *  the learner did not say. */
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

export interface SettingChangedEvent {
  id: string;
  device: string;
  ts: string;
  type: "setting_changed";
  payload: SyncedSetting | ModeSetting;
  synced?: boolean;
}

export type AnyEvent = (
  | ReviewEvent
  | AttemptEvent
  | SettingChangedEvent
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
  | GuidedCheckedCardCompletedEvent
  | PathwayUnlockEvent
  | PathwayRevealSeenEvent
  | LessonReachedEvent
  | SentencePracticeEvent
  | CheckpointReachedEvent
  | CheckpointSeenEvent
  | CheckpointWordsEvent
  | CheckpointSentencesEvent
  | SentenceExposedEvent
  | PedagogyJudgmentEvent
  | CurationDecisionEvent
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
  | Omit<SettingChangedEvent, "synced">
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
  | Omit<GrammarPointMetEvent, "synced">
  | Omit<GrammarPointLearnedEvent, "synced">
  | Omit<GuidedCheckedCardCompletedEvent, "synced">
  | Omit<PathwayUnlockEvent, "synced">
  | Omit<PathwayRevealSeenEvent, "synced">
  | Omit<LessonReachedEvent, "synced">
  | Omit<SentencePracticeEvent, "synced">
  | Omit<CheckpointReachedEvent, "synced">
  | Omit<CheckpointSeenEvent, "synced">
  | Omit<CheckpointWordsEvent, "synced">
  | Omit<CheckpointSentencesEvent, "synced">
  | Omit<SentenceExposedEvent, "synced">
  | Omit<PedagogyJudgmentEvent, "synced">
  | Omit<CurationDecisionEvent, "synced">;

/**
 * Session language lock: event writes and
 * scheduler reads used ambient getStoredLanguage(), so a language switch in
 * another tab mid-session could write events into the wrong language
 * partition. An active session locks its language at mount; everything
 * event/scheduler-side resolves through getEventLanguage().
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
  "hidden_variant",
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
  "hidden_variant",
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
const SENTENCE_ID_RE = /^sen[t]_[A-Za-z0-9._:-]{1,120}$/;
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

/** 1 to 128 UTF-8 bytes, no control character or line break: the server's rule. Written out here so that the log
 *  does not load the answer checker. */
function isHiddenVariantEvidence(value: unknown): value is string {
  return typeof value === "string" && value !== "" && !/[\p{Cc}\u2028\u2029]/u.test(value) &&
    ATTEMPT_ENCODER.encode(value).byteLength <= 128;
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
  if (
    fields.hidden_variant !== undefined &&
    (fields.mode !== "typed" || fields.outcome !== "correct" || !isHiddenVariantEvidence(fields.hidden_variant))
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
  if (
    fields.hidden_variant !== undefined &&
    (!typedMode || fields.outcome !== "correct" || fields.answer_match !== "accepted_variant" ||
      !isHiddenVariantEvidence(fields.hidden_variant))
  ) {
    return false;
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
  // absent together; one alone is invalid.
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

const DB_VERSION = 6;
const STORE_NAME = "events";
const DEVICE_ID_KEY = "language-app-device-id";

export interface DeferredSyncEvent {
  ulid: string;
  device: string;
  payload: unknown;
  reason?: string;
}

interface EventDBSchema extends CheckpointDatabase {
  svCheckedProofs: { key: (string | number)[]; value: unknown };
  events: {
    key: string;
    value: AnyEvent;
    indexes: { "by-concept": string; "by-type": string; "by-ts": string; "by-setting-time": [string, string, string] };
  };
  syncCursor: { key: string; value: string };
  syncDeferred: {
    key: [string, string];
    value: DeferredSyncEvent & { instance: string };
    indexes: { "by-instance": string };
  };
}

let dbPromise: Promise<IDBPDatabase<EventDBSchema>> | null = null;
let openDatabaseName: string | null = null;
let snapshotPromise: Promise<EventLogSnapshot> | null = null;

export function compareEventKey(a: { ts: string; id: string }, b: { ts: string; id: string }): number {
  if (a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function invalidateSnapshot(): void {
  snapshotPromise = null;
}

/** Event databases of accounts whose deletion runs now. */
const accountDatabasesInDeletion = new Set<string>();

function openEventDatabase(name: string): Promise<IDBPDatabase<EventDBSchema>> {
  // The account is still the active one then, and a read would make its database again, empty.
  if (accountDatabasesInDeletion.has(name)) return Promise.reject(new Error(`database ${name} is being deleted`));
  rememberEventDatabase(name);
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
      if (oldVersion < 4) {
        transaction.objectStore("events").createIndex("by-setting-time", ["type", "payload.key", "ts"]);
        db.createObjectStore("syncCursor");
        db.createObjectStore("syncDeferred", { keyPath: ["instance", "ulid"] })
          .createIndex("by-instance", "instance");
      }
      if (oldVersion < 6) db.createObjectStore("svCheckedProofs");
      if (oldVersion < 5) transaction.objectStore("events").createIndex("by-type", "type");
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

// The checkpoint and proof writers also acquire their handle here. Closing it
// fences pending opens. A subsequent transaction across these stores waits
// behind all writes that already started before the close.
let frozen = false;
export async function withEventStoresClosed<T>(task: () => Promise<T>): Promise<T> {
  if (frozen) throw new InstalledMoveError("busy");
  frozen = true;
  try {
    await closeEventStore();
    return await task();
  } finally {
    frozen = false;
  }
}

function getDB(owner?: EventOwner): Promise<IDBPDatabase<EventDBSchema>> {
  assertEventOwner(owner);
  const name = eventDatabaseName(owner?.accountId);
  if (localInstalled()) {
    if (frozen || readPersistedLocalItem(START_FRESH_MARKER_KEY) !== null) throw new InstalledMoveError("busy");
    const note = readPersistedLocalItem("polku-guest-move-v1:" + PRODUCT.id);
    if (note !== null && note !== '{"v":1,"begun":"ended"}') {
      if (getActiveAccountId() === ANONYMOUS_ACCOUNT_ID) throw new InstalledMoveError("move-failed");
      if (note === undefined || !validInstalledJournal(note)) throw new InstalledMoveError("storage");
    }
  }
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

/** Local evidence stays in the same transaction domain as its event and checkpoint. */
export async function svProofTransaction(owner: EventOwner, write: boolean) {
  const db = await getDB(owner);
  assertEventOwner(owner);
  return db.transaction(["events", "sessionCheckpoints", "svCheckedProofs"], write ? "readwrite" : "readonly");
}

/** Fresh fence inputs independent of the shared event-log snapshot. */
export async function loadProjectionEvents(concepts: Iterable<string>): Promise<readonly AnyEvent[]> {
  const db = await getDB();
  const tx = db.transaction(STORE_NAME, "readonly");
  const scoped = await readProjectionScope(tx.store as never, concepts);
  await tx.done;
  return scoped ?? (await loadEventLog()).all;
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

/** How long a deletion may take: as in startFresh.ts and reader/db.ts. */
const DELETE_WAIT_MS = 4_000;

async function deleteEventDatabase(
  name: string,
  allowBlockedCompletion: boolean = false
): Promise<void> {
  if (name === eventDatabaseName(ANONYMOUS_ACCOUNT_ID)) return requestDatabaseDeletion(name, allowBlockedCompletion);
  accountDatabasesInDeletion.add(name);
  try {
    await requestDatabaseDeletion(name, allowBlockedCompletion);
    // Another tab may have made it again meanwhile.
    if (typeof indexedDB.databases === "function" && (await indexedDB.databases()).some((db) => db.name === name)) {
      throw new Error(`database ${name} remains`);
    }
    forgetEventDatabase(name);
  } finally {
    accountDatabasesInDeletion.delete(name);
  }
}

async function requestDatabaseDeletion(name: string, allowBlockedCompletion: boolean): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    // A connection this page has closed can still be finishing a read, and the deletion follows by itself. One that is
    // open after this wait is another tab's. Counted from the request: one that stands behind an earlier request, which still
    // waits for that tab, is never called blocked.
    const wait = allowBlockedCompletion ? undefined
      : setTimeout(() => reject(new Error(`database ${name} is still open in another tab`)), DELETE_WAIT_MS);
    request.onsuccess = () => { clearTimeout(wait); resolve(); };
    request.onerror = () => { clearTimeout(wait); reject(request.error); };
    // Another tab can temporarily retain an empty source connection. Its data
    // was already cleared after the committed move, so the claim is complete
    // and the pending delete will finish when that tab closes its handle.
    request.onblocked = () => {
      if (allowBlockedCompletion) resolve();
    };
  });
}

/**
 * Close and delete one account/product event database. What YKIPolku's old course kept for this learner goes first; it is
 * never open here.
 */
export async function deleteAccountEventStore(
  accountId: Exclude<LocalAccountId, "anonymous">
): Promise<void> {
  const oldCourse = oldCourseDatabaseName(accountId);
  if (oldCourse !== null) await deleteEventDatabase(oldCourse);
  const name = eventDatabaseName(accountId);
  if (openDatabaseName === name) await closeEventStore();
  await deleteEventDatabase(name);
}

/** Close and delete the complete anonymous event database, including checkpoints, and the guest's old course (as above). */
export async function deleteAnonymousEventStore(): Promise<void> {
  const oldCourse = oldCourseDatabaseName(ANONYMOUS_ACCOUNT_ID);
  if (oldCourse !== null) await deleteEventDatabase(oldCourse);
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
  const name = eventDatabaseName(ANONYMOUS_ACCOUNT_ID);
  const db = localInstalled() ? await openExistingEventDatabase(name) : await openEventDatabase(name);
  if (!db) throw new InstalledMoveError("storage");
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

// A quarantined slot is already outside the live namespace. Never interpret
// its contents as a new session or wrap it a second time.
function quarantinedSlot(row: StoredCheckpointRow | QuarantinedCheckpointRow): row is QuarantinedCheckpointRow {
  return typeof row.key === "string" && row.key.startsWith("quarantine:") &&
    !("checkpoint" in row) && typeof (row as QuarantinedCheckpointRow).quarantinedFrom === "string" &&
    "quarantined" in row;
}

function pendingSlot(row: StoredCheckpointRow | QuarantinedCheckpointRow): boolean {
  if (quarantinedSlot(row)) return false;
  const { status, state } = row.checkpoint ?? {};
  if (status === "active") return true;
  if ((status !== "completed" && status !== "discarded") || typeof row.key !== "string" ||
      !state || typeof state !== "object" || Array.isArray(state)) throw new InstalledMoveError("storage");
  if (!("outbox" in state)) {
    if (row.checkpoint.mode === "guided" || isPatternSlotMode(row.checkpoint.mode)) throw new InstalledMoveError("storage");
    return false;
  }
  if (!Array.isArray(state.outbox)) throw new InstalledMoveError("storage");
  return state.outbox.length > 0;
}

function eligible(events: AnyEvent[]) {
  const resets = events.filter((ev): ev is ProgressResetEvent => ev.type === "progress_reset");
  return eventsForAccount(events, resets);
}

function checkSlots(events: AnyEvent[], slots: StoredCheckpointRow[]) {
  if (eligible(events).some(ev => PROGRESS_EVENT_TYPES[ev.type]) && slots.filter(pendingSlot).length) {
    throw new InstalledMoveError("unfinished");
  }
}

export async function installedGuestEvents(): Promise<AnyEvent[]> {
  const db = await openExistingEventDatabase(eventDatabaseName(ANONYMOUS_ACCOUNT_ID));
  if (!db) return [];
  try {
    const tx = db.transaction(["events", "sessionCheckpoints"]);
    const [events, slots] = await Promise.all([
      tx.objectStore("events").getAll(), tx.objectStore("sessionCheckpoints").getAll(), tx.done,
    ]);
    checkSlots(events, slots);
    return events;
  } finally {
    db.close();
  }
}

// Only structurally equal plain data counts as a receipt. In particular,
// wire privacy filtering and legacy clamping cannot prove local equality.
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  } else if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) &&
    sameData((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function logical({ synced: _sync, quarantined: _hold, ...event }: AnyEvent) {
  return event;
}

async function copyAndVerify(target: IDBPDatabase<EventDBSchema>, copies: AnyEvent[], check: () => void) {
  const inserted = new Set<string>();
  const tx = target.transaction("events", "readwrite");
  try {
    for (const event of copies) {
      const old = await tx.store.get(event.id);
      check();
      if (old) {
        if (!sameData(logical(old), logical(event))) throw Error();
      } else {
        await tx.store.add({ ...logical(event), synced: false });
        inserted.add(event.id);
      }
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted */ }
    await tx.done.catch(() => {});
    throw error;
  }
  const read = target.transaction("events");
  const [receipts] = await Promise.all([Promise.all(copies.map(ev => read.store.get(ev.id))), read.done]);
  for (const [i, event] of copies.entries()) {
    const receipt = receipts[i];
    if (!receipt || !sameData(logical(event), logical(receipt)) ||
        (inserted.has(event.id) && (receipt.synced !== false || receipt.quarantined))) throw Error();
  }
  return inserted.size;
}

const moveStores = ["events", "sessionCheckpoints", "svCheckedProofs"] as const;

async function transferInstalled(account: string, only: readonly string[] | undefined, check: () => void) {
  check();
  const source = await openExistingEventDatabase(eventDatabaseName(ANONYMOUS_ACCOUNT_ID));
  if (!source) throw new InstalledMoveError("storage");
  try {
    const read = source.transaction(moveStores);
    const [events, slots, keys, proofs] = await Promise.all([
      read.objectStore("events").getAll(), read.objectStore("sessionCheckpoints").getAll(),
      read.objectStore("svCheckedProofs").getAllKeys(), read.objectStore("svCheckedProofs").getAll(), read.done,
    ]);
    const wanted = only && new Set(only);
    const copies = eligible(events).filter(ev => !wanted || wanted.has(ev.id));
    if (wanted) {
      if (copies.some(ev => PROGRESS_EVENT_TYPES[ev.type] !== false) ||
          (copies.length && copies.length !== wanted.size) ||
          events.filter(ev => wanted.has(ev.id)).length !== copies.length) throw Error();
    } else if (slots.some(pendingSlot)) throw new InstalledMoveError("unfinished");
    check();
    const target = await openEventDatabase(eventDatabaseName(account));
    try {
      // A claim-only retry with no remaining source must still find its receipts.
      if (only && !copies.length) {
        for (const id of only) if (!await target.get("events", id)) throw Error();
        return 0;
      }
      const added = await copyAndVerify(target, copies, check);
      check();
      const tx = source.transaction(moveStores, "readwrite");
      const store = tx.objectStore("events");
      const sessions = tx.objectStore("sessionCheckpoints");
      const proofStore = tx.objectStore("svCheckedProofs");
      try {
        const current = await Promise.all([store.getAll(), sessions.getAll(), proofStore.getAllKeys(), proofStore.getAll()]);
        if (!sameData(current, [events, slots, keys, proofs])) throw Error();
        check();
        if (!wanted) {
          for (const row of slots) {
            if (quarantinedSlot(row)) continue;
            const recovery: QuarantinedCheckpointRow = {
              key: "quarantine:" + row.key + ":" + crypto.randomUUID(), quarantinedFrom: row.key, quarantined: row,
            };
            await sessions.add(recovery as unknown as StoredCheckpointRow);
            await sessions.delete(row.key);
          }
          for (const [i, key] of keys.entries()) {
            if (!Array.isArray(key)) throw Error();
            if (key[0] === "retired-v1") continue;
            // The same guest course and epoch reuse the live key across sessions.
            // Keep each earlier retirement intact, even on recovery of an old claim.
            const retired = ["retired-v1", ...key];
            while (await proofStore.getKey(retired) !== undefined) retired.push(crypto.randomUUID());
            await proofStore.add(proofs[i], retired);
            await proofStore.delete(key);
          }
        }
        // For a full claim all other rows are the resets and their hidden history.
        for (const event of wanted ? copies : events) await store.delete(event.id);
        check();
        await tx.done;
      } catch (error) {
        try { tx.abort(); } catch { /* already aborted */ }
        await tx.done.catch(() => {});
        throw error;
      }
      const verify = source.transaction(moveStores);
      const [left, remainingSlots, remainingKeys] = await Promise.all([
        verify.objectStore("events").getAll(), verify.objectStore("sessionCheckpoints").getAll(),
        verify.objectStore("svCheckedProofs").getAllKeys(), verify.done,
      ]);
      if (!sameData(left, events.filter(ev => wanted && !wanted.has(ev.id)))) throw Error();
      if (!wanted && (remainingSlots.length !== slots.length || !remainingSlots.every(quarantinedSlot) ||
          remainingKeys.length !== keys.length || remainingKeys.some(key => key[0] !== "retired-v1"))) throw Error();
      return added;
    } finally {
      target.close();
    }
  } finally {
    source.close();
  }
}

/**
 * Moves the records with these ids, and leaves everything else of the guest's as it is: what another tab stores
 * meanwhile, resets and what they hide, lessons in progress, and the database. Not for progress, which eventsForAccount may
 * have to change for the account. As below, a record leaves the guest only once the account has it, and a run after a break
 * finishes it. Returns the number of records added to the account.
 */
async function moveTheseEvents(accountId: Exclude<LocalAccountId, "anonymous">, ids: readonly string[]): Promise<number> {
  const source = await openEventDatabase(eventDatabaseName(ANONYMOUS_ACCOUNT_ID));
  const target = await openEventDatabase(eventDatabaseName(accountId));
  let added = 0;
  try {
    const wanted = new Set(ids);
    const events = (await source.getAll(STORE_NAME)).filter(({ id }) => wanted.has(id));
    const targetTx = target.transaction(STORE_NAME, "readwrite");
    for (const event of events) {
      if (await targetTx.store.get(event.id)) continue;
      await targetTx.store.add(event);
      added += 1;
    }
    await targetTx.done;
    const sourceTx = source.transaction(STORE_NAME, "readwrite");
    await Promise.all([sourceTx.done, ...events.map((event) => sourceTx.store.delete(event.id))]);
  } finally {
    source.close();
    target.close();
  }
  return added;
}

/**
 * Move (never copy) the anonymous event log into one account namespace; with `only`, just those records (above). An
 * event leaves the source only after the target transaction that holds it has
 * committed, and only by its own ID: another tab may store an answer meanwhile,
 * so the source is read again until it is empty. Then its pre-accounts
 * database is deleted so a later account cannot claim it again. May run again
 * after a break at any point. A guest's reset does not reach the account:
 * what it hid is deleted without being copied (eventsForAccount). The reset
 * records stay in the source until nothing else is left there, so a run after
 * a break still knows them, and in memory until the move ends, for a record
 * that arrives while they are deleted. What another tab stores after the last,
 * empty read is not moved. Returns the number of records added to the account.
 */
export async function moveAnonymousEventsToAccount(
  accountId: Exclude<LocalAccountId, "anonymous">,
  only?: readonly string[],
  check?: () => void,
): Promise<number> {
  if (check || localInstalled()) {
    if (!localInstalled() || !check || !frozen || !validTarget(accountId)) throw new InstalledMoveError("busy");
    return transferInstalled(accountId, only, check);
  }
  if (only) return moveTheseEvents(accountId, only);
  const sourceName = eventDatabaseName(ANONYMOUS_ACCOUNT_ID);
  const targetName = eventDatabaseName(accountId);
  const source = await openEventDatabase(sourceName);
  const target = await openEventDatabase(targetName);
  let moved = 0;
  const resets: ProgressResetEvent[] = [];
  try {
    for (;;) {
      const events = await source.getAll(STORE_NAME);
      if (events.length === 0) break;
      for (const event of events) if (event.type === "progress_reset") resets.push(event);
      if (events.every((event) => event.type === "progress_reset")) {
        // One transaction, so no other tab's write can come between the look and the deletion.
        const lastTx = source.transaction(STORE_NAME, "readwrite");
        const left = await lastTx.store.getAll();
        const onlyResets = left.every((event) => event.type === "progress_reset");
        if (onlyResets) for (const event of left) resets.push(event as ProgressResetEvent);
        await Promise.all([lastTx.done, ...(onlyResets ? left.map((event) => lastTx.store.delete(event.id)) : [])]);
        // Read again: another tab's write may have waited behind this transaction.
        continue;
      }
      const copies = eventsForAccount(events, resets);
      const targetTx = target.transaction(STORE_NAME, "readwrite");
      let added = 0;
      for (const event of copies) {
        if (await targetTx.store.get(event.id)) continue;
        await targetTx.store.add(event);
        added += 1;
      }
      await targetTx.done;
      moved += added;
      const sourceTx = source.transaction(STORE_NAME, "readwrite");
      await Promise.all([sourceTx.done, ...events
        .filter((event) => event.type !== "progress_reset")
        .map((event) => sourceTx.store.delete(event.id))]);
    }
  } finally {
    source.close();
    target.close();
  }
  await deleteEventDatabase(sourceName, true);
  return moved;
}

/** Sorts `events` in place (it owns the getAll result) and buckets it in one pass. */
export function buildEventLogSnapshot(events: AnyEvent[]): EventLogSnapshot {
  const all = events.sort(compareEventKey);
  const reviews: ReviewEvent[] = [];
  const attempts: AttemptEvent[] = [];
  const markKnown: MarkKnownEvent[] = [];
  const markUnknown: MarkUnknownEvent[] = [];
  const setRelevance: SetRelevanceEvent[] = [];
  const reportErrors: ReportErrorEvent[] = [];
  const reportRetracts: ReportRetractEvent[] = [];
  const custom: (CustomAddEvent | CustomRemoveEvent)[] = [];
  const progressResets: ProgressResetEvent[] = [];
  const grammarCompletions: GrammarLessonCompletedEvent[] = [];
  const grammarSteps: GrammarStepCompletedEvent[] = [];
  const grammarAttempts: GrammarAttemptEvent[] = [];
  const grammarLessonCompletions: GrammarLessonCompletedV2Event[] = [];
  const grammarReviews: GrammarConceptReviewCompletedEvent[] = [];
  const pathwayUnlocks: PathwayUnlockEvent[] = [];
  const pathwayRevealsSeen: PathwayRevealSeenEvent[] = [];
  const checkpointsReached: CheckpointReachedEvent[] = [];
  const checkpointsSeen: CheckpointSeenEvent[] = [];
  const checkpointWords: CheckpointWordsEvent[] = [];
  const grammarRecordCompletions: GrammarRecordCompletedEvent[] = [];
  const exposures: SentenceExposedEvent[] = [];
  const lessonReached: LessonReachedEvent[] = [];
  for (const ev of all) {
    switch (ev.type) {
      case "review": reviews.push(ev); break;
      case "attempt": attempts.push(ev); break;
      case "mark_known": markKnown.push(ev); break;
      case "mark_unknown": markUnknown.push(ev); break;
      case "set_relevance": setRelevance.push(ev); break;
      case "report_error": reportErrors.push(ev); break;
      case "report_retract": reportRetracts.push(ev); break;
      case "custom_add":
      case "custom_remove": custom.push(ev); break;
      case "progress_reset": progressResets.push(ev); break;
      case "grammar_lesson_completed": grammarCompletions.push(ev); break;
      case "grammar_step_completed": grammarSteps.push(ev); break;
      case "grammar_attempt": grammarAttempts.push(ev); break;
      case "grammar_lesson_completed_v2": grammarLessonCompletions.push(ev); break;
      case "grammar_concept_review_completed": grammarReviews.push(ev); break;
      case "pathway_unlock": pathwayUnlocks.push(ev); break;
      case "pathway_reveal_seen": pathwayRevealsSeen.push(ev); break;
      case "checkpoint_reached": checkpointsReached.push(ev); break;
      case "checkpoint_seen": checkpointsSeen.push(ev); break;
      case "checkpoint_words": checkpointWords.push(ev); break;
      case "grammar_record_completed": grammarRecordCompletions.push(ev); break;
      case "sentence_exposed": exposures.push(ev); break;
      case "lesson_reached": lessonReached.push(ev); break;
    }
  }
  return {
    reviews,
    attempts,
    markKnown,
    markUnknown,
    setRelevance,
    reportErrors,
    reportRetracts,
    custom,
    progressResets,
    grammarCompletions,
    grammarSteps,
    grammarAttempts,
    grammarLessonCompletions,
    grammarReviews,
    pathwayUnlocks,
    pathwayRevealsSeen,
    checkpointsReached,
    checkpointsSeen,
    checkpointWords,
    grammarRecordCompletions,
    exposures,
    lessonReached,
    all,
  };
}

/** Build or reuse the raw event-log snapshot. Concurrent readers share the
 *  same single getAll and the same immutable-by-contract snapshot object. */
export function loadEventLog(): Promise<EventLogSnapshot> {
  if (snapshotPromise) return snapshotPromise;
  const promise = getDB()
    .then((db) => db.getAll(STORE_NAME))
    .then(buildEventLogSnapshot)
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

/** Record one curation decision. Append-only like everything else here: a
 *  later decision on the same (concept, lang) supersedes an earlier one in
 *  replay order rather than editing it, so a changed mind stays visible. */
export async function appendCurationDecision(params: {
  concept: string;
  lang: string;
  kind: CurationDecisionKind;
  current: string;
  proposed: string;
  chosen: string | null;
  note?: string;
}): Promise<CurationDecisionEvent> {
  const event: CurationDecisionEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "curation_decision",
    concept: params.concept,
    lang: params.lang,
    kind: params.kind,
    current: params.current,
    proposed: params.proposed,
    chosen: params.chosen,
    ...(params.note ? { note: params.note } : {}),
    synced: false,
  };
  const db = await getDB();
  await db.add(STORE_NAME, event);
  invalidateSnapshot();
  return event;
}

/** Every curation decision, oldest first. The page keys the LAST one per
 *  (concept, lang) so re-deciding an item works without mutating history. */
export async function loadCurationDecisions(): Promise<CurationDecisionEvent[]> {
  return (await loadEventLog()).all.filter(
    (event): event is CurationDecisionEvent & LocalEventFields =>
      event.type === "curation_decision",
  );
}

/** Append a new report_retract event: un-report a card. Cancels every
 *  earlier report_error for the same concept+lang (see ReportRetractEvent);
 *  append-only — the original reports stay in the log untouched. */
export async function appendReportRetract(params: {
  concept: string;
  /** Pass the language of the report being cancelled; defaults to the current event language. See the note on appendCustomAdd. */
  lang?: string;
}): Promise<ReportRetractEvent> {
  const event: ReportRetractEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "report_retract",
    concept: params.concept,
    lang: params.lang ?? getEventLanguage(),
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
   *  hydrate something else entirely. Defaults to the current event language;
   *  Search passes its displayed course. */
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
    // Written only when it is not the default, so the log keeps its earlier
    // shape for every search-staged concept.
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

/** Append the active language's reset and return the stored marker. Its time is the moment of the press: the real
 *  clock, read before any wait, so what another device saves after the press still counts. */
export async function appendProgressReset(lang: string, pressedAt = Date.now()): Promise<ProgressResetEvent> {
  if (typeof lang !== "string" || lang.length > 32 || !/^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(lang)) throw new Error("Invalid language");
  const owner = getActiveAccountId();
  const change = accountChanges();
  const event: ProgressResetEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: new Date(pressedAt).toISOString(),
    type: "progress_reset",
    lang,
    synced: false,
  };
  const db = await getDB();
  if (owner !== getActiveAccountId() || change !== accountChanges()) throw new Error("Reset owner changed");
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

export interface GrammarStepCompletionParams {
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
}

function stepKey(session: string, lesson: string, step: string): string {
  return session + "\u0000" + lesson + "\u0000" + step;
}

function buildStepCompletion(params: GrammarStepCompletionParams): GrammarStepCompletedEvent {
  if (params.exampleSentenceIds.some(id => typeof id !== "string" || !GRAMMAR_SENTENCE_ID_RE.test(id))) {
    throw new Error("Invalid grammar step sentence identity");
  }
  return {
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
}

/** Write missing steps atomically, retaining the original identity on retries. */
export async function appendGrammarStepsCompleted(
  steps: readonly GrammarStepCompletionParams[],
): Promise<GrammarStepCompletedEvent[]> {
  if (!steps.length) return [];
  const keys = steps.map(params => {
    if (!GRAMMAR_SLUG_RE.test(params.lessonId) || !GRAMMAR_CONCEPT_RE.test(params.conceptId)) {
      throw new Error("Invalid grammar step identity");
    }
    return stepKey(params.sessionId, params.lessonId, params.stepId);
  });
  if (snapshotPromise) {
    const snapshot = await loadEventLog();
    const warm = new Map<string, GrammarStepCompletedEvent>();
    for (const event of snapshot.grammarSteps) {
      const key = stepKey(event.session_id, event.lesson_id, event.step_id);
      if (!warm.has(key)) warm.set(key, event);
    }
    if (keys.every(key => warm.has(key))) return keys.map(key => warm.get(key)!);
  }

  const db = await getDB();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const results: GrammarStepCompletedEvent[] = [];
  let added = false;
  try {
    const stored = new Map<string, GrammarStepCompletedEvent>();
    for (const event of await readEventsOfType(tx.store, "grammar_step_completed")) {
      if (event.type !== "grammar_step_completed") continue;
      const key = stepKey(event.session_id, event.lesson_id, event.step_id);
      const previous = stored.get(key);
      if (!previous || compareEventKey(event, previous) < 0) stored.set(key, event);
    }
    for (const [i, key] of keys.entries()) {
      let event = stored.get(key);
      if (!event) {
        event = buildStepCompletion(steps[i]);
        await tx.store.add(event);
        stored.set(key, event);
        added = true;
      }
      results.push(event);
    }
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
  if (added) invalidateSnapshot();
  return results;
}

export async function appendGrammarStepCompleted(params: GrammarStepCompletionParams): Promise<GrammarStepCompletedEvent> {
  return (await appendGrammarStepsCompleted([params]))[0];
}

function readEventsOfType(
  store: IDBPObjectStore<EventDBSchema, ["events"], "events", "readwrite">,
  type: AnyEvent["type"],
) {
  return store.indexNames.contains("by-type") ? store.index("by-type").getAll(type) : store.getAll();
}

/**
 * Insert `event` unless an event matching `same` is already stored, in one
 * readwrite transaction. IndexedDB runs readwrite transactions on a store one
 * at a time, across tabs too, so two tabs finishing the same lesson session
 * cannot both insert. The snapshot check before it is only the
 * fast path. Returns the stored event.
 * `same` must reject every candidate whose `type` differs from `event.type`.
 */
async function insertUniqueEvent<T extends AnyEvent>(
  event: T,
  same: (candidate: AnyEvent) => boolean,
  owner?: EventOwner,
  options?: { epochLang: string } | { pickEarliest: true },
): Promise<T> {
  const db = await getDB(owner);
  assertEventOwner(owner);
  const tx = db.transaction(STORE_NAME, "readwrite");
  let existing: T | undefined;
  try {
    const candidates = await readEventsOfType(tx.store, event.type);
    if (options && "pickEarliest" in options) {
      // Synced duplicates can have timestamps in a different order from ids.
      for (const candidate of candidates) {
        if (same(candidate) && (!existing || compareEventKey(candidate, existing) < 0)) existing = candidate as T;
      }
    } else {
      // Both indexed reads share the same transaction, including across tabs.
      const epoch = options ? resetEpochFor(await readEventsOfType(tx.store, "progress_reset"), options.epochLang) : undefined;
      existing = candidates.find(candidate => (epoch === undefined || candidate.ts >= epoch) && same(candidate)) as T | undefined;
    }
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
  if (
    !GRAMMAR_SENTENCE_ID_RE.test(params.sentenceId) ||
    params.sentenceId.length > 125 || // Historical prefix plus up to 120 characters.
    !SENTENCE_REVISION_ID_RE.test(params.sentenceRevisionId)
  ) {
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
    response_ms: boundedResponseMs(params.responseMs),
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
 * point in the current epoch. Retries return the first record.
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
    owner,
    { epochLang: event.lang }
  );
}

/**
 * Record a grammar point learned in a Guided lesson: one record per language
 * and point in the current epoch. Retries return the first record.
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
    owner,
    { epochLang: event.lang }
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
  const snapshot = snapshotPromise ? await loadEventLog() : null;
  const existing = snapshot?.grammarLessonCompletions.find(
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
      candidate.coverage_transition_id === params.coverageTransitionId,
    undefined,
    { pickEarliest: true },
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

/** Keep frontier unlocks since the last reset. Ignore rollout events. */
export function unlockedPathwaySet(snapshot: Pick<EventLogSnapshot, "pathwayUnlocks" | "progressResets">, lang: string): Set<string> {
  const epoch = resetEpochFor(snapshot.progressResets, lang);
  return new Set(snapshot.pathwayUnlocks.filter((ev) => ev.ts >= epoch && ev.lang === lang && ev.source !== "rollout").map((ev) => ev.pathway_id));
}

/** Pathways whose reveal was already shown on some device, for a language. */
export function revealedPathwaySet(snapshot: Pick<EventLogSnapshot, "pathwayRevealsSeen" | "progressResets">, lang: string): Set<string> {
  const epoch = resetEpochFor(snapshot.progressResets, lang);
  return new Set(snapshot.pathwayRevealsSeen.filter((ev) => ev.ts >= epoch && ev.lang === lang).map((ev) => ev.pathway_id));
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
 * With `versions`, only an event of these content versions counts as already
 * there: a repaired first delivery can keep the schedule of the one before.
 *
 * The log orders events by (ts, id), and ULIDs minted in the same millisecond
 * aren't monotonic. So a batch shares one timestamp, and takes its ids already
 * sorted in lake order: replay then sees the lakes in lake order.
 *
 * `current` is asked right before the write, once the log is open. When it says
 * no, nothing is written.
 */
export async function appendCheckpointsReached(
  lakes: readonly Omit<CheckpointReachedEvent, "id" | "device" | "ts" | "type" | "words_parts" | "batch_id" | "synced">[],
  current?: () => boolean,
  versions?: ReadonlySet<string>
): Promise<CheckpointReachedEvent[]> {
  const snapshot = await loadEventLog();
  const known = new Set(snapshot.checkpointsReached
    .filter((ev) => !versions || versions.has(ev.content_version)).map((ev) => ev.lake_key));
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
  if (current?.() === false) return [];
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

/** Append one sentence-practice record. */
export async function appendSentencePractice(params: { lang: string; result: SentencePracticeResult; mode?: "review" | "learn" }): Promise<void> {
  const event: SentencePracticeEvent = {
    id: ulid(),
    device: getDeviceId(),
    ts: eventTimestamp(),
    type: "sentence_practice",
    lang: params.lang,
    payload: { result: params.result, ...(params.mode ? { mode: params.mode } : {}) },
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
  if (!/^sen[t]_[A-Za-z0-9._:-]+$/.test(params.sentenceId)) {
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
 *  the latest applicable marker for each language (see scheduler.ts progressEpoch).
 *  Without a snapshot, only the resets are read, and that read is neither shared
 *  nor kept. A caller that uses resets and history together calls loadEventLog()
 *  (or a reader built on it) first in the same step: then both are one read. */
export async function loadProgressResets(): Promise<ProgressResetEvent[]> {
  if (!snapshotPromise) {
    const tx = (await getDB()).transaction(STORE_NAME, "readonly");
    // An aborted read already fails for the caller. Observe the parallel promise too so it cannot reject unhandled.
    void tx.done.catch(() => {});
    if (tx.store.indexNames.contains("by-type")) {
      const resets = await tx.store.index("by-type").getAll("progress_reset") as ProgressResetEvent[];
      await tx.done;
      return resets.sort(compareEventKey);
    }
  }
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
  // When lake sync is off, these events stay on the device.
  const lakes = lakeEventsSyncEnabled();
  return (await loadEventLog()).all.filter((ev) =>
    !ev.synced && !ev.quarantined && (lakes || !LAKE_EVENT_TYPES.has(ev.type))
  );
}

/** The lake checkpoint event types. */
export const LAKE_EVENT_TYPES: ReadonlySet<string> = new Set([
  "checkpoint_reached", "checkpoint_seen", "checkpoint_words", "checkpoint_sentences",
]);

/** The records a finished grammar card leaves (S7). One switch covers them all. */
export const GUIDED_RECORD_TYPES: ReadonlySet<string> = new Set([
  "grammar_point_met", "grammar_point_learned", "guided_checked_card_completed",
]);

/** Covers all three GUIDED_RECORD_TYPES. On only in Omalang builds with
 *  accounts (both public account values set, not a preview build); false in
 *  guest, preview and other products. NEVER_PUSHED in copy.mjs changes with it. */
export const GUIDED_POINT_EVENTS_SYNC_ENABLED: boolean =
  PRODUCT.id === "omalang" && accountsConfigured();

export function filterGuidedPointEventsForPush(events: AnyEvent[], enabled: boolean): AnyEvent[] {
  return events.filter(({ type }) => guidedRecordMayGo(type, enabled));
}

/** Kinds of GUIDED_RECORD_TYPES that this build's server doesn't know yet.
 *  In memory only: every start of the app, and "Sync now", tries them again. */
const heldKinds = new Set<string>();

export function holdGuidedKind(type: string): void {
  if (GUIDED_RECORD_TYPES.has(type)) heldKinds.add(type);
}

export function isHeldKind(type: string): boolean {
  return heldKinds.has(type);
}

/** Every other type always may. */
function guidedRecordMayGo(type: string, enabled: boolean): boolean {
  return !GUIDED_RECORD_TYPES.has(type) || (enabled && !isHeldKind(type));
}

/** True when a sync can still send this event to the account: the push
 *  queue's own rules (loadUnsynced, then filterGuidedPointEventsForPush).
 *  Keep the three in step; startFreshEvents.test.ts pins the parity. */
export function awaitsPush(
  ev: AnyEvent,
  lakes: boolean = lakeEventsSyncEnabled(),
  guided: boolean = GUIDED_POINT_EVENTS_SYNC_ENABLED,
): boolean {
  return !ev.synced && !ev.quarantined
    && (lakes || !LAKE_EVENT_TYPES.has(ev.type))
    && guidedRecordMayGo(ev.type, guided);
}

export interface UnbackedEvents { pending: number; deviceOnly: number }
/** Events in one event database that no account holds. `pending`: a sync
 *  from this session can still send them (only for the signed-in account's
 *  own database). `deviceOnly`: they can never reach an account (quarantined,
 *  never-synced types, or another profile's unsynced rows). Opens its own
 *  connection and always closes it, so it never blocks a later delete. */
export async function countUnbackedEvents(name: string, ownAccount: boolean): Promise<UnbackedEvents> {
  const db = await openExistingEventDatabase(name);
  if (!db) return { pending: 0, deviceOnly: 0 };
  try {
    const installedAccount = localInstalled() && name !== eventDatabaseName(ANONYMOUS_ACCOUNT_ID);
    if (installedAccount) {
      const tx = db.transaction(["events", "sessionCheckpoints"]);
      const [events, slots] = await Promise.all([
        tx.objectStore("events").getAll(), tx.objectStore("sessionCheckpoints").getAll(), tx.done,
      ]);
      // A held kind or quarantined upload may still be recoverable on another release.
      return { pending: events.filter(ev => ev.synced !== true).length + slots.filter(pendingSlot).length, deviceOnly: 0 };
    }
    if (!db.objectStoreNames.contains(STORE_NAME)) return { pending: 0, deviceOnly: 0 };
    const lakes = lakeEventsSyncEnabled();
    let pending = 0;
    let deviceOnly = 0;
    const tx = db.transaction(STORE_NAME);
    let lastKey: string | undefined;
    for (;;) {
      const range = lastKey === undefined ? undefined : IDBKeyRange.lowerBound(lastKey, true);
      const batch = await tx.store.getAll(range, COUNT_BATCH);
      for (const ev of batch) {
        if (ev.synced) continue;
        if (ownAccount && awaitsPush(ev, lakes)) pending += 1;
        else deviceOnly += 1;
      }
      if (batch.length < COUNT_BATCH) break;
      lastKey = batch[batch.length - 1]!.id;
    }
    await tx.done;
    return { pending, deviceOnly };
  } finally {
    db.close();
  }
}
const COUNT_BATCH = 2_000;

/** Open an event database only if it already exists, at its own version:
 *  no upgrade runs and no empty database is created (a read must not write).
 *  Null when it does not exist. */
async function openExistingEventDatabase(name: string): Promise<IDBPDatabase<EventDBSchema> | null> {
  let created = false;
  try {
    return await openDB<EventDBSchema>(name, undefined, {
      upgrade(_db, _oldVersion, _newVersion, transaction) {
        // Only reached when the database did not exist: undo its creation.
        created = true;
        // Observe the aborted transaction so it cannot reject unhandled.
        void transaction.done.catch(() => {});
        transaction.abort();
      },
    });
  } catch (error) {
    if (created) return null;
    throw error;
  }
}

/** Every locally quarantined event, in order. Surfaced by Settings and by the
 *  non-blocking sync notice; never pushed. */
export async function loadQuarantined(): Promise<AnyEvent[]> {
  return (await loadEventLog()).all.filter((ev) => ev.quarantined !== undefined);
}

/** Keep rejected events in local replay and remove them from the push queue. */
export async function quarantineEvents(
  ids: string[],
  reason: string,
  accountId?: string,
): Promise<number> {
  const owner = accountId === undefined ? undefined : { product: PRODUCT.id, accountId };
  if (ids.length === 0) return 0;
  const at = new Date().toISOString();
  const bounded = reason.slice(0, 1024);
  const db = await getDB(owner);
  assertEventOwner(owner);
  const tx = db.transaction(STORE_NAME, "readwrite");
  void tx.done.catch(() => undefined);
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

/** Release quarantined events for the next push and return the number released. */
export async function releaseQuarantined(): Promise<number> {
  heldKinds.clear(); // held-back grammar records get a new try too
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
export async function markSynced(ids: string[], accountId?: string): Promise<void> {
  if (ids.length === 0) return;
  const owner = accountId === undefined ? undefined : { product: PRODUCT.id, accountId };
  const db = await getDB(owner);
  assertEventOwner(owner);
  const tx = db.transaction(STORE_NAME, "readwrite");
  void tx.done.catch(() => undefined);
  for (const id of ids) {
    const existing = await tx.store.get(id);
    if (existing && !existing.synced) {
      await tx.store.put({ ...existing, synced: true });
    }
  }
  await tx.done;
  invalidateSnapshot();
}

/** Keep the timestamp window in sync with syncValidation.ts. */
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
 * Repair out-of-range timestamps at startup.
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
    // Never rewrite an event the server already accepted. The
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
  return clampLegacyGrammarResponseMs(rest as unknown as Record<string, unknown>);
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

export async function readSyncCursor(accountId: string, instance: string): Promise<string | undefined> {
  const db = await getDB({ product: PRODUCT.id, accountId });
  return db.get("syncCursor", instance);
}

export async function countDeferredSyncEvents(): Promise<number> {
  const db = await getDB();
  return db.countFromIndex("syncDeferred", "by-instance", syncInstance());
}

/** Page data and progress use one commit. A competing tab can only advance
 * the cursor, and a failed write rolls back imports and deferred rows alike. */
export async function commitSyncPage(
  accountId: string,
  instance: string,
  cursor: string,
  accepted: WireEvent[],
  deferred: DeferredSyncEvent[],
  revalidate?: (entry: DeferredSyncEvent) => WireEvent | undefined,
  legacyDeferred: DeferredSyncEvent[] = [],
): Promise<number> {
  const owner = { product: PRODUCT.id, accountId };
  const db = await getDB(owner);
  assertEventOwner(owner);
  const tx = db.transaction(["events", "syncCursor", "syncDeferred"], "readwrite");
  void tx.done.catch(() => undefined);
  const events = tx.objectStore("events");
  const cursors = tx.objectStore("syncCursor");
  const pending = tx.objectStore("syncDeferred");
  let inserted = 0;
  try {
    const current = await cursors.get(instance);
    if (revalidate) {
      const remaining = await pending.index("by-instance").getAll(instance);
      if (current === undefined) remaining.push(...legacyDeferred.map((entry) => ({ ...entry, instance })));
      for (const entry of remaining) {
        const recovered = revalidate(entry);
        if (recovered) {
          accepted.push(recovered);
          await pending.delete([instance, entry.ulid]);
        } else if (current === undefined) {
          await pending.put({ ...entry, instance });
        }
      }
    }
    for (const entry of deferred) {
      if (!(await events.getKey(entry.ulid))) await pending.put({ ...entry, instance });
    }
    for (const event of accepted) {
      if (!(await events.getKey(event.id))) {
        await events.add({ ...event, synced: true } as AnyEvent);
        inserted++;
      }
      await pending.delete([instance, event.id]);
    }
    assertEventOwner(owner);
    if (current === undefined || BigInt(cursor) > BigInt(current)) {
      await cursors.put(cursor, instance);
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* Already aborted by IndexedDB. */ }
    throw error;
  }
  if (inserted > 0) invalidateSnapshot();
  return inserted;
}

const settingRange = (key: string) =>
  IDBKeyRange.bound(["setting_changed", key, ""], ["setting_changed", key, "\uffff"]);

/** Publish from an uncached read while the transaction still excludes writes.
 * The index orders by timestamp, then by the event ID (its primary key). */
export async function readSettingWinners(
  accountId: LocalAccountId, keys: readonly SyncedSetting["key"][],
  apply: (winners: SettingChangedEvent[]) => void,
): Promise<void> {
  const db = await openEventDatabase(eventDatabaseName(accountId));
  const tx = db.transaction(STORE_NAME);
  try {
    const index = tx.store.index("by-setting-time");
    const winners = await Promise.all(keys.map(async (key) => {
      for (let cursor = await index.openCursor(settingRange(key), "prev"); cursor; cursor = await cursor.continue()) {
        const event = cursor.value;
        if (event.type === "setting_changed" && isSyncedSetting(event.payload)) return event;
      }
    }));
    apply(winners.filter((event) => event !== undefined));
  } finally {
    db.close();
    await tx.done;
  }
}

/** The latest valid mode event of one language whose time is later than the
 * progress epoch, by time and then id; otherwise undefined. */
export async function readModeWinner(
  accountId: LocalAccountId, language: string, epoch: string,
): Promise<SettingChangedEvent | undefined> {
  const db = await openEventDatabase(eventDatabaseName(accountId));
  const tx = db.transaction(STORE_NAME);
  try {
    const key = `learning_mode:${language}`;
    const epochMs = Date.parse(epoch);
    const index = tx.store.index("by-setting-time");
    for (let cursor = await index.openCursor(settingRange(key), "prev"); cursor; cursor = await cursor.continue()) {
      const event = cursor.value;
      if (event.type === "setting_changed" && isModeSetting(event.payload)
        && event.payload.key === key && Date.parse(event.ts) > epochMs) return event;
    }
    return undefined;
  } finally {
    db.close();
    await tx.done;
  }
}

/** Allocate the setting timestamp under the same account-store write lock as
 * its append. Other tabs and pulled pages use that lock too. */
export async function appendSettingChange(
  accountId: LocalAccountId,
  payload: SyncedSetting | ModeSetting,
  unchanged?: () => boolean,
  time?: { after: string } | { exactly: string },
): Promise<SettingChangedEvent | undefined> {
  const owner = { product: PRODUCT.id, accountId };
  const db = await getDB(owner);
  assertEventOwner(owner);
  const tx = db.transaction(STORE_NAME, "readwrite");
  void tx.done.catch(() => undefined);
  try {
    const previous = (await tx.store.index("by-setting-time").openCursor(settingRange(payload.key), "prev"))?.value;
    if (unchanged && (previous?.type === "setting_changed" ? previous.payload.value === payload.value : unchanged())) return;
    const observed = previous ? Date.parse(previous.ts) + 1 : 0;
    let timeMs: number;
    if (time && "exactly" in time) {
      timeMs = Date.parse(time.exactly);
      if (previous && Date.parse(previous.ts) >= timeMs) {
        await tx.done;
        return;
      }
    } else if (time && "after" in time) {
      timeMs = Math.max(Date.now(), observed, Date.parse(time.after) + 1);
    } else {
      timeMs = Math.max(Date.now(), observed);
    }
    const event: SettingChangedEvent = {
      id: ulid(), device: getDeviceId(), ts: new Date(timeMs).toISOString(),
      type: "setting_changed", payload,
    };
    assertEventOwner(owner);
    await tx.store.add(event);
    await tx.done;
    invalidateSnapshot();
    return event;
  } catch (error) {
    try { tx.abort(); } catch { /* Already aborted by IndexedDB. */ }
    throw error;
  }
}

export async function appendLocalEvent(ev: AnyEvent): Promise<void> {
  const db = await getDB();
  await db.add(STORE_NAME, ev);
  invalidateSnapshot();
}

/** Account-bound session transitions share the existing durable event database. */
let sessionCheckpointStore: ReturnType<typeof createCheckpointStore> | null = null;
export function getSessionCheckpointStore() {
  sessionCheckpointStore ??= createCheckpointStore({
    // Checkpoint transactions are confined to the two stores in their schema.
    database: () => getDB() as unknown as Promise<IDBPDatabase<CheckpointDatabase>>,
    owner: () => ({ product: PRODUCT.id, accountId: getActiveAccountId() }),
    onEventsCommitted: invalidateSnapshot,
  });
  return sessionCheckpointStore;
}
