/*
 * Stage a static web export for the desktop shell.
 *
 *   node scripts/tauri/stage-dist.mjs --export <export folder> --stage <stage folder>
 *     [--product <product> [--languages <omalang codes>]] [--dev-test]
 *
 * The export is the output of scripts/cf/build-cloudflare.mjs. The stage
 * folder gets:
 *   dist/           every export file except content/ : compiled into the app
 *   manifest.json   every staged file with size and sha256, and the content
 *                   folder's file count, size and combined hash
 * The content folder is not copied: the app reads it from a folder beside the
 * program, and the manifest records where it was and what it held.
 * The export itself is never changed.
 *
 * --dev-test stages a dev build for a private test program (devTestProblems).
 * The manifest says devTest: true, build-shell.mjs makes no installer from it,
 * and the dev marker stays in dist/, so every public release check refuses it.
 */
import { desktopAccountOrigin } from "./desktop-release-policy.mjs";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { deniedInPublicRelease } from "../../hosting-rules.mjs";
import { languageFolderHits, releaseDiagnostic, releaseHitProblems, scanFailureDiagnostic } from "../build/check-public-build.mjs";
import { publicStageProblems } from "../build/check-public-stage.mjs";
import { validateContentList, verifyTree } from "./content-list.mjs";
import { desktopReleasePolicy, recordedDesktopReleasePolicy, sameDesktopReleasePolicy } from "./desktop-release-policy.mjs";
import { checkHeaders, checkRedirects } from "./host-rules.mjs";

const CONTENT = "content";

function walk(root, relative = "") {
  const out = [];
  for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(root, child));
    else if (entry.isFile()) out.push(child);
    else throw new StageDistError(releaseDiagnostic("linked-or-special"));
  }
  return out;
}

/**
 * Owner-only files in a content folder to pack beside the program.
 * The folder stands for an export's content/, so each deny entry under
 * content/ (hosting-rules.mjs PUBLIC_RELEASE_DENY) is looked for beneath it.
 */
export function contentFolderProblems(contentDir) {
  const count = walk(contentDir).filter((relative) => deniedInPublicRelease(`${CONTENT}/${relative}`)).length;
  return count ? [releaseDiagnostic("owner-only", count)] : [];
}

/*
 * The desktop host decides per product which languages an
 * installer may pack beside the program. Each installer may pack courses
 * admitted by its product's public release.
 */
export const DESKTOP_RELEASED_ONLY = Object.freeze({ ykipolku: true, omalang: true });

/**
 * Why the content package actually packed for `product` carries a language
 * it may not, one line each: a folder outside the release or a
 * linked entry. A full Omalang package must hold every admitted language.
 * A reviewed starter box may intentionally carry a subset.
 */
export function desktopLanguageProblems(contentDir, product, { partial = false, releasePolicy } = {}) {
  if (!Object.hasOwn(DESKTOP_RELEASED_ONLY, product)) {
    return [releaseDiagnostic("desktop-product-invalid")];
  }
  try {
    const { languages } = releasePolicy ?? desktopReleasePolicy(product, process.env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES);
    return releaseHitProblems(languageFolderHits(path.resolve(contentDir), {
      languages,
      requireReleased: product === "omalang" && !partial,
    }));
  } catch (error) {
    return [scanFailureDiagnostic(error)];
  }
}

/** A content folder's file count, size and combined hash, as the stage manifest records them. */
export function contentSummary(contentDir) {
  const combined = createHash("sha256");
  let files = 0;
  let bytes = 0;
  for (const relative of walk(contentDir).sort()) {
    const file = path.join(contentDir, relative);
    files += 1;
    bytes += statSync(file).size;
    combined.update(`${relative}\0${sha256(file)}\n`);
  }
  return { files, bytes, sha256: combined.digest("hex") };
}

