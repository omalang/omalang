/*
 * The content-list reader, verifier and fetch planner on small synthetic trees.
 *
 *   node --test scripts/tauri/content-list.nodetest.mjs
 *
 * Every case builds its own content tree and list folder under the test temp
 * folder (POLKU_TEST_TMP, else the system's), computes every size and hash from
 * the bytes it writes, and removes the folders afterwards. The CLI cases spawn
 * this Node. Nothing is fetched and nothing outside the case folder is written.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CONTENT_LIST_SCHEMA,
  LANGUAGE_PATTERN,
  VERSION_PATTERN,
  isSafeListPath,
  planFetch,
  readContentList,
  validateContentList,
  verifyTree,
} from "./content-list.mjs";

const CLI = fileURLToPath(new URL("./content-list.mjs", import.meta.url));
const base = process.env.POLKU_TEST_TMP ?? os.tmpdir();
mkdirSync(base, { recursive: true });
const made = [];
test.after(() => {
  for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

function temp() {
  const folder = mkdtempSync(path.join(base, "content-list-"));
  made.push(folder);
  return folder;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function writeFiles(root, files) {
  for (const [relative, bytes] of Object.entries(files)) {
    const full = path.join(root, ...relative.split("/"));
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, bytes);
  }
}

function entry(root, relative) {
  const bytes = readFileSync(path.join(root, ...relative.split("/")));
  return { path: relative, size: bytes.length, sha256: sha256(bytes), pack: null, offset: null };
}

const VERSION = "abc12345";
const PATHS = [
  "fi/chunks/abc12345/000a.json",
  "fi/chunks/abc12345/000b.json",
  "fi/index.abc12345.json",
  "fi/manifest.json",
];
const FILES = {
  "fi/chunks/abc12345/000a.json": '{"a":1}\n',
  "fi/chunks/abc12345/000b.json": '{"b":2,"note":"second"}\n',
  "fi/index.abc12345.json": '{"version":"abc12345"}\n',
  "fi/manifest.json": '{"version":"abc12345"}\n',
};

function tree() {
  const root = temp();
  writeFiles(root, FILES);
  const list = {
    schema: CONTENT_LIST_SCHEMA,
    language: "fi",
    course_version: VERSION,
    files: PATHS.map((relative) => entry(root, relative)),
  };
  const bytes = list.files.reduce((total, file) => total + file.size, 0);
  return { root, list, bytes };
}

function writeList(folder, name, list) {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, name);
  writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`);
  return file;
}

function cli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 120_000 });
}

function changeOneByte(file) {
  const bytes = Buffer.from(readFileSync(file));
  bytes[0] = bytes[0] === 0x7b ? 0x5b : 0x7b;
  writeFileSync(file, bytes);
  return bytes;
}

function goodList() {
  return {
    schema: CONTENT_LIST_SCHEMA,
    language: "fi",
    course_version: "abc12345",
    files: [
      { path: "fi/chunks/abc12345/000a.json", size: 8, sha256: "a".repeat(64), pack: null, offset: null },
      { path: "fi/manifest.json", size: 21, sha256: "b".repeat(64), pack: null, offset: null },
    ],
  };
}

/** Runs one change against a copy of a correct list and returns its errors. */
function invalid(change) {
  const list = goodList();
  change(list);
  const result = validateContentList(list);
  assert.equal(result.ok, false, JSON.stringify(list));
  assert.ok(result.errors.length > 0);
  for (const error of result.errors) assert.equal(typeof error, "string");
  return result.errors;
}

const UNSAFE = [
  "",
  "fi",
  "fi/",
  "../x",
  "fi/../x",
  "fi/./x",
  "sv/x",
  "fi\\x",
  "/fi/x",
  "C:/fi/x",
  "fi//x",
  "fi/x\u0000y",
  `fi/${"a".repeat(510)}`,
];

// ---- the list shape ---------------------------------------------------------

