/*
 * The starter-box CLI on small synthetic content trees.
 *
 *   node --test scripts/tauri/starter-box.nodetest.mjs
 *
 * Every case builds its own content tree and out folder under the test temp
 * folder (POLKU_TEST_TMP, else the system's), spawns the CLI with this Node,
 * and reads the result back. Nothing is fetched and nothing outside the case
 * folder is written.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("./starter-box.mjs", import.meta.url));
const base = process.env.POLKU_TEST_TMP ?? os.tmpdir();
mkdirSync(base, { recursive: true });
const made = [];
test.after(() => {
  for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

function temp() {
  const folder = mkdtempSync(path.join(base, "starter-box-"));
  made.push(folder);
  return folder;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function lesson(id, subunit, order) {
  return { id, title: id, theme: "t", r: 1, c: 1, order, seq: 0, unit: 1, subunit, m: [] };
}

function contentIndex(language, version, lessons) {
  return { language, lessonCount: lessons.length, unitSize: 10, version, lessons };
}

function filesUnder(folder) {
  const files = [];
  const walk = (dir, prefix) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) walk(path.join(dir, item.name), relative);
      else files.push(relative);
    }
  };
  walk(folder, "");
  return files.sort();
}

function cli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 120_000 });
}

/** A manifest with no gating and more lessons than the --count the test asks for. */
function ungatedTree(root) {
  const language = "de";
  const version = "abc12345";
  const dir = path.join(root, "content", language);
  writeJson(path.join(dir, "manifest.json"), { version });
  writeJson(path.join(dir, `index.${version}.json`), contentIndex(language, version, [
    lesson("L0", "000a", 0),
    lesson("L1", "000a", 1),
    lesson("L2", "000b", 2),
    lesson("L3", "000c", 3),
    lesson("L4", "000d", 4),
  ]));
  for (const subunit of ["000a", "000b", "000c", "000d"]) {
    writeJson(path.join(dir, "chunks", version, `${subunit}.json`), { version, lessons: {} });
  }
  // Decoys that must never be copied or listed.
  writeJson(path.join(dir, "search.json"), { rows: [] });
  writeJson(path.join(dir, `search.${version}.json`), { rows: [] });
  writeJson(path.join(dir, "sentences", "x.json"), { x: 1 });
  writeJson(path.join(dir, "calibration-pool.json"), { x: 1 });
  writeJson(path.join(dir, "index.json"), { x: 1 });
  writeJson(path.join(dir, "pathways.v0.json"), { x: 1 });
  writeJson(path.join(dir, "chunks", "deadbeef", "001.json"), { x: 1 });
  return { language, version, content: path.join(root, "content") };
}

