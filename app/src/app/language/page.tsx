"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  getStoredLanguage,
  type LanguageCode,
} from "@/lib/content";
import { switchLanguageIfAllowed } from "@/lib/guestLanguageLock";
import { invalidate } from "@/lib/scheduler";
import { loadCourseStateSummary } from "@/lib/courseState";
import {
  type LanguageProgress,
} from "@/lib/languageProgress";
import { useNextBuild } from "@/hooks/useNextBuild";
import { LanguagePageView } from "./LanguagePageView";
import { GuestSignInGate } from "@/components/GuestSignInGate";

/**
 * Choose a course language. Each supported language has a card that can show the learner's
 * known-word count.
 */

export default function LanguagePage() {
  const router = useRouter();
  const nextBuild = useNextBuild();
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [stat, setStat] = useState<LanguageProgress | null>(null);
  const [refused, setRefused] = useState(false);

  useEffect(() => {
    setLang(getStoredLanguage());
  }, []);

  useEffect(() => {
    if (!lang) return;
    let cancelled = false;
    setStat(null);
    loadCourseStateSummary(lang)
      .then((summary) => {
        if (cancelled) return;
        setStat({ known: summary.totals.labelCounts.known });
      })
      .catch(() => {
        // Stats are decorative here — the card still renders without them.
      });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  const selectLanguage = useCallback(
    (code: LanguageCode) => {
      // G1: the language is stored (content caches cleared) only when allowed.
      void switchLanguageIfAllowed(code, () => {
        invalidate(); // drops scheduler replay caches
        router.push("/");
      }).then((check) => {
        if (!check.allowed) setRefused(true);
      });
    },
    [router]
  );

  if (!lang) return null;
  if (refused) return <GuestSignInGate nextBuild={nextBuild} onBack={() => setRefused(false)} />;

  return <LanguagePageView lang={lang} stat={stat} nextBuild={nextBuild} onSelect={selectLanguage} />;
}
