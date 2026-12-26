import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javac") : "javac";
const root = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/", import.meta.url));
const probe = fileURLToPath(new URL("./ContractProbe.java", import.meta.url));
let classes;
let work;

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}

function sha(text) {
  return createHash("sha256").update(text).digest("hex");
}

function part(tag, bytes) {
  return { tag, asset: `${tag}.tar.gz`, bytes, expanded: bytes * 2, files: 4, sha256: sha(tag + "-gz"), sums: sha(tag + "-sums") };
}

function record(lang, version, sentenceVersion, lessonTag, sentenceTag) {
  return {
    lang,
    version,
    sentenceVersion,
    context: sha(lang + "-context"),
    starter: null,
    lessons: part(lessonTag, 1000),
    sentences: part(sentenceTag, 2000),
  };
}

function listBytes(records) {
  const offers = {};
  const packed = {};
  for (const item of records) {
    const id = sha(canonical(item));
    offers[item.lang] = id;
    packed[id] = item;
  }
  const body = canonical({ v: 1, order: ["fi", "sv"], offers, records: packed });
  return { bytes: Buffer.from(body), pin: sha(body), offers };
}

before(() => {
  classes = mkdtempSync(join(tmpdir(), "course-contract-classes-"));
  work = mkdtempSync(join(tmpdir(), "course-contract-work-"));
  execFileSync(javac, ["-d", classes, join(root, "CourseContract.java"), join(root, "CourseStore.java"), join(root, "CourseUnpack.java"), probe]);
});

after(() => {
  if (classes) rmSync(classes, { recursive: true, force: true });
  if (work) rmSync(work, { recursive: true, force: true });
});

function run(dir, list, pin, request, mode = "small") {
  const listPath = join(work, "list.json");
  writeFileSync(listPath, list);
  return execFileSync(java, ["-cp", classes, "com.omalang.app.ContractProbe", dir, listPath, pin, mode, request], { encoding: "utf8" }).trim();
}

const sample = listBytes([
  record("fi", "01d67579", "s1", "fi-lessons", "fi-sentences"),
  record("sv", "a9d8d6a1", "s1", "sv-lessons", "sv-sentences"),
]);

function scenario(dir, list, pin, name) {
  return run(dir, list, pin, `scenario:${name}`);
}

test("Contract sequence reaches idle after remove for both languages", () => {
  const dir = mkdtempSync(join(work, "seq-"));
  assert.equal(scenario(dir, sample.bytes, sample.pin, "sequence"), "sequence-ok");
});

const next = listBytes([
  record("fi", "11d67579", "s1", "fi-lessons-b", "fi-sentences"),
  record("sv", "b9d8d6a1", "s1", "sv-lessons-b", "sv-sentences"),
]);

const distinct = listBytes([
  record("fi", "11d67579", "s2", "fi-lessons-b", "fi-sentences-b"),
  record("sv", "b9d8d6a1", "s2", "sv-lessons-b", "sv-sentences-b"),
]);

const later = listBytes([
  record("fi", "21d67579", "s1", "fi-lessons-c", "fi-sentences"),
  record("sv", "c9d8d6a1", "s1", "sv-lessons-c", "sv-sentences"),
]);

function withOfferA(dir) {
  writeFileSync(join(dir, "list-a.json"), sample.bytes);
  writeFileSync(join(dir, "pin-a.txt"), sample.pin);
}

test("Contract refuses replacing a complete active course with lessons alone", () => {
  const dir = mkdtempSync(join(work, "replace-"));
  withOfferA(dir);
  assert.equal(scenario(dir, next.bytes, next.pin, "replace-lessons"), "replace-lessons-ok");
});

test("Contract revisions follow real changes and stay put on no-ops", () => {
  const dir = mkdtempSync(join(work, "rev-"));
  assert.equal(scenario(dir, sample.bytes, sample.pin, "revisions"), "revisions-ok");
});

test("Contract offer change reuses active sentences and requires new consent", () => {
  const dir = mkdtempSync(join(work, "offer-"));
  withOfferA(dir);
  assert.equal(scenario(dir, next.bytes, next.pin, "offer-change"), "offer-change-ok");
});

