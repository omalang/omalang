"use client";

import { TabBar } from "./TabBar";
import { useNextBuild } from "@/hooks/useNextBuild";
import { lakelandChromeRoute, lakelandGround, shouldShowAppShell } from "@/lib/shellRoutes";

/**
 * Painted while the account namespace resolves (perf audit PERF-1). Before,
 * the boundary rendered nothing, so the server HTML was empty and nothing
 * painted until the JavaScript and the account check finished. This is static
 * chrome only: the nav and a quiet skeleton, no account-owned data, so it is
 * safe to paint from the server HTML for every visitor.
 */
export function BootShell({ pathname }: { pathname: string }) {
  // Under the next build every screen boots under the Lakeland header (TabBar
  // boot). A redrawn screen waits bare on its own ground, the canvas or a
  // pathway's page surface; the screens not redrawn yet keep today's quiet
  // skeleton on the app's ground.
  const ground = useNextBuild() && lakelandChromeRoute(pathname) ? lakelandGround(pathname) : null;
  if (!shouldShowAppShell(pathname)) {
    return <main className="boot-main boot-stage" aria-busy="true" aria-label="Loading" />;
  }
  return (
    <>
      <TabBar boot />
      <div className="app-content app-content-with-navigation flex min-w-0 flex-1 flex-col">
        {ground === "canvas" || ground === "surface" ? (
          <main
            className="boot-main"
            aria-busy="true"
            aria-label="Loading"
            style={{ flex: 1, width: "100%", maxWidth: "none", background: "var(--lk-canvas)" }}
          />
        ) : (
          <main className="boot-main" aria-busy="true" aria-label="Loading">
            <div className="boot-skeleton boot-skeleton-hero" />
            <div className="boot-skeleton-row">
              <div className="boot-skeleton" />
              <div className="boot-skeleton" />
            </div>
          </main>
        )}
      </div>
    </>
  );
}
