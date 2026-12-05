import type { DBSchema, IDBPDatabase } from "idb";
import type { AnyEvent } from "./events";
import {
  assessCheckpointCompatibility,
  checkpointKey,
  type CheckpointContext,
  type CheckpointEnvelope,
} from "./checkpointIdentity";
import {
  createProgressProjectionLookup,
  validateSessionCheckpointState,
  type MemberBaseline,
} from "./sessionCheckpointState";
import { isOversizedReviewExitConversion } from "./reviewExitBatch";

export type CheckpointSlotHeader = Omit<CheckpointEnvelope, "state">;

export interface StoredCheckpointRow {
  key: string;
  checkpoint: CheckpointEnvelope;
  operationId: string;
  signature: string;
  /** UTF-8 bytes of the final serialized row, including this fixed-point field. */
  bytes: number;
}

export interface CheckpointDatabase extends DBSchema {
  events: { key: string; value: AnyEvent; indexes: { "by-concept": string; "by-ts": string } };
  sessionCheckpoints: { key: string; value: StoredCheckpointRow };
}

export interface ProjectionFence {
  concept: string;
  lang: string;
  /** Canonical full semantic projection captured immediately before submit. */
  expected: string;
}

export interface CheckpointCommit {
  checkpoint: CheckpointEnvelope;
  expectedRevision: number | null;
  operationId: string;
  events: readonly AnyEvent[];
  fences?: readonly ProjectionFence[];
  /** Retry/reconciliation never authorizes a new operation after receipt loss. */
  retry?: boolean;
  /** Runtime writes opt into the real-clock mounted-expiry fence. */
  enforceExpiry?: boolean;
}

export interface SlotToken {
  operationId: string;
  signature: string;
}

export type SlotInspection =
  | { kind: "empty" }
  | { kind: "record"; envelope: CheckpointEnvelope; token: SlotToken }
  | { kind: "malformed"; token: SlotToken }
  | { kind: "foreign"; token: SlotToken };

export class CheckpointStoreError extends Error {
  constructor(
    public readonly code:
      | "invalid"
      | "revision-conflict"
      | "identity-conflict"
      | "operation-identity-conflict"
      | "unknown-commitment"
      | "outside-progress"
      | "expired"
      | "storage-budget",
    message: string,
    public readonly current?: CheckpointEnvelope,
    public readonly budgetKind?: "record" | "total",
  ) {
    super(message);
    this.name = "CheckpointStoreError";
  }
}

export interface CommitResult {
  replayed: boolean;
  current: CheckpointEnvelope;
}

// Owner-approved measured budgets. Preserve complete plans.
const MAX_CHECKPOINT_BYTES = 40 * 1024 * 1024;
const MAX_RETAINED_CHECKPOINT_BYTES = 80 * 1024 * 1024;
const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(value);
const sameOwner = (
  context: Pick<CheckpointContext, "product" | "accountId">,
  owner: { product: string; accountId: string },
) => context.product === owner.product && context.accountId === owner.accountId;
const utf8Bytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

