"use client";

import { ANNOUNCER_ID } from "@/lib/announce";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { ViewTransition } from "./ViewTransition";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { TabBar } from "./TabBar";
import { ClockTestingBanner } from "./ClockTestingBanner";
import { useAccountLocalAccess } from "./AccountLocalStateBoundary";
import { AccountCourseGate } from "./AccountCourseGate";
import { accountsConfigured } from "@/lib/account";
import { readerMode } from "@/lib/reader/readerAccess";
import { isAnonymousGuest } from "@/lib/guestAccess";
import { setAppBannerPart } from "@/lib/appBannerHeight";
import { devTitle } from "@/lib/devMark";
import { PRODUCT } from "@/lib/product";
import { useNextBuild } from "@/hooks/useNextBuild";
import { COURSE_MAP_NAME, LIBRARY_NAME } from "@/lib/courseMapNames";

export { shouldShowAppShell } from "@/lib/shellRoutes";
import { isLakeMomentPath, lakelandChromeRoute, lakelandGround, pageDrawsGuestLine, shouldShowAppShell, TAB_TRANSITION, type LakelandGround } from "@/lib/shellRoutes";

export function shouldShowGuestUpgradePrompt(pathname: string, anonymousGuest = isAnonymousGuest()): boolean {
  if (!anonymousGuest) return false;
  if (pathname === "/login" || pathname === "/login/") return false;
  // A session is the stage: never push the exercise down with the banner.
  // Nor the lake moment, a full-screen stage of its own.
  return !(
    pathname === "/session" || pathname.startsWith("/session/") ||
    pathname === "/cloze" || pathname.startsWith("/cloze/") ||
    pathname.startsWith("/grammar/lessons/") ||
    isLakeMomentPath(pathname)
  );
}

/** Whether this visitor, on this route, is offered the guest upgrade line. */
export function useGuestUpgradePromptVisible(pathname: string): boolean {
  const accountAccess = useAccountLocalAccess();
  return shouldShowGuestUpgradePrompt(
    pathname,
    accountAccess.status === "authorized" &&
      accountAccess.namespaceReady &&
      accountAccess.accountId === "anonymous" &&
      isAnonymousGuest()
  );
}

/** The guest line's full sentence: wider screens and screen readers. */
function guestPromptSentence(signUpOpen: boolean): string {
  return signUpOpen
    ? "Saved on this device. Create an account to sync progress across devices."
    : "Saved on this device. Sign in to sync progress across devices.";
}

/**
 * Full-height screens (the Pathways trail) subtract the guest strip or line
 * the shell draws above the page (--app-banner-height), so their bottom dock
 * stays above the phone tab bar.
 */
function useAppBannerHeight(region: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const node = region.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setAppBannerPart("region", node.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      setAppBannerPart("region", null);
    };
  }, [region]);
}

export function GuestUpgradePrompt({ signUpOpen = PRODUCT.flags.signUp }: { signUpOpen?: boolean }) {
  // Use a single strip on phones and keep the full sentence for wider screens and screen readers.
  const full = guestPromptSentence(signUpOpen);
  const region = useRef<HTMLDivElement>(null);
  useAppBannerHeight(region);
  return (
    <div
      ref={region}
      role="region"
      aria-label="Save progress across devices"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-(--line) bg-(--surface-1) px-4 py-1.5"
    >
      <p className="min-w-0 flex-1 text-[13px] font-bold text-(--ink-muted)">
        <span className="sm:hidden" aria-hidden="true">Saved on this device</span>
        <span className="sr-only sm:not-sr-only">{full}</span>
      </p>
      <div className="flex items-center gap-1">
        {signUpOpen ? (
          <Link
            href="/login?mode=signUp"
            prefetch={false}
            className="inline-flex min-h-[44px] items-center rounded-(--radius-md) px-3 text-[13px] font-extrabold text-(--forest-green) underline decoration-2 underline-offset-4"
          >
            Create account
          </Link>
        ) : null}
        <Link
          href="/login"
          prefetch={false}
          className="inline-flex min-h-[44px] items-center rounded-(--radius-md) px-2 text-[13px] font-extrabold text-(--ink-muted)"
        >
          Sign in
        </Link>
      </div>
    </div>
  );
}

const LAKELAND_GUEST_LINK =
  "inline-flex min-h-[44px] items-center font-semibold text-(--lk-ink-2) underline decoration-(--lk-line-control) decoration-1 underline-offset-[3px] hover:text-(--lk-ink)";

/**
 * The guest line in the Lakeland look (next build; Phone Home v3): one quiet
 * 36 px line on the canvas, with no fill or border; its 44 px links overhang
 * it evenly. Home draws it at the top of its landscape, over the sky, so it
 * takes no height of its own; on the other Lakeland screens the shell draws
 * it under the header (ShellGuestLine). Wider screens show the full
 * sentence, which may take two lines.
 */
