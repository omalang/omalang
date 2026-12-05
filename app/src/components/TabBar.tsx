"use client";

/**
 * Bottom tab bar (design-backlog item 1; see DESIGN-TOKENS.md "What the
 * design has that the app does not" — "Bottom tab bar (Home / Path /
 * Library) seen in Turns 3a/4a — the app has no multi-tab shell").
 *
 * Mobile-first: fixed to the bottom of the viewport, safe-area aware.
 * On wider viewports it becomes a compact top bar instead of floating
 * over content — simplest variant that still reads as "the same shell"
 * per the task's "keep simple" instruction, rather than inventing a
 * separate desktop rail component.
 *
 * Routes (task 18 route swap — owner feedback: "Home dashboard should be
 * the default first page"): "/" = Home (dashboard), "/pathways" = the forest
 * trailhead,
 * "/library" = theme-grouped ladder explorer. "/home" still exists as a
 * redirect to "/" for muscle memory / old links.
 *
 * Bundle B nav rework: Settings moved to a header gear (SettingsButton, on
 * every top-level page's header). Hotfix (owner: "I don't see any
 * way to get to the settings page anymore") — the unlabeled top-right gear was
 * not a discoverable replacement for the old Settings tab on mobile, where the
 * bottom bar is the primary nav. Settings is RESTORED here as a labeled tab so
 * it is reachable on every viewport; the header gear stays as a secondary
 * affordance. `/settings` routes normally either way.
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { getStoredLanguage, type LanguageCode } from "../lib/content";
import { useLakeOwnerMode } from "../lib/courseGatingState";
import { featureGate, useLakeAccess } from "../lib/lakeAccess";
import { requestDailyLessonRecompute } from "../lib/dailyLessonSelection";
import { PRODUCT, type ProductConfig } from "../lib/product";
import { RESET_APPEARANCE_PATH } from "../lib/appearance/ids";
import { isReaderEnabled } from "../lib/reader/flag";
import { useNextBuild } from "../hooks/useNextBuild";
import { HomeLanguageButton, ThemeToggleButton } from "./HeaderButtons";
import { ReportAppProblemButton } from "./ReportProblem";
import { TestViewLine } from "./TestViewLine";
import { lakelandChromeRoute, lakelandGround, TAB_TRANSITION } from "../lib/shellRoutes";
import { COURSE_MAP_NAME, LIBRARY_NAME } from "../lib/courseMapNames";
import { localStore } from "../lib/safeStorage";
import {
  HomeIcon as HomeDrawing,
  LibraryIcon as LibraryDrawing,
  ReaderIcon as ReaderDrawing,
  SettingsIcon as SettingsDrawing,
  TrailIcon as TrailDrawing,
} from "./icons/Icons";
import styles from "./AppNavigation.module.css";

type Tab = {
  href: string;
  label: string;
  icon: (props: { active: boolean }) => React.ReactElement;
  /**
   * Prefix that lights the tab, when it differs from `href`.
   *
   * The Reader tab opens the library at /reader/library but must stay lit
   * while reading, and a section lives at /reader/section/<id> -- which does
   * not start with the tab's own href. Without this the tab goes dark exactly
   * when the reader is in use.
   */
  activePrefix?: string;
};

const TABS: readonly Tab[] = [
  { href: "/", label: "Home", icon: HomeIcon },
  { href: "/pathways", label: COURSE_MAP_NAME, icon: PathIcon },
  { href: "/library", label: LIBRARY_NAME, icon: LibraryIcon },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
];

/** The Reader tab is appended only when its feature flag is enabled — the
 *  slot was reserved (Bundle B) so turning it on doesn't reflow the others.
 *  Flag off (the default): tabs are exactly the four base destinations.
 *  Under lake checkpoints it also waits for the Reader's lake (`reader`). */
export function tabsForProduct(
  product: ProductConfig = PRODUCT,
  features: { readonly reader: boolean } = { reader: true }
): readonly Tab[] {
  void product;
  return isReaderEnabled() && features.reader ? [...TABS, READER_TAB] : TABS;
}

/**
 * Grammar is intentionally entered without eagerly transferring every global
 * destination. The links remain fully navigable; only automatic prefetching
 * is disabled while the expensive exercise route is active.
 */