test("Contract released parts are not reused after reopen", () => {
  const dir = mkdtempSync(join(work, "released-"));
  withOfferA(dir);
  writeFileSync(join(dir, "list-b.json"), distinct.bytes);
  writeFileSync(join(dir, "pin-b.txt"), distinct.pin);
  writeFileSync(join(dir, "list-c.json"), later.bytes);
  writeFileSync(join(dir, "pin-c.txt"), later.pin);
  assert.equal(scenario(dir, sample.bytes, sample.pin, "released"), "released-ok");
});

test("Contract totals and remaining need follow progress", () => {
  const dir = mkdtempSync(join(work, "totals-"));
  assert.equal(scenario(dir, sample.bytes, sample.pin, "totals"), "totals-ok");
});

test("Contract start and retry return offline success", () => {
  const dir = mkdtempSync(join(work, "offline-"));
  assert.equal(scenario(dir, sample.bytes, sample.pin, "offline"), "offline-ok");
});

test("Contract rejects a cross-language offer", () => {
  const fi = record("fi", "01d67579", "s1", "fi-lessons", "fi-sentences");
  const id = sha(canonical(fi));
  const body = canonical({
    v: 1,
    order: ["fi", "sv"],
    offers: { fi: id, sv: id },
    records: { [id]: fi },
  });
  const dir = mkdtempSync(join(work, "cross-"));
  assert.match(run(dir, Buffer.from(body), sha(body), "{\"v\":1,\"op\":\"status\",\"lang\":\"fi\"}"), /"update"/);
  assert.match(run(dir, Buffer.from(body), sha(body), "{\"v\":1,\"op\":\"start\",\"lang\":\"sv\",\"target\":\"" + id + "\",\"revision\":0}"), /"update"/);
});

test("Contract rejects a malformed Unicode escape", () => {
  const dir = mkdtempSync(join(work, "unicode-"));
  assert.equal(scenario(dir, sample.bytes, sample.pin, "unicode"), "unicode-ok");
});

test("Contract paused job cannot publish completion", () => {
  const dir = mkdtempSync(join(work, "paused-"));
  assert.equal(scenario(dir, sample.bytes, sample.pin, "paused-publish"), "paused-publish-ok");
});

test("Contract reused sentence bytes stay out of received after activation", () => {
  const dir = mkdtempSync(join(work, "reuse-counters-"));
  withOfferA(dir);
  assert.equal(scenario(dir, next.bytes, next.pin, "reuse-counters"), "reuse-counters-ok");
});

test("Contract releasing A keeps B on reused sentences", () => {
  const dir = mkdtempSync(join(work, "reuse-release-"));
  withOfferA(dir);
  assert.equal(scenario(dir, next.bytes, next.pin, "reuse-release"), "reuse-release-ok");
});

test("Contract update retention and shared reservation", () => {
  const dir = mkdtempSync(join(work, "update-reserve-"));
  withOfferA(dir);
  assert.equal(scenario(dir, next.bytes, next.pin, "update-reserve"), "update-reserve-ok");
});

test("Contract independent sequences for both languages", () => {
  const dir = mkdtempSync(join(work, "independent-"));
  withOfferA(dir);
  writeFileSync(join(dir, "list-b.json"), next.bytes);
  writeFileSync(join(dir, "pin-b.txt"), next.pin);
  assert.equal(scenario(dir, sample.bytes, sample.pin, "independent"), "independent-ok");
});

test("Contract rejects malformed, foreign, extra and oversized requests", () => {
  const dir = mkdtempSync(join(work, "bad-"));
  assert.match(run(dir, sample.bytes, sample.pin, "{"), /"invalid"/);
  assert.match(run(dir, sample.bytes, sample.pin, "{\"v\":1,\"op\":\"status\",\"lang\":\"de\"}"), /"invalid"/);
  assert.match(run(dir, sample.bytes, sample.pin, "{\"v\":1,\"op\":\"status\",\"lang\":\"fi\",\"extra\":1}"), /"invalid"/);
  assert.match(run(dir, sample.bytes, sample.pin, "{\"v\":2,\"op\":\"status\",\"lang\":\"fi\"}"), /"invalid"/);
  const huge = `{"v":1,"op":"status","lang":"fi","pad":"${"x".repeat(1200)}"}`;
  assert.match(run(dir, sample.bytes, sample.pin, huge), /"invalid"/);
});

