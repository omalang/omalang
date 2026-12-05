import type { AuthChangeEvent, Session, SupabaseClient } from "@supabase/supabase-js";
import {
  AccountError,
  PASSWORD_RECOVERY_CALLBACK,
  consumeRecoveryCode,
  getAccountClient,
} from "./account";
import { anySignal } from "./anySignal";

/** The fixed recovery callback (AC3): this origin's login page, never a value
 *  taken from the query or from the user. */
export const PASSWORD_RECOVERY_PATH = `${PASSWORD_RECOVERY_CALLBACK.path}?mode=${PASSWORD_RECOVERY_CALLBACK.mode}`;
export const PASSWORD_MIN_LENGTH = 8;
export const INVALID_EMAIL_MESSAGE = "Enter a valid email address, like name@example.com.";

export type RecoveryStep = "request" | "update";

/** `checking`, then `ready` and `saving`, then exactly one final phase that
 *  never changes. */
export type RecoveryPhase =
  | "checking"
  | "ready"
  | "saving"
  | "done"
  | "invalid"
  | "failed"
  | "unavailable"
  | "lost"
  | "lostWhileSaving";
export type RecoveryFinalPhase = Exclude<RecoveryPhase, "checking" | "ready" | "saving">;

/** What the screen shows: the phase, and a fixed message after a refusal that
 *  may be retried. Never provider text. */
export interface RecoverySnapshot {
  readonly phase: RecoveryPhase;
  readonly message: string;
}

export interface NewPasswordErrors {
  password?: string;
  confirmation?: string;
}

const SESSION_ENDED_CODES = new Set(["session_missing", "session_not_found", "session_expired", "bad_jwt"]);
const FINAL_PHASES: ReadonlySet<RecoveryPhase> = new Set<RecoveryPhase>([
  "done",
  "invalid",
  "failed",
  "unavailable",
  "lost",
  "lostWhileSaving",
]);
/** The same limit as the shared client's fetch wrapper. */
const SAVE_DEADLINE_MS = 8_000;

export function validRecoveryEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function validateNewPassword(password: string, confirmation: string): NewPasswordErrors {
  const errors: NewPasswordErrors = {};
  if (password.length < PASSWORD_MIN_LENGTH) errors.password = "Use at least 8 characters.";
  if (!confirmation) errors.confirmation = "Type the new password again.";
  else if (confirmation !== password) errors.confirmation = "The passwords do not match.";
  return errors;
}

/** Keeps the provider's code but never its message, which can carry an
 *  address, a URL or a token. */
function providerFailure(step: RecoveryStep, error: unknown): AccountError {
  if (error instanceof AccountError) return error;
  const raw = (typeof error === "object" && error !== null ? error : {}) as {
    code?: unknown;
    name?: unknown;
    status?: unknown;
  };
  let code = typeof raw.code === "string" && /^[a-z0-9_]+$/.test(raw.code) ? raw.code : undefined;
  if (raw.name === "AuthSessionMissingError") code = "session_missing";
  else if (!code && raw.status === 429) code = "over_request_rate_limit";
  return new AccountError(
    step === "request" ? "Password reset request failed." : "Password update failed.",
    code,
    raw.name === "AuthRetryableFetchError" || error instanceof TypeError,
  );
}

/** Asks the provider to email a reset link. Resolves the same way for every
 *  well-formed address (the provider does not reveal unknown ones). */
export async function requestPasswordReset(email: string): Promise<void> {
  const address = email.trim();
  if (!validRecoveryEmail(address)) throw new AccountError(INVALID_EMAIL_MESSAGE, "invalid_email");
  try {
    const redirectTo = new URL(PASSWORD_RECOVERY_PATH, window.location.origin).toString();
    const supabase = await getAccountClient();
    // The SDK keeps the PKCE verifier in this browser for the callback.
    const { error } = await supabase.auth.resetPasswordForEmail(address, { redirectTo });
    if (error) throw providerFailure("request", error);
  } catch (error) {
    throw providerFailure("request", error);
  }
}

// ---------------------------------------------------------------------------
// The recovery lifecycle (AC3 design note, rules 1 to 4). The grant is a value:
// the account and the access token that one explicit code exchange returned.
// ---------------------------------------------------------------------------

