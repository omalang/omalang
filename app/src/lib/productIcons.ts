import type { Metadata, MetadataRoute } from "next";

/**
 * Omalang's icons: "Bubble". The
 * drawings are in design-omalang-logo/a-bubble; the files here are copies of
 * its mark and of its PNG renders.
 *
 * Browsers fetch icons without credentials, so every path below is also on
 * the proxy matcher's public list (src/proxy.ts).
 */
export const OMALANG_ICON = {
  svg: "/omalang-icon.svg",
  png32: "/omalang-favicon-32.png",
  appleTouch180: "/omalang-apple-touch-180.png",
  png192: "/omalang-icon-192.png",
  png512: "/omalang-icon-512.png",
} as const;

/** The icon links of Omalang's pages. */
export const OMALANG_HEAD_ICONS = {
  icon: [
    { url: OMALANG_ICON.svg, type: "image/svg+xml" },
    { url: OMALANG_ICON.png32, sizes: "32x32", type: "image/png" },
  ],
  apple: [{ url: OMALANG_ICON.appleTouch180, sizes: "180x180", type: "image/png" }],
} satisfies NonNullable<Metadata["icons"]>;

/** The icons of Omalang's web manifest. The tile keeps the mark inside the middle 56 percent, so a launcher mask leaves it whole. */
export const OMALANG_MANIFEST_ICONS = [
  { src: OMALANG_ICON.png192, sizes: "192x192", type: "image/png", purpose: "any" },
  { src: OMALANG_ICON.png512, sizes: "512x512", type: "image/png", purpose: "any" },
  { src: OMALANG_ICON.png512, sizes: "512x512", type: "image/png", purpose: "maskable" },
] satisfies NonNullable<MetadataRoute.Manifest["icons"]>;
