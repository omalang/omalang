/**
 * X6b: the account-delete endpoint client.
 *
 * Contract: deletionHandler.ts (handlePost, handleGet). Every call is bounded
 * by one whole-operation deadline (R13) covering fetch, body read and parse;
 * neither begin nor status ever rejects.
 */

export type BeginResult =
  | "deleted"
  | "in-progress"
  | "failed"
  | "unauthenticated"
  | "outcome-unknown";

export type StatusResult =
  | "deleted"
  | "in-progress"
  | "failed"
  | "not-found"
  | "rate-limited"
  | "unavailable";

export interface DeletionEndpoint {
  begin(args: {
    operationId: string;
    proof: string;
    accessToken: string;
  }): Promise<BeginResult>;
  status(args: { operationId: string; proof: string }): Promise<StatusResult>;
}

export type DeletionFetch = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export interface FetchDeletionEndpointOptions {
  url: string;
  anonKey?: string;
  fetch?: DeletionFetch;
  /** UNVERIFIED; X4b measures it. */
  beginTimeoutMs?: number;
  /** UNVERIFIED; X4b measures it. */
  statusTimeoutMs?: number;
}

function stateOf(body: unknown): unknown {
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    return (body as { state?: unknown }).state;
  }
  return undefined;
}

export function classifyBegin(status: number, body: unknown): BeginResult {
  const state = stateOf(body);
  if (status === 200 && state === "deleted") return "deleted";
  if (status === 409 && state === "in-progress") return "in-progress";
  if (status === 401 && state === "unauthenticated") return "unauthenticated";
  if (status === 403 && state === "forbidden") return "failed";
  if (status === 400) return "failed";
  return "outcome-unknown";
}

export function classifyStatus(status: number, body: unknown): StatusResult {
  const state = stateOf(body);
  if (status === 200) {
    if (state === "deleted" || state === "in-progress" || state === "failed") {
      return state;
    }
    if (state === "unknown") return "not-found";
    return "unavailable";
  }
  if (status === 429 && state === "rate-limited") return "rate-limited";
  return "unavailable";
}

async function withDeadline<T>(
  ms: number,
  fallback: T,
  op: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      ctrl.abort();
      resolve(fallback);
    }, ms);
  });
  try {
    return await Promise.race([op(ctrl.signal).catch(() => fallback), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function createFetchDeletionEndpoint(
  options: FetchDeletionEndpointOptions
): DeletionEndpoint {
  const {
    url,
    anonKey,
    beginTimeoutMs = 30_000,
    statusTimeoutMs = 15_000,
  } = options;
  // Resolved at call time so a later global stub or polyfill is honoured.
  const doFetch: DeletionFetch =
    options.fetch ?? ((i, init) => globalThis.fetch(i, init));

  return {
    begin({ operationId, proof, accessToken }) {
      return withDeadline<BeginResult>(
        beginTimeoutMs,
        "outcome-unknown",
        async (signal) => {
          const headers: Record<string, string> = {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          };
          if (anonKey) headers.apikey = anonKey;
          const res = await doFetch(url, {
            method: "POST",
            headers,
            body: JSON.stringify({ operationId, proof }),
            cache: "no-store",
            credentials: "omit",
            redirect: "error",
            signal,
          });
          const text = await res.text();
          return classifyBegin(res.status, parseBody(text));
        }
      );
    },

    status({ operationId, proof }) {
      return withDeadline<StatusResult>(
        statusTimeoutMs,
        "unavailable",
        async (signal) => {
          const target = new URL(url);
          target.searchParams.set("operation", operationId);
          // The proof travels only in the Authorization header, never in a URL.
          const headers: Record<string, string> = {
            Authorization: `Proof ${proof}`,
          };
          if (anonKey) headers.apikey = anonKey;
          const res = await doFetch(target.href, {
            method: "GET",
            headers,
            cache: "no-store",
            credentials: "omit",
            redirect: "error",
            signal,
          });
          const text = await res.text();
          return classifyStatus(res.status, parseBody(text));
        }
      );
    },
  };
}
