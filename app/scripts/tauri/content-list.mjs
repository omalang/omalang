/*
 * Reads, checks and plans against the Omalang content lists.
 *
 * A starter box writes one lists/<language>.<course_version>.json per language:
 * every file of the box's content folder with its size and SHA-256. This module
 * is the one reader for those lists, for the installer's hash-by-hash check and
 * for the desktop downloader's decision of what is missing or damaged.
 *
 * LANGUAGE_PATTERN and VERSION_PATTERN are exported so the box producer and
 * this reader share one language and course-version rule.
 *
 * On a case-insensitive file system two spellings can name one file: paths
 * with the same pathKey (NFC-normalized, lowercased) are case aliases. A list
 * may not name two spellings of one path, and verifyTree reports every such
 * spelling as an overlap.
 *
 * The listed file is checked and hashed through one descriptor: the folders
 * are lstat'ed, the file is lstat'ed, realpath'ed, opened read-only with
 * O_NOFOLLOW where the platform has it and fstat'ed to prove it is the inode
 * that was checked. A tree that changes during a check is reported, not trusted;
 * the check still assumes nobody swaps a hard link in place.
 *
 *   node scripts/tauri/content-list.mjs check --list <file>
 *   node scripts/tauri/content-list.mjs verify --root <content folder> --lists <folder of *.json lists>
 *   node scripts/tauri/content-list.mjs plan --root <content folder> --list <file>
 *
 * It fetches nothing, starts nothing and writes nothing.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { flag, option } from "./run-tools.mjs";

export const CONTENT_LIST_SCHEMA = "omalang-content-list-v1";

const LIST_KEYS = ["schema", "language", "course_version", "files"];
const FILE_KEYS = ["path", "size", "sha256", "pack", "offset"];
export const LANGUAGE_PATTERN = /^[a-z][a-z0-9-]{0,15}$/;
export const VERSION_PATTERN = /^[0-9a-z]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_PATH = 512;
const HASH_CHUNK = 1024 * 1024;
const RESULT_ARRAYS = ["missing", "sizeMismatch", "hashMismatch", "extra", "notRegular", "overlap"];

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** A relative POSIX path with no traversal, no empty segment and no Windows drive or separator. */
function safeRelativePath(value) {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_PATH) return false;
  if (value.startsWith("/")) return false;
  if (value.includes("\\") || value.includes("\0") || value.includes(":")) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Two paths with one pathKey are one file on a case-insensitive file system. */
function pathKey(value) {
  return value.normalize("NFC").toLowerCase();
}

/** A content-root-relative path below the list's own language folder. */
export function isSafeListPath(value, language) {
  if (typeof language !== "string" || !LANGUAGE_PATTERN.test(language)) return false;
  if (!safeRelativePath(value)) return false;
  return value.startsWith(`${language}/`);
}

/**
 * Checks one parsed list and collects every error instead of stopping at the
 * first. The returned list is the value that was passed in.
 */
