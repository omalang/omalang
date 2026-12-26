import type { LessonMember } from "./content";
import {
  CheckpointStoreError,
  type CheckpointCommit,
  type CommitResult,
  type SlotToken,
} from "./checkpointStore";
import {
  CHECKPOINT_IDLE_LIFETIME_MS,
  type CheckpointContext,
  type CheckpointEnvelope,
} from "./checkpointIdentity";
import {
  getSessionCheckpointStore,
  loadEventLog, loadProjectionEvents,
  refreshEventLog,
  type AnyEvent,
  type MarkKnownEvent,
} from "./events";
import { InvalidExerciseCheckpointError } from "./exerciseCheckpoint";
import { getActiveAccountId } from "./localNamespace";
import { PRODUCT } from "./product";
import { canAdoptReviewExitAuthority } from "./reviewExitRetry";
import { invalidate, progressEpoch } from "./scheduler";
import {
  buildInitialLearnEngine,
  buildFreshLearnState,
  SessionCheckpointRuntime,
  type LearnPlanInput,
  type LearnSelectionSnapshot,
  type SessionLeaving,
} from "./sessionCheckpointRuntime";
import {
  buildFreshReviewState,
  makeReviewFrozenPlan,
  ReviewCheckpointRuntime,
  type ReviewExitConversionBridge,
  type ReviewPlanInput,
} from "./sessionReviewCheckpointRuntime";
import {
  buildMemberBaselines,
  canonicalJson,
  createProgressProjectionLookup,
  fingerprintDailyPlan,
  fingerprintFrozenMember,
  validateSessionCheckpointState,
  type DailyRequestState,
  type DailySessionCheckpointStateV1,
  type FrozenPlan,
  type LearnEngineState,
  type LearnSessionCheckpointStateV1,
  type ReviewSessionCheckpointStateV1,
} from "./sessionCheckpointState";
import { validateResumeExercise } from "./sessionCheckpointExercise";
import { ulid } from "./ulid";

export type DailyCheckpointStore = ReturnType<typeof getSessionCheckpointStore>;

export interface DailyPlanInput {
  request: DailyRequestState;
  planRevision: number;
  review: ReviewPlanInput;
  learn: LearnPlanInput;
}

export type DailySelectionSnapshot = LearnSelectionSnapshot;

export type DailyResumeInspection =
  | { kind: "fresh" }
  | {
      kind: "resume";
      state: DailySessionCheckpointStateV1;
      envelope: CheckpointEnvelope;
      token: SlotToken;
      reviewMembers: LessonMember[];
      learnTerms: LessonMember[];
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

function ownerFence(accountId: string): void {
  if (getActiveAccountId() !== accountId) throw new Error("Checkpoint owner changed");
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
    mode: "daily",
    contentVersion,
    planFingerprint,
  };
}

function dailyStateFrom(envelope: CheckpointEnvelope): DailySessionCheckpointStateV1 {
  const result = validateSessionCheckpointState(envelope.state, {
    language: envelope.language,
    lessonId: envelope.lessonId,
    mode: "daily",
    contentVersion: envelope.contentVersion,
  });
  if (result.kind !== "valid" || result.state.kind !== "daily") {
    throw new Error(result.kind === "invalid" ? result.reason : "Invalid checkpoint");
  }
  return result.state;
}

function sameRequest(left: DailyRequestState, right: DailyRequestState): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function memberOrder(
  plan: FrozenPlan,
  available: readonly LessonMember[],
): LessonMember[] | null {
  const byNid = new Map(available.map((member) => [member.nid, member]));
  const ordered: LessonMember[] = [];
  for (const frozen of plan.members) {
    const member = byNid.get(frozen.nid);
    if (!member) return null;
    ordered.push(member);
  }
  return ordered;
}

async function membersMatch(
  plan: FrozenPlan,
  members: readonly LessonMember[],
): Promise<boolean> {
  if (plan.members.length !== members.length) return false;
  for (let index = 0; index < plan.members.length; index++) {
    if (
      plan.members[index].nid !== members[index].nid ||
      await fingerprintFrozenMember(members[index]) !== plan.members[index].fingerprint
    ) return false;
  }
  return true;
}