test("an ungated language copies only the first-count lessons' chunks", () => {
  const root = temp();
  const tree = ungatedTree(root);
  const out = path.join(root, "out");
  const result = cli(["--content", tree.content, "--out", out, "--languages", "de", "--count", "3"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /de abc12345 course-path 3 lessons/);

  const box = JSON.parse(readFileSync(path.join(out, "starter-box.json"), "utf8"));
  assert.equal(box.schema, "omalang-starter-box-v1");
  assert.equal(box.count, 3);
  assert.equal(box.languages.length, 1);
  const entry = box.languages[0];
  assert.equal(entry.language, "de");
  assert.equal(entry.course_version, "abc12345");
  assert.equal(entry.mode, "course-path");
  assert.deepEqual(entry.lessonIds, ["L0", "L1", "L2"]);
  assert.deepEqual(entry.subunits, ["000a", "000b"]);
  assert.equal(entry.files, 4);

  const expected = [
    "de/chunks/abc12345/000a.json",
    "de/chunks/abc12345/000b.json",
    "de/index.abc12345.json",
    "de/manifest.json",
  ];
  assert.deepEqual(filesUnder(path.join(out, "content")), expected);
  for (const decoy of [
    "search.json",
    `search.abc12345.json`,
    "sentences/x.json",
    "calibration-pool.json",
    "index.json",
    "pathways.v0.json",
    "chunks/deadbeef/001.json",
    "chunks/abc12345/000c.json",
  ]) {
    assert.equal(existsSync(path.join(out, "content", "de", ...decoy.split("/"))), false, decoy);
  }

  const listPath = path.join(out, "lists", "de.abc12345.json");
  const listBytes = readFileSync(listPath);
  const listText = listBytes.toString("utf8");
  const list = JSON.parse(listText);
  assert.equal(list.schema, "omalang-content-list-v1");
  assert.equal(list.language, "de");
  assert.equal(list.course_version, "abc12345");
  assert.deepEqual(list.files.map((file) => file.path), expected);
  for (const file of list.files) {
    const bytes = readFileSync(path.join(out, "content", ...file.path.split("/")));
    assert.equal(file.size, bytes.length, file.path);
    assert.equal(file.sha256, sha256(bytes), file.path);
    assert.equal(file.pack, null);
    assert.equal(file.offset, null);
  }
  assert.ok(listText.endsWith("\n"));
  assert.ok(!listText.includes("\r"));
  assert.deepEqual(entry.list, { path: "lists/de.abc12345.json", sha256: sha256(listBytes) });
  assert.equal(box.total_files, expected.length);
  assert.equal(box.total_bytes, list.files.reduce((total, file) => total + file.size, 0));
  assert.equal(entry.bytes, box.total_bytes);
});

test("a lake that opens a pathway reorders the box away from the course-path slice", () => {
  const root = temp();
  const language = "fi";
  const version = "11112222";
  const dir = path.join(root, "content", language);
  const gating = {
    schema_version: 1,
    content_version: version,
    threshold_rule: "second_walk_lesson_p_mean",
    pathways: [
      {
        id: "foundations",
        essentials: ["F0"],
        walk: ["F0", "F1", "F2", "F3"],
        walk_p: [0.001, 0.002, 0.03, 0.05],
      },
      {
        id: "a",
        label: "A",
        essentials: ["A0"],
        threshold_p: 0.02,
        release_index: 1,
        walk: ["A0", "A1"],
        walk_p: [0.01, 0.04],
      },
    ],
    unassigned: [],
  };
  // The first lake opens pathway A, so the walk meets A0 before F2.
  const lakes = {
    schema_version: 2,
    content_version: version,
    language,
    schedule_id: "0011223344556677",
    cadence: { early: 1, late: 2, ladder_end: 4 },
    ladder: ["pathway:a", "feature:grammar", "feature:sentences", "feature:reader"],
    total_lessons: 6,
    lakes: [
      { index: 1, at: 1, kind: "ladder", unlocks: ["pathway:a"] },
      { index: 2, at: 2, kind: "ladder", unlocks: ["feature:grammar"] },
      { index: 3, at: 3, kind: "ladder", unlocks: ["feature:sentences"] },
      { index: 4, at: 6, kind: "final", unlocks: ["feature:reader"] },
    ],
  };
  writeJson(path.join(dir, "manifest.json"), {
    version,
    course_gating: `course-gating.${version}.json`,
    lakes: `lakes.${version}.json`,
  });
  writeJson(path.join(dir, `index.${version}.json`), contentIndex(language, version, [
    lesson("F0", "100a", 0),
    lesson("F1", "100a", 1),
    lesson("F2", "100b", 2),
    lesson("F3", "100b", 3),
    lesson("A0", "200a", 4),
    lesson("A1", "200a", 5),
  ]));
  writeJson(path.join(dir, `course-gating.${version}.json`), gating);
  writeJson(path.join(dir, `lakes.${version}.json`), lakes);
  for (const subunit of ["100a", "100b", "200a"]) {
    writeJson(path.join(dir, "chunks", version, `${subunit}.json`), { version, lessons: {} });
  }

  const out = path.join(root, "out");
  const result = cli(["--content", path.join(root, "content"), "--out", out, "--languages", "fi", "--count", "3"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const box = JSON.parse(readFileSync(path.join(out, "starter-box.json"), "utf8"));
  const entry = box.languages[0];
  assert.equal(entry.mode, "lakes");
  assert.deepEqual(entry.lessonIds, ["F0", "F1", "A0"]);
  assert.notDeepEqual(entry.lessonIds, ["F0", "F1", "F2"]);
  assert.deepEqual(entry.subunits, ["100a", "200a"]);
  assert.deepEqual(filesUnder(path.join(out, "content")), [
    "fi/chunks/11112222/100a.json",
    "fi/chunks/11112222/200a.json",
    "fi/course-gating.11112222.json",
    "fi/index.11112222.json",
    "fi/lakes.11112222.json",
    "fi/manifest.json",
  ]);
});

test("refuses an existing out directory and writes nothing", () => {
  const root = temp();
  const tree = ungatedTree(root);
  const out = path.join(root, "out");
  mkdirSync(out);
  const result = cli(["--content", tree.content, "--out", out, "--languages", "de", "--count", "3"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /out already exists/);
  assert.deepEqual(readdirSync(out), []);
});

test("refuses a leftover .partial directory", () => {
  const root = temp();
  const tree = ungatedTree(root);
  const out = path.join(root, "out");
  mkdirSync(`${out}.partial`);
  const result = cli(["--content", tree.content, "--out", out, "--languages", "de", "--count", "3"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /leftover partial/);
  assert.equal(existsSync(out), false);
});

test("refuses an out folder that reaches into content through a junction", (t) => {
  const root = temp();
  const tree = ungatedTree(root);
  const linkHome = temp();
  const link = path.join(linkHome, "content-link");
  try {
    symlinkSync(tree.content, link, "junction");
  } catch {
    t.skip("cannot create a junction here");
    return;
  }
  try {
    const result = cli(["--content", link, "--out", path.join(tree.content, "box"), "--languages", "de", "--count", "3"]);
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.match(result.stderr, /out and content must not contain one another/);
    assert.equal(existsSync(path.join(tree.content, "box")), false);
    assert.equal(existsSync(path.join(tree.content, "box.partial")), false);
  } finally {
    try {
      unlinkSync(link);
    } catch {
      rmdirSync(link);
    }
    assert.equal(existsSync(tree.content), true);
  }
});

test("a short walk is a stop: no out directory", () => {
  const root = temp();
  const tree = ungatedTree(root);
  const out = path.join(root, "out");
  const result = cli(["--content", tree.content, "--out", out, "--languages", "de", "--count", "6"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /short-walk/);
  assert.equal(existsSync(out), false);
  assert.equal(existsSync(`${out}.partial`), false);
});

test("a manifest naming course_gating without lakes is refused", () => {
  const root = temp();
  const language = "de";
  const version = "cccc3333";
  const dir = path.join(root, "content", language);
  writeJson(path.join(dir, "manifest.json"), { version, course_gating: `course-gating.${version}.json` });
  writeJson(path.join(dir, `index.${version}.json`), contentIndex(language, version, [lesson("L0", "000a", 0)]));
  writeJson(path.join(dir, `course-gating.${version}.json`), {
    schema_version: 1,
    content_version: version,
    threshold_rule: "second_walk_lesson_p_mean",
    pathways: [{ id: "foundations", essentials: ["L0"], walk: ["L0"], walk_p: [0.001] }],
    unassigned: [],
  });
  writeJson(path.join(dir, "chunks", version, "000a.json"), { version, lessons: {} });

  const out = path.join(root, "out");
  const result = cli(["--content", path.join(root, "content"), "--out", out, "--languages", "de", "--count", "1"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /lake-files-partial/);
  assert.equal(existsSync(out), false);
});

test("an invalid gating file is refused, not walked around", () => {
  const root = temp();
  const language = "de";
  const version = "cccc3333";
  const dir = path.join(root, "content", language);
  writeJson(path.join(dir, "manifest.json"), {
    version,
    course_gating: `course-gating.${version}.json`,
    lakes: `lakes.${version}.json`,
  });
  writeJson(path.join(dir, `index.${version}.json`), contentIndex(language, version, [lesson("L0", "000a", 0)]));
  writeJson(path.join(dir, `course-gating.${version}.json`), { schema_version: 1 });
  writeJson(path.join(dir, `lakes.${version}.json`), {});
  writeJson(path.join(dir, "chunks", version, "000a.json"), { version, lessons: {} });

  const out = path.join(root, "out");
  const result = cli(["--content", path.join(root, "content"), "--out", out, "--languages", "de", "--count", "1"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /gating-invalid/);
  assert.equal(existsSync(out), false);
});

test("a version the content-list reader cannot name is a stop: no out directory", () => {
  const root = temp();
  const language = "de";
  const version = "ABC12345";
  const dir = path.join(root, "content", language);
  writeJson(path.join(dir, "manifest.json"), { version });
  writeJson(path.join(dir, `index.${version}.json`), contentIndex(language, version, [
    lesson("L0", "000a", 0),
    lesson("L1", "000b", 1),
  ]));
  for (const subunit of ["000a", "000b"]) {
    writeJson(path.join(dir, "chunks", version, `${subunit}.json`), { version, lessons: {} });
  }

  const out = path.join(root, "out");
  const result = cli(["--content", path.join(root, "content"), "--out", out, "--languages", "de", "--count", "2"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /course version/);
  assert.equal(existsSync(out), false);
  assert.equal(existsSync(`${out}.partial`), false);
});
