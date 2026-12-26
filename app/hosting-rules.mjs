/*
 * Hosting rules shared by both builds. Vercel reads the arrays through
 * next.config.ts; the Cloudflare build writes Pages' _headers/_redirects from
 * the same source. Plain ESM so both can import it without a build step.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const rewriteRules = [
  // Keep dedicated-worker startup inside the /cloze offline shell scope.
  // Serve the generated public bundle unchanged, without a redirect.
  { source: "/cloze/sentence-worker.mjs", destination: "/sentence-worker.mjs" },
];

export const redirectRules = [
  {
    // The Reader tab was re-pointed at /reader/library when the
    // section-based reader shipped, but /reader kept serving the older
    // import-based one -- so every bookmark, deep link and remembered URL
    // still landed on a page that looks like the reader was never built.
    // A config redirect rather than a redirecting page: it happens before
    // any render, so it works with JavaScript disabled and costs no
    // client-side flash of the wrong screen.
    source: "/reader",
    destination: "/reader/library",
    permanent: false,
  },
  {
    // /pathways/browse is a dedicated page that sends the visitor to /pathways.
    // On Cloudflare Pages the /pathways/* shell rewrite would catch it first,
    // so this redirect is listed before it.
    source: "/pathways/browse",
    destination: "/pathways",
    permanent: false,
  },
];

/*
 * Cloudflare Pages rewrites for the dynamic page families. A static export
 * renders only the params generateStaticParams lists, so every family gets a
 * single prerendered "__shell" page; Pages rewrites /family/<id> to it with a
 * 200 so the URL stays and the client reads the real id from the pathname.
 *
 * Imported Reader documents use separate doc_ prefix rules in
 * pagesRedirectsFile so the static Reader pages keep their own assets.
 */
export const SHELL_REWRITES = [
  { from: "/grammar/checks/*", to: "/grammar/checks/__shell" },
  { from: "/grammar/concepts/*", to: "/grammar/concepts/__shell" },
  { from: "/grammar/lessons/*", to: "/grammar/lessons/__shell" },
  { from: "/grammar/practice/*", to: "/grammar/practice/__shell" },
  { from: "/library/*", to: "/library/__shell" },
  { from: "/pathways/*", to: "/pathways/__shell" },
  { from: "/reader/document/*", to: "/reader/document/__shell" },
  { from: "/reader/section/*", to: "/reader/section/__shell" },
  { from: "/session/*", to: "/session/__shell" },
];

/*
 * The route parameter of each family: the page file of its shell is named
 * after it. A test holds this list against the folders in src/app.
 */
const SHELL_PARAMS = {
  "/grammar/checks": "recordId",
  "/grammar/concepts": "conceptId",
  "/grammar/lessons": "lessonId",
  "/grammar/practice": "conceptId",
  "/library": "lessonId",
  "/pathways": "pathwayId",
  "/reader/document": "documentId",
  "/reader/section": "sectionId",
  "/session": "lessonId",
};

/*
 * A page's data files. The app asks for them when it opens /family/<id> from
 * inside. The general shell line would answer with the web page, which the app
 * cannot use, so it would load everything again. The page file's own name
 * holds "$d$"; the build copies it to SHELL_PAGE_ALIAS.
 */
export const SHELL_PAGE_ALIAS = "__next-page-segment.txt";

const pageFileName = (route) => `__next.${route.slice(1).split("/").join(".")}.__PAGE__.txt`;

const dataFileNames = (pageFile) => [
  "__next._tree.txt",
  "__next._index.txt",
  pageFile,
  "__next._full.txt",
];

/** The name Next gives the page file of a family's shell. */
export function shellPageFile({ from }) {
  const family = from.slice(0, -"/*".length);
  const param = SHELL_PARAMS[family];
  if (!param) throw new TypeError(`shell rewrite ${from} has no route parameter in SHELL_PARAMS`);
  return pageFileName(`${family}/$d$${param}`);
}