function childState(
  state: DailySessionCheckpointStateV1,
): LearnSessionCheckpointStateV1 | ReviewSessionCheckpointStateV1 | null {
  if (state.engine.segment === "review" && state.engine.review) {
    return {
      stateSchema: 1,
      kind: "review",
      plan: state.engine.reviewPlan,
      engine: state.engine.review,
      resetBaseline: state.resetBaseline,
      pending: null,
      transitionLog: state.transitionLog,
    };
  }
  if (state.engine.segment === "learn" && state.engine.learn) {
    return {
      stateSchema: 1,
      kind: "learn",
      plan: state.engine.learnPlan,
      engine: state.engine.learn,
      resetBaseline: state.resetBaseline,
      pending: null,
      transitionLog: state.transitionLog,
    };
  }
  return null;
}

function liveMemberNids(state: DailySessionCheckpointStateV1): string[] {
  if (state.engine.segment === "review" && state.engine.review) {
    return state.engine.review.queue.map(
      (index) => state.engine.reviewPlan.members[index].nid,
    );
  }
  if (state.engine.segment === "learn" && state.engine.learn) {
    return state.engine.learn.queue.map(
      ({ termIndex }) => state.engine.learnPlan.members[termIndex].nid,
    );
  }
  return [];
}

function reviewReceiptMatches(
  state: DailySessionCheckpointStateV1,
  events: readonly AnyEvent[],
): boolean {
  const review = state.engine.review;
  if (!review || review.phase.phase !== "feedback-committed") return true;
  const index = review.queue[0];
  const member = state.engine.reviewPlan.members[index];
  const outcome = review.outcomes[index];
  const snapshot = review.exercise;
  const committedOperationId = review.phase.operationId;
  const receipt = state.transitionLog.find(
    ({ operationId }) => operationId === committedOperationId,
  );
  const associated = receipt
    ? receipt.eventIds
        .map((id) => events.find((event) => event.id === id))
        .filter((event): event is AnyEvent => event !== undefined)
    : [];
  const grade = associated[0];
  const expectedMode = review.appearance.forward ? "flip_fwd" : "flip_back";
  const expectsGrade = !outcome?.failureRecorded;
  return Boolean(
    receipt && member && snapshot?.kind === "review_flip" &&
    (expectsGrade
      ? associated.length === 1 && grade?.type === "review" &&
        grade.concept === member.nid && grade.mode === expectedMode &&
        grade.rating === snapshot.feedbackRating
      : receipt.eventIds.length === 0),
  );
}

