import {
  clearDeletedAccountLocalData, dropOwnSignOut, finishOwnSignOut, noteOwnSignOut, sessionIdOf, tokenClaim,
} from "./accountLocalState";
import { getActiveAccountId } from "./localNamespace";
import { anySignal } from "./anySignal";
import { PRODUCT } from "./product";
import {
  REPORT_SYNC_EXPORT_RPC,
  REPORT_SYNC_PROTOCOL,
  asReportUpdateRequired,
} from "./reportCompatibility";
import type {
  AuthChangeEvent,
  AuthResponse,
  AuthTokenResponsePassword,
  Session,
  SupabaseClient,
} from "@supabase/supabase-js";
import { accountsConfigured } from "./previewBuild";
export { accountsConfigured } from "./previewBuild";
import { isDesktopShell } from "./desktopShell";

export interface SignUpValidationErrors {
  email?: string;
  password?: string;
  username?: string;
}

export interface AccountProfile {
  username: string;
  /** Owner/admin marker; writable only by the service role. */
  is_admin: boolean;
}

export interface AccountExport {
  version: 1;
  exported_at: string;
  account: { id: string; email: string | null };
  profile: Record<string, unknown>;
  events: Record<string, unknown>[];
}

export class AccountError extends Error {
  readonly code?: string;
  readonly retryable: boolean;
  constructor(
    message: string,
    code?: string,
    retryable: boolean = false,
  ) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.name = "AccountError";
  }
}

export function validateSignUp(
  email: string,
  password: string,
  username: string
): SignUpValidationErrors {
  const errors: SignUpValidationErrors = {};
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    errors.email = "Enter a valid email address.";
  }
  if (password.length < 8) {
    errors.password = "Use at least 8 characters.";
  }
  if (!/^[a-z0-9_]{3,32}$/.test(username)) {
    errors.username = "Use 3–32 lowercase letters, numbers, or underscores.";
  }
  return errors;
}

let client: Promise<SupabaseClient> | null = null;

const SUPABASE_DEADLINE_MS = 8_000;

export function supabaseFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const request = input instanceof Request ? input : null;
  const url = new URL(request?.url ?? String(input));
  const configured = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const reader = configured && url.origin === new URL(configured).origin &&
    /^\/rest\/v1\/(library_documents|library_sections|rpc\/(import_reader_text_v1|reader_section_source_v1|reader_surface_matches_v1))$/.test(url.pathname);
  const upload = reader && url.pathname === "/rest/v1/rpc/import_reader_text_v1" &&
    (init.method ?? request?.method)?.toUpperCase() === "POST";
  const deadline = AbortSignal.timeout(upload ? 60_000 : SUPABASE_DEADLINE_MS);
  const caller = init.signal ?? request?.signal;
  const signal = caller ? anySignal([caller, deadline]) : deadline;
  return fetch(input, reader ? { ...init, signal, cache:"no-store", redirect:"error" } : { ...init, signal });
}

/** The fixed password-recovery callback: this origin's login page in
 *  the new-password mode. The reset mail links here, never to a value taken
 *  from the query or from the user. */
export const PASSWORD_RECOVERY_CALLBACK = { path: "/login", mode: "resetPassword" } as const;

