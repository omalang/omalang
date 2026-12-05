/**
 * What a section request is allowed to do to the page it came back to.
 *
 * Three separate things used to be conflated into "missing": a section that
 * does not exist, a request that failed, and a request the reader themselves
 * cancelled by navigating on. They need different answers — the first is a
 * dead link, the second deserves Retry, and the third deserves nothing at all,
 * because a cancelled request must never repaint the section that replaced it
 * or write its address as the reader's position.
 *
 * Kept out of the page component so the ownership rules can be tested without a
 * DOM: they are the rules a late response is judged by, not layout.
 */

import type { SectionFetch } from "./sectionSource";
import type { SectionPayload } from "./section";

export type SectionLoadState =
  | { kind: "loading" }
  | { kind: "missing" }
  /** The fetch itself failed — offline, a server error, an unreadable body. */
  | { kind: "failed" }
  // A private section behind a lapsed session is not a missing section, and
  // saying so sends the reader looking for the wrong problem.
  | { kind: "unauthenticated" }
  | { kind: "ready"; section: SectionPayload };

/**
 * An aborted request is not an error the reader should hear about: it is the
 * previous section letting go after they asked for a different one. Browsers
 * report it as a DOMException named AbortError; `signal.aborted` is checked
 * alongside because a cancelled request can also reject for another reason on
 * the way out.
 */
export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

/** What a rejected section fetch means, or null when it means nothing. */
export function stateForRejection(
  error: unknown,
  signal?: AbortSignal
): SectionLoadState | null {
  if (isAbortError(error, signal)) return null;
  return { kind: "failed" };
}

/** The fetch result as a page state. Total, so a new result kind cannot slip through. */
export function stateForResult(result: SectionFetch): SectionLoadState {
  switch (result.kind) {
    case "ready":
      return { kind: "ready", section: result.section };
    case "unauthenticated":
      return { kind: "unauthenticated" };
    case "failed":
      return { kind: "failed" };
    default:
      return { kind: "missing" };
  }
}

/**
 * Whether a result may touch the page: only when it answers the route that is
 * open now. Both halves matter — the id guards a response that outlived its
 * route, and the sequence guards two requests for the SAME id where an earlier
 * one lands last.
 */
export function ownsResult(
  requested: { sectionId: string; sequence: number },
  current: { sectionId: string | null; sequence: number },
  signal?: AbortSignal
): boolean {
  return (
    !signal?.aborted &&
    requested.sectionId === current.sectionId &&
    requested.sequence === current.sequence
  );
}

/**
 * The bookmark a load has earned, or null when it has earned none.
 *
 * ONLY a section that actually loaded is worth remembering. Writing the address
 * on navigation meant a mistyped link, a signed-out private section or a failed
 * fetch all became "where you left off", so returning to the book reopened the
 * thing that had just refused to open.
 */
export function bookmarkAfterLoad(
  state: SectionLoadState,
  sectionId: string | null,
  documentId: string | null
): { documentId: string; sectionId: string } | null {
  if (state.kind !== "ready" || !sectionId || !documentId) return null;
  return { documentId, sectionId };
}