test("Contract recovery keeps unnamed course folders when the journal has invalid UTF-8", () => {
  const dir = mkdtempSync(join(work, "journal-"));
  const course = join(dir, "roots", sha("lessons"));
  mkdirSync(course, { recursive: true });
  const journal = join(dir, "journal");
  const status = JSON.stringify({ v: 1, op: "status", lang: "fi" });
  writeFileSync(journal, Buffer.from([0xff]));
  assert.equal(JSON.parse(run(dir, sample.bytes, sample.pin, status)).ok, true);
  assert.ok(existsSync(course));

  writeFileSync(journal, "");
  run(dir, sample.bytes, sample.pin, status);
  assert.ok(!existsSync(course));
});

test("Contract recovery preserves state with invalid UTF-8 and reports unavailable", () => {
  const dir = mkdtempSync(join(work, "state-"));
  const start = { v: 1, op: "start", lang: "fi", target: sample.offers.fi, revision: 0 };
  assert.equal(JSON.parse(run(dir, sample.bytes, sample.pin, JSON.stringify(start))).ok, true);
  const state = join(dir, "fi.json");
  const bytes = readFileSync(state);
  // Corrupt a string value so replacement decoding would still give valid JSON.
  const offset = bytes.indexOf(sample.offers.fi);
  assert.ok(offset >= 0);
  bytes[offset] = 0xff;
  writeFileSync(state, bytes);
  const course = join(dir, "roots", sha("lessons"));
  mkdirSync(course, { recursive: true });
  const status = JSON.stringify({ v: 1, op: "status", lang: "fi" });
  assert.deepEqual(JSON.parse(run(dir, sample.bytes, sample.pin, status)), { ok: false, error: "unavailable" });
  assert.deepEqual(readFileSync(state), bytes);
  assert.ok(existsSync(course));
});

test("Contract refuses an unpinned list before start", () => {
  const dir = mkdtempSync(join(work, "pin-"));
  const wrong = "0".repeat(64);
  assert.match(run(dir, sample.bytes, wrong, "{\"v\":1,\"op\":\"status\",\"lang\":\"fi\"}"), /"update"/);
});

test("Contract racing taps leave one writer", () => {
  const dir = mkdtempSync(join(work, "race-"));
  const out = run(dir, sample.bytes, sample.pin, "race");
  const lines = out.split(/\n/);
  assert.equal(lines.length, 2);
  assert.equal(lines.filter((line) => line.includes("\"ok\":true")).length, 1);
  assert.equal(lines.filter((line) => line.includes("\"changed\"")).length, 1);
});

test("Contract status and bundled packages do not open the network", () => {
  const source = readFileSync(join(root, "CourseStore.java"), "utf8") + readFileSync(join(root, "CourseContract.java"), "utf8");
  assert.equal(source.includes("java.net"), false);
  assert.equal(source.includes("HttpURLConnection"), false);
  const dir = mkdtempSync(join(work, "bundled-"));
  assert.match(run(dir, sample.bytes, sample.pin, "{\"v\":1,\"op\":\"status\",\"lang\":\"fi\"}", "bundled"), /"unavailable"/);
});

test("Contract reports space and offline as successful calls", () => {
  const dir = mkdtempSync(join(work, "pause-"));
  const listPath = join(work, "list-pause.json");
  writeFileSync(listPath, sample.bytes);
  const script = `
    package com.omalang.app;
    import com.omalang.app.CourseStore;
    import java.nio.file.Path;
    class PauseProbe {
      public static void main(String[] args) throws Exception {
        long[] free = { 10 };
        CourseStore store = new CourseStore(Path.of(args[0]), java.nio.file.Files.readAllBytes(Path.of(args[1])), args[2], true, () -> free[0]);
        String target = args[3];
        System.out.println(store.call(("{\\"v\\":1,\\"op\\":\\"start\\",\\"lang\\":\\"fi\\",\\"target\\":\\"" + target + "\\",\\"revision\\":0}").getBytes()));
        System.out.println(store.call("{\\"v\\":1,\\"op\\":\\"status\\",\\"lang\\":\\"fi\\"}".getBytes()));
      }
    }
  `;
  const pause = join(classes, "PauseProbe.java");
  writeFileSync(pause, script);
  execFileSync(javac, ["-cp", classes, "-d", classes, pause]);
  const out = execFileSync(java, ["-cp", classes, "com.omalang.app.PauseProbe", dir, listPath, sample.pin, sample.offers.fi], { encoding: "utf8" });
  assert.match(out, /"ok":true/);
  assert.match(out, /"phase":"failed"/);
  assert.match(out, /"error":"space"/);
  assert.match(out, /"revision":1/);
});