export function validateContentList(value) {
  if (!isPlainObject(value)) return { ok: false, errors: ["the list is not a plain object"] };

  const errors = [];
  const keys = Object.keys(value);
  for (const key of LIST_KEYS) if (!keys.includes(key)) errors.push(`missing key: ${key}`);
  for (const key of keys) if (!LIST_KEYS.includes(key)) errors.push(`unexpected key: ${key}`);
  if (value.schema !== CONTENT_LIST_SCHEMA) errors.push(`schema must be "${CONTENT_LIST_SCHEMA}"`);

  const language = value.language;
  const languageOk = typeof language === "string" && LANGUAGE_PATTERN.test(language);
  if (!languageOk) errors.push("language must be a lowercase letter then up to 15 of a-z, 0-9 and -");
  if (typeof value.course_version !== "string" || !VERSION_PATTERN.test(value.course_version)) {
    errors.push("course_version must be 1 to 64 characters of a-z and 0-9");
  }

  if (!Array.isArray(value.files)) {
    errors.push("files must be an array");
    return { ok: false, errors };
  }
  if (value.files.length === 0) errors.push("files must not be empty");

  let previous = null;
  const earlierPaths = new Map();
  for (let index = 0; index < value.files.length; index += 1) {
    const where = `files[${index}]`;
    const file = value.files[index];
    if (!isPlainObject(file)) {
      errors.push(`${where} is not a plain object`);
      continue;
    }
    const fileKeys = Object.keys(file);
    for (const key of FILE_KEYS) if (!fileKeys.includes(key)) errors.push(`${where} missing key: ${key}`);
    for (const key of fileKeys) if (!FILE_KEYS.includes(key)) errors.push(`${where} unexpected key: ${key}`);

    if (fileKeys.includes("path")) {
      const pathOk =
        typeof file.path === "string" &&
        (languageOk ? isSafeListPath(file.path, language) : safeRelativePath(file.path));
      if (!pathOk) errors.push(`${where}.path is not a safe content path: ${JSON.stringify(file.path)}`);
      if (typeof file.path === "string") {
        if (previous !== null && !(previous < file.path)) {
          errors.push(
            previous === file.path
              ? `${where}.path is a duplicate: ${file.path}`
              : `${where}.path is not ascending after ${previous}`
          );
        }
        const key = pathKey(file.path);
        const earlier = earlierPaths.get(key);
        if (earlier === undefined) earlierPaths.set(key, file.path);
        else if (earlier !== file.path) errors.push(`${where}.path is a case alias of ${earlier}`);
        previous = file.path;
      }
    }
    if (fileKeys.includes("size") && (!Number.isSafeInteger(file.size) || file.size < 0)) {
      errors.push(`${where}.size must be a non-negative safe integer`);
    }
    if (fileKeys.includes("sha256") && (typeof file.sha256 !== "string" || !SHA256.test(file.sha256))) {
      errors.push(`${where}.sha256 must be 64 lowercase hex characters`);
    }
    if (fileKeys.includes("pack") && file.pack !== null) errors.push(`${where}.pack must be null in ${CONTENT_LIST_SCHEMA}`);
    if (fileKeys.includes("offset") && file.offset !== null) errors.push(`${where}.offset must be null in ${CONTENT_LIST_SCHEMA}`);
  }

  return errors.length === 0 ? { ok: true, list: value } : { ok: false, errors };
}

/** Reads and validates one list; the error names the file and every problem found. */
export function readContentList(file) {
  const name = typeof file === "string" ? file : String(file);
  let text;
  try {
    text = readFileSync(name, "utf8");
  } catch (error) {
    throw new Error(`${name}: cannot read the list: ${error?.code ?? error?.message ?? error}`);
  }
  let value;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`${name}: not valid JSON: ${error.message}`);
  }
  const result = validateContentList(value);
  if (!result.ok) throw new Error(`${name}: ${result.errors.join("; ")}`);
  return result.list;
}

/**
 * Checks one listed path and hashes the very file that was checked. Returns
 * { state: "ok", size, sha256 } or a refusal: missing, notRegular (a link, a
 * non-file, an escape from the root, or a path that changed between the check
 * and the open) or hashMismatch (the file changed while it was read).
 */
