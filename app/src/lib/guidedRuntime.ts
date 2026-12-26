import {
  archivedRelease, assessment, assessedCheckpoint, boundLesson, checkedP003, checksFor, currentRelease, proofKey, readProof, releasesFor,
  ProgressResetError, saveProof, saveRecord, storedEpoch, svAccess, sv955Absent, SV_OWNER, SV_TARGET, validAssessment, type Assessment, type CheckRelease, type GuidedEvent,
} from "./sv955Gate";
import { earlierOf, packSha256, privateGuided } from "./alphaBinding";
import { FI964, privateFiBlock } from "./guidedCheckedCard";
import { usableLegacyFragment } from "./patternProduction";
import { flipsOnlyPatterns, legacyV1ProductionOwner, resolveV2PatternStep, type PackMeta } from "./guidedFragmentSignoff";
/**
 * The Guided lesson's runtime: it runs the session queue, saves the
 * checkpoint, writes the records and resumes.
 *
 * The queue and its moves are `guidedSession.ts` (pure). This file adds the
 * saving around them:
 *
 * - **The checkpoint** lives in the Learn session's checkpoint store
 *   (`checkpointStore.ts`), in a slot of its own (mode `guided`), with the same
 *   envelope, revisions and operation ids. It holds the session state (the
 *   seed, the queue with the current item first, every pending second chance,
 *   the points met), the cards introduced so far, and the outbox.
 * - **Card steps** write the Learn session's review event when a card passes
 *   its last step, inside the same save as the checkpoint, as Learn does. The
 *   store takes no other kind of event inside a save.
 * - **Grammar records** (a practice attempt, `grammar_point_met`,
 *   `grammar_point_learned`) go through the **outbox**. The order of writes for
 *   a step: first the checkpoint, with the step accepted and its records in the
 *   outbox; then the records; then the outbox entries are cleared. On resume,
 *   and on every retry, the outbox is written again with the same keys. A
 *   record's key is (session id, item id, attempt number) for an attempt and
 *   (language, point id, kind) for a met or learned record, and the writer
 *   keeps one record per key. So every record exists exactly once, whenever
 *   the app closes.
 * - **A failed checkpoint save** rejects the move with `GuidedSaveError`. The
 *   item stays unanswered and nothing is recorded for it.
 * - **On resume** the session opens on the current unanswered item, with the
 *   same pending second chances. No accepted answer is asked again.
 */

import {
  CHECKPOINT_IDLE_LIFETIME_MS,
  assessCheckpointCompatibility,
  type CheckpointContext,
  type CheckpointEnvelope,
} from "./checkpointIdentity";
import { CheckpointStoreError, guidedOutbox, type CheckpointCommit, type CommitResult, type SlotInspection, type SlotToken } from "./checkpointStore";
import {
  buildReviewEvent,
  getSessionCheckpointStore,
  getDeviceId,
  loadAllRaw,
  refreshEventLog,
  type AnyEvent,
  type GrammarAnswerMode,
} from "./events";
import { checkedCardOwner } from "./guidedCheckedCard";
import { gauntletStepSequence, gradeForMisses } from "./gauntlet";
import { guidedPracticeExercise, type GuidedLesson, type GuidedPack } from "./guidedPack";
import {
  answerGuided,
  buildGuidedPlan,
  continueGuided,
  currentGuidedItem,
  guidedSessionDone,
  knowThis as knowThisMove,
  startGuidedSession,
  type GuidedAccessMode,
  type GuidedItem,
  type GuidedSessionState,
} from "./guidedSession";
import { answerFixedGuided, buildFixedGuidedPlan, checkedCardStep, finishFlipsOnly, guidedLessonIsFixed, skipGuidedCard } from "./guidedSequence";
import {
  guidedSittingKeys,
  guidedSittingRemaining,
  guidedSittingUnits,
  isGuidedSitting,
  selectGuidedSitting,
  splitGuidedSitting,
  type GuidedSitting,
} from "./guidedSitting";
import { graduationStepPayload } from "./learningSteps";
import type { SessionLeaving } from "./sessionCheckpointRuntime";
import { pacePlayOrder, playOrderUnitKey, type PlayOrderPace } from "./playOrderSession";
import { getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import { PROGRESS_EPOCH_FLOOR, progressSince } from "./progressBoundary";
import { invalidate, knownSet, progressEpoch } from "./scheduler";
import type { LanguageCode } from "./content";
import { GRAMMAR_SENTENCE_ID_RE } from "./grammarContracts";
import { boundedResponseMs } from "./responseTime";
import { ulid } from "./ulid";

export const GUIDED_CHECKPOINT_MODE = "guided";

/** The checkpoint mode of a lesson's play: a Pattern played alone in Grammar mode has a slot of its own, apart from the lesson's. */
export function guidedCheckpointMode(lesson: Pick<GuidedLesson, "patternOnly" | "patternReview">): string {
  if (lesson.patternOnly === undefined) return GUIDED_CHECKPOINT_MODE;
  return `${GUIDED_CHECKPOINT_MODE}-pattern:${lesson.patternOnly}${lesson.patternReview ? ":review" : ""}`;
}

// ---------------------------------------------------------------------------
// The records and the outbox
// ---------------------------------------------------------------------------

/** A practice attempt: the fields of the `grammar_attempt` event it becomes. */
export interface GuidedAttemptWrite {
  kind: "attempt";
  /** (session id, item id, attempt number). */
  key: string;
  language: string;
  sessionId: string;
  pointId: string;
  /** The practice entry's item. A typed item keeps this id when its choice twin played. */
  itemId: string;
  /** 1 for the first try, 2 for the second chance. */
  attempt: number;
  /** The item that was shown: the entry's item, or its choice twin. */
  exerciseInstanceId: string;
  sentenceId: string;
  sentenceRevisionId: string;
  conceptIds: string[];
  facetIds: string[];
  answerMode: GrammarAnswerMode;
  correct: boolean;
  explanationOpened: boolean;
  responseMs: number;
  at: string;
}

/** A lasting record of a point: met, or learned. */
export interface GuidedPointWrite {
  assessment?: Assessment;
  kind: "grammar_point_met" | "grammar_point_learned";
  /** (language, point id, kind). */
  key: string;
  language: string;
  pointId: string;
  at: string;
}

export type GuidedProgressWrite = GuidedAttemptWrite | GuidedPointWrite;

export function guidedAttemptKey(sessionId: string, itemId: string, attempt: number): string {
  return `attempt:${sessionId}:${itemId}:${attempt}`;
}

export function guidedPointKey(language: string, pointId: string, kind: GuidedPointWrite["kind"]): string {
  return `${kind}:${language}:${pointId}`;
}

/** Writes one record. Writing a key again leaves one record. */
export interface GuidedProgressWriter {
  /**
   * `release`: the earlier course version a passed check belongs to. Left out for the installed one.
   * `epoch`: the reset boundary the record belongs to. After a later reset nothing is written (ProgressResetError).
   * A passed check has its own (`assessment.resetEpoch`).
   */
  write(entry: GuidedProgressWrite, owner: Pick<CheckpointContext, "product" | "accountId">, release?: CheckRelease, epoch?: string): Promise<void>;
}

/** The part of the Learn checkpoint store that the Guided session uses. */
export interface GuidedCheckpointStore {
  inspectSlot(context: CheckpointContext): Promise<SlotInspection>;
  retireSlot(input: { context: CheckpointContext; token: SlotToken; disposition: "discarded" }): Promise<{ kind: "retired" } | { kind: "slot-changed"; current?: CheckpointEnvelope }>;
  commit(input: CheckpointCommit): Promise<CommitResult>;
}

export interface GuidedRuntimeDeps {
  /** The boundary of the last reset. `fresh` reads it from the store: this tab's own log doesn't show a reset in another tab. */
  progressEpoch?: (language: string, fresh?: boolean) => Promise<string>;
  /** What the learner has learned since the last reset, for a lesson whose launch read it before that reset. */
  learnedNow?(input: GuidedOpenInput): Promise<Pick<GuidedOpenInput, "learnedCards" | "metPoints" | "learnedPoints" | "completedChecks">>;
  store: GuidedCheckpointStore;
  writer: GuidedProgressWriter;
  /** The Learn session's event for a card that passed its last step. */
  cardEvent(input: { language: string; cardId: string; mode: "mc" | "typed"; misses: number }): AnyEvent;
  owner(): { product: string; accountId: string };
  now(): number;
  newId(): string;
  /** Called after a save that wrote card events (the scheduler's cache is then stale). */
  cardEventsSaved?(): void;
  /** Whether the learner has left the page: then a new, empty session isn't saved. */
  leaving?: SessionLeaving;
}

/** The `grammar_attempt` answer mode of each exercise type. */
const ANSWER_MODE: Record<string, GrammarAnswerMode> = {
  meaning_discrimination: "meaning_discrimination",
  choice_blank: "choice_blank",
  whole_sentence_mc: "multiple_choice",
  typed_blank: "typed",
  ending_selection: "ending_selection",
  word_order: "constrained_transformation",
};

/** Per account and language: the epoch last checked here. */
const epochsChecked = new Map<string, string>();

async function currentEpoch(language: string, fresh = false): Promise<string> {
  let epoch = await progressEpoch(language);
  if (!fresh) return epoch;
  const key = `${getActiveAccountId()}:${language}`;
  if (await storedEpoch(language) !== epoch) {
    // Another tab reset the progress. Nothing this tab read before that counts any more.
    await refreshEventLog();
    invalidate();
    epoch = await progressEpoch(language);
  } else if ((epochsChecked.get(key) ?? PROGRESS_EPOCH_FLOOR) !== epoch) {
    // This tab has the reset already, but what the scheduler worked out can be from before it. At the first check nothing
    // shows whether it is, so it is worked out again.
    invalidate();
  }
  if (key === `${getActiveAccountId()}:${language}`) epochsChecked.set(key, epoch);
  return epoch;
}

async function learnedNow({ pack, lesson, learnedCards, progressKeys }: GuidedOpenInput) {
  const { completedPieces, grammarPointsMet } = await import("./wovenLesson");
  const { currentCompletedChecks } = await import("./guidedLessonData");
  const language = pack.language as LanguageCode;
  const events = progressSince(await loadAllRaw(), await progressEpoch(language));
  const keyOf = (id: string) => progressKeys?.get(id) ?? id;
  const cards = [...new Set([...learnedCards, ...lesson.cardIds])];
  const known = await knownSet(cards.map(keyOf), language);
  return {
    learnedCards: new Set(cards.filter((id) => known.has(keyOf(id)))),
    metPoints: grammarPointsMet(events, language),
    learnedPoints: completedPieces(events, language),
    completedChecks: await currentCompletedChecks(language, lesson),
  };
}

/** The app's own stores and events. */
export function defaultGuidedRuntimeDeps(input: { immediateReviewEnabled: boolean }): GuidedRuntimeDeps {
  return {
    progressEpoch: currentEpoch,
    learnedNow,
    store: getSessionCheckpointStore(),
    writer: guidedEventWriter,
    // The event is the session's language's, whatever language the app shows when it is built.
    cardEvent: ({ language, cardId, mode, misses }) => ({
      ...buildReviewEvent({ concept: cardId, mode, rating: gradeForMisses(misses), payload: graduationStepPayload(input.immediateReviewEnabled) }),
      lang: language,
    }),
    owner: () => ({ product: PRODUCT.id, accountId: getActiveAccountId() }),
    now: () => Date.now(),
    newId: () => ulid(),
    cardEventsSaved: () => invalidate(),
  };
}

/**
 * Writes the records as the app's events. An attempt is the event a grammar
 * lesson writes for the item, with the attempt key in the two ids it already
 * has: `session_id` is the Guided session's id and `presentation_id` is
 * `guided:<item id>:<attempt number>`. Nothing is stored when the record is
 * already there, or when a reset came after `epoch`.
 *
 * It doesn't use the append helpers of events.ts: they can't refuse a record
 * from before a reset inside the transaction that stores it.
 */
export const guidedEventWriter: GuidedProgressWriter = {
  async write(entry, owner, release, epoch) {
    if (entry.kind !== "grammar_point_learned" || !entry.assessment) return saveRecord(owner, eventOf(entry), epoch);
    if (!validWrite(entry, release && [release])) throw new Error("Invalid Swedish assessment");
    const event = eventOf(entry);
    if (event.type === "grammar_point_learned") await saveProof(owner, entry.assessment, event, release);
  },
};

const POINT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The event of a record, as appendGrammarAttempt, appendGrammarPointMet and appendGrammarPointLearned (events.ts) make it. */
function eventOf(entry: GuidedProgressWrite): GuidedEvent {
  const own = { id: ulid(), device: getDeviceId(), ts: new Date().toISOString(), lang: entry.language, synced: false };
  if (entry.kind !== "attempt") {
    if (!POINT_ID.test(entry.pointId)) throw new Error("Invalid grammar point id");
    return entry.kind === "grammar_point_met"
      ? { ...own, type: entry.kind, point_id: entry.pointId, met_at: entry.at }
      : { ...own, type: entry.kind, point_id: entry.pointId, via: "guided", learned_at: entry.at };
  }
  if (!/^gex_[a-f0-9]{16}$/.test(entry.exerciseInstanceId)) throw new Error("Invalid grammar exercise instance id");
  if (!GRAMMAR_SENTENCE_ID_RE.test(entry.sentenceId) || entry.sentenceId.length > 125 ||
      !/^srev_[A-Za-z0-9._:-]{1,120}$/.test(entry.sentenceRevisionId)) throw new Error("Invalid grammar attempt sentence identity");
  if (!entry.conceptIds.length) throw new Error("A grammar attempt needs at least one concept");
  return {
    ...own,
    type: "grammar_attempt",
    session_id: entry.sessionId,
    presentation_id: `guided:${entry.itemId}:${entry.attempt}`,
    exercise_instance_id: entry.exerciseInstanceId,
    sentence_id: entry.sentenceId,
    sentence_revision_id: entry.sentenceRevisionId,
    concept_ids: [...entry.conceptIds],
    facet_ids: [...entry.facetIds],
    answer_mode: entry.answerMode,
    outcome: entry.correct ? "correct" : "incorrect",
    first_attempt: entry.attempt === 1,
    assisted: false,
    explanation_opened: entry.explanationOpened,
    retry_count: entry.attempt - 1,
    response_ms: boundedResponseMs(entry.responseMs),
    attempted_at: entry.at,
  };
}

// ---------------------------------------------------------------------------
// The checkpoint state
// ---------------------------------------------------------------------------

export interface GuidedCheckpointStateV1 {
  /**
   * The last reset that this session knows. When a later one comes, an open session goes on with the steps it has, and takes
   * that one. Not when a part of the Swedish check is played, because all of a check has to be from after the reset: such a
   * session keeps the old one, and the next opening gives it up and plans the lesson again.
   */
  resetBaseline?: string;
  stateSchema: 1;
  kind: "guided";
  /** The Foundations lesson. */
  lessonId: string;
  accessMode: GuidedAccessMode;
  typingEnabled: boolean;
  /** The seed, the queue (its first item is the current one), the pending second chances and the session's results. */
  session: GuidedSessionState;
  /** The cards whose new-word screen the learner has passed in this session. */
  introducedCards: string[];
  /** The points that were met before this session began: they get no second met record. */
  metBefore: string[];
  /** The records accepted with a saved step and not yet known to be written. */
  outbox: GuidedProgressWrite[];
  /**
   * Records of replaced sessions that can't be written any more: from before a reset, or a check that its session doesn't
   * prove. They are only kept. Nothing reads them as progress.
   */
  setAside?: unknown[];
  /** The store's receipts of the last saves. */
  transitionLog: unknown[];
  checkedFeedback?: { itemKey: string; option: number };
  /**
   * The Learn sitting: the items of this sitting. Absent on a checkpoint saved
   * before sittings and on a session opened without `sittingSize`; absent or invalid on resume, the session plays to
   * its end as stored, with no migration.
   */
  sitting?: GuidedSitting;
  /** The plan entries of the visit not yet in a sitting, in planner order. */
  rest?: GuidedItem[];
  /** Done was chosen at the end of a sitting: the visit is over and is never resumed. */
  closed?: true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function texts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry !== "");
}

