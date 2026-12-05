/**
 * The Guided lesson's runtime: it runs the session queue, saves the
 * checkpoint, writes the records and resumes.
 *
 * The queue and its moves are `guidedSession.ts` (pure). This file adds the
 * saving around them:
 *
 * - **The checkpoint** lives in the Learn session's checkpoint store
 *  (`checkpointStore.ts`), in a slot of its own (mode `guided`), with the same
 *  envelope, revisions and operation ids. It holds the session state (the
 *  seed, the queue with the current item first, every pending second chance,
 *  the points met), the cards introduced so far, and the outbox.
 * - **Card steps** write the Learn session's review event when a card passes
 *  its last step, inside the same save as the checkpoint, as Learn does. The
 *  store takes no other kind of event inside a save.
 * - **Grammar records** (a practice attempt, `grammar_point_met`,
 *  `grammar_point_learned`) go through the **outbox**. The order of writes for
 *  a step: first the checkpoint, with the step accepted and its records in the
 *  outbox; then the records; then the outbox entries are cleared. On resume,
 *  and on every retry, the outbox is written again with the same keys. A
 *  record's key is (session id, item id, attempt number) for an attempt and
 *  (language, point id, kind) for a met or learned record, and the writer
 *  keeps one record per key. So every record exists exactly once, whenever
 *  the app closes.
 * - **A failed checkpoint save** rejects the move with `GuidedSaveError`. The
 *  item stays unanswered and nothing is recorded for it.
 * - **On resume** the session opens on the current unanswered item, with the
 *  same pending second chances. No accepted answer is asked again.
 */

