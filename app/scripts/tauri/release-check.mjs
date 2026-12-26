/*
 * One start of a RELEASE build of the desktop shell, checked from outside.
 *
 *   node scripts/tauri/release-check.mjs --exe <release .exe> --title <window title>
 *        --identifier <app identifier> --evidence <new folder>
 *        [--proof-exe <a proof build, as the control for the marker check>]
 *        [--seconds 25]
 *        [--profile-root <folder>]
 *
 * With --profile-root the app runs with USERPROFILE set to that folder.
 * Windows builds the app-data folders from USERPROFILE, so the app then makes
 * its data folder, and the webview keeps its data, under
 * <folder>\AppData\Local\<identifier>: the default layout, exercised, and the
 * user's real profile is not touched at all (which the check then also
 * verifies). Without it, the older way below applies.
 *
 * A release build holds no proof code, so nothing inside it reports. This
 * script checks what can be seen from outside:
 *   - the program file holds none of the proof code's markers (and the proof
 *     build, when named, holds all of them: the check can tell the two apart);
 *   - the app starts, opens one window with the product's title and stays up;
 *   - the connection watch ran from before the app's start to its end, with
 *     no failed look and no gap (watch-result.mjs); only then:
 *   - the webview's processes ran under the app, and no process of the app
 *     but the WebView2 runtime's own browser process opened a connection to
 *     another machine;
 *   - the stored data is under the app's own origin;
 *   - the app makes its data folder under the product's identifier.
 * The window is moved outside every display as soon as it appears, and no
 * picture of a window or screen is taken. The webview's stored data is sent
 * into the evidence folder (WEBVIEW2_USER_DATA_FOLDER), and the empty folder
 * the app makes at %LOCALAPPDATA%\<identifier> is removed again when this run
 * made it, so the run leaves nothing in the user's profile. Storing the
 * webview's data in that default folder is therefore not exercised here.
 * At the end only this run's own process tree is ended, by PID.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { endTree, option, sha256File } from "./run-tools.mjs";
import { readJsonLines, readWatch, startWatcher } from "./watch-result.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// Text that only the proof feature puts into a program.
const PROOF_MARKERS = ["POLKU_PROOF_DIR", "/__proof/", "probe-done", "driver-navigate"];
const OWN_ORIGIN_FOLDER = "https_polku.localhost_0";

function markersIn(file) {
  const text = readFileSync(file).toString("latin1");
  return PROOF_MARKERS.filter((marker) => text.includes(marker));
}

function findNamed(root, part, depth = 6) {
  const found = [];
  if (depth < 0 || !existsSync(root)) return found;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.includes(part)) found.push(path.join(root, entry.name).replaceAll("\\", "/"));
    else if (entry.isDirectory()) found.push(...findNamed(path.join(root, entry.name), part, depth - 1));
  }
  return found;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What a folder looks like from outside: enough to see that a run did not touch it. Nothing in it is opened. */
function fingerprint(folder) {
  if (!existsSync(folder)) return "absent";
  const entries = readdirSync(folder, { withFileTypes: true }).map((entry) => `${entry.name}:${statSync(path.join(folder, entry.name)).mtimeMs}`);
  return `${statSync(folder).mtimeMs}|${entries.sort().join(",")}`;
}