function textLists(value: unknown): value is Record<string, string[]> {
  return isRecord(value) && Object.values(value).every(texts);
}

const ITEM_KINDS = ["checked_card", "new_word", "card_step", "fragment", "explanation", "practice", "cloze", "production"];

function validItem(value: unknown): value is GuidedItem {
  if (!isRecord(value) || typeof value.key !== "string" || !ITEM_KINDS.includes(value.kind as string)) return false;
  switch (value.kind) {
    case "checked_card":
    case "new_word":
      return typeof value.cardId === "string";
    case "card_step":
      return typeof value.cardId === "string" && typeof value.step === "string" && Number.isInteger(value.attempt);
    case "fragment":
      return typeof value.pointId === "string" && Number.isInteger(value.index) && Array.isArray(value.words);
    case "explanation":
      return typeof value.pointId === "string";
    case "practice":
      return typeof value.pointId === "string" && typeof value.itemId === "string" && Number.isInteger(value.attempt) && Array.isArray(value.words);
    case "production":
      return typeof value.pointId === "string" && Number.isInteger(value.attempt) && (value.cardId === undefined || typeof value.cardId === "string");
    default:
      return typeof value.pointId === "string" && typeof value.sentenceId === "string";
  }
}

const installed = () => releasesFor(currentRelease(), []);

/** The version a passed check belongs to: the one that both its assessment and its key name. */
function releaseOf(entry: { key: unknown; assessment?: unknown }, releases: readonly CheckRelease[]) {
  const { key, assessment: passed } = entry;
  return releases.find((release) => validAssessment(passed, release) && key === proofKey(passed, release));
}

function validWrite(value: unknown, releases: readonly CheckRelease[] = installed()): value is GuidedProgressWrite {
  if (!isRecord(value) || typeof value.key !== "string" || typeof value.language !== "string" || typeof value.pointId !== "string" || typeof value.at !== "string") return false;
  if ("assessment" in value) {
    return value.kind === "grammar_point_learned" && value.language === "sv" && value.pointId === SV_OWNER &&
      releaseOf({ key: value.key, assessment: value.assessment }, releases) !== undefined;
  }
  if (value.kind === "grammar_point_met" || value.kind === "grammar_point_learned") return true;
  return (
    value.kind === "attempt" &&
    typeof value.sessionId === "string" &&
    typeof value.itemId === "string" &&
    Number.isInteger(value.attempt) &&
    typeof value.exerciseInstanceId === "string" &&
    typeof value.sentenceId === "string" &&
    typeof value.sentenceRevisionId === "string" &&
    texts(value.conceptIds) &&
    texts(value.facetIds) &&
    typeof value.answerMode === "string" &&
    typeof value.correct === "boolean" &&
    typeof value.explanationOpened === "boolean" &&
    typeof value.responseMs === "number"
  );
}

