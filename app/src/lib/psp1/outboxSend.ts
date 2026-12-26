import type { Envelope } from "./envelope";
import type {
  Backend,
  ErrorBody,
  PutResponse,
  PutResult,
} from "./backend";
import {
  pendingEntries,
  park,
  preflightPending,
  remove,
  type OutboxScope,
} from "./outbox";
import type { Psp1Store, TupleKey } from "./store";
import { CAPS, requestBytes } from "./serverChecks";

export type Caps = { maxRecords: number; maxRequestBytes: number };

export function capsFor(ch: "events" | "texts"): Caps {
  const caps = CAPS[ch];
  return { maxRecords: caps.records, maxRequestBytes: caps.requestBytes };
}

export function buildPutRequest(
  scope: OutboxScope,
  recs: readonly Envelope[],
): string {
  return JSON.stringify({
    pv: 1,
    ch: scope.ch,
    ctx: scope.ctx,
    device: scope.device,
    records: recs,
  });
}

export type PutItem = { key: TupleKey; rec: Envelope; result: PutResult };

export type ResultHandler = (
  items: PutItem[],
  scope: OutboxScope,
) => Promise<void>;

export type SendReport = {
  status: "done" | "backoff" | "stopped";
  error: string | null;
  requests: number;
  acked: TupleKey[];
  parked: {
    key: TupleKey;
    cls: "server_rejected" | "local_invalid";
    reason: string;
  }[];
  unhandled: PutItem[];
};

type PendingRec = { key: TupleKey; rec: Envelope; order: number };
type SendStatus = "done" | "backoff" | "stopped";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPutResponse(value: unknown): value is PutResponse {
  return isObject(value) && Array.isArray(value.results);
}

function isErrorBody(value: unknown): value is ErrorBody {
  return isObject(value) && typeof value.error === "string";
}

function isPutOutcome(value: unknown): boolean {
  return (
    value === "accepted" ||
    value === "duplicate" ||
    value === "conflict" ||
    value === "rejected"
  );
}

function validResults(resp: PutResponse, count: number): boolean {
  if (resp.results.length !== count) {
    return false;
  }

  for (let i = 0; i < resp.results.length; i += 1) {
    const result = resp.results[i];
    if (
      !isObject(result) ||
      result.index !== i ||
      !isPutOutcome(result.outcome)
    ) {
      return false;
    }
  }

  return true;
}

async function buildBatches(
  store: Psp1Store,
  scope: OutboxScope,
  pending: PendingRec[],
  caps: Caps,
  report: SendReport,
): Promise<PendingRec[][]> {
  const batches: PendingRec[][] = [];
  let current: PendingRec[] = [];

  const flush = (): void => {
    if (current.length > 0) {
      batches.push(current);
      current = [];
    }
  };

  const parkTooLarge = async (item: PendingRec): Promise<void> => {
    const parked = await park(store, item.key, "local_invalid");
    if (parked) {
      report.parked.push({
        key: item.key,
        cls: "local_invalid",
        reason: "request too large",
      });
    }
  };

  for (const item of pending) {
    if (current.length === 0) {
      const single = buildPutRequest(scope, [item.rec]);
      if (requestBytes(single) > caps.maxRequestBytes) {
        await parkTooLarge(item);
        continue;
      }
      current.push(item);
      continue;
    }

    if (current.length >= caps.maxRecords) {
      flush();
      const single = buildPutRequest(scope, [item.rec]);
      if (requestBytes(single) > caps.maxRequestBytes) {
        await parkTooLarge(item);
        continue;
      }
      current.push(item);
      continue;
    }

    const candidate = [...current, item];
    const text = buildPutRequest(
      scope,
      candidate.map((entry) => entry.rec),
    );

    if (requestBytes(text) <= caps.maxRequestBytes) {
      current.push(item);
    } else {
      flush();
      const single = buildPutRequest(scope, [item.rec]);
      if (requestBytes(single) > caps.maxRequestBytes) {
        await parkTooLarge(item);
        continue;
      }
      current.push(item);
    }
  }

  flush();
  return batches;
}