const STARTER_BOX_SCHEMA = "omalang-starter-box-v1";
const TREE_PROBLEMS = {
  missing: "inventory-file-missing",
  sizeMismatch: "inventory-size-mismatch",
  hashMismatch: "inventory-hash-mismatch",
  extra: "inventory-file-extra",
  notRegular: "linked-or-special",
  overlap: "inventory-overlap",
};

function countedProblems(codes) {
  const counts = new Map();
  for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1);
  return [...counts].map(([code, count]) => releaseDiagnostic(code, count));
}

/**
 * Why a folder may not be packed beside the program as its content,
 * one line each; empty when it may. It must be one of the two reviewed
 * content packages, matched file by file:
 *   - the content folder the stage recorded (stageManifest.content: the
 *     export's own content/, with its file count, size and combined hash), or
 *   - the content/ folder of an Omalang starter box (starter-box.mjs):
 *     starter-box.json beside it names one list per language with its hash,
 *     and the folder holds exactly the listed files (content-list.mjs).
 * Either way it may hold no owner-only file (contentFolderProblems).
 */
export function installerContentProblems(contentDir, stageManifest) {
  return installerContentRecord(contentDir, stageManifest).problems;
}

/**
 * The reviewed record of the content package a folder claims to be, and that
 * folder checked against it: { problems, record }, with record null
 * when there are problems. The record is the stage's content record, or a
 * starter box's starter-box.json and lists. Each box file is read once, through
 * `read` (readFileSync; tests pass a stand-in), and each list is hashed and
 * parsed from those same bytes. packInstallerContent checks the packaging copy
 * against this same record, so nothing of the record is read twice.
 */
export function installerContentRecord(contentDir, stageManifest, read = readFileSync) {
  try {
    const dir = path.resolve(contentDir);
    if (!isFolder(dir)) return { problems: [releaseDiagnostic("not-a-folder")], record: null };
    const found = packageRecord(dir, stageManifest, read);
    if (found.problems.length) return found;
    const problems = packageProblems(dir, found.record);
    return { problems, record: problems.length ? null : found.record };
  } catch (error) {
    return { problems: [stageDistMessage(error, "inventory-read-failed")], record: null };
  }
}

/** Two inventories (contentSummary) name the same files with the same bytes. */
export function sameInventory(a, b) {
  return Boolean(a && b) && a.files === b.files && a.bytes === b.bytes && a.sha256 === b.sha256;
}

/**
 * Copies a content folder into a new packaging folder that only the installer
 * reads, then checks the copy, not the source. `record` is the
 * reviewed record installerContentRecord returned for that folder; it is not
 * read again. The copy must be that package (the content the stage recorded,
 * or the starter box its lists describe), with no owner-only file. The
 * expected inventory is the record's alone (stageManifest.content, or the one
 * the box's lists give), never one read from the source. The packaging folder
 * must not exist yet; it is never reused. Returns { problems, inventory }: the
 * record's inventory, or null when the copy is not the reviewed package.
 */
export function packInstallerContent(contentDir, record, packDir) {
  const source = path.resolve(contentDir);
  const target = path.resolve(packDir);
  if (!record) return { problems: [releaseDiagnostic("inventory-record-missing")], inventory: null };
  if (!isFolder(source)) return { problems: [releaseDiagnostic("not-a-folder")], inventory: null };
  if (lstatSync(target, { throwIfNoEntry: false })) {
    throw new StageDistError(`the packaging folder already exists (${releaseDiagnostic("stage-destination-not-empty")})`);
  }
  try {
    mkdirSync(target);
    for (const relative of walk(source).sort()) {
      const to = path.join(target, ...relative.split("/"));
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(path.join(source, ...relative.split("/")), to);
    }
  } catch (error) {
    return { problems: [stageDistMessage(error, "copy-failed")], inventory: null };
  }
  try {
    const problems = packageProblems(target, record);
    return { problems, inventory: problems.length ? null : record.inventory };
  } catch (error) {
    return { problems: [stageDistMessage(error, "inventory-read-failed")], inventory: null };
  }
}

