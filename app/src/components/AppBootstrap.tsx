"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { applyAudioParam } from "@/lib/audio/browserSpeech";
import { installAppearanceListeners, recordCourseLanguage, refreshAppearance } from "@/lib/appearance/runtime";
import { useAccountLocalAccess } from "./AccountLocalStateBoundary";
import SyncBoot from "./SyncBoot";
import { isLegalDocumentPath } from "@/lib/shellRoutes";

/** Keep account-owned sync out of the identity-invariant public shelf shell. */
export function AppBootstrap() {
  const pathname = usePathname();
  const access = useAccountLocalAccess();

  useEffect(() => {
    try {
      applyAudioParam(window.location.search, window.localStorage);
    } catch {
      // A blocked localStorage getter counts as not off.
    }
  }, []);

  // One device listener and one storage listener for the appearance, for the
  // whole app: a change of the device's mode, or a choice made in another tab,
  // shows in place.
  useEffect(() => installAppearanceListeners(), []);

  // The reset page is drawn in the product's defaults whatever is stored
  // (plan 11 2.8). The look is resolved from the address, so resolve it again
  // when the address changes: arriving there and leaving it both show at once.
  useEffect(() => {
    refreshAppearance();
  }, [pathname]);

  // The course language belongs to the account, which the script that runs
  // before first paint cannot know. Keep a device copy for it, refreshed when
  // the account changes. content.ts loads on its own; this only reads it.
  useEffect(() => {
    let cancelled = false;
    void import("@/lib/content").then((content) => {
      if (!cancelled) recordCourseLanguage(content.getStoredLanguage());
    });
    return () => {
      cancelled = true;
    };
  }, [access.status]);

  if (
    (pathname === "/reader/library" || pathname === "/reader" || isLegalDocumentPath(pathname)) &&
    access.status !== "authorized"
  ) return null;
  return <SyncBoot />;
}