function parseGuidedOutbox(value: unknown, releases = installed()): GuidedProgressWrite[] | null {
  if (!isRecord(value) || value.stateSchema !== 1 || value.kind !== "guided") return null;
  return Array.isArray(value.outbox) && value.outbox.every((entry) => validWrite(entry, releases)) ? value.outbox : null;
}

/** A stored state, checked before anything is restored from it; null when it is not a Guided checkpoint state. */
export function parseGuidedCheckpointState(value: unknown, releases = installed()): GuidedCheckpointStateV1 | null {
  if (!isRecord(value) || value.stateSchema !== 1 || value.kind !== "guided") return null;
  if (value.resetBaseline !== undefined && typeof value.resetBaseline !== "string") return null;
  if (typeof value.lessonId !== "string" || (value.accessMode !== "guided" && value.accessMode !== "unrestricted") || typeof value.typingEnabled !== "boolean") return null;
  if (!texts(value.introducedCards) || !texts(value.metBefore) || !parseGuidedOutbox(value, releases) || !Array.isArray(value.transitionLog)) return null;
  const session = value.session;
  if (!isRecord(session) || typeof session.seed !== "string" || !texts(session.cardSteps) || !Number.isInteger(session.moves)) return null;
  if (!Array.isArray(session.queue) || !session.queue.every(validItem) || !Array.isArray(session.played) || !session.played.every(validItem)) return null;
  if (value.checkedFeedback !== undefined) {
    const feedback = value.checkedFeedback;
    const head = session.queue[0];
    if (!isRecord(feedback) || (feedback.option !== 0 && feedback.option !== 1) ||
        !isRecord(head) || head.kind !== "checked_card" || head.key !== feedback.itemKey) return null;
  }
  if (!texts(session.metPoints) || !texts(session.learnedPoints) || !texts(session.graduatedCards)) return null;
  if (!isRecord(session.cardMisses) || !Object.values(session.cardMisses).every((misses) => Number.isInteger(misses) && (misses as number) >= 0)) return null;
  if (!textLists(session.practiceRight) || !textLists(session.practiceFailed) || !textLists(session.practiceOf) || !isRecord(session.knowThis)) return null;
  for (const trial of Object.values(session.knowThis)) {
    if (!isRecord(trial) || !texts(trial.pending) || typeof trial.missed !== "boolean") return null;
  }
  return value as unknown as GuidedCheckpointStateV1;
}

