import type { SupabaseClient } from "@supabase/supabase-js";

export interface DeletionHandlerDeps {
  createUserClient(authorization: string): SupabaseClient;
  createAnonClient(): SupabaseClient;
  sha256Hex(text: string): Promise<string>;
  allowedOrigins: readonly string[];
}

const OPERATION_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const PROOF_RE = /^[A-Za-z0-9_-]{43}$/;
const BEARER_RE = /^Bearer\s+(.+)$/i;
const PROOF_AUTH_RE = /^Proof\s+(.+)$/i;

function json(
  body: unknown,
  status: number,
  allowOrigin: string | null = null
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
  };
  if (allowOrigin !== null) {
    headers["Access-Control-Allow-Origin"] = allowOrigin;
    headers["Vary"] = "Origin";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function preflight(allowOrigin: string): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": allowOrigin,
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers":
        "authorization, content-type, apikey, x-client-info",
      "Access-Control-Max-Age": "600",
      "Vary": "Origin",
      "Cache-Control": "private, no-store",
    },
  });
}

function optionsWithoutOrigin(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers":
        "authorization, content-type, apikey, x-client-info",
      "Cache-Control": "private, no-store",
    },
  });
}

async function readObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = (await request.json()) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function isJwtError(error: { code?: string | null; message?: string | null } | null): boolean {
  if (error === null) return false;
  if (error.code === "PGRST301") return true;
  const message = (error.message ?? "").toLowerCase();
  return (
    message.includes("jwt") ||
    message.includes("token") ||
    message.includes("not authenticated") ||
    message.includes("requires an authenticated user")
  );
}

async function handlePost(
  request: Request,
  deps: DeletionHandlerDeps,
  allowOrigin: string | null
): Promise<Response> {
  const body = await readObject(request);
  if (body === null) {
    return json({ error: "malformed request" }, 400, allowOrigin);
  }

  const operationId = body.operationId;
  const proof = body.proof;
  if (
    typeof operationId !== "string" ||
    !OPERATION_ID_RE.test(operationId) ||
    typeof proof !== "string" ||
    !PROOF_RE.test(proof)
  ) {
    return json({ error: "malformed deletion request" }, 400, allowOrigin);
  }

  const authorizationHeader = request.headers.get("Authorization") ?? "";
  if (!BEARER_RE.test(authorizationHeader)) {
    return json({ state: "unauthenticated" }, 401, allowOrigin);
  }

  try {
    const verifier = await deps.sha256Hex(proof);
    const supabase = deps.createUserClient(authorizationHeader);
    const { data, error } = await supabase.rpc("begin_account_deletion", {
      p_operation_id: operationId,
      p_verifier: verifier,
    });

    if (error) {
      const code = error.code ?? "";
      if (code === "28000" || isJwtError(error)) {
        return json({ state: "unauthenticated" }, 401, allowOrigin);
      }
      if (code === "42501") {
        return json({ state: "forbidden" }, 403, allowOrigin);
      }
      if (code === "55000") {
        return json({ state: "in-progress" }, 409, allowOrigin);
      }
      return json({ state: "outcome-unknown" }, 500, allowOrigin);
    }

    if (data === "deleted") {
      return json({ state: "deleted" }, 200, allowOrigin);
    }
    return json({ state: "outcome-unknown" }, 500, allowOrigin);
  } catch {
    return json({ state: "outcome-unknown" }, 500, allowOrigin);
  }
}

async function handleGet(
  request: Request,
  deps: DeletionHandlerDeps,
  allowOrigin: string | null
): Promise<Response> {
  const url = new URL(request.url);
  if (url.searchParams.has("proof")) {
    return json(
      { error: "proof must be in the Authorization header" },
      400,
      allowOrigin
    );
  }

  const operationId = url.searchParams.get("operation");
  if (operationId === null || !OPERATION_ID_RE.test(operationId)) {
    return json({ error: "malformed operation id" }, 400, allowOrigin);
  }

  const authorizationHeader = request.headers.get("Authorization") ?? "";
  const proofMatch = PROOF_AUTH_RE.exec(authorizationHeader);
  if (proofMatch === null) {
    return json({ state: "unauthenticated" }, 401, allowOrigin);
  }
  const proof = proofMatch[1].trim();
  if (!PROOF_RE.test(proof)) {
    return json({ state: "unauthenticated" }, 401, allowOrigin);
  }

  try {
    const verifier = await deps.sha256Hex(proof);
    const supabase = deps.createAnonClient();
    const { data, error } = await supabase.rpc("account_deletion_status", {
      p_operation_id: operationId,
      p_verifier: verifier,
    });

    if (error) {
      if (error.code === "54000") {
        return json({ state: "rate-limited" }, 429, allowOrigin);
      }
      return json({ state: "outcome-unknown" }, 500, allowOrigin);
    }

    if (
      data === "deleted" ||
      data === "in-progress" ||
      data === "failed" ||
      data === "unknown"
    ) {
      return json({ state: data }, 200, allowOrigin);
    }
    return json({ state: "outcome-unknown" }, 500, allowOrigin);
  } catch {
    return json({ state: "outcome-unknown" }, 500, allowOrigin);
  }
}

export async function handleDeletionRequest(
  request: Request,
  deps: DeletionHandlerDeps
): Promise<Response> {
  const originHeader = request.headers.get("Origin");
  const origin = originHeader === null ? null : originHeader.trim();

  if (originHeader !== null) {
    const allowed = deps.allowedOrigins.some(
      (candidate) => candidate.trim() === origin
    );
    if (!allowed) {
      return json({ error: "origin not allowed" }, 403);
    }
  }

  if (request.method === "OPTIONS") {
    return origin === null ? optionsWithoutOrigin() : preflight(origin);
  }

  if (request.method === "POST") {
    return handlePost(request, deps, origin);
  }

  if (request.method === "GET") {
    return handleGet(request, deps, origin);
  }

  return json({ error: "method not allowed" }, 405, origin);
}
