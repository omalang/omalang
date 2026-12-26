import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { linuxBuildPaths, scanBinaryPaths, scanStagedDistPaths } from "./build-path-scan.mjs";

function fixture(t, buildEnv = {}) {
  const dist = mkdtempSync(path.join(os.tmpdir(), "desktop-scan-"));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  const file = "main.js";
  const user = os.userInfo().username;
  const env = {
    HOME: `/home/${user}`,
    CARGO_HOME: "/build/cargo",
    RUSTUP_HOME: "/build/rustup",
    CARGO_TARGET_DIR: "/build/target with spaces",
    TMP: "/build/tmp",
    TEMP: "/build/temp",
    ...buildEnv,
  };
  const workspace = "/build/workspace";
  const { markers, remaps, variables } = linuxBuildPaths(`${workspace}/app`, workspace, env);
  return {
    env,
    workspace,
    user,
    remaps,
    variables,
    binary: (contents) => scanBinaryPaths(Buffer.from(contents), markers),
    stage(contents) {
      writeFileSync(path.join(dist, file), contents);
      return scanStagedDistPaths(dist, [file], markers);
    },
  };
}

test("clean staged text and binary pass", (t) => {
  const { stage, binary } = fixture(t);
  assert.deepEqual(stage("export const id = 'clean';"), { files: 1, checked: 8, hits: [] });
  assert.deepEqual(binary("clean"), { checked: 8, hits: [] });
});

test("the binary rejects each exact build path", (t) => {
  const { env, workspace, binary } = fixture(t);
  assert.deepEqual(binary(`${workspace}/file`).hits, ["workspace"]);
  assert.deepEqual(binary(`${env.HOME}/file`).hits, ["HOME", "build user name"]);
  for (const label of ["CARGO_HOME", "RUSTUP_HOME", "CARGO_TARGET_DIR", "TMP", "TEMP"]) {
    assert.deepEqual(binary(`${env[label]}/file`).hits, [label]);
  }
});

test("the binary rejects the build user on its own", (t) => {
  const { user, binary } = fixture(t);
  assert.deepEqual(binary(user).hits, ["build user name"]);
});

test("drive paths are rejected only in staged text", (t) => {
  const { stage, binary } = fixture(t);
  const text = String.raw`const first = "D:/example/src.rs";
const second = "c:\\example\\src.rs";
const noTail = ["D:/", "D:\\", "D:\\\\"];
const singleDiv = 'D:/'; const ratio = count/total;
const doubleDiv = "D:/"; const half = 1/2;
const templateDiv = ` + "`D:/`; const q = count/total;" + String.raw`
const escapedDiv = 'D:\\'; const slash = 1/2;
const regexAfter = 'D:/'; const pattern = /abc/;
const unquotedRoot = D:/; const ratio2 = 1/2;`;
  assert.deepEqual(stage(text).hits, ["main.js:1 (drive path)", "main.js:2 (drive path)"]);
  const bytes = Buffer.from(`\0${text}`);
  assert.deepEqual(stage(bytes), { files: 0, checked: 8, hits: [] });
  assert.deepEqual(binary(bytes).hits, []);
});

test("the /home/ route key passes both scans", (t) => {
  const { stage, binary } = fixture(t);
  const text = 'export const route = "/home/";';
  assert.deepEqual(stage(text).hits, []);
  assert.deepEqual(binary(text).hits, []);
});

test("a planted home path in staged JS fails both scans", (t) => {
  const { env, stage, binary } = fixture(t);
  const text = `export const leaked = "${env.HOME}/x";`;
  assert.deepEqual(stage(text).hits, ["main.js:1 (HOME)", "main.js:1 (build user name)"]);
  assert.deepEqual(binary(text).hits, ["HOME", "build user name"]);
});

for (const drive of [
  "D:/[build]/project/main.js",
  String.raw`D:\(work)\x`,
  "D:/!work/x",
  "D:/🌲work/x",
  "D:/]work/x",
  "D:/'work/x",
  String.raw`D:\\\\work\\\\x`,
  "D:/]build.log",
  "D:/,build.log",
  "D:/'build.log",
]) {
  test(`staged text rejects ${drive}`, (t) => {
    const { stage, binary } = fixture(t);
    const text = `const path = "${drive}";`;
    assert.deepEqual(stage(text).hits, ["main.js:1 (drive path)"]);
    assert.deepEqual(binary(text).hits, []);
  });
}