// Shared account projects have one default Site URL. Return to this web app
// when possible, keeping that default for native shells and local origins.
function signUpRedirect(): string | undefined {
  try {
    if (typeof window === "undefined" || window.location.protocol !== "https:") return undefined;
    const host = window.location.hostname.toLowerCase();
    if (!host.includes(".") || host.endsWith(".localhost") || host.startsWith("[") ||
        /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return undefined;
    return new URL("/login", window.location.origin).toString();
  } catch {
    return undefined;
  }
}


let recoveryCode: string | null = null;

/** Takes the recovery code out of the address before the Supabase client is
 *  built, so the library finds no code and the recovery module exchanges
 *  it with one explicit call that names the account. Only the recovery
 *  callback with a non-empty code is touched. Never throws; a failed removal
 *  keeps nothing. */
function takeRecoveryCode(): void {
  try {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const code = url.searchParams.get("code");
    if (
      url.pathname !== PASSWORD_RECOVERY_CALLBACK.path ||
      url.searchParams.get("mode") !== PASSWORD_RECOVERY_CALLBACK.mode ||
      !code
    ) {
      return;
    }
    url.searchParams.delete("code");
    window.history.replaceState(window.history.state, "", url);
    recoveryCode = code;
  } catch {
    // Nothing is kept: without a taken code there is no recovery grant.
  }
}

/** The recovery code taken from this page load's address, once; then null. */
export function consumeRecoveryCode(): string | null {
  const code = recoveryCode;
  recoveryCode = null;
  return code;
}

/** Load the Supabase client on demand so guests can skip the download. */
function getClient(): Promise<SupabaseClient> {
  if (!accountsConfigured()) {
    return Promise.reject(new AccountError("Accounts are not configured.", "not_configured"));
  }
  if (!client) {
    takeRecoveryCode();
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
    const global = { fetch: sharedFetch };
    // WebKit's custom app origin supports localStorage but refuses cookies.
    // The hosted app still uses SSR cookies for its server-side session.
    client = isDesktopShell()
      ? import("@supabase/supabase-js").then(({ createClient }) =>
          createClient(url, key, { auth: { flowType: "pkce" }, global }),
        )
      : import("@supabase/ssr").then(({ createBrowserClient }) =>
          createBrowserClient(url, key, { global }) as unknown as SupabaseClient,
        );
    client.catch(() => { client = null; });
  }
  return client;
}

/** Authenticated browser database client. Supabase attaches the current user
 * session, so normal data access remains anon-key + RLS and never needs a
 * service-role credential. */
export function getAccountClient(): Promise<SupabaseClient> {
  return getClient();
}

type AttemptKind = "signIn" | "signUp";
const attempts: Record<AttemptKind, { failures: number; retryAt: number }> = {
  signIn: { failures: 0, retryAt: 0 },
  signUp: { failures: 0, retryAt: 0 },
};

async function waitForBackoff(kind: AttemptKind): Promise<void> {
  const remaining = attempts[kind].retryAt - Date.now();
  if (remaining > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, remaining));
  }
}

function recordFailure(kind: AttemptKind): void {
  const attempt = attempts[kind];
  attempt.failures += 1;
  const delayMs = Math.min(4_000, 500 * 2 ** (attempt.failures - 1));
  attempt.retryAt = Date.now() + delayMs;
}

function recordSuccess(kind: AttemptKind): void {
  attempts[kind] = { failures: 0, retryAt: 0 };
}

function toAccountError(error: { message: string; code?: string; name?: string }): AccountError {
  return new AccountError(
    error.message,
    error.code,
    error.name === "AuthRetryableFetchError",
  );
}

export async function signUp(
  email: string,
  password: string,
  username: string
): Promise<AuthResponse["data"]> {
  // Sign-up is closed on products without the flag. Refuse
  // before any network call, independently of the Supabase dashboard setting.
  if (!PRODUCT.flags.signUp) {
    throw new AccountError("New accounts are not available yet.");
  }
  await waitForBackoff("signUp");
  const supabase = await getClient();
  const emailRedirectTo = signUpRedirect();
  const result = await supabase.auth.signUp({
    email: email.trim(),
    password,
    options: emailRedirectTo ? { data: { username }, emailRedirectTo } : { data: { username } },
  });
  if (result.error) {
    recordFailure("signUp");
    throw toAccountError(result.error);
  }
  if (!result.data.user) {
    recordFailure("signUp");
    throw new AccountError("Account creation did not complete.");
  }

  if (result.data.session) {
    const { error: profileError } = await supabase
      .from("profiles")
      .upsert(
        { id: result.data.user.id, username },
        { ignoreDuplicates: true, onConflict: "id" }
      );
    if (profileError) {
      recordFailure("signUp");
      await endOwnSession(() => supabase.auth.signOut());
      throw toAccountError(profileError);
    }
  }

  recordSuccess("signUp");
  return result.data;
}

