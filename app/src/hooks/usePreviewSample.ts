"use client";
import { useEffect, useState } from "react";
import type { LanguageCode } from "@/lib/content";
import type { PreviewSample } from "@/lib/appearance/previewSample";
import { useSettingsRowOpen } from "./useSettingsRowOpen";

/** The preview's word, loaded once the Appearance row opens. Null until then, and on any failure. */
export function usePreviewSample(lang: LanguageCode): PreviewSample | null {
  const open = useSettingsRowOpen();
  // Keyed by language: another language's word never shows, and reopening the row does not reload.
  const [state, publish] = useState<{ lang: LanguageCode; value: PreviewSample | null } | null>(null);
  const loaded = state?.lang === lang;
  useEffect(() => {
    if (!open || loaded) return;
    let live = true;
    void import("@/lib/appearance/previewSample")
      .then(({ loadPreviewSample }) => loadPreviewSample(lang))
      .then((value) => { if (live) publish({ lang, value }); }, () => { if (live) publish({ lang, value: null }); });
    return () => { live = false; };
  }, [lang, open, loaded]);
  return loaded ? state.value : null;
}
