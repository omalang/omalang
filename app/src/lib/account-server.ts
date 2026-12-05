import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { NextRequest } from "next/server";
import { accountsConfigured } from "./account";

/** Verify the cookie-backed Supabase session with the Auth server. */
export async function verifySupabaseSession(req: NextRequest): Promise<boolean> {
  // the one account switch; off in a preview build.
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
 * An administrator route requires an authenticated user with the administrator flag. Reject
 * access if either check fails or cannot be completed.
 */
export async function verifySupabaseAdmin(req: NextRequest): Promise<boolean> {
  // the one account switch; off in a preview build.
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