export async function signIn(
  email: string,
  password: string
): Promise<AuthTokenResponsePassword["data"]> {
  await waitForBackoff("signIn");
  const result = await (await getClient()).auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (result.error) {
    recordFailure("signIn");
    throw toAccountError(result.error);
  }
  recordSuccess("signIn");
  return result.data;
}

/** The private alpha: storing a sign-in and "Start fresh", one at a time over all tabs. */
export async function underAlphaLock<T>(run: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  return locks ? await locks.request("omalang.alpha.signIn", run) : await run();
}

/** The session `signInWithAlphaToken` is storing at this moment. */
let storing: { session: Session; may: () => boolean } | null = null;

/**
 * Before the shared client stores a session it asks once more whose token it is. The client of its own has that answer
 * already: it is given here, so that nothing waits for the network between the last look and the storing.
 */
async function sharedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (
    storing &&
    init?.method === "GET" &&
    String(input) === new URL("/auth/v1/user", process.env.NEXT_PUBLIC_SUPABASE_URL!).href &&
    new Headers(init.headers).get("Authorization") === `Bearer ${storing.session.access_token}`
  ) {
    const pending = storing;
    storing = null;
    if (!pending.may()) throw new Error("no longer wanted");
    return Response.json(pending.session.user);
  }
  return supabaseFetch(input, init);
}

/**
 * The private alpha: the one-time token its account function made becomes the normal session. A client of its own, which
 * stores nothing, exchanges it. Only then, and only while `may` still says so, the shared client stores the session.
 * False when it no longer may: then nothing is stored.
 */
export async function signInWithAlphaToken(tokenHash: string, may: () => boolean): Promise<boolean> {
  const shared = await getClient();
  const { createClient } = await import("@supabase/supabase-js");
  const own = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: supabaseFetch },
  });
  const { data: { session }, error } = await own.auth.verifyOtp({ token_hash: tokenHash, type: "email" });
  if (error) throw toAccountError(error);
  if (!session) throw new Error("no session");
  return underAlphaLock(async () => {
    if (!may()) return false;
    storing = { session, may };
    try {
      const stored = await shared.auth.setSession(session);
      if (!stored.error) return true;
      if (!may()) return false;
      throw toAccountError(stored.error);
    } finally {
      storing = null;
    }
  });
}

/** The client's own wait between confirmation emails. Supabase Auth
 *  applies its own email limits on top of this. */
export const RESEND_COOLDOWN_MS = 60_000;
let resendAllowedAt = 0;

/** Asks Supabase Auth to send the sign-up confirmation email again.
 *  Inside the cooldown it refuses before any network call. A failed request
 *  still starts the cooldown. */
export async function resendConfirmation(email: string): Promise<void> {
  const now = Date.now();
  if (now < resendAllowedAt) {
    throw new AccountError("A confirmation email was requested moments ago.", "resend_cooldown");
  }
  resendAllowedAt = now + RESEND_COOLDOWN_MS;
  const emailRedirectTo = signUpRedirect();
  const { error } = await (await getClient()).auth.resend({
    type: "signup",
    ...(emailRedirectTo ? { options: { emailRedirectTo } } : {}),
    email: email.trim(),
  });
  if (error) throw toAccountError(error);
}

/** Ends the session here, and says first that this browser asked for it. A failure takes that back. */
async function endOwnSession<T extends { error: unknown }>(end: () => Promise<T>): Promise<T> {
  noteOwnSignOut(storedSession()?.access_token);
  let ended = false;
  try {
    const result = await end();
    ended = !result.error;
    return result;
  } finally {
    if (ended) finishOwnSignOut();
    else dropOwnSignOut();
  }
}

/** "Sign out" on this device only: the account's other devices and browsers stay signed in. */
export async function signOut(): Promise<void> {
  const { auth } = await getClient();
  const { error } = await endOwnSession(() => auth.signOut({ scope: "local" }));
  if (error) throw toAccountError(error);
}