test("staged text rejects punctuation-led Windows filenames across quote styles and unquoted text", (t) => {
  const { stage, binary } = fixture(t);
  const text = [
    `const a = 'D:/]build.log';`,
    "const b = `D:/,build.log`;",
    String.raw`const c = 'D:/\'work/x';`,
    "D:/]build.log",
    "D:/,build.log",
  ].join("\n");
  assert.deepEqual(stage(text).hits, [
    "main.js:1 (drive path)",
    "main.js:2 (drive path)",
    "main.js:3 (drive path)",
    "main.js:4 (drive path)",
    "main.js:5 (drive path)",
  ]);
  assert.deepEqual(binary(text).hits, []);
});

for (const encoding of ["LE", "BE"]) {
  test(`BOM-marked UTF-16${encoding} text is scanned`, (t) => {
    const { stage, binary } = fixture(t);
    const text = Buffer.from(`\uFEFF${String.raw`const path = "C:\Users\x";`}`, "utf16le");
    if (encoding === "BE") text.swap16();
    assert.deepEqual(stage(text).hits, ["main.js:1 (drive path)"]);
    assert.deepEqual(binary(text).hits, []);
  });
}

test("the distinct TMPDIR is resolved for the build child and scanned", (t) => {
  const { binary, remaps, variables } = fixture(t, { TMPDIR: "../custom-tmp" });
  assert.equal(variables.TMPDIR, "/build/workspace/custom-tmp");
  assert.deepEqual(binary(`${variables.TMPDIR}/file`).hits, ["workspace", "TMPDIR"]);
  assert.ok(remaps.some(([source]) => source === variables.TMPDIR));
  const distinct = fixture(t, { TMPDIR: "/build/custom-tmp" });
  assert.deepEqual(distinct.binary("/build/custom-tmp/file").hits, ["TMPDIR"]);
});

test("both paths of a symlinked target are scanned and remapped", { skip: process.platform !== "linux" }, (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "desktop-target-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const real = path.join(realpathSync(root), "target");
  const alias = path.join(root, "alias");
  mkdirSync(real);
  symlinkSync(real, alias, "dir");
  const { binary, remaps } = fixture(t, { CARGO_TARGET_DIR: alias });
  for (const source of [alias, real]) {
    assert.ok(binary(`${source}/file`).hits.includes("CARGO_TARGET_DIR"));
    assert.ok(remaps.some(([prefix]) => prefix === source));
  }
});

test("both paths of a nonexistent target under a symlinked parent are scanned and remapped", { skip: process.platform !== "linux" }, (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "desktop-target-parent-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const realParent = path.join(realpathSync(root), "real-parent");
  const aliasParent = path.join(root, "alias-parent");
  mkdirSync(realParent);
  symlinkSync(realParent, aliasParent, "dir");
  const configured = path.join(aliasParent, "nested", "fresh-target");
  const canonical = path.join(realParent, "nested", "fresh-target");
  const { binary, remaps } = fixture(t, { CARGO_TARGET_DIR: configured });
  for (const source of [configured, canonical]) {
    assert.ok(binary(`${source}/file`).hits.includes("CARGO_TARGET_DIR"));
    assert.ok(remaps.some(([prefix]) => prefix === source));
  }
});

for (const [label, HOME] of [["unset", undefined], ["empty", ""], ["root", "/"]]) {
  test(`HOME ${label} accepts the /home/ route`, { skip: process.platform !== "linux" }, (t) => {
    const { stage, binary, remaps, variables } = fixture(t, { HOME });
    assert.deepEqual(stage('const route = "/home/";').hits, []);
    assert.deepEqual(binary("/home/").hits, []);
    assert.equal(variables.HOME, HOME || os.userInfo().homedir);
    assert.ok(!remaps.some(([source]) => source === "/"));
  });
}

test("a required build directory cannot be the filesystem root", (t) => {
  const { env, workspace } = fixture(t);
  for (const label of ["CARGO_HOME", "RUSTUP_HOME", "CARGO_TARGET_DIR", "TMPDIR", "TMP", "TEMP"]) {
    assert.throws(() => linuxBuildPaths(workspace, workspace, { ...env, [label]: "/" }), /filesystem root/);
  }
  assert.throws(() => linuxBuildPaths(workspace, "/", env), /filesystem root/);
});
