import type { Backend } from "./backend";
import type { Reader } from "./incoming";
import { intake } from "./intake";
import { park, type OutboxScope } from "./outbox";
import {
  sendScope,
  type Caps,
  type PutItem,
  type ResultHandler,
  type SendReport,
} from "./outboxSend";
import type { Psp1Store } from "./store";

export type PushState = { backoff: boolean; error: string | null };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function isMalformedConflict(item: PutItem): boolean {
  const result = item.result as unknown;

  if (!isPlainRecord(result) || !hasOwn(result, "keeper")) {
    return true;
  }

  const keeper = result.keeper;
  const intakeResult = intake(keeper, {
    ch: item.rec.ch,
    ctx: item.rec.ctx,
  });

  if (!intakeResult.ok) {
    if (intakeResult.check === "I1" || intakeResult.check === "I2") {
      return false;
    }
  }

  if (!isPlainRecord(keeper)) {
    return true;
  }

  const sent = item.rec as unknown as Record<string, unknown>;
  for (const field of ["ch", "ctx", "device", "id"] as const) {
    if (!hasOwn(keeper, field) || keeper[field] !== sent[field]) {
      return true;
    }
  }

  return false;
}

export function makePushHandler(
  store: Psp1Store,
  reader: Reader,
  state: PushState,
): ResultHandler {
  return async (items, scope) => {
    for (const item of items) {
      if (item.result.outcome === "rejected") {
        await park(store, item.key, "server_rejected");
        continue;
      }

      if (item.result.outcome !== "conflict") {
        continue;
      }

      if (isMalformedConflict(item)) {
        state.backoff = true;
        state.error = "invalid conflict keeper";
        continue;
      }

      const result = item.result as unknown as Record<string, unknown>;
      await store.adoptKeeper(
        item.key,
        result.keeper,
        { ch: scope.ch, ctx: scope.ctx },
        reader,
      );
    }
  };
}

export async function pushScope(
  store: Psp1Store,
  backend: Backend,
  scope: OutboxScope,
  reader: Reader,
  opts: { nowMs: number; caps: Caps },
): Promise<SendReport & PushState> {
  const state: PushState = { backoff: false, error: null };

  const report = await sendScope(store, backend, scope, {
    nowMs: opts.nowMs,
    caps: opts.caps,
    onResults: makePushHandler(store, reader, state),
  });

  const backoff = state.backoff || report.status === "backoff";
  let error = state.error;
  if (
    error === null &&
    (report.status === "backoff" || report.status === "stopped")
  ) {
    error = report.error;
  }

  return { ...report, backoff, error };
}
