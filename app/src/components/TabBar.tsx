"use client";

/**
 * Bottom tab bar.
 *
 * Mobile-first: fixed to the bottom of the viewport, safe-area aware.
 * On wider viewports it becomes a compact top bar instead of floating
 * over content — simplest variant that still reads as "the same shell"
 * per the task's "keep simple" instruction, rather than inventing a
 * separate desktop rail component.
 *
 * Home, Pathways and Library link to /, /pathways and /library. Older /home links redirect to /.
 *
 * A labelled Settings tab keeps the page easy to find on mobile alongside the header gear.
 */

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { accountCourseKnown, subscribeAccountCourse } from "../lib/accountCourse";
import { getStoredLanguage, type LanguageCode } from "../lib/content";
import { useLakeOwnerMode } from "../lib/courseGatingState";
import { featureGate, useLakeAccess } from "../lib/lakeAccess";
import { requestDailyLessonRecompute } from "../lib/dailyLessonSelection";
import { PRODUCT, type ProductConfig } from "../lib/product";
import { RESET_APPEARANCE_PATH } from "../lib/appearance/ids";
import { isReaderAvailable } from "../lib/reader/language";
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

import { TabMore } from "./TabMore";

export type Tab = {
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

export function isTabActive(tab: Pick<Tab, "href" | "activePrefix">, pathname: string) {
  return tab.href === "/" ? pathname === "/" : pathname.startsWith(tab.activePrefix ?? tab.href);
}

export function foldTabs(tabs: readonly Tab[], pathname: string) {
  const folded = tabs.length === 5 ? tabs.slice(3) : [];
  return {
    direct: folded.length ? tabs.slice(0, 3) : tabs,
    folded,
    foldedActive: folded.find(tab => isTabActive(tab, pathname)) ?? null,
  };
}

const TABS: readonly Tab[] = [
  { href: "/", label: "Home", icon: HomeIcon },
  { href: "/pathways", label: COURSE_MAP_NAME, icon: PathIcon },
  { href: "/library", label: LIBRARY_NAME, icon: LibraryIcon },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
];

/** The Reader tab is appended only when its feature flag is enabled — the
 *  slot was reserved so turning it on doesn't reflow the others.
 *  Flag off (the default): tabs are exactly the four base destinations.
 *  Under lake checkpoints it also waits for the Reader's lake (`reader`). */
export function tabsForProduct(
  product: ProductConfig = PRODUCT,
  features: { readonly reader: boolean } = { reader: true }
): readonly Tab[] {
  return isReaderAvailable(product) && features.reader ? [...TABS, READER_TAB] : TABS;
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
 * always drawn in the product's default mode, so a mode button
 * there could only be a dead control.
 */
export function showsThemeToggle(pathname: string): boolean {
  return !pathname.startsWith(RESET_APPEARANCE_PATH);
}

const TAB_LABELS = ":scope > li > a > span, :scope > li > button > span";

/**
 * Runs from the static markup, before the first paint. A rem limit cannot
 * choose the same rows as the later measure: tab padding stays in pixels, so
 * the width where a label stops fitting is not twice as wide at 200 % text as
 * at 100 %. This uses the same fractional widths as hasWideLabel.
 */
const TAB_BAR_BOOT = `(function(){
  var list=document.currentScript&&document.currentScript.previousElementSibling;
  if(!list||list.tagName!=="UL")return;
  function measure(){
    if(getComputedStyle(list).position!=="fixed"){list.removeAttribute("data-two-rows");list.setAttribute("data-tabbar-measured","");return;}
    var root=document.documentElement;
    var width=String(window.innerWidth), size=getComputedStyle(root).fontSize;
    var same=root.getAttribute("data-tabbar-width")===width&&root.getAttribute("data-tabbar-size")===size;
    var keep=same&&(list.hasAttribute("data-two-rows")||root.getAttribute("data-tabbar-rows")==="2");
    list.setAttribute("data-tabbar-measured","");
    if(!keep){
      list.removeAttribute("data-two-rows");
      var wide=false;
      list.querySelectorAll(${JSON.stringify(TAB_LABELS)}).forEach(function(label){
        var tab=label.parentElement, style=getComputedStyle(tab);
        var inner=tab.getBoundingClientRect().width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-parseFloat(style.borderLeftWidth)-parseFloat(style.borderRightWidth);
        var text=document.createRange();
        text.selectNodeContents(label);
        if(tab.getBoundingClientRect().width>0&&text.getBoundingClientRect().width>inner)wide=true;
      });
      if(wide)list.setAttribute("data-two-rows","");
    }
    root.setAttribute("data-tabbar-width",width);
    root.setAttribute("data-tabbar-size",size);
    root.setAttribute("data-tabbar-rows",list.hasAttribute("data-two-rows")?"2":"1");
  }
  measure();
  if(document.fonts&&document.fonts.ready)document.fonts.ready.then(measure);
})();`;

/** Whether a label in the phone's bottom bar is wider than its column, as "Settings" is at 200% text size. */
function hasWideLabel(tabList: HTMLElement): boolean {
  return [...tabList.querySelectorAll<HTMLElement>(TAB_LABELS)].some((label) => {
    const tab = label.parentElement!;
    if (tab.getBoundingClientRect().width <= 0) return false;
    const style = getComputedStyle(tab);
    // scrollWidth and clientWidth are whole pixels, so a fraction at the limit can round away and the label ends in "…".
    const inner =
      tab.getBoundingClientRect().width -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight) -
      parseFloat(style.borderLeftWidth) -
      parseFloat(style.borderRightWidth);
    const text = document.createRange();
    text.selectNodeContents(label);
    return text.getBoundingClientRect().width > inner;
  });
}

/** `boot`: the static nav painted while the account namespace resolves; no
 *  storage side effects. */
export function TabBar({ boot = false }: { boot?: boolean } = {}) {
  const pathname = usePathname();
  // Lake checkpoints: the Reader tab appears at the Reader's lake. The
  // language is read after mount, and again on navigation (Settings changes it).
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const known = useSyncExternalStore(subscribeAccountCourse, accountCourseKnown, () => true);
  useEffect(() => {
    if (boot) return;
    if (!known) {
      setLang(null);
      return;
    }
    setLang(getStoredLanguage());
    return subscribeAccountCourse(() => setLang(getStoredLanguage()));
  }, [boot, pathname, known]);
  const readerOpen =
    featureGate(useLakeAccess(lang, useLakeOwnerMode(), "feature:reader", false), "feature:reader").state === "open";
  // The Lakeland header chrome (Phone Home v3), next build only, on the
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

  // Before paint, so large text never shows a cut label first.
  useLayoutEffect(() => {
    const navigation = navigationRef.current;
    if (!navigation) return;
    const root = document.documentElement;
    const tabList = navigation.querySelector("ul");
    const measure = () => {
      root.style.setProperty("--app-navigation-height", navigation.getBoundingClientRect().height + "px");
      // On phones the tab list is a fixed bottom bar; content must end above it.
      const bottomBar = tabList && getComputedStyle(tabList).position === "fixed";
      if (tabList) {
        const width = String(window.innerWidth);
        const size = getComputedStyle(root).fontSize;
        const same = root.getAttribute("data-tabbar-width") === width && root.getAttribute("data-tabbar-size") === size;
        // A late font, or the live bar taking over, must not fold two rows back to one.
        const keep = same && (tabList.hasAttribute("data-two-rows") || root.getAttribute("data-tabbar-rows") === "2");
        tabList.setAttribute("data-tabbar-measured", "");
        if (keep) tabList.setAttribute("data-two-rows", "");
        else {
          // One row whenever every label fits, so it is measured as one row each time.
          tabList.removeAttribute("data-two-rows");
          if (bottomBar && hasWideLabel(tabList)) tabList.setAttribute("data-two-rows", "");
        }
        root.setAttribute("data-tabbar-width", width);
        root.setAttribute("data-tabbar-size", size);
        root.setAttribute("data-tabbar-rows", tabList.hasAttribute("data-two-rows") ? "2" : "1");
      }
      root.style.setProperty("--app-tabbar-height", bottomBar ? tabList.getBoundingClientRect().height + "px" : "0px");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(navigation, { box: "border-box" });
    if (tabList) observer.observe(tabList, { box: "border-box" });
    // A label also grows without the bar changing: a late font, or a new text size.
    tabList?.querySelectorAll(TAB_LABELS).forEach((label) => observer.observe(label));
    return () => {
      observer.disconnect();
      tabList?.removeAttribute("data-two-rows");
      tabList?.removeAttribute("data-tabbar-measured");
      tabList?.removeAttribute("data-tabbar-width");
      tabList?.removeAttribute("data-tabbar-size");
      root.style.removeProperty("--app-navigation-height");
      root.style.removeProperty("--app-tabbar-height");
    };
  }, []);

  useEffect(() => {
    if (boot || !known) return;
    if (pathname.startsWith("/pathways")) {
      requestDailyLessonRecompute(localStore(), getStoredLanguage());
    }
  }, [boot, pathname, known]);

  const { direct, folded, foldedActive } = foldTabs(tabsForProduct(PRODUCT, { reader: readerOpen }), pathname);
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
        {/* The quiet Beta chip sits beside
            the wordmark and leads to the known issues. */}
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
            {[...direct, ...folded].map(tab => {
              const { href, label, icon: Icon } = tab;
              const active = isTabActive(tab, pathname);
              return (
                <li key={href} className={folded.includes(tab) ? `${styles.tabItem} ${styles.railOnly}` : styles.tabItem}>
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
            {folded.length > 0 && (
              <li className={`${styles.tabItem} ${styles.moreItem}`}>
                <TabMore tabs={folded} active={foldedActive} pathname={pathname} />
              </li>
            )}
          </ul>
          <script dangerouslySetInnerHTML={{ __html: TAB_BAR_BOOT }} />
          <div className={styles.theme}>
            {pathname === "/" && (
              <HomeLanguageButton
                lang={boot ? null : lang}
                lakeland={lakeland}
                className={styles.homeLanguage}
              />
            )}
            {/* Report a problem: an app problem from any screen. */}
            <ReportAppProblemButton className="header-action flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-(--color-text-dim) transition-colors hover:bg-(--color-surface-raised) hover:text-(--color-text)" />
            {showsThemeToggle(pathname) && <ThemeToggleButton />}
          </div>
        </div>
      </div>
      {/* The test line, under the top bar; not while booting. */}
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

/** The Lakeland logo mark (Phone Home v3): a marker pine, lit and shade
 *  halves on a bark trunk. Its tones come from lakeland.css (.lk-art). */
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
