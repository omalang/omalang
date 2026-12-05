import type { CheckpointEnvelope } from "./checkpointIdentity";
import type { AnyEvent } from "./events";
import { exitMissTargets } from "./reviewExitMisses";
import {
  validateSessionCheckpointState,
  type MemberBaseline,
  type ReviewSessionCheckpointStateV1,
  type SessionCheckpointStateV1,
} from "./sessionCheckpointState";

export interface ReviewExitBatchInput {
  predecessor: CheckpointEnvelope | null | undefined;
  proposed: CheckpointEnvelope;
  events: readonly AnyEvent[];
  expectedReviewBaselines: Record<string, MemberBaseline>;
  expectedParentBaselines?: Record<string, MemberBaseline>;
}

const IDENTITY_FIELDS = [
  "schema",
  "id",
  "product",
  "accountId",
  "language",
  "lessonId",
  "mode",
  "contentVersion",
  "planFingerprint",
  "createdAt",
] as const;

const MUTABLE_ENVELOPE_FIELDS = new Set([
  "state",
  "revision",
  "updatedAt",
  "expiresAt",
]);

const EVENT_FIELDS = new Set([
  "id",
  "device",
  "ts",
  "type",
  "concept",
  "mode",
  "rating",
  "lang",
  "synced",
  "clock_offset_days",
]);

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Compare values without collapsing an absent property into undefined. */
function exactlyEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== "object" ||
    typeof right !== "object" ||
    Array.isArray(left) !== Array.isArray(right)
  ) {
    return false;
  }
  if (
    !Array.isArray(left) &&
    (!plainRecord(left) || !plainRecord(right))
  ) {
    return false;
  }

  const leftKeys = Reflect.ownKeys(left);
  const rightKeys = Reflect.ownKeys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        exactlyEqual(Reflect.get(left, key), Reflect.get(right, key))
    )
  );
}

function sameEnvelope(
  predecessor: Record<string, unknown>,
  proposed: Record<string, unknown>
): boolean {
  if (
    !IDENTITY_FIELDS.every(
      (key) =>
        Object.hasOwn(predecessor, key) &&
        Object.hasOwn(proposed, key) &&
        exactlyEqual(predecessor[key], proposed[key])
    )
  ) {
    return false;
  }

  const keys = Reflect.ownKeys(predecessor);
  return (
    keys.length === Reflect.ownKeys(proposed).length &&
    keys.every(
      (key) =>
        Object.hasOwn(proposed, key) &&
        ((typeof key === "string" && MUTABLE_ENVELOPE_FIELDS.has(key)) ||
          exactlyEqual(
            Reflect.get(predecessor, key),
            Reflect.get(proposed, key)
          ))
    )
  );
}

function activeReview(
  state: SessionCheckpointStateV1
): ReviewSessionCheckpointStateV1 | null {
  if (state.kind === "review") return state;
  if (
    state.kind !== "daily" ||
    state.engine.segment !== "review" ||
    state.engine.review === null
  ) {
    return null;
  }

  return {
    stateSchema: state.stateSchema,
    kind: "review",
    plan: state.engine.reviewPlan,
    engine: state.engine.review,
    resetBaseline: state.resetBaseline,
    pending: state.pending,
    transitionLog: state.transitionLog,
  };
}

function matchesExitEvent(
  event: unknown,
  concept: string,
  language: string
): boolean {
  if (
    !plainRecord(event) ||
    !Reflect.ownKeys(event).every(
      (key) => typeof key === "string" && EVENT_FIELDS.has(key)
    ) ||
    event.type !== "review" ||
    event.concept !== concept ||
    event.mode !== "typed" ||
    event.rating !== 1 ||
    event.lang !== language
  ) {
    return false;
  }

  if (Object.hasOwn(event, "clock_offset_days")) {
    return (
      typeof event.clock_offset_days === "number" &&
      Number.isFinite(event.clock_offset_days) &&
      event.clock_offset_days > 0
    );
  }

  return true;
}

/**
 * Authorizes only the exceptional batch size. The store must still apply its
 * normal envelope, event identity, device, timestamp and synced checks.
 */
export function isOversizedReviewExitConversion(
  input: ReviewExitBatchInput
): boolean {
  const {
    predecessor,
    proposed,
    events,
    expectedReviewBaselines,
    expectedParentBaselines,
  } = input;

  if (
    !plainRecord(predecessor) ||
    !plainRecord(proposed) ||
    !Array.isArray(events) ||
    events.length <= 8 ||
    predecessor.status !== "active" ||
    proposed.status !== "active" ||
    predecessor.mode === "learn" ||
    proposed.mode === "learn" ||
    typeof predecessor.revision !== "number" ||
    !Number.isSafeInteger(predecessor.revision) ||
    predecessor.revision < 0 ||
    typeof proposed.revision !== "number" ||
    !Number.isSafeInteger(proposed.revision) ||
    proposed.revision !== predecessor.revision + 1 ||
    typeof predecessor.language !== "string" ||
    !sameEnvelope(predecessor, proposed)
  ) {
    return false;
  }

  const beforeValidation = validateSessionCheckpointState(predecessor.state, {
    language: predecessor.language,
    lessonId: predecessor.lessonId,
    mode: predecessor.mode === "daily" ? "daily" : "review",
    contentVersion: predecessor.contentVersion,
  });
  if (beforeValidation.kind !== "valid") return false;

  const afterValidation = validateSessionCheckpointState(proposed.state, {
    language: proposed.language,
    lessonId: proposed.lessonId,
    mode: proposed.mode === "daily" ? "daily" : "review",
    contentVersion: proposed.contentVersion,
  });
  if (afterValidation.kind !== "valid") return false;

  const before = beforeValidation.state;
  const after = afterValidation.state;
  if (
    predecessor.mode !== before.kind ||
    proposed.mode !== after.kind ||
    before.kind !== after.kind
  ) {
    return false;
  }

  const review = activeReview(before);
  if (
    review === null ||
    activeReview(after) === null ||
    review.plan.practice ||
    (before.kind === "daily" && expectedParentBaselines === undefined)
  ) {
    return false;
  }

  const targets = exitMissTargets(review);
  if (
    targets.length !== events.length ||
    new Set(targets.map(({ nid }) => nid)).size !== targets.length
  ) {
    return false;
  }

  for (let position = 0; position < targets.length; position += 1) {
    if (
      !matchesExitEvent(
        events[position],
        targets[position].nid,
        predecessor.language
      )
    ) {
      return false;
    }
  }

  const targetIndices = new Set(targets.map(({ index }) => index));
  const expectedEngine = {
    ...review.engine,
    outcomes: review.engine.outcomes.map((outcome, index) =>
      targetIndices.has(index)
        ? { ...outcome, failureRecorded: true, reviewRecorded: true }
        : outcome
    ),
    baselines: expectedReviewBaselines,
  };

  if (before.kind === "review") {
    return exactlyEqual(proposed.state, {
      ...before,
      engine: expectedEngine,
    });
  }

  if (before.kind === "daily") {
    return exactlyEqual(proposed.state, {
      ...before,
      engine: {
        ...before.engine,
        review: expectedEngine,
        baselines: expectedParentBaselines,
      },
    });
  }

  return false;
}
