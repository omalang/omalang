import { AccountError, friendlyAccountError } from "./account";
import { DELETION_COPY } from "./polku1136/deletionCopy";

/**
 * The private alpha on app.omalang.com: Cloudflare asks for a code by mail before the app opens, and
 * that same code signs in. The page only asks; who it is, the worker and the account function say.
 */
export function alphaEntry(): boolean {
  return process.env.NEXT_PUBLIC_POLKU_PRIVATE_ALPHA === "1";
}

type Step = "look" | "enter" | "fresh";
type Problem = "no-connection" | "login-over" | "old-login" | "ask-us" | "wait" | "try-again";

export class AlphaEntryError extends Error {
  readonly code: Problem;
  constructor(code: Problem) {
    super(code);
    this.code = code;
  }
}

const TEXT: Partial<Record<Problem, string>> = {
  "no-connection": "Could not reach the account service. Check your connection and try again.",
  wait: "Too many attempts. Wait a few minutes, then try again.",
  "ask-us": "This address can’t sign in. Write to feedback@omalang.com.",
};

export function alphaEntryText(error: unknown): string {
  return (error instanceof AlphaEntryError && TEXT[error.code]) || friendlyAccountError(error);
}

export async function askAlpha(step: Step): Promise<{ address: string; token_hash?: string }> {
  let answer: Response;
  try {
    answer = await fetch("/api/alpha-enter", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ step }),
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new AlphaEntryError("no-connection");
  }
  // Cloudflare answers a login that ran out with a redirect to its own page.
  if (answer.type === "opaqueredirect" || answer.status === 401) throw new AlphaEntryError("login-over");
  const body = (await answer.json().catch(() => null)) as Record<string, unknown> | null;
  if (answer.ok && typeof body?.address === "string") return body as { address: string; token_hash?: string };
  const known = (["old-login", "ask-us", "wait"] as const).find((code) => code === body?.error);
  throw new AlphaEntryError(known ?? "try-again");
}

/** Ends Cloudflare's login; its page then asks for an address and a new code, and comes back to `path`. */
export function alphaLogoutHref(path: "/login" | "/settings" | `/login?out=${string}`): string {
  return `/cdn-cgi/access/logout?returnTo=${encodeURIComponent(window.location.origin + path)}`;
}

const LOGOUT_OWED = "omalang.alpha.logoutOwed.v1";
/** Longer than `fresh` looks back (10 minutes): a code it accepts was then typed after the logout was owed. */
const NEWER_CODE_MS = 11 * 60_000;

type After = "/login" | "/";
/**
 * `id` comes back from Cloudflare's logout as /login?out=<id>; `to` is where the person goes then;
 * `tries` = how often a page has left for the logout.
 */
type Owed = { id: string; at: number; to: After; tries: number };

/** The mark while the browser refuses to store it: the page that is open still knows it. */
let unstored: Owed | null = null;

/** Signed out here, but nothing shows yet that Cloudflare's login on this device was ended. */
export function alphaLogoutOwed(): Owed | null {
  if (!alphaEntry()) return null;
  try {
    return unstored ?? (JSON.parse(window.localStorage.getItem(LOGOUT_OWED) ?? "null") as Owed | null);
  } catch {
    return null;
  }
}

function keep(owed: Owed): void {
  try {
    window.localStorage.setItem(LOGOUT_OWED, JSON.stringify(owed));
    unstored = null;
  } catch {
    unstored = owed;
  }
}

/** "Sign out" and "Start fresh" only. Stays until the logout is shown to have happened; until then /login lets nobody in. */
export function oweAlphaLogout(to: After): void {
  keep({ id: crypto.randomUUID(), at: Date.now(), to, tries: 0 });
}

/** Where to go on when no logout is owed (any more); null when it must be tried (again). */
export async function settleAlphaLogout(): Promise<After | null> {
  const owed = alphaLogoutOwed();
  if (!owed) return "/login";
  const back = new URLSearchParams(window.location.search).get("out") === owed.id;
  if (!back) {
    // Without the id only a code typed after the mark shows it, and `fresh` can say that once its 10 minutes lie after the mark.
    if (Date.now() - owed.at < NEWER_CODE_MS) return null;
    try { await askAlpha("fresh"); } catch { return null; }
    if (alphaLogoutOwed()?.id !== owed.id) return settleAlphaLogout();
  }
  unstored = null;
  try { window.localStorage.removeItem(LOGOUT_OWED); } catch { /* storage blocked */ }
  setStillOpen(false);
  if (back) window.history.replaceState(window.history.state, "", "/login");
  return owed.to;
}

/** Another tab wrote or removed the mark, or everything was cleared. */
export function onAlphaLogoutChange(changed: () => void): () => void {
  if (!alphaEntry()) return () => {};
  const heard = ({ key }: StorageEvent) => { if (key === LOGOUT_OWED || key === null) changed(); };
  window.addEventListener("storage", heard);
  return () => window.removeEventListener("storage", heard);
}

/** Cloudflare's login is still open, for the page that is open now. Outlives its new start when the account changes. */
let stillOpen = alphaLogoutOwed() !== null;
const watching = new Set<() => void>();
function setStillOpen(open: boolean): void {
  stillOpen = open;
  watching.forEach((look) => look());
}
export const alphaLoginStillOpen = (): boolean => stillOpen;
export function watchAlphaLogin(look: () => void): () => void {
  watching.add(look);
  const deaf = onAlphaLogoutChange(() => setStillOpen(alphaLogoutOwed() !== null));
  return () => { watching.delete(look); deaf(); };
}

/**
 * Leaves for Cloudflare's logout with the mark that is there; it never makes one. False when the logout can't be reached.
 * The question before it goes without cookies, so it ends nothing by itself.
 */
export async function leaveForAlphaLogout(): Promise<boolean> {
  const owed = alphaLogoutOwed();
  const href = owed ? alphaLogoutHref(`/login?out=${owed.id}`) : "/login";
  if (owed) {
    try {
      const answer = await fetch(href, {
        credentials: "omit", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(20_000),
      });
      if (answer.status >= 500) throw new Error("no logout now");
    } catch {
      setStillOpen(true);
      return false;
    }
  }
  const now = alphaLogoutOwed();
  const same = now !== null && now.id === owed?.id;
  if (same) keep({ ...now, tries: now.tries + 1 });
  // Gone, or another one: another tab has gone on meanwhile. /login looks again.
  window.location.replace(same ? href : "/login");
  return true;
}

/** Before deleting: the code of this very address was typed within the last 10 minutes. */
export async function confirmFreshAlphaLogin(email: string): Promise<void> {
  let address: string;
  try {
    ({ address } = await askAlpha("fresh"));
  } catch (error) {
    const code = error instanceof AlphaEntryError ? error.code : "try-again";
    if (code === "old-login" || code === "login-over") throw new AccountError("old login", "old_login");
    if (code === "no-connection") throw new AccountError(DELETION_COPY.offlineSubmit, "offline");
    if (code === "wait") throw new AccountError(alphaEntryText(error), "rate_limited");
    throw new AccountError(DELETION_COPY.requestFailed, "request_failed");
  }
  if (address !== email.trim().toLowerCase()) throw new AccountError("other login", "old_login");
}
