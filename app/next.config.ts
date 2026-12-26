import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { NextConfig } from "next";
import packageJson from "./package.json" with { type: "json" };
import { resolveProduct } from "./src/lib/product";
import { rewriteRules, redirectRules, headerRules, previewFeatures, privateAlpha, publicReleaseLanguages } from "./hosting-rules.mjs";
import { parseGrammarReferenceCatalog } from "./src/lib/grammarReferenceData";
import { buildGrammarPublication } from "./scripts/offline/write-build-id.cjs";
import { browserAlpha } from "./scripts/build/alpha-guided.mjs";
import { publicSampleValue } from "./scripts/build/public-sample.mjs";

import { buildReaderPublicPaths } from "./scripts/build/reader-public-paths.mjs";
import * as policy from "./src/lib/reader/publicPolicy";
import { documentIdOf, manifestUrl } from "./src/lib/reader/documentManifest";
import { sectionUrl } from "./src/lib/reader/sectionSource";
import { TOKEN_COLUMNS } from "./src/lib/reader/section";
import { isReaderEnabled } from "./src/lib/reader/flag";

const PRODUCT = resolveProduct(process.env.NEXT_PUBLIC_POLKU_PRODUCT);
const STATIC_EXPORT = process.env.POLKU_DEPLOY_TARGET === 'cloudflare' || process.env.POLKU_DEPLOY_TARGET === 'static';
const PUBLIC_SAMPLE = publicSampleValue(
  process.cwd(), process.env.POLKU_DEPLOY_TARGET, process.env.POLKU_PUBLIC_SAMPLE,
);
/**
 * Preview build: only a local build run with POLKU_PREVIEW=1 is
 * one. A hosted build (Vercel, Cloudflare Pages) or a Cloudflare export is
 * always public, whatever its environment says. Inlined through `env` below,
 * so every bundle reads it as a constant (src/lib/previewBuild.ts).
 */
const PREVIEW_BUILD =
  process.env.POLKU_PREVIEW === "1" &&
  !process.env.VERCEL &&
  !process.env.CF_PAGES &&
  process.env.POLKU_DEPLOY_TARGET !== "cloudflare";
const BUILD_ID_FILE = path.join(process.cwd(), ".polku-build-id");
const buildId = fs.existsSync(BUILD_ID_FILE) ? fs.readFileSync(BUILD_ID_FILE, "utf8").trim() : null;
const alphaGuided = browserAlpha(process.cwd(), buildId);
const releaseName = (() => {
  if (!alphaGuided) return "";
  try {
    const generation = (JSON.parse(alphaGuided) as { generation?: unknown }).generation;
    return typeof generation === "string" ? generation : "";
  } catch {
    return "";
  }
})();
const { identities, references } = PUBLIC_SAMPLE === "1"
  ? { identities: {}, references: {} }
  : buildGrammarPublication(
      alphaGuided ? process.env.POLKU_PRIVATE_CONTENT_ROOT! : path.join(process.cwd(), "public/content"),
      publicReleaseLanguages(process.env),
      PRODUCT.id === "omalang" && process.env.POLKU_BUILD_CHANNEL === "dev",
      parseGrammarReferenceCatalog,
    );

/**
 * This build's commit: Vercel names it;
 * a local build asks git; anything else is "dev". Shown in Settings and
 * stamped into reports, with the build time.
 */
function buildCommit(): string {
  const vercel = process.env.VERCEL_GIT_COMMIT_SHA;
  if (vercel) return vercel.slice(0, 7);
  const cfPages = process.env.CF_PAGES_COMMIT_SHA;
  if (cfPages) return cfPages.slice(0, 7);
  try {
    return execSync("git rev-parse --short=7 HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || "dev";
  } catch {
    return "dev";
  }
}

// NOTE: `distDir` cannot move `.next` outside the app folder: Next resolves it
// relative to the project root, so an absolute path is appended to the app
// directory rather than replacing it.
//
// Keep `.next` in a local folder when a sync tool holds manifest files open
// long enough that Next's rename fails and the dev server stops.

const nextConfig: NextConfig = {
  // Local runs only: worktrees whose node_modules is a link outside the
  // worktree set POLKU_TURBOPACK_ROOT to a folder holding both; unset (Vercel, CI) leaves Turbopack as before.
  ...(process.env.POLKU_TURBOPACK_ROOT ? { turbopack: { root: process.env.POLKU_TURBOPACK_ROOT } } : {}),
  poweredByHeader: false,
  generateBuildId: async () => buildId,
  env: {
    POLKU_READER_PUBLIC_PATHS: JSON.stringify(buildReaderPublicPaths(
      path.join(process.cwd(), "public/sections"), publicReleaseLanguages(process.env),
      PRODUCT.id === "omalang" && PUBLIC_SAMPLE !== "1" && !STATIC_EXPORT && isReaderEnabled(),
      process.env.NODE_ENV === "production",
      { ...policy, documentIdOf, manifestUrl, sectionUrl, minimumStride: TOKEN_COLUMNS.lexical + 1 },
    )),
    NEXT_PUBLIC_BUILD_COMMIT: buildCommit(),
    NEXT_PUBLIC_BUILD_TIME: new Date().toISOString(),
    NEXT_PUBLIC_APP_VERSION: packageJson.version,
    NEXT_PUBLIC_RELEASE_NAME: releaseName,
    POLKU_ALPHA_GUIDED: alphaGuided,
    POLKU_ALPHA_REQUIRED: alphaGuided ? "1" : "0",
    NEXT_PUBLIC_POLKU_BUILD_ID: buildId ?? "dev",
    NEXT_PUBLIC_POLKU_GRAMMAR_IDENTITIES: JSON.stringify(identities),
    NEXT_PUBLIC_POLKU_GRAMMAR_REFERENCES: JSON.stringify(references),
    POLKU_PREVIEW: PREVIEW_BUILD ? "1" : "0",
    // "1" only in a private dev-channel Cloudflare build behind Access.
    NEXT_PUBLIC_POLKU_PREVIEW_FEATURES: previewFeatures(process.env) ? "1" : "0",
    NEXT_PUBLIC_POLKU_PRIVATE_ALPHA: privateAlpha(process.env) ? "1" : "0",
    NEXT_PUBLIC_POLKU_STATIC_EXPORT: STATIC_EXPORT ? "1" : "0",
    NEXT_PUBLIC_OMALANG_SAMPLE: PUBLIC_SAMPLE,
  },
  // Routing and header rules live in hosting-rules.mjs so both builds share one source.
  // The server build applies them here (including the /cloze offline worker rewrite);
  // the Cloudflare static export cannot, so scripts/cf/build-cloudflare.mjs writes
  // them into Pages' _headers/_redirects instead.
  ...(STATIC_EXPORT
    ? {
        output: "export" as const,
        images: { unoptimized: true },
        // pageExtensions leaves the API route handlers (route.ts) and
        // src/proxy.ts out of the static build; YKIPolku pages pass through
        // proxy.ts in account mode anyway.
        pageExtensions: ["tsx"],
      }
    : {
        async rewrites() {
          return rewriteRules;
        },
        async redirects() {
          return redirectRules;
        },
        async headers() {
          return headerRules(PRODUCT.flags.indexable);
        },
      }),
};

export default nextConfig;
