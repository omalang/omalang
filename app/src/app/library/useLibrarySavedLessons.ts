"use client";

import { useEffect, useState } from "react";
import type { SavedLessonCoverage } from "@/lib/offline/webSavedParts";
import { getStoredOfflineEnabled, subscribeOfflineEnabled } from "@/lib/settings";

export function sameSavedCoverage(a: SavedLessonCoverage, b: SavedLessonCoverage): boolean {
  if (a === b) return true;
  if (!a || !b || a === "whole" || b === "whole" || a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

type Snapshot = { lang: string; version: string; coverage: SavedLessonCoverage };

export function useLibrarySavedLessons(lang: string | null, version: string | null): SavedLessonCoverage {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);

  useEffect(() => {
    setSnapshot(null);
    if (!lang || !version || typeof window === "undefined") return;
    let generation = 0;
    let detach: (() => void) | undefined;

    function stop() {
      generation++;
      detach?.();
      detach = undefined;
    }

    const enabledChanged = (enabled: boolean) => {
      if (!enabled) {
        stop();
        setSnapshot(null);
        return;
      }
      if (detach) return;
      const ticket = ++generation;
      let reading = false;
      let queued = false;
      let unsubscribe: (() => void) | undefined;
      const publish = (coverage: SavedLessonCoverage) => {
        if (ticket !== generation) return;
        setSnapshot(previous => previous?.lang === lang && previous.version === version &&
          sameSavedCoverage(previous.coverage, coverage) ? previous : { lang, version, coverage });
      };
      const refresh = async () => {
        if (ticket !== generation) return;
        if (reading) {
          queued = true;
          return;
        }
        reading = true;
        try {
          const { savedParts, savedLessonCoverage } = await import("@/lib/offline/webSavedParts");
          if (ticket !== generation) return;
          publish(savedLessonCoverage(await savedParts(lang), version));
        } catch {
          publish(null);
        } finally {
          reading = false;
          if (queued && ticket === generation) {
            queued = false;
            void refresh();
          }
        }
      };
      const visible = () => {
        if (document.visibilityState === "visible") void refresh();
      };
      document.addEventListener("visibilitychange", visible);
      detach = () => {
        document.removeEventListener("visibilitychange", visible);
        unsubscribe?.();
      };
      void refresh();
      void import("@/lib/offline/webReleaseDownloads").then(({ webReleaseDownloads }) => {
        if (ticket === generation) unsubscribe = webReleaseDownloads().course.subscribe(refresh);
      }).catch(() => { /* Visibility still refreshes coverage when subscriptions are unavailable. */ });
    };

    const unsubscribeEnabled = subscribeOfflineEnabled(enabledChanged);
    enabledChanged(getStoredOfflineEnabled());
    return () => {
      unsubscribeEnabled();
      stop();
    };
  }, [lang, version]);

  return typeof window !== "undefined" && snapshot?.lang === lang && snapshot.version === version
    ? snapshot.coverage : null;
}