/**
 * Whether a packaging folder still holds exactly `inventory`, as
 * { unchanged, error }. A folder that is gone or cannot be read counts as
 * changed, with the reason in `error`. `summarize` reads the folder
 * (contentSummary; tests pass a stand-in).
 */
export function packingCheck(packDir, inventory, summarize = contentSummary) {
  try {
    return { unchanged: sameInventory(summarize(packDir), inventory), error: null };
  } catch (error) {
    const code = error?.code === "ENOENT" ? "inventory-folder-missing"
      : error?.code === "ENOTDIR" ? "inventory-not-a-folder" : "inventory-read-failed";
    return { unchanged: false, error: stageDistMessage(error, code) };
  }
}

function isFolder(dir) {
  return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/**
 * The reviewed record of the package a content folder claims to be, read from
 * the stage manifest or from the starter box's own files beside the folder,
 * never from the content files: { problems, record }. A folder named content
 * with starter-box.json beside it claims to be a box; any other claims to be
 * the content the stage recorded.
 */
function packageRecord(dir, stageManifest, read) {
  const boxFile = path.join(path.dirname(dir), "starter-box.json");
  if (path.basename(dir) === CONTENT && existsSync(boxFile)) return starterBoxRecord(dir, boxFile, read);
  const recorded = stageManifest?.content;
  if (!recorded || recorded.sha256 === null) {
    return { problems: [releaseDiagnostic("inventory-record-missing")], record: null };
  }
  if (typeof recorded.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(recorded.sha256)
      || !Number.isSafeInteger(recorded.files) || recorded.files < 0
      || !Number.isSafeInteger(recorded.bytes) || recorded.bytes < 0) {
    return { problems: [releaseDiagnostic("inventory-record-invalid")], record: null };
  }
  const inventory = { files: recorded.files, bytes: recorded.bytes, sha256: recorded.sha256 };
  return { problems: [], record: { kind: "stage", inventory } };
}

/** Why `dir` is not the package `record` describes, one line each; then the owner-file check. */
function packageProblems(dir, record) {
  const problems = [];
  if (record.kind === "stage") {
    const found = contentSummary(dir);
    if (!sameInventory(found, record.inventory)) {
      problems.push(releaseDiagnostic("inventory-mismatch"));
    }
  } else {
    const result = verifyTree({ root: dir, lists: record.lists });
    for (const [key, code] of Object.entries(TREE_PROBLEMS)) {
      if (result[key].length) problems.push(releaseDiagnostic(code, result[key].length));
    }
  }
  return problems.length ? problems : contentFolderProblems(dir);
}

/** A starter box's record, each of its files read once through `read`. */
function starterBoxRecord(dir, boxFile, read) {
  const refuse = (codes) => ({ problems: countedProblems(codes), record: null });
  let bytes;
  try {
    bytes = read(boxFile);
  } catch {
    return refuse(["inventory-record-read-failed"]);
  }
  let box;
  try {
    box = JSON.parse(Buffer.from(bytes).toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    return refuse(["inventory-record-invalid"]);
  }
  if (!box || box.schema !== STARTER_BOX_SCHEMA || !Array.isArray(box.languages) || box.languages.length === 0) {
    return refuse(["inventory-record-invalid"]);
  }
  const problems = [];
  const lists = [];
  for (const entry of box.languages) {
    const listPath = entry?.list?.path;
    if (typeof listPath !== "string" || !/^lists\/[^/\\]+\.json$/.test(listPath)) {
      problems.push("inventory-list-invalid");
      continue;
    }
    const file = path.join(path.dirname(dir), ...listPath.split("/"));
    let bytes;
    try {
      bytes = read(file);
    } catch (error) {
      problems.push(error?.code === "ENOENT" ? "inventory-list-missing" : "inventory-list-read-failed");
      continue;
    }
    // One read: the bytes checked against starter-box.json are the bytes parsed.
    if (createHash("sha256").update(bytes).digest("hex") !== entry.list.sha256) {
      problems.push("inventory-list-hash-mismatch");
      continue;
    }
    const list = parseList(bytes);
    if (typeof list === "string") problems.push(list);
    else lists.push(list);
  }
  if (problems.length) return refuse(problems);
  return { problems: [], record: { kind: "box", inventory: listInventory(lists), lists } };
}

/** A content list from bytes already read and hashed, checked as content-list.mjs readContentList checks a file; a problem line when it is not one. */
function parseList(bytes) {
  let value;
  try {
    value = JSON.parse(Buffer.from(bytes).toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    return "inventory-list-invalid";
  }
  const result = validateContentList(value);
  return result.ok ? result.list : "inventory-list-invalid";
}

/** The inventory (contentSummary form) the lists describe, from their sizes and hashes alone. */
function listInventory(lists) {
  const files = lists.flatMap((list) => list.files).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const combined = createHash("sha256");
  let bytes = 0;
  for (const file of files) {
    bytes += file.size;
    combined.update(`${file.path}\0${file.sha256}\n`);
  }
  return { files: files.length, bytes, sha256: combined.digest("hex") };
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

class StageDistError extends Error {}

export function stageDistMessage(error, fallback) {
  return error instanceof StageDistError ? error.message : releaseDiagnostic(fallback);
}

function exportPolicy(source, { product, languages }) {
  try {
    const result = `${source}.result.json`;
    const stats = lstatSync(result, { throwIfNoEntry: false });
    if (!stats) {
      const selected = product ?? process.env.NEXT_PUBLIC_POLKU_PRODUCT ?? "ykipolku";
      if (languages !== undefined && selected !== "omalang") {
        throw new StageDistError(releaseDiagnostic("desktop-release-policy-mismatch"));
      }
      return { policy: desktopReleasePolicy(selected, languages ?? process.env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES), supabaseOrigin: null };
    }
    if (!stats.isFile()) throw new Error();
    const receipt = JSON.parse(readFileSync(result, "utf8"));
    if (receipt?.status !== "ok" || typeof receipt.out !== "string" ||
        path.relative(source, path.resolve(receipt.out)) !== "") throw new Error();
    if (product !== undefined && product !== receipt.product) {
      throw new StageDistError(releaseDiagnostic("desktop-release-policy-mismatch"));
    }
    // Older receipts carry only the product. YKIPolku is fixed, while an
    // older Omalang receipt needs an explicit language setting.
    const recorded = receipt.languages === undefined
      ? desktopReleasePolicy(receipt.product, languages)
      : recordedDesktopReleasePolicy(receipt);
    if (languages !== undefined && (recorded.product !== "omalang" ||
        !sameDesktopReleasePolicy(recorded, desktopReleasePolicy(recorded.product, languages)))) {
      throw new StageDistError(releaseDiagnostic("desktop-release-policy-mismatch"));
    }
    if (receipt.supabaseOrigin != null && recorded.product !== "omalang") {
      throw new StageDistError(releaseDiagnostic("desktop-release-policy-invalid"));
    }
    return {
      policy: recorded,
      supabaseOrigin: receipt.supabaseOrigin == null ? null : desktopAccountOrigin(receipt.supabaseOrigin),
    };
  } catch (error) {
    if (error instanceof StageDistError) throw error;
    throw new StageDistError(scanFailureDiagnostic(error, "desktop-release-policy-invalid"));
  }
}

// Written out, not made by releaseDiagnostic: a changed wording must refuse.
const DEV_MARKER_PROBLEM = "code dev-marker-present, count 1";
const UNTYPED_PROBLEM = /^code no-typed-parts, count [1-9][0-9]*$/;

/**
 * The public release problems that still stop a private test of a dev build:
 * all but the dev marker and the unsigned typed parts, each matched as a whole
 * line. Without the marker it is not a dev build, and nothing is excused.
 */
export function devTestProblems(problems) {
  if (!problems.includes(DEV_MARKER_PROBLEM)) return [...problems, releaseDiagnostic("stage-arguments")];
  return problems.filter((line) => line !== DEV_MARKER_PROBLEM && !UNTYPED_PROBLEM.test(line));
}

export function stage(exportDir, stageDir, override = {}) {
  const source = path.resolve(exportDir);
  const target = path.resolve(stageDir);
  if (!existsSync(path.join(source, "index.html"))) throw new StageDistError(`no export index (${releaseDiagnostic("required-file-missing")})`);
  if (target === source || target.startsWith(source + path.sep) || source.startsWith(target + path.sep)) {
    throw new StageDistError(`the stage folder and the export folder must not contain each other (${releaseDiagnostic("stage-path-overlap")})`);
  }
  // The desktop app is a public release; the same check as a public Pages stage.
  const { policy: releasePolicy, supabaseOrigin } = exportPolicy(source, override);
  const devTest = override.devTest === true;
  const problemsFound = publicStageProblems(source, undefined, {
    languages: releasePolicy.languages,
    requireReleased: releasePolicy.product === "omalang",
  });
  const notPublic = devTest ? devTestProblems(problemsFound) : problemsFound;
  if (notPublic.length) throw new StageDistError(`the export is not a public release:\n  ${notPublic.join("\n  ")}`);

  const problems = [];
  for (const [name, check] of [["_redirects", checkRedirects], ["_headers", checkHeaders]]) {
    const file = path.join(source, name);
    if (!existsSync(file)) problems.push(`${name} is missing from the export`);
    else problems.push(...check(readFileSync(file, "utf8")));
  }
  if (problems.length) throw new StageDistError(`the shell cannot read the export's host rules (${releaseDiagnostic("host-rules-invalid", problems.length)})`);

  const dist = path.join(target, "dist");
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  const files = [];
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === CONTENT) continue;
    cpSync(path.join(source, entry.name), path.join(dist, entry.name), { recursive: true });
  }
  let bytes = 0;
  for (const relative of walk(dist).sort()) {
    const size = statSync(path.join(dist, relative)).size;
    bytes += size;
    files.push({ path: relative, bytes: size, sha256: sha256(path.join(dist, relative)) });
  }

  const contentDir = path.join(source, CONTENT);
  const content = { dir: null, files: 0, bytes: 0, sha256: null };
  if (existsSync(contentDir)) {
    const summary = contentSummary(contentDir);
    content.files = summary.files;
    content.bytes = summary.bytes;
    content.dir = contentDir.replaceAll("\\", "/");
    content.sha256 = summary.sha256;
  }

  const manifest = {
    export: source.replaceAll("\\", "/"),
    dist: dist.replaceAll("\\", "/"),
    files: files.length,
    bytes,
    pages: files.filter((file) => file.path.endsWith(".html")).length,
    sha256: createHash("sha256").update(files.map((file) => `${file.path}\0${file.sha256}\n`).join("")).digest("hex"),
    content,
    releasePolicy,
    ...(devTest ? { devTest } : {}),
    ...(supabaseOrigin ? { supabaseOrigin } : {}),
    list: files,
  };
  writeFileSync(path.join(target, "manifest.json"), `${JSON.stringify(manifest, null, 1)}\n`);
  return manifest;
}

function argument(name, optional = false) {
  const at = process.argv.indexOf(`--${name}`);
  if (at === -1 && optional) return undefined;
  if (at === -1 || !process.argv[at + 1] || process.argv[at + 1].startsWith("--")) {
    throw new StageDistError(`missing --${name} (${releaseDiagnostic("stage-arguments")})`);
  }
  return process.argv[at + 1];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { files, bytes, pages, content } = stage(argument("export"), argument("stage"), {
      product: argument("product", true),
      languages: argument("languages", true),
      devTest: process.argv.includes("--dev-test"),
    });
    console.log(JSON.stringify({ status: "ok", reasons: [], files, bytes, pages, contentFiles: content.files, contentBytes: content.bytes }, null, 1));
  } catch (error) {
    const problem = stageDistMessage(error, "stage-failed");
    console.error(`stage-dist: ${problem}`);
    process.exitCode = 1;
  }
}