async function main() {
  if (process.platform !== "win32") throw new Error("this check is written for Windows");
  const exe = path.resolve(option("exe"));
  const title = option("title");
  const identifier = option("identifier");
  const evidence = path.resolve(option("evidence"));
  const proofExe = option("proof-exe", "");
  const seconds = Number(option("seconds", "25"));
  if (!existsSync(exe)) throw new Error(`--exe not found: ${exe}`);
  if (existsSync(evidence)) throw new Error(`${evidence} exists; each run gets a new evidence folder`);
  for (const name of ["tmp", "appdata", "localappdata", "profile"]) mkdirSync(path.join(evidence, name), { recursive: true });
  const profileRoot = option("profile-root", "") ? path.resolve(option("profile-root")) : null;
  if (profileRoot) {
    // The folders Windows expects in a profile, so every lookup has an answer.
    for (const name of ["AppData/Local", "AppData/Roaming/Microsoft/Windows/Start Menu/Programs", "Desktop"]) mkdirSync(path.join(profileRoot, name), { recursive: true });
  }
  // Where the webview's data is looked for afterwards.
  const profile = profileRoot ? path.join(profileRoot, "AppData", "Local", identifier) : path.join(evidence, "profile");
  // The user's real folder, whatever LOCALAPPDATA says in this shell.
  const realData = path.join(os.homedir(), "AppData", "Local", identifier);
  // The folder the app is expected to make: in the named profile, or the real one.
  const defaultData = profileRoot ? path.join(profileRoot, "AppData", "Local", identifier) : realData;
  const defaultDataBefore = existsSync(defaultData);
  const proofDataBefore = existsSync(`${defaultData}.proof`);
  const realBefore = fingerprint(realData);

  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: ok === true, detail });

  const found = markersIn(exe);
  add("program: no proof marker in the release program", found.length === 0, { markers: PROOF_MARKERS, found });
  if (proofExe) {
    const control = markersIn(path.resolve(proofExe));
    add("control: the proof build holds every marker", control.length === PROOF_MARKERS.length, { proofExe: path.resolve(proofExe).replaceAll("\\", "/"), found: control });
  }

  // The helpers (watch, window) keep the real profile; only the app gets the named one.
  const env = {
    ...process.env,
    TMP: path.join(evidence, "tmp"),
    TEMP: path.join(evidence, "tmp"),
    APPDATA: path.join(evidence, "appdata"),
    LOCALAPPDATA: path.join(evidence, "localappdata"),
  };
  for (const name of Object.keys(env)) if (name.startsWith("POLKU_PROOF_") || name === "POLKU_CONTENT_DIR" || name === "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS" || name === "WEBVIEW2_USER_DATA_FOLDER") delete env[name];
  const appEnv = profileRoot
    ? { ...env, USERPROFILE: profileRoot, APPDATA: path.join(profileRoot, "AppData", "Roaming"), LOCALAPPDATA: path.join(profileRoot, "AppData", "Local") }
    : {
        ...env,
        // The app asks Windows, not the variables above, for its data folder
        // (%LOCALAPPDATA%\<identifier>). This variable is the webview's own way
        // to send its stored data elsewhere; without it the check would leave
        // a profile in the user's real folder.
        WEBVIEW2_USER_DATA_FOLDER: profile,
      };

  // The watch first: without a working watch there is no run.
  const watch = await startWatcher(evidence, env);
  const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const started = Date.now();
  const app = spawn(exe, [], { env: appEnv, cwd: evidence, stdio: "ignore" });
  watch.attach(app.pid);
  let exited = null;
  app.on("close", (code) => {
    exited = code;
  });
  const run = { exe: exe.replaceAll("\\", "/"), exeSha256: sha256File(exe), title, identifier, seconds, profileRoot: profileRoot ? profileRoot.replaceAll("\\", "/") : null, pid: app.pid, startMs: started, startUtc: new Date(started).toISOString() };
  writeFileSync(path.join(evidence, "run.json"), `${JSON.stringify(run, null, 1)}\n`);
  console.log(`release-check: app started, PID ${app.pid}, evidence ${evidence}`);
  const away = spawn(powershell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "window-away.ps1"), "-RootPid", String(app.pid), "-Out", path.join(evidence, "window.json")], { env, stdio: "ignore" });
  const awayExit = new Promise((resolve) => away.on("close", resolve));

  await sleep(seconds * 1000);
  const alive = exited === null;
  endTree(app.pid);
  const ended = Date.now();
  const watchExit = await watch.done();
  const awayCode = await Promise.race([awayExit, sleep(5000).then(() => undefined)]);
  if (awayCode === undefined) endTree(away.pid);

  const windowFile = readJsonLines(path.join(evidence, "window.json"));
  const window = windowFile.lines[0] ?? { found: false };
  const watched = readWatch(evidence, { rootPid: app.pid, appStartMs: started, appEndMs: ended, watchExit });
  const webview = watched.processes.filter((p) => /msedgewebview2/i.test(p.name ?? ""));
  const originFolders = findNamed(profile, OWN_ORIGIN_FOLDER);

  add(`start: the app was still running after ${seconds} s`, alive, { exitedWith: exited });
  add("window: the helper reported, and found one main window with the product's title", awayCode === 0 && !windowFile.missing && windowFile.unreadable === 0 && window.found === true && window.title === title, { helperExit: awayCode ?? null, window });
  add("window: moved outside every display", window.found === true && window.moved === true && window.left <= -20000, { left: window.left, top: window.top, afterMs: window.afterMs });
  add("watch: the connection watch ran from the app's start to its end, without a failed look or a gap", watched.ok, { problems: watched.problems, ...watched.facts });
  add("webview: its processes ran under the app", watched.ok && webview.length >= 3, { count: webview.length });
  // An empty list only counts when the watch above is valid.
  add("network: no process of the app but the WebView2 runtime's own browser process opened a connection to another machine", watched.ok && watched.engineTcp.length === 0, { watchValid: watched.ok, connections: watched.engineTcp });
  add("data: stored under the app's own origin, in the folder this run named", originFolders.length > 0, originFolders.slice(0, 4));
  // The app makes its (empty) data folder, named by its identifier, even when
  // the webview's data goes elsewhere: that folder name is the identifier as
  // the running program has it. (The program file is no place to look: a
  // short identifier is not stored there as one piece of text.) A folder this
  // run made is removed again, and only if it is still empty.
  const defaultDataAfter = existsSync(defaultData);
  const proofData = `${defaultData}.proof`;
  let removed = false;
  let leftBehind = false;
  if (!profileRoot && defaultDataAfter && !defaultDataBefore) {
    try {
      rmdirSync(defaultData);
      removed = true;
    } catch {
      leftBehind = true;
    }
  }
  add("identifier: the app made its data folder under the product's identifier, not a proof one", defaultDataAfter && existsSync(proofData) === proofDataBefore, { folder: defaultData.replaceAll("\\", "/"), existedBefore: defaultDataBefore });
  if (profileRoot) {
    // The user's real folder must look exactly as before: this run had no business there.
    const realAfter = fingerprint(realData);
    add("data: the user's real data folder was not touched", realAfter === realBefore, { folder: realData.replaceAll("\\", "/"), before: realBefore === "absent" ? "absent" : "present", after: realAfter === "absent" ? "absent" : "present", same: realAfter === realBefore });
  } else add("data: the run left nothing in the user's own data folder", !leftBehind, { madeByThisRun: defaultDataAfter && !defaultDataBefore, emptyAndRemoved: removed });

  const failed = checks.filter((check) => !check.ok);
  const runtimeTcp = watched.runtimeTcp;
  Object.assign(run, { endMs: ended, endUtc: new Date(ended).toISOString(), alive, watchExit, processes: watched.processes.length, runtimeTcp });
  writeFileSync(path.join(evidence, "run.json"), `${JSON.stringify(run, null, 1)}\n`);
  writeFileSync(path.join(evidence, "release-check.json"), `${JSON.stringify({ verdict: failed.length ? "FAIL" : "PASS", passed: checks.length - failed.length, of: checks.length, runtimeTcp, checks }, null, 1)}\n`);
  for (const check of checks) console.log(`  ${check.ok ? "ok  " : "FAIL"} ${check.name}`);
  for (const problem of watched.problems) console.log(`       watch: ${problem}`);
  if (runtimeTcp.length) console.log(`  NOTE connections of the WebView2 runtime's own browser process: ${runtimeTcp.map((c) => `${c.remote}:${c.port}`).join(", ")}`);
  console.log(`release-check: ${failed.length ? "FAIL" : "PASS"} ${checks.length - failed.length} of ${checks.length}`);
  if (failed.length) process.exit(1);
}

main().catch((error) => {
  console.error(`release-check: ${error.message}`);
  process.exit(1);
});
