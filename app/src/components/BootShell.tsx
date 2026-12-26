"use client";

import { BootWelcome } from "./BootWelcome";
import { TabBar } from "./TabBar";
import { carriesBootWelcome } from "@/lib/bootWelcome";
import { useNextBuild } from "@/hooks/useNextBuild";
import { lakelandChromeRoute, lakelandGround, shouldShowAppShell } from "@/lib/shellRoutes";

/**
 * While the account namespace resolves, render static
 * chrome only: the nav and a quiet skeleton, no account-owned data, so it is
 * safe to paint from the server HTML for every visitor. Omalang's Home also
 * carries the still welcome, seen only on a surely new device (BootWelcome).
 */
export function BootMain({ pathname }: { pathname: string }) {
  // Under the next build every screen boots under the Lakeland header (TabBar
  // boot). A redrawn screen waits bare on its own ground, the canvas or a
  // pathway's page surface; the screens not redrawn yet keep today's quiet
  // skeleton on the app's ground.
  const ground = useNextBuild() && lakelandChromeRoute(pathname) ? lakelandGround(pathname) : null;
  if (!shouldShowAppShell(pathname)) {
    return <main className="boot-main boot-stage" aria-busy="true" aria-label="Loading" />;
  }
  return ground === "canvas" || ground === "surface" ? (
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
  );
}

export function BootShell({ pathname }: { pathname: string }) {
  if (!shouldShowAppShell(pathname)) return <BootMain pathname={pathname} />;
  return (
    <>
      {carriesBootWelcome() && pathname === "/" && <BootWelcome />}
      <TabBar boot />
      <div className="app-content app-content-with-navigation flex min-w-0 flex-1 flex-col">
        <BootMain pathname={pathname} />
      </div>
    </>
  );
}
