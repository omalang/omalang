"use client";
import { useEffect, useState } from "react";
import type { LanguageCode } from "@/lib/content";
import { useSettingsRowOpen } from "./useSettingsRowOpen";

/** What is due now, words, sentences and grammar, counted exactly as Home counts it (reviewParts.ts). Null until the row opens, while loading, and on any failure. Reads only. */
export function useDueTotal(lang: LanguageCode): number | null {
  const open = useSettingsRowOpen();
  // Keyed by language, so another language's count never shows. Re-read on each open (a sync or a clock adjustment may have moved it).
  const [state, publish] = useState<{ lang: LanguageCode; total: number | null } | null>(null);
  useEffect(() => {
    if (!open) {
      publish(null);
      return;
    }
    let live = true;
    void import("@/lib/reviewParts")
      .then(({ dueTotal }) => dueTotal(lang))
      .then((total) => { if (live) publish({ lang, total }); }, () => { if (live) publish({ lang, total: null }); });
    return () => { live = false; };
  }, [lang, open]);
  return state?.lang === lang ? state.total : null;
}
