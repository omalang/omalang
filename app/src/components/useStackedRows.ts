import { useLayoutEffect, type RefObject } from "react";

/**
 * Marks each row whose meaning moved under its word (data-stacked), so that
 * meaning aligns left; on the word's line it sits flush right. The wrap
 * itself is CSS (flex-wrap): this only reads where the meaning landed, again
 * whenever the list changes size (a font swap, text size, rotation).
 */
export function useStackedRows(list: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const section = list.current;
    if (!section) return;
    const mark = () => {
      for (const row of section.querySelectorAll<HTMLElement>("[data-lk-word-row]")) {
        const [word, meaning] = [row.children[0], row.children[1]];
        if (!word || !meaning) continue;
        row.toggleAttribute("data-stacked", meaning.getBoundingClientRect().top >= word.getBoundingClientRect().bottom - 1);
      }
    };
    mark();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(mark);
    observer.observe(section);
    return () => observer.disconnect();
  });
}