export function LakelandGuestLine({ signUpOpen = PRODUCT.flags.signUp, className = "" }: { signUpOpen?: boolean; className?: string }) {
  return (
    <div
      role="region"
      aria-label="Save progress across devices"
      data-lk-guest-line=""
      className={`flex h-9 items-center justify-between gap-3 pl-6 pr-3.5 text-[12.5px] leading-4 font-medium text-(--lk-ink-2) sm:h-auto sm:min-h-9 max-[240px]:h-auto max-[240px]:min-h-9 max-[240px]:flex-wrap max-[240px]:pl-3 ${className}`}
    >
      <p className="m-0 min-w-0">
        <span className="sm:hidden" aria-hidden="true">Saved on this device</span>
        <span className="sr-only sm:not-sr-only">{guestPromptSentence(signUpOpen)}</span>
      </p>
      <div className="flex flex-none items-center gap-0.5 max-[240px]:min-w-0 max-[240px]:flex-auto max-[240px]:flex-wrap">
        {signUpOpen ? (
          <>
            <Link href="/login?mode=signUp" prefetch={false} className={`${LAKELAND_GUEST_LINK} px-2`}>
              Create account
            </Link>
            <span aria-hidden="true" className="h-3 w-px bg-(--lk-hairline)" />
          </>
        ) : null}
        <Link href="/login" prefetch={false} className={`${LAKELAND_GUEST_LINK} pr-2.5 pl-2`}>
          Sign in
        </Link>
      </div>
    </div>
  );
}

/**
 * The Lakeland guest line on every screen but Home, which has a landscape to
 * lay it over: under the header, where Home draws it, so it stays in place
 * between screens, on the screen's own ground as the header is (no seam).
 * Here it takes its own height.
 */
function ShellGuestLine({ ground }: { ground: LakelandGround }) {
  const region = useRef<HTMLDivElement>(null);
  useAppBannerHeight(region);
  return (
    <div ref={region} data-lk-ground={ground} className="bg-(--lk-ground) [background-image:var(--lk-ground-grain,none)]">
      <LakelandGuestLine />
    </div>
  );
}

/** Route titles. */
export function routeTitle(pathname: string): string | null {
  const rules: [RegExp, string][] = [
    [/^\/$/, "Home"],
    [/^\/pathways\/?$/, COURSE_MAP_NAME],
    [/^\/pathways\/browse/, "Browse pathways"],
    [/^\/pathways\//, "Pathway"],
    [/^\/library\/?$/, LIBRARY_NAME],
    [/^\/library\//, "Lesson words"],
    [/^\/search/, "Search"],
    [/^\/settings/, "Settings"],
    [/^\/session/, "Lesson"],
    [/^\/cloze/, "Practise in sentences"],
    [/^\/grammar\/lessons\//, "Grammar lesson"],
    [/^\/grammar/, "Grammar"],
    [/^\/reader\/section\//, "Reading"],
    [/^\/reader/, "Reader"],
    [/^\/language/, "Language"],
    [/^\/known-words/, "Already knew"],
    [/^\/lake\/?$/, "Checkpoint"],
    [/^\/login/, "Sign in"],
    [/^\/attributions/, "Sources and credits"],
    [/^\/privacy/, "Privacy notice"],
    [/^\/terms/, "Terms of use"],
  ];
  const hit = rules.find(([re]) => re.test(pathname));
  return hit ? hit[1] : null;
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  useEffect(() => {
    const title = routeTitle(pathname);
    document.title = devTitle(title ? `${title} · ${PRODUCT.displayName}` : PRODUCT.displayName);
  }, [pathname]);
  const access = useAccountLocalAccess();
  const visitor = access.status === "signedOut" && readerMode(access, {
    configured: accountsConfigured(), guest: false, pathname,
  }).kind === "visitor";
  const showShell = !visitor && shouldShowAppShell(pathname);
  // Today's strip goes with today's header. Under the Lakeland chrome the
  // guest line is the quiet one: Home draws it in its landscape, the shell
  // draws it on the other Lakeland screens.
  const lakelandChrome = useNextBuild() && lakelandChromeRoute(pathname);
  const guestVisible = useGuestUpgradePromptVisible(pathname);
  const showGuestPrompt = guestVisible && !lakelandChrome;
  const showGuestLine = guestVisible && lakelandChrome && !pageDrawsGuestLine(pathname);

  return (
    <>
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <div id={ANNOUNCER_ID} className="sr-only" aria-live="polite" aria-atomic="true" />
      {visitor ? (
        <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-5 py-2 font-bold">
          <span>Omalang</span>
          <Link className="inline-flex min-h-11 items-center underline" href="/login" prefetch={false}>Sign in</Link>
        </header>
      ) : <ClockTestingBanner />}
      {showShell && <TabBar />}
      <div
        className={`app-content flex min-w-0 flex-1 flex-col ${showShell ? "app-content-with-navigation" : ""}`}
      >
        {showGuestPrompt ? <GuestUpgradePrompt /> : null}
        {showGuestLine ? <ShellGuestLine ground={lakelandGround(pathname)} /> : null}
        {/* Tab switches crossfade the page with a short rise;
            every other update, and any navigation without the tab type,
            swaps instantly. Named elements inside still morph. */}
        <ViewTransition update={{ [TAB_TRANSITION]: "page-change", default: "none" }} default="none">
          <div id="main-content" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none"><AccountCourseGate>{children}</AccountCourseGate></div>
        </ViewTransition>
      </div>
    </>
  );
}
