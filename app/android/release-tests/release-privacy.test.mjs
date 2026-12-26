import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const android = "http://schemas.android.com/apk/res/android";
const intermediates = new URL("../app/build/intermediates/merged_manifests/", import.meta.url);
const debugManifest = new URL("debug/processDebugManifest/AndroidManifest.xml", intermediates);
const releaseManifest = new URL("release/processReleaseManifest/AndroidManifest.xml", intermediates);
const bundle = new URL("../app/build/outputs/bundle/release/app-release.aab", import.meta.url);

function manifestValue(manifest, xpath) {
  return execFileSync("xmllint", ["--nonet", "--xpath", xpath, fileURLToPath(manifest)], { encoding: "utf8" }).trim();
}

function applicationAttribute(name) {
  return `string(/manifest/application/@*[local-name()='${name}' and namespace-uri()='${android}'])`;
}

test("merged release manifest preserves package ID and Android privacy settings", () => {
  const permissions = (manifest) => manifestValue(manifest,
    "/manifest/*[starts-with(local-name(), 'uses-permission') or local-name()='permission']")
    .split("\n").sort();
  assert.deepEqual(permissions(releaseManifest), permissions(debugManifest));
  assert.equal(manifestValue(releaseManifest, "string(/manifest/@package)"), "com.omalang.app");
  assert.equal(manifestValue(releaseManifest, applicationAttribute("allowBackup")), "false");
  assert.equal(manifestValue(releaseManifest, applicationAttribute("usesCleartextTraffic")), "false");
  assert.equal(manifestValue(releaseManifest, applicationAttribute("networkSecurityConfig")), "");
  assert.match(manifestValue(releaseManifest, applicationAttribute("debuggable")), /^(false)?$/);
});

test("packaged Capacitor bridge disables logging and cleartext", () => {
  const config = JSON.parse(execFileSync("unzip", ["-p", fileURLToPath(bundle),
    "base/assets/capacitor.config.json"], { encoding: "utf8" }));
  assert.equal(config.appId, "com.omalang.app");
  assert.equal(config.loggingBehavior, "none");
  assert.equal(config.server.cleartext, false);
});

test("packaged Android app delegates insets to its own listener and opts in to predictive Back", () => {
  const config = JSON.parse(execFileSync("unzip", ["-p", fileURLToPath(bundle),
    "base/assets/capacitor.config.json"], { encoding: "utf8" }));
  assert.equal(config.android.adjustMarginsForEdgeToEdge, "disable");
  for (const manifest of [debugManifest, releaseManifest]) {
    assert.equal(manifestValue(manifest, applicationAttribute("enableOnBackInvokedCallback")), "true");
  }
});

test("DeviceSpeech passes the offline-only synthesis flag", () => {
  const engine = readFileSync(new URL(
    "../app/src/main/java/com/omalang/app/AndroidDeviceSpeechEngine.java", import.meta.url), "utf8");
  assert.match(engine, /params\.putString\(TextToSpeech\.Engine\.KEY_FEATURE_NETWORK_SYNTHESIS, "false"\)/);
  assert.match(engine, /voice\.isNetworkConnectionRequired\(\)/);
});