/** Sign out on this device only ("Start fresh"): the account and its other
 *  devices stay signed in. A no-op without a stored session. */
export async function signOutThisDevice(): Promise<void> {
  if (!hasStoredAuthSession()) return;
  const { auth } = await getClient();
  const { error } = await endOwnSession(() => auth.signOut({ scope: "local" }));
  if (error) throw toAccountError(error);
}

export async function getSession(): Promise<Session | null> {
  // No stored sign-in means no session: answer without loading the client.
  if (!hasStoredAuthSession()) return null;
  const { data, error } = await (await getClient()).auth.getSession();
  if (error) throw toAccountError(error);
  return data.session;
}

/** The access token of `accountId`'s own sign-in, or null when this browser holds somebody else's or none. Whose
 *  it is and the token come from one read, which also renews a token that has run out. */
export async function accessTokenOf(accountId: string): Promise<string | null> {
  const session = await getSession();
  return session && accountIdOf(session) === accountId ? session.access_token : null;
}

/** The signed-in account and its access token for a deletion request; null
 *  when signed out. */
export async function getDeletionSession(): Promise<{
  accountId: string;
  accessToken: string;
} | null> {
  const session = await getSession();
  if (!session) return null;
  return { accountId: session.user.id, accessToken: session.access_token };
}

/**
 * After the server deleted `accountId`, clear that account's local data
 * whichever account is active. Then end the session on this device, but only
 * if it is still that account's. Another account is never signed out. A
 * cleanup failure is rethrown after the sign-out has been attempted.
 */
export async function finishDeletedAccountLocally(accountId: string): Promise<void> {
  let cleanupFailed = false;
  let cleanupError: unknown;
  // The account is gone, and its session with it, whether or not the sign-out below succeeds.
  if (storedSessionAccountId() === accountId) noteOwnSignOut(storedSession()?.access_token, true);
  try {
    await clearDeletedAccountLocalData(accountId);
  } catch (error) {
    cleanupFailed = true;
    cleanupError = error;
  }
  let session: Session | null;
  try {
    session = await getSession();
  } catch (error) {
    if (cleanupFailed) throw cleanupError;
    throw error;
  }
  if (session?.user.id === accountId) {
    try {
      const { error } = await (await getClient()).auth.signOut({ scope: "local" });
      if (error) throw toAccountError(error);
    } catch (error) {
      if (!cleanupFailed) throw error;
    }
  }
  if (cleanupFailed) throw cleanupError;
}

export function onAuthStateChange(
  callback: (event: AuthChangeEvent, session: Session | null) => void
): { unsubscribe(): void } {
  // Subscribes once the client has loaded; unsubscribing first cancels it.
  let subscription: { unsubscribe(): void } | null = null;
  let cancelled = false;
  void getClient().then((loaded) => {
    if (!cancelled) subscription = loaded.auth.onAuthStateChange(callback).data.subscription;
  }, () => {});
  return {
    unsubscribe() {
      cancelled = true;
      subscription?.unsubscribe();
    },
  };
}

/** The stored session, read without a refresh or the Supabase client. Null
 *  when there is none or it can't be read. */
function storedSession(): { user?: { id?: unknown }; access_token?: unknown } | null {
  if (typeof document === "undefined") return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) return null;
  try {
    const key = `sb-${new URL(url).hostname.split(".")[0]}-auth-token`;
    const cookies = new Map<string, string>();
    for (const part of document.cookie.split(";")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const equals = trimmed.indexOf("=");
      if (equals < 0) continue;
      cookies.set(trimmed.slice(0, equals), trimmed.slice(equals + 1));
    }
    const base = cookies.get(key);
    let raw: string | null = base === undefined ? null : decodeURIComponent(base);
    if (raw === null) {
      let joined = "";
      let found = false;
      for (let index = 0; ; index += 1) {
        const value = cookies.get(`${key}.${index}`);
        if (value === undefined) break;
        found = true;
        joined += decodeURIComponent(value);
      }
      if (found) raw = joined;
    }
    if (!raw && typeof window !== "undefined") {
      raw = window.localStorage.getItem(key);
    }
    if (!raw) return null;
    if (raw.startsWith("base64-")) {
      const base64 = raw.slice("base64-".length).replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
      const binary = atob(padded);
      raw = new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    }
    return JSON.parse(raw) as { user?: { id?: unknown }; access_token?: unknown } | null;
  } catch {
    return null;
  }
}

