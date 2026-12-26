import type { MetadataRoute } from "next";
import type { ProductConfig } from "./product";
import { nextBuildFromEnv } from "./nextBuild";
import { themeColorFor } from "./themeColor";
import { APPEARANCES } from "./appearance/ids";
import { APPEARANCE_POLICIES } from "./appearance/policy";
import { OMALANG_MANIFEST_ICONS } from "./productIcons";
import { devManifest } from "./devMark";

/** Storybook's ground is themeColorFor's value, so Lab and YKIPolku are unchanged. */
function defaultGround(product: ProductConfig): string {
  const appearance = APPEARANCE_POLICIES[product.id].defaultAppearance;
  if (appearance === "storybook") return themeColorFor(product.defaultTheme, nextBuildFromEnv());
  return APPEARANCES[appearance].bg[product.defaultTheme];
}

function liveManifest(product: ProductConfig): MetadataRoute.Manifest {
  return {
    name: product.displayName,
    short_name: product.displayName,
    description:
      product.id === "lab"
        ? "Personal language learning — themed vocabulary paths with spaced repetition."
        : product.id === "omalang"
          ? "Omalang language learning — lessons with spaced repetition."
          : "YKIPolku language learning — Finnish and Swedish lessons with spaced repetition.",
    start_url: "/",
    display: "standalone",
    // The splash is the page ground of the product's default appearance and mode.
    background_color: defaultGround(product),
    theme_color: defaultGround(product),
    icons:
      product.id === "ykipolku" || product.id === "omalang"
        ? OMALANG_MANIFEST_ICONS
        : [
            { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
            { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
            { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
  };
}

/** The manifest of the build: the live one, with the dev channel's marks (devMark.ts) only in the dev channel. */
export function createManifest(product: ProductConfig): MetadataRoute.Manifest {
  return devManifest(liveManifest(product), product.id === "ykipolku");
}
