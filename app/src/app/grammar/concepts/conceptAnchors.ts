/**
 * Anchors of the grammar reference: a link can open one section of a concept page, and a page opened
 * from a lesson knows the way back to it.
 *
 * A concept page has one section per facet, whose DOM id is the facet's
 * anchor. A lesson chunk (a step) teaches one facet, so a chunk's section is
 * its facet's section. A reference names a section by the facet's anchor, by
 * the facet id, or by a step id of one of the concept's lessons (the compiled
 * Guided file uses the step id), alone or as `<lesson id>:<step id>`.
 *
 * Pure: no store, no flag, no network. The storage of the way back is passed in.
 */
import type { GrammarCatalog } from "@/lib/grammarCatalog";

export interface ConceptSection {
  /** The section's DOM id on the concept page: the facet's anchor. */
  sectionId: string;
  facetId: string;
  /** The chunks that teach this facet, as `<lesson id>:<step id>`, in lesson order. */
  steps: Array<{ lessonId: string; stepId: string }>;
}

/** The sections of a concept page, in the page's order. Empty for an unknown concept. */
export function conceptSections(catalog: GrammarCatalog, conceptId: string): ConceptSection[] {
  const concept = catalog.concepts.find((entry) => entry.conceptId === conceptId);
  if (!concept) return [];
  const lessons = catalog.lessons.filter((lesson) => lesson.conceptId === conceptId);
  return concept.explanation.facets.map((facet) => ({
    sectionId: facet.anchor,
    facetId: facet.facetId,
    steps: lessons.flatMap((lesson) =>
      lesson.steps.filter((step) => step.facetId === facet.facetId).map((step) => ({ lessonId: lesson.lessonId, stepId: step.stepId }))
    ),
  }));
}

/**
 * The DOM id of the section an anchor names, or null. The same anchor always
 * gives the same section: an exact section id wins, then a facet id, then a
 * `<lesson id>:<step id>` pair, then a bare step id (the first lesson's, when
 * two lessons of the concept share a step id).
 */
export function resolveConceptAnchor(catalog: GrammarCatalog, conceptId: string, anchor: string): string | null {
  if (!anchor) return null;
  const sections = conceptSections(catalog, conceptId);
  const direct = sections.find((section) => section.sectionId === anchor) ?? sections.find((section) => section.facetId === anchor);
  if (direct) return direct.sectionId;
  const paired = sections.find((section) => section.steps.some((step) => `${step.lessonId}:${step.stepId}` === anchor));
  if (paired) return paired.sectionId;
  return sections.find((section) => section.steps.some((step) => step.stepId === anchor))?.sectionId ?? null;
}

/** The anchor in a location hash ("#c1"), decoded; empty when there is none or it is malformed. */
export function anchorFromHash(hash: string): string {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

/** The address of one section of a concept page. */
export function conceptReferenceHref(conceptId: string, anchor: string): string {
  const base = `/grammar/concepts/${encodeURIComponent(conceptId)}`;
  return anchor ? `${base}#${encodeURIComponent(anchor)}` : base;
}

// ── The way back to the lesson ───────────────────────────────────────────

/**
 * Session storage: the lesson is left and resumed in the same tab, and a
 * reload keeps the way back. One record per learner, under
 * `<prefix>:<product>:<account>`, so a learner who signs in later in the same
 * tab never sees where another learner was. The old tab-wide record
 * (`polku-guided-lesson-return-v1`) is never read.
 */
export const LESSON_RETURN_PREFIX = "polku-guided-lesson-return-v2";

/** The learner a way back belongs to: the Guided runtime's owner (product and account). */
export interface LessonReturnOwner {
  product: string;
  accountId: string;
}

export function lessonReturnKey(owner: LessonReturnOwner): string {
  return `${LESSON_RETURN_PREFIX}:${owner.product}:${owner.accountId}`;
}

export interface LessonReturn {
  /** The session's own address; opening it resumes the session from its checkpoint. */
  href: string;
  /** The concept page the lesson opened. The way back shows on that page only. */
  conceptId: string;
}

type ReturnStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Only a word session's own address is a way back: a path under /session/,
 * with no scheme, host, backslash or parent segment. Anything else is ignored,
 * so a stored value can never send the learner out of the app.
 */
export function lessonReturnHref(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 600) return null;
  if (!value.startsWith("/session/") || value.includes("//") || value.includes("\\") || value.includes("..")) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

/**
 * The tab's own store, or null when the browser refuses it. Reading
 * `window.sessionStorage` can itself throw (storage blocked for the site), so
 * the property is read here and nowhere else. Without a store there is no way
 * back to show, and the page works as it does when opened on its own.
 */
export function tabReturnStore(): ReturnStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** Called by the session before "More" leaves it, for the learner it belongs to. */
export function writeLessonReturn(store: ReturnStore | null, owner: LessonReturnOwner, value: LessonReturn): boolean {
  const href = lessonReturnHref(value.href);
  if (!store || !href || !value.conceptId) return false;
  try {
    store.setItem(lessonReturnKey(owner), JSON.stringify({ owner: { product: owner.product, accountId: owner.accountId }, href, conceptId: value.conceptId }));
    return true;
  } catch {
    return false;
  }
}

/** This learner's way back for this concept page, or null. Another learner's record is never read. */
export function readLessonReturn(store: ReturnStore | null, owner: LessonReturnOwner, conceptId: string): LessonReturn | null {
  if (!store) return null;
  let raw: string | null;
  try {
    raw = store.getItem(lessonReturnKey(owner));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    const by = parsed?.owner as Record<string, unknown> | undefined;
    if (by?.product !== owner.product || by?.accountId !== owner.accountId) return null;
    const href = lessonReturnHref(parsed?.href);
    if (!href || parsed?.conceptId !== conceptId) return null;
    return { href, conceptId };
  } catch {
    return null;
  }
}

export function clearLessonReturn(store: ReturnStore | null, owner: LessonReturnOwner): void {
  try {
    store?.removeItem(lessonReturnKey(owner));
  } catch {
    // A store that cannot be written keeps nothing to clear.
  }
}