export function shouldDisableNavigationPrefetch(pathname: string): boolean {
  return pathname === "/grammar" || pathname.startsWith("/grammar/");
}

// Points at /reader/library, NOT /reader. Two readers exist: `/reader` is the
// M1 import-based one backed by local IndexedDB documents, and /reader/library
// is the section-based reader -- public CC BY shelf, per-account private
// library, server-resolved sections that need no network once loaded. The tab
// still pointed at the old one after the new one shipped, so the new reader was
// reachable only by typing the URL and the app looked unchanged.
const READER_TAB: Tab = {
  href: "/reader/library",
  label: "Reader",
  icon: ReaderIcon,
  activePrefix: "/reader",
};

/**
 * The header's theme button is left out on the reset page: that page is
 * always drawn in the product's default mode (plan 11 2.8), so a mode button
 * there could only be a dead control.
 */
export function showsThemeToggle(pathname: string): boolean {
  return !pathname.startsWith(RESET_APPEARANCE_PATH);
}

/** `boot`: the static nav painted while the account namespace resolves; no
 *  storage side effects. */
export function TabBar({ boot = false }: { boot?: boolean } = {}) {
  const pathname = usePathname();
  // Lake checkpoints: the Reader tab appears at the Reader's lake. The
  // language is read after mount, and again on navigation (Settings changes it).
  const [lang, setLang] = useState<LanguageCode | null>(null);
  useEffect(() => {
    if (!boot) setLang(getStoredLanguage());
  }, [boot, pathname]);
  const readerOpen =
    featureGate(useLakeAccess(lang, useLakeOwnerMode(), "feature:reader", false), "feature:reader").state === "open";
  // The Lakeland header chrome, next build only, on the
  // screen's own ground. While booting, a screen not redrawn yet shows
  // today's skeleton on the bare body, so its header is bare too.
  const lakeland = useNextBuild() && lakelandChromeRoute(pathname);
  const routeGround = lakelandGround(pathname);
  const ground = boot && routeGround === "page" ? "bare" : routeGround;
  const disableNavigationPrefetch = shouldDisableNavigationPrefetch(pathname);
  const router = useRouter();
  // Automatic viewport prefetch fired 43 RSC requests on a cold Home (each
  // route 2-5 times) while the course index was still downloading.
  const prefetched = useRef(new Set<string>());
  const prefetchOnce = (href: string) => {
    if (prefetched.current.has(href)) return;
    prefetched.current.add(href);
    router.prefetch(href);
  };
  const navigationRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const navigation = navigationRef.current;
    if (!navigation) return;
    const root = document.documentElement;
    const tabList = navigation.querySelector("ul");
    const measure = () => {
      root.style.setProperty("--app-navigation-height", navigation.getBoundingClientRect().height + "px");
      // On phones the tab list is a fixed bottom bar; content must end above it.
      const bottomBar = tabList && getComputedStyle(tabList).position === "fixed";
      root.style.setProperty("--app-tabbar-height", bottomBar ? tabList.getBoundingClientRect().height + "px" : "0px");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(navigation, { box: "border-box" });
    if (tabList) observer.observe(tabList, { box: "border-box" });
    return () => {
      observer.disconnect();
      root.style.removeProperty("--app-navigation-height");
      root.style.removeProperty("--app-tabbar-height");
    };
  }, []);

  useEffect(() => {
    if (boot) return;
    if (pathname.startsWith("/pathways")) {
      requestDailyLessonRecompute(localStore(), getStoredLanguage());
    }
  }, [boot, pathname]);

  return (
    <nav
      ref={navigationRef}
      aria-label="Primary"
      className={"app-navigation " + styles.navigation}
      // Anchored during view transitions: only the page moves.
      style={{ viewTransitionName: "app-navigation" }}
      data-lk-chrome={lakeland ? "" : undefined}
      data-lk-ground={lakeland ? ground : undefined}
      data-home-header={pathname === "/" ? "" : undefined}
    >
      <div className={styles.inner}>
        {/*
         * The quiet Beta chip sits beside
         * the wordmark and leads to the known issues.
         */}
        <div className={styles.brandRow}>
          <Link
            href="/"
            prefetch={false}
            transitionTypes={[TAB_TRANSITION]}
            onPointerEnter={disableNavigationPrefetch ? undefined : () => prefetchOnce("/")}
            onFocus={disableNavigationPrefetch ? undefined : () => prefetchOnce("/")}
            className={styles.brand}
            aria-label={`${PRODUCT.displayName} home`}
          >
            {lakeland ? <LakelandMark /> : <TreeLogo />}
            <span>{PRODUCT.displayName}</span>
          </Link>
          <Link href="/known-issues" prefetch={false} className={styles.betaChip} aria-label="Beta: known issues">
            Beta
          </Link>
        </div>
        <div className={styles.links}>
          <ul className={styles.tabList}>
            {tabsForProduct(PRODUCT, { reader: readerOpen }).map(({ href, label, icon: Icon, activePrefix }) => {
              const prefix = activePrefix ?? href;
              const active = href === "/" ? pathname === "/" : pathname.startsWith(prefix);
              return (
                <li key={href} className={styles.tabItem}>
                  <Link
                    href={href}
                    prefetch={false}
                    transitionTypes={[TAB_TRANSITION]}
                    onPointerEnter={disableNavigationPrefetch ? undefined : () => prefetchOnce(href)}
                    onFocus={disableNavigationPrefetch ? undefined : () => prefetchOnce(href)}
                    onTouchStart={disableNavigationPrefetch ? undefined : () => prefetchOnce(href)}
                    aria-current={active ? "page" : undefined}
                    className={active ? styles.tab + " " + styles.active : styles.tab}
                  >
                    <Icon active={active} />
                    <span>{label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <div className={styles.theme}>
            {pathname === "/" && (
              <HomeLanguageButton
                lang={boot ? null : lang}
                lakeland={lakeland}
                className={styles.homeLanguage}
              />
            )}
            {/* Report a problem (beta kit item 8): an app problem from any screen. */}
            <ReportAppProblemButton className="header-action flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-(--color-text-dim) transition-colors hover:bg-(--color-surface-raised) hover:text-(--color-text)" />
            {showsThemeToggle(pathname) && <ThemeToggleButton />}
          </div>
        </div>
      </div>
      {/* r5: the test line, under the top bar; not while booting. */}
      {!boot && <TestViewLine />}
    </nav>
  );
}

function TreeLogo() {
  return (
    <svg width="20" height="26" viewBox="0 0 20 26" fill="none" aria-hidden>
      <path
        d="M10 1 2 12h4L1 19h6v6h6v-6h6l-5-7h4L10 1Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * The Lakeland logo mark: a marker pine, lit and shade
 *  halves on a bark trunk. Its tones come from lakeland.css (.lk-art).
 */
function LakelandMark() {
  return (
    <svg className="lk-art" width="20" height="22" viewBox="0 0 20 26" aria-hidden data-lk-mark="">
      <path d="M8.8 21.5h2.4V25h-2.4z" style={{ fill: "var(--bark)" }} />
      <path d="M10 1l5.6 8.2h-2.8l4.8 6.6h-3.9l5.3 6.4H1l5.3-6.4H2.4l4.8-6.6H4.4z" style={{ fill: "var(--mark-pine-a)" }} />
      <path d="M10 1l5.6 8.2h-2.8l4.8 6.6h-3.9l5.3 6.4H10z" style={{ fill: "var(--mark-pine-b)" }} />
    </svg>
  );
}

/* The tab icons are the interface icon set (components/icons). The current
   tab's icon is a little heavier; Home's is filled, its door left open. */
const tabWeight = (active: boolean) => (active ? 1.9 : 1.6);

function HomeIcon({ active }: { active: boolean }) {
  return <HomeDrawing filled={active} weight={tabWeight(active)} />;
}

function PathIcon({ active }: { active: boolean }) {
  return <TrailDrawing weight={tabWeight(active)} />;
}

function LibraryIcon({ active }: { active: boolean }) {
  // The course's word shelves; the open book is the Reader's.
  return <LibraryDrawing weight={tabWeight(active)} />;
}

function ReaderIcon({ active }: { active: boolean }) {
  return <ReaderDrawing weight={tabWeight(active)} />;
}

function SettingsIcon({ active }: { active: boolean }) {
  return <SettingsDrawing weight={tabWeight(active)} />;
}