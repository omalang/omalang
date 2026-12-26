import type { CheckpointEnvelope } from "./checkpointIdentity";
import type { CheckpointCommit } from "./checkpointStore";
import {
  validateSessionCheckpointState,
  type ReviewSessionCheckpointStateV1,
} from "./sessionCheckpointState";

type ReviewExitWrite = Pick<CheckpointCommit, "checkpoint" | "events">;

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

interface ValidatedReviewEvidence {
  state: ReviewSessionCheckpointStateV1;
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateReviewEvidence(
  authority: CheckpointEnvelope,
): ValidatedReviewEvidence | null {
  const state = authority.state;
  if (!plainObject(state) || state.kind !== "review") return null;

  const engine = state.engine;
  if (!plainObject(engine) || !Array.isArray(engine.outcomes)) return null;

  const validation = validateSessionCheckpointState(
    state,
    {
      language: authority.language,
      lessonId: authority.lessonId,
      mode: "review",
      contentVersion: authority.contentVersion,
    },
  );

  if (validation.kind !== "valid" || validation.state.kind !== "review") {
    return null;
  }

  return { state: validation.state };
}

/**
 * Checks same-session Review identity and evidence for every distinct proposed
 * conversion concept. Submission status and revision comparisons belong to the
 * caller, including validation of a successful Daily store response.
 */
export function hasReviewExitConversionEvidence(
  write: ReviewExitWrite,
  authority: CheckpointEnvelope,
): boolean {
  if (
    IDENTITY_FIELDS.some(
      (field) => authority[field] !== write.checkpoint[field],
    )
  ) {
    return false;
  }

  if (write.events.length === 0) return false;

  const concepts = new Set<string>();
  for (const event of write.events) {
    if (
      event.type !== "review" ||
      typeof event.concept !== "string" ||
      event.concept.length === 0
    ) {
      return false;
    }
    concepts.add(event.concept);
  }

  const evidence = validateReviewEvidence(authority);
  if (evidence === null) return false;

  const memberIndices = new Map<string, number>();
  for (const [index, member] of evidence.state.plan.members.entries()) {
    if (memberIndices.has(member.nid)) return false;
    memberIndices.set(member.nid, index);
  }

  for (const concept of concepts) {
    const index = memberIndices.get(concept);
    if (index === undefined) return false;

    const outcome = evidence.state.engine.outcomes[index];
    if (
      !outcome ||
      outcome.misses < 1 ||
      outcome.failureRecorded !== true ||
      outcome.reviewRecorded !== true
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Evidence guard for ambiguous exit adoption. Per the M1 fold-in, the caller
 * must establish a strictly newer revision before adopting this authority.
 */
export const canAdoptReviewExitAuthority = hasReviewExitConversionEvidence;
