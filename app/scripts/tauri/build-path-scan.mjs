import { isUtf8 } from "node:buffer";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

function canonicalPath(absolute, { basename, dirname, join } = path.posix, realpath = realpathSync) {
  const missing = [];
  let current = absolute;
  while (true) {
    try {
      const resolved = realpath(current);
      return missing.length ? join(resolved, ...missing) : resolved;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) return absolute;
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

export function linuxBuildPaths(cwd, workspace, env) {
  const { join, resolve } = path.posix;
  const user = os.userInfo();
  const home = resolve(cwd, env.HOME || user.homedir);
  const roots = [
    ["workspace", workspace, "/workspace"],
    ["HOME", home, "/build-home"],
    ["CARGO_HOME", env.CARGO_HOME, "/cargo"],
    ["RUSTUP_HOME", env.RUSTUP_HOME || join(home, ".rustup"), "/rustup"],
    ["CARGO_TARGET_DIR", env.CARGO_TARGET_DIR, "/cargo-target"],
    ...(env.TMPDIR ? [["TMPDIR", env.TMPDIR, "/build-tmp"]] : []),
    ["TMP", env.TMP],
    ["TEMP", env.TEMP],
  ];
  const variables = {};
  const markers = new Map();
  const remaps = new Map();
  for (const [label, configured, replacement] of roots) {
    const absolute = resolve(cwd, configured);
    if (label !== "workspace") variables[label] = absolute;
    const real = canonicalPath(absolute);
    if (label === "HOME" && real === "/") continue;
    if (absolute === "/" || real === "/") throw new Error(`${label} must be below filesystem root`);
    for (const source of [absolute, real]) {
      const marker = label === "HOME" ? `${source}/` : source;
      if (!markers.has(marker)) markers.set(marker, label);
      if (replacement && !remaps.has(source)) remaps.set(source, replacement);
    }
  }
  markers.set(user.username, "build user name");
  // rustc uses the last matching prefix. Put nested roots after their parents.
  return { variables, markers, remaps: [...remaps].sort(([a], [b]) => a.length - b.length) };
}

// Each spelling a Windows tool may write: as given and all lower case, with
// either drive-letter case and either separator. rustc compares path
// components, so a remap needs only the native form; a byte search needs all.
function windowsForms(source) {
  const forms = new Set();
  for (const spelling of [source, source.toLowerCase()]) {
    const drives = /^[A-Za-z]:/.test(spelling)
      ? [spelling[0].toUpperCase() + spelling.slice(1), spelling[0].toLowerCase() + spelling.slice(1)]
      : [spelling];
    for (const form of drives) forms.add(form).add(form.replaceAll("\\", "/"));
  }
  return [...forms];
}

// The Windows twin of linuxBuildPaths. `realpath` and `user` are
// injectable so tests can pass path.win32 inputs on any host. The native
// realpath also gives the long (not 8.3) name in the disk's own casing.
export function windowsBuildPaths(cwd, workspace, env, { realpath = realpathSync.native, user = os.userInfo() } = {}) {
  const win = path.win32;
  const profile = win.resolve(cwd, env.USERPROFILE || user.homedir);
  const roots = [
    ["workspace", workspace, "\\workspace"],
    ["USERPROFILE", profile, "\\build-home"],
    ["CARGO_HOME", env.CARGO_HOME, "\\cargo"],
    ["RUSTUP_HOME", env.RUSTUP_HOME || win.join(profile, ".rustup"), "\\rustup"],
    ["CARGO_TARGET_DIR", env.CARGO_TARGET_DIR, "\\cargo-target"],
    ...(env.RUNNER_TEMP ? [["RUNNER_TEMP", env.RUNNER_TEMP, "\\runner-temp"]] : []),
    ["TMP", env.TMP, "\\build-tmp"],
    ["TEMP", env.TEMP, "\\build-tmp"],
  ];
  // USERPROFILE stays the caller's: an installer build sets its own (build-shell.mjs).
  const passed = new Set(["CARGO_HOME", "RUSTUP_HOME", "CARGO_TARGET_DIR", "TMP", "TEMP"]);
  const isRoot = (value) => win.parse(value).root === value;
  const variables = {};
  const markers = new Map();
  const remaps = new Map();
  for (const [label, configured, replacement] of roots) {
    const absolute = win.resolve(cwd, configured);
    if (passed.has(label)) variables[label] = absolute;
    const real = canonicalPath(absolute, win, realpath);
    if (label === "USERPROFILE" && isRoot(real)) continue;
    if (isRoot(absolute) || isRoot(real)) throw new Error(`${label} must be below the drive root`);
    for (const source of [absolute, real]) {
      for (const form of windowsForms(source)) {
        const marker = label === "USERPROFILE" ? `${form}${form.includes("/") ? "/" : "\\"}` : form;
        if (!markers.has(marker)) markers.set(marker, label);
      }
      if (replacement && !remaps.has(source)) remaps.set(source, replacement);
    }
  }
  markers.set(user.username, "build user name");
  // The binary is also searched for each marker as UTF-16LE: C code that MSVC
  // compiles can keep wide file names. Staged text uses `markers` only.
  const binaryMarkers = new Map(markers);
  for (const [value, label] of markers) binaryMarkers.set(Buffer.from(value, "utf16le"), label);
  // rustc uses the last matching prefix. Put nested roots after their parents.
  return { variables, markers, binaryMarkers, remaps: [...remaps].sort(([a], [b]) => a.length - b.length) };
}

// build-shell.mjs: the build-path rules for this platform, or null.
export function desktopBuildPaths(platform, cwd, workspace, env, options) {
  if (platform === "linux") return linuxBuildPaths(cwd, workspace, env);
  if (platform === "win32") return windowsBuildPaths(cwd, workspace, env, options);
  return null;
}

export function scanBinaryPaths(program, markers) {
  const hits = [];
  for (const [value, label] of markers) {
    if (program.includes(value)) hits.push(label);
  }
  return { checked: markers.size, hits };
}

// Entries require review and identify one staged file and its 1-based line.
const allowedDriveLocations = new Set();
// Inside a bounded quote, any valid Windows filename character after the drive
// separators is a hit, while a bare root before the closing quote is not.
const quotedDrivePath = /\b[A-Za-z]:[\\/]+ *[^\x00-\x20<>:"/\\|?*]/u;
// Outside quotes, stay within one non-whitespace token so trailing delimiters
// after a bare drive root never cross into later code on the same line.
const unquotedDrivePath = /\b[A-Za-z]:[\\/]+(?:[^\x00-\x20<>:"/\\|?*'`\])},;]|['`\])},;]+(?:[^\x00-\x20<>:"/\\|?*'`\])},;]|[\\/]+[^\x00-\x20<>:"/\\|?*]))/u;

function findClosingQuote(line, open, quote) {
  for (let i = open + 1; i < line.length; i += 1) {
    if (line[i] === "\\") {
      i += 1;
      continue;
    }
    if (line[i] === quote) return i;
  }
  return -1;
}

function hasDrivePath(line) {
  let plainStart = 0;
  const unclosed = new Set();
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if ((ch !== '"' && ch !== "'" && ch !== "`") || unclosed.has(ch)) continue;
    const close = findClosingQuote(line, i, ch);
    if (close === -1) {
      unclosed.add(ch);
      continue;
    }
    if (i > plainStart && unquotedDrivePath.test(line.slice(plainStart, i))) return true;
    if (quotedDrivePath.test(line.slice(i + 1, close))) return true;
    i = close;
    plainStart = close + 1;
  }
  return plainStart < line.length && unquotedDrivePath.test(line.slice(plainStart));
}

export function scanStagedDistPaths(dist, files, markers) {
  let textFiles = 0;
  const hits = [];
  for (const file of files) {
    const absolute = path.join(dist, file);
    if (!lstatSync(absolute).isFile()) throw new Error("a staged entry is not a regular file");
    const bytes = readFileSync(absolute);
    let contents;
    if (bytes[0] === 0xff && bytes[1] === 0xfe) contents = new TextDecoder("utf-16le").decode(bytes);
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) contents = new TextDecoder("utf-16be").decode(bytes);
    else if (!bytes.includes(0) && isUtf8(bytes)) contents = bytes.toString("utf8");
    else continue;
    textFiles += 1;

    const lines = contents.split(/\r\n?|\n/);
    for (const [index, line] of lines.entries()) {
      const location = `${file}:${index + 1}`;
      for (const [value, label] of markers) {
        if (line.includes(value)) hits.push(`${location} (${label})`);
      }
      if (hasDrivePath(line) && !allowedDriveLocations.has(location)) {
        hits.push(`${location} (drive path)`);
      }
    }
  }
  return { files: textFiles, checked: markers.size, hits };
}
