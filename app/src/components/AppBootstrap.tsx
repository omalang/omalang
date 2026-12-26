"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { applyAudioParam } from "@/lib/audio/browserSpeech";
import { installAndroidShell } from "@/lib/androidShell";
import { installAppearanceListeners, recordCourseLanguage, refreshAppearance } from "@/lib/appearance/runtime";
import { useDesktopTheme } from "@/hooks/useDesktopTheme";
import { useAccountLocalAccess } from "./AccountLocalStateBoundary";
import SyncBoot from "./SyncBoot";
import { isLegalDocumentPath } from "@/lib/shellRoutes";
import { PRODUCT } from "@/lib/product";
import { desktopMediaStatus } from "@/lib/desktopShell";
import { showToast } from "@/lib/toast";
import { keepPhoneUpright } from "@/lib/uprightPhone";

const mediaNoticeKey = "omalang.desktop.mediaNoticeShown";
let mediaNoticeShown = false;

function notifyLimitedMedia() {
  if (mediaNoticeShown || desktopMediaStatus() !== "limited") return;
  mediaNoticeShown = true;
  try {
    if (window.sessionStorage.getItem(mediaNoticeKey)) return;
    window.sessionStorage.setItem(mediaNoticeKey, "1");
  } catch {
    // The in-memory latch still covers remounts when storage is blocked.
  }
  showToast({
    message: "Some sounds can’t play because audio support is missing. You can keep studying.",
    durationMs: 8000,
  });
}

/** Keep account-owned sync out of the identity-invariant public shelf shell. */
export function AppBootstrap() {
  const pathname = usePathname();
  const access = useAccountLocalAccess();
  useDesktopTheme(pathname);
  useEffect(notifyLimitedMedia, []);
  useEffect(keepPhoneUpright, []);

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
  useEffect(() => installAndroidShell(), []);

  // The reset page uses product defaults. Resolve the look from the address again
  // when the address changes: arriving there and leaving it both show at once.
  useEffect(() => {
    refreshAppearance();
  }, [pathname]);

  // The course language belongs to the account, which the script that runs
  // before first paint cannot know. Keep a device copy for it, refreshed when
  // the account changes. content.ts loads on its own; this only reads it.
  useEffect(() => {
    if (access.publicGrammarReference) return;
    const omalang = PRODUCT.id === "omalang";
    if (omalang && (!access.namespaceReady || access.generation === 0 || !access.accountId)) return;
    let cancelled = false;
    void import("@/lib/content").then((content) => {
      if (cancelled) return;
      const language = omalang && access.accountId
        ? content.storedLanguageFor(access.accountId)
        : content.getStoredLanguage();
      if (language !== null) recordCourseLanguage(language);
    });
    return () => {
      cancelled = true;
    };
  }, [access.status, access.accountId, access.generation, access.namespaceReady, access.publicGrammarReference]);

  if (access.publicGrammarReference) return null;

  if (
    (pathname === "/reader/library" || pathname === "/reader" ||
      (PRODUCT.id === "omalang" && pathname.startsWith("/reader/")) || isLegalDocumentPath(pathname)) &&
    access.status !== "authorized"
  ) return null;
  return <SyncBoot />;
}
