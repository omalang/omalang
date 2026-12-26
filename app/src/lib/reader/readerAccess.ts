import type { AccountLocalAccess } from "@/components/AccountLocalStateBoundary";
import { ownSnapshot, personalPort } from "../ownConnection";
import { isGuestProduct } from "../guestProduct";
import { ANONYMOUS_ACCOUNT_ID, getActiveAccountId } from "../localNamespace";
import { PRODUCT, OMALANG_SAMPLE_BUILD } from "../product";
import { admitsReaderLanguage, isReaderAvailable, isReaderLang } from "./availability";
import { visitorPage } from "./publicPaths";
import type { Lang } from "./types";

export type ReaderMode =
  | { kind: "owner"; accountId: string }
  | { kind: "local"; accountId: string }
  | { kind: "visitor" }
  | { kind: "denied" }
  | { kind: "pending" };
type Route = { configured: boolean; guest: boolean; private?: boolean; pathname?: string };

// A boundary value lives for exactly one verified generation. Revocation must
// survive leaving Reader and coming back before the boundary has changed.
const denied = new WeakSet<AccountLocalAccess>();
const observers = new Set<() => void>();
export function observeDenials(fn: () => void) {
  observers.add(fn);
  return () => {
    observers.delete(fn);
  };
}

export function visitorEnabled(configured: boolean) {
  return configured && PRODUCT.id === "omalang" && !OMALANG_SAMPLE_BUILD && isReaderAvailable();
}

export function visitorLanguage(stored: string | null): Lang | null {
  const language = stored ?? PRODUCT.languageAllowlist.find(isReaderLang);
  return language && isReaderLang(language) && admitsReaderLanguage(language) ? language : null;
}

export function readerMode(access: AccountLocalAccess, route: Route): ReaderMode {
  if (
    access.isCurrent?.() === false ||
    denied.has(access) ||
    access.status === "failed" || (access.status === "signedOut" && !access.namespaceReady)
  )
    return { kind: "denied" };
  if (!access.namespaceReady || access.status === "pending") return { kind: "pending" };
  const id = access.accountId;
  if (access.status === "signedOut" && id === ANONYMOUS_ACCOUNT_ID &&
      getActiveAccountId() === id && !route.private && route.pathname &&
      visitorPage(route.pathname) && visitorEnabled(route.configured)) return { kind: "visitor" };
  if (access.status !== "authorized" || !id || getActiveAccountId() !== id) return { kind: "denied" };
  if (id.startsWith("own:") || (personalPort() && id !== ANONYMOUS_ACCOUNT_ID)) {
    return !route.private && access.isCurrent?.() && ownSnapshot()?.owner?.account === id
      ? { kind: "local", accountId: id } : { kind: "denied" };
  }
  if (route.configured && id !== ANONYMOUS_ACCOUNT_ID) return { kind: "owner", accountId: id };
  if (
    !route.private &&
    id === ANONYMOUS_ACCOUNT_ID &&
    (!route.configured || (isGuestProduct(PRODUCT.id) && route.guest))
  )
    return { kind: "local", accountId: id };
  return { kind: "denied" };
}

export function captureReader(access: AccountLocalAccess, route: Route) {
  const mode = readerMode(access, route);
  const controller = new AbortController();
  const snapshot = {
    mode,
    route,
    access,
    product: PRODUCT.id,
    generation: access.generation,
    accountId: mode.kind === "owner" || mode.kind === "local" ? mode.accountId : ANONYMOUS_ACCOUNT_ID,
    controller,
    signal: controller.signal,
  };
  return snapshot;
}
export type ReaderSnapshot = ReturnType<typeof captureReader>;
// Separate from stillCurrent, which authorizes C1 local and private operations.
export function currentVisitor(s: ReaderSnapshot) {
  return s.mode.kind === "visitor" && !s.signal.aborted && s.generation === s.access.generation &&
    readerMode(s.access, s.route).kind === "visitor" &&
    (typeof window === "undefined" || window.location.pathname.replace(/\/$/, "") === s.route.pathname);
}

export function stillCurrent(s: ReaderSnapshot) {
  return (
    !s.signal.aborted &&
    !denied.has(s.access) &&
    s.access.isCurrent?.() !== false &&
    s.generation === s.access.generation &&
    s.product === PRODUCT.id &&
    (s.mode.kind === "owner" || s.mode.kind === "local") &&
    (!s.accountId.startsWith("own:") || (s.mode.kind === "local" && readerMode(s.access, s.route).kind === "local")) &&
    getActiveAccountId() === s.accountId
  );
}
export function checkCurrent(s: ReaderSnapshot) {
  if (!stillCurrent(s)) throw new DOMException("Cancelled", "AbortError");
}
export function denyReader(s: ReaderSnapshot) {
  if (!stillCurrent(s)) return;
  denied.add(s.access);
  s.controller.abort();
  observers.forEach((fn) => fn());
}
