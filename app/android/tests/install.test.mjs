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
const probe = fileURLToPath(new URL("./InstallProbe.java", import.meta.url));
let classes;
let work;

before(() => {
  classes = mkdtempSync(join(tmpdir(), "course-install-classes-"));
  work = mkdtempSync(join(tmpdir(), "course-install-work-"));
  execFileSync(javac, [
    "-d", classes,
    join(root, "CourseContract.java"),
    join(root, "CourseStore.java"),
    join(root, "CourseUnpack.java"),
    probe,
  ]);
});

after(() => {
  if (classes) rmSync(classes, { recursive: true, force: true });
  if (work) rmSync(work, { recursive: true, force: true });
});

function run(which, extra = []) {
  return execFileSync(java, [...extra, `-Dinstall.work=${work}`, "-cp", classes, "com.omalang.app.InstallProbe", which], { encoding: "utf8" }).trim();
}

const cases = [
  ["fixture", "Install shared positive example"],
  ["fixture-short", "Install shared fixture in short chunks"],
  ["decoded-hash", "Install decoded fixture hash"],
  ["wrong-size", "Install refuses a wrong packed size before decoding"],
  ["wrong-hash", "Install refuses a wrong packed hash before decoding"],
  ["gzip-magic", "Install refuses bad gzip magic"],
  ["gzip-method", "Install refuses bad gzip method"],
  ["gzip-flags", "Install refuses bad gzip flags"],
  ["gzip-truncated", "Install refuses truncated DEFLATE"],
  ["gzip-crc", "Install refuses bad gzip CRC32"],
  ["gzip-isize", "Install refuses bad gzip ISIZE"],
  ["gzip-second", "Install refuses a second gzip member"],
  ["gzip-trailing", "Install refuses a trailing gzip byte"],
  ["header-magic", "Install refuses broken tar magic"],
  ["header-mode", "Install refuses a changed mode"],
  ["header-device", "Install refuses ASCII device zero"],
  ["header-type-nul", "Install refuses a NUL type"],
  ["header-link", "Install refuses a hard link"],
  ["header-symlink", "Install refuses a symlink"],
  ["header-folder", "Install refuses a folder"],
  ["header-x", "Install refuses a pax extension"],
  ["header-g", "Install refuses a global extension"],
  ["header-L", "Install refuses a long-name extension"],
  ["header-K", "Install refuses a long-link extension"],
  ["header-checksum", "Install refuses a wrong checksum"],
  ["size-base256", "Install refuses a base-256 size"],
  ["size-terminator", "Install refuses a size without a terminator"],
  ["size-octal", "Install refuses a non-octal size"],
  ["size-limit", "Install refuses an over-limit size"],
  ["size-short", "Install refuses a short body"],
  ["split", "Install refuses a slashless long path and a 257-byte path"],
  ["name-prefix", "Install refuses an unnecessary prefix"],
  ["name-later", "Install refuses a later fitting split"],
  ["name-fill", "Install refuses dirty field fill"],
  ["name-utf8", "Install refuses a path that is not valid UTF-8"],
  ["name-control", "Install refuses a control byte in a path"],
  ["name-dot", "Install refuses an edge dot"],
  ["name-device", "Install refuses a Windows device stem"],
  ["path-duplicate", "Install refuses a repeated path"],
  ["path-case", "Install refuses an ASCII case-insensitive duplicate"],
  ["path-parent", "Install refuses a file used as a parent"],
  ["path-absolute", "Install refuses an absolute path"],
  ["path-dotdot", "Install refuses a parent path"],
  ["body-nul", "Install refuses a NUL byte in a body"],
  ["body-utf8", "Install refuses a body that is not valid UTF-8"],
  ["pad-nonzero", "Install refuses nonzero body padding"],
  ["end-missing", "Install refuses a missing end block"],
  ["end-partial", "Install refuses a partial end block"],
  ["end-dirty", "Install refuses dirty end fill"],
  ["end-extra", "Install refuses an extra decoded zero"],
  ["end-header", "Install refuses a header after the end"],
  ["cap-packed", "Install packed cap and one beyond"],
  ["cap-decoded", "Install decoded cap and one beyond"],
  ["cap-files", "Install file-count cap and one beyond"],
  ["cap-file", "Install file-size cap and one beyond"],
  ["sums-file", "Install refuses a wrong file sum"],
  ["sums-list", "Install refuses changed bytes with fresh sums"],
  ["store", "Install journal keeps the active course through space, damage and a stop"],
  ["path-drive", "Install refuses a drive name"],
  ["path-case-parent-file-first", "Install refuses a file as a parent in other letter case"],
  ["path-case-parent-dir-first", "Install refuses a parent path in other letter case"],
  ["parent-link", "Install refuses a linked parent"],
  ["root-swap", "Install refuses a swapped extraction root"],
  ["staging-swap", "Install refuses a swapped staging directory"],
  ["unreadable-state", "Install keeps Finnish when Swedish cleanup cannot read Finnish state"],
  ["swedish-only-offer", "Install preserves saved Finnish through a Swedish-only offer list"],
  ["replace-during-verify", "Install keeps the locked packed bytes"],
  ["end-half-block", "Install refuses half of a mandatory zero block"],
  ["end-header-after-blocks", "Install refuses a header after both zero blocks"],
  ["end-one-byte", "Install refuses one extra decoded byte"],
  ["allow-lessons-js", "Install refuses executable lessons content"],
  ["allow-sentences-js", "Install refuses executable practice content"],
  ["sums-blank", "Install refuses a blank sums row"],
  ["sums-utf8-order", "Install refuses sums ordered by UTF-16"],
  ["reuse-same-digest", "Install keeps an active root when the next offer shares its digest"],
];

for (const [which, name] of cases) {
  test(name, () => {
    assert.equal(run(which), `ok ${which}`);
  });
}

function runHalt(which) {
  try {
    run(which);
    throw new Error("halt missed");
  } catch (error) {
    if (error.status !== 99) throw error;
  }
}

test("Install keeps the active course after a stop before rename", () => {
  runHalt("halt-before");
  assert.equal(run("halt-recover-before"), "ok halt-recover-before");
});

test("Install keeps the active course after a stop after rename", () => {
  runHalt("halt-after");
  assert.equal(run("halt-recover-after"), "ok halt-recover-after");
});

test("Install refuses a declared 128 MiB body under a small heap", () => {
  assert.equal(run("huge-short", ["-Xmx32m"]), "ok huge-short");
});

test("Install keeps A after a same-digest stop before rename", () => {
  runHalt("halt-reuse-before");
  assert.equal(run("halt-recover-reuse-before"), "ok halt-recover-reuse-before");
});

test("Install keeps A after a same-digest stop after rename", () => {
  runHalt("halt-reuse-after");
  assert.equal(run("halt-recover-reuse-after"), "ok halt-recover-reuse-after");
});

test("Install keeps the active course after a stop before the journal rename", () => {
  runHalt("halt-journal-before");
  assert.equal(run("halt-recover-journal-before"), "ok halt-recover-journal-before");
});

test("Install keeps the active course after a stop after the journal rename", () => {
  runHalt("halt-journal-after");
  assert.equal(run("halt-recover-journal-after"), "ok halt-recover-journal-after");
});

test("Install keeps the active course after a stop before the state rename", () => {
  runHalt("halt-state-before");
  assert.equal(run("halt-recover-state-before"), "ok halt-recover-state-before");
});

test("Install keeps the active course after a stop after the state rename", () => {
  runHalt("halt-state-after");
  assert.equal(run("halt-recover-state-after"), "ok halt-recover-state-after");
});