/** The explicit exchange's answer. The installed library (auth-js 2.97.0)
 *  returns `redirectType` without typing it; a missing field fails closed. */
type ExchangeAnswer = Awaited<ReturnType<SupabaseClient["auth"]["exchangeCodeForSession"]>> & {
  data: { redirectType?: unknown };
};

interface Grant {
  readonly userId: string;
  readonly token: string;
}

/** The one recovery of this page load. Module memory only: it survives a
 *  remount of the view, is never written anywhere, and a reload forgets it. */
const machine: {
  snapshot: RecoverySnapshot;
  attempt: number;
  grant: Grant | null;
  latestEventAccount: string | null | undefined;
  watch: { unsubscribe(): void } | null;
  request: AbortController | null;
  start: Promise<void> | null;
} = {
  snapshot: frozen("checking"),
  attempt: 0,
  grant: null,
  latestEventAccount: undefined,
  watch: null,
  request: null,
  start: null,
};
const subscribers = new Set<() => void>();

function frozen(phase: RecoveryPhase, message = ""): RecoverySnapshot {
  const next: RecoverySnapshot = { phase, message };
  return Object.freeze(next);
}

/** The current phase; a stable object until the phase or message changes. */
export function recoverySnapshot(): RecoverySnapshot {
  return machine.snapshot;
}

export function subscribeRecovery(listener: () => void): () => void {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

function publish(phase: RecoveryPhase, message = ""): void {
  machine.snapshot = frozen(phase, message);
  for (const notify of [...subscribers]) notify();
}

function still(attempt: number, phase: RecoveryPhase): boolean {
  return machine.attempt === attempt && machine.snapshot.phase === phase;
}

/** The only way into a final phase: clears the grant, raises the attempt
 *  counter, aborts a request in flight and removes the watcher. */
function end(phase: RecoveryFinalPhase): void {
  if (FINAL_PHASES.has(machine.snapshot.phase)) return;
  const { request, watch } = machine;
  machine.grant = null;
  machine.attempt += 1;
  machine.request = null;
  machine.watch = null;
  request?.abort();
  try {
    watch?.unsubscribe();
  } catch {
    // Already gone.
  }
  publish(phase);
}

/** The watcher. Synchronous and free of library calls: it runs inside the
 *  library's auth lock. It records the account of the latest event and ends
 *  the grant when another account or no account takes over. */
function observe(event: AuthChangeEvent, session: Session | null): void {
  const account = event === "SIGNED_OUT" ? null : (session?.user?.id ?? null);
  machine.latestEventAccount = account;
  const grant = machine.grant;
  if (grant && account !== grant.userId) {
    end(machine.snapshot.phase === "saving" ? "lostWhileSaving" : "lost");
  }
}

function serviceFailure(error: { name: string; status?: number }): boolean {
  return (
    error.name === "AuthRetryableFetchError" ||
    error.name === "AuthUnknownError" ||
    (typeof error.status === "number" && error.status >= 500)
  );
}

/** Starts the one recovery of this page load. Idempotent: a remounted view
 *  joins the same run. */
export function startRecovery(): Promise<void> {
  if (!machine.start) {
    machine.start = begin().catch(() => end("failed"));
  }
  return machine.start;
}

async function begin(): Promise<void> {
  const attempt = machine.attempt;
  const supabase = await getAccountClient().catch((error: unknown) => {
    end(error instanceof AccountError && error.code === "not_configured" ? "unavailable" : "failed");
    return null;
  });
  if (!supabase || !still(attempt, "checking")) return;

  // Rule 1: only a code taken from this page load's address can grant.
  const code = consumeRecoveryCode();
  if (!code) {
    end("invalid");
    return;
  }

  // The watcher goes on directly and before the exchange. No watcher, no exchange.
  try {
    const registered: unknown = supabase.auth.onAuthStateChange(observe);
    const subscription = (
      registered as { data?: { subscription?: { unsubscribe?: unknown } | null } | null } | null | undefined
    )?.data?.subscription;
    if (!subscription || typeof subscription.unsubscribe !== "function") {
      end("failed");
      return;
    }
    machine.watch = subscription as { unsubscribe(): void };
  } catch {
    end("failed");
    return;
  }

  let answer: ExchangeAnswer | null = null;
  try {
    answer = (await supabase.auth.exchangeCodeForSession(code)) as ExchangeAnswer;
  } catch {
    answer = null;
  }
  if (!still(attempt, "checking")) return;
  if (!answer) {
    end("failed");
    return;
  }
  if (answer.error) {
    end(serviceFailure(answer.error) ? "failed" : "invalid");
    return;
  }
  const userId = answer.data?.user?.id;
  const token = answer.data?.session?.access_token;
  if (
    answer.data?.redirectType !== "PASSWORD_RECOVERY" ||
    typeof userId !== "string" ||
    !userId ||
    typeof token !== "string" ||
    !token
  ) {
    end("invalid");
    return;
  }
  // The exchange announces its own sign-in before it returns, so the latest
  // event must be for the exchanged account.
  if (machine.latestEventAccount !== userId) {
    end("lost");
    return;
  }
  machine.grant = { userId, token };
  publish("ready");
}

/** Rule 3: one PUT to the provider with the grant's own token, so the provider
 *  decides which account changes. Rule 4: an answer counts only while the
 *  attempt counter and the phase are unchanged. */
export async function saveRecoveredPassword(password: string): Promise<void> {
  const grant = machine.grant;
  if (machine.snapshot.phase !== "ready" || !grant || password.length < PASSWORD_MIN_LENGTH) return;
  const project = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!project || !publicKey) {
    end("unavailable");
    return;
  }
  machine.attempt += 1;
  const attempt = machine.attempt;
  const request = new AbortController();
  machine.request = request;
  publish("saving");

  let response: Response | null = null;
  try {
    response = await fetch(`${project.replace(/\/+$/, "")}/auth/v1/user`, {
      method: "PUT",
      headers: {
        apikey: publicKey,
        Authorization: `Bearer ${grant.token}`,
        "Content-Type": "application/json;charset=UTF-8",
        "X-Supabase-Api-Version": "2024-01-01",
      },
      body: JSON.stringify({ password }),
      signal: anySignal([request.signal, AbortSignal.timeout(SAVE_DEADLINE_MS)]),
    });
  } catch {
    response = null;
  }
  if (!still(attempt, "saving")) return;
  if (!response) {
    retry(new AccountError("Password update failed.", undefined, true));
    return;
  }
  const answer = await readAnswer(response);
  if (!still(attempt, "saving")) return;
  if (response.ok) {
    // The provider answers with the account it changed; it must be the grant's.
    end(answer?.id === grant.userId ? "done" : "lost");
    return;
  }
  const code = answerCode(answer, response.status);
  if (response.status === 401 || SESSION_ENDED_CODES.has(code ?? "")) {
    end("lost");
    return;
  }
  retry(new AccountError("Password update failed.", code));
}