/** A small stable hash of a text (FNV-1a), as hex. */
function hashText(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * What a saved session was made from: the pack's checker version, the hashes
 * of its inputs and the lesson (with a v1 lesson's sequence digest, so an edit
 * of the play order alone retires a saved session; and, for the cards-only form
 * of a v1 lesson, a mark: the two forms of a v1 lesson share one digest, one
 * card list and one slot, and a v1 lesson has no points to tell them apart, so
 * the mark retires a session saved in the other form, its records carried, as
 * toggling non-guided mode does for a v0 lesson). A checkpoint of another
 * pack is not resumed.
 */
export function guidedPlanFingerprint(pack: Pick<GuidedPack, "checkerVersion" | "inputs">, lesson: GuidedLesson): string {
  const inputs = Object.keys(pack.inputs).sort().map((path) => `${path}=${pack.inputs[path]}`).join("\n");
  const points = lesson.points.map((point) => `${point.pointId}:${point.practice.map((entry) => entry.instance.exerciseInstanceId).join(",")}`).join(";");
  const sequence = lesson.sequenceSha256 === undefined ? "" : `\n${lesson.sequenceSha256}${lesson.cardsOnly === true ? "\ncards-only" : ""}`;
  return `guided-${hashText(`${pack.checkerVersion}\n${inputs}`)}-${hashText(`${lesson.foundationsLessonId}\n${lesson.preloadCardIds.join(",")}\n${points}${sequence}`)}`;
}

// ---------------------------------------------------------------------------
// The runtime
// ---------------------------------------------------------------------------

/** The checkpoint could not be saved: the step was not accepted, and nothing was recorded for it. */
export class GuidedSaveError extends Error {
  public readonly cause: unknown;
  constructor(cause: unknown) {
    super("The Guided session could not be saved");
    this.cause = cause;
    this.name = "GuidedSaveError";
  }
}

export interface GuidedOpenInput {
  pack: GuidedPack;
  lesson: GuidedLesson;
  /** The ids of the cards the learner has learned. */
  progressKeys?:ReadonlyMap<string,string>;
  learnedCards: ReadonlySet<string>;
  /** The grammar points met before (`grammarPointsMet`). */
  metPoints: ReadonlySet<string>;
  /** The grammar points learned, in either style (`completedPieces`). */
  learnedPoints: ReadonlySet<string>;
  completedChecks?: ReadonlySet<string>;
  focusCheck?: string;
  accessMode: GuidedAccessMode;
  typingEnabled: boolean;
  /** The seed of a new session. A resumed session keeps its own. */
  seed: string;
  /**
   * The Learn session's word count for a play order (`playOrderOpenUnits`): when given, a session with the Learn
   * session's five card steps is paced as the Learn session paces its cards (`pacePlayOrder`). Left out, the queue
   * plays front to back.
   */
  openUnits?: number;
  /**
   * The Learn sitting size N (`guidedSittingSize`): when given, a lesson with a play order plays at most N new
   * items, and the rest of the lesson follows in later sittings. Left out, the session is the whole lesson.
   */
  sittingSize?: number;
  deps: GuidedRuntimeDeps;
}

export interface GuidedAnswerInput {
  correct: boolean;
  /** Whether typed input is on now; it decides whether a typed item or its choice twin was shown. The session's own setting when left out. */
  typingEnabled?: boolean;
  responseMs?: number;
  /** The learner opened "More" from this item before answering. */
  explanationOpened?: boolean;
}

/** The checkpoint place of this lesson for the active learner (the woven view reads it before it shows a held screen). */
export function guidedCheckpointContext(input: Pick<GuidedOpenInput, "pack" | "lesson" | "deps">): CheckpointContext {
  return contextOf(input);
}

type SessionOwner = ReturnType<GuidedRuntimeDeps["owner"]>;
function contextOf(input: Pick<GuidedOpenInput, "pack" | "lesson" | "deps">, owner: SessionOwner = input.deps.owner()): CheckpointContext {
  const digest = packSha256(input.pack);
  return {
    product: owner.product,
    accountId: owner.accountId,
    language: input.pack.language,
    lessonId: input.lesson.foundationsLessonId,
    mode: guidedCheckpointMode(input.lesson),
    contentVersion: input.pack.courseVersion,
    planFingerprint: guidedPlanFingerprint(input.pack, input.lesson) + (digest ? ":" + digest : ""),
  };
}

/** The Learn session's pacing of a play order, when the launch gives its word count (`GuidedOpenInput.openUnits`). */
function paceOf(input: GuidedOpenInput): PlayOrderPace | null {
  return input.openUnits === undefined ? null : { openUnits: input.openUnits, learnedCards: input.learnedCards };
}

/**
 * Apply Learn pacing to play orders with all five card steps. Keep other sessions unchanged.
 */
function pacedSession(session: GuidedSessionState, lesson: GuidedLesson, pace: PlayOrderPace | null): GuidedSessionState {
  return pace !== null && guidedLessonIsFixed(lesson) && session.cardSteps[0] === "flip_fwd" ? pacePlayOrder(session, lesson, pace) : session;
}

/**
 * The sitting size of a launch for this lesson: only a lesson with a play order plays in sittings. A launch
 * with learn zero opens no runtime at all (PlayOrderSession); a size below 1 here plays the whole lesson.
 */
function sittingSizeOf(input: GuidedOpenInput): number | null {
  return input.sittingSize !== undefined && input.sittingSize >= 1 && guidedLessonIsFixed(input.lesson) ? input.sittingSize : null;
}

/** The unit keys with a played step: they count as seen for a Pattern's prerequisite. */
function playedUnits(session: Pick<GuidedSessionState, "played">): Set<string> {
  return new Set(session.played.flatMap((item) => playOrderUnitKey(item) ?? []));
}

/** True when a state carries a valid sitting and rest; otherwise the session plays as stored. */
function hasSitting(state: GuidedCheckpointStateV1): state is GuidedCheckpointStateV1 & { sitting: GuidedSitting; rest: GuidedItem[] } {
  return isGuidedSitting(state.sitting) && Array.isArray(state.rest) && state.rest.every(validItem);
}

/**
 * The visit is over: its queue is played and no later sitting follows (no sitting, Done chosen, or no new unit left in
 * the rest, a waiting Pattern counted). A played sitting with a new unit left stays open, so the end of the
 * sitting is resumed until a choice is committed.
 */
function visitOver(state: GuidedCheckpointStateV1, lesson: GuidedLesson, learnedCards: ReadonlySet<string>): boolean {
  if (!guidedSessionDone(state.session)) return false;
  return !hasSitting(state) || state.closed === true || guidedSittingRemaining(state.rest, lesson, learnedCards) === "none";
}

/**
 * Whether a record is from after the last reset. This is asked of the record itself, not of its session. A check is as old
 * as the cards and answers it rests on, not as its last answer.
 */
function counts(entry: GuidedProgressWrite, epoch: string): boolean {
  return entry.kind === "grammar_point_learned" && entry.assessment ? entry.assessment.resetEpoch === epoch : entry.at >= epoch;
}

/** Legacy slots predate baselines, so compare their start time instead. */
export function guidedSlotIsStale(state: GuidedCheckpointStateV1, createdAt: number, epoch: string): boolean {
  return state.resetBaseline !== undefined ? state.resetBaseline !== epoch : new Date(createdAt).toISOString() < epoch;
}

/**
 * Open the lesson's Guided session: resume the saved one, or start a new one.
 *
 * A saved session is resumed when it is this account's active checkpoint for
 * this lesson, made from this pack, and not expired. Its outbox is then
 * written again. A replacement starts at revision 0 and carries any accepted
 * records from the previous session only within the same epoch.
 *
 * A reset, also one in another tab, can come at any moment of the opening. Then
 * the lesson is planned again from what is learned since, and the session just
 * made is replaced like any other from before a reset. A session that another
 * tab started after that reset is kept.
 *
 * In a tab with an older version it doesn't open while a passed check of a
 * newer one waits in the saved session: only the newer one can judge it.
 */
export async function openGuidedRuntime(input: GuidedOpenInput): Promise<{ runtime: GuidedRuntime; resumed: boolean }> {
  const { deps, pack: { language } } = input;
  const owner = deps.owner();
  for (let tries = 1; ; tries++) {
    const epoch = await deps.progressEpoch?.(language, true) ?? PROGRESS_EPOCH_FLOOR;
    // The launch's lists don't say when they were read. Once there is a reset, they can be from before it.
    const plan = epoch === PROGRESS_EPOCH_FLOOR ? input : { ...input, ...await deps.learnedNow?.(input) };
    let opened: Awaited<ReturnType<typeof openAt>>;
    try { opened = await openAt(plan, epoch, owner); }
    catch (error) {
      if (tries < RESET_TRIES && error instanceof GuidedSaveError && error.cause instanceof ProgressResetError) continue;
      throw error;
    }
    // Reset after reset: at last it goes on, as after a reset in the middle of a lesson.
    if (await opened.runtime.startWrites() || tries === RESET_TRIES) return opened;
  }
}
const RESET_TRIES = 3;

/** Whether this version is the installed course's own or one before it. The course's row names them all, tree 2 included. */
async function knownVersion(pack: GuidedPack, version: string): Promise<boolean> {
  const row = (await import("./simpleTreeInventory")).inventory(pack.language);
  return [pack.courseVersion, row?.predecessor, ...row?.earlier ?? [], ...earlierOf(pack).map((one) => one.version)].includes(version);
}

async function openAt(input: GuidedOpenInput, epoch: string, owner: SessionOwner): Promise<{ runtime: GuidedRuntime; resumed: boolean }> {
  const { lesson,progressKeys } = input;
  const deps:GuidedOpenInput["deps"]=progressKeys ? {...input.deps,
    cardEvent: event=>input.deps.cardEvent({...event,cardId:progressKeys.get(event.cardId)??event.cardId})
  } : input.deps;
  const context = contextOf(input, owner);
  const slot = await deps.store.inspectSlot(context);
  let outbox: GuidedProgressWrite[] = [], setAside: unknown[] = [];
  /** A retired session whose queue can't go on as it is, and the revision it was read at. */
  let blocked: { queue: GuidedProgressWrite[]; setAside: unknown[]; revision: number } | undefined;
  const releases = checksFor(input.pack);
  const ownsCheck = input.pack.language === "sv" && boundLesson(input.pack, lesson, "owner");
  let savedCheck = false;
  if (slot.kind === "record") {
    // The final fingerprint segment binds lesson id, preload ids and the pinned
    // node sequence. Keep that saved place when only the pack revision changes
    // to deliver a checked card in an existing node.
    const previousFingerprint = slot.envelope.planFingerprint;
    const sameOrder = lesson.checkedCards?.length && /^guided-[0-9a-f]+-[0-9a-f]+$/.test(previousFingerprint) &&
      previousFingerprint.split("-").at(-1) === context.planFingerprint.split("-").at(-1);
    const assessed = assessCheckpointCompatibility(slot.envelope, sameOrder ? { ...context, planFingerprint: previousFingerprint } : context, deps.now());
    const state = parseGuidedCheckpointState(slot.envelope.state, releases);
    const checks = (state?.outbox ?? []).flatMap((entry) => {
      const release = entry.kind === "grammar_point_learned" && entry.assessment && releaseOf(entry, releases);
      return release ? [{ entry, release, held: assessedCheckpoint(entry.assessment!, slot.envelope, release) }] : [];
    });
    const retired = slot.envelope.status === "discarded";
    const stored = slot.envelope.state as GuidedCheckpointStateV1;
    // An older app moved an open session to the new boundary with a check from before it: that session is given up too.
    const stale = guidedSlotIsStale(stored, slot.envelope.createdAt, epoch) || checks.some(({ entry }) => entry.assessment!.resetEpoch < epoch);
    // The saved session can also be the newer one: another tab reset the progress and started it after this opening read the
    // last reset. Nothing of it is given up then, and the lesson is planned again from that reset.
    if (stale && (await deps.progressEpoch?.(input.pack.language, true) ?? PROGRESS_EPOCH_FLOOR) !== epoch) {
      throw new GuidedSaveError(new ProgressResetError());
    }
    // A passed check waits here from a version that this one doesn't know: a newer one, in another tab. Only that version can
    // write it, and only while this session shows how it was passed. So the session stays as it is, and nothing opens here.
    const waits = (entry: unknown) => isRecord(entry) && isRecord(entry.assessment) && !((entry.assessment.resetEpoch as string) < epoch);
    if (slot.envelope.status === "active" && !stale && guidedOutbox(slot.envelope).some(waits) &&
        !await knownVersion(input.pack, slot.envelope.contentVersion)) {
      throw new Error("A newer version has a passed check waiting in this lesson");
    }
    // A discarded session proves nothing, so its check is asked again. In an open one this is a fault.
    if (!retired && !stale && checks.some(({ release, held }) => release.current && (!held || !boundLesson(input.pack, lesson, "owner")))) {
      throw new Error("Invalid Swedish checkpoint evidence");
    }
    // A visit closed with Done is not resumed: it is replaced, its waiting records carried.
    const earlier = checks.filter(({ release }) => !release.current);
    if (!stale && !earlier.length && assessed.kind === "compatible" && state && state.lessonId === lesson.foundationsLessonId && state.closed !== true) {
      const runtime = new GuidedRuntime(assessed.checkpoint, lesson, deps, input.pack, paceOf(input), input.learnedCards);
      await runtime.restoreCheckedCards(input.completedChecks, input.focusCheck);
      const size = sittingSizeOf(input);
      if (size !== null && !("sitting" in state) && !("rest" in state)) {
        await runtime.limitLegacySitting(size);
      }
      return { runtime, resumed: true };
    }
    // A passed check that isn't written yet is written first, to the address of its own version, while its session still
    // proves it. When that fails, the old session stays as it is, and the next opening tries again.
    const written = new Set<unknown>();
    if (!stale) for (const { entry, release, held } of checks) {
      if (!held) continue;
      try { await deps.writer.write(entry, owner, release); }
      catch (error) { throw new GuidedSaveError(error); }
      deps.cardEventsSaved?.();
      written.add(entry);
      savedCheck = true;
    }
    // Every other record goes on to the new session, except those from before a reset and checks that aren't proven.
    const queue = guidedOutbox(slot.envelope) as GuidedProgressWrite[];
    const guided = stored.stateSchema === 1 && stored.kind === "guided";
    outbox = queue.filter((entry) => guided && validWrite(entry, releases) && (entry.kind === "attempt" || !entry.assessment) &&
      counts(entry, epoch));
    const carried = new Set<unknown>(outbox);
    const kept = Array.isArray(stored.setAside) ? stored.setAside : [];
    setAside = [...kept, ...queue.filter((entry) => !carried.has(entry) && !written.has(entry))];
    if (slot.envelope.status === "active") {
      // Its own check's proof doesn't count while a discarded session is in the slot. A completed one keeps it, also when
      // the new session can't be saved.
      const proven = !stale && !!state && ownsCheck && await readProof();
      if (proven || outbox.length !== queue.length) {
        // The store accepts a new session only with the waiting records of the one it replaces, so the others leave the
        // old session as it is retired.
        try {
          await deps.store.commit({
            checkpoint: { ...slot.envelope, revision: slot.envelope.revision + 1, status: proven ? "completed" : "discarded",
              state: { ...stored, outbox, ...(setAside.length > 0 && { setAside }) } },
            expectedRevision: slot.envelope.revision, operationId: deps.newId(), events: [],
          });
        } catch (error) { throw new GuidedSaveError(error); }
      } else await deps.store.retireSlot({ context, token: slot.token, disposition: "discarded" });
    } else if (outbox.length !== queue.length) blocked = { queue, setAside: kept, revision: slot.envelope.revision };
  } else if (slot.kind === "malformed") {
    await deps.store.retireSlot({ context, token: slot.token, disposition: "discarded" });
  } else if (slot.kind === "foreign") {
    throw new Error("The Guided session's place belongs to another account");
  }

  // The launch's snapshot of learned state, with the records still waiting in the carried outbox: a
  // point learned in the replaced session whose record is not written yet is learned here too, and is not planned again.
  const waiting = (kind: GuidedPointWrite["kind"]) => outbox.filter((entry) => entry.kind === kind).map((entry) => entry.pointId);
  const metPoints = new Set([...input.metPoints, ...waiting("grammar_point_met")]);
  const learnedPoints = new Set([...input.learnedPoints, ...waiting("grammar_point_learned"), ...(savedCheck ? [SV_OWNER] : [])]);
  // A generic learned event alone cannot skip the checked assessment. Its proof can, also when it was written
  // after the launch read what is learned.
  if (ownsCheck) {
    if (await readProof(releases)) learnedPoints.add(SV_OWNER);
    else learnedPoints.delete(SV_OWNER);
  }
  if (learnedPoints.has(SV_TARGET) && lesson.items?.some(i => i.itemId === SV_TARGET) &&
      (await svAccess(input.pack)).block) learnedPoints.delete(SV_TARGET);
  if (privateGuided() && learnedPoints.has(FI964) && lesson.items?.some(i => i.itemId === FI964) &&
      await privateFiBlock(input.pack)) learnedPoints.delete(FI964);
  // A learned Pattern played again was met before, whether or not that has its own record.
  const replayed = lesson.patternReview && lesson.patternOnly && learnedPoints.delete(lesson.patternOnly) ? lesson.patternOnly : undefined;
  const planInput = {
    lesson,
    learnedCards: input.learnedCards,
    metPoints,
    learnedPoints,
    completedChecks: input.completedChecks,
    flipsOnly: flipsOnlyPatterns(input.pack, lesson),
    accessMode: input.accessMode,
    seed: input.seed,
    typingEnabled: input.typingEnabled,
  };
  // A lesson with a play order plays its fixed sequence in the Learn session, each word card with the Learn session's own five
  // steps; any other lesson keeps the adaptive plan. A session saved with the
  // earlier card steps resumes as it was saved: its queue holds its own steps.
  const plan = guidedLessonIsFixed(lesson)
    ? buildFixedGuidedPlan({ ...planInput, cardSteps: [...gauntletStepSequence(input.typingEnabled !== false)] })
    : buildGuidedPlan(planInput);
  // A Learn sitting: the first N new items of the plan; the rest of the plan follows in later sittings.
  const size = sittingSizeOf(input);
  const started = startGuidedSession(plan, lesson);
  const sitting = size === null ? null : selectGuidedSitting(started.queue, lesson, size, new Set(), [], input.learnedCards);
  const cut = sitting === null ? null : splitGuidedSitting(started.queue, sitting);
  const state: GuidedCheckpointStateV1 = {
    stateSchema: 1,
    kind: "guided",
    lessonId: lesson.foundationsLessonId,
    accessMode: input.accessMode,
    typingEnabled: input.typingEnabled,
    session: pacedSession(cut === null ? started : { ...started, queue: cut.queue }, lesson, paceOf(input)),
    introducedCards: [],
    metBefore: [...lesson.points.map((point) => point.pointId), ...(lesson.items ?? []).filter((entry) => entry.kind === "pattern").map((entry) => entry.itemId)]
      .filter((pointId) => metPoints.has(pointId) || learnedPoints.has(pointId) || pointId === replayed),
    resetBaseline: epoch,
    outbox,
    ...(setAside.length > 0 && { setAside }),
    transitionLog: [],
    ...(sitting !== null && cut !== null ? { sitting, rest: cut.rest } : {}),
  };
  const now = deps.now();
  const envelope: CheckpointEnvelope = {
    ...context,
    schema: 1,
    id: deps.newId(),
    revision: 0,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + CHECKPOINT_IDLE_LIFETIME_MS,
    status: visitOver(state, lesson, input.learnedCards) && outbox.length === 0 ? "completed" : "active",
    state,
  };
  // Left before the first save: an empty session isn't saved, unless the page comes back. One that carries records
  // of an earlier session is saved all the same, in both its saves: those were earned. Nothing is awaited between this and the save.
  if (!blocked && outbox.length === 0 && setAside.length === 0) while (deps.leaving?.left) await deps.leaving.back();
  let saved: CommitResult;
  try {
    if (blocked) {
      // An older app, or a reset after a failed start, can leave a retired session with records that can't go on. The store
      // lets no session start without them. So this one starts with that queue as it was, if the slot is still at the
      // revision read above, and lets it go in its next save. Its baseline is no reset's: should it stop in between, every
      // app takes it for a session from before a reset, and nothing in the queue is written.
      await deps.store.commit({
        checkpoint: { ...envelope, status: "active", state: { ...state, outbox: blocked.queue, setAside: blocked.setAside, resetBaseline: "" } },
        expectedRevision: blocked.revision, operationId: deps.newId(), events: [], enforceExpiry: true,
      });
      saved = await deps.store.commit({
        checkpoint: { ...envelope, revision: 1 },
        expectedRevision: 0, operationId: deps.newId(), events: [], enforceExpiry: true,
      });
    } else saved = await deps.store.commit({ checkpoint: envelope, expectedRevision: null, operationId: deps.newId(), events: [], enforceExpiry: true });
  } catch (error) {
    throw new GuidedSaveError(error);
  }
  const runtime = new GuidedRuntime(saved.current, lesson, deps, input.pack, paceOf(input), input.learnedCards);
  const focusCheck = input.focusCheck ?? lesson.checkedCards?.find((card) =>
    input.learnedCards.has(card.itemId) && !input.completedChecks?.has(card.itemId)
  )?.itemId;
  if (focusCheck && envelope.status === "active") await runtime.restoreCheckedCards(input.completedChecks, focusCheck);
  return { runtime, resumed: false };
}

interface Step {
  session: GuidedSessionState;
  writes: GuidedProgressWrite[];
  events: AnyEvent[];
  introduced?: string;
}

/**
 * The explanation card on the screen, when its point is not met yet: leaving the
 * card (Continue, "I know this") or opening "More" from it records the point as met.
 * Null for any other item, and for a point met before this session or already met in it.
 */
function unmetExplanation(state: GuidedCheckpointStateV1, item: GuidedItem | null | undefined): Extract<GuidedItem, { kind: "explanation" }> | null {
  if (item?.kind !== "explanation") return null;
  return state.metBefore.includes(item.pointId) || state.session.metPoints.includes(item.pointId) ? null : item;
}

/** The point a v1 pattern item's first fragment card meets: there is no explanation screen. */
function unmetPatternItem(lesson: GuidedLesson, state: GuidedCheckpointStateV1, item: GuidedItem | null | undefined): string | null {
  if (item?.kind !== "fragment" || item.index !== 0) return null;
  if (!lesson.items?.some((entry) => entry.kind === "pattern" && entry.itemId === item.pointId)) return null;
  return state.metBefore.includes(item.pointId) || state.session.metPoints.includes(item.pointId) ? null : item.pointId;
}

export class GuidedRuntime {
  private current: CheckpointEnvelope;
  private tail: Promise<void> = Promise.resolve();
  /** Keys written since the last save that cleared them. */
  private readonly written = new Set<string>();
  private failedWrite: unknown = null;
  private unconfirmedMove: CheckpointCommit | null = null;

  private readonly lesson: GuidedLesson;
  private readonly packMeta: PackMeta;
  private readonly deps: GuidedRuntimeDeps;
  private readonly pace: PlayOrderPace | null;
  /** The learner's learned cards at this launch: a unit of one is a refresher in a sitting. */
  private readonly learnedCards: ReadonlySet<string>;
  constructor(
    envelope: CheckpointEnvelope,
    lesson: GuidedLesson,
    deps: GuidedRuntimeDeps,
    packMeta: PackMeta,
    pace: PlayOrderPace | null = null,
    learnedCards: ReadonlySet<string> = new Set(),
  ) {
    this.lesson = lesson;
    this.packMeta = packMeta;
    this.deps = deps;
    this.pace = pace;
    this.learnedCards = learnedCards;
    this.current = structuredClone(envelope);
    if (!parseGuidedCheckpointState(this.current.state)) throw new Error("Not a Guided session checkpoint");
  }

  /** The session's id: the first part of every attempt key. */
  get sessionId(): string {
    return this.current.id;
  }

  get revision(): number {
    return this.current.revision;
  }

  get state(): GuidedCheckpointStateV1 {
    return this.current.state as GuidedCheckpointStateV1;
  }

  /**
   * The current unanswered item, or null when the queue is finished. A typed step saved for a card that now ends after its
   * example is shown as that example card again.
   */
  get item(): GuidedItem | null {
    const item = currentGuidedItem(this.state.session);
    if (item?.kind !== "production" || !this.flipsOnly(item)) return item;
    return { kind: "fragment", key: `fragment:${item.pointId}:1`, pointId: item.pointId, index: 1, words: [] };
  }

  private flipsOnly(item: GuidedItem | null): boolean {
    return resolveV2PatternStep(this.packMeta, this.lesson, item).kind === "flips-only";
  }

  get done(): boolean {
    return guidedSessionDone(this.state.session);
  }

  /** The records accepted and not yet written. They are written again by `retryWrites` and on resume. */
  get pendingWrites(): GuidedProgressWrite[] {
    return this.state.outbox.filter((entry) => !this.written.has(entry.key));
  }

  /** Why the last write of a record failed, or null. The step it belongs to is saved; only its record waits. */
  get writeError(): unknown {
    return this.failedWrite;
  }

  /** Replace the legacy card steps and revisit a missed check without moving the saved next item. */
  async restoreCheckedCards(completed: ReadonlySet<string> = new Set(), focus?: string): Promise<void> {
    if (!this.lesson.checkedCards?.length) return;
    const state = this.state;
    const { session } = state;
    let queue = session.queue;
    let rest = state.rest;
    const units = (this.lesson.nodes ?? []).map((node) =>
      node.type === "pattern" ? `item:${node.pointId}` : `${node.phrase ? "item" : "card"}:${node.cardId}`
    );
    for (const card of this.lesson.checkedCards) {
      const key = `card:${card.itemId}`;
      const isOwner = (entry: GuidedItem) => playOrderUnitKey(entry) === key;
      const isCheck = (entry: GuidedItem) => entry.kind === "checked_card" && isOwner(entry);
      const afterOwner = (entry: GuidedItem) => units.indexOf(playOrderUnitKey(entry) ?? "") > units.indexOf(key);
      const visitedHeld = card.status !== "ready" && session.played.some(isCheck);
      const focusHere = focus === card.itemId;
      if (card.status === "ready" && completed.has(card.itemId)) {
        const feedback = state.checkedFeedback;
        if (feedback?.itemKey === checkedCardStep(card.itemId).key && card.check.options[feedback.option]?.keyed) continue;
        if (queue.some(isOwner)) queue = queue.filter((entry) => !isOwner(entry));
        if (rest?.some(isOwner)) rest = rest.filter((entry) => !isOwner(entry));
        continue;
      }
      if (!focusHere && (visitedHeld || queue.some(isCheck) || rest?.some(isCheck))) continue;
      if (focusHere && queue[0] && isCheck(queue[0])) continue;
      const at = queue.findIndex((entry) => isOwner(entry) || afterOwner(entry));
      const reached = session.played.some((entry) => isOwner(entry) || afterOwner(entry)) ||
        (queue[0] !== undefined && afterOwner(queue[0])) || this.learnedCards.has(card.itemId);
      const step = checkedCardStep(card.itemId);
      if (focusHere || reached || at !== -1 || rest === undefined) {
        const insert = focusHere || reached ? 0 : at === -1 ? queue.length : at;
        queue = [...queue.slice(0, insert), step, ...queue.slice(insert)].filter((entry) => entry === step || !isOwner(entry));
        if (rest?.some(isOwner)) rest = rest.filter((entry) => !isOwner(entry));
      } else {
        const atRest = rest.findIndex((entry) => isOwner(entry) || afterOwner(entry));
        const insert = atRest === -1 ? rest.length : atRest;
        rest = [...rest.slice(0, insert), step, ...rest.slice(insert)].filter((entry) => entry === step || !isOwner(entry));
      }
    }
    const feedback = state.checkedFeedback;
    const owner = queue[0];
    const keepFeedback = feedback && owner?.kind === "checked_card" && owner.key === feedback.itemKey && completed.has(owner.cardId);
    if (queue === session.queue && rest === state.rest && (!feedback || keepFeedback)) return;
    const { checkedFeedback: _feedback, ...previous } = state;
    await this.save({ ...previous, session: { ...session, queue }, ...(rest ? { rest } : {}), ...(keepFeedback ? { checkedFeedback: feedback } : {}) }, []);
  }

  /** Give a pre-sittings queue a Learn limit without replaying or replanning its saved work. */
  async limitLegacySitting(size: number): Promise<void> {
    const state = this.state;
    if ("sitting" in state || "rest" in state) return;
    const { session } = state;
    const seen = playedUnits(session);
    const head = session.queue[0];
    const headKey = head ? playOrderUnitKey(head) : null;
    const queuedKeys = new Set(session.queue.map(playOrderUnitKey));
    const held = guidedSittingUnits([...session.played, ...session.queue], this.lesson, this.learnedCards)
      .filter(({ key }) => queuedKeys.has(key) && (seen.has(key) || key === headKey));
    const heldKeys = new Set(held.map(({ key }) => key));
    const counted = held.filter(({ refresher }) => !refresher).slice(0, size).map(({ key }) => key);
    const waiting = session.queue.filter((entry) => {
      const key = playOrderUnitKey(entry);
      return key !== null && !heldKeys.has(key);
    });
    const sitting = selectGuidedSitting(waiting, this.lesson, size - counted.length, seen, [], this.learnedCards);
    sitting.n = size;
    sitting.itemKeys.unshift(...counted);
    const anchor = sitting.itemKeys.at(-1);
    if (anchor === undefined) return; // Only already-learned work is left.

    // Finish work already in progress even if the old pacing window was larger.
    const countedKeys = new Set(sitting.itemKeys);
    for (const key of heldKeys) {
      if (!countedKeys.has(key)) sitting.attach[key] = anchor;
    }
    const { rest } = splitGuidedSitting(waiting, sitting);
    const hasLaterSitting = guidedSittingRemaining(rest, this.lesson, this.learnedCards) !== "none";
    if (!hasLaterSitting) {
      for (const entry of rest) sitting.attach[playOrderUnitKey(entry)!] = anchor;
    }
    const deferred = new Set(hasLaterSitting ? rest : []);
    const queue = session.queue.filter((entry) => !deferred.has(entry));
    await this.save({ ...state, session: { ...session, queue }, sitting, rest: [...deferred] }, [], true);
  }

  /** The sitting of this session, or null for a session played as the whole lesson. */
  get sitting(): GuidedSitting | null {
    return hasSitting(this.state) ? this.state.sitting : null;
  }

  /** The sitting is played and the rest of the lesson holds a new item: the end of the sitting offers Continue and Done. */
  get sittingEnd(): boolean {
    return this.done && !visitOver(this.state, this.lesson, this.learnedCards);
  }

  /**
   * "Continue with the next items" at the end of a sitting: the next sitting of the rest, saved
   * before its first step. Nothing happens anywhere else.
   */
  nextSitting(size: number): Promise<GuidedCheckpointStateV1> {
    return this.enqueue(async () => {
      const state = this.state;
      if (!hasSitting(state) || !this.sittingEnd) return state;
      const priorKeys = [...state.sitting.priorKeys, ...guidedSittingKeys(state.sitting)];
      const sitting = selectGuidedSitting(state.rest, this.lesson, size, playedUnits(state.session), priorKeys, this.learnedCards);
      const { queue, rest } = splitGuidedSitting(state.rest, sitting);
      const session = pacedSession({ ...state.session, queue }, this.lesson, this.pace);
      await this.save({ ...state, session, sitting, rest, outbox: this.pendingWrites }, [], true);
      await this.flush();
      return this.state;
    });
  }

  /**
   * "Done" at the end of a sitting: the visit is closed through the same save as every step. With no
   * record waiting the checkpoint is completed; with one waiting it stays active and closed until the record is
   * written, and the next launch replaces it, carrying the record. Learned cards and points stay learned. With only
   * Patterns left, Done keeps the place instead: nothing is saved, the end of the sitting stays the active
   * saved place, and the next launch resumes onto it, where Continue plays them.
   */
  endVisit(): Promise<GuidedCheckpointStateV1> {
    return this.enqueue(async () => {
      const state = this.state;
      if (!this.sittingEnd) return state;
      if (hasSitting(state) && guidedSittingRemaining(state.rest, this.lesson, this.learnedCards) === "patterns") return state;
      await this.save({ ...this.state, closed: true, outbox: this.pendingWrites }, [], true);
      await this.flush();
      return this.state;
    });
  }

  /** Continue from a screen that asks nothing: a new-word screen, a fragment or an explanation card. */
  continue(): Promise<GuidedCheckpointStateV1> {
    return this.step((state) => {
      const item = currentGuidedItem(state.session);
      // Leaving the example card of a flips-only Pattern ends it: learned, in the same save as the step.
      const ends = item !== null && !(item.kind === "fragment" && item.index === 0) && this.flipsOnly(item);
      const session = ends ? finishFlipsOnly(state.session) : continueGuided(state.session);
      const writes: GuidedProgressWrite[] = [];
      if (ends && "pointId" in item && session.learnedPoints.length > state.session.learnedPoints.length) {
        writes.push(this.pointWrite("grammar_point_learned", item.pointId));
      }
      // The explanation card of a point that was not met before, left: its lasting met record.
      const unmet = unmetExplanation(state, item);
      if (unmet) writes.push(this.pointWrite("grammar_point_met", unmet.pointId));
      const met = unmetPatternItem(this.lesson, state, item);
      if (met) writes.push(this.pointWrite("grammar_point_met", met));
      return { session, writes, events: [], introduced: item?.kind === "new_word" ? item.cardId : undefined };
    });
  }

  /** Record evidence together with the feedback state that the screen has shown. */
  showCheckedFeedback(itemKey: string, option: number): Promise<GuidedCheckpointStateV1> {
    return this.enqueue(async () => {
      const state = this.state;
      const item = this.item;
      if (item?.kind !== "checked_card" || item.key !== itemKey || state.checkedFeedback) return state;
      const card = this.lesson.checkedCards?.find((entry) => entry.itemId === item.cardId);
      if (card?.status !== "ready" || !card.check.options[option]?.keyed) return state;
      const owner = checkedCardOwner(this.lesson, card);
      if (!owner) return state;
      const language = this.current.language;
      const events: AnyEvent[] = [{
        id: this.deps.newId(),
        device: getDeviceId(),
        ts: new Date(this.deps.now()).toISOString(),
        type: "guided_checked_card_completed",
        lang: language,
        evidence_key: owner.key,
        evidence_version: owner.version,
        lesson_ordinal: owner.lesson_ordinal,
        node_index: owner.node_index,
        card_id: owner.card_id,
        synced: false,
      }];
      const graduated = !this.learnedCards.has(item.cardId);
      if (graduated) events.push(this.deps.cardEvent({ language, cardId: item.cardId, mode: "mc", misses: 0 }));
      const session = graduated
        ? { ...state.session, graduatedCards: [...state.session.graduatedCards, item.cardId] }
        : state.session;
      const accepted = await this.save({ ...state, session, checkedFeedback: { itemKey, option } }, events, true);
      if (accepted && graduated) this.deps.cardEventsSaved?.();
      return this.state;
    });
  }

  /** After feedback, return to the exact next step that was waiting in the checkpoint. */
  finishCheckedCard(itemKey: string): Promise<GuidedCheckpointStateV1> {
    return this.enqueue(async () => {
      const state = this.state;
      const item = this.item;
      if (item?.kind !== "checked_card" || item.key !== itemKey) return state;
      const card = this.lesson.checkedCards?.find((entry) => entry.itemId === item.cardId);
      if (!card || (card.status === "ready" && state.checkedFeedback?.itemKey !== itemKey)) return state;
      const { checkedFeedback: _feedback, ...rest } = state;
      const session = {
        ...state.session,
        queue: state.session.queue.slice(1),
        played: [...state.session.played, item],
        moves: state.session.moves + 1,
      };
      await this.save({ ...rest, session }, [], true);
      return this.state;
    });
  }

  /** Answer the current item: a card step, a practice item or a cloze sentence. */
  answer(input: GuidedAnswerInput): Promise<GuidedCheckpointStateV1> {
    return this.step((state) => {
      const item = currentGuidedItem(state.session);
      // A flips-only card asks nothing: an answer changes nothing.
      if (this.flipsOnly(item)) return null;
      // A fixed-sequence lesson brings retries back inside their card block or Pattern.
      const session = (guidedLessonIsFixed(this.lesson) ? answerFixedGuided : answerGuided)(state.session, input.correct);
      const writes: GuidedProgressWrite[] = [];
      const events: AnyEvent[] = [];
      if (item?.kind === "card_step" && session.graduatedCards.length > state.session.graduatedCards.length) {
        // The card passed its last step: the Learn session's review event, with the rating its misses give.
        events.push(this.deps.cardEvent({
          language: this.current.language,
          cardId: item.cardId,
          mode: item.step === "typed" ? "typed" : "mc",
          misses: state.session.cardMisses[item.cardId] ?? 0,
        }));
      }
      if (item?.kind === "production") {
        // A phrase item's card passed its typed step: the card's review event. A pattern item is learned: its record.
        if (item.cardId !== undefined && session.graduatedCards.length > state.session.graduatedCards.length) {
          events.push(this.deps.cardEvent({ language: this.current.language, cardId: item.cardId, mode: "typed", misses: state.session.cardMisses[item.cardId] ?? 0 }));
        }
        if (session.learnedPoints.length > state.session.learnedPoints.length) {
          const proof = item.pointId === SV_OWNER && input.correct && !item.cardId && state.resetBaseline &&
            this.current.language === "sv" && "lessons" in this.packMeta
            ? assessment(this.packMeta as GuidedPack, this.lesson, this.current, state.resetBaseline, item.attempt)
            : undefined;
          writes.push(this.pointWrite("grammar_point_learned", item.pointId, proof));
        }
      }
      if (item?.kind === "practice") {
        writes.push(this.attemptWrite(item, input, state));
        if (session.learnedPoints.length > state.session.learnedPoints.length) {
          writes.push(this.pointWrite("grammar_point_learned", item.pointId));
        }
      }
      // A cloze answer writes no record: it counts only inside the session.
      return { session, writes, events };
    });
  }

  /** A word card leaves the session from a card step: "I already know this word" or a report (the card writes its own record). */
  skipCard(): Promise<GuidedCheckpointStateV1> {
    return this.step((state) => ({ session: skipGuidedCard(state.session), writes: [], events: [] }));
  }

  /** "I know this" on an explanation card. */
  knowThis(): Promise<GuidedCheckpointStateV1> {
    return this.step((state) => {
      const item = currentGuidedItem(state.session);
      const writes: GuidedProgressWrite[] = [];
      const unmet = unmetExplanation(state, item);
      if (unmet) writes.push(this.pointWrite("grammar_point_met", unmet.pointId));
      return { session: knowThisMove(state.session), writes, events: [] };
    });
  }

  /**
   * Save before the "More" link leaves the session. Nothing changes: the same
   * item is current when the learner comes back. Records that still wait are
   * written again first.
   */
  saveBeforeLeaving(): Promise<GuidedCheckpointStateV1> {
    return this.enqueue(() => this.settle());
  }

  /**
   * Save before the "More" link leaves the session. On the explanation card of a
   * point not met yet the point is recorded as met first: added to the
   * session's met points and written as the lasting record, through the same saved
   * outbox as any move, so the Grammar route's gate (which reads the event log)
   * opens for the learner. The queue does not move: the same card is current on
   * return, and its Continue or "I know this" then writes no second record. On any
   * other item, and for a point met before, this is `saveBeforeLeaving`.
   */
  saveForMore(): Promise<GuidedCheckpointStateV1> {
    return this.enqueue(async () => {
      const state = this.state;
      const unmet = unmetExplanation(state, currentGuidedItem(state.session));
      if (unmet) {
        const session = { ...state.session, metPoints: [...state.session.metPoints, unmet.pointId] };
        await this.save({ ...state, session, outbox: [...this.pendingWrites, this.pointWrite("grammar_point_met", unmet.pointId)] }, [], true);
      }
      return this.settle();
    });
  }

  /** Write the waiting records, then save the place (the tail of both leaves; call it inside `enqueue`). */
  private async settle(): Promise<GuidedCheckpointStateV1> {
    await this.flush();
    // A finished session with nothing waiting is closed: there is nothing left to save.
    if (this.current.status === "active") await this.save({ ...this.state, outbox: this.pendingWrites }, []);
    return this.state;
  }

  /** The first writing of a session just opened. False, with nothing written, when a reset came since it was planned. */
  startWrites(): Promise<boolean> {
    return this.enqueue(() => this.flush(true));
  }

  /** Write the waiting records again, with the same keys. Resolves to true when none is left. */
  retryWrites(): Promise<boolean> {
    return this.enqueue(async () => {
      await this.flush();
      return this.pendingWrites.length === 0;
    });
  }

  private pointWrite(kind: GuidedPointWrite["kind"], pointId: string, assessment?: Assessment): GuidedPointWrite {
    const language = this.current.language;
    return { kind, ...(assessment && { assessment }), key: assessment ? proofKey(assessment) : guidedPointKey(language, pointId, kind), language, pointId, at: new Date(this.deps.now()).toISOString() };
  }

  private attemptWrite(item: Extract<GuidedItem, { kind: "practice" }>, input: GuidedAnswerInput, state: GuidedCheckpointStateV1): GuidedAttemptWrite {
    const entry = this.lesson.points.find((point) => point.pointId === item.pointId)?.practice.find((practice) => practice.instance.exerciseInstanceId === item.itemId);
    if (!entry) throw new Error(`Guided session: the practice item ${item.itemId} is not in the lesson`);
    const shown = guidedPracticeExercise(entry, input.typingEnabled ?? state.typingEnabled).instance;
    return {
      kind: "attempt",
      key: guidedAttemptKey(this.current.id, item.itemId, item.attempt),
      language: this.current.language,
      sessionId: this.current.id,
      pointId: item.pointId,
      itemId: item.itemId,
      attempt: item.attempt,
      exerciseInstanceId: shown.exerciseInstanceId,
      sentenceId: shown.sentenceId,
      sentenceRevisionId: shown.sentenceRevisionId,
      conceptIds: [...new Set(shown.tested.map((tested) => tested.conceptId))],
      facetIds: [...new Set(shown.tested.map((tested) => tested.facetId))],
      answerMode: ANSWER_MODE[shown.capability] ?? "multiple_choice",
      correct: input.correct,
      explanationOpened: input.explanationOpened === true,
      responseMs: Math.max(0, Math.min(600_000, Math.round(input.responseMs ?? 0))),
      at: new Date(this.deps.now()).toISOString(),
    };
  }

  /** One step: build it (null changes nothing), save the checkpoint with its records in the outbox, then write the records. */
  private step(build: (state: GuidedCheckpointStateV1) => Step | null): Promise<GuidedCheckpointStateV1> {
    return this.enqueue(async () => {
      const state = this.state;
      const item = this.item;
      if (item && "pointId" in item) {
        const pack = this.packMeta as GuidedPack;
        if (item.pointId === SV_TARGET && (!boundLesson(pack, this.lesson, "target") || (await svAccess(pack)).block)) return state;
        if (item.pointId === FI964 && privateGuided() && await privateFiBlock(pack)) return state;
        if (item.pointId === SV_OWNER && privateGuided() && !sv955Absent(pack) && !boundLesson(pack, this.lesson, "owner")) return state;
      }
      const resolved = resolveV2PatternStep(this.packMeta, this.lesson, this.item);
      if (resolved.kind === "unavailable") return state;
      const owner = legacyV1ProductionOwner(this.packMeta, this.lesson, this.item);
      if (owner === null || (owner && !this.packMeta.fragmentProduction && !usableLegacyFragment(owner) && resolved.kind !== "flips-only")) return state;
      const built = build(state);
      if (!built) return state;
      const next: GuidedCheckpointStateV1 = {
        ...state,
        session: pacedSession(built.session, this.lesson, this.pace),
        introducedCards: built.introduced && !state.introducedCards.includes(built.introduced) ? [...state.introducedCards, built.introduced] : state.introducedCards,
        outbox: [...this.pendingWrites, ...built.writes],
      };
      const accepted = await this.save(next, built.events, true);
      if (accepted && built.events.length > 0) this.deps.cardEventsSaved?.();
      await this.flush();
      return this.state;
    });
  }

  /**
   * Save a state as the next revision. A conflict refreshes the local view
   * and rejects the move unless the store confirms its unacknowledged save.
   */
  private async save(next: GuidedCheckpointStateV1, events: readonly AnyEvent[], isMove = false): Promise<boolean> {
    const previous = this.current;
    const now = this.deps.now();
    const updatedAt = Math.max(now, previous.updatedAt);
    const finished = visitOver(next, this.lesson, this.learnedCards) && next.outbox.length === 0;
    const checkpoint: CheckpointEnvelope = {
      ...previous,
      revision: previous.revision + 1,
      updatedAt,
      expiresAt: updatedAt + CHECKPOINT_IDLE_LIFETIME_MS,
      // A finished queue with a record still waiting stays active, so that a resume can write it; so does the end of a
      // sitting with a new item left, until Continue or Done is chosen.
      status: finished ? "completed" : "active",
      state: next,
    };
    const write: CheckpointCommit = { checkpoint, expectedRevision: previous.revision, operationId: this.deps.newId(), events, enforceExpiry: true };
    try {
      const result = await this.deps.store.commit(write);
      this.current = result.current;
      this.unconfirmedMove = null;
      for (const key of [...this.written]) {
        if (!this.state.outbox.some((entry) => entry.key === key)) this.written.delete(key);
      }
      return true;
    } catch (error) {
      const stored = error instanceof CheckpointStoreError ? error.current : undefined;
      if (stored && stored.id === previous.id && stored.revision > previous.revision && stored.status !== "discarded" && parseGuidedCheckpointState(stored.state)) {
        this.current = structuredClone(stored);
        const unconfirmed = this.unconfirmedMove;
        this.unconfirmedMove = null;
        if (!isMove) return false;
        if (unconfirmed?.expectedRevision === previous.revision) {
          const replay = await this.deps.store.commit({ ...unconfirmed, retry: true }).catch(() => null);
          if (replay?.replayed) {
            this.current = replay.current;
            if (unconfirmed.events.length > 0) this.deps.cardEventsSaved?.();
            return false;
          }
        }
      } else if (isMove && !(error instanceof CheckpointStoreError)) {
        this.unconfirmedMove = write;
      }
      throw new GuidedSaveError(error);
    }
  }

  /** The boundary of the last reset, for the learner whose session this is. */
  private async boundary(): Promise<string> {
    const epoch = await this.deps.progressEpoch?.(this.current.language, true) ?? PROGRESS_EPOCH_FLOOR;
    const { product, accountId } = this.deps.owner();
    if (product !== this.current.product || accountId !== this.current.accountId) throw new Error("The account changed");
    return epoch;
  }

  /** A card or answer of the Swedish check is played in this session. */
  private get checkBegun(): boolean {
    return this.state.session.played.some((item) => "pointId" in item && item.pointId === SV_OWNER) &&
      boundLesson(this.packMeta as GuidedPack, this.lesson, "owner");
  }

  /** A reset came. What this session showed or recorded before it is not met any more; see `resetBaseline`. */
  private goOnAfter(epoch: string): void {
    if (this.checkBegun) return;
    const state = this.state;
    this.current = { ...this.current, state: { ...state, resetBaseline: epoch, metBefore: [], session: { ...state.session, metPoints: [] } } };
  }

  /** Take the records from before the last reset out of the queue. The same point can be met again, with the same key. */
  private leaveOutOld(epoch: string): void {
    const state = this.state, outbox = state.outbox.filter((entry) => counts(entry, epoch));
    if (outbox.length === state.outbox.length) return;
    for (const entry of state.outbox) if (!outbox.includes(entry)) this.written.delete(entry.key);
    this.current = { ...this.current, state: { ...state, outbox } };
  }

  /** Write the outbox in order, then clear what was written. A failed write stops it; the rest waits. */
  private async flush(opening = false): Promise<boolean> {
    let wrote = false;
    for (let tries = 1; ; tries++) {
      this.failedWrite = null;
      let epoch: string;
      try {
        epoch = await this.boundary();
      } catch (error) {
        // The step is saved. Without the boundary nothing is written, and nothing is left out.
        this.failedWrite = error;
        break;
      }
      if (guidedSlotIsStale(this.state, this.current.createdAt, epoch)) {
        if (opening) return false;
        this.goOnAfter(epoch);
      } else this.state.resetBaseline = epoch;
      this.leaveOutOld(epoch);
      for (const entry of this.pendingWrites) {
        try {
          await this.deps.writer.write(entry, this.current, undefined, this.deps.progressEpoch && epoch);
        } catch (error) {
          this.failedWrite = error;
          break;
        }
        this.written.add(entry.key);
        wrote = true;
      }
      // A reset came after the boundary was read: read it again, and leave out what is from before it.
      if (!(this.failedWrite instanceof ProgressResetError) || tries === RESET_TRIES) break;
    }
    const state = this.state;
    const finishing = visitOver(state, this.lesson, this.learnedCards) && this.pendingWrites.length === 0 && this.current.status === "active";
    if (!wrote && !finishing) return true;
    try {
      await this.save({ ...state, outbox: this.pendingWrites }, []);
    } catch {
      // The entries stay in the saved outbox. Writing them again later is harmless: one record per key.
    }
    return true;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work, work);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

export type PatternCompletionEvidence = {
  index: import("./content").ContentIndex;
  revision: number;
  account: string;
  epoch: string;
  completed: ReadonlyMap<string,ReadonlySet<string>>;
};

/** Completion is derived from persisted evidence, independently of the session outbox. */
export async function patternCompletionEvidence(
  index: import("./content").ContentIndex,
  snapshot: import("./events").EventLogSnapshot,
  revision: number,
  prior?: import("./simpleTreeInventory").PriorGuided,
): Promise<PatternCompletionEvidence> {
  const account = getActiveAccountId();
  if (prior && prior.index!==index) throw Error("Wrong prior evidence");
  const { patternPack } = await import("./simpleTreeInventory");
  const { getDerivationRevision } = await import("./scheduler");
  const { resetEpochFor, progressSince } = await import("./progressBoundary");
  const epoch = resetEpochFor(snapshot.progressResets,index.language);
  const events = progressSince(snapshot.all,epoch);
  const learned = new Set(events.flatMap(e=>e.type==="grammar_point_learned" && e.lang===index.language ? [e.point_id] : []));
  const required = new Set(index.lessons.flatMap(l=>l.required_patterns ?? []));
  if (index.language==="fi" && required.has(FI964) && prior?.mode!=="ordinary") {
    const pack=prior?.pack ?? patternPack(index);
    const { checkedCardOwner,checkedCardCompleted,fi964Block,fi964Prerequisite,findNode,FI18_CHECK } = await import("./guidedCheckedCard");
    const found = findNode(pack,FI18_CHECK.card_id);
    const lesson = found?.lesson;
    const card = lesson?.checkedCards?.find(c=>c.itemId===FI18_CHECK.card_id);
    const owner = lesson && card && checkedCardOwner(lesson,card);
    if (!owner || owner.key!==FI18_CHECK.key || owner.node_index!==found.nodeIndex ||
        owner.version!==FI18_CHECK.version || !fi964Prerequisite(pack,"pattern")) throw Error("Invalid checked-card evidence");
    const block=fi964Block(pack,checkedCardCompleted(events,"fi",owner),learned);
    if (block==="not-emitted") throw Error("Missing checked-card target");
    if (block) learned.delete(FI964);
  }
  if (index.language==="sv" && (required.has(SV_OWNER) || required.has(SV_TARGET))) {
    if (prior) {
      // svAccess answers for the installed course. An earlier one is judged by its own archive.
      if (!prior.sv) throw Error("Missing prior Swedish binding");
      if (prior.sv.owner) {
        const checked=learned.has(SV_OWNER) && await readProof(releasesFor(archivedRelease(prior),prior.earlier));
        if (!checked) learned.delete(SV_OWNER);
        if (!checked || !prior.catalog || !checkedP003(prior.catalog,events,prior.sv,prior.earlier)) learned.delete(SV_TARGET);
      }
    } else {
      const pack=patternPack(index);
      // A verified release without the target needs no assessment proof.
      if (!sv955Absent(pack)) {
        const access=await svAccess(pack,undefined,events);
        if (access.block==="unavailable" || !access.current()) throw Error("Unverified Swedish assessment");
        if (!await readProof(checksFor(pack))) learned.delete(SV_OWNER);
        if (access.block) learned.delete(SV_TARGET);
      }
    }
  }
  const completed = new Map<string,Set<string>>();
  for (const row of index.lessons) if (row.required_patterns) {
    completed.set(row.id,new Set(row.required_patterns.filter(id=>learned.has(id))));
  }
  if (epoch!==await progressEpoch(index.language) || revision!==getDerivationRevision() || account!==getActiveAccountId())
    throw Error("Stale Pattern evidence");
  return {index,account,epoch,revision,completed};
}