async function sha256(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function operationRepresentation(write: CheckpointCommit): unknown {
  return {
    checkpoint: write.checkpoint,
    expectedRevision: write.expectedRevision,
    operationId: write.operationId,
    events: write.events,
    fences: write.fences ?? [],
  };
}

function rowWithExactBytes(
  row: Omit<StoredCheckpointRow, "bytes">,
): StoredCheckpointRow {
  let bytes = 0;
  for (;;) {
    const next = utf8Bytes({ ...row, bytes });
    if (next === bytes) return { ...row, bytes };
    bytes = next;
  }
}

/** Stored byte metadata is diagnostic only. Budget decisions measure the
 * actual structured-clone row and fail closed when malformed values cannot
 * be represented as JSON; negative/stale `bytes` fields never reduce use. */
function actualRowBytes(value: unknown, maxTotalBytes: number): number {
  try {
    const measured = utf8Bytes(value);
    return Number.isSafeInteger(measured) && measured >= 0
      ? measured
      : maxTotalBytes + 1;
  } catch {
    return maxTotalBytes + 1;
  }
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function appearanceSeq(checkpoint: CheckpointEnvelope): number {
  const state = object(checkpoint.state);
  const engine = object(state?.engine);
  const active = engine?.segment === "review"
    ? object(engine.review)
    : engine?.segment === "learn"
      ? object(engine.learn)
      : engine;
  return typeof active?.appearanceSeq === "number" &&
    Number.isSafeInteger(active.appearanceSeq)
    ? active.appearanceSeq
    : 0;
}

function receipts(checkpoint: CheckpointEnvelope): Record<string, unknown>[] {
  const state = object(checkpoint.state);
  return Array.isArray(state?.transitionLog)
    ? state.transitionLog.filter(
        (value): value is Record<string, unknown> =>
          value !== null && typeof value === "object" && !Array.isArray(value),
      )
    : [];
}

const PATTERN_SLOT_PREFIX = "guided-pattern:";

/** The slot mode of one Pattern played alone, "guided-pattern:<pointId>" (guidedCheckpointMode in guidedRuntime.ts writes it; the store cannot import that file). */
export function patternSlotMode(pointId: string): string {
  return PATTERN_SLOT_PREFIX + pointId;
}

/** True for the slot mode of one Pattern played alone. */
export function isPatternSlotMode(mode: unknown): mode is string {
  return typeof mode === "string" && mode.startsWith(PATTERN_SLOT_PREFIX);
}

/** A Guided lesson's slot has mode "guided"; one Pattern played alone has "guided-pattern:<pointId>" (guidedCheckpointMode). Both keep an outbox. */
export function guidedOutbox(checkpoint: CheckpointEnvelope): readonly unknown[] {
  if (checkpoint.mode !== "guided" && !isPatternSlotMode(checkpoint.mode)) return [];
  const outbox = object(checkpoint.state)?.outbox;
  return Array.isArray(outbox) ? outbox : [];
}

function liveReviewFeedbackOperationId(
  checkpoint: CheckpointEnvelope,
): string | null {
  const state = object(checkpoint.state);
  const engine = object(state?.engine);
  const review = state?.kind === "review"
    ? engine
    : state?.kind === "daily" && engine?.segment === "review"
      ? object(engine.review)
      : null;
  const phase = object(review?.phase);
  return phase?.phase === "feedback-committed" &&
    typeof phase.operationId === "string"
    ? phase.operationId
    : null;
}

function appendReceipt(
  checkpoint: CheckpointEnvelope,
  operationId: string,
  signature: string,
  eventIds: string[],
): CheckpointEnvelope {
  const state = object(checkpoint.state);
  if (!state || !Array.isArray(state.transitionLog)) return checkpoint;
  const oldLog = state.transitionLog;
  let retainedReceipts = oldLog.slice(-31);
  const liveOperationId = liveReviewFeedbackOperationId(checkpoint);
  if (
    liveOperationId !== null &&
    liveOperationId !== operationId &&
    !retainedReceipts.some(
      (value) => object(value)?.operationId === liveOperationId,
    )
  ) {
    const pinnedReceipt = oldLog.find(
      (value) => object(value)?.operationId === liveOperationId,
    );
    if (pinnedReceipt) {
      retainedReceipts = [pinnedReceipt, ...oldLog.slice(-30)];
    }
  }
  const receipt = {
    operationId,
    revision: checkpoint.revision,
    appearanceSeq: appearanceSeq(checkpoint),
    eventIds,
    writeSignature: signature,
  };
  return {
    ...checkpoint,
    state: { ...state, transitionLog: [...retainedReceipts, receipt] },
  };
}

function deepEqual(
  left: unknown,
  right: unknown,
  seen = new Map<object, object>(),
): boolean {
  if (Object.is(left, right)) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== "object" ||
    typeof right !== "object" ||
    left.constructor !== right.constructor
  ) {
    return false;
  }
  const mapped = seen.get(left);
  if (mapped) return mapped === right;
  seen.set(left, right);
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  if (left instanceof ArrayBuffer && right instanceof ArrayBuffer) {
    return deepEqual([...new Uint8Array(left)], [...new Uint8Array(right)], seen);
  }
  if (ArrayBuffer.isView(left) && ArrayBuffer.isView(right)) {
    return deepEqual(
      [...new Uint8Array(left.buffer, left.byteOffset, left.byteLength)],
      [...new Uint8Array(right.buffer, right.byteOffset, right.byteLength)],
      seen,
    );
  }
  if (left instanceof Map && right instanceof Map) {
    if (left.size !== right.size) return false;
    const a = [...left.entries()];
    const b = [...right.entries()];
    return a.every(
      ([key, value], index) =>
        deepEqual(key, b[index]?.[0], seen) &&
        deepEqual(value, b[index]?.[1], seen),
    );
  }
  if (left instanceof Set && right instanceof Set) {
    if (left.size !== right.size) return false;
    const values = [...right.values()];
    return [...left.values()].every((value, index) =>
      deepEqual(value, values[index], seen)
    );
  }
  const a = Reflect.ownKeys(left);
  const b = Reflect.ownKeys(right);
  return a.length === b.length &&
    a.every(
      (key, index) =>
        key === b[index] &&
        deepEqual(
          (left as Record<PropertyKey, unknown>)[key],
          (right as Record<PropertyKey, unknown>)[key],
          seen,
        ),
    );
}

/** Account-owned atomic event + checkpoint persistence. Expected operational
 * failures are typed so the route can retain the local answer and show
 * Retry/Exit without ever falling back to a bare scheduling-event append. */
export function createCheckpointStore(options: {
  database: () => Promise<IDBPDatabase<CheckpointDatabase>>;
  owner: () => { product: string; accountId: string };
  onEventsCommitted: () => void;
  maxRowBytes?: number;
  maxTotalBytes?: number;
}) {
  const maxRowBytes = options.maxRowBytes ?? MAX_CHECKPOINT_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_RETAINED_CHECKPOINT_BYTES;
  const unsafeTokens = new Map<string, unknown>();
  const rememberUnsafe = (value: unknown): SlotToken => {
    const signature = `opaque:${crypto.randomUUID()}`;
    unsafeTokens.set(signature, structuredClone(value));
    return { operationId: "malformed", signature };
  };
  const assertOwner = (
    context: Pick<CheckpointContext, "product" | "accountId">,
  ) => {
    if (!sameOwner(context, options.owner())) {
      throw new Error("Checkpoint owner changed");
    }
  };
  const validate = (
    checkpoint: CheckpointEnvelope,
    context: CheckpointContext,
  ) => {
    const result = assessCheckpointCompatibility(
      checkpoint,
      context,
      checkpoint.updatedAt,
    );
    if (
      result.kind === "invalid" ||
      result.kind === "missing" ||
      result.kind === "other-owner"
    ) {
      throw new CheckpointStoreError("invalid", "Invalid checkpoint");
    }
  };

  return {
    async inspectSlot(context: CheckpointContext): Promise<SlotInspection> {
      assertOwner(context);
      const db = await options.database();
      assertOwner(context);
      const raw = await db.get(
        "sessionCheckpoints",
        checkpointKey(context),
      ) as unknown;
      assertOwner(context);
      if (raw === undefined) return { kind: "empty" };
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        return { kind: "malformed", token: rememberUnsafe(raw) };
      }
      const row = raw as Partial<StoredCheckpointRow>;
      const storedToken = {
        operationId: typeof row.operationId === "string" ? row.operationId : "",
        signature: typeof row.signature === "string" ? row.signature : "",
      };
      const checkpoint = row.checkpoint;
      if (!checkpoint || typeof checkpoint !== "object") {
        return { kind: "malformed", token: rememberUnsafe(raw) };
      }
      const supplied = checkpoint as CheckpointEnvelope;
      const recordContext: CheckpointContext = {
        ...context,
        contentVersion:
          typeof supplied.contentVersion === "string"
            ? supplied.contentVersion
            : context.contentVersion,
        planFingerprint:
          typeof supplied.planFingerprint === "string"
            ? supplied.planFingerprint
            : context.planFingerprint,
      };
      const assessed = assessCheckpointCompatibility(
        supplied,
        recordContext,
        supplied.updatedAt,
      );
      if (assessed.kind === "other-owner") {
        return {
          kind: "foreign",
          token:
            storedToken.operationId && storedToken.signature
              ? storedToken
              : rememberUnsafe(raw),
        };
      }
      if (
        assessed.kind === "invalid" ||
        typeof row.operationId !== "string" ||
        typeof row.signature !== "string"
      ) {
        return { kind: "malformed", token: rememberUnsafe(raw) };
      }
      return {
        kind: "record",
        envelope: structuredClone(supplied),
        token: storedToken,
      };
    },

    async read(
      context: CheckpointContext,
    ): Promise<CheckpointEnvelope | undefined> {
      assertOwner(context);
      const db = await options.database();
      assertOwner(context);
      const stored = await db.get(
        "sessionCheckpoints",
        checkpointKey(context),
      );
      assertOwner(context);
      if (!stored) return undefined;
      validate(stored.checkpoint, context);
      return structuredClone(stored.checkpoint);
    },

    /**
     * Retire the slot the token names. A caller that offers the learner this
     * choice passes keepUnwritten: a slot that still holds unwritten records
     * (guidedOutbox) is then left as it is and the answer is slot-changed, with
     * the slot as it stands. The Guided runtime does not pass it: it retires a
     * stale slot and carries that slot's records into the one that replaces it.
     */
    async retireSlot(input: {
      context: CheckpointContext;
      token: SlotToken;
      disposition: "discarded";
      keepUnwritten?: boolean;
    }): Promise<
      { kind: "retired" } |
      { kind: "slot-changed"; current?: CheckpointEnvelope }
    > {
      assertOwner(input.context);
      const db = await options.database();
      assertOwner(input.context);
      const retirementOperationId = `retire:${crypto.randomUUID()}`;
      const retirementSignature = `retired:${crypto.randomUUID()}`;
      const tx = db.transaction("sessionCheckpoints", "readwrite");
      try {
        const key = checkpointKey(input.context);
        const previous = await tx.store.get(key) as StoredCheckpointRow | undefined;
        // The mounted account can change while IndexedDB yields. Never let a
        // stale recovery action delete or replace the newly active owner's row.
        assertOwner(input.context);
        const supplied = previous?.checkpoint;
        const assessed = supplied
          ? assessCheckpointCompatibility(
              supplied,
              {
                ...input.context,
                contentVersion: supplied.contentVersion,
                planFingerprint: supplied.planFingerprint,
              },
              supplied.updatedAt,
            )
          : { kind: "invalid" as const };
        const unsafeExpected = unsafeTokens.get(input.token.signature);
        const unsafeMatch =
          input.token.operationId === "malformed" &&
          unsafeTokens.has(input.token.signature) &&
          deepEqual(unsafeExpected, previous);
        if (input.token.operationId === "malformed") {
          unsafeTokens.delete(input.token.signature);
        }
        const storedMatch =
          input.token.operationId !== "malformed" &&
          previous?.operationId === input.token.operationId &&
          previous?.signature === input.token.signature;
        if (!previous || (!unsafeMatch && !storedMatch)) {
          await tx.done;
          const safeCurrent =
            assessed.kind !== "invalid" &&
            assessed.kind !== "other-owner" &&
            previous?.checkpoint
              ? { current: previous.checkpoint }
              : {};
          return {
            kind: "slot-changed",
            ...safeCurrent,
          };
        }
        if (
          input.keepUnwritten === true &&
          supplied &&
          assessed.kind !== "invalid" &&
          assessed.kind !== "other-owner" &&
          guidedOutbox(supplied).length > 0
        ) {
          await tx.done;
          return { kind: "slot-changed", current: supplied };
        }
        if (
          !supplied ||
          assessed.kind === "invalid" ||
          assessed.kind === "other-owner"
        ) {
          await tx.store.delete(key);
        } else {
          const checkpoint = {
            ...supplied,
            revision: supplied.revision + 1,
            status: "discarded" as const,
          };
          await tx.store.put(
            rowWithExactBytes({
              key,
              checkpoint,
              operationId: retirementOperationId,
              signature: retirementSignature,
            }),
          );
        }
        // A switch while the delete/put request was in flight aborts the
        // transaction, rolling that request back before it can commit.
        assertOwner(input.context);
        await tx.done;
        return { kind: "retired" };
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // A failed request may already have aborted.
        }
        await tx.done.catch(() => undefined);
        throw error;
      }
    },

    /** Enumerate only headers so recovery and Resume do not retain every engine. */
    async listSlotHeaders(context: Pick<CheckpointContext, "product" | "accountId"> & { language?: string }): Promise<CheckpointSlotHeader[]> {
      assertOwner(context);
      const db = await options.database();
      assertOwner(context);
      const tx = db.transaction("sessionCheckpoints", "readonly");
      const headers: CheckpointSlotHeader[] = [];
      try {
        let cursor = await tx.store.openCursor();
        while (cursor) {
          assertOwner(context);
          const row = cursor.value;
          const saved = row?.checkpoint;
          if (saved && typeof saved === "object") {
            const assessed = assessCheckpointCompatibility(saved, {
              ...context, language: context.language ?? saved.language, lessonId: saved.lessonId, mode: saved.mode,
              contentVersion: saved.contentVersion, planFingerprint: saved.planFingerprint,
            }, Date.now());
            if (assessed.kind === "compatible" && row.key === cursor.primaryKey && checkpointKey(saved) === cursor.primaryKey) {
              headers.push({schema:saved.schema,id:saved.id,product:saved.product,accountId:saved.accountId,
                language:saved.language,lessonId:saved.lessonId,mode:saved.mode,contentVersion:saved.contentVersion,
                planFingerprint:saved.planFingerprint,revision:saved.revision,createdAt:saved.createdAt,
                updatedAt:saved.updatedAt,expiresAt:saved.expiresAt,status:saved.status});
            }
          }
          cursor = await cursor.continue();
        }
        await tx.done;
        assertOwner(context);
        return headers;
      } catch (error) {
        try { tx.abort(); } catch { /* A completed transaction cannot be aborted. */ }
        await tx.done.catch(() => undefined);
        throw error;
      }
    },

    async listSlots(context: Pick<CheckpointContext, "product" | "accountId" | "language">): Promise<CheckpointEnvelope[]> {
      assertOwner(context);
      const db = await options.database();
      assertOwner(context);
      const rows = await db.getAll("sessionCheckpoints");
      assertOwner(context);
      const result: CheckpointEnvelope[] = [];
      for (const row of rows) {
        const checkpoint = row?.checkpoint;
        if (!checkpoint || typeof checkpoint !== "object") continue;
        const supplied = checkpoint as CheckpointEnvelope;
        const assessed = assessCheckpointCompatibility(
          supplied,
          {
            ...context,
            lessonId: supplied.lessonId,
            mode: supplied.mode,
            contentVersion: supplied.contentVersion,
            planFingerprint: supplied.planFingerprint,
          },
          Date.now(),
        );
        if (assessed.kind === "compatible") result.push(structuredClone(assessed.checkpoint));
      }
      return result;
    },
    async commit(input: CheckpointCommit): Promise<CommitResult> {
      const write = structuredClone(input);
      const checkpoint = write.checkpoint;
      assertOwner(checkpoint);
      validate(checkpoint, checkpoint);
      if (
        typeof write.operationId !== "string" ||
        write.operationId.length === 0 ||
        write.operationId.length > 128 ||
        (write.expectedRevision !== null &&
          (!Number.isSafeInteger(write.expectedRevision) ||
            write.expectedRevision < 0))
      ) {
        throw new CheckpointStoreError(
          "invalid",
          "Invalid checkpoint operation",
        );
      }
      const oversized = write.events.length > 8;
      for (const event of write.events) {
        if (!("lang" in event) || event.lang !== checkpoint.language) {
          throw new CheckpointStoreError(
            "invalid",
            "Checkpoint event language mismatch",
          );
        }
        if (
          // mark_unknown: an in-session Undo of "Already knew".
          !["review", "mark_known", "mark_unknown", "report_error"].includes(event.type) ||
          !validId(event.id) ||
          !validId(event.device) ||
          !Number.isFinite(Date.parse(event.ts)) ||
          event.synced !== false
        ) {
          throw new CheckpointStoreError(
            "invalid",
            "Invalid checkpoint event",
          );
        }
      }
      const signature = await sha256(operationRepresentation(write));
      const storedCheckpoint = appendReceipt(
        checkpoint,
        write.operationId,
        signature,
        write.events.map((event) => event.id),
      );
      const key = checkpointKey(checkpoint);
      const row = rowWithExactBytes({
        key,
        checkpoint: storedCheckpoint,
        operationId: write.operationId,
        signature,
      });
      if (row.bytes > maxRowBytes) {
        throw new CheckpointStoreError(
          "storage-budget",
          "This session is too large to save. Discarding another session will not help.",
          undefined,
          "record",
        );
      }
      assertOwner(checkpoint);
      const db = await options.database();
      assertOwner(checkpoint);
      let oversizedPreflight: {
        projections: Map<string, string>;
        expectedReviewBaselines: Record<string, MemberBaseline>;
        expectedParentBaselines?: Record<string, MemberBaseline>;
      } | undefined;
      if (
        oversized &&
        (checkpoint.mode === "review" || checkpoint.mode === "daily")
      ) {
        const validated = validateSessionCheckpointState(checkpoint.state, {
          language: checkpoint.language,
          lessonId: checkpoint.lessonId,
          mode: checkpoint.mode,
          contentVersion: checkpoint.contentVersion,
        });
        if (validated.kind === "valid") {
          const state = validated.state;
          const reviewPlan = state.kind === "review"
            ? state.plan
            : state.kind === "daily" && state.engine.segment === "review"
              ? state.engine.reviewPlan
              : null;
          if (reviewPlan) {
            const members = state.kind === "daily"
              ? [
                  ...state.engine.reviewPlan.members,
                  ...state.engine.learnPlan.members,
                ]
              : reviewPlan.members;
            const snapshot = await db.getAll("events");
            assertOwner(checkpoint);
            const projection = createProgressProjectionLookup(snapshot);
            // Digest calculation must finish before the write transaction opens.
            const expectedBaselines = await createProgressProjectionLookup([
              ...snapshot,
              ...write.events,
            ]).buildMemberBaselines(members, checkpoint.language);
            oversizedPreflight = {
              projections: new Map(members.map(({ nid }) => [
                nid,
                projection(nid, checkpoint.language),
              ] as const)),
              expectedReviewBaselines: Object.fromEntries(
                reviewPlan.members.map(({ nid }) => [
                  nid,
                  expectedBaselines[nid],
                ] as const),
              ),
              ...(state.kind === "daily"
                ? { expectedParentBaselines: expectedBaselines }
                : {}),
            };
          }
        }
      }
      assertOwner(checkpoint);
      const tx = db.transaction(
        ["events", "sessionCheckpoints"],
        "readwrite",
      );
      const checkpoints = tx.objectStore("sessionCheckpoints");
      try {
        const previous = await checkpoints.get(key);
        assertOwner(checkpoint);
        if (previous?.operationId === write.operationId) {
          if (previous.signature !== signature) {
            throw new CheckpointStoreError(
              "operation-identity-conflict",
              "Checkpoint operation conflict",
              previous.checkpoint,
            );
          }
          await tx.done;
          return {
            replayed: true,
            current: structuredClone(previous.checkpoint),
          };
        }
        if (previous) {
          const priorReceipt = receipts(previous.checkpoint).find(
            (receipt) => receipt.operationId === write.operationId,
          );
          if (priorReceipt) {
            if (priorReceipt.writeSignature !== signature) {
              throw new CheckpointStoreError(
                "operation-identity-conflict",
                "Checkpoint operation conflict",
                previous.checkpoint,
              );
            }
            await tx.done;
            return {
              replayed: true,
              current: structuredClone(previous.checkpoint),
            };
          }
          if (
            write.retry &&
            write.expectedRevision !== previous.checkpoint.revision
          ) {
            throw new CheckpointStoreError(
              "unknown-commitment",
              "The original checkpoint commitment is no longer retained",
              previous.checkpoint,
            );
          }
          validate(previous.checkpoint, checkpoint);
          const restarting = checkpoint.id !== previous.checkpoint.id;
          const retiringPredecessor =
            restarting &&
            previous.checkpoint.status !== "active" &&
            write.expectedRevision === null;
          if (
            !retiringPredecessor &&
            write.expectedRevision !== previous.checkpoint.revision
          ) {
            throw new CheckpointStoreError(
              "revision-conflict",
              "Checkpoint revision conflict",
              previous.checkpoint,
            );
          }
          if (restarting) {
            if (
              previous.checkpoint.status === "active" ||
              checkpoint.revision !== 0
            ) {
              throw new CheckpointStoreError(
                "identity-conflict",
                "Checkpoint restart conflict",
                previous.checkpoint,
              );
            }
            const outbox = guidedOutbox(previous.checkpoint);
            if (outbox.length && !deepEqual(outbox, guidedOutbox(checkpoint))) {
              throw new CheckpointStoreError("revision-conflict", "Checkpoint revision conflict", previous.checkpoint);
            }
          } else {
            if (previous.checkpoint.status !== "active") {
              throw new CheckpointStoreError(
                "identity-conflict",
                "Checkpoint is retired",
                previous.checkpoint,
              );
            }
            if (
              checkpoint.revision !== previous.checkpoint.revision + 1 ||
              checkpoint.contentVersion !==
                previous.checkpoint.contentVersion ||
              checkpoint.planFingerprint !==
                previous.checkpoint.planFingerprint
            ) {
              throw new CheckpointStoreError(
                "identity-conflict",
                "Checkpoint identity conflict",
                previous.checkpoint,
              );
            }
          }
        } else if (write.retry) {
          throw new CheckpointStoreError(
            "unknown-commitment",
            "The checkpoint slot no longer contains the original commitment",
          );
        } else if (
          write.expectedRevision !== null ||
          checkpoint.revision !== 0
        ) {
          throw new CheckpointStoreError(
            "revision-conflict",
            "Checkpoint creation conflict",
          );
        }

        const expiryCheckpoint =
          previous?.checkpoint.id === checkpoint.id
            ? previous.checkpoint
            : checkpoint;
        if (
          write.enforceExpiry &&
          Date.now() >= expiryCheckpoint.expiresAt
        ) {
          throw new CheckpointStoreError(
            "expired",
            "Checkpoint expired before this write",
            expiryCheckpoint,
          );
        }
        if (oversized || write.fences?.length) {
          const all = await tx.objectStore("events").getAll();
          assertOwner(checkpoint);
          const projection = createProgressProjectionLookup(all);
          // Replay checks above must precede validation against changed outcomes.
          if (oversized) {
            if (!previous || !oversizedPreflight) {
              throw new CheckpointStoreError(
                "invalid",
                "Too many checkpoint events",
                previous?.checkpoint,
              );
            }
            for (const [concept, expected] of oversizedPreflight.projections) {
              if (projection(concept, checkpoint.language) !== expected) {
                throw new CheckpointStoreError(
                  "outside-progress",
                  "Progress changed outside this session",
                  previous.checkpoint,
                );
              }
            }
            if (!isOversizedReviewExitConversion({
              predecessor: previous.checkpoint,
              proposed: checkpoint,
              events: write.events,
              expectedReviewBaselines:
                oversizedPreflight.expectedReviewBaselines,
              expectedParentBaselines:
                oversizedPreflight.expectedParentBaselines,
            })) {
              throw new CheckpointStoreError(
                "invalid",
                "Too many checkpoint events",
                previous.checkpoint,
              );
            }
          }
          for (const fence of write.fences ?? []) {
            if (projection(fence.concept, fence.lang) !== fence.expected) {
              throw new CheckpointStoreError(
                "outside-progress",
                "Progress changed outside this session",
                previous?.checkpoint,
              );
            }
          }
        }
        // Retain only byte counts and retirement headers, not all sibling engines.
        const siblings: {key:string;bytes:number;updatedAt:number;prunable:boolean}[] = [];
        const now = Date.now();
        let cursor = await checkpoints.openCursor();
        while (cursor) {
          assertOwner(checkpoint);
          const value = cursor.value;
          const key = cursor.primaryKey;
          if (key !== row.key) {
            const saved = value?.checkpoint;
            let prunable = false;
            if (saved && typeof saved === "object" && saved.product === checkpoint.product && saved.accountId === checkpoint.accountId) {
              const assessment = assessCheckpointCompatibility(saved, saved, now);
              prunable = (assessment.kind === "retired" || assessment.kind === "expired") &&
                value.key === key && checkpointKey(saved) === key && guidedOutbox(saved).length === 0;
            }
            siblings.push({key,bytes:actualRowBytes(value,maxTotalBytes),updatedAt:prunable?saved.updatedAt:0,prunable});
          }
          cursor = await cursor.continue();
        }
        const pruned = new Set<string>();
        const fitsBudget = () => {
          let total = actualRowBytes(row, maxTotalBytes);
          for (const value of siblings) {
            if (pruned.has(value.key)) continue;
            if (total > maxTotalBytes || value.bytes > maxTotalBytes - total) return false;
            total += value.bytes;
          }
          return total <= maxTotalBytes;
        };
        if (!fitsBudget()) {
          const candidates = siblings.filter(value => value.prunable).sort((left,right) =>
            left.updatedAt - right.updatedAt || left.key.localeCompare(right.key));
          for (const candidate of candidates) {
            pruned.add(candidate.key);
            if (fitsBudget()) break;
          }
          if (!fitsBudget()) {
            throw new CheckpointStoreError("storage-budget", "There is not enough room to save this session.", previous?.checkpoint, "total");
          }
        }
        // Deletions share the event/checkpoint transaction. Any later failure
        // rolls them back; active, malformed and foreign siblings survive.
        for (const key of pruned) await checkpoints.delete(key);
        for (const event of write.events) {
          await tx.objectStore("events").add(event);
        }
        await checkpoints.put(row);
        await tx.done;
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // A failed request may already have aborted.
        }
        await tx.done.catch(() => undefined);
        throw error;
      }
      if (write.events.length) options.onEventsCommitted();
      return {
        replayed: false,
        current: structuredClone(storedCheckpoint),
      };
    },
  };
}