/** Null too when the token names somebody else: then the cookies are of two sign-ins, one of them half written. */
function accountIdOf(stored: ReturnType<typeof storedSession>): string | null {
  const id = stored?.user?.id;
  if (typeof id !== "string" || id.length === 0) return null;
  const owner = tokenClaim(stored?.access_token, "sub");
  return owner === null || owner === id ? id : null;
}

/** The account id inside the stored session, or null. */
export function storedSessionAccountId(): string | null {
  return accountIdOf(storedSession());
}

/** One sign-in. A renewed token keeps it; signing in again, as the same account too, makes another. */
export interface StoredSignIn {
  /** Null when something is stored that names nobody for sure. */
  readonly account: string | null;
  readonly session: string | null;
}

/** Whose sign-in this browser holds now, whichever tab stored it and whether or not its word has come. Null without any. */
export function storedSignIn(): StoredSignIn | null {
  const stored = storedSession();
  const account = accountIdOf(stored);
  if (account !== null) return { account, session: sessionIdOf(stored?.access_token) };
  return hasStoredAuthSession() ? { account: null, session: null } : null;
}

export function sameSignIn(one: StoredSignIn | null, other: StoredSignIn | null): boolean {
  return one?.account === other?.account && one?.session === other?.session;
}

/**
 * True when this browser holds a stored Supabase session (the SSR browser
 * client keeps it in `sb-<ref>-auth-token` cookies, possibly chunked, and
 * older clients in localStorage). Synchronous and network-free.
 */
export function hasStoredAuthSession(): boolean {
  if (typeof document === "undefined") return false;
  if (/(?:^|;\s*)sb-[^=;]+-auth-token(?:\.\d+)?=/.test(document.cookie)) return true;
  try {
    const storage = typeof window === "undefined" ? null : window.localStorage;
    for (let index = 0; storage && index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && /^sb-.+-auth-token$/.test(key)) return true;
    }
  } catch {
    return true; // Unknown: take the verified path.
  }
  return false;
}

export async function getProfile(userId: string): Promise<AccountProfile | null> {
  const { data, error } = await (await getClient())
    .from("profiles")
    .select("username, is_admin")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw toAccountError(error);
  if (data === null) return null;
  // Render the row even if the admin field is absent.
  const row = data as { username: string; is_admin?: boolean };
  return { username: row.username, is_admin: row.is_admin === true };
}

const ACCOUNT_EXPORT_PAGE_SIZE = 1_000;

