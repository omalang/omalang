import { canonicalJson, plainObject } from "./canonicalJson";
export { canonicalJson };
import { resetAppliesTo } from "@/lib/progressBoundary";
import type { LessonMember } from "./content";
import { courseCue, courseDef } from "./displayOverrides";
import type { AnyEvent, Rating } from "./events";
import type { ExerciseSnapshot } from "./exerciseCheckpoint";
import type { ExerciseTypeSelection } from "./exerciseTypes";
import type { GauntletStep, GauntletStepKind, TermProgress } from "./gauntlet";
import { SESSION_ORIGINS, type SessionOrigin } from "./sessionNavigation";
import type { ItemOutcomeState } from "./reviewOutcome";
import type {
  PracticeCounts,
  ReviewAppearance,
  ReviewAppearanceHistoryEntry,
} from "./reviewEngine";

export interface FrozenMemberRef {
  nid: string;
  fingerprint: string;
}

export interface ProjectionSummary {
  count: number;
  lastTs: string | null;
  lastId: string | null;
  digest: string;
}

export interface MemberBaseline {
  progress: ProjectionSummary;
  eligibility: ProjectionSummary;
}

export interface FrozenPlan {
  contentVersion: string;
  members: FrozenMemberRef[];
  immediateReviewNids: string[];
  exerciseTypes: ExerciseTypeSelection;
  typingEnabled: boolean;
  stepSequence: GauntletStepKind[];
  requestedCount: number | "all";
  roundUpAccepted: boolean;
  practice: boolean;
  origin: SessionOrigin;
  returnTo: string;
  pathwayId?: string;
}

export interface PendingTransition {
  operationId: string;
  intendedRevision: number;
  appearanceSeq: number;
  eventIds: string[];
  kind: "advance" | "continue" | "retire-known" | "retire-report" | "segment" | "complete";
  observedEventIds?: string[];
}

export interface TransitionReceipt {
  operationId: string;
  revision: number;
  appearanceSeq: number;
  eventIds: string[];
  writeSignature: string;
}

export type AppearancePhase =
  | { phase: "answering" }
  | { phase: "feedback-uncommitted" }
  | { phase: "feedback-committed"; operationId: string };

export interface RetirementRecord {
  memberIndex: number;
  cause: "known" | "report";
  eventId: string | null;
}

export interface LearnEngineState {
  queue: GauntletStep[];
  currentIndex: number;
  lastTermIndex: number | null;
  progressByTerm: TermProgress[];
  retirements: RetirementRecord[];
  appearanceSeq: number;
  exercise: ExerciseSnapshot | null;
  phase: AppearancePhase;
  baselines: Record<string, MemberBaseline>;
}

export interface LearnSessionCheckpointStateV1 {
  stateSchema: 1;
  kind: "learn";
  plan: FrozenPlan;
  engine: LearnEngineState;
  resetBaseline: string;
  pending: PendingTransition | null;
  transitionLog: TransitionReceipt[];
}

export interface AppearanceHistoryState {
  countsByNid: Record<string, PracticeCounts>;
  sessionLastThree: ReviewAppearanceHistoryEntry[];
  genderSeenNids: string[];
}

export interface ReviewEngineState {
  queue: number[];
  outcomes: ItemOutcomeState[];
  results: Rating[];
  retirements: RetirementRecord[];
  appearance: ReviewAppearance;
  appearanceSeq: number;
  exercise: ExerciseSnapshot | null;
  phase: AppearancePhase;
  history: AppearanceHistoryState;
  baselines: Record<string, MemberBaseline>;
}

export interface ReviewSessionCheckpointStateV1 {
  stateSchema: 1;
  kind: "review";
  plan: FrozenPlan;
  engine: ReviewEngineState;
  resetBaseline: string;
  pending: PendingTransition | null;
  transitionLog: TransitionReceipt[];
}

export interface DailyRequestState {
  reviewCount: 0 | 5 | 10 | 15 | 20 | 40 | "all";
  learnCount: 0 | 5 | 10 | 15 | 20;
  learnLessonId?: string;
  /** How many grammar points and sentences this Review asks for beside its words. */
  other?: { grammar: number; sentences: number };
}

export interface DailyEngineState {
  segment: "review" | "learn" | "complete";
  request: DailyRequestState;
  planRevision: number;
  reviewSummary: { results: Rating[] };
  learnSummary: { graduated: number; known: number; total: number } | null;
  review: ReviewEngineState | null;
  learn: LearnEngineState | null;
  reviewPlan: FrozenPlan;
  learnPlan: FrozenPlan;
  baselines: Record<string, MemberBaseline>;
}

export interface DailySessionCheckpointStateV1 {
  stateSchema: 1;
  kind: "daily";
  engine: DailyEngineState;
  resetBaseline: string;
  pending: PendingTransition | null;
  transitionLog: TransitionReceipt[];
}

export type SessionCheckpointStateV1 =
  | LearnSessionCheckpointStateV1
  | ReviewSessionCheckpointStateV1
  | DailySessionCheckpointStateV1;

export interface LearnMountContext {
  language: string;
  lessonId: string;
  mode: "learn";
  contentVersion?: string;
}

export interface ReviewMountContext {
  language: string;
  lessonId: string;
  mode: "review";
  contentVersion?: string;
}

export interface DailyMountContext {
  language: string;
  lessonId: string;
  mode: "daily";
  contentVersion?: string;
}

export type SessionMountContext = LearnMountContext | ReviewMountContext | DailyMountContext;

export type StateValidationResult =
  | { kind: "valid"; state: SessionCheckpointStateV1 }
  | { kind: "invalid"; reason: string };

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const STEP_KINDS = new Set<GauntletStepKind>(["flip_fwd", "flip_back", "mc_fwd", "mc_back", "typed"]);

function exactKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const allowed = new Set([...required, ...optional]);
  return required.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => allowed.has(key));
}

function text(value: unknown, max = 4096): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

function safeInteger(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function validProjection(value: unknown): value is ProjectionSummary {
  if (!plainObject(value) || !exactKeys(value, ["count", "lastTs", "lastId", "digest"])) return false;
  if (!safeInteger(value.count) || !HEX_64.test(String(value.digest))) return false;
  if (value.count === 0) return value.lastTs === null && value.lastId === null;
  return typeof value.lastTs === "string" && Number.isFinite(Date.parse(value.lastTs)) && typeof value.lastId === "string" && value.lastId.length > 0;
}

function validSnapshotShape(value: unknown): value is ExerciseSnapshot {
  if (!plainObject(value) || value.schema !== 1 || !text(value.nid, 512) || typeof value.kind !== "string") return false;
  switch (value.kind) {
    case "learn_flip":
      return exactKeys(value, ["schema", "kind", "nid", "forward", "revealed"]) &&
        typeof value.forward === "boolean" && typeof value.revealed === "boolean";
    case "review_flip":
      return exactKeys(value, ["schema", "kind", "nid", "forward", "flipped", "feedbackRating"]) &&
        typeof value.forward === "boolean" && typeof value.flipped === "boolean" &&
        (value.feedbackRating === null || (value.flipped && safeInteger(value.feedbackRating, 4) && value.feedbackRating >= 2));
    case "mc": {
      if (!exactKeys(value, ["schema", "kind", "nid", "forward", "options", "correctIndex", "picked", "result"]) ||
          typeof value.forward !== "boolean" || !Array.isArray(value.options) || value.options.length !== 4 ||
          !value.options.every((option) => typeof option === "string" && option.length <= 4096) ||
          new Set(value.options).size !== 4 || !safeInteger(value.correctIndex, 3) ||
          !(value.picked === null || safeInteger(value.picked, 3))) return false;
      if (value.result === null) return value.picked === null;
      return plainObject(value.result) && exactKeys(value.result, ["correct", "selectedOption", "responseMs"]) &&
        typeof value.result.correct === "boolean" && typeof value.result.selectedOption === "string" && value.result.selectedOption.length <= 4096 &&
        safeInteger(value.result.responseMs, 600_000) && value.picked !== null && value.result.selectedOption === value.options[value.picked] &&
        value.result.correct === (value.picked === value.correctIndex);
    }
    case "typed": {
      if (!exactKeys(value, ["schema", "kind", "nid", "caseInsensitive", "value", "hintUsed", "typedSubmissions", "result"]) ||
          typeof value.caseInsensitive !== "boolean" || typeof value.value !== "string" || value.value.length > 4096 ||
          typeof value.hintUsed !== "boolean" || !safeInteger(value.typedSubmissions, 1)) return false;
      return value.result === null || (plainObject(value.result) && exactKeys(value.result, ["correct", "hintUsed", "typedSubmissions", "responseMs"]) &&
        typeof value.result.correct === "boolean" && value.result.hintUsed === value.hintUsed &&
        value.result.typedSubmissions === value.typedSubmissions && safeInteger(value.result.responseMs, 600_000));
    }
    case "gender":
      return exactKeys(value, ["schema", "kind", "nid", "result"]) &&
        (value.result === null || (plainObject(value.result) && exactKeys(value.result, ["correct", "selectedOption", "responseMs"]) &&
          typeof value.result.correct === "boolean" && typeof value.result.selectedOption === "string" && value.result.selectedOption.length <= 4096 &&
          safeInteger(value.result.responseMs, 600_000)));
    default:
      return false;
  }
}

function snapshotHasFeedback(snapshot: ExerciseSnapshot): boolean {
  return (snapshot.kind === "mc" || snapshot.kind === "typed") && snapshot.result !== null;
}

function expectedSnapshotKind(kind: GauntletStepKind): ExerciseSnapshot["kind"] {
  return kind === "flip_fwd" || kind === "flip_back" ? "learn_flip" : kind === "typed" ? "typed" : "mc";
}

function invalid(reason: string): StateValidationResult {
  return { kind: "invalid", reason };
}

function validateLearnSessionCheckpointState(value: unknown, mount: LearnMountContext): StateValidationResult {
  if (!plainObject(value) || !exactKeys(value, ["stateSchema", "kind", "plan", "engine", "resetBaseline", "pending", "transitionLog"])) return invalid("unknown state fields");
  if (value.stateSchema !== 1 || value.kind !== "learn" || mount.mode !== "learn") return invalid("unsupported state schema");
  if (!plainObject(value.plan) || !exactKeys(value.plan, ["contentVersion", "members", "immediateReviewNids", "exerciseTypes", "typingEnabled", "stepSequence", "requestedCount", "roundUpAccepted", "practice", "origin", "returnTo"], ["pathwayId"])) return invalid("invalid frozen plan");
  const plan = value.plan;
  if (!text(plan.contentVersion, 512) || (mount.contentVersion !== undefined && plan.contentVersion !== mount.contentVersion) ||
      !Array.isArray(plan.members) || plan.members.length > 100_000 || !Array.isArray(plan.immediateReviewNids) ||
      typeof plan.typingEnabled !== "boolean" || typeof plan.roundUpAccepted !== "boolean" || typeof plan.practice !== "boolean" ||
      !SESSION_ORIGINS.has(plan.origin as SessionOrigin) || typeof plan.returnTo !== "string" || plan.returnTo.length > 2048 ||
      (plan.pathwayId !== undefined && !text(plan.pathwayId, 80))) return invalid("incompatible frozen plan");
  const exerciseTypes = plan.exerciseTypes;
  if (!plainObject(exerciseTypes) || !["flip", "mc", "typed"].every((key) => typeof exerciseTypes[key] === "boolean") ||
      !Object.values(exerciseTypes).some(Boolean)) return invalid("invalid exercise selection");
  if (!Array.isArray(plan.stepSequence) || plan.stepSequence.length < 4 || plan.stepSequence.length > 5 ||
      plan.stepSequence.some((kind) => !STEP_KINDS.has(kind as GauntletStepKind)) || new Set(plan.stepSequence).size !== plan.stepSequence.length ||
      plan.stepSequence.join(",") !== (plan.typingEnabled ? "flip_fwd,flip_back,mc_fwd,mc_back,typed" : "flip_fwd,flip_back,mc_fwd,mc_back")) return invalid("invalid Learn ladder");
  if (!(plan.requestedCount === "all" || safeInteger(plan.requestedCount))) return invalid("invalid requested count");
  const memberIds = new Set<string>();
  for (const member of plan.members) {
    if (!plainObject(member) || !exactKeys(member, ["nid", "fingerprint"]) || !text(member.nid, 512) || !HEX_64.test(String(member.fingerprint)) || memberIds.has(member.nid as string)) return invalid("invalid frozen member");
    memberIds.add(member.nid as string);
  }
  if (plan.immediateReviewNids.some((nid) => typeof nid !== "string" || !memberIds.has(nid))) return invalid("invalid immediate review member");

  if (!plainObject(value.engine) || !exactKeys(value.engine, ["queue", "currentIndex", "lastTermIndex", "progressByTerm", "retirements", "appearanceSeq", "exercise", "phase", "baselines"])) return invalid("invalid Learn engine");
  const engine = value.engine;
  if (!Array.isArray(engine.queue) || !Array.isArray(engine.progressByTerm) || engine.progressByTerm.length !== plan.members.length ||
      !Array.isArray(engine.retirements) || !safeInteger(engine.appearanceSeq) || !plainObject(engine.baselines)) return invalid("invalid Learn engine bounds");
  if (!(engine.currentIndex === -1 || safeInteger(engine.currentIndex, Math.max(0, engine.queue.length - 1))) ||
      (engine.queue.length === 0) !== (engine.currentIndex === -1) ||
      !(engine.lastTermIndex === null || safeInteger(engine.lastTermIndex, Math.max(0, plan.members.length - 1)))) return invalid("invalid currentIndex");

  const retired = new Set<number>();
  for (const item of engine.retirements) {
    if (!plainObject(item) || !safeInteger(item.memberIndex, Math.max(0, plan.members.length - 1)) || retired.has(item.memberIndex as number) ||
        (item.cause !== "known" && item.cause !== "report") || !(item.eventId === null || ULID.test(String(item.eventId)))) return invalid("invalid retirement");
    retired.add(item.memberIndex as number);
  }
  const live = new Set<number>();
  for (const item of engine.queue) {
    if (!plainObject(item) || !safeInteger(item.termIndex, Math.max(0, plan.members.length - 1)) || !STEP_KINDS.has(item.kind as GauntletStepKind) || live.has(item.termIndex as number) || retired.has(item.termIndex as number)) return invalid("invalid queue member");
    live.add(item.termIndex as number);
  }
  for (let index = 0; index < engine.progressByTerm.length; index++) {
    const progress = engine.progressByTerm[index];
    if (!plainObject(progress) || progress.termIndex !== index || !Array.isArray(progress.completed) || !safeInteger(progress.misses, 10_000) ||
        typeof progress.graduated !== "boolean" || typeof progress.knownSkipped !== "boolean") return invalid("invalid term progress");
    if (progress.completed.some((kind: unknown) => !STEP_KINDS.has(kind as GauntletStepKind)) ||
        progress.completed.join(",") !== plan.stepSequence.slice(0, progress.completed.length).join(",")) return invalid("non-prefix term progress");
    const inactive = progress.graduated || progress.knownSkipped || retired.has(index);
    if (inactive === live.has(index)) return invalid("queue/progress mismatch");
    if (progress.graduated && progress.completed.length !== plan.stepSequence.length) return invalid("premature graduation");
  }
  if (Object.keys(engine.baselines).length !== plan.members.length) return invalid("missing member baseline");
  for (const member of plan.members) {
    const baseline = engine.baselines[member.nid];
    if (!plainObject(baseline) || !exactKeys(baseline, ["progress", "eligibility"]) || !validProjection(baseline.progress) || !validProjection(baseline.eligibility)) return invalid("invalid member baseline");
  }
  if (!plainObject(engine.phase) || typeof engine.phase.phase !== "string") return invalid("invalid appearance phase");
  if (engine.exercise !== null) {
    if (engine.currentIndex < 0 || !validSnapshotShape(engine.exercise)) return invalid("orphan exercise");
    const step = engine.queue[engine.currentIndex];
    const member = plan.members[step.termIndex];
    if (engine.exercise.nid !== member.nid || engine.exercise.kind !== expectedSnapshotKind(step.kind) ||
        ((step.kind === "flip_fwd" || step.kind === "flip_back" || step.kind === "mc_fwd" || step.kind === "mc_back") && "forward" in engine.exercise && engine.exercise.forward !== (step.kind.endsWith("fwd")))) return invalid("exercise identity mismatch");
  }
  const feedback = engine.exercise !== null && snapshotHasFeedback(engine.exercise);
  if ((engine.phase.phase === "feedback-uncommitted") !== feedback || (engine.phase.phase !== "answering" && engine.phase.phase !== "feedback-uncommitted")) return invalid("invalid Learn feedback phase");
  if (typeof value.resetBaseline !== "string" || !Number.isFinite(Date.parse(value.resetBaseline))) return invalid("invalid reset baseline");
  if (value.pending !== null) return invalid("persisted pending transition is not resumable");
  if (!Array.isArray(value.transitionLog) || value.transitionLog.length > 32) return invalid("invalid transition log");
  for (const receipt of value.transitionLog) {
    if (!plainObject(receipt) || !exactKeys(receipt, ["operationId", "revision", "appearanceSeq", "eventIds", "writeSignature"]) ||
        !text(receipt.operationId, 128) || !safeInteger(receipt.revision) || !safeInteger(receipt.appearanceSeq) || !Array.isArray(receipt.eventIds) ||
        receipt.eventIds.some((id) => !ULID.test(String(id))) || !HEX_64.test(String(receipt.writeSignature))) return invalid("invalid transition receipt");
  }
  return { kind: "valid", state: structuredClone(value) as unknown as LearnSessionCheckpointStateV1 };
}

const REVIEW_MODES = new Set(["flip", "mc", "typed", "gender"]);
const HISTORY_ENTRIES = new Set<ReviewAppearanceHistoryEntry>([
  "flip_fwd", "flip_back", "mc_fwd", "mc_back", "typed", "gender",
]);
const COUNT_KEYS: (keyof PracticeCounts)[] = [
  "flip", "mc", "typed", "gender", "flipFwd", "flipBack", "mcFwd", "mcBack",
];

function validReceipt(value: unknown): value is TransitionReceipt {
  return plainObject(value) &&
    exactKeys(value, ["operationId", "revision", "appearanceSeq", "eventIds", "writeSignature"]) &&
    text(value.operationId, 128) && safeInteger(value.revision) &&
    safeInteger(value.appearanceSeq) && Array.isArray(value.eventIds) &&
    value.eventIds.every((id) => ULID.test(String(id))) &&
    HEX_64.test(String(value.writeSignature));
}

function validateReviewSessionCheckpointState(
  value: unknown,
  mount: ReviewMountContext,
): StateValidationResult {
  if (!plainObject(value) || !exactKeys(value, ["stateSchema", "kind", "plan", "engine", "resetBaseline", "pending", "transitionLog"])) return invalid("unknown state fields");
  if (value.stateSchema !== 1 || value.kind !== "review") return invalid("unsupported state schema");
  if (!plainObject(value.plan) || !exactKeys(value.plan, ["contentVersion", "members", "immediateReviewNids", "exerciseTypes", "typingEnabled", "stepSequence", "requestedCount", "roundUpAccepted", "practice", "origin", "returnTo"], ["pathwayId"])) return invalid("invalid frozen plan");
  const plan = value.plan;
  if (!text(plan.contentVersion, 512) || (mount.contentVersion !== undefined && plan.contentVersion !== mount.contentVersion) ||
      !Array.isArray(plan.members) || plan.members.length > 100_000 || !Array.isArray(plan.immediateReviewNids) ||
      typeof plan.typingEnabled !== "boolean" || typeof plan.roundUpAccepted !== "boolean" || typeof plan.practice !== "boolean" ||
      !SESSION_ORIGINS.has(plan.origin as SessionOrigin) || typeof plan.returnTo !== "string" || plan.returnTo.length > 2048 ||
      (plan.pathwayId !== undefined && !text(plan.pathwayId, 80)) || !Array.isArray(plan.stepSequence) || plan.stepSequence.length !== 0 ||
      !(plan.requestedCount === "all" || safeInteger(plan.requestedCount))) return invalid("incompatible frozen plan");
  const exerciseTypes = plan.exerciseTypes;
  if (!plainObject(exerciseTypes) || !exactKeys(exerciseTypes, ["flip", "mc", "typed"]) ||
      !["flip", "mc", "typed"].every((key) => typeof exerciseTypes[key] === "boolean") ||
      !Object.values(exerciseTypes).some(Boolean)) return invalid("invalid exercise selection");
  const memberIds = new Set<string>();
  for (const member of plan.members) {
    if (!plainObject(member) || !exactKeys(member, ["nid", "fingerprint"]) || !text(member.nid, 512) ||
        !HEX_64.test(String(member.fingerprint)) || memberIds.has(member.nid as string)) return invalid("invalid frozen member");
    memberIds.add(member.nid as string);
  }
  if (plan.immediateReviewNids.some((nid) => typeof nid !== "string" || !memberIds.has(nid))) return invalid("invalid immediate review member");
  if (!plainObject(value.engine) || !exactKeys(value.engine, ["queue", "outcomes", "results", "retirements", "appearance", "appearanceSeq", "exercise", "phase", "history", "baselines"])) return invalid("invalid Review engine");
  const engine = value.engine;
  if (!Array.isArray(engine.queue) || !Array.isArray(engine.outcomes) || engine.outcomes.length !== plan.members.length ||
      !Array.isArray(engine.results) || !Array.isArray(engine.retirements) || !safeInteger(engine.appearanceSeq) ||
      !plainObject(engine.appearance) || !exactKeys(engine.appearance, ["mode", "forward"]) ||
      !REVIEW_MODES.has(String(engine.appearance.mode)) || typeof engine.appearance.forward !== "boolean" ||
      ((engine.appearance.mode === "typed" || engine.appearance.mode === "gender") && engine.appearance.forward !== false) ||
      !plainObject(engine.history) || !plainObject(engine.baselines)) return invalid("invalid Review engine bounds");
  if (engine.results.some((rating) => !safeInteger(rating, 4) || rating < 1)) return invalid("invalid Review result");
  for (const outcome of engine.outcomes) {
    if (
      !plainObject(outcome) ||
      !exactKeys(outcome, ["misses", "failureRecorded"], ["reviewRecorded"]) ||
      !safeInteger(outcome.misses) ||
      typeof outcome.failureRecorded !== "boolean" ||
      (Object.hasOwn(outcome, "reviewRecorded") &&
        typeof outcome.reviewRecorded !== "boolean") ||
      (outcome.failureRecorded && outcome.misses === 0)
    ) return invalid("invalid Review outcome");
  }
  const live = new Set<number>();
  for (const index of engine.queue) {
    if (!safeInteger(index, Math.max(0, plan.members.length - 1)) || live.has(index as number)) return invalid("invalid Review queue");
    live.add(index as number);
  }
  const retired = new Set<number>();
  for (const item of engine.retirements) {
    if (!plainObject(item) || !exactKeys(item, ["memberIndex", "cause", "eventId"]) ||
        !safeInteger(item.memberIndex, Math.max(0, plan.members.length - 1)) || retired.has(item.memberIndex as number) || live.has(item.memberIndex as number) ||
        (item.cause !== "known" && item.cause !== "report") || !(item.eventId === null || ULID.test(String(item.eventId)))) return invalid("invalid retirement");
    retired.add(item.memberIndex as number);
  }
  if (engine.queue.length + engine.results.length + engine.retirements.length !== plan.members.length) return invalid("Review accounting mismatch");
  if (!exactKeys(engine.history, ["countsByNid", "sessionLastThree", "genderSeenNids"]) || !plainObject(engine.history.countsByNid) ||
      Object.keys(engine.history.countsByNid).length !== plan.members.length || !Array.isArray(engine.history.sessionLastThree) ||
      engine.history.sessionLastThree.length > 3 || engine.history.sessionLastThree.some((entry) => !HISTORY_ENTRIES.has(entry as ReviewAppearanceHistoryEntry)) ||
      !Array.isArray(engine.history.genderSeenNids) || new Set(engine.history.genderSeenNids).size !== engine.history.genderSeenNids.length ||
      engine.history.genderSeenNids.some((nid) => typeof nid !== "string" || !memberIds.has(nid))) return invalid("invalid appearance history");
  for (const member of plan.members) {
    const counts = engine.history.countsByNid[member.nid];
    if (!plainObject(counts) || !exactKeys(counts, COUNT_KEYS) || COUNT_KEYS.some((key) => !safeInteger(counts[key]))) return invalid("invalid appearance counts");
    const baseline = engine.baselines[member.nid];
    if (!plainObject(baseline) || !exactKeys(baseline, ["progress", "eligibility"]) || !validProjection(baseline.progress) || !validProjection(baseline.eligibility)) return invalid("invalid member baseline");
  }
  if (Object.keys(engine.baselines).length !== plan.members.length) return invalid("missing member baseline");
  if (!Array.isArray(value.transitionLog) || value.transitionLog.length > 32 || value.transitionLog.some((receipt) => !validReceipt(receipt))) return invalid("invalid transition log");
  if (value.pending !== null) return invalid("persisted pending transition is not resumable");
  if (typeof value.resetBaseline !== "string" || !Number.isFinite(Date.parse(value.resetBaseline))) return invalid("invalid reset baseline");
  if (!plainObject(engine.phase) || typeof engine.phase.phase !== "string") return invalid("invalid appearance phase");
  const currentIndex = engine.queue[0] as number | undefined;
  const currentMember = currentIndex === undefined ? null : plan.members[currentIndex];
  if (engine.exercise !== null) {
    if (!currentMember || !validSnapshotShape(engine.exercise) || engine.exercise.nid !== currentMember.nid) return invalid("exercise identity mismatch");
    const expectedKind = engine.appearance.mode === "flip" ? "review_flip" : engine.appearance.mode;
    if (engine.exercise.kind !== expectedKind ||
        ((engine.exercise.kind === "review_flip" || engine.exercise.kind === "mc") && engine.exercise.forward !== engine.appearance.forward)) return invalid("exercise identity mismatch");
  }
  const exercise = engine.exercise as ExerciseSnapshot | null;
  const uncommitted = exercise !== null && (exercise.kind === "mc" || exercise.kind === "typed" || exercise.kind === "gender") && exercise.result !== null;
  if (engine.phase.phase === "answering") {
    if (uncommitted || (exercise?.kind === "review_flip" && exercise.feedbackRating !== null)) return invalid("invalid Review feedback phase");
  } else if (engine.phase.phase === "feedback-uncommitted") {
    if (!uncommitted) return invalid("invalid Review feedback phase");
  } else if (engine.phase.phase === "feedback-committed") {
    if (!exactKeys(engine.phase, ["phase", "operationId"]) || exercise?.kind !== "review_flip" || exercise.feedbackRating === null) return invalid("invalid Review committed feedback");
    const operationId = engine.phase.operationId;
    if (typeof operationId !== "string") return invalid("invalid Review committed feedback");
    const receipt = (value.transitionLog as TransitionReceipt[]).find((candidate) => candidate.operationId === operationId);
    if (!receipt || receipt.appearanceSeq !== engine.appearanceSeq) return invalid("missing committed feedback receipt");
  } else return invalid("invalid Review feedback phase");
  if (engine.queue.length === 0 && engine.exercise !== null) return invalid("orphan exercise");
  return { kind: "valid", state: structuredClone(value) as unknown as ReviewSessionCheckpointStateV1 };
}

function validDailyPlan(
  value: unknown,
  kind: "learn" | "review",
  contentVersion?: string,
): value is FrozenPlan {
  if (!plainObject(value) || !exactKeys(value, ["contentVersion", "members", "immediateReviewNids", "exerciseTypes", "typingEnabled", "stepSequence", "requestedCount", "roundUpAccepted", "practice", "origin", "returnTo"], ["pathwayId"])) return false;
  if (!text(value.contentVersion, 512) || (contentVersion !== undefined && value.contentVersion !== contentVersion) ||
      !Array.isArray(value.members) || value.members.length > 100_000 || !Array.isArray(value.immediateReviewNids) ||
      typeof value.typingEnabled !== "boolean" || typeof value.roundUpAccepted !== "boolean" || value.practice !== false ||
      !SESSION_ORIGINS.has(value.origin as SessionOrigin) || typeof value.returnTo !== "string" || value.returnTo.length > 2048 ||
      (value.pathwayId !== undefined && !text(value.pathwayId, 80)) ||
      !(value.requestedCount === "all" || safeInteger(value.requestedCount))) return false;
  const exerciseTypes = value.exerciseTypes;
  if (!plainObject(exerciseTypes) || !exactKeys(exerciseTypes, ["flip", "mc", "typed"]) ||
      !["flip", "mc", "typed"].every((key) => typeof exerciseTypes[key] === "boolean") ||
      !Object.values(exerciseTypes).some(Boolean)) return false;
  const expectedSteps = value.typingEnabled
    ? "flip_fwd,flip_back,mc_fwd,mc_back,typed"
    : "flip_fwd,flip_back,mc_fwd,mc_back";
  if (!Array.isArray(value.stepSequence) || (kind === "review"
      ? value.stepSequence.length !== 0
      : value.stepSequence.join(",") !== expectedSteps)) return false;
  const nids = new Set<string>();
  for (const member of value.members) {
    if (!plainObject(member) || !exactKeys(member, ["nid", "fingerprint"]) || !text(member.nid, 512) ||
        !HEX_64.test(String(member.fingerprint)) || nids.has(member.nid as string)) return false;
    nids.add(member.nid as string);
  }
  return value.immediateReviewNids.every((nid) => typeof nid === "string" && nids.has(nid));
}

/** A Review's other kinds: both numbers, and no new words beside them. */
function validOther({ other, learnCount }: Record<string, unknown>): boolean {
  return other === undefined || (learnCount === 0 && plainObject(other) && exactKeys(other, ["grammar", "sentences"]) &&
    safeInteger(other.grammar, 99_999) && safeInteger(other.sentences, 99_999));
}

function validateDailySessionCheckpointState(
  value: unknown,
  mount: DailyMountContext,
): StateValidationResult {
  if (!plainObject(value) || !exactKeys(value, ["stateSchema", "kind", "engine", "resetBaseline", "pending", "transitionLog"]) ||
      value.stateSchema !== 1 || value.kind !== "daily") return invalid("unsupported state schema");
  if (!plainObject(value.engine) || !exactKeys(value.engine, ["segment", "request", "planRevision", "reviewSummary", "learnSummary", "review", "learn", "reviewPlan", "learnPlan", "baselines"])) return invalid("invalid engine");
  const engine = value.engine;
  if (!plainObject(engine.request) || !exactKeys(engine.request, ["reviewCount", "learnCount"], ["learnLessonId", "other"]) ||
      !["all", 0, 5, 10, 15, 20, 40].includes(engine.request.reviewCount as string | number) || ![0, 5, 10, 15, 20].includes(engine.request.learnCount as number) ||
      (engine.request.learnLessonId !== undefined && !text(engine.request.learnLessonId, 512)) || !validOther(engine.request) || !safeInteger(engine.planRevision)) return invalid("invalid request");
  if (!validDailyPlan(engine.reviewPlan, "review", mount.contentVersion) || !validDailyPlan(engine.learnPlan, "learn", mount.contentVersion)) return invalid("invalid frozen plan");
  const allNids = [...engine.reviewPlan.members, ...engine.learnPlan.members].map(({ nid }) => nid);
  if (new Set(allNids).size !== allNids.length) return invalid("duplicate member");  if (!plainObject(engine.baselines) || Object.keys(engine.baselines).length !== allNids.length) return invalid("invalid baselines");
  for (const nid of allNids) {
    const baseline = engine.baselines[nid];
    if (!plainObject(baseline) || !exactKeys(baseline, ["progress", "eligibility"]) ||
        !validProjection(baseline.progress) || !validProjection(baseline.eligibility)) return invalid("invalid baseline");
  }
  if (!plainObject(engine.reviewSummary) || !exactKeys(engine.reviewSummary, ["results"]) || !Array.isArray(engine.reviewSummary.results) ||
      engine.reviewSummary.results.some((rating) => !safeInteger(rating, 4) || rating < 1) || engine.reviewSummary.results.length > engine.reviewPlan.members.length) return invalid("invalid review summary");
  if (engine.learnSummary !== null && (!plainObject(engine.learnSummary) || !exactKeys(engine.learnSummary, ["graduated", "known", "total"]) ||
      !safeInteger(engine.learnSummary.graduated) || !safeInteger(engine.learnSummary.known) || !safeInteger(engine.learnSummary.total) ||
      engine.learnSummary.total !== engine.learnPlan.members.length || engine.learnSummary.graduated + engine.learnSummary.known > engine.learnSummary.total)) return invalid("invalid learn summary");
  if (typeof value.resetBaseline !== "string" || !Number.isFinite(Date.parse(value.resetBaseline)) || value.pending !== null ||
      !Array.isArray(value.transitionLog) || value.transitionLog.length > 32 || value.transitionLog.some((receipt) => !validReceipt(receipt))) return invalid("invalid checkpoint metadata");
  if (engine.segment === "review") {
    if (engine.review === null || engine.learn !== null || engine.learnSummary !== null || engine.reviewSummary.results.length !== 0) return invalid("invalid review segment");
    const child = validateReviewSessionCheckpointState({ stateSchema: 1, kind: "review", plan: engine.reviewPlan, engine: engine.review, resetBaseline: value.resetBaseline, pending: null, transitionLog: value.transitionLog }, { ...mount, mode: "review" });
    if (child.kind !== "valid") return invalid(child.reason);
  } else if (engine.segment === "learn") {
    if (engine.review !== null || engine.learn === null || engine.learnSummary !== null) return invalid("invalid learn segment");
    const child = validateLearnSessionCheckpointState({ stateSchema: 1, kind: "learn", plan: engine.learnPlan, engine: engine.learn, resetBaseline: value.resetBaseline, pending: null, transitionLog: value.transitionLog }, { ...mount, mode: "learn" });
    if (child.kind !== "valid") return invalid(child.reason);
  } else if (engine.segment === "complete") {
    if (engine.review !== null || engine.learn !== null || engine.learnSummary === null) return invalid("invalid completion");
  } else return invalid("invalid segment");
  const active = engine.segment === "review" ? engine.review : engine.segment === "learn" ? engine.learn : null;
  if (plainObject(active) && plainObject(active.baselines)) {
    for (const [nid, baseline] of Object.entries(active.baselines)) {
      if (canonicalJson(baseline) !== canonicalJson(engine.baselines[nid])) return invalid("child baseline mismatch");
    }
  }
  return { kind: "valid", state: structuredClone(value) as unknown as DailySessionCheckpointStateV1 };
}

export function validateSessionCheckpointState(
  value: unknown,
  mount: SessionMountContext,
): StateValidationResult {
  if (mount.mode === "learn") return validateLearnSessionCheckpointState(value, mount);
  if (mount.mode === "review") return validateReviewSessionCheckpointState(value, mount);
  return validateDailySessionCheckpointState(value, mount);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function fingerprintFrozenMember(member: LessonMember): Promise<string> {
  return sha256Hex(canonicalJson([
    member.nid,
    member.target,
    [...member.syns].sort(),
    member.en,
    // The course's def and prompt: an admin display override must not invalidate a saved lesson.
    courseDef(member) ?? null,
    courseCue(member) ?? null,
    member.pos,
    member.extras ?? null,
  ]));
}

export async function fingerprintFrozenPlan(
  plan: FrozenPlan,
  kind: "learn" | "review" = "learn",
): Promise<string> {
  return sha256Hex(canonicalJson({ kind, plan }));
}
export async function fingerprintDailyPlan(
  request: DailyRequestState,
  reviewPlan: FrozenPlan,
  learnPlan: FrozenPlan,
): Promise<string> {
  return sha256Hex(canonicalJson({ kind: "daily", request, reviewPlan, learnPlan }));
}

function eventLanguage(event: AnyEvent): string | null {
  return "lang" in event ? event.lang ?? "sv" : null;
}

function relevantProgress(event: AnyEvent, concept: string, language: string): boolean {
  if (event.type === "progress_reset") return resetAppliesTo(event, language);
  if (!("concept" in event) || event.concept !== concept || eventLanguage(event) !== language) return false;
  if (event.type === "review") return event.payload?.step !== true || event.payload.learning_step !== undefined;
  return event.type === "mark_known" || event.type === "mark_unknown";
}

function relevantEligibility(event: AnyEvent, concept: string, language: string): boolean {
  return "concept" in event && event.concept === concept && eventLanguage(event) === language &&
    (event.type === "report_error" || event.type === "report_retract");
}

function semanticEvent(event: AnyEvent): unknown {
  const { synced: _synced, quarantined: _quarantined, ...semantic } = event;
  return semantic;
}

export function canonicalProgressProjection(events: readonly AnyEvent[], concept: string, language: string): string {
  return createProgressProjectionLookup(events)(concept, language);
}

function compareEvents(a: AnyEvent, b: AnyEvent): number {
  return a.ts === b.ts ? a.id.localeCompare(b.id) : a.ts.localeCompare(b.ts);
}

// Event objects are immutable. Sync replaces a row rather than mutating it.
const semanticJsonCache = new WeakMap<AnyEvent, string>();

function semanticJson(event: AnyEvent): string {
  let json = semanticJsonCache.get(event);
  if (json === undefined) {
    json = canonicalJson(semanticEvent(event));
    semanticJsonCache.set(event, json);
  }
  return json;
}

function joinSemantic(events: readonly AnyEvent[]): string {
  return "[" + events.map(semanticJson).join(",") + "]";
}

async function summarizeOrdered(ordered: readonly AnyEvent[]): Promise<ProjectionSummary> {
  const last = ordered.at(-1);
  return {
    count: ordered.length,
    lastTs: last?.ts ?? null,
    lastId: last?.id ?? null,
    digest: await sha256Hex(joinSemantic(ordered)),
  };
}

interface ProjectionBuckets {
  progress: AnyEvent[];
  eligibility: AnyEvent[];
}

export interface ProgressProjectionLookup {
  withEvents(extra: readonly AnyEvent[]): ProgressProjectionLookup;
  (concept: string, language: string): string;
  buildMemberBaselines(
    members: readonly FrozenMemberRef[],
    language: string,
  ): Promise<Record<string, MemberBaseline>>;
}

function mergeOrdered(
  first: readonly AnyEvent[],
  second: readonly AnyEvent[],
): AnyEvent[] {
  const result: AnyEvent[] = [];
  let left = 0;
  let right = 0;
  while (left < first.length && right < second.length) {
    if (compareEvents(first[left], second[right]) <= 0) result.push(first[left++]);
    else result.push(second[right++]);
  }
  while (left < first.length) result.push(first[left++]);
  while (right < second.length) result.push(second[right++]);
  return result;
}

type ProjectionIndex = Map<string, Map<string, ProjectionBuckets>>;

function classify(events: readonly AnyEvent[]) {
  const resets: AnyEvent[] = [];
  const byLanguage = new Map<string, Map<string, ProjectionBuckets>>();
  for (const event of events) {
    if (event.type === "progress_reset") {
      resets.push(event);
      continue;
    }
    if (!("concept" in event)) continue;
    const concept = event.concept;
    const language = eventLanguage(event);
    if (language === null) continue;
    const isProgress = relevantProgress(event, concept, language);
    const isEligibility = relevantEligibility(event, concept, language);
    if (!isProgress && !isEligibility) continue;
    let concepts = byLanguage.get(language);
    if (!concepts) {
      concepts = new Map();
      byLanguage.set(language, concepts);
    }
    let bucket = concepts.get(concept);
    if (!bucket) {
      bucket = { progress: [], eligibility: [] };
      concepts.set(concept, bucket);
    }
    if (isProgress) bucket.progress.push(event);
    if (isEligibility) bucket.eligibility.push(event);
  }

  return { resets, byLanguage };
}

/** Index one immutable event snapshot once, then project any member without
 * rescanning the account-wide log. Returned summaries are always distinct
 * objects even when several members have no matching events. */
export function createProgressProjectionLookup(
  events: readonly AnyEvent[],
): ProgressProjectionLookup {
  const { resets, byLanguage } = classify(events);
  resets.sort(compareEvents);
  for (const concepts of byLanguage.values()) {
    for (const bucket of concepts.values()) {
      bucket.progress.sort(compareEvents);
      bucket.eligibility.sort(compareEvents);
    }
  }
  return lookupFrom(resets, byLanguage);
}

interface ProjectionCaches {
  projections: Map<string, string>;
  baselines: Map<string, MemberBaseline>;
}

function lookupFrom(
  resets: AnyEvent[],
  byLanguage: ProjectionIndex,
  inherited?: ProjectionCaches,
): ProgressProjectionLookup {
  const languageResets = (language: string) => resets.filter(event => event.type === "progress_reset" && resetAppliesTo(event, language));
  const projectionCache = inherited?.projections ?? new Map<string, string>();
  const baselineCache = inherited?.baselines ?? new Map<string, MemberBaseline>();
  const keyOf = (language: string, concept: string) => language + "\u0000" + concept;
  const lookup = ((concept: string, language: string): string => {
    const key = keyOf(language, concept);
    const cached = projectionCache.get(key);
    if (cached !== undefined) return cached;
    const bucket = byLanguage.get(language)?.get(concept);
    const memberEvents = mergeOrdered(
      bucket?.progress ?? [],
      bucket?.eligibility ?? [],
    );
    const selected = mergeOrdered(languageResets(language), memberEvents);
    const projection = joinSemantic(selected);
    projectionCache.set(key, projection);
    return projection;
  }) as ProgressProjectionLookup;

  lookup.buildMemberBaselines = async (members, language) => {
    const result: Record<string, MemberBaseline> = {};
    const concepts = byLanguage.get(language);
    const batchSize = 128;
    for (let offset = 0; offset < members.length; offset += batchSize) {
      const batch = members.slice(offset, offset + batchSize);
      const rows = await Promise.all(batch.map(async (member) => {
        const key = keyOf(language, member.nid);
        let baseline = baselineCache.get(key);
        if (!baseline) {
          const bucket = concepts?.get(member.nid);
          baseline = {
            progress: await summarizeOrdered(mergeOrdered(languageResets(language), bucket?.progress ?? [])),
            eligibility: await summarizeOrdered(bucket?.eligibility ?? []),
          };
          baselineCache.set(key, baseline);
        }
        return [member.nid, {
          progress: { ...baseline.progress },
          eligibility: { ...baseline.eligibility },
        }] as const;
      }));
      for (const [nid, baseline] of rows) result[nid] = baseline;
    }
    return result;
  };

  lookup.withEvents = (extra) => {
    if (!extra.length) return lookup;
    const added = classify([...extra].sort(compareEvents));
    const next = new Map(byLanguage);
    // A reset enters every projection. Otherwise only touched members change.
    const carry = added.resets.length ? undefined : {
      projections: new Map(projectionCache), baselines: new Map(baselineCache),
    };
    for (const [language, touched] of added.byLanguage) {
      const concepts = new Map(byLanguage.get(language));
      next.set(language, concepts);
      for (const [concept, bucket] of touched) {
        const old = concepts.get(concept);
        concepts.set(concept, {
          progress: mergeOrdered(old?.progress ?? [], bucket.progress),
          eligibility: mergeOrdered(old?.eligibility ?? [], bucket.eligibility),
        });
        const key = keyOf(language, concept);
        carry?.projections.delete(key);
        carry?.baselines.delete(key);
      }
    }
    return lookupFrom(added.resets.length ? mergeOrdered(resets, added.resets) : resets, next, carry);
  };
  return lookup;
}

export async function buildMemberBaselines(
  events: readonly AnyEvent[],
  members: readonly FrozenMemberRef[],
  language: string,
  projectionLookup = createProgressProjectionLookup(events),
): Promise<Record<string, MemberBaseline>> {
  return projectionLookup.buildMemberBaselines(members, language);
}
