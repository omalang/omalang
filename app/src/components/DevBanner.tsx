"use client";

import { useEffect } from "react";
import { setAppBannerPart } from "@/lib/appBannerHeight";
import { DEV_BANNER_HEIGHT_PX, DEV_MARK_COLOR, devMarkOn } from "@/lib/devMark";

/**
 * The DEV banner (devMark.ts): a 22 px strip across the top of every page of the dev channel. It is in the
 * page flow, the first thing in <body>, so it pushes the page down by its own height and covers nothing; it is
 * not sticky, so it scrolls away with the page and the sticky header (top: 0) takes its place. It reports its
 * height as a part of --app-banner-height so full-height screens still fit. It is plain markup with inline
 * styles: it works in the static export, with no server and no stylesheet of its own. White on the DEV colour is
 * 5.18 : 1.
 */
export function DevBannerView() {
  return (
    <div
      role="note"
      aria-label="Development build"
      data-dev-banner=""
      className="flex w-full shrink-0 items-center justify-center text-[11px] leading-none font-extrabold tracking-[0.18em]"
      style={{ height: DEV_BANNER_HEIGHT_PX, backgroundColor: DEV_MARK_COLOR, color: "#ffffff" }}
    >
      DEV
    </div>
  );
}

export function DevBanner() {
  const on = devMarkOn();
  useEffect(() => {
    if (!on) return;
    setAppBannerPart("dev", DEV_BANNER_HEIGHT_PX);
    return () => setAppBannerPart("dev", null);
  }, [on]);
  return on ? <DevBannerView /> : null;
}