import {
  CHECKPOINT_IDLE_LIFETIME_MS,
  assessCheckpointCompatibility,
  type CheckpointContext,
  type CheckpointEnvelope,
} from "./checkpointIdentity";
import { CheckpointStoreError, type CheckpointCommit, type CommitResult, type SlotInspection, type SlotToken } from "./checkpointStore";
import {
  appendGrammarAttempt,
  appendGrammarPointLearned,
  appendGrammarPointMet,
  buildReviewEvent,
  getSessionCheckpointStore,
  type AnyEvent,
  type GrammarAnswerMode,
} from "./events";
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
import { answerFixedGuided, buildFixedGuidedPlan, guidedLessonIsFixed, skipGuidedCard } from "./guidedSequence";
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
import { pacePlayOrder, playOrderUnitKey, type PlayOrderPace } from "./playOrderSession";
import { getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import { invalidate } from "./scheduler";
import { ulid } from "./ulid";

export const GUIDED_CHECKPOINT_MODE = "guided";

/** The checkpoint mode of a lesson's play: a Pattern played alone in Grammar mode has a slot of its own, apart from the lesson's. */
export function guidedCheckpointMode(lesson: Pick<GuidedLesson, "patternOnly">): string {
  return lesson.patternOnly === undefined ? GUIDED_CHECKPOINT_MODE : `${GUIDED_CHECKPOINT_MODE}-pattern:${lesson.patternOnly}`;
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
  write(entry: GuidedProgressWrite, owner: Pick<CheckpointContext, "product" | "accountId">): Promise<void>;
}

/** The part of the Learn checkpoint store that the Guided session uses. */
export interface GuidedCheckpointStore {
  inspectSlot(context: CheckpointContext): Promise<SlotInspection>;
  retireSlot(input: { context: CheckpointContext; token: SlotToken; disposition: "discarded" }): Promise<{ kind: "retired" } | { kind: "slot-changed"; current?: CheckpointEnvelope }>;
  commit(input: CheckpointCommit): Promise<CommitResult>;
}

export interface GuidedRuntimeDeps {
  store: GuidedCheckpointStore;
  writer: GuidedProgressWriter;
  /** The Learn session's event for a card that passed its last step. */
  cardEvent(input: { language: string; cardId: string; mode: "mc" | "typed"; misses: number }): AnyEvent;
  owner(): { product: string; accountId: string };
  now(): number;
  newId(): string;
  /** Called after a save that wrote card events (the scheduler's cache is then stale). */
  cardEventsSaved?(): void;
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

/** The app's own stores and events. */
export function defaultGuidedRuntimeDeps(input: { immediateReviewEnabled: boolean }): GuidedRuntimeDeps {
  return {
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
 * `guided:<item id>:<attempt number>`. Each append stores nothing when its
 * record is already there.
 */
export const guidedEventWriter: GuidedProgressWriter = {
  async write(entry, owner) {
    if (entry.kind === "attempt") {
      await appendGrammarAttempt({
        sessionId: entry.sessionId,
        presentationId: `guided:${entry.itemId}:${entry.attempt}`,
        exerciseInstanceId: entry.exerciseInstanceId,
        sentenceId: entry.sentenceId,
        sentenceRevisionId: entry.sentenceRevisionId,
        conceptIds: entry.conceptIds,
        facetIds: entry.facetIds,
        answerMode: entry.answerMode,
        outcome: entry.correct ? "correct" : "incorrect",
        firstAttempt: entry.attempt === 1,
        assisted: false,
        explanationOpened: entry.explanationOpened,
        retryCount: entry.attempt - 1,
        responseMs: entry.responseMs,
        attemptedAt: entry.at,
        lang: entry.language,
        oncePerPresentation: true,
      }, owner);
    } else if (entry.kind === "grammar_point_met") {
      await appendGrammarPointMet({ pointId: entry.pointId, metAt: entry.at, lang: entry.language }, owner);
    } else {
      await appendGrammarPointLearned({ pointId: entry.pointId, learnedAt: entry.at, lang: entry.language }, owner);
    }
  },
};

// ---------------------------------------------------------------------------
// The checkpoint state
// ---------------------------------------------------------------------------

export interface GuidedCheckpointStateV1 {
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
  /** The store's receipts of the last saves. */
  transitionLog: unknown[];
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

const ITEM_KINDS = ["new_word", "card_step", "fragment", "explanation", "practice", "cloze", "production"];

function validItem(value: unknown): value is GuidedItem {
  if (!isRecord(value) || typeof value.key !== "string" || !ITEM_KINDS.includes(value.kind as string)) return false;
  switch (value.kind) {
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

function validWrite(value: unknown): value is GuidedProgressWrite {
  if (!isRecord(value) || typeof value.key !== "string" || typeof value.language !== "string" || typeof value.pointId !== "string" || typeof value.at !== "string") return false;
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

function parseGuidedOutbox(value: unknown): GuidedProgressWrite[] | null {
  if (!isRecord(value) || value.stateSchema !== 1 || value.kind !== "guided") return null;
  return Array.isArray(value.outbox) && value.outbox.every(validWrite) ? value.outbox : null;
}

/** A stored state, checked before anything is restored from it; null when it is not a Guided checkpoint state. */
export function parseGuidedCheckpointState(value: unknown): GuidedCheckpointStateV1 | null {
  if (!isRecord(value) || value.stateSchema !== 1 || value.kind !== "guided") return null;
  if (typeof value.lessonId !== "string" || (value.accessMode !== "guided" && value.accessMode !== "unrestricted") || typeof value.typingEnabled !== "boolean") return null;
  if (!texts(value.introducedCards) || !texts(value.metBefore) || !parseGuidedOutbox(value) || !Array.isArray(value.transitionLog)) return null;
  const session = value.session;
  if (!isRecord(session) || typeof session.seed !== "string" || !texts(session.cardSteps) || !Number.isInteger(session.moves)) return null;
  if (!Array.isArray(session.queue) || !session.queue.every(validItem) || !Array.isArray(session.played) || !session.played.every(validItem)) return null;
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
  constructor(public readonly cause: unknown) {
    super("The Guided session could not be saved");
    this.name = "GuidedSaveError";
  }
}

export interface GuidedOpenInput {
  pack: GuidedPack;
  lesson: GuidedLesson;
  /** The ids of the cards the learner has learned. */
  learnedCards: ReadonlySet<string>;
  /** The grammar points met before (`grammarPointsMet`). */
  metPoints: ReadonlySet<string>;
  /** The grammar points learned, in either style (`completedPieces`). */
  learnedPoints: ReadonlySet<string>;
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
   * The Learn sitting size N: when given, a lesson with a play order plays at most N new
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

function contextOf(input: Pick<GuidedOpenInput, "pack" | "lesson" | "deps">): CheckpointContext {
  const owner = input.deps.owner();
  return {
    product: owner.product,
    accountId: owner.accountId,
    language: input.pack.language,
    lessonId: input.lesson.foundationsLessonId,
    mode: guidedCheckpointMode(input.lesson),
    contentVersion: input.pack.courseVersion,
    planFingerprint: guidedPlanFingerprint(input.pack, input.lesson),
  };
}

/** The Learn session's pacing of a play order, when the launch gives its word count (`GuidedOpenInput.openUnits`). */
function paceOf(input: GuidedOpenInput): PlayOrderPace | null {
  return input.openUnits === undefined ? null : { openUnits: input.openUnits, learnedCards: input.learnedCards };
}

/**
 * A play order with the Learn session's five card steps, paced as the Learn session; any other session (no pace, another lesson, a session saved with the earlier card steps) as it is.
 */
function pacedSession(session: GuidedSessionState, lesson: GuidedLesson, pace: PlayOrderPace | null): GuidedSessionState {
  return pace !== null && guidedLessonIsFixed(lesson) && session.cardSteps[0] === "flip_fwd" ? pacePlayOrder(session, lesson, pace) : session;
}

/**
 * The sitting size of a launch for this lesson: only a lesson with a play order plays in sittings. A launch
 * with learn zero opens no runtime at all (PlayOrderSession, R7.5); a size below 1 here plays the whole lesson.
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
 * the rest, a waiting Pattern counted: R5.10). A played sitting with a new unit left stays open, so the end of the
 * sitting is resumed until a choice is committed.
 */
function visitOver(state: GuidedCheckpointStateV1, lesson: GuidedLesson, learnedCards: ReadonlySet<string>): boolean {
  if (!guidedSessionDone(state.session)) return false;
  return !hasSitting(state) || state.closed === true || guidedSittingRemaining(state.rest, lesson, learnedCards) === "none";
}

/** A sitting's pacing window is its n: at launch, on every step after a resume, and on Continue. */
function windowOf(pace: PlayOrderPace | null, n: number): PlayOrderPace | null {
  return pace === null ? null : { ...pace, openUnits: n };
}

/**
 * Open the lesson's Guided session: resume the saved one, or start a new one.
 *
 * A saved session is resumed when it is this account's active checkpoint for
 * this lesson, made from this pack, and not expired. Its outbox is then
 * written again. A replacement starts at revision 0 and carries any accepted
 * records from the previous session into its own outbox.
 */
export async function openGuidedRuntime(input: GuidedOpenInput): Promise<{ runtime: GuidedRuntime; resumed: boolean }> {
  const { deps, lesson } = input;
  const context = contextOf(input);
  const slot = await deps.store.inspectSlot(context);
  let outbox: GuidedProgressWrite[] = [];
  if (slot.kind === "record") {
    const assessed = assessCheckpointCompatibility(slot.envelope, context, deps.now());
    const state = assessed.kind === "compatible" ? parseGuidedCheckpointState(assessed.checkpoint.state) : null;
    // A visit closed with Done is not resumed: it is replaced, its waiting records carried.
    if (assessed.kind === "compatible" && state && state.lessonId === lesson.foundationsLessonId && state.closed !== true) {
      const runtime = new GuidedRuntime(assessed.checkpoint, lesson, deps, paceOf(input), input.learnedCards);
      const size = sittingSizeOf(input);
      if (size !== null && !("sitting" in state) && !("rest" in state)) {
        await runtime.limitLegacySitting(size);
      }
      await runtime.retryWrites();
      return { runtime, resumed: true };
    }
    outbox = parseGuidedOutbox(slot.envelope.state) ?? [];
    if (slot.envelope.status === "active") {
      await deps.store.retireSlot({ context, token: slot.token, disposition: "discarded" });
    }
  } else if (slot.kind === "malformed") {
    await deps.store.retireSlot({ context, token: slot.token, disposition: "discarded" });
  } else if (slot.kind === "foreign") {
    throw new Error("The Guided session's place belongs to another account");
  }

  // The launch's snapshot of learned state, with the records still waiting in the carried outbox: a
  // point learned in the replaced session whose record is not written yet is learned here too, and is not planned again.
  const waiting = (kind: GuidedPointWrite["kind"]) => outbox.filter((entry) => entry.kind === kind).map((entry) => entry.pointId);
  const metPoints = new Set([...input.metPoints, ...waiting("grammar_point_met")]);
  const learnedPoints = new Set([...input.learnedPoints, ...waiting("grammar_point_learned")]);
  const planInput = {
    lesson,
    learnedCards: input.learnedCards,
    metPoints,
    learnedPoints,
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
    session: cut === null || sitting === null ? pacedSession(started, lesson, paceOf(input)) : pacedSession({ ...started, queue: cut.queue }, lesson, windowOf(paceOf(input), sitting.n)),
    introducedCards: [],
    metBefore: [...lesson.points.map((point) => point.pointId), ...(lesson.items ?? []).filter((entry) => entry.kind === "pattern").map((entry) => entry.itemId)]
      .filter((pointId) => metPoints.has(pointId) || learnedPoints.has(pointId)),
    outbox,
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
  let saved: CommitResult;
  try {
    saved = await deps.store.commit({ checkpoint: envelope, expectedRevision: null, operationId: deps.newId(), events: [], enforceExpiry: true });
  } catch (error) {
    throw new GuidedSaveError(error);
  }
  const runtime = new GuidedRuntime(saved.current, lesson, deps, paceOf(input), input.learnedCards);
  if (outbox.length > 0) await runtime.retryWrites();
  return { runtime, resumed: false };
}

interface Step {
  session: GuidedSessionState;
  writes: GuidedProgressWrite[];
  events: AnyEvent[];
  introduced?: string;
}

/**
 * The explanation card on the screen, when its point is not met yet (R1): leaving the
 * card (Continue, "I know this") or opening "More" from it records the point as met.
 * Null for any other item, and for a point met before this session or already met in it.
 */
function unmetExplanation(state: GuidedCheckpointStateV1, item: GuidedItem | null | undefined): Extract<GuidedItem, { kind: "explanation" }> | null {
  if (item?.kind !== "explanation") return null;
  return state.metBefore.includes(item.pointId) || state.session.metPoints.includes(item.pointId) ? null : item;
}

/** The point a v1 pattern item's first fragment card meets (spec FOUNDATIONS-REBUILD 3.8): there is no explanation screen. */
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

  constructor(
    envelope: CheckpointEnvelope,
    private readonly lesson: GuidedLesson,
    private readonly deps: GuidedRuntimeDeps,
    private readonly pace: PlayOrderPace | null = null,
    /** The learner's learned cards at this launch: a unit of one is a refresher in a sitting. */
    private readonly learnedCards: ReadonlySet<string> = new Set(),
  ) {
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

  /** The current unanswered item, or null when the queue is finished. */
  get item(): GuidedItem | null {
    return currentGuidedItem(this.state.session);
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
      const session = pacedSession({ ...state.session, queue }, this.lesson, windowOf(this.pace, sitting.n));
      await this.save({ ...state, session, sitting, rest, outbox: this.pendingWrites }, [], true);
      await this.flush();
      return this.state;
    });
  }

  /**
   * "Done" at the end of a sitting: the visit is closed through the same save as every step. With no
   * record waiting the checkpoint is completed; with one waiting it stays active and closed until the record is
   * written, and the next launch replaces it, carrying the record. Learned cards and points stay learned. With only
   * Patterns left (R5.10), Done keeps the place instead: nothing is saved, the end of the sitting stays the active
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
      const session = continueGuided(state.session);
      const writes: GuidedProgressWrite[] = [];
      // The explanation card of a point that was not met before, left: its lasting met record (R1).
      const unmet = unmetExplanation(state, item);
      if (unmet) writes.push(this.pointWrite("grammar_point_met", unmet.pointId));
      const met = unmetPatternItem(this.lesson, state, item);
      if (met) writes.push(this.pointWrite("grammar_point_met", met));
      return { session, writes, events: [], introduced: item?.kind === "new_word" ? item.cardId : undefined };
    });
  }

  /** Answer the current item: a card step, a practice item or a cloze sentence. */
  answer(input: GuidedAnswerInput): Promise<GuidedCheckpointStateV1> {
    return this.step((state) => {
      const item = currentGuidedItem(state.session);
      // A fixed-sequence lesson brings retries back inside their card block or Pattern (spec FOUNDATIONS-REBUILD 3.8).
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
        if (session.learnedPoints.length > state.session.learnedPoints.length) writes.push(this.pointWrite("grammar_point_learned", item.pointId));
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
   * point not met yet (R1) the point is recorded as met first: added to the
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

  /** Write the waiting records again, with the same keys. Resolves to true when none is left. */
  retryWrites(): Promise<boolean> {
    return this.enqueue(async () => {
      await this.flush();
      return this.pendingWrites.length === 0;
    });
  }

  private pointWrite(kind: GuidedPointWrite["kind"], pointId: string): GuidedPointWrite {
    const language = this.current.language;
    return { kind, key: guidedPointKey(language, pointId, kind), language, pointId, at: new Date(this.deps.now()).toISOString() };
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

  /** One step: build it, save the checkpoint with its records in the outbox, then write the records. */
  private step(build: (state: GuidedCheckpointStateV1) => Step): Promise<GuidedCheckpointStateV1> {
    return this.enqueue(async () => {
      const state = this.state;
      const built = build(state);
      const next: GuidedCheckpointStateV1 = {
        ...state,
        session: pacedSession(built.session, this.lesson, hasSitting(state) ? windowOf(this.pace, state.sitting.n) : this.pace),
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

  /** Write the outbox in order, then clear what was written. A failed write stops it; the rest waits. */
  private async flush(): Promise<void> {
    this.failedWrite = null;
    let wrote = false;
    for (const entry of this.pendingWrites) {
      try {
        await this.deps.writer.write(entry, this.current);
      } catch (error) {
        this.failedWrite = error;
        break;
      }
      this.written.add(entry.key);
      wrote = true;
    }
    const state = this.state;
    const finishing = visitOver(state, this.lesson, this.learnedCards) && this.pendingWrites.length === 0 && this.current.status === "active";
    if (!wrote && !finishing) return;
    try {
      await this.save({ ...state, outbox: this.pendingWrites }, []);
    } catch {
      // The entries stay in the saved outbox. Writing them again later is harmless: one record per key.
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work, work);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}