function readListedFile(rootDir, realRoot, relative) {
  if (!safeRelativePath(relative)) return { state: "notRegular" };
  const segments = relative.split("/");
  let folder = rootDir;
  for (let index = 0; index < segments.length - 1; index += 1) {
    folder = path.join(folder, segments[index]);
    let stat;
    try {
      stat = lstatSync(folder);
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return { state: "missing" };
      return { state: "notRegular" };
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return { state: "notRegular" };
  }

  const full = path.join(rootDir, ...segments);
  let checked;
  try {
    checked = lstatSync(full, { bigint: true });
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return { state: "missing" };
    return { state: "notRegular" };
  }
  if (checked.isSymbolicLink() || !checked.isFile()) return { state: "notRegular" };

  let real;
  try {
    real = realpathSync(full);
  } catch {
    return { state: "notRegular" };
  }
  if (!inside(realRoot, real)) return { state: "notRegular" };

  let fd;
  try {
    fd = openSync(full, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch {
    return { state: "notRegular" };
  }
  try {
    let opened;
    try {
      opened = fstatSync(fd, { bigint: true });
    } catch {
      return { state: "notRegular" };
    }
    if (!opened.isFile() || opened.dev !== checked.dev || opened.ino !== checked.ino) {
      return { state: "notRegular" };
    }
    const size = Number(opened.size);
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(HASH_CHUNK);
    let total = 0;
    let read;
    try {
      while ((read = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
        hash.update(buffer.subarray(0, read));
        total += read;
      }
    } catch {
      return { state: "hashMismatch" };
    }
    if (total !== size) return { state: "hashMismatch" };
    return { state: "ok", size, sha256: hash.digest("hex") };
  } finally {
    closeSync(fd);
  }
}

/** `child` is `parent`, or inside it. */
function inside(parent, child) {
  const relative = path.relative(parent, child);
  if (relative === "") return true;
  if (path.isAbsolute(relative)) return false;
  return relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

/**
 * Compares every listed path with a content folder and lists every regular file
 * the lists do not name. Symlinks are never followed: one anywhere under the
 * root is notRegular. Every listed entry is counted in files and bytes, so both
 * stay the lists' own totals. Case aliases (one pathKey, different spellings)
 * are reported as overlap, whether they occur across lists or inside one.
 */
export function verifyTree({ root, lists }) {
  if (!Array.isArray(lists)) throw new Error("lists must be an array");
  const rootDir = path.resolve(root);
  let rootStat;
  try {
    rootStat = statSync(rootDir);
  } catch {
    throw new Error(`content root not found: ${rootDir}`);
  }
  if (!rootStat.isDirectory()) throw new Error(`content root is not a folder: ${rootDir}`);
  const realRoot = realpathSync(rootDir);

  const counts = new Map();
  const keys = new Map();
  let files = 0;
  let bytes = 0;
  for (const list of lists) {
    for (const file of list.files) {
      counts.set(file.path, (counts.get(file.path) ?? 0) + 1);
      if (typeof file.path === "string") {
        const key = pathKey(file.path);
        keys.set(key, (keys.get(key) ?? 0) + 1);
      }
      files += 1;
      bytes += file.size;
    }
  }

  const missing = new Set();
  const sizeMismatch = new Set();
  const hashMismatch = new Set();
  const extra = new Set();
  const notRegular = new Set();
  const overlap = new Set();
  for (const list of lists) {
    for (const file of list.files) {
      if (typeof file.path !== "string") continue;
      if ((keys.get(pathKey(file.path)) ?? 0) > 1) overlap.add(file.path);
    }
  }

  for (const list of lists) {
    for (const file of list.files) {
      const checked = readListedFile(rootDir, realRoot, file.path);
      if (checked.state === "missing") {
        missing.add(file.path);
      } else if (checked.state === "notRegular") {
        notRegular.add(file.path);
      } else if (checked.state === "hashMismatch") {
        hashMismatch.add(file.path);
      } else if (checked.size !== file.size) {
        sizeMismatch.add(file.path);
      } else if (checked.sha256 !== file.sha256) {
        hashMismatch.add(file.path);
      }
    }
  }

  const walk = (folder, prefix) => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch (error) {
      throw new Error(`cannot read ${folder}: ${error?.code ?? error?.message ?? error}`);
    }
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(folder, entry.name);
      let stat;
      try {
        stat = lstatSync(full);
      } catch (error) {
        throw new Error(`cannot inspect ${full}: ${error?.code ?? error?.message ?? error}`);
      }
      if (stat.isSymbolicLink()) {
        notRegular.add(relative);
        continue;
      }
      if (stat.isDirectory()) {
        walk(full, relative);
        continue;
      }
      if (stat.isFile()) {
        let real;
        try {
          real = realpathSync(full);
        } catch {
          notRegular.add(relative);
          continue;
        }
        if (!inside(realRoot, real)) {
          notRegular.add(relative);
          continue;
        }
        if (!counts.has(relative)) extra.add(relative);
        continue;
      }
      notRegular.add(relative);
    }
  };
  walk(rootDir, "");

  const result = {
    ok: false,
    files,
    bytes,
    missing: [...missing].sort(),
    sizeMismatch: [...sizeMismatch].sort(),
    hashMismatch: [...hashMismatch].sort(),
    extra: [...extra].sort(),
    notRegular: [...notRegular].sort(),
    overlap: [...overlap].sort(),
  };
  result.ok = RESULT_ARRAYS.every((key) => result[key].length === 0);
  return result;
}

/**
 * Plans which listed files have to be fetched. present(path) returns null when
 * the file is absent, else { size, sha256 } of what is on disk. Pure: the
 * caller owns the disk. A file is fetched when absent or when size or hash
 * differ; keep counts the matches. List order is preserved.
 */
export function planFetch({ list, present }) {
  const fetch = [];
  let keep = 0;
  let fetchBytes = 0;
  for (const file of list.files) {
    const onDisk = present(file.path);
    if (onDisk && onDisk.size === file.size && onDisk.sha256 === file.sha256) {
      keep += 1;
      continue;
    }
    fetch.push({ path: file.path, size: file.size, sha256: file.sha256 });
    fetchBytes += file.size;
  }
  return { fetch, keep, fetchBytes };
}

/** The plan's present() over a content folder, with the verifyTree identity check. */
function presentIn(rootDir, realRoot) {
  return (relative) => {
    const checked = readListedFile(rootDir, realRoot, relative);
    return checked.state === "ok" ? { size: checked.size, sha256: checked.sha256 } : null;
  };
}

function requireRoot(rootDir) {
  let stat;
  try {
    stat = statSync(rootDir);
  } catch {
    throw new Error(`content root not found: ${rootDir}`);
  }
  if (!stat.isDirectory()) throw new Error(`content root is not a folder: ${rootDir}`);
  return realpathSync(rootDir);
}

function runCheck() {
  const list = readContentList(path.resolve(option("list")));
  const bytes = list.files.reduce((total, file) => total + file.size, 0);
  console.log(`OK ${list.language} ${list.course_version} ${list.files.length} files ${bytes} bytes`);
  return 0;
}

function runVerify() {
  const root = path.resolve(option("root"));
  const listsFolder = path.resolve(option("lists"));
  let entries;
  try {
    entries = readdirSync(listsFolder, { withFileTypes: true });
  } catch (error) {
    throw new Error(`cannot read the lists folder ${listsFolder}: ${error?.code ?? error?.message ?? error}`);
  }
  const names = entries
    .filter((entry) => entry.name.endsWith(".json") && !entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (names.length === 0) throw new Error(`no *.json list in ${listsFolder}`);
  const lists = names.map((name) => readContentList(path.join(listsFolder, name)));
  const result = verifyTree({ root, lists });

  if (result.ok) {
    console.log(`OK ${result.files} files ${result.bytes} bytes`);
    return 0;
  }
  console.log("FAIL");
  for (const key of RESULT_ARRAYS) {
    if (result[key].length === 0) continue;
    console.log(`${key} (${result[key].length}):`);
    for (const relative of result[key].slice(0, 20)) console.log(`  ${relative}`);
    if (result[key].length > 20) console.log(`  ... ${result[key].length - 20} more`);
  }
  return 1;
}

function runPlan() {
  const root = path.resolve(option("root"));
  const list = readContentList(path.resolve(option("list")));
  const realRoot = requireRoot(root);
  const plan = planFetch({ list, present: presentIn(root, realRoot) });
  console.log(
    JSON.stringify(
      {
        language: list.language,
        course_version: list.course_version,
        fetch: plan.fetch,
        keep: plan.keep,
        fetchBytes: plan.fetchBytes,
      },
      null,
      2
    )
  );
  return 0;
}

const COMMANDS = {
  check: { options: ["list"], run: runCheck },
  verify: { options: ["root", "lists"], run: runVerify },
  plan: { options: ["root", "list"], run: runPlan },
};

/** Strict command line: one known command, its known options, each once, every one with a value. */
function runCommand() {
  const argv = process.argv.slice(2);
  const name = argv[0];
  if (name === undefined) throw new Error("missing command: check, verify or plan");
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) throw new Error(`unknown command: ${name}`);

  const seen = new Set();
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) throw new Error(`unexpected argument: ${token}`);
    const key = token.slice(2);
    if (!command.options.includes(key)) throw new Error(`unknown option for ${name}: ${token}`);
    if (seen.has(key)) throw new Error(`option given twice: ${token}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`option ${token} needs a value`);
    seen.add(key);
    index += 1;
  }
  for (const key of command.options) if (!flag(key)) throw new Error(`missing --${key}`);
  return command.run();
}

function report(error) {
  console.error(`content-list: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    process.exitCode = runCommand();
  } catch (error) {
    report(error);
  }
}
