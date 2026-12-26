import type { SupabaseClient } from "@supabase/supabase-js";

export type Verification =
  { kind: "verified"; id: string; client: SupabaseClient } | { kind: "denied" | "unavailable" };

export function rejected(error: unknown) {
  const { status, code, name } = (error ?? {}) as { status?: number; code?: string; name?: string };
  if (status === 429 || (status && status >= 500) || name === "AuthRetryableFetchError") return false;
  return (
    status === 401 ||
    status === 403 ||
    name === "AuthSessionMissingError" ||
    [
      "bad_jwt",
      "session_expired",
      "session_not_found",
      "refresh_token_not_found",
      "invalid_jwt",
      "user_not_found",
      "PGRST301",
      "PGRST302",
      "PGRST303",
      "42501",
    ].includes(code ?? "")
  );
}

export async function verifyReaderClient(client: SupabaseClient): Promise<Verification> {
  try {
    const { data, error } = await client.auth.getUser();
    if (error) throw error;
    if (data?.user === null) return { kind: "denied" };
    return data?.user?.id ? { kind: "verified", id: data.user.id, client } : { kind: "unavailable" };
  } catch (error) {
    return { kind: rejected(error) ? "denied" : "unavailable" };
  }
}

export class ReaderDenied extends Error {}
export function checkQuery(error: unknown, signal: AbortSignal, status?: number) {
  signal.throwIfAborted();
  if (status === 401 || status === 403 || rejected(error)) throw new ReaderDenied();
  if (error) throw new Error("Reader unavailable");
}
