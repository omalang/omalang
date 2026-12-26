/*
 * The desktop updater's static latest.json: build one manifest from an
 * installer and its .sig, and check a manifest or the updater flag file before
 * anything ships. Shape only: no key is read or checked, no host is contacted,
 * nothing is built. The Rust side that reads these files is a later unit.
 *
 *   node scripts/tauri/update-manifest.mjs make --product <p> --version <v>
 *        --pub-date <rfc3339> --url <https url> --signature-file <file.sig>
 *        [--notes-file <file>] --out <latest.json>
 *   node scripts/tauri/update-manifest.mjs check --product <p> --manifest <latest.json>
 *   node scripts/tauri/update-manifest.mjs check-config [--config <file>]
 *
 * A .sig file is a Tauri signature: standard base64 of a minisign signature
 * file. This checks its format only. Verification requires the public key.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { option } from "./run-tools.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The two products, their names and the one host each may name. */
export const PRODUCTS = Object.freeze({
  omalang: Object.freeze({ productName: "Omalang", host: "content.omalang.com" }),
  ykipolku: Object.freeze({ productName: "YKIPolku", host: "content.ykipolku.com" }),
});

const MANIFEST_KEYS = ["version", "notes", "pub_date", "platforms"];
const PLATFORM_KEYS = ["windows-x86_64", "windows-x86_64-nsis"];
const CONFIG_KEYS = ["enabled", "pubkey", "products"];
const CONFIG_PRODUCTS = ["omalang", "ykipolku"];
const SIGNATURE_MAX = 4096;
// `(?![\s\S])` is an end-of-string anchor; JS `$` would also match before a
// final newline, which is whitespace these shapes do not allow.
const BASE64 = /^(?:[A-Za-z0-9+\/]{4})*(?:[A-Za-z0-9+\/]{2}==|[A-Za-z0-9+\/]{3}=)?(?![\s\S])/;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?![\s\S])/;

const isPlainObject = (value) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** Null when `text` is non-empty standard base64 with no whitespace. */
function base64Problem(text, label) {
  if (typeof text !== "string" || text.length === 0) return `${label} must be non-empty base64`;
  if (!BASE64.test(text)) return `${label} must be standard base64 (A-Z, a-z, 0-9, +, / and =), with no whitespace`;
  return null;
}

/** The decoded text, or null when the bytes are not UTF-8. */
function decodeUtf8(base64) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(base64, "base64"));
  } catch {
    return null;
  }
}

const splitLines = (text) => text.split(/\r\n|\n|\r/);

/**
 * A Tauri .sig text: base64 of a minisign signature file. Line 1 starts
 * "untrusted comment:", line 2 is base64, line 3 starts "trusted comment:",
 * line 4 is base64. Shape only.
 */
export function validateSignature(text) {
  if (typeof text !== "string" || text.length === 0) return "signature must be non-empty base64";
  if (text.length > SIGNATURE_MAX) return `signature must be at most ${SIGNATURE_MAX} characters`;
  const outer = base64Problem(text, "signature");
  if (outer) return outer;
  const decoded = decodeUtf8(text);
  if (decoded === null) return "signature must decode as UTF-8";
  const lines = splitLines(decoded);
  if (lines.length < 4) return "signature must hold a minisign file of at least four lines";
  if (!lines[0].startsWith("untrusted comment:")) return "signature line 1 must start with untrusted comment:";
  const second = base64Problem(lines[1], "signature line 2");
  if (second) return second;
  if (!lines[2].startsWith("trusted comment:")) return "signature line 3 must start with trusted comment:";
  const fourth = base64Problem(lines[3], "signature line 4");
  if (fourth) return fourth;
  return null;
}

/** A minisign public key file, base64 encoded: "untrusted comment:" then key. */
export function validatePubkey(text) {
  const outer = base64Problem(text, "pubkey");
  if (outer) return outer;
  const decoded = decodeUtf8(text);
  if (decoded === null) return "pubkey must decode as UTF-8";
  const lines = splitLines(decoded);
  if (!lines[0].startsWith("untrusted comment:")) return "pubkey line 1 must start with untrusted comment:";
  const second = base64Problem(lines[1], "pubkey line 2");
  if (second) return second;
  return null;
}

/** Null when `value` is an RFC 3339 UTC time and a real calendar instant. */
function pubDateProblem(value) {
  if (typeof value !== "string") return "pub_date must be a string";
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z(?![\s\S])/.exec(value);
  if (!match) return "pub_date must be RFC 3339 in UTC: YYYY-MM-DDTHH:MM:SSZ";
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  if (month < 1 || month > 12) return `pub_date names month ${month}`;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > days) return `pub_date names day ${day} of month ${month}`;
  if (hour > 23) return `pub_date names hour ${hour}`;
  if (minute > 59) return `pub_date names minute ${minute}`;
  if (second > 59) return `pub_date names second ${second}`;
  return null;
}

