import type { Backend, GetQuery, GetResponse } from "./backend";
import type { Reader } from "./incoming";
import type { Scope } from "./intake";
import type { Psp1Store, StoreTx } from "./store";

export const CURSOR_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export function cursorMetaKey(scope: Scope): string {
  return "cursor:" + JSON.stringify([scope.ctx, scope.ch]);
}

export async function getCursor(
  store: Psp1Store,
  scope: Scope,
): Promise<string | null> {
  const value = await store.db.get("meta", cursorMetaKey(scope));
  return typeof value === "string" ? value : null;
}

export async function setCursor(
  store: Psp1Store,
  scope: Scope,
  cursor: string,
  tx?: StoreTx,
): Promise<void> {
  const key = cursorMetaKey(scope);

  if (tx !== undefined) {
    await tx.objectStore("meta").put(cursor, key);
    return;
  }

  const ownTx = store.db.transaction("meta", "readwrite");
  try {
    await ownTx.objectStore("meta").put(cursor, key);
    await ownTx.done;
  } catch (err) {
    try {
      ownTx.abort();
    } catch {
      // Already aborted.
    }
    await ownTx.done.catch(() => {});
    throw err;
  }
}

export type CatchUpReport = {
  status: "caught_up" | "backoff" | "stopped";
  error: string | null;
  pages: number;
  gets: number;
  cursor: string | null;
};

export class SimulatedCrash extends Error {}

const KNOWN_ERROR_CODES = new Set([
  "bad_request",
  "unauthenticated",
  "forbidden",
  "not_found",
  "method_not_allowed",
  "conflict",
  "payload_too_large",
  "unsupported_pv",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrorBody(value: unknown): value is { error: string; detail?: string } {
  return isRecord(value) && typeof value.error === "string";
}

function isGetResponse(value: unknown): value is GetResponse {
  if (!isRecord(value)) return false;
  if (!Array.isArray(value.records)) return false;
  if (typeof value.cursor !== "string" || !CURSOR_RE.test(value.cursor)) {
    return false;
  }
  if (typeof value.caughtUp !== "boolean") return false;
  if (value.caughtUp === false && value.records.length === 0) return false;
  return true;
}

export async function catchUp(
  store: Psp1Store,
  backend: Backend,
  scope: Scope,
  reader: Reader,
  opts?: {
    limit?: number;
    maxPages?: number;
    pageMode?: "atomic" | "records_then_cursor";
    crash?: "after_records" | "in_transaction";
  },
): Promise<CatchUpReport> {
  const limit = opts?.limit ?? 1000;
  const maxPages = opts?.maxPages ?? 10_000;
  const pageMode = opts?.pageMode ?? "atomic";
  let pages = 0;
  let gets = 0;

  for (;;) {
    const after = await getCursor(store, scope);
    const q: GetQuery = {
      pv: 1,
      ch: scope.ch as "events" | "texts",
      ctx: scope.ctx,
      limit,
    };
    if (after !== null) q.after = after;

    gets += 1;
    let resp: unknown;
    try {
      resp = await backend.get(q);
    } catch {
      return { status: "backoff", error: "network", pages, gets, cursor: after };
    }

    if (isErrorBody(resp)) {
      const code = resp.error;
      const status =
        code === "rate_limited" ||
        code === "server_error" ||
        !KNOWN_ERROR_CODES.has(code)
          ? "backoff"
          : "stopped";
      return { status, error: code, pages, gets, cursor: after };
    }

    if (!isGetResponse(resp)) {
      return {
        status: "backoff",
        error: "malformed_get",
        pages,
        gets,
        cursor: after,
      };
    }

    const page = resp;
    const crashFirstPage = pages === 0 && opts?.crash !== undefined;

    if (pageMode === "atomic") {
      await store.receive(page.records, scope, reader, async (tx) => {
        if (crashFirstPage && opts?.crash === "in_transaction") {
          throw new SimulatedCrash();
        }
        await tx.objectStore("meta").put(page.cursor, cursorMetaKey(scope));
      });
    } else {
      await store.receive(page.records, scope, reader);
      if (crashFirstPage && opts?.crash === "after_records") {
        throw new SimulatedCrash();
      }
      await setCursor(store, scope, page.cursor);
    }

    pages += 1;

    if (page.caughtUp) {
      return {
        status: "caught_up",
        error: null,
        pages,
        gets,
        cursor: page.cursor,
      };
    }

    if (pages >= maxPages) {
      return {
        status: "backoff",
        error: "max_pages",
        pages,
        gets,
        cursor: page.cursor,
      };
    }
  }
}