function shellDataRewrites(rule) {
  const pageFile = shellPageFile(rule);
  return [
    ...dataFileNames(pageFile).map((name) => ({
      source: `${rule.from}/${name}`,
      destination: `${rule.to}/${name === pageFile ? SHELL_PAGE_ALIAS : name}`,
    })),
    { source: `${rule.from}.txt`, destination: `${rule.to}.txt` },
  ];
}

/*
 * Real pages at or below a family's address. Cloudflare applies _redirects
 * before files, so the family's lines would answer for these pages' own data
 * files with the shell's: valid text of another page. Each file therefore has
 * a line that leads to itself, before the family's lines. So does each
 * shell's copied page file. No "*" and no ":splat": the desktop shell refuses
 * both in a target.
 */
const PAGES_IN_SHELL_FAMILIES = [
  { family: "/library/*", page: "/library" },
  { family: "/pathways/*", page: "/pathways" },
  { family: "/pathways/*", page: "/pathways/browse" },
];

function ownDataRewrites(shellRewrites) {
  const pageFiles = PAGES_IN_SHELL_FAMILIES
    .filter(({ family }) => shellRewrites.some((rule) => rule.from === family))
    .flatMap(({ page }) => dataFileNames(pageFileName(page)).map((name) => `${page}/${name}`));
  const aliases = shellRewrites.map((rule) => `${rule.to}/${SHELL_PAGE_ALIAS}`);
  return [...pageFiles, ...aliases].map((file) => ({ source: file, destination: file }));
}

const IMMUTABLE = "public, max-age=31536000, immutable";
const DAILY_REVALIDATE = "public, max-age=86400, must-revalidate";

// Pages takes literal paths, one-segment placeholders and a splat. Next also
// validates the version's shape. Both require a path below the version folder
// so the loose files directly under chunks/ and search/ keep their default.
const CACHE_HEADER_RULES = [
  { source: "/content/:lang/sentences/manifest.json", value: "no-store" },
  { source: "/content/:lang/manifest.json", value: "no-store" },
  {
    // Pathway overlays change under the same name. Revalidate the cached copy.
    source: "/content/:lang/pathways.:variant(v[0-9]+).json",
    pages: ["/content/:lang/pathways.v0.json", "/content/:lang/pathways.v1.json"],
    value: "no-cache",
  },
  {
    source: "/_next/static/:path+",
    pages: ["/_next/static/*"],
    value: IMMUTABLE,
  },
  {
    source: "/content/:lang/chunks/:ver([0-9a-f]{8})/:path+",
    pages: ["/content/:lang/chunks/:ver/*"],
    value: IMMUTABLE,
  },
  {
    // The sharder can rewrite search files under an existing course version.
    source: "/content/:lang/search/:ver([0-9a-f]{8})/:path+",
    pages: ["/content/:lang/search/:ver/*"],
    value: DAILY_REVALIDATE,
  },
  {
    source: "/fonts/:path+",
    pages: ["/fonts/*"],
    value: DAILY_REVALIDATE,
  },
];

export function headerRules(indexable) {
  return [
    ...CACHE_HEADER_RULES.map(({ source, value }) => ({
      source,
      headers: [{ key: "Cache-Control", value }],
    })),
    {
      source: "/(.*)",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        {
          key: "Permissions-Policy",
          value: "camera=(), microphone=(), geolocation=()",
        },
        // Keep pages and assets out of search results. The header covers JSON too.
        ...(indexable
          ? []
          : [{ key: "X-Robots-Tag", value: "noindex, nofollow" }]),
      ],
    },
  ];
}

export const PAGES_HEADER_RULES = [
  ...CACHE_HEADER_RULES.flatMap(({ source, pages = [source], value }) =>
    pages.map((path) => ({ path, headers: [["Cache-Control", value]] })),
  ),
  {
    path: "/*",
    headers: [
      ["X-Content-Type-Options", "nosniff"],
      ["Referrer-Policy", "strict-origin-when-cross-origin"],
      ["X-Frame-Options", "DENY"],
      ["Permissions-Policy", "camera=(), microphone=(), geolocation=()"],
    ],
  },
];