/** Every URL rule a manifest platform or updater endpoint must keep. */
function urlProblems(url, { label, host, suffix }) {
  if (typeof url !== "string" || url.length === 0) return [`${label} must be an https URL`];
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return [`${label} is not a URL: ${url}`];
  }
  const problems = [];
  if (parsed.protocol !== "https:") problems.push(`${label} must use https:, not ${parsed.protocol}`);
  if (parsed.hostname !== host) problems.push(`${label} must be on ${host}, not ${parsed.hostname || "(no host)"}`);
  if (parsed.username !== "" || parsed.password !== "") problems.push(`${label} must not hold a user name or password`);
  if (parsed.port !== "") problems.push(`${label} must not name a port`);
  if (parsed.search !== "") problems.push(`${label} must not hold a query`);
  if (parsed.hash !== "") problems.push(`${label} must not hold a fragment`);
  if (suffix && !parsed.pathname.endsWith(suffix)) problems.push(`${label} must end with ${suffix}`);
  return problems;
}

export function validateManifest(manifest, { product } = {}) {
  if (!isPlainObject(manifest)) return { ok: false, errors: ["manifest must be a plain object"] };
  const errors = [];
  const known = Object.hasOwn(PRODUCTS, product) ? PRODUCTS[product] : null;
  if (known === null) errors.push(`unknown product "${product}"`);

  for (const key of MANIFEST_KEYS) if (!Object.hasOwn(manifest, key)) errors.push(`manifest is missing ${key}`);
  for (const key of Object.keys(manifest)) if (!MANIFEST_KEYS.includes(key)) errors.push(`manifest has an unknown key ${key}`);

  let versionOk = false;
  if (Object.hasOwn(manifest, "version")) {
    versionOk = typeof manifest.version === "string" && VERSION.test(manifest.version);
    if (!versionOk) errors.push("version must be X.Y.Z, with no leading zero and no v prefix");
  }

  if (Object.hasOwn(manifest, "notes")) {
    if (typeof manifest.notes !== "string") errors.push("notes must be a string");
    else if (manifest.notes.length > 2000) errors.push(`notes must be at most 2000 characters, not ${manifest.notes.length}`);
  }

  if (Object.hasOwn(manifest, "pub_date")) {
    const problem = pubDateProblem(manifest.pub_date);
    if (problem) errors.push(problem);
  }

  if (Object.hasOwn(manifest, "platforms")) {
    const platforms = manifest.platforms;
    if (!isPlainObject(platforms)) errors.push("platforms must be a plain object");
    else {
      const keys = Object.keys(platforms);
      if (keys.length === 0) errors.push("platforms must name at least one platform");
      for (const key of keys) if (!PLATFORM_KEYS.includes(key)) errors.push(`platforms has an unknown key ${key}`);
      for (const key of keys) {
        if (!PLATFORM_KEYS.includes(key)) continue;
        const entry = platforms[key];
        const label = `platforms.${key}`;
        if (!isPlainObject(entry)) {
          errors.push(`${label} must be a plain object`);
          continue;
        }
        for (const field of ["signature", "url"]) if (!Object.hasOwn(entry, field)) errors.push(`${label} is missing ${field}`);
        for (const field of Object.keys(entry)) if (!["signature", "url"].includes(field)) errors.push(`${label} has an unknown key ${field}`);
        if (Object.hasOwn(entry, "signature")) {
          const problem = validateSignature(entry.signature);
          if (problem) errors.push(`${label}: ${problem}`);
        }
        if (Object.hasOwn(entry, "url") && known !== null) {
          const suffix = versionOk ? `/${known.productName}_${manifest.version}_x64-setup.exe` : null;
          errors.push(...urlProblems(entry.url, { label: `${label}.url`, host: known.host, suffix }));
        }
      }
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

/** One manifest for one installer, with the four keys and one platform, in order. */
export function buildManifest({ product, version, notes, pubDate, url, signature }) {
  const manifest = {
    version,
    notes,
    pub_date: pubDate,
    platforms: { "windows-x86_64": { signature, url } },
  };
  const result = validateManifest(manifest, { product });
  if (!result.ok) throw new Error(`invalid manifest:\n${result.errors.join("\n")}`);
  return manifest;
}

export function validateUpdaterConfig(config) {
  if (!isPlainObject(config)) return { ok: false, errors: ["config must be a plain object"] };
  const errors = [];
  for (const key of CONFIG_KEYS) if (!Object.hasOwn(config, key)) errors.push(`config is missing ${key}`);
  for (const key of Object.keys(config)) if (!CONFIG_KEYS.includes(key)) errors.push(`config has an unknown key ${key}`);

  if (Object.hasOwn(config, "enabled") && typeof config.enabled !== "boolean") errors.push("config.enabled must be true or false");

  if (Object.hasOwn(config, "pubkey") && config.pubkey !== null) {
    const problem = validatePubkey(config.pubkey);
    if (problem) errors.push(`config.pubkey: ${problem}`);
  }

  if (Object.hasOwn(config, "products")) {
    const products = config.products;
    if (!isPlainObject(products)) errors.push("config.products must be a plain object");
    else {
      for (const key of CONFIG_PRODUCTS) if (!Object.hasOwn(products, key)) errors.push(`config.products is missing ${key}`);
      for (const key of Object.keys(products)) if (!CONFIG_PRODUCTS.includes(key)) errors.push(`config.products has an unknown key ${key}`);
      for (const key of CONFIG_PRODUCTS) {
        if (!Object.hasOwn(products, key)) continue;
        const entry = products[key];
        const label = `config.products.${key}`;
        if (!isPlainObject(entry)) {
          errors.push(`${label} must be a plain object`);
          continue;
        }
        if (!Object.hasOwn(entry, "endpoint")) errors.push(`${label} is missing endpoint`);
        for (const field of Object.keys(entry)) if (field !== "endpoint") errors.push(`${label} has an unknown key ${field}`);
        if (Object.hasOwn(entry, "endpoint") && entry.endpoint !== null) {
          errors.push(...urlProblems(entry.endpoint, { label: `${label}.endpoint`, host: PRODUCTS[key].host, suffix: "/latest.json" }));
        }
      }
    }
  }

  if (config.enabled === true) {
    if (!Object.hasOwn(config, "pubkey") || config.pubkey === null) errors.push("config.pubkey is required when enabled is true");
    for (const key of CONFIG_PRODUCTS) {
      const products = config.products;
      const endpoint = isPlainObject(products) && isPlainObject(products[key]) ? products[key].endpoint : undefined;
      if (endpoint === undefined || endpoint === null) errors.push(`config.products.${key}.endpoint is required when enabled is true`);
    }
  }

  return { ok: errors.length === 0, errors };
}

const renderJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

function readJson(file) {
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: not JSON: ${error.message}`);
  }
}

const COMMANDS = Object.freeze({
  make: ["product", "version", "pub-date", "url", "signature-file", "notes-file", "out"],
  check: ["product", "manifest"],
  "check-config": ["config"],
});

/** The command name, after refusing an unknown command, option or loose value. */
function commandName() {
  const name = process.argv[2];
  if (name === undefined) throw new Error("missing command; use make, check or check-config");
  const allowed = COMMANDS[name];
  if (allowed === undefined) throw new Error(`unknown command "${name}"; use make, check or check-config`);
  const seen = new Set();
  for (let i = 3; i < process.argv.length; i++) {
    const token = process.argv[i];
    if (!token.startsWith("--")) throw new Error(`unexpected argument "${token}"`);
    const key = token.slice(2);
    if (!allowed.includes(key)) throw new Error(`unknown option "${token}" for ${name}`);
    if (seen.has(key)) throw new Error(`"${token}" is given twice`);
    seen.add(key);
    const value = process.argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`"${token}" needs a value`);
    i += 1;
  }
  return name;
}

function make() {
  const product = option("product");
  const version = option("version");
  const pubDate = option("pub-date");
  const url = option("url");
  const signatureFile = option("signature-file");
  const notesFile = option("notes-file", null);
  const out = option("out");
  if (out.length === 0) throw new Error("--out must name a file");
  const partial = `${out}.partial`;
  if (existsSync(out)) throw new Error(`refusing to overwrite ${out}`);
  if (existsSync(partial)) throw new Error(`refusing to overwrite ${partial}`);
  const signature = readFileSync(signatureFile, "utf8").replace(/[\r\n]+$/, "");
  const notes = notesFile === null ? "" : readFileSync(notesFile, "utf8");
  const manifest = buildManifest({ product, version, notes, pubDate, url, signature });
  const text = renderJson(manifest);
  try {
    writeFileSync(partial, text);
    renameSync(partial, out);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  process.stdout.write(`wrote ${out}\n`);
}

function check() {
  const product = option("product");
  const file = option("manifest");
  const result = validateManifest(readJson(file), { product });
  if (!result.ok) throw new Error(result.errors.join("\n"));
  process.stdout.write("OK\n");
}

function checkConfig() {
  const given = option("config", null);
  const file = given === null ? path.resolve(here, "../../src-tauri/updater/updater.conf.json") : given;
  const config = readJson(file);
  const result = validateUpdaterConfig(config);
  if (!result.ok) throw new Error(result.errors.join("\n"));
  process.stdout.write(`OK enabled=${config.enabled}\n`);
}

function main() {
  try {
    const command = commandName();
    if (command === "make") make();
    else if (command === "check") check();
    else checkConfig();
  } catch (error) {
    for (const line of error.message.split("\n")) process.stderr.write(`update-manifest: ${line}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) main();
