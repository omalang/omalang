import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javac") : "javac";
const sources = [
  "DeviceSpeechController", "DeviceSpeechDiscovery", "DeviceSpeechSession", "DeviceSpeechVoices", "DeviceSpeechWorker",
].map((name) => fileURLToPath(new URL(`../app/src/main/java/com/omalang/app/${name}.java`, import.meta.url)));
const probes = ["DeviceSpeechControllerProbe", "DeviceSpeechSessionProbe"]
  .map((name) => fileURLToPath(new URL(`./${name}.java`, import.meta.url)));
let classes;

before(() => {
  classes = mkdtempSync(join(tmpdir(), "android-speech-controller-"));
  execFileSync(javac, ["-d", classes, ...sources, ...probes]);
});

after(() => {
  if (classes) rmSync(classes, { recursive: true, force: true });
});

for (const [option, label] of [
  ["lookup", "the independent watchdog settles a speech request during a stalled lookup"],
  ["stop", "an explicit stalled stop and its speech request settle before the worker releases"],
  ["replace-stop", "a stalled replacement stop settles both speech calls and recovers after resume"],
  ["failed-stop", "resume recreates the engine after a failed stop"],
  ["late", "late completion and error callbacks cannot resettle or replace a new utterance"],
  ["busy", "new speech is rejected immediately while the worker is wedged"],
  ["rapid", "rapid repeated taps keep one utterance in flight and settle each request once"],
]) {
  test(label, () => {
    execFileSync(java, ["-cp", classes, "com.omalang.app.DeviceSpeechControllerProbe", option], { timeout: 10_000 });
  });
}

for (const [option, label] of [
  ["two-languages", "Finnish and Swedish discovery share one engine lookup during initialization"],
  ["swedish", "Finland Swedish discovery ranks sv-FI before sv-SE and generic sv"],
  ["early-init", "initial Finnish discovery completes before the deadline"],
  ["late-init", "late init caches a Finnish voice before one ready event"],
  ["late-lookup", "lookup that crosses the deadline still caches Finnish and emits ready once"],
  ["failed-init", "failed init settles held discovery empty and stays silent"],
  ["resume-init", "resume retries failed init, including synchronous failure during recreation"],
  ["destroy-reopen", "destroy settles and releases the old bridge while reopen waits for the one blocked worker"],
]) {
  test(label, () => {
    execFileSync(java, ["-cp", classes, "com.omalang.app.DeviceSpeechSessionProbe", option], { timeout: 10_000 });
  });
}
