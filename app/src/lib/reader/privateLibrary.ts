import { anySignal } from "../anySignal";
import { checkCurrent, denyReader, stillCurrent, type ReaderSnapshot } from "./readerAccess";
import { ReaderDenied } from "./verification";
import { fetchManifest, isPrivateDocumentId, manifestUrl, type DocumentManifest } from "./documentManifest";
import {
  fetchSection,
  isPrivateSectionId,
  parsePrivateSectionId,
  sectionUrl,
  type SectionFetch,
} from "./sectionSource";
import type { SectionPayload } from "./section";
import { admitsReaderLanguage, isReaderLang } from "./language";

export const READER_LIBRARY_ENDPOINT = "/api/reader/library";
/** Same deadline as the account client's requests (account.ts SUPABASE_DEADLINE_MS). */
export const READER_LIBRARY_DEADLINE_MS = 8_000;

/** A static export serves no private Reader API (next.config.ts pageExtensions;
 *  app/functions has none). Flip only together with a host that meets the
 *  reply table in classifyPrivateLibraryReply. */
export function readerPrivateApiServed(): boolean {
  return process.env.NEXT_PUBLIC_POLKU_STATIC_EXPORT !== "1";
}

export interface PrivateEntry {
  id: string;
  title: string;
  lang: string;
  bytes: number;
  sections: number;
}

export type PrivateLibraryResult =
  | { kind: "signedOut" }
  /** accountId: the identity a server reply confirmed, if any (the legacy notice fallback). */
  | { kind: "unavailable"; accountId: string | null }
  | { kind: "authorized"; entries: PrivateEntry[]; accountId: string | null; configured: boolean };

export interface PrivateLibraryReply {
  status: number;
  /** The request was redirected to this origin's /login (proxy.ts sign-in redirect). */
  signedOutRedirect: boolean;
  /** The parsed JSON body, or null when the body was not JSON or was not read. */
  payload: unknown;
}

function isPrivateEntry(value: unknown): value is PrivateEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<PrivateEntry>;
  return (
    typeof entry.id === "string" &&
    typeof entry.title === "string" &&
    typeof entry.lang === "string" &&
    admitsReaderLanguage(entry.lang) &&
    Number.isFinite(entry.bytes) &&
    Number.isFinite(entry.sections)
  );
}

export function classifyPrivateLibraryReply(
  reply: PrivateLibraryReply,
  localAccountId: string | null,
): PrivateLibraryResult {
  if (reply.signedOutRedirect) return { kind: "signedOut" };
  const { status, payload } = reply;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { kind: "unavailable", accountId: null };
  }
  if (status === 401 || status === 403) return { kind: "signedOut" };
  const body = payload as Record<string, unknown>;
  const accountId = typeof body.accountId === "string" && body.accountId.length > 0 ? body.accountId : null;
  if (accountId !== null && accountId !== localAccountId) return { kind: "signedOut" };
  if (body.signedIn !== true || status < 200 || status >= 300) {
    return { kind: "unavailable", accountId };
  }
  if (body.configured === false) {
    return Array.isArray(body.documents)
      ? { kind: "authorized", entries: [], accountId: localAccountId, configured: false }
      : { kind: "unavailable", accountId: null };
  }
  if (accountId === null) return { kind: "signedOut" };
  if (!Array.isArray(body.documents)) return { kind: "unavailable", accountId };
  return { kind: "authorized", entries: body.documents.filter(isPrivateEntry), accountId, configured: true };
}

function redirectTarget(response: Response): "login" | "foreign" | null {
  if (response.type === "opaqueredirect") return "login";
  const locationHeader = response.headers?.get("location");
  if (!response.redirected && !locationHeader) return null;
  try {
    const url = new URL(locationHeader ?? response.url, globalThis.location?.origin);
    if (typeof location !== "undefined" && url.origin !== location.origin) return "foreign";
    return url.pathname === "/login" || url.pathname === "/login/" ? "login" : null;
  } catch {
    return "foreign";
  }
}

/** Only cancellation by the caller returns null. A deadline is an outage. */
export async function fetchPrivateLibrary(
  localAccountId: string | null,
  signal: AbortSignal,
  deadlineMs = READER_LIBRARY_DEADLINE_MS,
): Promise<PrivateLibraryResult | null> {
  if (signal.aborted) return null;
  if (globalThis.navigator?.onLine === false) return { kind: "unavailable", accountId: null };
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), deadlineMs);
  try {
    const response = await fetch(READER_LIBRARY_ENDPOINT, {
      cache: "no-store",
      redirect: "manual",
      signal: anySignal([signal, deadline.signal]),
    });
    if (signal.aborted) return null;
    const target = redirectTarget(response);
    if (target !== null) {
      void response.body?.cancel().catch(() => {});
      return target === "login" ? { kind: "signedOut" } : { kind: "unavailable", accountId: null };
    }
    if(response.status===401 || response.status===403)return {kind:"signedOut"};
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (signal.aborted) return null;
    return classifyPrivateLibraryReply(
      { status: response.status, signedOutRedirect: false, payload },
      localAccountId,
    );
  } catch {
    return signal.aborted ? null : { kind: "unavailable", accountId: null };
  } finally {
    clearTimeout(timer);
  }
}

