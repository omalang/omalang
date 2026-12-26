/**
 * Distinguish development builds from the live app with five marks: the web
 * manifest name, the icons, the theme colour, a banner and the page title. They are all driven by ONE switch,
 * the one the dev channel already has: NEXT_PUBLIC_POLKU_PREVIEW_FEATURES, which next.config.ts sets from
 * hosting-rules.mjs `previewFeatures()`. That is "1" only in a build with POLKU_BUILD_CHANNEL=dev for the
 * Cloudflare target, never on Vercel, never in the public Cloudflare build, never in a Tauri build or `next dev`.
 * Every other build reads "0", so every mark below returns its input unchanged and production is untouched.
 *
 * The value is inlined at build time (next.config.ts `env`), so no URL, query or stored value can turn a mark
 * on. It is read at call time, not at import, so a test can stub it.
 *
 * The private alpha build stays in the dev channel but takes the marks away: the marks ask `devMarksShown()`
 * (the dev channel, not the alpha build), while the functions of the channel (Guided, grammar pages, the
 * course tree) ask `devMarkOn()`.
 */
import type { Metadata, MetadataRoute, Viewport } from "next";
import { OMALANG_ICON } from "./productIcons";

/** The DEV colour: the theme colour, the banner ground and the icon ground. White on it is 5.18 : 1. */
export const DEV_MARK_COLOR = "#c2410c";

/** The height of the DEV banner in px (components/DevBanner.tsx): slim, and counted in --app-banner-height. */
export const DEV_BANNER_HEIGHT_PX = 22;

/** Every page title starts with this in the dev channel (a middle dot, never a dash). */
export const DEV_TITLE_PREFIX = "DEV · ";

export function devMarkOn(): boolean {
  return process.env.NEXT_PUBLIC_POLKU_PREVIEW_FEATURES === "1";
}

/** Whether the DEV marks show: the dev channel, except the private alpha build (NEXT_PUBLIC_POLKU_PRIVATE_ALPHA=1). */
export function devMarksShown(): boolean {
  return devMarkOn() && process.env.NEXT_PUBLIC_POLKU_PRIVATE_ALPHA !== "1";
}

/** The installed app's name: "YKIPolku" becomes "YKIPolku DEV" in the dev channel only. */
export function devName(name: string): string {
  return devMarksShown() ? `${name} DEV` : name;
}

/** A page title: "Settings" becomes "DEV · Settings" in the dev channel only. */
export function devTitle(title: string): string {
  return devMarksShown() ? DEV_TITLE_PREFIX + title : title;
}

/**
 * The root layout's title. Off: the product name, exactly as before. On: a default for pages with no title of
 * their own, and a template that puts the prefix before every plain string title a page sets. A page that sets
 * `{ absolute }` skips the template and wraps its own title in devTitle().
 */
export function devRootTitle(name: string): NonNullable<Metadata["title"]> {
  return devMarksShown() ? { default: DEV_TITLE_PREFIX + name, template: DEV_TITLE_PREFIX + "%s" } : name;
}

/** The browser bar colour of the markup itself: one theme-color meta in the dev channel, none in any other build. */
export function devViewport(): Viewport {
  return devMarksShown() ? { themeColor: DEV_MARK_COLOR } : {};
}

/** The colour the browser bar takes: the page ground, except in the dev channel, where it is always the DEV colour. */
export function devThemeColor(ground: string): string {
  return devMarksShown() ? DEV_MARK_COLOR : ground;
}

/**
 * The dev icons use the Omalang icons in public/.
 */
export const DEV_ICON = {
  svg: OMALANG_ICON.svg,
  png32: OMALANG_ICON.png32,
  png192: OMALANG_ICON.png192,
  png512: OMALANG_ICON.png512,
} as const;

/** The icons of the dev web manifest. */
export const DEV_MANIFEST_ICONS = [
  { src: DEV_ICON.png192, sizes: "192x192", type: "image/png", purpose: "any" },
  { src: DEV_ICON.png512, sizes: "512x512", type: "image/png", purpose: "any" },
  { src: DEV_ICON.png512, sizes: "512x512", type: "image/png", purpose: "maskable" },
] satisfies NonNullable<MetadataRoute.Manifest["icons"]>;

/**
 * The web manifest of the dev channel: the live manifest with its name, short name and theme colour marked and,
 * for YKIPolku (`ownIcons`), its icons replaced by the dev icons. Anything else (the description, the start
 * address, the display mode, the splash ground) is the live manifest's. With the switch off it is the live
 * manifest itself.
 */
export function devManifest(live: MetadataRoute.Manifest, ownIcons: boolean): MetadataRoute.Manifest {
  if (!devMarksShown()) return live;
  return {
    ...live,
    name: devName(live.name ?? ""),
    short_name: devName(live.short_name ?? ""),
    theme_color: DEV_MARK_COLOR,
    ...(ownIcons ? { icons: DEV_MANIFEST_ICONS } : {}),
  };
}

/** The icon links of the dev pages: an svg, a 32 px png and an apple touch icon. */
export const DEV_HEAD_ICONS = {
  icon: [
    { url: DEV_ICON.svg, type: "image/svg+xml" },
    { url: DEV_ICON.png32, sizes: "32x32", type: "image/png" },
  ],
  apple: [{ url: DEV_ICON.png192, sizes: "192x192", type: "image/png" }],
} satisfies NonNullable<Metadata["icons"]>;
