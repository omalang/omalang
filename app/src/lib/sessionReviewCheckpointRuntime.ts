import { progressSince } from "@/lib/progressBoundary";
import type { LessonMember } from "./content";
import { reportHidesCard } from "./reportReasons";
import { CheckpointStoreError, type CheckpointCommit, type CommitResult, type ProjectionFence, type SlotToken } from "./checkpointStore";
import { CHECKPOINT_IDLE_LIFETIME_MS, type CheckpointContext, type CheckpointEnvelope } from "./checkpointIdentity";
import {
  buildMarkKnownEvent, buildMarkUnknownEvent, buildReportErrorEvent, buildReviewEvent,
  getSessionCheckpointStore, loadEventLog, loadProjectionEvents, refreshEventLog,
  type AnyEvent, type AttemptEvent, type MarkKnownEvent, type Rating,
  type ReportErrorEvent, type ReportDetails, type ReportErrorKind, type ReviewStepPayload,
} from "./events";
import {
  afterArrival, AheadTracker, QueuedBehindFailedWriteError, recordingRandom, replayRandom,
  type OptimisticAdvance,
} from "./optimisticAdvance";
import { InvalidExerciseCheckpointError, type ExerciseSnapshot } from "./exerciseCheckpoint";
import { validateResumeExercise } from "./sessionCheckpointExercise";
import { resolveExerciseTypes, type ExerciseTypeSelection } from "./exerciseTypes";
import { hasGenderExercise } from "./gender";
import { getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import {
  addHistoryEntry, appearanceHistoryEntry, emptyPracticeCounts,
  practiceCountsFromHistory, rollAppearanceFromCounts,
  type ReviewAppearance, type ReviewAppearanceHistoryEntry,
} from "./reviewEngine";
import {
  decideEngineAttempt, decideGenderAttempt, initialItemOutcome,
  type EngineAttemptDecision,
} from "./reviewOutcome";
import { buildExitMissEvent } from "./reviewExitMissEvent";
import { exitMissTargets } from "./reviewExitMisses";
import { canAdoptReviewExitAuthority } from "./reviewExitRetry";
import { applyLocalReview, invalidate, progressEpoch, progressEpochFrom } from "./scheduler";
import {
  buildMemberBaselines, createProgressProjectionLookup, fingerprintFrozenMember,
  fingerprintFrozenPlan, validateSessionCheckpointState,
  type AppearanceHistoryState, type FrozenPlan,
  type ProgressProjectionLookup, type ReviewSessionCheckpointStateV1,
} from "./sessionCheckpointState";
import { PendingViews, type SessionLeaving } from "./sessionCheckpointRuntime";
import type { ParsedSessionNavigation } from "./sessionNavigation";
import { ulid } from "./ulid";

export type ReviewCheckpointStore = ReturnType<typeof getSessionCheckpointStore>;
export interface ReviewExitConversionBridge {
  begin(write: CheckpointCommit): void;
  commit(write: CheckpointCommit, markSubmitted: () => void): Promise<CommitResult>;
  canAdopt(write: CheckpointCommit, child: CheckpointEnvelope): boolean;
  adopted(write: CheckpointCommit, child: CheckpointEnvelope): void;
  finish(operationId: string): void;
}
export interface ReviewSelectionSnapshot { events: readonly AnyEvent[]; resetBaseline: string }
export interface ReviewPlanInput {
  contentVersion: string;
  members: LessonMember[];
  exerciseTypes: ExerciseTypeSelection;
  typingEnabled: boolean;
  requestedCount: number | "all";
  roundUpAccepted: boolean;
  practice: boolean;
  navigation: ParsedSessionNavigation;
  immediateReviewNids?: ReadonlySet<string>;
  priorAttempts: readonly AttemptEvent[];
}
export type ReviewResumeInspection =
  | { kind: "fresh" }
  | { kind: "resume"; state: ReviewSessionCheckpointStateV1; envelope: CheckpointEnvelope; token: SlotToken; members: LessonMember[] }
  | { kind: "recovery"; reason: "malformed" | "foreign" | "expired" | "incompatible" | "progress-changed"; token: SlotToken; envelope?: CheckpointEnvelope };
export interface ReviewReportInput {
  kind: ReportErrorKind;
  note?: string;
  /** Report a problem: screen, reasons and where. */
  details?: ReportDetails;
  card: { target: string; syns: string[]; en?: string; def?: string; teaching_cue_en?: string };
}
export interface ReviewEngineResolution { decision: EngineAttemptDecision; state: ReviewSessionCheckpointStateV1 }
/** What one resolution makes: the state after it, and (mc, typed, gender) the decision behind it. */
interface Applied { state: ReviewSessionCheckpointStateV1; decision?: EngineAttemptDecision }
/** A flip whose grade is written and which waits for its Continue: the same appearance as before the grade. */
function isGraded(state: ReviewSessionCheckpointStateV1): boolean {
  return state.engine.phase.phase === "feedback-committed";
}
function resolutionOf({ state, decision }: Applied): ReviewEngineResolution {
  if (!decision) throw new Error("Review resolution did not run");
  return { decision, state };
}

function slotMode(practice: boolean): "review" | "practice" { return practice ? "practice" : "review" }
function contextFor(language: string, lessonId: string, practice: boolean, contentVersion = "pending", planFingerprint = "pending"): CheckpointContext {
  return { product: PRODUCT.id, accountId: getActiveAccountId(), language, lessonId, mode: slotMode(practice), contentVersion, planFingerprint };
}
function reviewStateFrom(envelope: CheckpointEnvelope): ReviewSessionCheckpointStateV1 {
  const result = validateSessionCheckpointState(envelope.state, { language: envelope.language, lessonId: envelope.lessonId, mode: "review", contentVersion: envelope.contentVersion });
  if (result.kind !== "valid" || result.state.kind !== "review") throw new Error(result.kind === "invalid" ? result.reason : "Invalid Review checkpoint");
  return result.state;
}
function sameSnapshot(left: ExerciseSnapshot | null, right: ExerciseSnapshot): boolean { return left !== null && JSON.stringify(left) === JSON.stringify(right) }
function snapshotHasUncommittedFeedback(snapshot: ExerciseSnapshot): boolean {
  return (snapshot.kind === "mc" || snapshot.kind === "typed" || snapshot.kind === "gender") && snapshot.result !== null;
}
function reportCard(member: LessonMember): ReviewReportInput["card"] {
  return { target: member.target, syns: member.syns, en: member.en, ...(member.def ? { def: member.def } : {}), ...(member.teaching_cue_en ? { teaching_cue_en: member.teaching_cue_en } : {}) };
}
function historyEntry(value: string): value is ReviewAppearanceHistoryEntry {
  return ["flip_fwd", "flip_back", "mc_fwd", "mc_back", "typed", "gender"].includes(value);
}
function buildHistory(members: readonly LessonMember[], attempts: readonly AttemptEvent[]): AppearanceHistoryState {
  const byNid = new Map(members.map((member) => [member.nid, [] as ReviewAppearanceHistoryEntry[]]));
  for (const event of attempts) {
    const list = byNid.get(event.concept);
    if (!list || (event.payload.context !== "review" && event.payload.context !== "practice") || !historyEntry(event.payload.mode)) continue;
    list.push(event.payload.mode);
  }
  return {
    countsByNid: Object.fromEntries(members.map((member) => [member.nid, practiceCountsFromHistory(byNid.get(member.nid) ?? [])])),
    sessionLastThree: [], genderSeenNids: [],
  };
}
export async function makeReviewFrozenPlan(input: ReviewPlanInput): Promise<FrozenPlan> {
  return {
    contentVersion: input.contentVersion,
    members: await Promise.all(input.members.map(async (member) => ({ nid: member.nid, fingerprint: await fingerprintFrozenMember(member) }))),
    immediateReviewNids: input.immediateReviewNids ? [...input.immediateReviewNids].filter((nid) => input.members.some((member) => member.nid === nid)) : [],
    exerciseTypes: { ...input.exerciseTypes }, typingEnabled: input.typingEnabled, stepSequence: [],
    requestedCount: input.requestedCount, roundUpAccepted: input.roundUpAccepted, practice: input.practice,
    origin: input.navigation.origin, returnTo: input.navigation.returnTo,
    ...(input.navigation.pathwayId ? { pathwayId: input.navigation.pathwayId } : {}),
  };
}

export async function inspectReviewResume(input: {
  language: string; lessonId: string; contentVersion: string; availableMembers: readonly LessonMember[];
  practice: boolean; now?: number; store?: ReviewCheckpointStore;
}): Promise<ReviewResumeInspection> {
  const store = input.store ?? getSessionCheckpointStore();
  const inspected = await store.inspectSlot(contextFor(input.language, input.lessonId, input.practice));
  if (inspected.kind === "empty") return { kind: "fresh" };
  if (inspected.kind === "malformed" || inspected.kind === "foreign") return { kind: "recovery", reason: inspected.kind, token: inspected.token };
  const { envelope, token } = inspected;
  if (envelope.status !== "active") return { kind: "fresh" };
  if ((input.now ?? Date.now()) >= envelope.expiresAt) return { kind: "recovery", reason: "expired", token, envelope };
  const validation = validateSessionCheckpointState(envelope.state, { language: input.language, lessonId: input.lessonId, mode: "review", contentVersion: input.contentVersion });
  if (validation.kind !== "valid" || validation.state.kind !== "review" || validation.state.plan.practice !== input.practice || envelope.mode !== slotMode(input.practice)) {
    return { kind: "recovery", reason: "incompatible", token, envelope };
  }
  const state = validation.state;
  if (envelope.contentVersion !== input.contentVersion || await fingerprintFrozenPlan(state.plan, "review") !== envelope.planFingerprint) {
    return { kind: "recovery", reason: "incompatible", token, envelope };
  }
  const byNid = new Map(input.availableMembers.map((member) => [member.nid, member]));
  const members: LessonMember[] = [];
  for (const frozen of state.plan.members) {
    const member = byNid.get(frozen.nid);
    if (!member || await fingerprintFrozenMember(member) !== frozen.fingerprint) return { kind: "recovery", reason: "incompatible", token, envelope };
    members.push(member);
  }
  const currentIndex = state.engine.queue[0];
  try {
    validateResumeExercise(
      state.engine.exercise,
      currentIndex === undefined ? null : members[currentIndex],
      input.language,
    );
  } catch (error) {
    if (error instanceof InvalidExerciseCheckpointError) {
      return { kind: "recovery", reason: "incompatible", token, envelope };
    }
    throw error;
  }
  // The log first: the reset is then from the same read, or a later one, never an older one.
  const events = (await loadEventLog()).all;
  if (await progressEpoch(envelope.language) !== state.resetBaseline) return { kind: "recovery", reason: "progress-changed", token, envelope };
  if (state.engine.phase.phase === "feedback-committed") {
    const committedOperationId = state.engine.phase.operationId;
    const index = state.engine.queue[0];
    const member = state.plan.members[index];
    const outcome = state.engine.outcomes[index];
    const snapshot = state.engine.exercise;
    const receipt = state.transitionLog.find(({ operationId }) => operationId === committedOperationId);
    const associated = receipt
      ? receipt.eventIds.map((id) => events.find((event) => event.id === id)).filter((event): event is AnyEvent => event !== undefined)
      : [];
    const expectsGradeEvent = state.plan.practice || !outcome?.failureRecorded;
    const expectedMode = state.engine.appearance.forward ? "flip_fwd" : "flip_back";
    const grade = associated[0];
    if (!receipt || !member || snapshot?.kind !== "review_flip" ||
        (expectsGradeEvent && (associated.length !== 1 || grade?.type !== "review" || grade.concept !== member.nid || grade.mode !== expectedMode || grade.rating !== snapshot.feedbackRating || (state.plan.practice && grade.payload?.step !== true))) ||
        (!expectsGradeEvent && receipt.eventIds.length !== 0)) {
      return { kind: "recovery", reason: "incompatible", token, envelope };
    }
  }
  const currentBaselines = await buildMemberBaselines(events, state.plan.members, input.language);
  const liveNids = new Set(state.engine.queue.map((index) => state.plan.members[index].nid));
  for (const nid of liveNids) {
    if (currentBaselines[nid].progress.digest !== state.engine.baselines[nid].progress.digest || currentBaselines[nid].eligibility.digest !== state.engine.baselines[nid].eligibility.digest) {
      return { kind: "recovery", reason: "progress-changed", token, envelope };
    }
  }
  return { kind: "resume", state, envelope, token, members };
}

export async function discardReviewSlot(input: {
  language: string; lessonId: string; practice: boolean; token: SlotToken;
  envelope?: CheckpointEnvelope; store?: ReviewCheckpointStore;
}) {
  const context = input.envelope
    ? contextFor(input.language, input.lessonId, input.practice, input.envelope.contentVersion, input.envelope.planFingerprint)
    : contextFor(input.language, input.lessonId, input.practice);
  return (input.store ?? getSessionCheckpointStore()).retireSlot({ context, token: input.token, disposition: "discarded" });
}

export async function inspectReviewProgressRecovery(input: {
  language: string; lessonId: string; contentVersion: string; availableMembers: readonly LessonMember[];
  practice: boolean; store?: ReviewCheckpointStore;
}): Promise<Exclude<ReviewResumeInspection, {kind: "fresh" | "resume"}>> {
  await refreshEventLog(); invalidate();
  const inspected = await inspectReviewResume(input);
  if (inspected.kind === "fresh") throw new Error("The stale Review checkpoint disappeared before recovery");
  if (inspected.kind === "resume") return { kind: "recovery", reason: "progress-changed", token: inspected.token, envelope: inspected.envelope };
  return inspected;
}
export async function buildFreshReviewState(input: {
  language: string;
  plan: ReviewPlanInput;
  selectionSnapshot: ReviewSelectionSnapshot;
  projectionLookup?: ProgressProjectionLookup;
}): Promise<ReviewSessionCheckpointStateV1> {
  if (input.plan.members.length === 0) throw new Error("An empty Review plan has no checkpoint");
  const plan = await makeReviewFrozenPlan(input.plan);
  const history = buildHistory(input.plan.members, progressSince(input.plan.priorAttempts, input.selectionSnapshot.resetBaseline));
  const first = input.plan.members[0];
  const appearance = rollAppearanceFromCounts(
    plan.exerciseTypes,
    history.countsByNid[first.nid] ?? emptyPracticeCounts(),
    Math.random,
    history.sessionLastThree,
    hasGenderExercise(first, input.language),
  );
  return {
    stateSchema: 1,
    kind: "review",
    plan,
    engine: {
      queue: input.plan.members.map((_, index) => index),
      outcomes: input.plan.members.map(() => ({ ...initialItemOutcome(), reviewRecorded: false })),
      results: [],
      retirements: [],
      appearance,
      appearanceSeq: 0,
      exercise: null,
      phase: { phase: "answering" },
      history,
      baselines: await buildMemberBaselines(
        input.selectionSnapshot.events,
        plan.members,
        input.language,
        input.projectionLookup,
      ),
    },
    resetBaseline: input.selectionSnapshot.resetBaseline,
    pending: null,
    transitionLog: [],
  };
}
export async function createFreshReviewRuntime(input: {
  language: string; lessonId: string; plan: ReviewPlanInput; selectionSnapshot: ReviewSelectionSnapshot;
  now?: number; store?: ReviewCheckpointStore; leaving?: SessionLeaving;
}): Promise<ReviewCheckpointRuntime> {
  const store = input.store ?? getSessionCheckpointStore();
  const projection = createProgressProjectionLookup(input.selectionSnapshot.events);
  const state = await buildFreshReviewState({
    language: input.language,
    plan: input.plan,
    selectionSnapshot: input.selectionSnapshot,
    projectionLookup: projection,
  });
  const plan = state.plan;
  const planFingerprint = await fingerprintFrozenPlan(plan, "review");
  const now = input.now ?? Date.now();
  const envelope: CheckpointEnvelope = {
    ...contextFor(input.language, input.lessonId, input.plan.practice, input.plan.contentVersion, planFingerprint),
    schema: 1, id: ulid(now), revision: 0, createdAt: now, updatedAt: now,
    expiresAt: now + CHECKPOINT_IDLE_LIFETIME_MS, status: "active", state,
  };
  // Left before the first save: nothing is saved, unless the page comes back. Nothing is awaited between this and the save.
  while (input.leaving?.left) await input.leaving.back();
  const result = await store.commit({
    checkpoint: envelope, expectedRevision: null, operationId: ulid(), events: [],
    fences: plan.members.map(({ nid }) => ({ concept: nid, lang: input.language, expected: projection(nid, input.language) })),
    enforceExpiry: true,
  });
  return new ReviewCheckpointRuntime({ store, envelope: result.current, members: input.plan.members, typingAvailable: input.plan.typingEnabled });
}

export function restoreReviewRuntime(input: {
  envelope: CheckpointEnvelope; members: LessonMember[]; typingAvailable: boolean; store?: ReviewCheckpointStore;
}): ReviewCheckpointRuntime {
  return new ReviewCheckpointRuntime({ store: input.store ?? getSessionCheckpointStore(), envelope: input.envelope, members: input.members, typingAvailable: input.typingAvailable });
}

/** The answer a failed prerequisite view write keeps for Retry to replay. */
type DeferredAnswerKind =
  | { kind: "flip"; rating: Rating }
  | { kind: "engine"; mode: "mc" | "typed"; result: { correct: boolean; hintUsed?: boolean } }
  | { kind: "gender" };
type DeferredAnswer = { appearanceSeq: number } & DeferredAnswerKind;

/** The immediate write of an answer shown on screen, with a Continue's answer kept on it while it is pending. */
type EarlyFeedbackSave = {
  appearanceSeq: number;
  answer: DeferredAnswer | null;
  failed: boolean;
  error: unknown;
};

export class ReviewCheckpointRuntime {
  private current: CheckpointEnvelope;
  private readonly store: ReviewCheckpointStore;
  private readonly exitConversionBridge: ReviewExitConversionBridge;
  private readonly members: LessonMember[];
  private typingAvailable: boolean;
  private tail: Promise<void> = Promise.resolve();
  private readonly pendingViews = new PendingViews();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private failedWrite: CheckpointCommit | null = null;
  private exitConversion: { operationId: string; submitted: boolean } | null = null;
  private deferredAnswer: DeferredAnswer | null = null;
  private earlySave: EarlyFeedbackSave | null = null;
  private failedEarlySave: EarlyFeedbackSave | null = null;
  private readonly ahead = new AheadTracker<ReviewSessionCheckpointStateV1>();
  private observedAppearanceSeq: number | null = null;
  private errorHandler: ((error: unknown) => void) | null = null;

  constructor(input: {
    store: ReviewCheckpointStore;
    envelope: CheckpointEnvelope;
    members: LessonMember[];
    typingAvailable: boolean;
    exitConversionBridge?: ReviewExitConversionBridge;
  }) {
    this.store = input.store; this.current = structuredClone(input.envelope); this.members = input.members; this.typingAvailable = input.typingAvailable;
    this.exitConversionBridge = input.exitConversionBridge ?? {
      begin: () => {},
      commit: (write, markSubmitted) => {
        markSubmitted();
        return this.store.commit(write);
      },
      canAdopt: () => true,
      adopted: () => {},
      finish: () => {},
    };
    reviewStateFrom(this.current);
  }
  get envelope(): CheckpointEnvelope { return structuredClone(this.current) }
  /** The session's id, without cloning the envelope (read on every render). */
  get envelopeId(): string { return this.current.id }
  get state(): ReviewSessionCheckpointStateV1 { return reviewStateFrom(this.current) }
  get hasFailedWrite(): boolean { return this.failedWrite !== null }
  setTypingAvailable(value: boolean): void { this.typingAvailable = value }
  setErrorHandler(handler: ((error: unknown) => void) | null): void { this.errorHandler = handler }

  onExerciseChange(snapshot: ExerciseSnapshot, appearanceSeq: number): void {
    if (this.failedWrite) return;
    const state = this.state;
    // The saved question, or the one on the screen while the step before it is still being written.
    const shown = appearanceSeq === state.engine.appearanceSeq ? state : this.ahead.base(() => state);
    if (appearanceSeq !== shown.engine.appearanceSeq) return;
    const pending = this.pendingViews.get(appearanceSeq);
    const firstObservation = !pending && this.observedAppearanceSeq !== appearanceSeq;
    this.observedAppearanceSeq = appearanceSeq;
    if (sameSnapshot(pending ? pending.snapshot : shown.engine.exercise, snapshot)) return;
    const activity = !firstObservation || shown.engine.exercise !== null;
    this.pendingViews.set(appearanceSeq, { snapshot: structuredClone(snapshot), activity });
    if (snapshotHasUncommittedFeedback(snapshot)) {
      this.clearTimers();
      const early: EarlyFeedbackSave = { appearanceSeq, answer: null, failed: false, error: null };
      this.earlySave = early;
      queueMicrotask(() => this.saveFeedbackView(appearanceSeq, early));
      return;
    }
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => this.flushOnTimer(), 2_000);
    if (!this.maxTimer) this.maxTimer = setTimeout(() => this.flushOnTimer(), 10_000);
  }

  /**
   * Keeps the Continue of an answer on the screen while its write is failed
   * and waiting for Retry: only the appearance on screen, and only one answer.
   */
  keepAnswerForRetry(answer: DeferredAnswerKind): void {
    if (!this.failedWrite || this.deferredAnswer) return;
    this.deferredAnswer = { ...answer, appearanceSeq: this.shownState.engine.appearanceSeq };
  }

  /** Starts saving an answer shown on screen right away, with no timer. */
  private saveFeedbackView(appearanceSeq: number, early: EarlyFeedbackSave): void {
    if (this.failedWrite) {
      if (this.earlySave === early) this.earlySave = null;
      return;
    }
    const pending = this.pendingViews.get(appearanceSeq);
    if (!pending || !snapshotHasUncommittedFeedback(pending.snapshot)) {
      if (this.earlySave === early) this.earlySave = null;
      return;
    }
    void this.flushView().then(
      () => {
        if (this.earlySave === early) this.earlySave = null;
      },
      (error) => {
        early.failed = true;
        early.error = error;
        if (this.earlySave === early) this.earlySave = null;
        const ownFailure = !(error instanceof QueuedBehindFailedWriteError);
        if (early.answer && ownFailure) {
          this.deferredAnswer = early.answer;
          this.failedEarlySave = early;
        }
        if (early.answer || !ownFailure) return;
        this.errorHandler?.(error);
      },
    );
  }

  /** Keeps this Continue's answer on its feedback save while that write is still pending. */
  private claimEarlySave(answer: DeferredAnswer): void {
    const early = this.earlySave;
    if (!early || early.failed || early.answer || early.appearanceSeq !== answer.appearanceSeq) return;
    early.answer = answer;
  }

  private failedWriteError(appearanceSeq: number): unknown {
    const failed = this.failedEarlySave;
    if (failed?.failed && failed.appearanceSeq === appearanceSeq && failed.answer !== null && this.deferredAnswer === failed.answer) {
      return failed.error;
    }
    return new QueuedBehindFailedWriteError(this.current);
  }

  private flushOnTimer(): void {
    const behindStep = this.aheadOfStore;
    void this.flushView().catch((error) => {
      // The step it waited for failed, and that step reports it.
      if (behindStep && error instanceof QueuedBehindFailedWriteError) return;
      this.errorHandler?.(error);
    });
  }

  async flushView(): Promise<ReviewSessionCheckpointStateV1> {
    this.ensureWritable();
    this.clearTimers();
    if (this.pendingViews.empty) {
      await this.tail;
      this.ensureWritable();
      // A newer snapshot can arrive while an older queued write owns the tail.
      // Re-check after that write settles so Exit cannot pass the new draft.
      if (!this.pendingViews.empty) return this.flushView();
      return this.state;
    }
    return this.enqueue(() => this.commitPendingView());
  }

  /**
   * The saved question's newest coalesced snapshot, written. Runs on the tail. It is claimed
   * only once this queued writer is allowed to run: if an older write failed,
   * the snapshot remains pending for that exact operation's retry instead of
   * being discarded here.
   */
  private async commitPendingView(): Promise<ReviewSessionCheckpointStateV1> {
    if (this.failedWrite) throw new QueuedBehindFailedWriteError(this.current);
    const state = this.state;
    const pending = this.pendingViews.take(state.engine.appearanceSeq);
    if (!pending || sameSnapshot(state.engine.exercise, pending.snapshot)) return state;
    const next: ReviewSessionCheckpointStateV1 = {
      ...state,
      engine: {
        ...state.engine, exercise: pending.snapshot,
        phase: snapshotHasUncommittedFeedback(pending.snapshot) ? { phase: "feedback-uncommitted" } : { phase: "answering" },
      },
    };
    return this.commit(next, [], [], pending.activity, ulid());
  }

  /* The four resolutions. Each is pure but for `random` (which appearance
   * comes next), so the state the learner is shown and the state written can
   * be one computation (see aheadOfWrite). */

  private applyFlipGrade(state: ReviewSessionCheckpointStateV1, rating: Rating, events: AnyEvent[], operationId: string, random: () => number): ReviewSessionCheckpointStateV1 {
    const index = state.engine.queue[0]; const member = this.members[index];
    if (!member || state.engine.appearance.mode !== "flip") throw new Error("No active flip appearance");
    const current = state.engine.outcomes[index];
    if (rating === 1 && current.misses >= Number.MAX_SAFE_INTEGER) throw new RangeError("Review failure count reached the safe-integer limit. Exit or start a fresh batch.");
    const history = this.noteAppearance(state.engine.history, member.nid, state.engine.appearance);
    const confirmedFailure = !state.plan.practice && rating === 1 && !current.failureRecorded;
    const outcomes = state.engine.outcomes.slice();
    outcomes[index] = {
      ...current,
      misses: current.misses + (rating === 1 ? 1 : 0),
      failureRecorded: current.failureRecorded || confirmedFailure,
    };
    const shouldRecord = state.plan.practice || (!current.failureRecorded && !state.plan.practice);
    if (shouldRecord) {
      const payload: ReviewStepPayload | undefined = state.plan.practice
        ? { step: true }
        : state.plan.immediateReviewNids.includes(member.nid)
          ? { step: true, learning_step: "immediate_review" }
          : undefined;
      events.push({
        ...buildReviewEvent({ concept: member.nid, mode: state.engine.appearance.forward ? "flip_fwd" : "flip_back", rating, ...(payload ? { payload } : {}) }),
        lang: this.current.language,
      });
      if (Object.hasOwn(current, "reviewRecorded")) outcomes[index].reviewRecorded = true;
    }
    if (rating === 1) return this.advanceAppearance({ ...state, engine: { ...state.engine, outcomes, history } }, true, false, random);
    const snapshot: ExerciseSnapshot = { schema: 1, kind: "review_flip", nid: member.nid, forward: state.engine.appearance.forward, flipped: true, feedbackRating: rating };
    return { ...state, engine: { ...state.engine, outcomes, history, exercise: snapshot, phase: { phase: "feedback-committed", operationId } } };
  }

  private applyFlipContinue(state: ReviewSessionCheckpointStateV1, random: () => number): ReviewSessionCheckpointStateV1 {
    const index = state.engine.queue[0]; const snapshot = state.engine.exercise;
    if (index === undefined || state.engine.phase.phase !== "feedback-committed" || snapshot?.kind !== "review_flip" || snapshot.feedbackRating === null) throw new Error("No committed flip feedback to continue");
    const summary = state.engine.outcomes[index].failureRecorded ? 1 : snapshot.feedbackRating;
    return this.advanceAppearance({ ...state, engine: { ...state.engine, results: [...state.engine.results, summary] } }, false, false, random);
  }

  private applyEngineResolution(source: ReviewSessionCheckpointStateV1, mode: "mc" | "typed", result: { correct: boolean; hintUsed?: boolean }, events: AnyEvent[], random: () => number): { state: ReviewSessionCheckpointStateV1; decision: EngineAttemptDecision } {
    const index = source.engine.queue[0]; const member = this.members[index];
    if (!member || source.engine.appearance.mode !== mode) throw new Error("Review appearance changed");
    const current = source.engine.outcomes[index];
    if (!result.correct && current.misses >= Number.MAX_SAFE_INTEGER) throw new RangeError("Review failure count reached the safe-integer limit. Exit or start a fresh batch.");
    const decision = decideEngineAttempt(current, { mode, correct: result.correct, hintUsed: result.hintUsed ?? false, recording: !source.plan.practice });
    const history = this.noteAppearance(source.engine.history, member.nid, source.engine.appearance);
    if (decision.fsrsRating !== undefined) {
      const payload = source.plan.immediateReviewNids.includes(member.nid) ? { step: true as const, learning_step: "immediate_review" as const } : undefined;
      events.push({
        ...buildReviewEvent({ concept: member.nid, mode, rating: decision.fsrsRating, ...(payload ? { payload } : {}) }),
        lang: this.current.language,
      });
    }
    const outcomes = source.engine.outcomes.slice();
    outcomes[index] = decision.fsrsRating !== undefined && Object.hasOwn(current, "reviewRecorded")
      ? { ...decision.next, reviewRecorded: true }
      : decision.next;
    const withOutcome = { ...source, engine: { ...source.engine, outcomes, history } };
    if (decision.action === "requeue") return { state: this.advanceAppearance(withOutcome, true, false, random), decision };
    return { state: this.advanceAppearance({ ...withOutcome, engine: { ...withOutcome.engine, results: [...withOutcome.engine.results, decision.summaryRating ?? 1] } }, false, false, random), decision };
  }

  private applyGenderResolution(source: ReviewSessionCheckpointStateV1, random: () => number): { state: ReviewSessionCheckpointStateV1; decision: EngineAttemptDecision } {
    const index = source.engine.queue[0]; const member = this.members[index];
    if (!member || source.engine.appearance.mode !== "gender") throw new Error("Review appearance changed");
    const decision = decideGenderAttempt(source.engine.outcomes[index], true);
    const history = this.noteAppearance(source.engine.history, member.nid, source.engine.appearance);
    return { state: this.advanceAppearance({ ...source, engine: { ...source.engine, history } }, true, false, random), decision };
  }

  /**
   * An awaited answer's prerequisite view write. The answer is kept for Retry
   * only once its own turn comes: one before it may still be saving its view,
   * and Retry must replay that one's.
   */
  private saveViewBefore(answer: (state: ReviewSessionCheckpointStateV1) => DeferredAnswer): Promise<void> {
    const early = this.earlySave;
    if (early && !early.failed) {
      const candidate = answer(this.shownState);
      if (candidate.appearanceSeq === early.appearanceSeq) this.claimEarlySave(candidate);
    }
    return this.enqueue(async () => {
      if (this.failedWrite) throw this.failedWriteError(this.deferredAnswer?.appearanceSeq ?? -1);
      this.deferredAnswer = answer(this.state);
      await this.commitPendingView();
      this.deferredAnswer = null;
    });
  }

  async gradeFlip(rating: Rating): Promise<ReviewSessionCheckpointStateV1> {
    await this.saveViewBefore((state) => ({ kind: "flip", rating, appearanceSeq: state.engine.appearanceSeq }));
    return this.transition(async (state, events, operationId) => this.applyFlipGrade(state, rating, events, operationId, Math.random));
  }

  async continueCommittedFlip(): Promise<ReviewSessionCheckpointStateV1> {
    return this.transition(async (state) => this.applyFlipContinue(state, Math.random));
  }
  async resolveEngine(mode: "mc" | "typed", result: { correct: boolean; hintUsed?: boolean }): Promise<ReviewEngineResolution> {
    // Preserve the learner's action if its prerequisite view write fails.
    // No credit operation exists yet; Retry first replays that exact view write.
    await this.saveViewBefore((state) => ({ kind: "engine", mode, result: structuredClone(result), appearanceSeq: state.engine.appearanceSeq }));
    let decisionResult: EngineAttemptDecision | null = null;
    const state = await this.transition(async (source, events) => {
      const applied = this.applyEngineResolution(source, mode, result, events, Math.random);
      decisionResult = applied.decision;
      return applied.state;
    });
    if (!decisionResult) throw new Error("Review resolution did not run");
    return { decision: decisionResult, state };
  }

  async resolveGender(): Promise<ReviewEngineResolution> {
    await this.saveViewBefore((state) => ({ kind: "gender", appearanceSeq: state.engine.appearanceSeq }));
    let decisionResult: EngineAttemptDecision | null = null;
    const state = await this.transition(async (source) => {
      const applied = this.applyGenderResolution(source, Math.random);
      decisionResult = applied.decision;
      return applied.state;
    });
    if (!decisionResult) throw new Error("Gender resolution did not run");
    return { decision: decisionResult, state };
  }

  /*
   * The same four, with the next appearance handed back at once (see
   * lib/optimisticAdvance.ts and SessionCheckpointRuntime.resolveOptimistic).
   * `preview` is what to show while `committed` finishes, in order, behind it;
   * with no preview the write has to land first and `committed` is the ordinary
   * awaited one. A grade of 2-4 (which the card follows with its own continue)
   * previews the answered card, which is not for showing: the continue that
   * follows previews the next one from it.
   */

  gradeFlipOptimistic(rating: Rating): OptimisticAdvance<ReviewSessionCheckpointStateV1> {
    const ahead = this.aheadOfWrite(
      (state, events, operationId, random) => ({ state: this.applyFlipGrade(state, rating, events, operationId, random) }),
      (state) => ({ kind: "flip", rating, appearanceSeq: state.engine.appearanceSeq }),
    );
    if (!ahead) return { preview: null, committed: this.gradeFlip(rating) };
    return { preview: ahead.preview, committed: ahead.committed.then(({ state }) => state) };
  }

  continueCommittedFlipOptimistic(): OptimisticAdvance<ReviewSessionCheckpointStateV1> {
    const ahead = this.aheadOfWrite(
      (state, _events, _operationId, random) => ({ state: this.applyFlipContinue(state, random) }),
      null,
    );
    if (!ahead) return { preview: null, committed: this.continueCommittedFlip() };
    return { preview: ahead.preview, committed: ahead.committed.then(({ state }) => state) };
  }

  resolveEngineOptimistic(mode: "mc" | "typed", result: { correct: boolean; hintUsed?: boolean }): OptimisticAdvance<ReviewSessionCheckpointStateV1, ReviewEngineResolution> {
    const ahead = this.aheadOfWrite(
      (state, events, _operationId, random) => this.applyEngineResolution(state, mode, result, events, random),
      (state) => ({ kind: "engine", mode, result: structuredClone(result), appearanceSeq: state.engine.appearanceSeq }),
    );
    if (!ahead) return { preview: null, committed: this.resolveEngine(mode, result) };
    return { preview: ahead.preview, committed: ahead.committed.then(resolutionOf) };
  }

  resolveGenderOptimistic(): OptimisticAdvance<ReviewSessionCheckpointStateV1, ReviewEngineResolution> {
    const ahead = this.aheadOfWrite(
      (state, _events, _operationId, random) => this.applyGenderResolution(state, random),
      (state) => ({ kind: "gender", appearanceSeq: state.engine.appearanceSeq }),
    );
    if (!ahead) return { preview: null, committed: this.resolveGender() };
    return { preview: ahead.preview, committed: ahead.committed.then(resolutionOf) };
  }

  /** Writes the learner has been shown that have not landed yet. */
  get aheadOfStore(): boolean {
    return this.ahead.pending > 0;
  }

  /**
   * What the learner is looking at: the saved state, or where their last taps
   * took the screen ahead of it. Anything answering "the current card" reads
   * this, not `state`.
   */
  get shownState(): ReviewSessionCheckpointStateV1 {
    return this.ahead.base(() => this.state);
  }

  /**
   * Project `apply` from what the learner is shown, and queue the same
   * computation as the write. No preview when that empties the queue: the end
   * waits for its write, which is guarded like the others. Null when this can't
   * go ahead at all: an earlier write failed, another kind of write is in
   * flight, or the projection cannot be built.
   */
  private aheadOfWrite(
    apply: (state: ReviewSessionCheckpointStateV1, events: AnyEvent[], operationId: string, random: () => number) => Applied,
    deferred: ((state: ReviewSessionCheckpointStateV1) => DeferredAnswer) | null,
  ): { preview: ReviewSessionCheckpointStateV1 | null; committed: Promise<Applied> } | null {
    if (this.failedWrite || !this.ahead.canProject) return null;
    let projected: ReviewSessionCheckpointStateV1;
    const recorder = recordingRandom();
    let from: number; let graded: boolean;
    try {
      const base = this.shownState; from = base.engine.appearanceSeq; graded = isGraded(base);
      projected = apply(base, [], ulid(), recorder.random).state;
    } catch {
      return null;
    }
    const replay = replayRandom(recorder.draws);
    if (deferred && this.earlySave && !this.earlySave.failed && from === this.earlySave.appearanceSeq) {
      const candidate = deferred(this.shownState);
      if (candidate.appearanceSeq === from) this.claimEarlySave(candidate);
    }
    // One unit on the tail: the view write, then the transition, with nothing
    // of another tap between them, and nothing run once a write has failed.
    const write = async (): Promise<Applied> => {
      try {
        // Also when a tap before this one stopped before its write: this answer is for another question, or
        // this continue for a grade that isn't there. (A draft saved since the tap changes the phase too, rightly.)
        if (this.failedWrite || this.state.engine.appearanceSeq !== from || isGraded(this.state) !== graded) {
          if (this.failedWrite) throw this.failedWriteError(from);
          throw new QueuedBehindFailedWriteError(this.current);
        }
        if (deferred) this.deferredAnswer = deferred(this.state);
        await this.commitPendingView();
        this.deferredAnswer = null;
        let decision: EngineAttemptDecision | undefined;
        const state = await this.runTransition(async (source, events, operationId) => {
          const applied = apply(source, events, operationId, replay);
          decision = applied.decision;
          return applied.state;
        });
        return { state, decision };
      } catch (error) {
        // The screen goes back to this question; its own snapshot stays, for Retry.
        this.pendingViews.dropAfter(from);
        if (this.failedWrite || this.pendingViews.empty) this.clearTimers();
        throw error;
      }
    };
    if (projected.engine.queue.length === 0) {
      return { preview: null, committed: this.ahead.structuralWrite(() => this.enqueue(write)) };
    }
    this.ahead.begin(projected);
    // It starts once the next card has arrived (lib/optimisticAdvance.ts).
    const committed = this.enqueue(async () => {
      await afterArrival();
      return write();
    });
    void committed.then(() => this.ahead.end(false), () => this.ahead.end(true));
    return { preview: projected, committed };
  }

  async markCurrentKnown(): Promise<MarkKnownEvent> {
    let durable: MarkKnownEvent | null = null;
    await this.transition(async (state, events) => {
      const index = state.engine.queue[0]; const member = this.members[index];
      if (!member) throw new Error("No active Review appearance");
      const event = buildMarkKnownEvent({ concept: member.nid, lang: this.current.language }); durable = event; events.push(event);
      return this.advanceAppearance({
        ...state,
        engine: { ...state.engine, retirements: [...state.engine.retirements, { memberIndex: index, cause: "known", eventId: event.id }] },
      }, false, true);
    });
    if (!durable) throw new Error("Known transition did not commit");
    return durable;
  }

  /**
   * Undo of "Already knew" inside the session,
   * as in Learn: the mark_unknown commits with this session's write, and a
   * word this session retired comes back as the current card. False once the
   * session has finished.
   */
  async undoKnown(known: MarkKnownEvent): Promise<boolean> {
    if (this.state.engine.queue.length === 0) return false;
    const retiredBy = (state: ReviewSessionCheckpointStateV1) => state.engine.retirements.find(
      ({ cause, eventId }) => cause === "known" && eventId === known.id,
    );
    await this.transition(async (state, events) => {
      events.push(buildMarkUnknownEvent({ concept: known.concept, lang: this.current.language }));
      const retirement = retiredBy(state);
      if (!retirement) return state;
      const member = this.members[retirement.memberIndex];
      const appearance = rollAppearanceFromCounts(
        resolveExerciseTypes(state.plan.exerciseTypes, this.typingAvailable),
        state.engine.history.countsByNid[member.nid] ?? emptyPracticeCounts(), Math.random,
        state.engine.history.sessionLastThree,
        hasGenderExercise(member, this.current.language) && !state.engine.history.genderSeenNids.includes(member.nid),
      );
      return {
        ...state,
        engine: {
          ...state.engine,
          queue: [retirement.memberIndex, ...state.engine.queue],
          retirements: state.engine.retirements.filter((item) => item !== retirement),
          appearance, appearanceSeq: state.engine.appearanceSeq + 1, exercise: null, phase: { phase: "answering" },
        },
      };
    }, (state) => {
      const retirement = retiredBy(state);
      return retirement ? [retirement.memberIndex] : [];
    });
    return true;
  }

  async reportCurrent(input: ReviewReportInput): Promise<ReportErrorEvent> {
    let durable: ReportErrorEvent | null = null;
    await this.transition(async (state, events) => {
      const index = state.engine.queue[0]; const member = this.members[index];
      if (!member) throw new Error("No active Review appearance");
      const event = {
        ...buildReportErrorEvent({ concept: member.nid, ...input }),
        lang: this.current.language,
      };
      durable = event; events.push(event);
      // r3: a report without `remove` is only recorded; the session goes on.
      if (!reportHidesCard(event)) return state;
      return this.advanceAppearance({
        ...state,
        engine: { ...state.engine, retirements: [...state.engine.retirements, { memberIndex: index, cause: "report", eventId: event.id }] },
      }, false, true);
    });
    if (!durable) throw new Error("Report transition did not commit");
    return durable;
  }

  reportInputForCurrent(kind: ReportErrorKind, note?: string): ReviewReportInput {
    const index = this.shownState.engine.queue[0]; const member = this.members[index];
    if (!member) throw new Error("No active Review appearance");
    return { kind, ...(note ? { note } : {}), card: reportCard(member) };
  }

  async retryFailed(): Promise<ReviewSessionCheckpointStateV1> {
    const failed = this.failedWrite;
    if (!failed) return this.state;
    const conversion = this.exitConversion?.operationId === failed.operationId
      ? this.exitConversion
      : null;
    const recovered = await this.enqueue(async () => {
      try {
        const result = conversion
          ? await this.exitConversionBridge.commit(
              { ...failed, retry: true },
              () => { conversion.submitted = true; },
            )
          : await this.store.commit({ ...failed, retry: true });
        this.current = result.current; this.failedWrite = null; this.applyCommittedEvents(failed.events);
        this.finishExitConversion(failed.operationId);
        return this.state;
      } catch (error) {
        if (
          error instanceof CheckpointStoreError &&
          error.code === "unknown-commitment" &&
          error.current &&
          error.current.revision > failed.checkpoint.revision &&
          (!conversion || (
            conversion.submitted &&
            canAdoptReviewExitAuthority(failed, error.current) &&
            this.exitConversionBridge.canAdopt(failed, error.current)
          ))
        ) {
          if (conversion) this.exitConversionBridge.adopted(failed, error.current);
          this.current = error.current; this.failedWrite = null; this.deferredAnswer = null;
          this.finishExitConversion(failed.operationId);
          invalidate(); return this.state;
        }
        throw error;
      }
    });
    // Drain outside the retry's own enqueue callback to avoid waiting on the
    // same tail. Appearance fences discard snapshots made obsolete by retry.
    this.failedEarlySave = null;
    let latest = recovered;
    if (!this.failedWrite && !this.pendingViews.empty) latest = await this.flushView();
    const deferred = this.deferredAnswer;
    if (deferred && !this.failedWrite) {
      this.deferredAnswer = null;
      // A newer authoritative appearance must never receive this old answer.
      if (deferred.appearanceSeq === latest.engine.appearanceSeq) {
        if (deferred.kind === "flip") return this.gradeFlip(deferred.rating);
        if (deferred.kind === "engine") return (await this.resolveEngine(deferred.mode, deferred.result)).state;
        return (await this.resolveGender()).state;
      }
    }
    return latest;
  }

  async exit(): Promise<void> {
    // A later Settings/Exit tap must retry an earlier failed save, as in the Learn runtime.
    if (this.failedWrite) await this.retryFailed();
    await this.flushView(); await this.tail; this.ensureWritable();
    await this.ahead.structuralWrite(() =>
      this.enqueue(async () => {
        this.ensureWritable();
        const state = this.state;
        if (exitMissTargets(state).length === 0) return state;
        return this.runTransition(async (source, events) => {
          const targets = exitMissTargets(source);
          if (targets.length === 0) return null;
          const outcomes = source.engine.outcomes.slice();
          for (const { index, nid } of targets) {
            events.push({ ...buildExitMissEvent(nid), lang: this.current.language });
            outcomes[index] = {
              ...outcomes[index],
              failureRecorded: true,
              reviewRecorded: true,
            };
          }
          return { ...source, engine: { ...source.engine, outcomes } };
        }, () => [], { exitConversion: true });
      }));
    await this.flushView(); await this.tail; this.ensureWritable();
  }
  dispose(): void { this.clearTimers() }

  private finishExitConversion(operationId: string): void {
    if (this.exitConversion?.operationId !== operationId) return;
    this.exitConversionBridge.finish(operationId);
    this.exitConversion = null;
  }
  private ensureWritable(): void {
    if (this.failedWrite) throw new CheckpointStoreError("identity-conflict", "A previous checkpoint write still needs Retry or Exit", this.current);
  }
  private clearTimers(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.debounceTimer = null; this.maxTimer = null;
  }
  private foldPending(state: ReviewSessionCheckpointStateV1): ReviewSessionCheckpointStateV1 {
    const pending = this.pendingViews.take(state.engine.appearanceSeq);
    // A later question's snapshot still waits for its timers.
    if (this.pendingViews.empty) this.clearTimers();
    if (!pending) return state;
    return {
      ...state,
      engine: { ...state.engine, exercise: pending.snapshot, phase: snapshotHasUncommittedFeedback(pending.snapshot) ? { phase: "feedback-uncommitted" } : { phase: "answering" } },
    };
  }
  private noteAppearance(source: AppearanceHistoryState, nid: string, appearance: ReviewAppearance): AppearanceHistoryState {
    const counts = { ...(source.countsByNid[nid] ?? emptyPracticeCounts()) };
    const entry = appearanceHistoryEntry(appearance); addHistoryEntry(counts, entry);
    return {
      countsByNid: { ...source.countsByNid, [nid]: counts },
      sessionLastThree: [...source.sessionLastThree, entry].slice(-3),
      genderSeenNids: entry === "gender" && !source.genderSeenNids.includes(nid) ? [...source.genderSeenNids, nid] : [...source.genderSeenNids],
    };
  }
  private advanceAppearance(state: ReviewSessionCheckpointStateV1, requeue: boolean, alreadyRetired = false, random: () => number = Math.random): ReviewSessionCheckpointStateV1 {
    const index = state.engine.queue[0]; const rest = state.engine.queue.slice(1);
    const queue = alreadyRetired ? rest : requeue ? [...rest, index] : rest;
    const nextIndex = queue[0]; let appearance = state.engine.appearance;
    if (nextIndex !== undefined) {
      const nextMember = this.members[nextIndex];
      const selection = resolveExerciseTypes(state.plan.exerciseTypes, this.typingAvailable);
      appearance = rollAppearanceFromCounts(
        selection, state.engine.history.countsByNid[nextMember.nid] ?? emptyPracticeCounts(), random,
        state.engine.history.sessionLastThree,
        hasGenderExercise(nextMember, this.current.language) && !state.engine.history.genderSeenNids.includes(nextMember.nid),
      );
    }
    return { ...state, engine: { ...state.engine, queue, appearance, appearanceSeq: state.engine.appearanceSeq + 1, exercise: null, phase: { phase: "answering" } } };
  }
  private async transition(
    build: (state: ReviewSessionCheckpointStateV1, events: AnyEvent[], operationId: string) => Promise<ReviewSessionCheckpointStateV1>,
    /** Retired members the transition brings back, fenced like live ones. */
    restoring: (state: ReviewSessionCheckpointStateV1) => readonly number[] = () => [],
  ): Promise<ReviewSessionCheckpointStateV1> {
    this.ensureWritable();
    // An ordinary awaited write: while it is in flight nothing is projected
    // ahead of it (the learner's screen would not know what it changes).
    return this.ahead.structuralWrite(() =>
      this.enqueue(() => this.runTransition(build, restoring)));
  }

  /** One transition's read, build and write. Runs on the tail. */
  private async runTransition(
    build: (state: ReviewSessionCheckpointStateV1, events: AnyEvent[], operationId: string) => Promise<ReviewSessionCheckpointStateV1 | null>,
    /** Retired members the transition brings back, fenced like live ones. */
    restoring: (state: ReviewSessionCheckpointStateV1) => readonly number[] = () => [],
    options?: { exitConversion: true },
  ): Promise<ReviewSessionCheckpointStateV1> {
    this.ensureWritable();
    // Exit conversion leaves any arriving view pending for its own write.
    const source = options?.exitConversion ? this.state : this.foldPending(this.state);
    const account = getActiveAccountId();
    const scoped = await loadProjectionEvents(source.plan.members.map(m => m.nid));
    const resets = scoped.filter(e => e.type === "progress_reset");
    if (progressEpochFrom(resets, account, this.current.language) !== source.resetBaseline) throw new CheckpointStoreError("outside-progress", "Progress was reset outside this session", this.current);
    const currentProjection = createProgressProjectionLookup(scoped);
    const baselines = await currentProjection.buildMemberBaselines(source.plan.members, this.current.language);
    const liveNids = new Set([...source.engine.queue, ...restoring(source)].map((index) => source.plan.members[index].nid));
    for (const nid of liveNids) {
      if (baselines[nid].progress.digest !== source.engine.baselines[nid].progress.digest || baselines[nid].eligibility.digest !== source.engine.baselines[nid].eligibility.digest) {
        throw new CheckpointStoreError("outside-progress", "Progress changed outside this session", this.current);
      }
    }
    const events: AnyEvent[] = []; const operationId = ulid();
    let next = await build(source, events, operationId);
    if (next === null) {
      if (!options?.exitConversion) throw new Error("Only exit conversion may skip a transition");
      if (events.length !== 0) throw new Error("Skipped exit conversion must not propose events");
      return source;
    }
    const nextProjection = currentProjection.withEvents(events);
    next = {
      ...next, pending: null,
      engine: { ...next.engine, baselines: await nextProjection.buildMemberBaselines(next.plan.members, this.current.language) },
    };
    const fences: ProjectionFence[] = [...liveNids].map((nid) => ({ concept: nid, lang: this.current.language, expected: currentProjection(nid, this.current.language) }));
    return this.commit(next, events, fences, true, operationId, options);
  }

  private async commit(
    nextState: ReviewSessionCheckpointStateV1, events: readonly AnyEvent[], fences: readonly ProjectionFence[], activity: boolean, operationId: string,
    options?: { exitConversion: true },
  ): Promise<ReviewSessionCheckpointStateV1> {
    const previous = this.current; const now = Date.now();
    if (now >= previous.expiresAt) throw new CheckpointStoreError("expired", "Checkpoint expired before this write", previous);
    const updatedAt = activity ? Math.max(now, previous.updatedAt) : previous.updatedAt;
    const checkpoint: CheckpointEnvelope = {
      ...previous, revision: previous.revision + 1, updatedAt,
      expiresAt: activity ? updatedAt + CHECKPOINT_IDLE_LIFETIME_MS : previous.expiresAt,
      status: nextState.engine.queue.length === 0 ? "completed" : "active", state: nextState,
    };
    const write: CheckpointCommit = { checkpoint, expectedRevision: previous.revision, operationId, events, fences, enforceExpiry: true };
    const conversion = options?.exitConversion
      ? { operationId, submitted: false }
      : null;
    if (conversion) this.exitConversion = conversion;
    try {
      if (conversion) this.exitConversionBridge.begin(write);
      const result = conversion
        ? await this.exitConversionBridge.commit(
            write,
            () => { conversion.submitted = true; },
          )
        : await this.store.commit(write);
      this.current = result.current; this.failedWrite = null; this.applyCommittedEvents(events);
      this.finishExitConversion(operationId);
      return this.state;
    } catch (error) {
      this.failedWrite = structuredClone(write);
      if (!conversion && error instanceof CheckpointStoreError && error.code === "unknown-commitment" && error.current && error.current.revision > previous.revision) this.current = error.current;
      throw error;
    }
  }

  private applyCommittedEvents(events: readonly AnyEvent[]): void {
    for (const event of events) {
      if (event.type === "review" && event.payload?.step !== true) applyLocalReview(event);
      else invalidate();
    }
  }
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work, work);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}