test("a correct list validates and the path helper knows safe paths", () => {
  const list = goodList();
  const result = validateContentList(list);
  assert.equal(result.ok, true, result.errors?.join("; "));
  assert.deepEqual(result.list, list);
  assert.equal(CONTENT_LIST_SCHEMA, "omalang-content-list-v1");

  assert.equal(isSafeListPath("fi/manifest.json", "fi"), true);
  assert.equal(isSafeListPath("fi/a/b/c.json", "fi"), true);
  assert.equal(isSafeListPath(`fi/${"a".repeat(509)}`, "fi"), true, "512 characters is allowed");
  for (const bad of UNSAFE) assert.equal(isSafeListPath(bad, "fi"), false, JSON.stringify(bad));
});

test("the list keys, schema, language and version are strict", () => {
  assert.ok(invalid((list) => { list.schema = "omalang-content-list-v2"; }).some((error) => /schema/.test(error)));
  assert.ok(invalid((list) => { list.extra = true; }).some((error) => /unexpected key: extra/.test(error)));
  assert.ok(invalid((list) => { delete list.course_version; }).some((error) => /missing key: course_version/.test(error)));
  assert.ok(invalid((list) => { list.language = "FI"; }).some((error) => /language/.test(error)));
  for (const language of ["1fi", "-fi", "fi_x", "a".repeat(17)]) {
    assert.ok(invalid((list) => { list.language = language; }).some((error) => /language/.test(error)), language);
  }
  assert.ok(invalid((list) => { list.course_version = ""; }).some((error) => /course_version/.test(error)));
  assert.ok(invalid((list) => { list.course_version = "ABC"; }).some((error) => /course_version/.test(error)));
  assert.ok(invalid((list) => { list.course_version = "a".repeat(65); }).some((error) => /course_version/.test(error)));
  assert.ok(invalid((list) => { list.files = []; }).some((error) => /files/.test(error)));
  assert.ok(invalid((list) => { list.files = {}; }).some((error) => /files/.test(error)));

  for (const value of [null, [], "a list", 7]) {
    assert.equal(validateContentList(value).ok, false, JSON.stringify(value));
  }
});

test("the language and version rule is exported and shared with the box producer", () => {
  assert.ok(LANGUAGE_PATTERN instanceof RegExp);
  assert.ok(VERSION_PATTERN instanceof RegExp);
  for (const language of ["fi", "pt-br", "x", "a".repeat(16)]) {
    assert.equal(LANGUAGE_PATTERN.test(language), true, language);
  }
  for (const language of ["FI", "1fi", "-fi", "fi_x", "a".repeat(17)]) {
    assert.equal(LANGUAGE_PATTERN.test(language), false, language);
  }
  assert.equal(VERSION_PATTERN.test("abc12345"), true);
  assert.equal(VERSION_PATTERN.test("a".repeat(64)), true);
  assert.equal(VERSION_PATTERN.test("ABC12345"), false);
  assert.equal(VERSION_PATTERN.test("a".repeat(65)), false);

  const file = (relative) => ({ path: relative, size: 1, sha256: "a".repeat(64), pack: null, offset: null });
  const hyphen = validateContentList({
    schema: CONTENT_LIST_SCHEMA,
    language: "pt-br",
    course_version: "abc12345",
    files: [file("pt-br/x.json")],
  });
  assert.equal(hyphen.ok, true, hyphen.errors?.join("; "));

  const short = validateContentList({
    schema: CONTENT_LIST_SCHEMA,
    language: "x",
    course_version: "abc12345",
    files: [file("x/y.json")],
  });
  assert.equal(short.ok, true, short.errors?.join("; "));
});