/*
 * Generic Cloudflare Pages kit. The two render functions hold
 * no YKIPolku value: another static site passes its own lists and writes the
 * results to <output folder>/_headers and <output folder>/_redirects. The
 * YKIPolku wrappers below feed them the lists above.
 */
function requireText(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

// rules: [{ path, headers: [[name, value], ...] }], in Pages pattern syntax;
// every rule needs a non-empty headers list.
export function renderPagesHeaders(rules) {
  const lines = [];
  rules.forEach((rule, index) => {
    const path = requireText(rule.path, `header rule ${index} path`);
    if (!Array.isArray(rule.headers) || rule.headers.length === 0) {
      throw new TypeError(`header rule ${index} (${path}) headers must be a non-empty array`);
    }
    lines.push(path);
    for (const [key, value] of rule.headers) {
      const name = requireText(key, `header rule ${index} name`);
      lines.push(`  ${name}: ${requireText(value, `header rule ${index} ${name}`)}`);
    }
    lines.push("");
  });
  return lines.join("\n");
}

// redirects: [{ source, destination, permanent }], written first; permanent
// is required and must be a boolean (true 301, false 302);
// rewrites: [{ source, destination }], served with 200 so the URL stays.
export function renderPagesRedirects(redirects = [], rewrites = []) {
  const lines = [];
  redirects.forEach((rule, index) => {
    const source = requireText(rule.source, `redirect ${index} source`);
    const destination = requireText(rule.destination, `redirect ${index} destination`);
    if (typeof rule.permanent !== "boolean") {
      throw new TypeError(`redirect ${index} (${source}) permanent must be true or false`);
    }
    lines.push(`${source} ${destination} ${rule.permanent ? 301 : 302}`);
  });
  rewrites.forEach((rule, index) => {
    const source = requireText(rule.source, `rewrite ${index} source`);
    const destination = requireText(rule.destination, `rewrite ${index} destination`);
    lines.push(`${source} ${destination} 200`);
  });
  return `${lines.join("\n")}\n`;
}

export function pagesHeadersFile(indexable) {
  return renderPagesHeaders(
    PAGES_HEADER_RULES.map((rule) =>
      rule.path === "/*" && !indexable
        ? { ...rule, headers: [...rule.headers, ["X-Robots-Tag", "noindex, nofollow"]] }
        : rule,
    ),
  );
}

export function pagesRedirectsFile(extraRewrites = []) {
  return renderPagesRedirects(redirectRules, [
    ...rewriteRules,
    // Match the fixed prefetch assets before the Flight and HTML fallbacks.
    { source: "/reader/doc_*/__next._tree.txt", destination: "/reader/__shell/__next._tree.txt" },
    { source: "/reader/doc_*/__next._index.txt", destination: "/reader/__shell/__next._index.txt" },
    { source: "/reader/doc_*/__next.reader.$d$documentId.__PAGE__.txt", destination: "/reader/__shell/__next-page-segment.txt" },
    { source: "/reader/doc_*/__next._full.txt", destination: "/reader/__shell/__next._full.txt" },
    { source: "/reader/doc_*.txt", destination: "/reader/__shell.txt" },
    { source: "/reader/doc_*", destination: "/reader/__shell" },
    ...ownDataRewrites(extraRewrites),
    ...extraRewrites.flatMap(shellDataRewrites),
    ...extraRewrites.map((rule) => ({ source: rule.from, destination: rule.to })),
  ]);
}

/*
 * Build channel. POLKU_BUILD_CHANNEL=dev marks a private build behind
 * Cloudflare Access. A dev-channel build is never indexable, and it is the
 * only build where preview-only features may switch on. Vercel, the public
 * Cloudflare build and Tauri all get previewFeatures() === false. Preview-only
 * features must read NEXT_PUBLIC_POLKU_PREVIEW_FEATURES (set in next.config.ts),
 * never their own flag. A preview build also carries DEV_CHANNEL_MARKER in out/.
 */
export const DEV_CHANNEL_MARKER = "polku-dev-channel.txt";
export const DEV_CHANNEL_MARKER_TEXT =
  "POLKU_BUILD_CHANNEL=dev\nNEXT_PUBLIC_POLKU_PREVIEW_FEATURES=1\n";

export function isDevChannel(env) {
  return Boolean(env) && env.POLKU_BUILD_CHANNEL === "dev";
}

export function previewFeatures(env) {
  return (
    isDevChannel(env) &&
    env.POLKU_DEPLOY_TARGET === "cloudflare" &&
    !env.VERCEL &&
    env.POLKU_INDEXABLE !== "1"
  );
}

/*
 * Private alpha build: a dev-channel build that carries one signed setting of
 * its own. It keeps every dev guard and the dev marker, so public checks refuse
 * it by that marker (the second marker is verified by the private stage and
 * host helper). The DEV marks go away; the rest of the dev channel (Guided,
 * grammar pages, course tree) stays.
 */
export const PRIVATE_ALPHA_KIND = "omalang-alpha";
export const PRIVATE_ALPHA_HOST = "app.omalang.com";
export const PRIVATE_ALPHA_MARKER = "polku-omalang-alpha.txt";
export const PRIVATE_ALPHA_MARKER_TEXT =
  `POLKU_BUILD_KIND=${PRIVATE_ALPHA_KIND}\nhost=${PRIVATE_ALPHA_HOST}\n`;

export function privateAlpha(env) {
  return (
    previewFeatures(env) &&
    env.NEXT_PUBLIC_POLKU_PRODUCT === "omalang" &&
    env.POLKU_BUILD_KIND === PRIVATE_ALPHA_KIND
  );
}

/*
 * Public release deny list. A static export publishes every file in
 * its output folder; on Vercel src/proxy.ts hides these at request time, but a
 * static host has no proxy. Every export except the private dev channel
 * (previewFeatures: Access-gated, owner only) leaves them out:
 * scripts/build/host-build.mjs removes them, scripts/build/check-public-build.mjs
 * and scripts/cf/stage-deploy.mjs refuse them. Paths are relative to the output
 * folder, with forward slashes.
 *   files:  exactly this file.
 *   routes: the page in every exported form: <route>, <route>.html,
 *           <route>.txt and everything under the <route>/ folder.
 */
export const PUBLIC_RELEASE_DENY = Object.freeze({
  files: Object.freeze(["curation-queue.json", "content/calibration-pool.json"]),
  routes: Object.freeze(["review", "calibrate", "curate", "dev"]),
});

/*
 * The fixed YKIPolku release languages. A test checks them
 * against PRODUCT_REGISTRY.ykipolku.languageAllowlist.
 */
export const PUBLIC_RELEASE_LANGUAGES = Object.freeze(["fi", "sv"]);

export function publicReleaseLanguages(env = process.env) {
  if (env.NEXT_PUBLIC_POLKU_PRODUCT !== "omalang") return PUBLIC_RELEASE_LANGUAGES;
  // Load the app resolver only for Omalang. Standalone hosting tools and
  // YKIPolku fixtures can use the fixed rules without loading app modules.
  const { resolveOmalangLanguages } = require("./src/lib/productConfig.ts");
  return resolveOmalangLanguages(env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES);
}

export function publicLanguageAdmissionMessage(error) {
  return error?.code === "OMALANG_LANGUAGE_ADMISSION" ? error.message : null;
}

export function deniedInPublicRelease(relPath) {
  const rel = String(relPath).split("\\").join("/");
  if (PUBLIC_RELEASE_DENY.files.includes(rel)) return true;
  return PUBLIC_RELEASE_DENY.routes.some(
    (route) =>
      rel === route ||
      rel === `${route}.html` ||
      rel === `${route}.txt` ||
      rel.startsWith(`${route}/`),
  );
}

/** Reader manifests without an explicitly public licence remain private. */
export const PUBLIC_LICENCES = new Set(["CC BY 4.0", "CC BY-SA 4.0", "CC0 1.0", "public domain"]);