export async function collectAccountExport(
  supabase: Pick<SupabaseClient, "from" | "rpc">,
  user: { id: string; email?: string },
  exportedAt: string = new Date().toISOString(),
  pageSize: number = ACCOUNT_EXPORT_PAGE_SIZE
): Promise<AccountExport> {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new AccountError("Invalid account export page size.");
  }

  const requestedAccountId = user.id;
  const assertSameAccount = (): void => {
    if (getActiveAccountId() !== requestedAccountId) {
      throw new AccountError(
        "The signed-in account changed during export.",
        "account_changed"
      );
    }
  };

  assertSameAccount();
  const effectivePageSize = Math.min(pageSize, 1_000);
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", requestedAccountId)
    .single();
  assertSameAccount();
  if (profileError) throw toAccountError(profileError);
  if (profile === null || typeof profile !== "object" || Array.isArray(profile)) {
    throw new AccountError(
      "The account export returned an invalid profile.",
      "invalid_export_profile"
    );
  }
  if ((profile as { id?: unknown }).id !== requestedAccountId) {
    throw new AccountError(
      "The account export returned data for another account.",
      "export_scope_mismatch"
    );
  }

  const events: Record<string, unknown>[] = [];
  let cursor = "0";
  let cursorValue = BigInt(0);

  for (;;) {
    assertSameAccount();
    const { data, error } = await supabase.rpc(REPORT_SYNC_EXPORT_RPC, {
      p_after_id: cursor,
      p_limit: effectivePageSize,
      p_report_protocol: REPORT_SYNC_PROTOCOL,
    });
    assertSameAccount();
    if (error) {
      const updateRequired = asReportUpdateRequired(error, REPORT_SYNC_EXPORT_RPC);
      if (updateRequired) throw updateRequired;
      throw toAccountError(error);
    }
    if (!Array.isArray(data) || data.length > effectivePageSize) {
      throw new AccountError(
        "The account export returned an invalid page.",
        "invalid_export_page"
      );
    }

    for (const row of data as unknown[]) {
      if (row === null || typeof row !== "object" || Array.isArray(row)) {
        throw new AccountError(
          "The account export returned an invalid page.",
          "invalid_export_page"
        );
      }
      const eventRow = row as Record<string, unknown>;
      if (eventRow.user_id !== requestedAccountId) {
        throw new AccountError(
          "The account export returned data for another account.",
          "export_scope_mismatch"
        );
      }

      const id = eventRow.id;
      let eventId: bigint;
      if (typeof id === "number") {
        if (!Number.isSafeInteger(id) || id < 1) {
          throw new AccountError(
            "The account export returned an invalid event cursor.",
            "invalid_export_cursor"
          );
        }
        eventId = BigInt(id);
      } else if (typeof id === "string" && /^[1-9][0-9]*$/.test(id)) {
        eventId = BigInt(id);
      } else {
        throw new AccountError(
          "The account export returned an invalid event cursor.",
          "invalid_export_cursor"
        );
      }
      if (eventId <= cursorValue) {
        throw new AccountError(
          "The account export returned an invalid event cursor.",
          "invalid_export_cursor"
        );
      }
      cursorValue = eventId;
      events.push(eventRow);
    }

    if (data.length < effectivePageSize) break;
    cursor = cursorValue.toString();
  }

  assertSameAccount();
  return {
    version: 1,
    exported_at: exportedAt,
    account: { id: requestedAccountId, email: user.email ?? null },
    profile: profile as Record<string, unknown>,
    events,
  };
}

export async function exportAccountData(): Promise<AccountExport> {
  const supabase = await getClient();
  const { data, error } = await supabase.auth.getSession();
  if (error) throw toAccountError(error);
  if (!data.session) throw new AccountError("Your session has expired.", "not_authenticated");
  return collectAccountExport(supabase, data.session.user);
}