/** Inspect the single Daily slot before calling the Daily selection loader. */
export async function inspectDailyResume(input: {
  language: string;
  lessonId: string;
  contentVersion: string;
  request: DailyRequestState;
  rehydrate: (nids: readonly string[]) => Promise<LessonMember[]>;
  now?: number;
  store?: DailyCheckpointStore;
}): Promise<DailyResumeInspection> {
  const accountId = getActiveAccountId();
  const store = input.store ?? getSessionCheckpointStore();
  const inspected = await store.inspectSlot(contextFor(input.language, input.lessonId));
  ownerFence(accountId);
  if (inspected.kind === "empty") return { kind: "fresh" };
  if (inspected.kind === "malformed" || inspected.kind === "foreign") {
    return { kind: "recovery", reason: inspected.kind, token: inspected.token };
  }
  const { envelope, token } = inspected;
  if (envelope.status !== "active") return { kind: "fresh" };
  if ((input.now ?? Date.now()) >= envelope.expiresAt) {
    return { kind: "recovery", reason: "expired", token, envelope };
  }
  const validation = validateSessionCheckpointState(envelope.state, {
    language: input.language,
    lessonId: input.lessonId,
    mode: "daily",
    contentVersion: input.contentVersion,
  });
  if (
    validation.kind !== "valid" ||
    validation.state.kind !== "daily" ||
    envelope.mode !== "daily" ||
    envelope.contentVersion !== input.contentVersion ||
    !sameRequest(validation.state.engine.request, input.request)
  ) {
    return { kind: "recovery", reason: "incompatible", token, envelope };
  }
  const state = validation.state;
  const planFingerprint = await fingerprintDailyPlan(
    state.engine.request,
    state.engine.reviewPlan,
    state.engine.learnPlan,
  );
  ownerFence(accountId);
  if (planFingerprint !== envelope.planFingerprint) {
    return { kind: "recovery", reason: "incompatible", token, envelope };
  }
  const allNids = [
    ...state.engine.reviewPlan.members.map(({ nid }) => nid),
    ...state.engine.learnPlan.members.map(({ nid }) => nid),
  ];
  const available = await input.rehydrate(allNids);
  ownerFence(accountId);
  const reviewMembers = memberOrder(state.engine.reviewPlan, available);
  const learnTerms = memberOrder(state.engine.learnPlan, available);
  const reviewMatches = reviewMembers
    ? await membersMatch(state.engine.reviewPlan, reviewMembers)
    : false;
  const learnMatches = learnTerms
    ? await membersMatch(state.engine.learnPlan, learnTerms)
    : false;
  ownerFence(accountId);
  if (!reviewMembers || !learnTerms || !reviewMatches || !learnMatches) {
    return { kind: "recovery", reason: "incompatible", token, envelope };
  }
  try {
    if (state.engine.segment === "review" && state.engine.review) {
      const index = state.engine.review.queue[0];
      validateResumeExercise(
        state.engine.review.exercise,
        index === undefined ? null : reviewMembers[index],
        input.language,
      );
    } else if (state.engine.segment === "learn" && state.engine.learn) {
      const item = state.engine.learn.queue[state.engine.learn.currentIndex];
      validateResumeExercise(
        state.engine.learn.exercise,
        item ? learnTerms[item.termIndex] : null,
        input.language,
      );
    }
  } catch (error) {
    if (error instanceof InvalidExerciseCheckpointError) {
      return { kind: "recovery", reason: "incompatible", token, envelope };
    }
    throw error;
  }
  // The log first: the reset is then from the same read, or a later one, never an older one.
  const events = (await loadEventLog()).all;
  ownerFence(accountId);
  const reset = await progressEpoch(envelope.language);
  ownerFence(accountId);
  if (reset !== state.resetBaseline) {
    return { kind: "recovery", reason: "progress-changed", token, envelope };
  }
  if (!reviewReceiptMatches(state, events)) {
    return { kind: "recovery", reason: "incompatible", token, envelope };
  }
  const allMembers = [...state.engine.reviewPlan.members, ...state.engine.learnPlan.members];
  const baselines = await buildMemberBaselines(events, allMembers, input.language);
  ownerFence(accountId);
  for (const { nid } of allMembers) {
    if (
      baselines[nid].progress.digest !== state.engine.baselines[nid].progress.digest ||
      baselines[nid].eligibility.digest !== state.engine.baselines[nid].eligibility.digest
    ) {
      return { kind: "recovery", reason: "progress-changed", token, envelope };
    }
  }
  ownerFence(accountId);
  return { kind: "resume", state, envelope, token, reviewMembers, learnTerms };
}

