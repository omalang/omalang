import { useEffect, useState } from "react";

/**
 * Whether the Library opened this visit to Search: its way back then says
 * "Library", else "Home". The mark sits on the visit's own entry in the
 * browser's history, beside what Next keeps there, so Back and Forward find it.
 */
const MARK = "polkuSearchFromLibrary";
let opening = false;
const forget = () => { opening = false; };

/** The Library's link to Search was followed; the next Search page takes this up. */
export function openSearchFromLibrary(): void {
  opening = true;
  // Back or Forward instead: that Search page is an older visit.
  window.addEventListener("popstate", forget, { once: true });
}

const marked = () => window.history.state?.[MARK] === true;

/** What Search passes when it rewrites its own address: only the mark, so Next adds its part. */
export function searchVisitState(): Record<string, true> | null {
  return marked() ? { [MARK]: true } : null;
}

export function useSearchOpenedFromLibrary(): boolean {
  // While the page is first drawn its history entry may not exist yet.
  const [fromLibrary, setFromLibrary] = useState(() => typeof window !== "undefined" && (opening || marked()));
  useEffect(() => {
    if (opening) window.history.replaceState({ ...window.history.state, [MARK]: true }, "");
    forget();
    // Straight from one visit to another, the page can stay mounted.
    const moved = () => { if (/^\/search\/?$/.test(window.location.pathname)) setFromLibrary(marked()); };
    window.addEventListener("popstate", moved);
    return () => window.removeEventListener("popstate", moved);
  }, []);
  return fromLibrary;
}
