"use client";

import { useLayoutEffect, type RefObject } from "react";
import { fitCardWord, watchCardFit, type CardFitMetrics } from "@/lib/cardFitDom";

function readMetrics(node: Element): CardFitMetrics {
  const style = getComputedStyle(node);
  return { fontSize: parseFloat(style.fontSize) || 0, minHeight: parseFloat(style.minHeight) || 0 };
}

/** The column's width as drawn. `clientWidth` is rounded: in a column of 291.6 px it says 292, and a word of 291.8 px breaks. */
export function columnWidth(node: Pick<HTMLElement, "clientWidth" | "getBoundingClientRect">): number {
  return Math.min(node.clientWidth, node.getBoundingClientRect().width);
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
      const width = columnWidth(slotNode);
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

/**
 * The lines of a card with several meanings: each is fitted by the same rule, then all take the size of the smallest,
 * so line 2 has the size of line 1. `selector` names the lines inside `block`.
 */
export function useCardFitLines(block: RefObject<HTMLElement | null>, selector: string, key: string, on: boolean): void {
  useLayoutEffect(() => {
    const node = block.current;
    if (!on || !node) return;
    let live = true;
    let last = -1;
    const fit = (force: boolean) => {
      if (!live) return;
      const width = columnWidth(node);
      if (!force && width === last) return;
      last = width;
      const lines = Array.from(node.querySelectorAll<HTMLElement>(selector));
      const sizes = lines.map((line) => fitCardWord(line, width, () => readMetrics(line))?.size ?? 0).filter((size) => size > 0);
      const size = Math.min(...sizes);
      if (sizes.every((one) => one === size)) return;
      for (const line of lines) {
        line.style.fontSize = `${size}px`;
        line.dataset.fit ??= "shrunk";
      }
    };
    fit(true);
    const stop = watchCardFit(node, { resize: () => fit(false), change: () => fit(true) });
    return () => {
      live = false;
      stop();
    };
  }, [block, selector, key, on]);
}
