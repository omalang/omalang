import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const android = fileURLToPath(new URL("../", import.meta.url));
const uploadVariables = [
  "OMALANG_UPLOAD_KEYSTORE",
  "OMALANG_UPLOAD_KEY_ALIAS",
  "OMALANG_UPLOAD_STORE_PASSWORD_FILE",
  "OMALANG_UPLOAD_KEY_PASSWORD_FILE",
];

const missingMessage = `Release signing requires ${uploadVariables.join(", ")}.`;
const pathMessage = "Release signing requires absolute file paths resolving outside the checkout.";
const unsignedEnv = { ...process.env };
for (const name of uploadVariables) delete unsignedEnv[name];
const partialEnv = { ...unsignedEnv, OMALANG_UPLOAD_KEY_ALIAS: "test-alias" };

function gradle(args, env, cacheFlag = "--no-configuration-cache") {
  const result = spawnSync("./gradlew", ["--offline", "--no-daemon", "--no-build-cache", cacheFlag, ...args],
    { cwd: android, env, encoding: "utf8" });
  assert.ifError(result.error);
  return { status: result.status, output: result.stdout + result.stderr };
}

function rejectsRelease({ status, output }, message) {
  assert.equal(status, 1, output);
  assert.ok(output.split(/\r?\n/).includes(`> ${message}`) || output.split(/\r?\n/).includes(message), output);
  assert.doesNotMatch(output, /^> Task /m, "Gradle must reject the task graph before running any tasks");
}

for (const [label, env] of [["absent", unsignedEnv], ["partial", partialEnv]]) {
  test(`release tasks reject ${label} signing inputs even when preReleaseBuild is excluded`, () => {
    for (const task of ["bundleRelease", "assembleRelease"]) {
      rejectsRelease(gradle([`:app:${task}`], env), missingMessage);
      rejectsRelease(gradle([task, "-x", "preReleaseBuild"], env), missingMessage);
    }
  });

  test(`unit tests and debug assemble with ${label} signing inputs`, () => {
    const { status, output } = gradle([":app:test", ":app:assembleDebug"], env);
    assert.equal(status, 0, output);
  });
}

test("direct release packaging and signing tasks require upload inputs", () => {
  for (const task of ["packageRelease", "buildReleasePreBundle", "signReleaseBundle"]) {
    rejectsRelease(gradle([`:app:${task}`, "-x", ":app:preReleaseBuild"], unsignedEnv), missingMessage);
  }
});

test("the release signing config writer is disabled", () => {
  for (const tasks of [[":app:signingConfigWriterRelease"], [":app:bundleRelease", ":app:signingConfigWriterRelease"]]) {
    rejectsRelease(gradle(tasks, unsignedEnv), "signingConfigWriterRelease is disabled.");
  }
});

test("release packaging rejects configuration caching", () => {
  rejectsRelease(gradle([":app:bundleRelease"], unsignedEnv, "--configuration-cache"),
    "Release packaging requires --no-configuration-cache.");
});

test("release password paths must resolve outside the checkout", (t) => {
  const fixtures = mkdtempSync(join(tmpdir(), "omalang-release-signing-"));
  t.after(() => rmSync(fixtures, { recursive: true }));
  const outsideFile = join(fixtures, "placeholder");
  writeFileSync(outsideFile, "fixture data\n");
  const insideFile = join(android, "RELEASE.md");
  const symlink = join(fixtures, "link-into-checkout");
  symlinkSync(insideFile, symlink);
  const checkoutLink = join(android, basename(fixtures));
  symlinkSync(outsideFile, checkoutLink);
  t.after(() => rmSync(checkoutLink));

  const env = {
    ...partialEnv,
    OMALANG_UPLOAD_KEYSTORE: outsideFile,
    OMALANG_UPLOAD_STORE_PASSWORD_FILE: outsideFile,
    OMALANG_UPLOAD_KEY_PASSWORD_FILE: outsideFile,
  };
  const invalidPaths = [
    ["OMALANG_UPLOAD_STORE_PASSWORD_FILE", insideFile],
    ["OMALANG_UPLOAD_KEY_PASSWORD_FILE", symlink],
    ["OMALANG_UPLOAD_STORE_PASSWORD_FILE", checkoutLink],
    ["OMALANG_UPLOAD_KEY_PASSWORD_FILE", "../release-signing-relative"],
  ];
  for (const [variable, path] of invalidPaths) {
    const result = gradle([":app:bundleRelease"], { ...env, [variable]: path });
    rejectsRelease(result, pathMessage);
    assert.ok(!result.output.includes(path) && !result.output.includes(env.OMALANG_UPLOAD_KEY_ALIAS),
      "Gradle diagnostics must omit the input path and alias");
  }
});