export async function discardDailySlot(input: {
  language: string;
  lessonId: string;
  token: SlotToken;
  envelope?: CheckpointEnvelope;
  store?: DailyCheckpointStore;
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

export async function inspectDailyProgressRecovery(input: {
  language: string;
  lessonId: string;
  contentVersion: string;
  request: DailyRequestState;
  rehydrate: (nids: readonly string[]) => Promise<LessonMember[]>;
  store?: DailyCheckpointStore;
}): Promise<Exclude<DailyResumeInspection, { kind: "fresh" | "resume" }>> {
  await refreshEventLog();
  invalidate();
  const inspected = await inspectDailyResume(input);
  if (inspected.kind === "fresh") {
    throw new Error("The stale checkpoint disappeared before recovery");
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

export async function createFreshDailyRuntime(input: {
  language: string;
  lessonId: string;
  plan: DailyPlanInput;
  selectionSnapshot: DailySelectionSnapshot;
  immediateReviewEnabled: boolean;
  now?: number;
  store?: DailyCheckpointStore;
  leaving?: SessionLeaving;
}): Promise<DailyCheckpointRuntime> {
  const accountId = getActiveAccountId();
  if (input.plan.review.members.length + input.plan.learn.terms.length === 0) {
    throw new Error("An empty plan has no checkpoint");
  }
  const store = input.store ?? getSessionCheckpointStore();
  const projection = createProgressProjectionLookup(input.selectionSnapshot.events);
  const reviewState = input.plan.review.members.length
    ? await buildFreshReviewState({
        language: input.language,
        plan: input.plan.review,
        selectionSnapshot: input.selectionSnapshot,
        projectionLookup: projection,
      })
    : null;
  const reviewPlan = reviewState?.plan ?? await makeReviewFrozenPlan(input.plan.review);
  const learnState = await buildFreshLearnState({
    language: input.language,
    plan: input.plan.learn,
    selectionSnapshot: input.selectionSnapshot,
    projectionLookup: projection,
  });
  ownerFence(accountId);
  const allPlanMembers = [...reviewPlan.members, ...learnState.plan.members];
  const state: DailySessionCheckpointStateV1 = {
    stateSchema: 1,
    kind: "daily",
    engine: {
      segment: reviewState ? "review" : "learn",
      request: structuredClone(input.plan.request),
      planRevision: input.plan.planRevision,
      reviewSummary: { results: [] },
      learnSummary: null,
      review: reviewState?.engine ?? null,
      learn: reviewState ? null : learnState.engine,
      reviewPlan,
      learnPlan: learnState.plan,
      baselines: await buildMemberBaselines(
        input.selectionSnapshot.events,
        allPlanMembers,
        input.language,
        projection,
      ),
    },
    resetBaseline: input.selectionSnapshot.resetBaseline,
    pending: null,
    transitionLog: [],
  };
  const planFingerprint = await fingerprintDailyPlan(
    state.engine.request,
    reviewPlan,
    learnState.plan,
  );
  const now = input.now ?? Date.now();
  const envelope: CheckpointEnvelope = {
    ...contextFor(input.language, input.lessonId, input.plan.review.contentVersion, planFingerprint),
    schema: 1,
    id: ulid(now),
    revision: 0,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + CHECKPOINT_IDLE_LIFETIME_MS,
    status: "active",
    state,
  };
  const members = allPlanMembers;
  // Left before the first save: nothing is saved, unless the page comes back. Nothing is awaited between this and the save.
  while (input.leaving?.left) await input.leaving.back();
  ownerFence(accountId);
  // A double mount (StrictMode, fast remount) opens the same plan twice. The second
  // commit meets the first one's untouched row; adopt it instead of failing. Any other conflict still fails.
  let committed: CheckpointEnvelope;
  try {
    committed = (await store.commit({
      checkpoint: envelope,
      expectedRevision: null,
      operationId: ulid(),
      events: [],
      fences: members.map(({ nid }) => ({
        concept: nid,
        lang: input.language,
        expected: projection(nid, input.language),
      })),
      enforceExpiry: true,
    })).current;
  } catch (error) {
    const prior = error instanceof CheckpointStoreError && error.code === "revision-conflict" ? error.current : undefined;
    if (
      !prior ||
      prior.status !== "active" ||
      prior.revision !== 0 ||
      prior.product !== envelope.product ||
      prior.accountId !== envelope.accountId ||
      prior.language !== envelope.language ||
      prior.lessonId !== envelope.lessonId ||
      prior.mode !== envelope.mode ||
      prior.contentVersion !== envelope.contentVersion ||
      prior.planFingerprint !== envelope.planFingerprint
    ) throw error;
    committed = structuredClone(prior);
  }
  ownerFence(accountId);
  return new DailyCheckpointRuntime({
    store,
    envelope: committed,
    reviewMembers: input.plan.review.members,
    learnTerms: input.plan.learn.terms,
    learnTemplate: learnState.engine,
    immediateReviewEnabled: input.immediateReviewEnabled,
    typingAvailable: input.plan.review.typingEnabled,
  });
}

export async function restoreDailyRuntime(input: {
  envelope: CheckpointEnvelope;
  reviewMembers: LessonMember[];
  learnTerms: LessonMember[];
  immediateReviewEnabled: boolean;
  typingAvailable: boolean;
  store?: DailyCheckpointStore;
}): Promise<DailyCheckpointRuntime> {
  const accountId = getActiveAccountId();
  if (input.envelope.accountId !== accountId) throw new Error("Checkpoint owner changed");
  const state = dailyStateFrom(input.envelope);
  const events = (await loadEventLog()).all;
  ownerFence(accountId);
  ownerFence(accountId);
  const initialLearn = state.engine.learn ?? await buildInitialLearnEngine(
    state.engine.learnPlan,
    events,
    input.envelope.language,
    createProgressProjectionLookup(events),
  );
  const learnTemplate: LearnEngineState = {
    ...initialLearn,
    baselines: Object.fromEntries(
      state.engine.learnPlan.members.map(({ nid }) => [nid, state.engine.baselines[nid]]),
    ),
  };
  ownerFence(accountId);
  return new DailyCheckpointRuntime({
    store: input.store ?? getSessionCheckpointStore(),
    envelope: input.envelope,
    reviewMembers: input.reviewMembers,
    learnTerms: input.learnTerms,
    learnTemplate,
    immediateReviewEnabled: input.immediateReviewEnabled,
    typingAvailable: input.typingAvailable,
  });
}

type ChildKind = "review" | "learn";

interface ReviewExitOperation {
  write: CheckpointCommit;
  child: ReviewCheckpointRuntime;
  candidate: {
    parent: CheckpointEnvelope;
    child: CheckpointEnvelope;
  } | null;
}

export class DailyCheckpointRuntime {
  private current: CheckpointEnvelope;
  private readonly store: DailyCheckpointStore;
  private readonly reviewMembers: LessonMember[];
  private readonly learnTerms: LessonMember[];
  private readonly learnTemplate: LearnEngineState;
  private readonly immediateReviewEnabled: boolean;
  private typingAvailable: boolean;
  private reviewChild: ReviewCheckpointRuntime | null = null;
  private learnChild: SessionCheckpointRuntime | null = null;
  private stateHandler: ((state: DailySessionCheckpointStateV1) => void) | null = null;
  private readonly operations = new Map<string, { write: CheckpointCommit; child: LearnSessionCheckpointStateV1 | ReviewSessionCheckpointStateV1 }>();
  private reviewExit: ReviewExitOperation | null = null;

  constructor(input: {
    store: DailyCheckpointStore;
    envelope: CheckpointEnvelope;
    reviewMembers: LessonMember[];
    learnTerms: LessonMember[];
    learnTemplate: LearnEngineState;
    immediateReviewEnabled: boolean;
    typingAvailable: boolean;
  }) {
    this.store = input.store;
    this.current = structuredClone(input.envelope);
    this.reviewMembers = input.reviewMembers;
    this.learnTerms = input.learnTerms;
    this.learnTemplate = structuredClone(input.learnTemplate);
    this.immediateReviewEnabled = input.immediateReviewEnabled;
    this.typingAvailable = input.typingAvailable;
    dailyStateFrom(this.current);
  }

  get envelope(): CheckpointEnvelope {
    return structuredClone(this.current);
  }

  get state(): DailySessionCheckpointStateV1 {
    return dailyStateFrom(this.current);
  }

  setStateHandler(handler: ((state: DailySessionCheckpointStateV1) => void) | null): void {
    this.stateHandler = handler;
  }

  setTypingAvailable(value: boolean): void {
    this.typingAvailable = value;
    this.reviewChild?.setTypingAvailable(value);
  }

  get reviewRuntime(): ReviewCheckpointRuntime | null {
    if (this.reviewExit) return this.reviewExit.child;
    const state = this.state;
    if (state.engine.segment !== "review" || !state.engine.review) return null;
    if (!this.reviewChild) {
      this.reviewChild = new ReviewCheckpointRuntime({
        store: this.childStore("review"),
        envelope: this.syntheticEnvelope("review", childState(state) as ReviewSessionCheckpointStateV1),
        members: this.reviewMembers,
        typingAvailable: this.typingAvailable,
        exitConversionBridge: this.reviewExitBridge(),
      });
    }
    return this.reviewChild;
  }

  get learnRuntime(): SessionCheckpointRuntime | null {
    const state = this.state;
    if (state.engine.segment !== "learn" || !state.engine.learn) return null;
    if (!this.learnChild) {
      this.learnChild = new SessionCheckpointRuntime({
        store: this.childStore("learn"),
        envelope: this.syntheticEnvelope("learn", childState(state) as LearnSessionCheckpointStateV1),
        terms: this.learnTerms,
        immediateReviewEnabled: this.immediateReviewEnabled,
      });
    }
    return this.learnChild;
  }

  /**
   * Undo of "Already knew". The active segment's
   * runtime commits the compensating event, so the Daily all-member fences
   * accept it: a word that segment retired comes back as the current card,
   * and a word from the finished review segment only records the event.
   * False once the Daily session has finished.
   */
  async undoKnown(known: MarkKnownEvent): Promise<boolean> {
    const segment = this.state.engine.segment;
    if (segment === "review") return this.reviewRuntime?.undoKnown(known) ?? false;
    if (segment === "learn") return this.learnRuntime?.undoKnown(known) ?? false;
    return false;
  }

  async exit(): Promise<void> {
    if (this.reviewExit) {
      await this.reviewExit.child.exit();
      return;
    }
    const state = this.state;
    if (state.engine.segment === "review") await this.reviewRuntime?.exit();
    else if (state.engine.segment === "learn") await this.learnRuntime?.exit();
  }

  dispose(): void {
    this.reviewChild?.dispose();
    this.learnChild?.dispose();
  }

  private reviewExitFor(write: CheckpointCommit): ReviewExitOperation | null {
    const retained = this.reviewExit;
    if (
      !retained ||
      retained.write.operationId !== write.operationId ||
      canonicalJson({ ...retained.write, retry: false }) !==
        canonicalJson({ ...write, retry: false })
    ) return null;
    return retained;
  }

  private reviewExitCandidate(
    write: CheckpointCommit,
    child: CheckpointEnvelope,
  ): ReviewExitOperation["candidate"] {
    const candidate = this.reviewExitFor(write)?.candidate;
    return candidate && canonicalJson(candidate.child) === canonicalJson(child)
      ? candidate
      : null;
  }

  private reviewExitBridge(): ReviewExitConversionBridge {
    return {
      begin: (write) => {
        if (this.reviewExit) {
          if (!this.reviewExitFor(write)) {
            throw new CheckpointStoreError(
              "operation-identity-conflict",
              "A different Review exit operation is still outstanding",
            );
          }
          return;
        }
        if (!this.reviewChild) throw new Error("Missing Review child");
        this.reviewExit = {
          write: structuredClone(write),
          child: this.reviewChild,
          candidate: null,
        };
      },
      commit: (write, markSubmitted) =>
        this.commitChild("review", write, markSubmitted),
      canAdopt: (write, child) =>
        this.reviewExitCandidate(write, child) !== null,
      adopted: (write, child) => {
        const candidate = this.reviewExitCandidate(write, child);
        if (!candidate) {
          throw new CheckpointStoreError(
            "operation-identity-conflict",
            "Review exit authority does not match its retained operation",
          );
        }
        this.current = structuredClone(candidate.parent);
        this.stateHandler?.(this.state);
      },
      finish: (operationId) => {
        if (this.reviewExit?.write.operationId !== operationId) return;
        this.operations.delete(operationId);
        this.reviewExit = null;
      },
    };
  }

  private childStore(kind: ChildKind): DailyCheckpointStore {
    return {
      ...this.store,
      commit: (write: CheckpointCommit) => this.commitChild(kind, write),
    };
  }

  private syntheticEnvelope(
    kind: ChildKind,
    state: LearnSessionCheckpointStateV1 | ReviewSessionCheckpointStateV1,
    parent = this.current,
  ): CheckpointEnvelope {
    const queueEmpty = kind === "review"
      ? (state as ReviewSessionCheckpointStateV1).engine.queue.length === 0
      : (state as LearnSessionCheckpointStateV1).engine.queue.length === 0;
    return {
      ...parent,
      status: queueEmpty ? "completed" : "active",
      state: {
        ...state,
        pending: null,
        transitionLog: dailyStateFrom(parent).transitionLog,
      },
    };
  }

  private dailyAfterChild(
    kind: ChildKind,
    child: LearnSessionCheckpointStateV1 | ReviewSessionCheckpointStateV1,
  ): DailySessionCheckpointStateV1 {
    const source = this.state;
    if (source.engine.segment !== kind) {
      throw new CheckpointStoreError("identity-conflict", "The session segment changed", this.current);
    }
    if (kind === "review") {
      const review = child as ReviewSessionCheckpointStateV1;
      if (review.engine.queue.length > 0) {
        return {
          ...source,
          engine: { ...source.engine, review: review.engine },
        };
      }
      const reviewSummary = { results: [...review.engine.results] };
      if (source.engine.learnPlan.members.length > 0) {
        return {
          ...source,
          engine: {
            ...source.engine,
            segment: "learn",
            reviewSummary,
            review: null,
            learn: structuredClone(this.learnTemplate),
          },
        };
      }
      return {
        ...source,
        engine: {
          ...source.engine,
          segment: "complete",
          reviewSummary,
          learnSummary: { graduated: 0, known: 0, total: 0 },
          review: null,
          learn: null,
        },
      };
    }
    const learn = child as LearnSessionCheckpointStateV1;
    if (learn.engine.queue.length > 0) {
      return {
        ...source,
        engine: { ...source.engine, learn: learn.engine },
      };
    }
    const known = learn.engine.retirements.filter(({ cause }) => cause === "known").length;
    const graduated = learn.engine.progressByTerm.filter(({ graduated: value }) => value).length;
    return {
      ...source,
      engine: {
        ...source.engine,
        segment: "complete",
        learnSummary: { graduated, known, total: source.engine.learnPlan.members.length },
        review: null,
        learn: null,
      },
    };
  }

  private async prepareChildWrite(
    kind: ChildKind,
    write: CheckpointCommit,
    child: LearnSessionCheckpointStateV1 | ReviewSessionCheckpointStateV1,
  ): Promise<CheckpointCommit> {
    const accountId = this.current.accountId;
    ownerFence(accountId);
    const source = this.state;
    const allMembers = [...source.engine.reviewPlan.members, ...source.engine.learnPlan.members];
    const scoped = await loadProjectionEvents(allMembers.map(m => m.nid));
    ownerFence(accountId);
    const currentProjection = createProgressProjectionLookup(scoped);
    const observed = await currentProjection.buildMemberBaselines(allMembers, this.current.language);
    ownerFence(accountId);
    for (const { nid } of allMembers) {
      if (
        observed[nid].progress.digest !== source.engine.baselines[nid].progress.digest ||
        observed[nid].eligibility.digest !== source.engine.baselines[nid].eligibility.digest
      ) {
        throw new CheckpointStoreError(
          "outside-progress",
          "Progress changed outside this session",
          this.current,
        );
      }
    }
    let nextState = this.dailyAfterChild(kind, child);
    const nextProjection = currentProjection.withEvents(write.events);
    nextState = {
      ...nextState,
      engine: {
        ...nextState.engine,
        baselines: await nextProjection.buildMemberBaselines(allMembers, this.current.language),
      },
    };
    ownerFence(accountId);
    const checkpoint: CheckpointEnvelope = {
      ...this.current,
      revision: write.checkpoint.revision,
      updatedAt: write.checkpoint.updatedAt,
      expiresAt: write.checkpoint.expiresAt,
      status: nextState.engine.segment === "complete" ? "completed" : "active",
      state: { ...nextState, pending: null, transitionLog: source.transitionLog },
    };
    return {
      checkpoint,
      expectedRevision: write.expectedRevision,
      operationId: write.operationId,
      events: write.events,
      fences: allMembers.map(({ nid }) => ({
        concept: nid,
        lang: this.current.language,
        expected: currentProjection(nid, this.current.language),
      })),
      enforceExpiry: true,
    };
  }

  private authoritativeChild(
    parent: CheckpointEnvelope,
    kind: ChildKind,
  ): LearnSessionCheckpointStateV1 | ReviewSessionCheckpointStateV1 | null {
    const active = childState(dailyStateFrom(parent));
    return active?.kind === kind ? active : null;
  }

  private reviewExitAuthority(
    write: CheckpointCommit,
    parent: CheckpointEnvelope,
  ): CheckpointEnvelope | null {
    try {
      if (!Number.isSafeInteger(parent.revision)) return null;
      const authoritative = this.authoritativeChild(parent, "review");
      if (!authoritative) return null;
      const child = this.syntheticEnvelope("review", authoritative, parent);
      return canAdoptReviewExitAuthority(write, child) ? child : null;
    } catch {
      return null;
    }
  }

  private async commitChild(
    kind: ChildKind,
    write: CheckpointCommit,
    markSubmitted?: () => void,
  ): Promise<CommitResult> {
    const proposed = write.checkpoint.state as LearnSessionCheckpointStateV1 | ReviewSessionCheckpointStateV1;
    const conversion = kind === "review" ? this.reviewExitFor(write) : null;
    if (markSubmitted && !conversion) {
      throw new CheckpointStoreError(
        "operation-identity-conflict",
        "Review exit operation changed before submission",
      );
    }
    if (conversion) conversion.candidate = null;
    const cached = this.operations.get(write.operationId);
    if (cached && canonicalJson(cached.child) !== canonicalJson(proposed)) {
      throw new CheckpointStoreError(
        "operation-identity-conflict",
        "Child operation changed before retry",
        this.current,
      );
    }
    const operation = cached ?? {
      write: await this.prepareChildWrite(kind, write, proposed),
      child: structuredClone(proposed),
    };
    if (!cached) {
      this.operations.set(write.operationId, operation);
      if (this.operations.size > 32) {
        const removable = [...this.operations.keys()].find(
          (operationId) => operationId !== this.reviewExit?.write.operationId,
        );
        if (removable !== undefined) this.operations.delete(removable);
      }
    }
    const parentWrite: CheckpointCommit = {
      ...operation.write,
      ...(write.retry ? { retry: true } : {}),
    };
    try {
      markSubmitted?.();
      const result = await this.store.commit(parentWrite);
      if (conversion) {
        const authoritative = this.reviewExitAuthority(write, result.current);
        if (
          !authoritative ||
          result.current.revision < write.checkpoint.revision
        ) {
          throw new CheckpointStoreError(
            "identity-conflict",
            "Review exit response lacks authoritative conversion evidence",
          );
        }
        this.current = structuredClone(result.current);
        this.stateHandler?.(this.state);
        return {
          replayed: result.replayed,
          current: authoritative,
        };
      }
      this.current = result.current;
      this.stateHandler?.(this.state);
      const authoritative = this.authoritativeChild(result.current, kind);
      if (authoritative) {
        return {
          replayed: result.replayed,
          current: this.syntheticEnvelope(kind, authoritative, result.current),
        };
      }
      if (result.current.revision === operation.write.checkpoint.revision) {
        return {
          replayed: result.replayed,
          current: this.syntheticEnvelope(kind, operation.child, result.current),
        };
      }
      throw new CheckpointStoreError(
        "identity-conflict",
        "The session segment advanced in another mounted runtime",
      );
    } catch (error) {
      if (error instanceof CheckpointStoreError && error.current) {
        if (conversion) {
          const mapped = this.reviewExitAuthority(write, error.current);
          if (mapped) {
            conversion.candidate = {
              parent: structuredClone(error.current),
              child: structuredClone(mapped),
            };
          }
          throw new CheckpointStoreError(
            error.code,
            error.message,
            mapped ?? undefined,
            error.budgetKind,
          );
        }
        let mapped: CheckpointEnvelope | undefined;
        try {
          dailyStateFrom(error.current);
          if (error.current.revision > this.current.revision) {
            this.current = error.current;
            this.stateHandler?.(this.state);
          }
          const authoritative = this.authoritativeChild(error.current, kind);
          if (authoritative) {
            mapped = this.syntheticEnvelope(kind, authoritative, error.current);
          }
        } catch {
          mapped = undefined;
        }
        throw new CheckpointStoreError(error.code, error.message, mapped, error.budgetKind);
      }
      throw error;
    }
  }
}