async function readAnswer(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await response.json();
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function answerCode(answer: Record<string, unknown> | null, status: number): string | undefined {
  const raw = answer?.code ?? answer?.error_code;
  if (typeof raw === "string" && /^[a-z0-9_]+$/.test(raw)) return raw;
  return status === 429 ? "over_request_rate_limit" : undefined;
}

/** Back to `ready` with a fixed message; the provider's text is never kept. */
function retry(error: AccountError): void {
  machine.request = null;
  publish("ready", passwordRecoveryErrorMessage(error, "update"));
}

export function recoverySessionEnded(error: unknown): boolean {
  return error instanceof AccountError && SESSION_ENDED_CODES.has(error.code ?? "");
}

export function passwordRecoveryErrorMessage(error: unknown, step: RecoveryStep): string {
  const code = error instanceof AccountError ? error.code : undefined;
  if (code === "not_configured") return "Password reset is not available on this deployment.";
  if (code === "invalid_email") return INVALID_EMAIL_MESSAGE;
  if (code?.includes("rate_limit")) return "Too many attempts. Wait a few minutes, then try again.";
  if (error instanceof AccountError && error.retryable) {
    return "Could not reach the account service. Check your connection and try again.";
  }
  if (step === "request") return "Could not send the reset request. Try again.";
  if (recoverySessionEnded(error)) return "Your reset session has ended. Request a new link.";
  if (code === "same_password") return "Choose a password different from your current password.";
  if (code === "weak_password") return "Use a stronger password with at least 8 characters.";
  return "Could not save your new password. Try again.";
}
