"use client";

import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { watchCardFit } from "@/lib/cardFitDom";
import { fitOptions, optionLine, optionMeanings, type OptionFit } from "@/lib/optionFit";
import { textScale } from "@/lib/textScale";

/**
 * Fits the options of a choose step to one line (lib/optionFit.ts holds the rule), before paint, and again when the
 * buttons change width, a font loads or the appearance changes. A meaning may lose meanings from its end; a word
 * (`cut` false) only shrinks. `articles` are the English articles drawn before the options (when `cut` is true):
 * the probe measures each one as it is drawn, plus the text, while `drawn` and `rest` stay plain text. Returns the
 * size and, for each option, the text drawn and the rest of it.
 */
export function useOptionFit(
  group: RefObject<HTMLElement | null>,
  options: readonly string[],
  { cut, textClass, probeClass, articles }: {
    cut: boolean;
    textClass: string;
    probeClass: string;
    articles?: readonly (string | null | undefined)[];
  },
): { size: number | null; drawn: { text: string; rest: string }[] } {
  const optionsKey = options.join("\u0000");
  const articlesKey = (articles ?? []).map((article) => article ?? "").join("\u0000");
  const key = `${cut}\u0000${articlesKey}\u0000${optionsKey}`;
  const meanings = useMemo(
    () => (optionsKey === "" ? [] : optionsKey.split("\u0000").map((option) => (cut ? optionMeanings(option) : [option]))),
    [optionsKey, cut],
  );
  const articleList = useMemo(
    () => (articlesKey === "" ? [] : articlesKey.split("\u0000").map((article) => article || null)),
    [articlesKey],
  );
  const [fitted, setFitted] = useState<(OptionFit & { key: string }) | null>(null);
  useLayoutEffect(() => {
    const node = group.current;
    if (!node || typeof node.querySelectorAll !== "function" || typeof document === "undefined") return;
    let live = true;
    const fit = () => {
      if (!live) return;
      const slots = Array.from(node.querySelectorAll<HTMLElement>(`:scope > button > .${textClass}`));
      const slot = slots[0];
      if (!slot || slots.length !== meanings.length) return;
      const room = slot.getBoundingClientRect().width;
      if (!(room > 0)) return; // hidden, or not laid out yet
      const probe = document.createElement("span");
      probe.className = probeClass;
      slot.append(probe);
      const paint = (option: number, text: string) => {
        const article = cut ? articleList[option] : null;
        if (!article) {
          probe.textContent = text;
          return;
        }
        const mark = document.createElement("span");
        mark.dataset.englishArticle = "";
        mark.textContent = `${article} `;
        probe.replaceChildren(mark, text);
      };
      try {
        const seen = parseFloat(getComputedStyle(probe).fontSize);
        if (!(seen > 0)) return;
        // With text scaling the size read is multiplied: written back as it is, the options were drawn larger still.
        const scale = textScale(probe, seen);
        const max = scale === 1 ? seen : Math.round((seen / scale) * 100) / 100;
        const next = fitOptions({
          options: meanings,
          max,
          fits: (option, count, size) => {
            probe.style.fontSize = `${size}px`;
            // A word is measured as it is drawn: its own face and language runs.
            if (cut) paint(option, optionLine(meanings[option].slice(0, count)));
            else probe.replaceChildren(slots[option].firstElementChild?.cloneNode(true) ?? meanings[option][0]);
            return probe.getBoundingClientRect().width <= room;
          },
        });
        setFitted((previous) =>
          previous?.key === key && previous.size === next.size && previous.kept.join() === next.kept.join()
            ? previous
            : { ...next, key },
        );
      } finally {
        probe.remove();
      }
    };
    fit();
    const stop = watchCardFit(node, { resize: fit, change: fit });
    return () => {
      live = false;
      stop();
    };
  }, [group, key, cut, meanings, articleList, textClass, probeClass]);
  const current = fitted?.key === key ? fitted : null;
  return {
    size: current?.size ?? null,
    drawn: meanings.map((option, index) => {
      const count = current?.kept[index] ?? option.length;
      const text = optionLine(option.slice(0, count));
      return { text, rest: optionLine(option).slice(text.length) };
    }),
  };
}
