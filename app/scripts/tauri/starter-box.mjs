/*
 * Builds the Omalang starter-content box.
 *
 *   node scripts/tauri/starter-box.mjs --content <contentDir> --out <outDir> \
 *     [--languages fi,sv,de,ru] [--count 60]
 *
 * The box is a minimal content tree: per language, the map files and the first
 * `count` lessons the app itself walks for a new learner, with the chunk files
 * those lessons need. No practice sentences, no word search, no compression:
 * the installer measures the packed budget in its own step.
 *
 * The lesson selection and the path rules live in src/lib/starterBox.ts, which
 * this script loads through Node 24's type stripping. A small resolve hook
 * maps the app's "@/..." alias and extensionless imports from .ts files, so
 * the module runs with no bundler and no package. Nothing is fetched.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { createAppTsHooks } from "../lib/app-ts-hooks.mjs";
import { LANGUAGE_PATTERN, VERSION_PATTERN } from "./content-list.mjs";

const SRC = new URL("../../src/", import.meta.url);
const DEFAULT_COUNT = 60;
const DEFAULT_LANGUAGES = ["fi", "sv", "de", "ru"];

if (!process.features?.typescript) {
  fail("Node 24 type stripping is required (process.features.typescript is false)");
}

try {
  registerHooks(createAppTsHooks(SRC));
} catch (error) {
  fail(`cannot register the module resolve hook: ${error instanceof Error ? error.message : String(error)}`);
}

let starterBox;
try {
  starterBox = await import(new URL("../../src/lib/starterBox.ts", import.meta.url).href);
} catch (error) {
  fail(`cannot load src/lib/starterBox.ts: ${error instanceof Error ? error.message : String(error)}`);
}
const { selectStarterLessons, starterBoxPaths, isForbiddenBoxPath, isPlainFileName, contentList } = starterBox;

try {
  const summary = await main(process.argv.slice(2));
  for (const line of summary) console.log(line);
  process.exitCode = 0;
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

function fail(message) {
  console.error(`starter-box: ${message}`);
  process.exit(1);
}

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** `child` is `parent`, or inside it. */
function inside(parent, child) {
  const relative = path.relative(parent, child);
  if (relative === "") return true;
  if (path.isAbsolute(relative)) return false;
  return relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

function parseArgs(argv) {
  const values = new Map();
  const known = new Set(["--content", "--out", "--languages", "--count"]);
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!flag.startsWith("--")) throw new Error(`unexpected argument: ${flag}`);
    if (!known.has(flag)) throw new Error(`unknown option: ${flag}`);
    if (values.has(flag)) throw new Error(`option given twice: ${flag}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`option ${flag} needs a value`);
    values.set(flag, value);
    index += 1;
  }
  const content = values.get("--content");
  const out = values.get("--out");
  if (!content) throw new Error("missing --content <contentDir>");
  if (!out) throw new Error("missing --out <outDir>");

  const countText = values.get("--count") ?? String(DEFAULT_COUNT);
  if (!/^\d+$/.test(countText)) throw new Error(`--count must be a positive integer: ${countText}`);
  const count = Number(countText);
  if (!Number.isSafeInteger(count) || count <= 0) {
    throw new Error(`--count must be a positive integer: ${countText}`);
  }

  const languagesText = values.get("--languages") ?? DEFAULT_LANGUAGES.join(",");
  const languages = languagesText.split(",").map((language) => language.trim());
  if (languages.length === 0 || languages.some((language) => !LANGUAGE_PATTERN.test(language))) {
    throw new Error(`--languages must be a comma list of language folders: ${languagesText}`);
  }
  if (new Set(languages).size !== languages.length) {
    throw new Error(`--languages names a language twice: ${languagesText}`);
  }
  return { content, out, count, languages };
}

function readJson(file, label) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`cannot read ${label}: ${error.code ?? error.message}`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
}

function readOptionalJson(file, label) {
  return existsSync(file) ? readJson(file, label) : null;
}

function readNamedFile(languageDir, manifest, key, language) {
  const value = manifest[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !isPlainFileName(value)) {
    throw new Error(`${language}: manifest.json ${key} is not a plain file name`);
  }
  return readJson(path.join(languageDir, value), `${language}/${value}`);
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * Resolves the box folders and refuses a layout where the box would land inside
 * the content tree, by the lexical paths or through a link. Nothing is created.
 */
function resolveBoxPaths(options) {
  const contentDir = path.resolve(options.content);
  if (!existsSync(contentDir) || !statSync(contentDir).isDirectory()) {
    throw new Error(`content directory not found: ${contentDir}`);
  }
  const realContent = realpathSync(contentDir);

  const outDir = path.resolve(options.out);
  let outTaken = existsSync(outDir);
  if (!outTaken) {
    try {
      lstatSync(outDir);
      outTaken = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (outTaken) throw new Error(`out already exists: ${outDir}`);
  if (!existsSync(path.dirname(outDir))) {
    throw new Error(`out's parent directory does not exist: ${path.dirname(outDir)}`);
  }
  const realParent = realpathSync(path.dirname(outDir));
  const realOut = path.join(realParent, path.basename(outDir));
  const realPartial = `${realOut}.partial`;
  if (
    inside(contentDir, outDir) ||
    inside(outDir, contentDir) ||
    inside(realContent, realOut) ||
    inside(realOut, realContent) ||
    inside(realContent, realPartial) ||
    inside(realPartial, realContent)
  ) {
    throw new Error("out and content must not contain one another");
  }

  const partial = `${outDir}.partial`;
  let partialTaken = existsSync(partial);
  if (!partialTaken) {
    try {
      lstatSync(partial);
      partialTaken = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (partialTaken) throw new Error(`a leftover partial directory exists, refusing to reuse it: ${partial}`);

  return { contentDir, outDir, partial };
}

async function main(argv) {
  const options = parseArgs(argv);
  const { contentDir, outDir, partial } = resolveBoxPaths(options);

  for (const language of options.languages) {
    const folder = path.join(contentDir, language);
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      throw new Error(`language folder not found: ${folder}`);
    }
  }

  mkdirSync(partial, { recursive: true });
  try {
    const built = [];
    for (const language of options.languages) {
      built.push(buildLanguage({ language, contentDir, partial, count: options.count }));
    }
    const languages = built.map((entry) => ({
      language: entry.language,
      course_version: entry.courseVersion,
      mode: entry.mode,
      lessonIds: entry.lessonIds,
      subunits: entry.subunits,
      files: entry.files.length,
      bytes: entry.bytes,
      list: entry.list,
    }));
    const box = {
      schema: "omalang-starter-box-v1",
      count: options.count,
      languages,
      total_files: languages.reduce((total, entry) => total + entry.files, 0),
      total_bytes: languages.reduce((total, entry) => total + entry.bytes, 0),
    };
    writeJson(path.join(partial, "starter-box.json"), box);
    renameSync(partial, outDir);
    return built.map(
      (entry) =>
        `${entry.language} ${entry.courseVersion} ${entry.mode} ${entry.lessonIds.length} lessons, ` +
        `${entry.files.length} files, ${entry.bytes} bytes`
    );
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
}

function buildLanguage({ language, contentDir, partial, count }) {
  const languageDir = path.join(contentDir, language);
  const realLanguageDir = realpathSync(languageDir);

  const manifest = readJson(path.join(languageDir, "manifest.json"), `${language}/manifest.json`);
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`${language}: manifest.json is not an object`);
  }
  const version = manifest.version;
  if (typeof version !== "string" || version.length === 0 || !isPlainFileName(`index.${version}.json`)) {
    throw new Error(`${language}: manifest.json has no usable version`);
  }
  if (!VERSION_PATTERN.test(version)) throw new Error(`${language}: manifest.json version is not a content-list course version (1 to 64 characters of a-z and 0-9): ${version}`);
  const index = readJson(path.join(languageDir, `index.${version}.json`), `${language}/index.${version}.json`);
  const courseGating = readNamedFile(languageDir, manifest, "course_gating", language);
  const lakes = readNamedFile(languageDir, manifest, "lakes", language);
  const product = readOptionalJson(path.join(languageDir, "product.json"), `${language}/product.json`);
  const grammarPointer = readOptionalJson(
    path.join(languageDir, "grammar", "catalog.pointer.json"),
    `${language}/grammar/catalog.pointer.json`
  );

  const selection = selectStarterLessons({ manifest, index, courseGating, lakes, count });
  if (!selection.ok) {
    throw new Error(`${language}: ${selection.reason}${selection.detail ? `: ${selection.detail}` : ""}`);
  }
  if (selection.lessonIds.length !== count) {
    throw new Error(`${language}: selected ${selection.lessonIds.length} of ${count} lessons`);
  }

  const present = (relative) => {
    try {
      return statSync(path.join(contentDir, ...relative.split("/"))).isFile();
    } catch {
      return false;
    }
  };
  const paths = starterBoxPaths({
    language,
    manifest,
    product,
    grammarPointer,
    present,
    subunits: selection.subunits,
  });

  const files = [];
  let bytes = 0;
  for (const relative of paths) {
    if (isForbiddenBoxPath(relative, version)) throw new Error(`${language}: forbidden path ${relative}`);
    if (!relative.startsWith(`${language}/`)) throw new Error(`${language}: path outside the language folder: ${relative}`);
    const source = path.join(contentDir, ...relative.split("/"));
    const stat = lstatSync(source);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`${language}: not a regular file: ${relative}`);
    }
    const real = realpathSync(source);
    if (!inside(realLanguageDir, real)) {
      throw new Error(`${language}: file escapes the language folder: ${relative}`);
    }

    const destination = path.join(partial, "content", ...relative.split("/"));
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(source, destination);

    const sourceBytes = readFileSync(source);
    const copiedBytes = readFileSync(destination);
    const sha256 = hash(copiedBytes);
    if (copiedBytes.length !== sourceBytes.length || sha256 !== hash(sourceBytes)) {
      throw new Error(`${language}: copy of ${relative} does not match its source`);
    }
    files.push({ path: relative, size: copiedBytes.length, sha256 });
    bytes += copiedBytes.length;
  }

  const list = contentList({ language, courseVersion: version, files });
  const listPath = `lists/${language}.${version}.json`;
  const listText = `${JSON.stringify(list, null, 2)}\n`;
  mkdirSync(path.join(partial, "lists"), { recursive: true });
  writeFileSync(path.join(partial, "lists", `${language}.${version}.json`), listText, "utf8");

  return {
    language,
    courseVersion: version,
    mode: selection.mode,
    lessonIds: selection.lessonIds,
    subunits: selection.subunits,
    files,
    bytes,
    list: { path: listPath, sha256: hash(Buffer.from(listText, "utf8")) },
  };
}