export function operation(s: ReaderSnapshot, signal: AbortSignal): ReaderSnapshot {
  return { ...s, signal: anySignal([s.signal, signal]) };
}

export async function accountShelf(s: ReaderSnapshot): Promise<PrivateLibraryResult | null> {
  if (!stillCurrent(s) || s.mode.kind !== "owner") return null;
  try {
    let result: PrivateLibraryResult | null;
    if (readerPrivateApiServed()) result = await fetchPrivateLibrary(s.accountId, s.signal);
    else {
      const adapter = await import("./staticPrivate");
      checkCurrent(s);
      const documents = await adapter.listMine(s);
      checkCurrent(s);
      result = classifyPrivateLibraryReply(
        {
          status: 200,
          signedOutRedirect: false,
          payload: { documents, signedIn: true, accountId: s.accountId },
        },
        s.accountId,
      );
    }
    if (!stillCurrent(s)) return null;
    if (result?.kind === "signedOut") denyReader(s);
    if (result?.kind === "authorized")
      result.entries = [
        ...new Map(
          result.entries
            .filter((e) => isPrivateDocumentId(e.id) && isReaderLang(e.lang))
            .map((e) => [e.id.toLowerCase(), e]),
        ).values(),
      ];
    return result;
  } catch (error) {
    if (!stillCurrent(s)) return null;
    if (error instanceof ReaderDenied) {
      denyReader(s);
      return { kind: "signedOut" };
    }
    return { kind: "unavailable", accountId: null };
  }
}

async function hosted<T>(s: ReaderSnapshot, url: string): Promise<T | null> {
  const response = await fetch(url, {
    cache: "no-store",
    redirect: "manual",
    signal: anySignal([s.signal, AbortSignal.timeout(READER_LIBRARY_DEADLINE_MS)]),
  });
  checkCurrent(s);
  const target = redirectTarget(response);
  if (target === "foreign") throw new Error("Unavailable");
  if (target === "login" || response.type === "opaqueredirect" || [401, 403].includes(response.status))
    throw new ReaderDenied();
  if (response.status === 404 || response.status === 400) return null;
  if (!response.ok) throw new Error("Unavailable");
  if (response.headers.get("X-Reader-Account") !== s.accountId) throw new ReaderDenied();
  const data = await response.json();
  checkCurrent(s);
  return data;
}

export async function readerManifest(s: ReaderSnapshot, id: string): Promise<DocumentManifest | null> {
  if (!stillCurrent(s)) return null;
  try {
    let manifest: DocumentManifest | null;
    if (!isPrivateDocumentId(id)) manifest = await fetchManifest(id, s.signal);
    else {
      if (s.mode.kind !== "owner" || globalThis.navigator?.onLine === false) return null;
      manifest = readerPrivateApiServed()
        ? await hosted<DocumentManifest>(s, manifestUrl(id))
        : await (await import("./staticPrivate")).manifestFor(s, id);
    }
    checkCurrent(s);
    if (manifest?.id !== id || !admitsReaderLanguage(manifest.lang) || !Array.isArray(manifest.sections) || !manifest.sections.every(entry=>typeof entry?.id==="string"))
      return null;
    if (
      isPrivateDocumentId(id) &&
      (!isReaderLang(manifest.lang) ||
        !manifest.sections.every(
          (entry) => entry.id === id + "-" + entry.order && parsePrivateSectionId(entry.id),
        ))
    )
      return null;
    return manifest;
  } catch (error) {
    if (error instanceof ReaderDenied) denyReader(s);
    return null;
  }
}

export async function readerSection(
  s: ReaderSnapshot,
  id: string,
  manifest: DocumentManifest | null,
): Promise<SectionFetch> {
  checkCurrent(s);
  if (!isPrivateSectionId(id)) return fetchSection(id, s.signal);
  if (s.mode.kind !== "owner" || !parsePrivateSectionId(id)) return { kind: "missing" };
  if (!manifest || globalThis.navigator?.onLine === false) return { kind: "failed" };
  if (!manifest.sections.some((entry) => entry.id === id)) return { kind: "missing" };
  try {
    const section = readerPrivateApiServed()
      ? await hosted<SectionPayload>(s, sectionUrl(id))
      : await (await import("./staticPrivate")).sectionFor(s, id);
    checkCurrent(s);
    if (section?.id !== id || section.lang !== manifest.lang) return { kind: "missing" };
    return { kind: "ready", section };
  } catch (error) {
    if (error instanceof ReaderDenied) denyReader(s);
    return { kind: "failed" };
  }
}
