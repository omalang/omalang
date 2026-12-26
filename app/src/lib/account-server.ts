import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { NextRequest } from "next/server";
import { verifyReaderClient, type Verification } from "./reader/verification";
import { accountsConfigured, supabaseFetch } from "./account";

/** Verify the cookie-backed Supabase session with the Auth server. */
export async function verifySupabaseSession(req: NextRequest): Promise<boolean> {
  // Preview builds disable accounts.
  if (!accountsConfigured()) return false;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      // Proxy is an optimistic gate. Browser-side Supabase refreshes and writes
      // its own cookies; this verifier never mutates the incoming request.
      setAll: () => {},
    },
  });
  const { data, error } = await supabase.auth.getUser();
  return !error && Boolean(data.user);
}

/**
 * Verify the session AND the owner flag. Owner-only surfaces (the curation
 * desk, calibration and their data files) must never be reachable by a
 * signed-up member of the public: their answers feed the pipeline as owner
 * decisions. Fails closed on any error.
 */
export async function verifySupabaseAdmin(req: NextRequest): Promise<boolean> {
  // Preview builds disable accounts.
  if (!accountsConfigured()) return false;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  const supabase = createServerClient(url, anonKey, {
    cookies: { getAll: () => req.cookies.getAll(), setAll: () => {} },
  });
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return false;
    const profile = await supabase
      .from("profiles")
      .select("is_admin")
      .eq("id", data.user.id)
      .maybeSingle();
    return !profile.error && (profile.data as { is_admin?: boolean } | null)?.is_admin === true;
  } catch {
    return false;
  }
}

export async function verifyReaderSession(req: NextRequest): Promise<Verification> {
  if (!accountsConfigured()) return {kind:"denied"};
  try {
    const client = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
        global: {fetch:supabaseFetch},
        cookies:{getAll: () => req.cookies.getAll(), setAll: () => {}},
      });
    return await verifyReaderClient(client);
  } catch {
    return {kind:"unavailable"};
  }
}
