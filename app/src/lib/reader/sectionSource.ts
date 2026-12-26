import type { SectionPayload } from "./section";

/**
 * Decide where a section comes from, and fetch it.
 *
 * Two kinds of section exist and they are served differently for a reason that
 * is not a technical detail:
 *
 *   PUBLIC   `doc-001`  a static file under /sections, built at deploy time.
 *                       CC BY text, identical for everyone, cacheable.
 *   PRIVATE  `<uuid>-4` derived per request from the source text on the
 *                       account, and never stored. A section payload contains
 *                       the book's own prose, so a stored one would be a second
 *                       copy of a book we have no business keeping.
 *
 * The id shape decides. A private section is addressed by its document's UUID,
 * so a UUID prefix is the discriminator -- which means no wasted request
 * probing the static path first, and no chance of a public id accidentally
 * reaching the authenticated endpoint.
 */

const PRIVATE_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function isPrivateSectionId(sectionId: string): boolean {
  return PRIVATE_PREFIX.test(sectionId) && sectionId[36] === "-";
}

export function parsePrivateSectionId(id: string) {
  if (!isPrivateSectionId(id)) return null;
  const suffix = id.slice(37);
  if (!/^[1-9][0-9]{0,9}$/.test(suffix) || Number(suffix) > 2147483647) return null;
  return { documentId: id.slice(0, 36), position: Number(suffix) };
}

export function sectionUrl(sectionId: string): string {
  return isPrivateSectionId(sectionId)
    ? `/api/reader/section/${encodeURIComponent(sectionId)}`
    : `/sections/${encodeURIComponent(sectionId)}.json`;
}

export type SectionFetch =
  | { kind: "ready"; section: SectionPayload }
  | { kind: "missing" }
  /** The request reached us and went wrong. Worth retrying; a 404 is not. */
  | { kind: "failed" }
  | { kind: "unauthenticated" };

/**
 * A private section returns 401 when the session has lapsed, and that is worth
 * distinguishing from a section that does not exist: telling someone their own
 * book is missing when they have merely been signed out sends them looking for
 * the wrong problem.
 *
 * A server error is worth distinguishing too, in the other direction. "Not
 * available" invites the reader to give up on a section that is still there;
 * a failure invites them to try again, which is the action that works.
 */
export async function fetchSection(sectionId: string, signal?: AbortSignal): Promise<SectionFetch> {
  if (process.env.NEXT_PUBLIC_POLKU_STATIC_EXPORT === "1" && PRIVATE_PREFIX.test(sectionId)) {
    return { kind: "missing" };
  }
  if (isPrivateSectionId(sectionId)) {
    // All private payloads require the current-account adapter.
    return parsePrivateSectionId(sectionId) ? { kind: "unauthenticated" } : { kind: "missing" };
  }
  const response = await fetch(sectionUrl(sectionId), { signal });
  if (response.status === 401) return { kind: "unauthenticated" };
  // 404 is the section itself saying it does not exist, and 400 is this id
  // never having been one. Everything else non-ok is our failure, not theirs.
  if (response.status === 404 || response.status === 400) return { kind: "missing" };
  if (!response.ok) return { kind: "failed" };
  const payload = (await response.json()) as SectionPayload | null;
  return payload ? { kind: "ready", section: payload } : { kind: "missing" };
}
