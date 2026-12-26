import type { LessonMember } from "./content";
import { reportHidesCard } from "./reportReasons";
import {
  CheckpointStoreError,
  isPatternSlotMode,
  patternSlotMode,
  type CheckpointCommit,
  type ProjectionFence,
  type SlotToken,
} from "./checkpointStore";
import {
  CHECKPOINT_IDLE_LIFETIME_MS,
  type CheckpointContext,
  type CheckpointEnvelope,
} from "./checkpointIdentity";
import {
  buildMarkKnownEvent,
  buildMarkUnknownEvent,
  buildReportErrorEvent,
  buildReviewEvent,
  getSessionCheckpointStore,
  loadEventLog, loadProjectionEvents,
  refreshEventLog,
  type AnyEvent,
  type MarkKnownEvent,
  type ReportErrorEvent,
  type ReportDetails,
  type ReportErrorKind,
} from "./events";
import {
  advance,
  gradeForMisses,
  initQueue,
  initTermProgress,
  markKnown,
  pickNextIndex,
} from "./gauntlet";
import {
  afterArrival,
  AheadTracker,
  QueuedBehindFailedWriteError,
  recordingRandom,
  replayRandom,
  type OptimisticAdvance,
} from "./optimisticAdvance";
import { graduationStepPayload } from "./learningSteps";
import { getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import { invalidate, progressEpoch, progressEpochFrom } from "./scheduler";
import {
  buildMemberBaselines,
  createProgressProjectionLookup,
  fingerprintFrozenMember,
  fingerprintFrozenPlan,
  validateSessionCheckpointState,
  type FrozenPlan,
  type LearnEngineState,
  type LearnSessionCheckpointStateV1,
  type ProgressProjectionLookup,
} from "./sessionCheckpointState";
import { InvalidExerciseCheckpointError, type ExerciseSnapshot } from "./exerciseCheckpoint";
import { validateResumeExercise } from "./sessionCheckpointExercise";
import type { ExerciseTypeSelection } from "./exerciseTypes";
import type { ParsedSessionNavigation } from "./sessionNavigation";
import { ulid } from "./ulid";

export type LearnCheckpointStore = ReturnType<typeof getSessionCheckpointStore>;

type Store = LearnCheckpointStore;

export interface LearnPlanInput {
  contentVersion: string;
  terms: LessonMember[];
  exerciseTypes: ExerciseTypeSelection;
  typingEnabled: boolean;
  stepSequence: FrozenPlan["stepSequence"];
  requestedCount: number | "all";
  roundUpAccepted: boolean;
  navigation: ParsedSessionNavigation;
  immediateReviewNids?: ReadonlySet<string>;
}

export interface LearnSelectionSnapshot {
  events: readonly AnyEvent[];
  resetBaseline: string;
}

export type LearnResumeInspection =
  | { kind: "fresh" }
  | {
      kind: "resume";
      state: LearnSessionCheckpointStateV1;
      envelope: CheckpointEnvelope;
      token: SlotToken;
      terms: LessonMember[];
    }
  | {
      kind: "recovery";
      reason:
        | "malformed"
        | "foreign"
        | "expired"
        | "incompatible"
        | "progress-changed";
      token: SlotToken;
      envelope?: CheckpointEnvelope;
    };

export interface ReportInput {
  kind: ReportErrorKind;
  note?: string;
  /** Report a problem: screen, reasons and where. */
  details?: ReportDetails;
  card: {
    target: string;
    syns: string[];
    en?: string;
    def?: string;
    teaching_cue_en?: string;
  };
}

export interface ResolutionInput {
  correct: boolean;
  graduationMode?: "mc" | "typed";
  hintUsed?: boolean;
}

function contextFor(
  language: string,
  lessonId: string,
  contentVersion = "pending",
  planFingerprint = "pending",
): CheckpointContext {
  return {
    product: PRODUCT.id,
    accountId: getActiveAccountId(),
    language,
    lessonId,
    mode: "learn",
    contentVersion,
    planFingerprint,
  };
}

/**
 * True when this account has an active, unexpired saved place in the lesson.
 * A Pattern played alone has a slot of its own under the lesson that hosts it
 * (guidedCheckpointMode): it is not the lesson's saved place, and a launch
 * that names the Pattern (`pattern`) has no other saved place than that slot.
 */
export async function hasSavedPlace(input: {
  language: string;
  lessonId: string;
  now?: number;
  store?: Pick<Store, "listSlotHeaders">;
  pattern?: string | null;
}): Promise<boolean> {
  try {
    const { product, accountId } = contextFor(input.language, input.lessonId);
    const store = input.store ?? getSessionCheckpointStore();
    const now = input.now ?? Date.now();
    const rows = await store.listSlotHeaders({
      product,
      accountId,
      language: input.language,
    });
    return rows.some(
      (row) =>
        row.lessonId === input.lessonId &&
        row.language === input.language &&
        row.status === "active" &&
        row.expiresAt > now &&
        (input.pattern ? row.mode === patternSlotMode(input.pattern) : !isPatternSlotMode(row.mode))
    );
  } catch {
    return false;
  }
}

function stateFrom(envelope: CheckpointEnvelope): LearnSessionCheckpointStateV1 {
  const result = validateSessionCheckpointState(envelope.state, {
    language: envelope.language,
    lessonId: envelope.lessonId,
    mode: "learn",
    contentVersion: envelope.contentVersion,
  });
  if (result.kind !== "valid" || result.state.kind !== "learn") {
    throw new Error(result.kind === "invalid" ? result.reason : "Invalid Learn checkpoint");
  }
  return result.state;
}

function hasFeedback(snapshot: ExerciseSnapshot): boolean {
  return (snapshot.kind === "mc" || snapshot.kind === "typed") &&
    snapshot.result !== null;
}

function sameSnapshot(
  left: ExerciseSnapshot | null,
  right: ExerciseSnapshot,
): boolean {
  return left !== null && JSON.stringify(left) === JSON.stringify(right);
}

export async function makeLearnFrozenPlan(input: LearnPlanInput): Promise<FrozenPlan> {
  return {
    contentVersion: input.contentVersion,
    members: await Promise.all(
      input.terms.map(async (term) => ({
        nid: term.nid,
        fingerprint: await fingerprintFrozenMember(term),
      })),
    ),
    immediateReviewNids: input.immediateReviewNids
      ? [...input.immediateReviewNids].filter((nid) =>
          input.terms.some((term) => term.nid === nid)
        )
      : [],
    exerciseTypes: input.exerciseTypes,
    typingEnabled: input.typingEnabled,
    stepSequence: [...input.stepSequence],
    requestedCount: input.requestedCount,
    roundUpAccepted: input.roundUpAccepted,
    practice: false,
    origin: input.navigation.origin,
    returnTo: input.navigation.returnTo,
    ...(input.navigation.pathwayId
      ? { pathwayId: input.navigation.pathwayId }
      : {}),
  };
}

function reportCard(member: LessonMember): ReportInput["card"] {
  return {
    target: member.target,
    syns: member.syns,
    en: member.en,
    ...(member.def ? { def: member.def } : {}),
    ...(member.teaching_cue_en
      ? { teaching_cue_en: member.teaching_cue_en }
      : {}),
  };
}

/** Inspect and validate the Learn slot before any fresh term sampling. */
export async function inspectLearnResume(input: {
  language: string;
  lessonId: string;
  contentVersion: string;
  availableMembers: readonly LessonMember[];
  now?: number;
  store?: Store;
}): Promise<LearnResumeInspection> {
  const store = input.store ?? getSessionCheckpointStore();
  const mount = contextFor(input.language, input.lessonId);
  const inspected = await store.inspectSlot(mount);
  if (inspected.kind === "empty") return { kind: "fresh" };
  if (inspected.kind === "malformed" || inspected.kind === "foreign") {
    return {
      kind: "recovery",
      reason: inspected.kind,
      token: inspected.token,
    };
  }
  const { envelope, token } = inspected;
  if (envelope.status !== "active") return { kind: "fresh" };
  if ((input.now ?? Date.now()) >= envelope.expiresAt) {
    return { kind: "recovery", reason: "expired", token, envelope };
  }
  const validation = validateSessionCheckpointState(envelope.state, {
    language: input.language,
    lessonId: input.lessonId,
    mode: "learn",
    contentVersion: input.contentVersion,
  });
  if (validation.kind !== "valid" || validation.state.kind !== "learn") {
    return { kind: "recovery", reason: "incompatible", token, envelope };
  }
  const state = validation.state;
  if (
    envelope.contentVersion !== input.contentVersion ||
    await fingerprintFrozenPlan(state.plan) !== envelope.planFingerprint
  ) {
    return { kind: "recovery", reason: "incompatible", token, envelope };
  }
  const byNid = new Map(input.availableMembers.map((member) => [member.nid, member]));
  const terms: LessonMember[] = [];
  for (const frozen of state.plan.members) {
    const member = byNid.get(frozen.nid);
    if (!member || await fingerprintFrozenMember(member) !== frozen.fingerprint) {
      return { kind: "recovery", reason: "incompatible", token, envelope };
    }
    terms.push(member);
  }
  const current = state.engine.queue[state.engine.currentIndex];
  try {
    validateResumeExercise(
      state.engine.exercise,
      current ? terms[current.termIndex] : null,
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
  if (await progressEpoch(envelope.language) !== state.resetBaseline) {
    return { kind: "recovery", reason: "progress-changed", token, envelope };
  }
  const baselines = await buildMemberBaselines(
    events,
    state.plan.members,
    input.language,
  );
  const liveNids = new Set(
    state.engine.queue.map(({ termIndex }) => state.plan.members[termIndex].nid),
  );
  for (const nid of liveNids) {
    if (
      baselines[nid].progress.digest !==
        state.engine.baselines[nid].progress.digest ||
      baselines[nid].eligibility.digest !==
        state.engine.baselines[nid].eligibility.digest
    ) {
      return { kind: "recovery", reason: "progress-changed", token, envelope };
    }
  }
  return { kind: "resume", state, envelope, token, terms };
}

export async function discardLearnSlot(input: {
  language: string;
  lessonId: string;
  token: SlotToken;
  envelope?: CheckpointEnvelope;
  store?: Store;
}) {
  const context = input.envelope
    ? contextFor(
        input.language,
        input.lessonId,
        input.envelope.contentVersion,
        input.envelope.planFingerprint,
      )
    : contextFor(input.language, input.lessonId);
  return (input.store ?? getSessionCheckpointStore()).retireSlot({
    context,
    token: input.token,
    disposition: "discarded",
  });
}

/** Re-inspect after a mounted progress fence fires and force the accepted
 * fresh-queue recovery choice. Even if a race makes the slot otherwise
 * resumable, the runtime that observed stale progress must not be resumed. */
export async function inspectLearnProgressRecovery(input: {
  language: string;
  lessonId: string;
  contentVersion: string;
  availableMembers: readonly LessonMember[];
  store?: Store;
}): Promise<Exclude<LearnResumeInspection, {kind: "fresh" | "resume"}>> {
  // A transactional fence can observe an event written by another tab while
  // this module still holds its older snapshot. Recovery and the subsequent
  // fresh plan must derive from the authoritative event store.
  await refreshEventLog();
  invalidate();
  const inspected = await inspectLearnResume(input);
  if (inspected.kind === "fresh") {
    throw new Error("The stale Learn checkpoint disappeared before recovery");
  }
  if (inspected.kind === "resume") {
    return {
      kind: "recovery",
      reason: "progress-changed",
      token: inspected.token,
      envelope: inspected.envelope,
    };
  }
  return inspected;
}

export async function buildInitialLearnEngine(
  plan: FrozenPlan,
  events: readonly AnyEvent[],
  language: string,
  projectionLookup?: ProgressProjectionLookup,
): Promise<LearnEngineState> {
  const queue = initQueue(plan.members.length);
  return {
    queue,
    currentIndex: pickNextIndex(queue, null),
    lastTermIndex: null,
    progressByTerm: plan.members.map((_, index) => initTermProgress(index)),
    retirements: [],
    appearanceSeq: 0,
    exercise: null,
    phase: { phase: "answering" },
    baselines: await buildMemberBaselines(events, plan.members, language, projectionLookup),
  };
}
export async function buildFreshLearnState(input: {
  language: string;
  plan: LearnPlanInput;
  selectionSnapshot: LearnSelectionSnapshot;
  projectionLookup?: ProgressProjectionLookup;
}): Promise<LearnSessionCheckpointStateV1> {
  const plan = await makeLearnFrozenPlan(input.plan);
  return {
    stateSchema: 1,
    kind: "learn",
    plan,
    engine: await buildInitialLearnEngine(
      plan,
      input.selectionSnapshot.events,
      input.language,
      input.projectionLookup,
    ),
    resetBaseline: input.selectionSnapshot.resetBaseline,
    pending: null,
    transitionLog: [],
  };
}
/**
 * Whether the learner has left the session's page. Only a session's first, empty save asks it, right before it
 * begins: a save that has begun is finished, and nothing that holds an answer ever waits for it.
 */
export interface SessionLeaving {
  readonly left: boolean;
  /** Settles when the learner is on the page again (the browser's Back can bring it back as it was); else never. */
  back(): Promise<void>;
}

export function createSessionLeaving(): SessionLeaving & { leave(): void; stay(): void } {
  let left = false;
  let waiting: Array<() => void> = [];
  return {
    get left() { return left; },
    back: () => left ? new Promise<void>((resolve) => { waiting.push(resolve); }) : Promise.resolve(),
    leave() { left = true; },
    stay() {
      left = false;
      const resume = waiting;
      waiting = [];
      for (const go of resume) go();
    },
  };
}

export async function createFreshLearnRuntime(input: {
  language: string;
  lessonId: string;
  plan: LearnPlanInput;
  immediateReviewEnabled: boolean;
  /** Exact event/reset snapshot used to select input.plan.terms. */
  selectionSnapshot: LearnSelectionSnapshot;
  now?: number;
  store?: Store;
  leaving?: SessionLeaving;
}): Promise<SessionCheckpointRuntime> {
  const store = input.store ?? getSessionCheckpointStore();
  const projection = createProgressProjectionLookup(input.selectionSnapshot.events);
  const state = await buildFreshLearnState({
    language: input.language,
    plan: input.plan,
    selectionSnapshot: input.selectionSnapshot,
    projectionLookup: projection,
  });
  const plan = state.plan;

  const planFingerprint = await fingerprintFrozenPlan(plan);
  const now = input.now ?? Date.now();
  const envelope: CheckpointEnvelope = {
    ...contextFor(
      input.language,
      input.lessonId,
      input.plan.contentVersion,
      planFingerprint,
    ),
    schema: 1,
    id: ulid(now),
    revision: 0,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + CHECKPOINT_IDLE_LIFETIME_MS,
    status: "active",
    state,
  };
  // Left before the first save: nothing is saved, unless the page comes back. Nothing is awaited between this and the save.
  while (input.leaving?.left) await input.leaving.back();
  const result = await store.commit({
    checkpoint: envelope,
    expectedRevision: null,
    operationId: ulid(),
    events: [],
    fences: plan.members.map(({ nid }) => ({
      concept: nid,
      lang: input.language,
      expected: projection(nid, input.language),
    })),
    enforceExpiry: true,
  });
  return new SessionCheckpointRuntime({
    store,
    envelope: result.current,
    terms: input.plan.terms,
    immediateReviewEnabled: input.immediateReviewEnabled,
  });
}

export function restoreLearnRuntime(input: {
  envelope: CheckpointEnvelope;
  terms: LessonMember[];
  immediateReviewEnabled: boolean;
  store?: Store;
}): SessionCheckpointRuntime {
  return new SessionCheckpointRuntime({
    store: input.store ?? getSessionCheckpointStore(),
    envelope: input.envelope,
    terms: input.terms,
    immediateReviewEnabled: input.immediateReviewEnabled,
  });
}

interface PendingView {
  snapshot: ExerciseSnapshot;
  activity: boolean;
}

/**
 * The newest unwritten snapshot of each question, by appearance number: the
 * saved question's, and that of a question the screen is ahead at,
 * which waits for the step before it to be written.
 */
export class PendingViews {
  private readonly views = new Map<number, PendingView>();

  get empty(): boolean {
    return this.views.size === 0;
  }

  get(appearanceSeq: number): PendingView | undefined {
    return this.views.get(appearanceSeq);
  }

  set(appearanceSeq: number, view: PendingView): void {
    this.views.set(appearanceSeq, view);
  }

  /** Hands over the saved question's snapshot; older ones are dropped, later ones stay. */
  take(appearanceSeq: number): PendingView | undefined {
    const view = this.views.get(appearanceSeq);
    this.drop((seq) => seq <= appearanceSeq);
    return view;
  }

  /** The step from this question failed: what comes after it may be another question. */
  dropAfter(appearanceSeq: number): void {
    this.drop((seq) => seq > appearanceSeq);
  }

  private drop(which: (appearanceSeq: number) => boolean): void {
    for (const seq of [...this.views.keys()]) if (which(seq)) this.views.delete(seq);
  }
}

export class SessionCheckpointRuntime {
  private current: CheckpointEnvelope;
  private readonly store: Store;
  private readonly terms: LessonMember[];
  private readonly immediateReviewEnabled: boolean;
  private tail: Promise<void> = Promise.resolve();
  private readonly pendingViews = new PendingViews();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private failedWrite: CheckpointCommit | null = null;
  private deferredResolution: ResolutionInput | null = null;
  private readonly ahead = new AheadTracker<LearnSessionCheckpointStateV1>();
  private observedAppearanceSeq: number | null = null;
  private errorHandler: ((error: unknown) => void) | null = null;

  constructor(input: {
    store: Store;
    envelope: CheckpointEnvelope;
    terms: LessonMember[];
    immediateReviewEnabled: boolean;
  }) {
    this.store = input.store;
    this.current = structuredClone(input.envelope);
    this.terms = input.terms;
    this.immediateReviewEnabled = input.immediateReviewEnabled;
    stateFrom(this.current);
  }

  get envelope(): CheckpointEnvelope {
    return structuredClone(this.current);
  }

  /** The session's id, without cloning the envelope (read on every render). */
  get envelopeId(): string {
    return this.current.id;
  }

  get state(): LearnSessionCheckpointStateV1 {
    return stateFrom(this.current);
  }

  setErrorHandler(handler: ((error: unknown) => void) | null): void {
    this.errorHandler = handler;
  }

  onExerciseChange(snapshot: ExerciseSnapshot, appearanceSeq: number): void {
    const state = this.state;
    // The saved question, or the one on the screen while the step before it is still being written.
    const shown = appearanceSeq === state.engine.appearanceSeq ? state : this.ahead.base(() => state);
    if (appearanceSeq !== shown.engine.appearanceSeq) return;
    const pending = this.pendingViews.get(appearanceSeq);
    const firstObservation = !pending && this.observedAppearanceSeq !== appearanceSeq;
    this.observedAppearanceSeq = appearanceSeq;
    const priorSnapshot = pending
      ? pending.snapshot
      // Retry will replace the stored draft, so even reverting to it is an edit.
      : this.failedWrite ? null : shown.engine.exercise;
    if (sameSnapshot(priorSnapshot, snapshot)) return;
    // The hook's first emission mounts/restores the view and is not learner
    // activity. Any later change in this appearance is, even if revision 0's
    // mount snapshot has not reached the debounced store yet.
    const activity = !firstObservation || shown.engine.exercise !== null;
    this.pendingViews.set(appearanceSeq, {
      snapshot: structuredClone(snapshot),
      activity,
    });
    if (this.failedWrite) {
      this.clearTimers();
      return; // retryFailed drains pendingViews after replaying the failed write.
    }
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => this.flushOnTimer(), 2_000);
    if (!this.maxTimer) {
      this.maxTimer = setTimeout(() => this.flushOnTimer(), 10_000);
    }
  }

  private flushOnTimer(): void {
    const behindStep = this.aheadOfStore;
    void this.flushView().catch((error) => {
      // The step it waited for failed, and that step reports it.
      if (behindStep && error instanceof QueuedBehindFailedWriteError) return;
      this.errorHandler?.(error);
    });
  }

  async flushView(): Promise<LearnSessionCheckpointStateV1> {
    if (this.failedWrite) {
      throw new CheckpointStoreError(
        "identity-conflict",
        "A previous checkpoint write still needs Retry or Exit",
        this.current,
      );
    }
    this.clearTimers();
    if (this.pendingViews.empty) {
      await this.tail;
      if (this.failedWrite) {
        throw new CheckpointStoreError(
          "identity-conflict",
          "A previous checkpoint write still needs Retry or Exit",
          this.current,
        );
      }
      // A new snapshot may arrive while an older queued write owns the tail.
      if (!this.pendingViews.empty) return this.flushView();
      return this.state;
    }
    return this.enqueue(() => this.commitPendingView());
  }

  /** The saved question's newest coalesced view snapshot, written. Runs on the tail. */
  private async commitPendingView(): Promise<LearnSessionCheckpointStateV1> {
    if (this.failedWrite) {
      // Leave the newest coalesced snapshot in pendingViews. Retrying the
      // immutable older operation will drain it from outside this tail.
      throw new QueuedBehindFailedWriteError(this.current);
    }
    const state = this.state;
    const pending = this.pendingViews.take(state.engine.appearanceSeq);
    if (!pending || sameSnapshot(state.engine.exercise, pending.snapshot)) return state;
    const next: LearnSessionCheckpointStateV1 = {
      ...state,
      engine: {
        ...state.engine,
        exercise: pending.snapshot,
        phase: hasFeedback(pending.snapshot)
          ? { phase: "feedback-uncommitted" }
          : { phase: "answering" },
      },
    };
    return this.commit(next, [], [], pending.activity, "view");
  }

  /**
   * The resolution of the current step: the state after it, and the events it
   * writes. Pure but for `random` (which card comes next), so the learner's
   * projection and the write can be the same computation.
   */
  private applyResolution(
    state: LearnSessionCheckpointStateV1,
    input: ResolutionInput,
    events: AnyEvent[],
    random: () => number,
  ): LearnSessionCheckpointStateV1 {
    const { engine } = state;
    const current = engine.queue[engine.currentIndex];
    if (!current) throw new Error("No active Learn appearance");
    const progress = engine.progressByTerm[current.termIndex];
    if (
      input.correct &&
      (input.graduationMode ||
        state.plan.stepSequence.at(-1) === current.kind)
    ) {
      events.push({
        ...buildReviewEvent({
          concept: state.plan.members[current.termIndex].nid,
          mode: input.graduationMode ?? "mc",
          rating: gradeForMisses(
            progress.misses + (input.hintUsed ? 1 : 0),
          ),
          payload: graduationStepPayload(this.immediateReviewEnabled),
        }),
        lang: this.current.language,
      });
    }
    const result = advance(
      engine.queue,
      engine.currentIndex,
      progress,
      input.correct,
      state.plan.stepSequence,
    );
    result.progress.misses = Math.min(10_000, result.progress.misses);
    const progressByTerm = engine.progressByTerm.slice();
    progressByTerm[current.termIndex] = result.progress;
    return {
      ...state,
      engine: {
        ...engine,
        queue: result.queue,
        currentIndex: pickNextIndex(result.queue, current.termIndex, random),
        lastTermIndex: current.termIndex,
        progressByTerm,
        appearanceSeq: engine.appearanceSeq + 1,
        exercise: null,
        phase: { phase: "answering" },
      },
    };
  }

  async resolve(input: ResolutionInput): Promise<LearnSessionCheckpointStateV1> {
    if (this.failedWrite) {
      throw new CheckpointStoreError(
        "identity-conflict",
        "A previous checkpoint write still needs Retry or Exit",
        this.current,
      );
    }
    // MC/typed result and revealed flip state enter feedback-uncommitted as a
    // durable view revision before the event-producing transition clears the
    // exercise. An aborted credit write therefore cannot erase the answer.
    // Kept for Retry only once its own turn comes: an answer before this one
    // may still be saving its view, and Retry must replay that one's.
    await this.enqueue(async () => {
      if (this.failedWrite) throw new QueuedBehindFailedWriteError(this.current);
      this.deferredResolution = structuredClone(input);
      await this.commitPendingView();
      this.deferredResolution = null;
    });
    return this.transition("advance", async (state, events) =>
      this.applyResolution(state, input, events, Math.random));
  }

  /**
   * `resolve`, with the next step handed back at once. `preview` is the state
   * after this step, for the screen to show while `committed` (the same write
   * `resolve` makes, in the same order behind every earlier one) finishes
   * behind it. There is no preview when the write has to land first: this step
   * ends the session (the same guarded write, awaited), or, and then this is
   * `resolve`, another kind of write is in flight, an earlier write failed, or
   * the projection cannot be built.
   *
   * A failed write leaves the screen ahead of what is saved: the caller puts
   * `state` back (and shows the error `committed` rejects with).
   */
  resolveOptimistic(input: ResolutionInput): OptimisticAdvance<LearnSessionCheckpointStateV1> {
    if (this.failedWrite || !this.ahead.canProject) {
      return { preview: null, committed: this.resolve(input) };
    }
    let projected: LearnSessionCheckpointStateV1;
    let from: number;
    const recorder = recordingRandom();
    try {
      const base = this.shownState;
      from = base.engine.appearanceSeq;
      projected = this.applyResolution(base, input, [], recorder.random);
    } catch {
      return { preview: null, committed: this.resolve(input) };
    }
    const replay = replayRandom(recorder.draws);
    // One unit on the tail: the view write, then the transition, with nothing
    // of another tap between them, and nothing run once a write has failed.
    const write = async () => {
      try {
        // Also when a tap before this one stopped before its write: this answer is for another question.
        if (this.failedWrite || this.state.engine.appearanceSeq !== from) {
          throw new QueuedBehindFailedWriteError(this.current);
        }
        this.deferredResolution = structuredClone(input);
        await this.commitPendingView();
        this.deferredResolution = null;
        return await this.runTransition("advance", async (state, events) =>
          this.applyResolution(state, input, events, replay));
      } catch (error) {
        this.dropViewsAfterFailedStep(from);
        throw error;
      }
    };
    // The last step waits for its write: the end must not show before it.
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

  /** The screen goes back to this question; its own snapshot stays, for Retry. */
  private dropViewsAfterFailedStep(appearanceSeq: number): void {
    this.pendingViews.dropAfter(appearanceSeq);
    if (this.failedWrite || this.pendingViews.empty) this.clearTimers();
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
  get shownState(): LearnSessionCheckpointStateV1 {
    return this.ahead.base(() => this.state);
  }

  async markCurrentKnown(): Promise<MarkKnownEvent> {
    let durableEvent: MarkKnownEvent | null = null;
    await this.transition("retire-known", async (state, events) => {
      const current = state.engine.queue[state.engine.currentIndex];
      if (!current) throw new Error("No active Learn appearance");
      const event = buildMarkKnownEvent({
        concept: state.plan.members[current.termIndex].nid,
        lang: this.current.language,
      });
      durableEvent = event;
      events.push(event);
      const result = markKnown(
        state.engine.queue,
        state.engine.currentIndex,
        state.engine.progressByTerm[current.termIndex],
      );
      const progressByTerm = state.engine.progressByTerm.slice();
      progressByTerm[current.termIndex] = result.progress;
      return {
        ...state,
        engine: {
          ...state.engine,
          queue: result.queue,
          currentIndex: pickNextIndex(result.queue, current.termIndex),
          lastTermIndex: current.termIndex,
          progressByTerm,
          retirements: [
            ...state.engine.retirements,
            { memberIndex: current.termIndex, cause: "known", eventId: event.id },
          ],
          appearanceSeq: state.engine.appearanceSeq + 1,
          exercise: null,
          phase: { phase: "answering" },
        },
      };
    });
    if (!durableEvent) throw new Error("Known transition did not commit");
    return durableEvent;
  }

  /**
   * Undo of "Already knew": the compensating
   * mark_unknown commits inside this session's own transition, so its
   * progress fences accept it instead of reading it as an outside change.
   * A word this session retired as known comes back as the current card at
   * its next step; any other word (a finished Daily review segment's) only
   * records the event. False once the session has finished: the caller then
   * appends the event outside, where no session fences it.
   */
  async undoKnown(known: MarkKnownEvent): Promise<boolean> {
    if (this.state.engine.queue.length === 0) return false;
    const retiredBy = (state: LearnSessionCheckpointStateV1) => state.engine.retirements.find(
      ({ cause, eventId }) => cause === "known" && eventId === known.id,
    );
    await this.transition("undo-known", async (state, events) => {
      events.push(buildMarkUnknownEvent({ concept: known.concept, lang: this.current.language }));
      const retirement = retiredBy(state);
      if (!retirement) return state;
      const termIndex = retirement.memberIndex;
      const progress = { ...state.engine.progressByTerm[termIndex], knownSkipped: false };
      const kind = state.plan.stepSequence.find((step) => !progress.completed.includes(step));
      if (!kind) throw new Error("A known word has no step left to restore");
      const queue = [...state.engine.queue, { termIndex, kind }];
      const progressByTerm = state.engine.progressByTerm.slice();
      progressByTerm[termIndex] = progress;
      return {
        ...state,
        engine: {
          ...state.engine,
          queue,
          currentIndex: queue.length - 1,
          progressByTerm,
          retirements: state.engine.retirements.filter((item) => item !== retirement),
          appearanceSeq: state.engine.appearanceSeq + 1,
          exercise: null,
          phase: { phase: "answering" },
        },
      };
    }, (state) => {
      const retirement = retiredBy(state);
      return retirement ? [retirement.memberIndex] : [];
    });
    return true;
  }

  async reportCurrent(input: ReportInput): Promise<ReportErrorEvent> {
    let durableEvent: ReportErrorEvent | null = null;
    await this.transition("retire-report", async (state, events) => {
      const current = state.engine.queue[state.engine.currentIndex];
      if (!current) throw new Error("No active Learn appearance");
      const event = {
        ...buildReportErrorEvent({
          concept: state.plan.members[current.termIndex].nid,
          ...input,
        }),
        lang: this.current.language,
      };
      durableEvent = event;
      events.push(event);
      // r3: a report without `remove` is only recorded; the session goes on.
      if (!reportHidesCard(event)) return state;
      const queue = state.engine.queue.filter(
        (_, index) => index !== state.engine.currentIndex,
      );
      return {
        ...state,
        engine: {
          ...state.engine,
          queue,
          currentIndex: pickNextIndex(queue, current.termIndex),
          lastTermIndex: current.termIndex,
          retirements: [
            ...state.engine.retirements,
            { memberIndex: current.termIndex, cause: "report", eventId: event.id },
          ],
          appearanceSeq: state.engine.appearanceSeq + 1,
          exercise: null,
          phase: { phase: "answering" },
        },
      };
    });
    if (!durableEvent) throw new Error("Report transition did not commit");
    return durableEvent;
  }

  reportInputForCurrent(kind: ReportErrorKind, note?: string): ReportInput {
    const { engine } = this.shownState;
    const current = engine.queue[engine.currentIndex];
    if (!current) throw new Error("No active Learn appearance");
    return {
      kind,
      ...(note ? { note } : {}),
      card: reportCard(this.terms[current.termIndex]),
    };
  }

  async retryFailed(): Promise<LearnSessionCheckpointStateV1> {
    const failed = this.failedWrite;
    if (!failed) return this.state;
    const recovered = await this.enqueue(async () => {
      try {
        const result = await this.store.commit({ ...failed, retry: true });
        this.current = result.current;
        this.failedWrite = null;
        if (failed.events.length) invalidate();
        return this.state;
      } catch (error) {
        if (
          error instanceof CheckpointStoreError &&
          error.code === "unknown-commitment" &&
          error.current &&
          error.current.revision > failed.checkpoint.revision
        ) {
          this.current = error.current;
          this.failedWrite = null;
          return this.state;
        }
        throw error;
      }
    });
    // Drain the newest snapshot after retrying the immutable failed operation.
    // This runs outside the retry enqueue callback, so it cannot await itself.
    let latest = recovered;
    if (!this.failedWrite && !this.pendingViews.empty) {
      latest = await this.flushView();
    }
    const deferred = this.deferredResolution;
    if (deferred && !this.failedWrite) {
      this.deferredResolution = null;
      return this.resolve(deferred);
    }
    return latest;
  }

  async exit(): Promise<void> {
    // A later Settings/Exit tap must retry an earlier failed save.
    if (this.failedWrite) await this.retryFailed();
    await this.flushView();
    await this.tail;
    if (this.failedWrite) {
      throw new CheckpointStoreError(
        "identity-conflict",
        "A checkpoint write still needs Retry",
        this.current,
      );
    }
  }

  dispose(): void {
    this.clearTimers();
  }

  private clearTimers(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.debounceTimer = null;
    this.maxTimer = null;
  }

  private foldPending(state: LearnSessionCheckpointStateV1): LearnSessionCheckpointStateV1 {
    const pending = this.pendingViews.take(state.engine.appearanceSeq);
    // A later question's snapshot still waits for its timers.
    if (this.pendingViews.empty) this.clearTimers();
    if (!pending) return state;
    return {
      ...state,
      engine: {
        ...state.engine,
        exercise: pending.snapshot,
        phase: hasFeedback(pending.snapshot)
          ? { phase: "feedback-uncommitted" }
          : { phase: "answering" },
      },
    };
  }

  private async transition(
    kind: "advance" | "retire-known" | "retire-report" | "undo-known",
    build: (
      state: LearnSessionCheckpointStateV1,
      events: AnyEvent[],
    ) => Promise<LearnSessionCheckpointStateV1>,
    /** Retired members the transition brings back, fenced like live ones. */
    restoring: (state: LearnSessionCheckpointStateV1) => readonly number[] = () => [],
  ): Promise<LearnSessionCheckpointStateV1> {
    if (this.failedWrite) {
      throw new CheckpointStoreError(
        "identity-conflict",
        "A previous checkpoint write still needs Retry or Exit",
        this.current,
      );
    }
    // An ordinary awaited write: while it is in flight nothing is projected
    // ahead of it (the learner's screen would not know what it changes).
    return this.ahead.structuralWrite(() =>
      this.enqueue(() => this.runTransition(kind, build, restoring)));
  }

  /** One transition's read, build and write. Runs on the tail. */
  private async runTransition(
    kind: "advance" | "retire-known" | "retire-report" | "undo-known",
    build: (
      state: LearnSessionCheckpointStateV1,
      events: AnyEvent[],
    ) => Promise<LearnSessionCheckpointStateV1>,
    /** Retired members the transition brings back, fenced like live ones. */
    restoring: (state: LearnSessionCheckpointStateV1) => readonly number[] = () => [],
  ): Promise<LearnSessionCheckpointStateV1> {
    // Something before this write failed: it must not run on stale state.
    if (this.failedWrite) throw new QueuedBehindFailedWriteError(this.current);
    const source = this.foldPending(this.state);
    const account = getActiveAccountId();
    const scoped = await loadProjectionEvents(source.plan.members.map(m => m.nid));
    const resets = scoped.filter(e => e.type === "progress_reset");
    if (progressEpochFrom(resets, account, this.current.language) !== source.resetBaseline) {
      throw new CheckpointStoreError(
        "outside-progress",
        "Progress was reset outside this session",
        this.current,
      );
    }
    const current = source.engine.queue[source.engine.currentIndex];
    if (!current) throw new Error("No active Learn appearance");
    const currentProjection = createProgressProjectionLookup(scoped);
    const currentBaselines = await currentProjection.buildMemberBaselines(source.plan.members, this.current.language);
    const liveNids = new Set(
      [
        ...source.engine.queue.map(({ termIndex }) => termIndex),
        ...restoring(source),
      ].map((termIndex) => source.plan.members[termIndex].nid),
    );
    for (const liveNid of liveNids) {
      if (
        currentBaselines[liveNid].progress.digest !==
          source.engine.baselines[liveNid].progress.digest ||
        currentBaselines[liveNid].eligibility.digest !==
          source.engine.baselines[liveNid].eligibility.digest
      ) {
        throw new CheckpointStoreError(
          "outside-progress",
          "Progress changed outside this session",
          this.current,
        );
      }
    }
    const events: AnyEvent[] = [];
    let next = await build(source, events);
    const nextProjection = currentProjection.withEvents(events);
    next = {
      ...next,
      pending: null,
      engine: {
        ...next.engine,
        baselines: await nextProjection.buildMemberBaselines(next.plan.members, this.current.language),
      },
    };
    const fences: ProjectionFence[] = [...liveNids].map((liveNid) => ({
      concept: liveNid,
      lang: this.current.language,
      expected: currentProjection(liveNid, this.current.language),
    }));
    return this.commit(next, events, fences, true, kind);
  }

  private async commit(
    nextState: LearnSessionCheckpointStateV1,
    events: readonly AnyEvent[],
    fences: readonly ProjectionFence[],
    activity: boolean,
    _operationKind: string,
  ): Promise<LearnSessionCheckpointStateV1> {
    const previous = this.current;
    const now = Date.now();
    if (now >= previous.expiresAt) {
      throw new CheckpointStoreError(
        "expired",
        "Checkpoint expired before this write",
        previous,
      );
    }
    const updatedAt = activity ? Math.max(now, previous.updatedAt) : previous.updatedAt;
    const checkpoint: CheckpointEnvelope = {
      ...previous,
      revision: previous.revision + 1,
      updatedAt,
      expiresAt: activity
        ? updatedAt + CHECKPOINT_IDLE_LIFETIME_MS
        : previous.expiresAt,
      status: nextState.engine.queue.length === 0 ? "completed" : "active",
      state: nextState,
    };
    const write: CheckpointCommit = {
      checkpoint,
      expectedRevision: previous.revision,
      operationId: ulid(),
      events,
      fences,
      enforceExpiry: true,
    };
    try {
      const result = await this.store.commit(write);
      this.current = result.current;
      this.failedWrite = null;
      if (events.length) invalidate();
      return this.state;
    } catch (error) {
      this.failedWrite = structuredClone(write);
      if (
        error instanceof CheckpointStoreError &&
        error.code === "unknown-commitment" &&
        error.current &&
        error.current.revision > previous.revision
      ) {
        this.current = error.current;
      }
      throw error;
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work, work);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}