/** `username` is null where nobody is shown one (the private alpha). */
export function downloadAccountExport(data: AccountExport, username: string | null): void {
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${username === null ? "omalang" : `polku-${username}`}-export-${data.exported_at.slice(0, 10)}.json`;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export async function deleteOwnAccount(
  expectedAccountId: string,
  username: string,
  confirmation: string
): Promise<void> {
  if (confirmation !== username) {
    throw new AccountError("Type your username exactly to continue.", "confirmation_mismatch");
  }

  const supabase = await getClient();
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw toAccountError(sessionError);
  const session = sessionData.session;
  if (!session || session.user.id !== expectedAccountId) {
    throw new AccountError("The signed-in account could not be confirmed.", "account_unconfirmed");
  }
  const accessToken = session.access_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    throw new AccountError("The signed-in account could not be confirmed.", "account_unconfirmed");
  }

  // Send the delete call with the checked session's own token, not the
  // shared client's current bearer. A separate client carries that token.
  // The installed client turns an empty 404 into a 204 with no error, so the
  // raw status is kept from this client's own fetch: the deletion counts only
  // when the server's own answer to this call was a 2xx.
  let deletionStatus: number | null = null;
  const { createClient } = await import("@supabase/supabase-js");
  const requestClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      accessToken: async () => accessToken,
      global: {
        fetch: async (input, init) => {
          const response = await supabaseFetch(input, init);
          const url = new URL(input instanceof Request ? input.url : String(input));
          if (url.pathname === "/rest/v1/rpc/delete_own_account") {
            deletionStatus = response.status;
          }
          return response;
        },
      },
    }
  );
  const { error: deletionError } = await requestClient.rpc("delete_own_account");
  if (deletionError) throw toAccountError(deletionError);
  if (
    deletionStatus === null ||
    deletionStatus < 200 ||
    deletionStatus >= 300
  ) {
    throw new AccountError(
      "Could not complete that request. Try again.",
      "request_failed"
    );
  }

  // Only this account's local data and session are removed. Who is signed in
  // is checked again after every await: if another account takes over during
  // cleanup, its session and data stay untouched.
  let noteSessionError: Error | null = null;
  let noteThisAccount = false;
  try {
    const { data: firstData, error: firstError } = await supabase.auth.getSession();
    if (firstError) noteSessionError = toAccountError(firstError);
    else noteThisAccount = firstData.session?.user.id === expectedAccountId;
  } catch (error) {
    noteSessionError = error instanceof Error ? error : new Error("session read failed");
  }
  if (noteThisAccount) noteOwnSignOut(accessToken, true);

  let cleanupError: unknown;
  try {
    await clearDeletedAccountLocalData(expectedAccountId);
  } catch (error) {
    cleanupError = error;
  }

  let signOutSessionError: Error | null = null;
  let signOutThisAccount = false;
  try {
    const { data: secondData, error: secondError } = await supabase.auth.getSession();
    if (secondError) signOutSessionError = toAccountError(secondError);
    else signOutThisAccount = secondData.session?.user.id === expectedAccountId;
  } catch (error) {
    signOutSessionError = error instanceof Error ? error : new Error("session read failed");
  }
  let signOutError: AccountError | null = null;
  if (signOutThisAccount) {
    try {
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) signOutError = toAccountError(error);
    } catch (error) {
      if (!cleanupError) throw error;
    }
  }
  if (cleanupError) throw cleanupError;
  if (noteSessionError) throw noteSessionError;
  if (signOutSessionError) throw signOutSessionError;
  if (signOutError) throw signOutError;
}

/** Supabase Auth refused a password sign-in because the address is not
 *  confirmed yet. */
export function isEmailNotConfirmed(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof AccountError && error.code === "email_not_confirmed") return true;
  return error.message.toLowerCase().includes("email not confirmed");
}

export function friendlyAccountError(error: unknown): string {
  if (!(error instanceof Error)) return "Could not complete that request. Try again.";
  const message = error.message.toLowerCase();
  const code = error instanceof AccountError ? error.code : undefined;
  if (isEmailNotConfirmed(error)) {
    return "Confirm your email first. Check your inbox and spam folder for the link.";
  }
  if (code === "resend_cooldown") return "Wait a minute before asking for another email.";
  if (code?.includes("rate_limit") || message.includes("rate limit")) {
    return "Too many attempts. Wait a few minutes, then try again.";
  }
  if (error instanceof AccountError && error.retryable) {
    return "Could not reach the account service. Check your connection and try again.";
  }
  if (
    message.includes("profiles_username_key") ||
    (message.includes("username") && message.includes("unique"))
  ) {
    return "That username is taken.";
  }
  if (message.includes("already registered") || message.includes("already been registered")) {
    return "That email already has an account.";
  }
  if (message.includes("password") && (message.includes("weak") || message.includes("characters"))) {
    return "Use a stronger password with at least 8 characters.";
  }
  if (message.includes("invalid login credentials")) {
    return "Email or password is incorrect.";
  }
  return "Could not complete that request. Try again.";
}

/**
 * Confirms the password for the account shown on the screen, on a
 * second client that stores nothing and never renews. The second client's
 * session is signed out locally again. Never touches the app's own session.
 * The caller shows the texts; the password is never put in an error.
 */
export async function verifyAccountPassword(
  email: string,
  password: string,
  accountId: string
): Promise<void> {
  const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
  if (nav?.onLine === false) {
    throw new AccountError(
      "You're offline. No new request was sent. Connect and try again.",
      "offline"
    );
  }
  if (!accountsConfigured()) {
    throw new AccountError("Accounts are not configured.", "not_configured");
  }
  if (password.length === 0) {
    throw new AccountError("wrong password", "wrong_password");
  }
  await waitForBackoff("signIn");
  let client: SupabaseClient;
  try {
    const { createClient } = await import("@supabase/supabase-js");
    client = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
        global: { fetch: supabaseFetch },
      }
    );
  } catch {
    throw new AccountError(
      "Could not complete that request. Try again.",
      "request_failed"
    );
  }
  let signedIn = false;
  let returnedUserId: string | null = null;
  let signOutFailed = false;
  try {
    let result: Awaited<
      ReturnType<SupabaseClient["auth"]["signInWithPassword"]>
    >;
    try {
      result = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
    } catch {
      recordFailure("signIn");
      throw new AccountError(
        "Could not complete that request. Try again.",
        "request_failed"
      );
    }
    if (result.error) {
      recordFailure("signIn");
      const failure = result.error;
      const code = failure.code ?? "";
      const message = (failure.message ?? "").toLowerCase();
      const status = (failure as { status?: number }).status;
      if (
        code === "invalid_credentials" ||
        message.includes("invalid login credentials") ||
        message.includes("invalid credentials")
      ) {
        throw new AccountError("wrong password", "wrong_password");
      }
      if (
        status === 429 ||
        code.includes("rate_limit") ||
        code.includes("too_many") ||
        message.includes("rate limit") ||
        message.includes("too many")
      ) {
        const shown = friendlyAccountError(
          code.includes("rate_limit") || message.includes("rate limit")
            ? toAccountError(failure)
            : new AccountError(
                "Request rate limit reached",
                "over_request_rate_limit"
              )
        );
        throw new AccountError(shown, "rate_limited");
      }
      throw new AccountError(
        "Could not complete that request. Try again.",
        "request_failed"
      );
    }
    signedIn = true;
    recordSuccess("signIn");
    returnedUserId = result.data?.user?.id ?? null;
  } finally {
    if (signedIn) {
      let endedWithError = false;
      try {
        const ended = await client.auth.signOut({ scope: "local" });
        if (ended?.error) endedWithError = true;
      } catch {
        endedWithError = true;
      }
      if (endedWithError) {
        // The temporary session lives only in this client's memory: drop it
        // there, never through the app's own client. A missing or failing
        // removal falls back to removing the session key from that memory.
        const temporary = client.auth as unknown as {
          _removeSession?: () => Promise<void>;
          storage?: { removeItem?: (key: string) => unknown };
          storageKey?: string;
        };
        let removed = false;
        if (typeof temporary._removeSession === "function") {
          try {
            await temporary._removeSession();
            removed = true;
          } catch {
            removed = false;
          }
        }
        if (!removed) {
          try {
            if (
              temporary.storage &&
              typeof temporary.storage.removeItem === "function" &&
              typeof temporary.storageKey === "string"
            ) {
              await temporary.storage.removeItem(temporary.storageKey);
            }
          } catch {
            // Still refuse below.
          }
        }
        signOutFailed = true;
      }
    }
    try {
      if (typeof client.auth.initialize === "function") {
        await client.auth.initialize();
      }
      if (typeof client.auth.stopAutoRefresh === "function") {
        await client.auth.stopAutoRefresh();
      }
    } catch {
      // Best effort: takes away the temporary visibility listener.
    }
  }
  if (returnedUserId !== accountId) {
    throw new AccountError("account unconfirmed", "account_unconfirmed");
  }
  if (signOutFailed) {
    throw new AccountError(
      "Could not complete that request. Try again.",
      "request_failed"
    );
  }
}
