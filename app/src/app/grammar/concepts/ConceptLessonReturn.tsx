"use client";

/**
 * "Back to the lesson" on a concept page that a Guided lesson opened, and the
 * move to the section its link named (Guided slice atom O3a).
 *
 * The session writes the way back (its own address) before "More" leaves it.
 * Back opens that address, where the session resumes from its checkpoint: the
 * same item, nothing asked again. The way back is kept for the tab, so a
 * reload of this page keeps it. It is the active learner's own (product and
 * account): after a sign-out and another sign-in in the same tab, the page
 * shows no way back to the earlier learner's lesson.
 */

import { useRouter } from "next/navigation";
import { useEffect, useState, type MouseEvent } from "react";
import type { GrammarCatalog } from "@/lib/grammarCatalog";
import { getActiveAccountId } from "@/lib/localNamespace";
import { PRODUCT } from "@/lib/product";
import lk from "@/components/LakelandGrammar.module.css";
import { anchorFromHash, clearLessonReturn, readLessonReturn, resolveConceptAnchor, tabReturnStore, type LessonReturnOwner } from "./conceptAnchors";

/** The learner active in this tab: the owner the Guided lesson wrote its way back for (`deps.owner()`). */
export function activeLessonReturnOwner(): LessonReturnOwner {
  return { product: PRODUCT.id, accountId: getActiveAccountId() };
}

/** The way back this page shows: the active learner's own, for this concept, or null. */
export function shownLessonReturn(conceptId: string): string | null {
  return readLessonReturn(tabReturnStore(), activeLessonReturnOwner(), conceptId)?.href ?? null;
}

// Copy (SL-37): "Back to the lesson".
export function ConceptLessonReturnView({ href, onResume }: { href: string; onResume: (href: string) => void }) {
  return (
    <a
      data-concept-lesson-return=""
      href={href}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        // A plain click resumes in this tab; a modified click is left to the browser.
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onResume(href);
      }}
      className={`${lk.helpAction} ${lk.conceptLessonReturn}`}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      Back to the lesson
    </a>
  );
}

/** Shows the control when this concept page was opened from a lesson in this tab. */
export function ConceptLessonReturn({ conceptId }: { conceptId: string }) {
  const router = useRouter();
  const [href, setHref] = useState<string | null>(null);
  useEffect(() => {
    // A browser that refuses tab storage gives no store: the page then has no way back to show.
    // An account change remounts the page (AccountLocalStateBoundary), so this reads for the new learner.
    setHref(shownLessonReturn(conceptId));
  }, [conceptId]);
  if (!href) return null;
  return (
    <ConceptLessonReturnView
      href={href}
      onResume={(target) => {
        // Clearing cannot stop the way back: a store that has gone is skipped.
        clearLessonReturn(tabReturnStore(), activeLessonReturnOwner());
        router.push(target);
      }}
    />
  );
}

/** Moves a ready concept page to the section its address names, and again when the hash changes. */
export function useConceptAnchor(catalog: GrammarCatalog | null, conceptId: string): void {
  useEffect(() => {
    if (!catalog) return;
    const go = () => {
      const sectionId = resolveConceptAnchor(catalog, conceptId, anchorFromHash(window.location.hash));
      const section = sectionId ? document.getElementById(sectionId) : null;
      if (!section) return;
      // No animated scroll: the section is simply where the page opens.
      section.scrollIntoView({ block: "start", behavior: "auto" });
      section.focus({ preventScroll: true });
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, [catalog, conceptId]);
}
