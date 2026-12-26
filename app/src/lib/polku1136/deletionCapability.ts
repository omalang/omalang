/**
 * The deletion capability switch.
 *
 * Deletion is configured by one public build-time variable,
 * NEXT_PUBLIC_ACCOUNT_DELETE_FUNCTION_URL. It is read at call time with the
 * literal process.env spelling, as accountsConfigured (account.ts) reads the
 * Supabase variables. Without a valid capability, account deletion stays off with no fallback.
 */

export interface DeletionCapability {
  /** The normalized function URL (new URL(url).href). */
  readonly url: string;
  /** Binds journal entries to this backend; equal to the normalized URL. */
  readonly backendId: string;
  /** The public Supabase anon key, sent as `apikey`. */
  readonly anonKey: string;
}

export interface DeletionCapabilityEnv {
  url?: string;
  supabaseUrl?: string;
  anonKey?: string;
}

function readEnv(): DeletionCapabilityEnv {
  return {
    url: process.env.NEXT_PUBLIC_ACCOUNT_DELETE_FUNCTION_URL,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  };
}

/**
 * The configured deletion capability, or null when deletion is off: the URL is
 * unset, blank, not a URL, not https:, carries credentials, a query or a hash,
 * or the Supabase URL or anon key is missing.
 */
export function readDeletionCapability(
  env: DeletionCapabilityEnv = readEnv()
): DeletionCapability | null {
  const raw = typeof env.url === "string" ? env.url.trim() : "";
  if (raw === "") return null;

  const supabaseUrl = typeof env.supabaseUrl === "string" ? env.supabaseUrl.trim() : "";
  const anonKey = typeof env.anonKey === "string" ? env.anonKey.trim() : "";
  if (supabaseUrl === "" || anonKey === "") return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  // An empty "?" or "#" leaves search/hash blank, so check the raw text too.
  if (parsed.search !== "" || parsed.hash !== "") return null;
  if (raw.includes("?") || raw.includes("#")) return null;

  const backendId = parsed.href;
  return { url: backendId, backendId, anonKey };
}
