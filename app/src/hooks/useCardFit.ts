"use client";

import { useLayoutEffect, type RefObject } from "react";
import { fitCardWord, watchCardFit, type CardFitMetrics } from "@/lib/cardFitDom";

function readMetrics(node: Element): CardFitMetrics {
  const style = getComputedStyle(node);
  return { fontSize: parseFloat(style.fontSize) || 0, minHeight: parseFloat(style.minHeight) || 0 };
}

/**
 * Keeps a card's face word inside its column (lib/cardFit.ts holds the rule):
 * fitted before paint, and again when the column's width changes, a font loads
 * or the appearance changes. `key` names the text, so a new word fits afresh.
 * The size is set on the word itself (not state), so a render never undoes it.
 */
export function useCardFit(slot: RefObject<HTMLElement | null>, word: RefObject<HTMLElement | null>, key: string): void {
  useLayoutEffect(() => {
    const wordNode = word.current;
    if (!wordNode) return;
    // The meaning span's layout effect can run before React attaches the row ref.
    const slotNode = slot.current ?? wordNode.parentElement;
    if (!slotNode) return;
    let live = true;
    let last = -1;
    const fit = (force: boolean) => {
      if (!live) return;
      const width = slotNode.clientWidth;
      if (!force && width === last) return;
      last = width;
      fitCardWord(wordNode, width, () => readMetrics(wordNode));
    };
    fit(true);
    const stop = watchCardFit(slotNode, { resize: () => fit(false), change: () => fit(true) });
    return () => {
      live = false;
      stop();
    };
  }, [slot, word, key]);
}
