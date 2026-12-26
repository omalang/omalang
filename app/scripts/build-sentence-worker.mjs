/*
 * Bundle the sentence-selection worker to a stable public path.
 *
 * This Next/Turbopack build emits `new Worker(new URL(...))` as a raw static
 * asset instead of a worker chunk, so the worker is built here (Vite, which is
 * already part of the toolchain) and served from /sentence-worker.mjs exactly
 * as the reader serves /voikko/voikkoWorker.mjs. Runs on predev and prebuild.
 */
import { build } from "vite";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sources = [
  "src/lib/sentenceStorage.worker.js",
  "src/lib/sentenceStorageEngine.ts",
  "src/lib/sentenceStorageTypes.ts",
  "src/lib/courseLanguages.mjs",
  "src/lib/courseLanguages.json",
  "src/lib/sentenceAccountingBatch.ts",
  "src/lib/sentenceStorageDb.ts",
];
// Hash LF-normalized bytes so the manifest is identical on a Windows CRLF
// checkout and on the LF checkout Vercel builds from.
const hash = (relative) =>
  createHash("sha256").update(readFileSync(path.join(app, relative), "utf8").replace(/\r\n/g, "\n")).digest("hex");

await build({
  root: app,
  configFile: false,
  logLevel: "warn",
  build: {
    outDir: "public",
    emptyOutDir: false,
    minify: true,
    target: "es2022",
    lib: {
      entry: path.join(app, "src/lib/sentenceStorage.worker.js"),
      formats: ["es"],
      fileName: () => "sentence-worker.mjs",
    },
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
  },
});

const manifest = {
  bundle: "sentence-worker.mjs",
  sources: Object.fromEntries(sources.map((relative) => [relative, hash(relative)])),
};
const { writeFileSync } = await import("node:fs");
writeFileSync(path.join(app, "public/sentence-worker.manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log("sentence worker bundled -> public/sentence-worker.mjs");