test("every file entry is strict", () => {
  assert.ok(invalid((list) => { list.files[0].size = -1; }).some((error) => /size/.test(error)));
  assert.ok(invalid((list) => { list.files[0].size = 1.5; }).some((error) => /size/.test(error)));
  assert.ok(invalid((list) => { list.files[0].size = "8"; }).some((error) => /size/.test(error)));
  assert.ok(invalid((list) => { list.files[0].sha256 = list.files[0].sha256.toUpperCase(); }).some((error) => /sha256/.test(error)));
  assert.ok(invalid((list) => { list.files[0].sha256 = "a".repeat(63); }).some((error) => /sha256/.test(error)));
  assert.ok(invalid((list) => { list.files[0].sha256 = "g".repeat(64); }).some((error) => /sha256/.test(error)));
  assert.ok(invalid((list) => { list.files[0].pack = "chunk"; }).some((error) => /pack/.test(error)));
  assert.ok(invalid((list) => { list.files[0].offset = 0; }).some((error) => /offset/.test(error)));
  assert.ok(invalid((list) => { list.files[1].extra = 1; }).some((error) => /unexpected key: extra/.test(error)));
  assert.ok(invalid((list) => { delete list.files[1].offset; }).some((error) => /missing key: offset/.test(error)));
  assert.ok(invalid((list) => { list.files[0] = null; }).some((error) => /plain object/.test(error)));
});

test("unsafe paths are refused in a list, not only by the path helper", () => {
  for (const bad of UNSAFE) {
    const list = goodList();
    list.files = [{ ...goodList().files[0], path: bad }];
    const result = validateContentList(list);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.ok(result.errors.some((error) => error.includes(".path")), `${JSON.stringify(bad)}: ${result.errors.join("; ")}`);
  }
});

test("paths must be strictly ascending and unique", () => {
  assert.ok(invalid((list) => { [list.files[0], list.files[1]] = [list.files[1], list.files[0]]; })
    .some((error) => /ascending/.test(error)));
  assert.ok(invalid((list) => { list.files[1] = { ...list.files[0] }; })
    .some((error) => /duplicate/.test(error)));
});

