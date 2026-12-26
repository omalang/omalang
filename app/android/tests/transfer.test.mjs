import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javac") : "javac";
const root = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/", import.meta.url));
const probe = fileURLToPath(new URL("./TransferProbe.java", import.meta.url));
let classes;
let work;

before(() => {
  classes = mkdtempSync(join(tmpdir(), "course-transfer-classes-"));
  work = mkdtempSync(join(tmpdir(), "course-transfer-work-"));
  execFileSync(javac, [
    "-d", classes,
    join(root, "CourseContract.java"),
    join(root, "CourseStore.java"),
    join(root, "CourseUnpack.java"),
    join(root, "CourseTransfer.java"),
    probe,
  ]);
});

after(() => {
  if (classes) rmSync(classes, { recursive: true, force: true });
  if (work) rmSync(work, { recursive: true, force: true });
});

function run(which) {
  const main = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/MainActivity.java", import.meta.url));
  return execFileSync(java, [`-Dtransfer.work=${work}`, `-Dtransfer.main=${main}`, "-cp", classes, "com.omalang.app.TransferProbe", which], { encoding: "utf8" }).trim();
}

const cases = [
  ["ok-200", "Transfer accepts a full 200"],
  ["ok-206", "Transfer appends a correct 206"],
  ["bad-206", "Transfer refuses a wrong 206 and restarts once"],
  ["range-416", "Transfer restarts once after 416"],
  ["expired-hop", "Transfer refuses an expired hop"],
  ["foreign-host", "Transfer refuses a foreign host"],
  ["wrong-digest", "Transfer refuses a wrong digest"],
  ["full-volume", "Transfer writes nothing on a full volume"],
  ["lost-network", "Transfer pauses when the network is lost"],
  ["repeat-foreground", "Transfer keeps one writer across a repeated foreground"],
  ["cancel", "Transfer does not publish after cancellation"],
  ["reuse", "Transfer skips a reused sentence part"],
  ["connection-flags", "Transfer turns redirects and caches off on every connection"],
  ["timeout", "Transfer pauses when a connection times out"],
  ["download-cookies", "Transfer clears restored handlers before every hop and sends and stores no cookies"],
  ["numeric-hosts", "Transfer refuses numeric and IPv6 addresses and accepts ordinary host names"],
  ["main-cookies", "Transfer clears the process cookie handler after plugins load"],
  ["write-fail", "Transfer reports a local write failure apart from offline"],
  ["remove-partial", "Transfer removes partial files on removal"],
  ["release-base", "Transfer requests only the configured release address"],
  ["cancel-rename", "Transfer does not publish after cancellation before rename"],
  ["short-answer", "Transfer pauses a short answer and continues from the kept bytes"],
  ["allowed-hop", "Transfer follows a redirect to an allowed address"],
  ["continue-200", "Transfer accepts a full 200 when continuing"],
];

for (const [which, name] of cases) {
  test(name, () => {
    assert.equal(run(which), `ok ${which}`);
  });
}

test("Transfer resumes after process death", () => {
  try {
    run("halt-death");
    throw new Error("halt missed");
  } catch (error) {
    if (error.status !== 99) throw error;
  }
  assert.equal(run("recover-death"), "ok recover-death");
});

test("Transfer keeps streamed bytes and asks for the rest", () => {
  assert.equal(run("stream-interrupt"), "ok stream-interrupt");
  assert.equal(run("recover-stream"), "ok recover-stream");
});

test("Transfer saves cancellation before deleting partial files", () => {
  for (const point of ["before", "after"]) {
    try {
      run(`halt-remove-${point}`);
      throw new Error("halt missed");
    } catch (error) {
      if (error.status !== 99) throw error;
    }
    assert.equal(run(`recover-remove-${point}`), `ok recover-remove-${point}`);
  }
});