export async function sendScope(
  store: Psp1Store,
  backend: Backend,
  scope: OutboxScope,
  opts: { nowMs: number; caps: Caps; onResults?: ResultHandler },
): Promise<SendReport> {
  const report: SendReport = {
    status: "done",
    error: null,
    requests: 0,
    acked: [],
    parked: [],
    unhandled: [],
  };

  const preflightParks = await preflightPending(store, opts.nowMs);
  for (const item of preflightParks) {
    report.parked.push({
      key: item.key,
      cls: "local_invalid",
      reason: item.reason,
    });
  }

  const pending = await pendingEntries(store, scope);
  const batches = await buildBatches(store, scope, pending, opts.caps, report);

  const setBackoff = (error: string): SendStatus => {
    report.status = "backoff";
    report.error = error;
    return "backoff";
  };

  const setStopped = (error: string): SendStatus => {
    report.status = "stopped";
    report.error = error;
    return "stopped";
  };

  const sendBatch = async (batch: PendingRec[]): Promise<SendStatus> => {
    if (batch.length === 0) {
      return "done";
    }

    const text = buildPutRequest(
      scope,
      batch.map((entry) => entry.rec),
    );
    report.requests += 1;

    let response: PutResponse | ErrorBody;
    try {
      response = await backend.put(text);
    } catch {
      return setBackoff("network");
    }

    if (isPutResponse(response)) {
      if (!validResults(response, batch.length)) {
        return setBackoff("server_error");
      }

      const ackedKeys: TupleKey[] = [];
      const resultItems: PutItem[] = [];

      for (let i = 0; i < batch.length; i += 1) {
        const entry = batch[i]!;
        const result = response.results[i]!;

        if (result.outcome === "accepted" || result.outcome === "duplicate") {
          ackedKeys.push(entry.key);
        } else {
          resultItems.push({
            key: entry.key,
            rec: entry.rec,
            result,
          });
        }
      }

      if (ackedKeys.length > 0) {
        await remove(store, ackedKeys);
        report.acked.push(...ackedKeys);
      }

      if (resultItems.length > 0) {
        if (opts.onResults !== undefined) {
          await opts.onResults(resultItems, scope);
        } else {
          report.unhandled.push(...resultItems);
        }
      }

      return "done";
    }

    if (!isErrorBody(response)) {
      return setBackoff("server_error");
    }

    const code = response.error;
    const detail =
      typeof response.detail === "string" ? response.detail : "";

    if (code === "bad_request") {
      const match = /^event ([0-9]+):/.exec(detail);
      if (match !== null) {
        const index = Number(match[1]);
        if (
          Number.isSafeInteger(index) &&
          index >= 0 &&
          index < batch.length
        ) {
          const parkedItem = batch[index]!;
          const parked = await park(
            store,
            parkedItem.key,
            "server_rejected",
          );
          if (parked) {
            report.parked.push({
              key: parkedItem.key,
              cls: "server_rejected",
              reason: detail,
            });
          }

          const rest = batch.filter((_, i) => i !== index);
          return sendBatch(rest);
        }
      }

      return setStopped(detail === "" ? "bad_request" : detail);
    }

    if (code === "unsupported_pv") {
      return setStopped("backend does not speak PSP1 v1");
    }

    if (code === "too_large" || code === "too_many_records") {
      if (batch.length === 1) {
        if (code === "too_large") {
          const item = batch[0]!;
          const parked = await park(store, item.key, "local_invalid");
          if (parked) {
            report.parked.push({
              key: item.key,
              cls: "local_invalid",
              reason: "request too large",
            });
          }
          return "done";
        }
        return setBackoff("server_error");
      }

      const mid = Math.floor(batch.length / 2);
      const first = batch.slice(0, mid);
      const second = batch.slice(mid);

      const firstStatus = await sendBatch(first);
      if (firstStatus !== "done") {
        return firstStatus;
      }

      return sendBatch(second);
    }

    if (code === "unauthenticated" || code === "forbidden") {
      return setStopped(code);
    }

    if (code === "rate_limited" || code === "server_error") {
      return setBackoff(code);
    }

    return setBackoff(code);
  };

  for (const batch of batches) {
    const status = await sendBatch(batch);
    if (status !== "done") {
      break;
    }
  }

  return report;
}
