const fs = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const zlib = require("node:zlib");
const { matchPattern } = require("../build/pages-path-pattern.cjs");
const { buildGrammarIdentities } = require("./write-build-id.cjs");

// Protects how much a device loads and keeps for offline use. The service
// worker checks this limit again on the device and needs room below it; it
// also stays below "everything with fonts" so that switch cannot arrive by
// a small version bump.
const SHELL_MAX_ENCODED = 2.5 * 1024 * 1024;
const MANIFEST_BODY = path.join(".next", "server", "app", "manifest.webmanifest.body");

function resolveCap(env) {
  const raw = env && env.SHELL_MAX_ENCODED_OVERRIDE;
  if (raw === undefined || raw === "") return SHELL_MAX_ENCODED;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error("invalid SHELL_MAX_ENCODED_OVERRIDE");
  return value;
}

function encodedSize(buffer) {
  return zlib.gzipSync(buffer, { level: 9 }).length;
}

function shellDependencies(html) {
  const urls = [];
  const tags = /<!--[^]*?-->|<([a-z][a-z0-9:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  let tag;
  while ((tag = tags.exec(html))) {
    if (!tag[1]) continue;
    const name = tag[1].toLowerCase();
    if (name === "base") throw new Error("invalid-shell-asset");
    if (name === "script" || name === "style" || name === "textarea" || name === "title") {
      const end = new RegExp("</" + name + "\\s*>", "gi");
      end.lastIndex = tags.lastIndex;
      if (!end.exec(html)) throw new Error("invalid-shell-document");
      tags.lastIndex = end.lastIndex;
    }
    if (name !== "script" && name !== "link") continue;
    const attrs = Object.create(null);
    const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let attr;
    while ((attr = attributes.exec(tag[2]))) {
      const key = attr[1].toLowerCase();
      if (!(key in attrs)) attrs[key] = attr[2] ?? attr[3] ?? attr[4] ?? "";
    }
    const rel = (attrs.rel || "").toLowerCase().split(/\s+/);
    const needed = name === "script"
      ? "src" in attrs && !("nomodule" in attrs)
      : rel.includes("stylesheet") || rel.includes("preload") && (attrs.as || "").toLowerCase() === "font";
    if (!needed) continue;
    const value = attrs[name === "script" ? "src" : "href"];
    if (!value) throw new Error("invalid-shell-asset");
    const decoded = value.replace(/&(?:amp|quot|apos|lt|gt|#(?:x[0-9a-f]+|[0-9]+));/gi, (entity) => {
      const named = { "&amp;": "&", "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">" };
      if (entity[1] !== "#") return named[entity.toLowerCase()];
      const hex = entity[2].toLowerCase() === "x";
      return String.fromCodePoint(parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10));
    });
    const cleaned = decoded.split(/[?#]/, 1)[0];
    if (cleaned.startsWith("/_next/static/")) urls.push(cleaned);
  }
  return [...new Set(urls)];
}

function routeHtmlFile(appDir, family) {
  const clean = family.replace(/^\//, "");
  const relative = clean === "" ? "index.html" : clean + ".html";
  return path.join(appDir, ".next", "server", "app", relative);
}

function matchingRedirect(routesManifest, hostingRedirects, url) {
  const redirects = routesManifest && Array.isArray(routesManifest.redirects) ? routesManifest.redirects : [];
  for (const entry of redirects) {
    if (!entry || entry.internal === true || !entry.regex) continue;
    const regex = entry.regex instanceof RegExp ? entry.regex : new RegExp(entry.regex);
    if (regex.test(url)) return entry;
  }
  const rule = hostingRedirects.find(({ source }) => matchPattern(source, url));
  return rule ? { destination: rule.destination, statusCode: rule.permanent ? 301 : 302 } : null;
}

function shellDocuments({ appDir, families, routesManifest, hostingRedirects = [], staticExport = false, exists = fs.existsSync }) {
  const documents = [];
  const redirects = [];
  for (const row of families) {
    if (row?.family === "/reader/[documentId]" && row.outcome === "D3") {
      const url = "/reader/__shell";
      const file = routeHtmlFile(appDir, url);
      if (matchingRedirect(routesManifest, hostingRedirects, url)) throw new Error("Reader shell redirects");
      if (!exists(file)) throw new Error("shell document missing: " + url);
      if (!documents.some((entry) => entry.url === url)) documents.push({ url, kind: "document", file });
      continue;
    }
    if (!row || (row.outcome !== "S" && row.outcome !== "P")) continue;
    const url = row.outcome === "S" ? row.family : row.shellPath;
    if (row.outcome === "P" && !url) throw new Error(`shell path missing: ${row.family}`);
    const redirect = matchingRedirect(routesManifest, hostingRedirects, url);
    if (redirect) {
      redirects.push({ family: row.family, destination: redirect.destination, statusCode: redirect.statusCode });
      continue;
    }
    if (row.outcome === "S" || (staticExport && url === "/grammar/concepts/__shell")) {
      const file = routeHtmlFile(appDir, url);
      if (!exists(file)) throw new Error(`shell document missing: ${row.family}`);
      documents.push({ url, kind: "document", file });
    } else {
      documents.push({ url, kind: "document", file: null });
    }
  }
  return { documents, redirects };
}

function walkFiles(dir, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(file, out);
    else if (entry.isFile()) out.push(file);
  }
}

function compareUrl(a, b) {
  return a.url < b.url ? -1 : a.url > b.url ? 1 : 0;
}

function staticAssets(appDir) {
  const root = path.join(appDir, ".next", "static");
  const assets = [];
  for (const sub of ["chunks", "css", "media"]) {
    const dir = path.join(root, sub);
    if (!fs.existsSync(dir)) continue;
    const files = [];
    walkFiles(dir, files);
    for (const file of files) {
      if (file.endsWith(".map")) continue;
      const relative = path.relative(root, file).split(path.sep).join("/");
      assets.push({ url: `/_next/static/${relative}`, kind: "asset", file });
    }
  }
  assets.sort(compareUrl);
  return assets;
}

function manifestAssets(appDir) {
  const manifestFile = path.join(appDir, MANIFEST_BODY);
  if (!fs.existsSync(manifestFile)) throw new Error("manifest missing");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  const assets = [{ url: "/manifest.webmanifest", kind: "manifest", file: manifestFile }];
  const seen = new Set();
  const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
  for (const icon of icons) {
    const src = icon && icon.src;
    if (typeof src !== "string" || !src.startsWith("/")) throw new Error(`manifest icon missing: ${src}`);
    if (seen.has(src)) continue;
    seen.add(src);
    const file = path.join(appDir, "public", src.replace(/^\//, ""));
    if (!fs.existsSync(file)) throw new Error(`manifest icon missing: ${src}`);
    assets.push({ url: src, kind: "icon", file });
  }
  return assets;
}

function workerAsset(appDir) {
  const file = path.join(appDir, "public", "sentence-worker.mjs");
  if (!fs.existsSync(file)) throw new Error("sentence worker missing");
  return { url: "/cloze/sentence-worker.mjs", kind: "worker", file };
}

function chooseSet({ required, assets, referenced, cap }) {
  const fullEntries = [...required, ...assets];
  const fullBytes = fullEntries.reduce((sum, entry) => sum + entry.encoded, 0);
  if (fullBytes <= cap) return { mode: "full", scripts: "all", entries: fullEntries, encodedBytes: fullBytes };
  const assetByUrl = new Map(assets.map((asset) => [asset.url, asset]));
  const refs = referenced instanceof Set ? referenced : new Set(referenced || []);
  for (const url of refs) {
    if (!assetByUrl.has(url)) throw new Error(`referenced asset missing: ${url}`);
  }
  const entries = [...required, ...assets.filter((asset) =>
    refs.has(asset.url) || asset.url.endsWith(".js"))];
  const encodedBytes = entries.reduce((sum, entry) => sum + entry.encoded, 0);
  if (encodedBytes <= cap) return { mode: "referenced", scripts: "all", entries, encodedBytes };
  throw new Error(`shell-budget-exceeded: ${encodedBytes} > ${cap}`);
}

async function omalangAdmission(appDir, env, root = path.join(appDir, "public")) {
  if (env.NEXT_PUBLIC_POLKU_PRODUCT !== "omalang") return undefined;
  const { resolveOmalangLanguages } = await import("../../src/lib/productConfig.ts");
  const languages = resolveOmalangLanguages(env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES);

  // OD5b writes a v1 Reader catalogue with an assets map from canonical
  // /sections/*.json paths (excluding the catalogue) to lowercase SHA-256.
  const catalogue = fs.readFileSync(path.join(root, "sections/catalogue.json"), "utf8");
  const { version, documents, assets } = JSON.parse(catalogue);
  if (version !== 1 || !Array.isArray(documents) || !assets ||
      typeof assets !== "object" || Array.isArray(assets)) {
    throw new Error("Omalang Reader publication metadata missing or invalid");
  }
  const expected = new Set();
  for (const document of documents) {
    if (!document || !["fi", "sv"].includes(document.lang) || !languages.includes(document.lang)) {
      throw new Error("Omalang Reader catalogue contains an excluded language");
    }
    if (typeof document.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(document.id)) {
      throw new Error("Omalang Reader catalogue has an invalid document ID");
    }
    const url = `/sections/${document.id}.manifest.json`;
    const manifest = JSON.parse(fs.readFileSync(path.join(root, url.slice(1)), "utf8"));
    if (manifest.id !== document.id || manifest.lang !== document.lang ||
        !Array.isArray(manifest.sections) || manifest.sections.length !== document.sections) {
      throw new Error("Omalang Reader catalogue manifest mismatch: " + url);
    }
    expected.add(url);
    for (const section of manifest.sections) {
      if (!section || typeof section.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(section.id)) {
        throw new Error("Omalang Reader publication has an invalid section ID");
      }
      expected.add(`/sections/${section.id}.json`);
    }
  }
  if (Object.keys(assets).length !== expected.size) throw new Error("Omalang Reader publication asset set mismatch");
  for (const [url, digest] of Object.entries(assets)) {
    if (!expected.has(url) || url === "/sections/catalogue.json" || typeof digest !== "string" ||
        !/^[0-9a-f]{64}$/.test(digest)) {
      throw new Error("Omalang Reader publication asset metadata invalid");
    }
    const bytes = fs.readFileSync(path.join(root, url.slice(1)));
    if (createHash("sha256").update(bytes).digest("hex") !== digest) {
      throw new Error("Omalang Reader publication asset digest mismatch: " + url);
    }
  }
  return { languages, reader: { catalogue, assets } };
}

function sampleAdmission(env) {
  const language = env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES;
  if (!language || !/^[a-z]{2,3}$/.test(language)) {
    throw new Error("App shell requires the admitted sample pack language");
  }
  const assets = {};
  const catalogue = JSON.stringify({ version: 1, documents: [], assets });
  return { languages: [language], reader: { catalogue, assets } };
}

function embeddedData({ buildId, cap, chosen, redirects, families, omalang, grammar, outageFallback = false }) {
  const entries = chosen.entries
    .map((entry) => {
      const out = { url: entry.url, kind: entry.kind, encoded: entry.encoded };
      if (entry.estimated) out.estimated = true;
      return out;
    })
    .sort(compareUrl);
  return {
    schema: 1,
    buildId,
    cap,
    mode: chosen.mode,
    encodedBytes: chosen.encodedBytes,
    runtimeCacheStatic: chosen.mode === "referenced",
    entries,
    redirects,
    families: families.map(({ public: isPublic, ...row }) =>
      outageFallback === true && isPublic === true ? { ...row, outageFallback: true } : row),
    grammar,
    ...(omalang ? { omalang } : {}),
  };
}

async function run({ appDir, env, bundle, guideRows = [] }) {
  // Static exports leave hosting redirects out of Next's routes manifest.
  const { redirectRules: hostingRedirects, publicReleaseLanguages } = await import("../../hosting-rules.mjs");
  const families = JSON.parse(fs.readFileSync(path.join(appDir, "src/offline-sw/routeFamilies.json"), "utf8"));
  const routesManifest = JSON.parse(fs.readFileSync(path.join(appDir, ".next/routes-manifest.json"), "utf8"));
  const buildId = fs.readFileSync(path.join(appDir, ".next/BUILD_ID"), "utf8").trim();
  const producingEnv = JSON.parse(fs.readFileSync(path.join(appDir, ".next/required-server-files.json"), "utf8")).config?.env;
  if (!buildId || producingEnv?.NEXT_PUBLIC_POLKU_BUILD_ID !== buildId) {
    throw new Error("App shell build ID differs from the producing Next config");
  }
  if (producingEnv.NEXT_PUBLIC_POLKU_STATIC_EXPORT !== "1" && producingEnv.NEXT_PUBLIC_POLKU_STATIC_EXPORT !== "0") {
    throw new Error("App shell producing Next config must identify the export mode");
  }
  if (producingEnv.NEXT_PUBLIC_OMALANG_SAMPLE !== "1" && producingEnv.NEXT_PUBLIC_OMALANG_SAMPLE !== "0") {
    throw new Error("App shell producing Next config must identify the sample mode");
  }
  const publicSample = producingEnv.NEXT_PUBLIC_OMALANG_SAMPLE === "1";
  const grammar = publicSample ? {} : buildGrammarIdentities(
    path.join(appDir, producingEnv.NEXT_PUBLIC_POLKU_STATIC_EXPORT === "1" ? "out/content" : "public/content"),
    publicReleaseLanguages(env),
    env.NEXT_PUBLIC_POLKU_PRODUCT === "omalang" && env.POLKU_BUILD_CHANNEL === "dev",
  );
  if (producingEnv.NEXT_PUBLIC_POLKU_GRAMMAR_IDENTITIES !== JSON.stringify(grammar)) {
    throw new Error("App shell grammar identities differ from the producing Next config");
  }
  const cap = resolveCap(env);
  const { documents, redirects } = shellDocuments({
    appDir, families, routesManifest, hostingRedirects,
    staticExport: producingEnv.NEXT_PUBLIC_POLKU_STATIC_EXPORT === "1",
  });
  const assets = staticAssets(appDir);
  const manifest = manifestAssets(appDir);
  const worker = workerAsset(appDir);

  const omalang = publicSample ? sampleAdmission(env) : await omalangAdmission(appDir, env);
  if (!Array.isArray(guideRows)) throw new Error("Invalid guide rows");
  if (guideRows.length) {
    const { checkGuideRows } = await import("../not-public.mjs");
    checkGuideRows(guideRows, buildId, env, producingEnv);
    families.push(...guideRows);
  }
  const { embedded, list, scripts } = planShell({
    appDir, documents, assets, manifest, worker, buildId, cap, redirects, families, omalang, grammar,
    // Omalang server builds require a session even on otherwise public routes.
    outageFallback: env.NEXT_PUBLIC_POLKU_PRODUCT === "ykipolku" ||
      (env.NEXT_PUBLIC_POLKU_PRODUCT === "omalang" && producingEnv.NEXT_PUBLIC_POLKU_STATIC_EXPORT === "1"),
  });
  fs.writeFileSync(path.join(appDir, ".next/app-shell-list.json"), JSON.stringify(list, null, 2) + "\n");

  console.log(`app shell scripts: ${scripts}`);
  await bundle(appDir, embedded);
  return embedded;
}

// Read-only planning also lets a verifier reconstruct the exact producer list
// from exported bytes, without running a build or loading any delivered code.
function planShell({ appDir, documents, assets, manifest, worker, buildId, cap, redirects,
                     families, omalang, grammar, outageFallback, read = fs.readFileSync }) {
  let largestS = 0;
  const encodedDocuments = documents.map((document) => {
    if (!document.file) return { ...document };
    const encoded = encodedSize(read(document.file));
    if (document.url !== "/grammar/concepts/__shell" && encoded > largestS) largestS = encoded;
    return { ...document, encoded };
  });
  const requiredDocuments = encodedDocuments.map((document) => {
    if (document.file) return document;
    return { ...document, encoded: largestS, estimated: true };
  });

  const referenced = new Set();
  for (const document of requiredDocuments) {
    if (!document.file) continue;
    const html = read(document.file, "utf8");
    for (const url of shellDependencies(html)) referenced.add(url);
  }

  const encodedAssets = assets.map((asset) => ({ ...asset, encoded: encodedSize(read(asset.file)) }));
  const encodedManifest = manifest.map((asset) => ({ ...asset, encoded: encodedSize(read(asset.file)) }));
  const encodedWorker = { ...worker, encoded: encodedSize(read(worker.file)) };

  const required = [...requiredDocuments, ...encodedManifest, encodedWorker];
  const chosen = chooseSet({ required, assets: encodedAssets, referenced, cap });
  const embedded = embeddedData({
    buildId, cap, chosen, redirects, families, omalang, grammar,
    outageFallback,
  });

  const filesByUrl = new Map();
  for (const entry of chosen.entries) filesByUrl.set(entry.url, entry.file ?? null);
  const list = {
    ...embedded,
    entries: embedded.entries.map((entry) => {
      const file = filesByUrl.get(entry.url);
      return {
        ...entry,
        file: file == null ? null : path.relative(appDir, file).split(path.sep).join("/"),
      };
    }),
  };
  return { embedded, list, scripts: chosen.scripts };
}

async function bundleWithVite(appDir, embedded, write = true) {
  const { build } = await import("vite");
  const result = await build({
    root: appDir,
    configFile: false,
    ...(write ? {} : { envDir: false, publicDir: false }),
    logLevel: write ? "warn" : "error",
    define: { __APP_SHELL__: JSON.stringify(embedded) },
    build: {
      write,
      outDir: "public",
      emptyOutDir: false,
      minify: true,
      target: "es2022",
      lib: {
        entry: path.join(appDir, "src/offline-sw/appShellSw.ts"),
        formats: ["iife"],
        name: "appShellSw",
        fileName: () => "app-shell-sw.js",
      },
      rollupOptions: {
        output: { inlineDynamicImports: true },
      },
    },
  });
  if (!write) return (result[0] ?? result).output[0].code;
}

async function main() {
  const appDir = path.resolve(__dirname, "../..");
  try {
    const embedded = await run({ appDir, env: process.env, bundle: bundleWithVite });
    console.log(`app shell ${embedded.mode}: ${embedded.entries.length} entries, ${embedded.encodedBytes} bytes, cap ${embedded.cap}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stopped = /^shell-budget-exceeded: (\d+) > (\d+)$/.exec(message);
    if (stopped) {
      console.log(`app shell STOPPED: all pages and scripts need ${stopped[1]} bytes, limit ${stopped[2]}; nothing written`);
      process.exitCode = 1;
      return;
    }
    console.error(message);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = {
  SHELL_MAX_ENCODED,
  resolveCap,
  encodedSize,
  shellDependencies,
  shellDocuments,
  staticAssets,
  manifestAssets,
  workerAsset,
  chooseSet,
  embeddedData,
  planShell,
  omalangAdmission,
  run,
  bundleWithVite,
  main,
};
