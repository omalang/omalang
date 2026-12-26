/** Routes that render the app shell (nav). Sessions are stages without it. */
export function shouldShowAppShell(pathname: string): boolean {
  return (
    pathname !== "/login" &&
    pathname !== "/login/" &&
    pathname !== "/session" &&
    !pathname.startsWith("/session/") &&
    // Sentence practice is a session too: the stage bar is its only chrome.
    pathname !== "/cloze" &&
    !pathname.startsWith("/cloze/") &&
    // Grammar's questions stand on the lesson's stage.
    !isGrammarStagePath(pathname) &&
    // The lake moment is a threshold stage with its own Continue.
    !isLakeMomentPath(pathname)
  );
}

/**
 * The grammar pages that ask questions: a lesson, a topic's practice, a check
 * and the due review. Grammar's overview and its explanations keep the tabs.
 */
export function isGrammarStagePath(pathname: string): boolean {
  return /^\/grammar\/(?:(?:lessons|practice|checks)\/[^/]+|review)\/?$/.test(pathname);
}

/** The lake moment (LAKE_MOMENT_PATH in lakeMoment.ts). */
export function isLakeMomentPath(pathname: string): boolean {
  return pathname === "/lake" || pathname === "/lake/";
}

/** View-transition type carried by primary-navigation links (tab bar and
 *  brand). The page wrapper animates only navigations tagged with it. */
export const TAB_TRANSITION = "nav-tab";

/**
 * Under the next build, the screens whose header chrome (the wordmark, Beta
 * chip, report flag, theme toggle and guest line) takes the Lakeland look
 * (Phone Home v3): every screen with the app shell, so the header is the
 * same everywhere and switching screens moves nothing.
 * Each keeps its own ground under the chrome (lakelandGround), and the
 * screens not redrawn yet keep their own content and gutter.
 */
export function lakelandChromeRoute(pathname: string): boolean {
  // Grammar's stages have no header, but keep the look's answer here: without it
  // AppShell would put the old look's guest strip above the question.
  return shouldShowAppShell(pathname) || isGrammarStagePath(pathname);
}

/**
 * The ground under the Lakeland header and guest line: the screen's own, so
 * they meet it with no seam and no hairline (app/lakeland.css).
 * - "canvas": the threshold screens, Home and the trail (tokens-v4 §1.1),
 *   the course library and Settings, overviews;
 * - "surface": a page: a pathway's own screen, every grammar screen, a
 *   lesson's words, Search, and the pages behind Settings;
 * - "page": a screen not redrawn yet that paints the app's ground flat, or
 *   one it publishes itself while shown (usePageGround: the Reader's screens
 *   their canvas, surface or page colour, a lake gate its surface);
 * - "bare": a screen not redrawn yet that sits on the bare body: the app's
 *   ground under its film grain.
 * A lake gate publishes the page surface over any of these (usePageGround's
 * SURFACE_GROUND).
 */
export type LakelandGround = "canvas" | "surface" | "page" | "bare";

/** Screens that paint no ground of their own, in every state. */
const BARE_ROUTES = new Set(["/pathways/browse"]);

/**
 * Settings and account, redrawn: Settings, a tab and an overview,
 * sits on the canvas; the pages behind it are pages, on the surface, as a
 * pathway's screen is under the trail.
 */
const SETTINGS_CANVAS_ROUTES = new Set(["/settings"]);
const SETTINGS_SURFACE_ROUTES = new Set([
  "/language",
  "/known-words",
  "/known-issues",
  "/reports",
  "/attributions",
  "/privacy",
  "/terms",
  // The appearance pages behind Settings (components/appearance/AppearanceSettings).
  "/settings/advanced",
  "/settings/reset-appearance",
]);

export function lakelandGround(pathname: string): LakelandGround {
  if (pathname === "/" || pathname === "/pathways" || pathname === "/pathways/") return "canvas";
  if (isPathwayScreenPath(pathname) || isGrammarPath(pathname)) return "surface";
  const library = libraryAreaGround(pathname);
  if (library) return library;
  const route = pathname.replace(/(.)\/$/, "$1");
  if (SETTINGS_CANVAS_ROUTES.has(route)) return "canvas";
  if (SETTINGS_SURFACE_ROUTES.has(route)) return "surface";
  return BARE_ROUTES.has(route) ? "bare" : "page";
}

/**
 * The privacy notice and the terms of use: public documents with no
 * account-owned data. They paint before the account namespace is ready
 * (AccountLocalStateBoundary), and sync waits until it is (AppBootstrap).
 */
export function isLegalDocumentPath(pathname: string): boolean {
  const path = pathname.replace(/(.)\/$/, "$1");
  return path === "/privacy" || path === "/terms";
}

/** Grammar's screens: study pages on the page surface. */
export function isGrammarPath(pathname: string): boolean {
  return pathname === "/grammar" || pathname.startsWith("/grammar/");
}

/**
 * The Library area, redrawn: the
 * course library is an overview on the canvas; a lesson's words and Search
 * are pages on the surface. null for any other screen.
 */
function libraryAreaGround(pathname: string): LakelandGround | null {
  const path = pathname.replace(/(.)\/$/, "$1");
  if (path === "/library") return "canvas";
  if (path.startsWith("/library/") || path === "/search") return "surface";
  return null;
}

/**
 * Under the Lakeland chrome, Home draws the guest line itself, over its
 * landscape's sky; on every other screen the shell draws it under the header,
 * in the same place. Grammar's stages have none, as no lesson has (a grammar
 * lesson never had one: AppShell shouldShowGuestUpgradePrompt).
 */
export function pageDrawsGuestLine(pathname: string): boolean {
  return pathname === "/" || isGrammarStagePath(pathname);
}

/**
 * A pathway's own screen under the trail (a page, not a threshold); not the
 * older browse list at /pathways/browse.
 */
export function isPathwayScreenPath(pathname: string): boolean {
  if (!pathname.startsWith("/pathways/")) return false;
  const rest = pathname.slice("/pathways/".length).replace(/\/$/, "");
  return rest !== "" && rest !== "browse";
}