test("two spellings of one path are a case alias and an overlap", () => {
  const root = temp();
  writeFiles(root, { "fi/Data.json": '{"data":1}\n' });
  const bytes = readFileSync(path.join(root, "fi", "Data.json"));
  const listed = (relative) => ({ path: relative, size: bytes.length, sha256: sha256(bytes), pack: null, offset: null });

  const both = validateContentList({
    schema: CONTENT_LIST_SCHEMA,
    language: "fi",
    course_version: "11112222",
    files: [listed("fi/Data.json"), listed("fi/data.json")],
  });
  assert.equal(both.ok, false);
  assert.ok(both.errors.some((error) => /case alias/.test(error)), both.errors.join("; "));

  const upper = {
    schema: CONTENT_LIST_SCHEMA,
    language: "fi",
    course_version: "11112222",
    files: [listed("fi/Data.json")],
  };
  const lower = {
    schema: CONTENT_LIST_SCHEMA,
    language: "fi",
    course_version: "22223333",
    files: [listed("fi/data.json")],
  };
  const upperResult = validateContentList(upper);
  assert.equal(upperResult.ok, true, upperResult.errors?.join("; "));
  const lowerResult = validateContentList(lower);
  assert.equal(lowerResult.ok, true, lowerResult.errors?.join("; "));
  const result = verifyTree({ root, lists: [upper, lower] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.overlap, ["fi/Data.json", "fi/data.json"]);
});

test("validation collects every error instead of stopping at the first", () => {
  const list = goodList();
  list.schema = "wrong";
  list.files[0].size = -1;
  list.files[1].pack = 7;
  const result = validateContentList(list);
  assert.equal(result.ok, false);
  assert.ok(result.errors.length >= 3, result.errors.join("; "));
});

test("readContentList names the file and every error, JSON failures included", () => {
  const folder = temp();
  const list = goodList();
  list.schema = "nope";
  list.files[0].size = -1;
  const bad = writeList(folder, "fi.bad.json", list);
  assert.throws(
    () => readContentList(bad),
    (error) => error instanceof Error && error.message.includes(bad) && /schema/.test(error.message) && /size/.test(error.message)
  );

  const broken = path.join(folder, "broken.json");
  writeFileSync(broken, "{");
  assert.throws(
    () => readContentList(broken),
    (error) => error instanceof Error && error.message.includes(broken) && /JSON/.test(error.message)
  );

  const good = writeList(folder, "fi.ok.json", goodList());
  assert.deepEqual(readContentList(good), goodList());
});

// ---- the tree check ---------------------------------------------------------

test("an exact tree verifies with the lists' totals", () => {
  const { root, list, bytes } = tree();
  const result = verifyTree({ root, lists: [list] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.files, list.files.length);
  assert.equal(result.bytes, bytes);
  for (const key of ["missing", "sizeMismatch", "hashMismatch", "extra", "notRegular", "overlap"]) {
    assert.deepEqual(result[key], [], key);
  }
});

test("a missing listed file is reported, not skipped", () => {
  const { root, list } = tree();
  const gone = list.files[1].path;
  rmSync(path.join(root, ...gone.split("/")));
  const result = verifyTree({ root, lists: [list] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, [gone]);
  assert.deepEqual(result.sizeMismatch, []);
  assert.deepEqual(result.hashMismatch, []);
  assert.deepEqual(result.extra, []);
});

test("a file of the wrong size is a size mismatch", () => {
  const { root, list } = tree();
  const target = list.files[0].path;
  const full = path.join(root, ...target.split("/"));
  writeFileSync(full, Buffer.concat([readFileSync(full), Buffer.from("x")]));
  const result = verifyTree({ root, lists: [list] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.sizeMismatch, [target]);
  assert.deepEqual(result.hashMismatch, []);
  assert.deepEqual(result.missing, []);
});

test("a file of the right size with other bytes is a hash mismatch", () => {
  const { root, list } = tree();
  const target = list.files[0].path;
  const full = path.join(root, ...target.split("/"));
  const before = readFileSync(full).length;
  assert.equal(changeOneByte(full).length, before);
  const result = verifyTree({ root, lists: [list] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.hashMismatch, [target]);
  assert.deepEqual(result.sizeMismatch, []);
});

test("a file under the content folder that no list names is extra", () => {
  const { root, list } = tree();
  writeFileSync(path.join(root, "fi", "stray.json"), "{}\n");
  const result = verifyTree({ root, lists: [list] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.extra, ["fi/stray.json"]);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.hashMismatch, []);
});

test("a path named by two lists is an overlap", () => {
  const { root, list, bytes } = tree();
  const second = { ...list, files: [list.files[1]] };
  const result = verifyTree({ root, lists: [list, second] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.overlap, [list.files[1].path]);
  assert.equal(result.files, list.files.length + 1);
  assert.equal(result.bytes, bytes + list.files[1].size);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.hashMismatch, []);
  assert.deepEqual(result.extra, []);
});

test("a symlink under the content folder is not a regular file", (t) => {
  const { root, list } = tree();
  const link = path.join(root, "fi", "link.json");
  try {
    symlinkSync(path.join(root, "fi", "manifest.json"), link, "file");
  } catch {
    t.skip("cannot create a file symlink here");
    return;
  }
  const result = verifyTree({ root, lists: [list] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.notRegular, ["fi/link.json"]);
  assert.deepEqual(result.extra, []);
});

test("an intermediate junction is notRegular and the planner fetches through it", (t) => {
  const { root, list } = tree();
  const outside = temp();
  writeFiles(outside, { "x.json": '{"outside":1}\n' });
  try {
    symlinkSync(outside, path.join(root, "fi", "sub"), "junction");
  } catch {
    t.skip("cannot create a junction here");
    return;
  }
  const withSub = { ...list, files: [...list.files, entry(root, "fi/sub/x.json")] };

  const result = verifyTree({ root, lists: [withSub] });
  assert.equal(result.ok, false);
  assert.ok(result.notRegular.includes("fi/sub"), JSON.stringify(result.notRegular));
  assert.ok(result.notRegular.includes("fi/sub/x.json"), JSON.stringify(result.notRegular));
  for (const key of ["missing", "hashMismatch", "extra"]) {
    assert.equal(result[key].includes("fi/sub/x.json"), false, `${key}: ${JSON.stringify(result[key])}`);
  }

  const folder = temp();
  const file = writeList(folder, "fi.abc12345.json", withSub);
  const plan = cli(["plan", "--root", root, "--list", file]);
  assert.equal(plan.status, 0, plan.stderr || plan.stdout);
  const parsed = JSON.parse(plan.stdout);
  assert.deepEqual(parsed.fetch.map((item) => item.path), ["fi/sub/x.json"]);
  assert.equal(parsed.keep, withSub.files.length - 1);

  try {
    unlinkSync(path.join(root, "fi", "sub"));
  } catch {
    rmdirSync(path.join(root, "fi", "sub"));
  }
});

test("a symlink at a listed path is notRegular, not a size or hash mismatch", (t) => {
  const { root, list } = tree();
  const link = path.join(root, "fi", "link.json");
  try {
    symlinkSync(path.join(root, "fi", "manifest.json"), link, "file");
  } catch {
    t.skip("cannot create a file symlink here");
    return;
  }
  const target = entry(root, "fi/manifest.json");
  const files = [...list.files];
  files.splice(3, 0, { ...target, path: "fi/link.json" });
  const withLink = { ...list, files };

  const result = verifyTree({ root, lists: [withLink] });
  assert.equal(result.ok, false);
  assert.ok(result.notRegular.includes("fi/link.json"), JSON.stringify(result.notRegular));
  assert.equal(result.hashMismatch.includes("fi/link.json"), false, JSON.stringify(result.hashMismatch));
  assert.equal(result.sizeMismatch.includes("fi/link.json"), false, JSON.stringify(result.sizeMismatch));
});

test("a file over the hash chunk verifies, changes and is kept by the planner", () => {
  const root = temp();
  const size = 1024 * 1024 + 17;
  writeFiles(root, { "fi/big.json": Buffer.alloc(size, 0x61) });
  const list = {
    schema: CONTENT_LIST_SCHEMA,
    language: "fi",
    course_version: "abc12345",
    files: [entry(root, "fi/big.json")],
  };

  const exact = verifyTree({ root, lists: [list] });
  assert.equal(exact.ok, true, JSON.stringify(exact));

  const folder = temp();
  const file = writeList(folder, "fi.abc12345.json", list);
  const plan = cli(["plan", "--root", root, "--list", file]);
  assert.equal(plan.status, 0, plan.stderr || plan.stdout);
  assert.deepEqual(JSON.parse(plan.stdout), {
    language: "fi",
    course_version: "abc12345",
    fetch: [],
    keep: 1,
    fetchBytes: 0,
  });

  const full = path.join(root, "fi", "big.json");
  const changed = Buffer.from(readFileSync(full));
  assert.equal(changed.length, size);
  changed[changed.length - 1] = changed[changed.length - 1] === 0x62 ? 0x63 : 0x62;
  writeFileSync(full, changed);
  const broken = verifyTree({ root, lists: [list] });
  assert.equal(broken.ok, false);
  assert.deepEqual(broken.hashMismatch, ["fi/big.json"]);
  assert.deepEqual(broken.sizeMismatch, []);
});

// ---- the fetch plan ---------------------------------------------------------

test("the planner fetches absent and damaged files in list order and keeps matches", () => {
  const { list } = tree();
  const onDisk = new Map([
    [list.files[0].path, null],
    [list.files[1].path, { size: list.files[1].size, sha256: "0".repeat(64) }],
    [list.files[2].path, { size: list.files[2].size + 1, sha256: list.files[2].sha256 }],
    [list.files[3].path, { size: list.files[3].size, sha256: list.files[3].sha256 }],
  ]);
  const asked = [];
  const plan = planFetch({
    list,
    present: (relative) => {
      asked.push(relative);
      return onDisk.get(relative) ?? null;
    },
  });
  assert.deepEqual(asked, list.files.map((file) => file.path));
  assert.deepEqual(
    plan.fetch,
    [list.files[0], list.files[1], list.files[2]].map(({ path: relative, size, sha256 }) => ({ path: relative, size, sha256 }))
  );
  assert.equal(plan.keep, 1);
  assert.equal(plan.fetchBytes, list.files[0].size + list.files[1].size + list.files[2].size);
});

test("a planner with every file present and matching keeps everything", () => {
  const { list } = tree();
  const plan = planFetch({
    list,
    present: (relative) => {
      const file = list.files.find((entry) => entry.path === relative);
      return file ? { size: file.size, sha256: file.sha256 } : null;
    },
  });
  assert.deepEqual(plan, { fetch: [], keep: list.files.length, fetchBytes: 0 });
});

// ---- the CLI -----------------------------------------------------------------

test("check prints the language, version, file count and bytes", () => {
  const { list, bytes } = tree();
  const folder = temp();
  const file = writeList(folder, "fi.abc12345.json", list);
  const result = cli(["check", "--list", file]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stdout, `OK fi ${VERSION} ${list.files.length} files ${bytes} bytes\n`);
  assert.equal(result.stderr, "");
});

test("check exits 1 and names every error in a bad list", () => {
  const folder = temp();
  const list = goodList();
  list.schema = "nope";
  list.files[0].size = -1;
  const file = writeList(folder, "bad.json", list);
  const result = cli(["check", "--list", file]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(file));
  assert.match(result.stderr, /schema/);
  assert.match(result.stderr, /size/);
});

test("verify exits 0 on the exact tree and 1 after one byte changes", () => {
  const { root, list, bytes } = tree();
  const folder = temp();
  writeList(folder, "fi.abc12345.json", list);

  const exact = cli(["verify", "--root", root, "--lists", folder]);
  assert.equal(exact.status, 0, exact.stderr || exact.stdout);
  assert.equal(exact.stdout, `OK ${list.files.length} files ${bytes} bytes\n`);

  const target = path.join(root, ...list.files[0].path.split("/"));
  const before = readFileSync(target).length;
  assert.equal(changeOneByte(target).length, before);

  const broken = cli(["verify", "--root", root, "--lists", folder]);
  assert.equal(broken.status, 1, broken.stderr || broken.stdout);
  assert.match(broken.stdout, /^FAIL\n/);
  assert.match(broken.stdout, /hashMismatch \(1\):/);
  assert.ok(broken.stdout.includes(list.files[0].path));
});

test("verify needs at least one list in its folder", () => {
  const { root } = tree();
  const folder = temp();
  const result = cli(["verify", "--root", root, "--lists", folder]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no \*\.json list/);
});

test("plan prints the expected fetch list, keep count and fetchBytes", () => {
  const { root, list } = tree();
  const folder = temp();
  const file = writeList(folder, "fi.abc12345.json", list);
  rmSync(path.join(root, ...list.files[0].path.split("/")));
  changeOneByte(path.join(root, ...list.files[2].path.split("/")));

  const result = cli(["plan", "--root", root, "--list", file]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout), {
    language: "fi",
    course_version: VERSION,
    fetch: [list.files[0], list.files[2]].map(({ path: relative, size, sha256 }) => ({ path: relative, size, sha256 })),
    keep: 2,
    fetchBytes: list.files[0].size + list.files[2].size,
  });
  assert.ok(result.stdout.endsWith("\n"));
  assert.ok(!result.stdout.includes("\r\n"));
});

test("an unknown, missing or misplaced argument exits 1", () => {
  const { list } = tree();
  const folder = temp();
  const file = writeList(folder, "fi.abc12345.json", list);

  const unknown = cli(["check", "--list", file, "--nope"]);
  assert.equal(unknown.status, 1);
  assert.equal(unknown.stdout, "");
  assert.match(unknown.stderr, /unknown option/);

  const missing = cli(["verify", "--root", folder]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing --lists/);

  const none = cli([]);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /missing command/);

  const command = cli(["frobnicate"]);
  assert.equal(command.status, 1);
  assert.match(command.stderr, /unknown command/);

  const twice = cli(["check", "--list", file, "--list", file]);
  assert.equal(twice.status, 1);
  assert.match(twice.stderr, /given twice/);
});
