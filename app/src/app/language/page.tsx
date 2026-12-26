"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  getStoredLanguage,
  type LanguageCode,
} from "@/lib/content";
import { subscribeAccountCourse } from "@/lib/accountCourse";
import { showToast } from "@/lib/toast";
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
 * Language selection has its own page.
 *
 * One tappable card per supported language. The mini-stat (words known) is
 * computed for the CURRENT language only: the course-state selector's Known
 * label count over its distinct words; other languages render name/code without
 * stats — selecting a language must never trigger cross-language content
 * loads.
 *
 * Tap: switchLanguageIfAllowed (G1 guest lock; when allowed it stores the
 * language and clears every in-memory content cache) +
 * scheduler.invalidate() (drops all replay caches) + redirect Home.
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

  useEffect(() => subscribeAccountCourse(() => setLang(getStoredLanguage())), []);

  useEffect(() => {
    if (!lang) return;
    let cancelled = false;
    setStat(null);
    loadCourseStateSummary(lang)
      .then((summary) => {
        if (cancelled) return;
        setStat(summary.totals.labelCounts);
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
      // The language is stored (content caches cleared) only when allowed.
      void switchLanguageIfAllowed(code, () => {
        invalidate(); // drops scheduler replay caches
        router.push("/");
      }).then((check) => {
        if (!check.allowed) setRefused(true);
      }).catch(() => showToast({ message: "Couldn’t save the language. Try again." }));
    },
    [router]
  );

  if (!lang) return null;
  if (refused) return <GuestSignInGate nextBuild={nextBuild} onBack={() => setRefused(false)} />;

  return <LanguagePageView lang={lang} stat={stat} nextBuild={nextBuild} onSelect={selectLanguage} />;
}
