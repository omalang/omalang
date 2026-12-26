/*
 * The updater's static latest.json and its flag file. Shapes only: the
 * signature and key fixtures are made-up minisign-shaped text, never a key.
 *
 *   node --test scripts/tauri/update-manifest.nodetest.mjs
 *
 * Every case uses a folder under POLKU_TEST_TMP (else the system's temp) and
 * the folders are removed after the run. The CLI cases start this Node on the
 * script itself; nothing else is started and no host is contacted.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PRODUCTS, buildManifest, validateManifest, validateUpdaterConfig } from "./update-manifest.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "update-manifest.mjs");
const app = path.resolve(here, "../..");
const configFile = path.resolve(here, "../../src-tauri/updater/updater.conf.json");

const b64 = (fill, size) => Buffer.alloc(size, fill).toString("base64");
const SIGNATURE_TEXT = [
  "untrusted comment: signature from a test key 0123456789ABCDEF",
  b64(0x11, 74),
  "trusted comment: test manifest",
  b64(0x22, 64),
].join("\n");
const SIGNATURE = Buffer.from(SIGNATURE_TEXT, "utf8").toString("base64");
const PUBKEY = Buffer.from(["untrusted comment: public key from a test key 0123456789ABCDEF", b64(0x33, 42)].join("\n"), "utf8").toString("base64");

const OMALANG_ENDPOINT = "https://content.omalang.com/updates/latest.json";
const YKIPOLKU_ENDPOINT = "https://content.ykipolku.com/updates/latest.json";
const MANIFEST_URL = "https://content.ykipolku.com/updates/YKIPolku_0.1.1_x64-setup.exe";
const DEFAULT_CONFIG = {
  enabled: false,
  pubkey: null,
  products: { omalang: { endpoint: null }, ykipolku: { endpoint: null } },
};

const base = process.env.POLKU_TEST_TMP ?? os.tmpdir();
mkdirSync(base, { recursive: true });
const made = [];
test.after(() => {
  for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

function temp() {
  const folder = mkdtempSync(path.join(base, "update-manifest-"));
  made.push(folder);
  return folder;
}

function cli(args, cwd = app) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });
}

function makeArgs({ out, signatureFile, notesFile, url = MANIFEST_URL }) {
  const args = ["make", "--product", "ykipolku", "--version", "0.1.1", "--pub-date", "2026-11-14T09:30:00Z", "--url", url, "--signature-file", signatureFile, "--out", out];
  if (notesFile !== undefined) args.push("--notes-file", notesFile);
  return args;
}

function manifest() {
  return {
    version: "0.1.1",
    notes: "Test notes.",
    pub_date: "2026-11-14T09:30:00Z",
    platforms: { "windows-x86_64": { signature: SIGNATURE, url: MANIFEST_URL } },
  };
}

function refused(label, change, product = "ykipolku") {
  const value = manifest();
  change(value);
  const result = validateManifest(value, { product });
  assert.equal(result.ok, false, label);
  assert.ok(result.errors.length > 0, label);
  return result.errors;
}

test("the committed flag file is the default-off object, and only a full true shape may switch it on", () => {
  const text = readFileSync(configFile, "utf8");
  assert.deepEqual(JSON.parse(text), DEFAULT_CONFIG);
  assert.equal(text, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
  assert.deepEqual(validateUpdaterConfig(DEFAULT_CONFIG), { ok: true, errors: [] });

  const good = { enabled: true, pubkey: PUBKEY, products: { omalang: { endpoint: OMALANG_ENDPOINT }, ykipolku: { endpoint: YKIPOLKU_ENDPOINT } } };
  assert.deepEqual(validateUpdaterConfig(good), { ok: true, errors: [] });
  assert.equal(validateUpdaterConfig({ ...good, enabled: false }).ok, true);

  const noKey = validateUpdaterConfig({ ...good, pubkey: null });
  assert.equal(noKey.ok, false);
  assert.ok(noKey.errors.some((error) => error.includes("pubkey")));

  const noEndpoint = validateUpdaterConfig({ ...good, products: { omalang: { endpoint: null }, ykipolku: { endpoint: YKIPOLKU_ENDPOINT } } });
  assert.equal(noEndpoint.ok, false);
  assert.ok(noEndpoint.errors.some((error) => error.includes("omalang")));

  const otherHost = validateUpdaterConfig({ ...good, products: { omalang: { endpoint: YKIPOLKU_ENDPOINT }, ykipolku: { endpoint: YKIPOLKU_ENDPOINT } } });
  assert.equal(otherHost.ok, false);

  const http = validateUpdaterConfig({ ...good, products: { omalang: { endpoint: OMALANG_ENDPOINT.replace("https:", "http:") }, ykipolku: { endpoint: YKIPOLKU_ENDPOINT } } });
  assert.equal(http.ok, false);

  assert.equal(validateUpdaterConfig({ ...good, channel: "stable" }).ok, false);
});

test("the builder writes the four keys in order and the manifest round-trips", () => {
  const version = "1.2.3";
  const url = `https://content.omalang.com/releases/Omalang_${version}_x64-setup.exe`;
  const built = buildManifest({ product: "omalang", version, notes: "Test notes.", pubDate: "2026-11-14T09:30:00Z", url, signature: SIGNATURE });
  assert.deepEqual(Object.keys(built), ["version", "notes", "pub_date", "platforms"]);
  assert.deepEqual(Object.keys(built.platforms), ["windows-x86_64"]);
  assert.deepEqual(Object.keys(built.platforms["windows-x86_64"]), ["signature", "url"]);
  assert.deepEqual(validateManifest(built, { product: "omalang" }), { ok: true });
  assert.deepEqual(validateManifest(JSON.parse(JSON.stringify(built)), { product: "omalang" }), { ok: true });
  assert.ok(Object.isFrozen(PRODUCTS));
  assert.ok(Object.isFrozen(PRODUCTS.omalang));
  assert.deepEqual(PRODUCTS.ykipolku, { productName: "YKIPolku", host: "content.ykipolku.com" });
});

test("a manifest is refused unless it is https on its own host, with no port, query or credentials", () => {
  refused("http", (m) => { m.platforms["windows-x86_64"].url = MANIFEST_URL.replace("https:", "http:"); });
  refused("the other product's host", (m) => { m.platforms["windows-x86_64"].url = MANIFEST_URL.replace("content.ykipolku.com", "content.omalang.com"); });
  refused("an unrelated host", (m) => { m.platforms["windows-x86_64"].url = MANIFEST_URL.replace("content.ykipolku.com", "example.com"); });
  refused("a port", (m) => { m.platforms["windows-x86_64"].url = MANIFEST_URL.replace("content.ykipolku.com", "content.ykipolku.com:8443"); });
  refused("a query", (m) => { m.platforms["windows-x86_64"].url = `${MANIFEST_URL}?build=1`; });
  refused("credentials", (m) => { m.platforms["windows-x86_64"].url = MANIFEST_URL.replace("https://", "https://user:secret@"); });
});

test("a manifest is refused when the installer name is for another version or product", () => {
  refused("another version", (m) => { m.platforms["windows-x86_64"].url = MANIFEST_URL.replace("0.1.1", "0.1.2"); });
  refused("another product", (m) => { m.platforms["windows-x86_64"].url = MANIFEST_URL.replace("YKIPolku", "Omalang"); });
});

test("a manifest is refused for a v prefix, a leading zero, or a date that is not a real UTC time", () => {
  refused("v prefix", (m) => { m.version = "v0.1.1"; });
  refused("leading zero", (m) => { m.version = "01.2.3"; });
  refused("an offset instead of Z", (m) => { m.pub_date = "2026-11-14T09:30:00+02:00"; });
  refused("30 February", (m) => { m.pub_date = "2026-02-30T00:00:00Z"; });
});

test("a manifest is refused for an empty, non-base64 or wrongly shaped signature", () => {
  refused("empty", (m) => { m.platforms["windows-x86_64"].signature = ""; });
  refused("non-base64", (m) => { m.platforms["windows-x86_64"].signature = "not base64!"; });
  refused("wrong shape", (m) => { m.platforms["windows-x86_64"].signature = Buffer.from("comment: no\nAAAA\ntrusted comment: no\nAAAA\n", "utf8").toString("base64"); });
});

test("a manifest is refused for an unknown platform, missing or extra keys, and an unknown product", () => {
  refused("unknown platform", (m) => { m.platforms["windows-aarch64"] = { signature: SIGNATURE, url: MANIFEST_URL }; });
  refused("missing key", (m) => { delete m.notes; });
  refused("extra key", (m) => { m.channel = "stable"; });
  const both = refused("both", (m) => { delete m.notes; m.channel = "stable"; });
  assert.equal(both.length, 2);
  refused("unknown product", () => {}, "polku");
});

test("the CLI makes and checks a manifest, and refuses an existing output", () => {
  const folder = temp();
  const signatureFile = path.join(folder, "release.sig");
  writeFileSync(signatureFile, `${SIGNATURE}\r\n`);
  const notesFile = path.join(folder, "notes.txt");
  writeFileSync(notesFile, "Test notes for the updater.");
  const out = path.join(folder, "latest.json");
  const args = makeArgs({ out, signatureFile, notesFile });

  const madeIt = cli(args);
  assert.equal(madeIt.status, 0, madeIt.stderr);
  const expected = `${JSON.stringify({
    version: "0.1.1",
    notes: "Test notes for the updater.",
    pub_date: "2026-11-14T09:30:00Z",
    platforms: { "windows-x86_64": { signature: SIGNATURE, url: MANIFEST_URL } },
  }, null, 2)}\n`;
  const text = readFileSync(out, "utf8");
  assert.equal(text, expected);
  assert.equal(text.includes("\r\n"), false);
  assert.equal(existsSync(`${out}.partial`), false);

  const checked = cli(["check", "--product", "ykipolku", "--manifest", out]);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.stdout.trim(), "OK");

  const plainOut = path.join(folder, "plain.json");
  const plain = cli(makeArgs({ out: plainOut, signatureFile }));
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(JSON.parse(readFileSync(plainOut, "utf8")).notes, "");

  writeFileSync(out, "keep me\n");
  const again = cli(args);
  assert.equal(again.status, 1);
  assert.ok(again.stderr.trim().length > 0);
  assert.equal(readFileSync(out, "utf8"), "keep me\n");
  assert.equal(existsSync(`${out}.partial`), false);

  const partialOut = path.join(folder, "partial.json");
  writeFileSync(`${partialOut}.partial`, "half\n");
  const partial = cli(makeArgs({ out: partialOut, signatureFile }));
  assert.equal(partial.status, 1);
  assert.equal(existsSync(partialOut), false);
  assert.equal(readFileSync(`${partialOut}.partial`, "utf8"), "half\n");
});

test("the CLI exits 1 and writes nothing when an input is missing, a URL is bad or an argument is unknown", () => {
  const folder = temp();
  const signatureFile = path.join(folder, "release.sig");
  writeFileSync(signatureFile, SIGNATURE);

  const absentOut = path.join(folder, "absent.json");
  const absent = cli(makeArgs({ out: absentOut, signatureFile: path.join(folder, "absent.sig") }));
  assert.equal(absent.status, 1);
  assert.ok(absent.stderr.trim().length > 0);
  assert.equal(existsSync(absentOut), false);
  assert.equal(existsSync(`${absentOut}.partial`), false);

  const badOut = path.join(folder, "bad.json");
  const bad = cli(makeArgs({ out: badOut, signatureFile, url: MANIFEST_URL.replace("https:", "http:") }));
  assert.equal(bad.status, 1);
  assert.ok(bad.stderr.includes("https"));
  assert.equal(existsSync(badOut), false);
  assert.equal(existsSync(`${badOut}.partial`), false);

  const unknownOut = path.join(folder, "unknown.json");
  const unknown = cli([...makeArgs({ out: unknownOut, signatureFile }), "--channel", "stable"]);
  assert.equal(unknown.status, 1);
  assert.ok(unknown.stderr.includes("--channel"));
  assert.equal(existsSync(unknownOut), false);
});

test("check-config reads the committed flag file from the script's own folder and says it is off", () => {
  const folder = temp();
  const result = cli(["check-config"], folder);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "OK enabled=false");

  const named = cli(["check-config", "--config", configFile], folder);
  assert.equal(named.status, 0, named.stderr);
  assert.equal(named.stdout.trim(), "OK enabled=false");
});
