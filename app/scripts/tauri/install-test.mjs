/*
 * The install test of the unsigned installers, on the machine it runs on.
 *
 *   node scripts/tauri/install-test.mjs --evidence <new folder> --root <folder for the installs>
 *        --setup-ykipolku <setup.exe> --program-ykipolku <the program that was packed> --content-ykipolku <content folder that was packed>
 *        --setup-omalang  <setup.exe> --program-omalang  <…>                           --content-omalang  <…>
 *
 * Steps: each app alone (install, check, start once, uninstall), then both
 * side by side, then a check that nothing is left.
 *
 * What an install writes, and this test removes again:
 *   - files in <root>\<Product> (the installer's /D= switch names the folder);
 *   - registry, current user only: HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\<Product>
 *     and HKCU\Software\<Publisher>\<Product>. The silent uninstaller removes
 *     the first and leaves the second by design; the test deletes it, and
 *     only when it holds nothing but this install.
 * What it must not do, and checks:
 *   - no shortcut (the installer's /NS switch);
 *   - nothing in the user's real profile: installer, app and uninstaller run
 *     with USERPROFILE set to a folder inside the evidence folder, so every
 *     profile folder Windows hands out is there. The registry is not affected
 *     by that; the keys above are the real ones;
 *   - nothing in the user's own app data (AppData\Local\<identifier>): it must
 *     look the same before and after;
 *   - no process is ended by name: only the app this test started, by PID
 *     (release-check.mjs does that).
 * It stops before anything is installed when WebView2 is missing, when one of
 * the two apps is running, or when a key or folder it would write exists.
 * When a step fails it still removes what this run installed.
 * No picture of a window or screen is taken; the app's window is moved
 * outside every display.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { option, sha256File } from "./run-tools.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SYSTEM = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const REG = path.join(SYSTEM, "reg.exe");
const POWERSHELL = path.join(SYSTEM, "WindowsPowerShell", "v1.0", "powershell.exe");
const WEBVIEW2 = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
const UNINSTALL = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
const VERSION = "0.1.0";

const PRODUCTS = [
  { key: "ykipolku", name: "YKIPolku", publisher: "YKIPolku", identifier: "com.ykipolku.app", binary: "ykipolku.exe" },
  { key: "omalang", name: "Omalang", publisher: "Omalang", identifier: "com.omalang.app", binary: "omalang.exe" },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const win = (file) => path.resolve(file).replaceAll("/", "\\");
const slash = (file) => file.replaceAll("\\", "/");

function filesBelow(folder, prefix = "") {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...filesBelow(path.join(folder, entry.name), relative));
    else found.push(relative);
  }
  return found.sort();
}

function reg(...args) {
  const run = spawnSync(REG, args, { encoding: "utf8" });
  return { ok: run.status === 0, out: run.stdout ?? "" };
}
const keyExists = (key) => reg("query", key).ok;
/** The names of a key's direct subkeys. */
function subkeys(key) {
  const run = reg("query", key);
  if (!run.ok) return null;
  const prefix = `${key.replace(/^HKCU/i, "HKEY_CURRENT_USER").replace(/^HKLM/i, "HKEY_LOCAL_MACHINE")}\\`.toLowerCase();
  return run.out.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.toLowerCase().startsWith(prefix)).map((line) => line.slice(prefix.length)).sort();
}
function value(key, name) {
  const run = name === "" ? reg("query", key, "/ve") : reg("query", key, "/v", name);
  if (!run.ok) return null;
  const line = run.out.split(/\r?\n/).find((text) => /\sREG_[A-Z_]+\s/.test(text));
  return line ? line.split(/\sREG_[A-Z_]+\s+/)[1]?.trim() ?? "" : null;
}

function powershell(command) {
  const run = spawnSync(POWERSHELL, ["-NoProfile", "-Command", command], { encoding: "utf8" });
  return { ok: run.status === 0, out: (run.stdout ?? "").trim() };
}
/** Processes with this image name: [{ id, path }]. Looks only; ends nothing. */
function processesNamed(binary) {
  const name = binary.replace(/\.exe$/i, "");
  const run = powershell(`Get-Process -Name '${name}' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id)|$($_.Path)" }`);
  return run.out.split(/\r?\n/).filter(Boolean).map((line) => ({ id: Number(line.split("|")[0]), path: line.split("|").slice(1).join("|") }));
}
/** What a folder looks like from outside; nothing in it is opened. */
function fingerprint(folder) {
  if (!existsSync(folder)) return "absent";
  const entries = readdirSync(folder, { withFileTypes: true }).map((entry) => `${entry.name}:${statSync(path.join(folder, entry.name)).mtimeMs}`);
  return `${statSync(folder).mtimeMs}|${entries.sort().join(",")}`;
}

async function main() {
  if (process.platform !== "win32") throw new Error("this test is written for Windows");
  const evidence = path.resolve(option("evidence"));
  const root = path.resolve(option("root"));
  if (existsSync(evidence)) throw new Error(`${evidence} exists; the test gets a new evidence folder`);
  for (const product of PRODUCTS) {
    product.setup = path.resolve(option(`setup-${product.key}`));
    product.program = path.resolve(option(`program-${product.key}`));
    product.content = path.resolve(option(`content-${product.key}`));
    product.dir = path.join(root, product.name);
    for (const file of [product.setup, product.program, product.content]) if (!existsSync(file)) throw new Error(`not found: ${file}`);
  }
  const systemDrive = (process.env.SystemDrive ?? "C:").toLowerCase();
  if (root.toLowerCase().startsWith(systemDrive) || evidence.toLowerCase().startsWith(systemDrive)) throw new Error("the install root and the evidence folder must not be on the system drive");
  mkdirSync(path.join(evidence, "tmp"), { recursive: true });
  mkdirSync(root, { recursive: true });

  const steps = [];
  const step = (name, pass, detail) => {
    steps.push({ name, pass: pass === true, detail });
    console.log(`  ${pass === true ? "PASS" : "FAIL"} ${name}`);
    return pass === true;
  };
  const save = (extra = {}) => {
    const failed = steps.filter((entry) => !entry.pass).map((entry) => entry.name);
    writeFileSync(path.join(evidence, "install-test.json"), `${JSON.stringify({ verdict: failed.length || extra.stopped ? "FAIL" : "PASS", passed: steps.length - failed.length, of: steps.length, failed, ...extra, steps, utc: new Date().toISOString() }, null, 1)}\n`);
    return failed;
  };

  // The user's real places, read from the real profile.
  const real = {
    home: os.homedir(),
    desktop: powershell("[Environment]::GetFolderPath('Desktop')").out,
    programs: powershell("[Environment]::GetFolderPath('Programs')").out,
  };
  const localAppData = path.join(real.home, "AppData", "Local");
  /** The state of every real place an install could touch. Names of this test's own things only; no listing of the user's files. */
  const outside = () => ({
    softwareKeys: subkeys("HKCU\\Software"),
    uninstallKeys: subkeys(UNINSTALL),
    runValues: PRODUCTS.map((product) => value("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", product.name)),
    pendingRenames: value("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager", "PendingFileRenameOperations"),
    shortcuts: PRODUCTS.flatMap((product) => [real.desktop, real.programs, path.join(real.programs, product.name)].map((folder) => existsSync(path.join(folder, `${product.name}.lnk`)))),
    defaultInstallFolders: PRODUCTS.map((product) => existsSync(path.join(localAppData, product.name))),
    appData: PRODUCTS.map((product) => fingerprint(path.join(localAppData, product.identifier))),
    toolFolder: existsSync(path.join(localAppData, "tauri")),
  });
  const before = outside();

  // --- Stop conditions, before anything is installed. ---
  const elevated = powershell("([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)").out;
  const webview = [`HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2}`, `HKLM\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2}`, `HKCU\\Software\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2}`].map((key) => value(key, "pv")).filter((pv) => pv && pv !== "0.0.0.0");
  const running = PRODUCTS.flatMap((product) => processesNamed(product.binary));
  const inTheWay = PRODUCTS.flatMap((product) => [
    ...(existsSync(product.dir) ? [`folder ${slash(product.dir)}`] : []),
    ...(keyExists(`${UNINSTALL}\\${product.name}`) ? [`key ${UNINSTALL}\\${product.name}`] : []),
    ...(keyExists(`HKCU\\Software\\${product.publisher}`) ? [`key HKCU\\Software\\${product.publisher}`] : []),
  ]);
  const ready =
    step("before: WebView2 is installed, so the installer's WebView2 step has nothing to do", webview.length > 0, { versions: webview }) &
    step("before: this session has no administrator rights, so it cannot write to HKLM", elevated === "False", { elevated }) &
    step("before: neither app is running", running.length === 0, { running }) &
    step("before: no folder or key that an install would write exists", inTheWay.length === 0, { inTheWay }) &
    step("before: the user's real places could be read", before.softwareKeys !== null && before.uninstallKeys !== null && real.desktop !== "" && real.programs !== "", { desktop: real.desktop !== "", programs: real.programs !== "" });
  if (!ready) {
    save({ stopped: "a stop condition held; nothing was installed" });
    console.log("install-test: STOPPED before installing anything");
    process.exit(1);
  }

  // The source content, hashed once per product.
  for (const product of PRODUCTS) {
    product.contentFiles = filesBelow(product.content);
    product.contentHashes = new Map(product.contentFiles.map((name) => [name, sha256File(path.join(product.content, name))]));
    product.programSha = sha256File(product.program);
  }

  /** A profile folder of this test, with the folders Windows expects in one. */
  const profileFor = (label) => {
    const profile = path.join(evidence, `profile-${label}`);
    for (const name of ["AppData/Local", "AppData/Roaming/Microsoft/Windows/Start Menu/Programs", "Desktop"]) mkdirSync(path.join(profile, name), { recursive: true });
    return profile;
  };
  const envFor = (profile) => {
    const env = { ...process.env, USERPROFILE: profile, APPDATA: path.join(profile, "AppData", "Roaming"), LOCALAPPDATA: path.join(profile, "AppData", "Local"), TMP: path.join(evidence, "tmp"), TEMP: path.join(evidence, "tmp") };
    for (const name of Object.keys(env)) if (name.startsWith("POLKU_") || name.startsWith("WEBVIEW2_")) delete env[name];
    return env;
  };
  const installed = new Set();

  function install(product, profile, label) {
    const started = Date.now();
    installed.add(product.key);
    // /D= must be the last switch and takes the folder without quotes.
    const run = spawnSync(product.setup, ["/S", "/NS", `/D=${win(product.dir)}`], { env: envFor(profile), cwd: evidence, timeout: 20 * 60 * 1000, windowsVerbatimArguments: true });
    const seconds = Math.round((Date.now() - started) / 1000);
    if (!step(`${label}: the installer ran silently and ended well`, run.status === 0, { exit: run.status, signal: run.signal, seconds })) return false;

    const files = existsSync(product.dir) ? filesBelow(product.dir) : [];
    const content = files.filter((name) => name.startsWith("content/")).map((name) => name.slice("content/".length));
    const other = files.filter((name) => !name.startsWith("content/"));
    const missing = product.contentFiles.filter((name) => !content.includes(name));
    const extra = content.filter((name) => !product.contentFiles.includes(name));
    const differing = missing.length || extra.length ? [] : product.contentFiles.filter((name) => sha256File(path.join(product.dir, "content", name)) !== product.contentHashes.get(name));
    let ok = step(`${label}: the folder holds the program, the uninstaller and nothing else beside the content`, other.length === 2 && other.includes(product.binary) && other.includes("uninstall.exe"), { other });
    ok = step(`${label}: the installed program is the packed program, byte for byte`, existsSync(path.join(product.dir, product.binary)) && sha256File(path.join(product.dir, product.binary)) === product.programSha, { sha256: product.programSha }) && ok;
    ok = step(`${label}: the installed content equals the packed content, file by file, byte for byte`, product.contentFiles.length > 0 && missing.length === 0 && extra.length === 0 && differing.length === 0, { files: product.contentFiles.length, missing: missing.slice(0, 5), extra: extra.slice(0, 5), differing: differing.slice(0, 5) }) && ok;
    const key = `${UNINSTALL}\\${product.name}`;
    const facts = { DisplayName: value(key, "DisplayName"), DisplayVersion: value(key, "DisplayVersion"), Publisher: value(key, "Publisher"), InstallLocation: value(key, "InstallLocation"), UninstallString: value(key, "UninstallString"), productKey: value(`HKCU\\Software\\${product.publisher}\\${product.name}`, "") };
    ok = step(`${label}: Windows lists the app for the current user, with its name, version, publisher and folder`, facts.DisplayName === product.name && facts.DisplayVersion === VERSION && facts.Publisher === product.publisher && (facts.InstallLocation ?? "").toLowerCase().includes(win(product.dir).toLowerCase()) && (facts.productKey ?? "").toLowerCase() === win(product.dir).toLowerCase(), facts) && ok;
    const now = outside();
    const links = filesBelow(profile).filter((name) => name.toLowerCase().endsWith(".lnk"));
    ok = step(`${label}: no shortcut was made, in the real profile or in the test's own`, JSON.stringify(now.shortcuts) === JSON.stringify(before.shortcuts) && links.length === 0, { links }) && ok;
    ok = step(`${label}: nothing landed in the user's real profile`, JSON.stringify(now.defaultInstallFolders) === JSON.stringify(before.defaultInstallFolders) && JSON.stringify(now.appData) === JSON.stringify(before.appData) && now.toolFolder === before.toolFolder, { defaultInstallFolders: now.defaultInstallFolders, appDataSame: JSON.stringify(now.appData) === JSON.stringify(before.appData) }) && ok;
    return ok;
  }

  function start(product, profile, label) {
    const tag = label.replace(/[^A-Za-z0-9]+/g, "-");
    const folder = path.join(evidence, `${tag}-start`);
    const run = spawnSync(process.execPath, [path.join(here, "release-check.mjs"), "--exe", path.join(product.dir, product.binary), "--title", product.name, "--identifier", product.identifier, "--evidence", folder, "--profile-root", profile, "--seconds", "25"], { encoding: "utf8", env: process.env, timeout: 5 * 60 * 1000 });
    writeFileSync(path.join(evidence, `${tag}-start.log`), `${run.stdout ?? ""}\n${run.stderr ?? ""}`);
    const lines = (run.stdout ?? "").split(/\r?\n/).filter((line) => /^\s+(ok|FAIL)\s/.test(line)).map((line) => line.trim());
    return step(`${label}: the installed app starts, stays up 25 s off-display, under a valid connection watch, with its data under its own identifier`, run.status === 0, { exit: run.status, evidence: slash(folder), checks: lines });
  }

  async function uninstall(product, profile, label) {
    // Only this test's own app may still be running from the folder, and release-check has ended it.
    let own = processesNamed(product.binary).filter((entry) => entry.path.toLowerCase().startsWith(win(product.dir).toLowerCase()));
    for (let i = 0; i < 20 && own.length; i += 1) {
      await sleep(500);
      own = processesNamed(product.binary).filter((entry) => entry.path.toLowerCase().startsWith(win(product.dir).toLowerCase()));
    }
    if (!step(`${label}: no process is running from the install folder before the uninstall`, own.length === 0, { own })) return false;
    const uninstaller = path.join(product.dir, "uninstall.exe");
    if (!step(`${label}: the uninstaller is there`, existsSync(uninstaller), {})) return false;
    const started = Date.now();
    const run = spawnSync(uninstaller, ["/S"], { env: envFor(profile), cwd: evidence, timeout: 10 * 60 * 1000, windowsVerbatimArguments: true });
    // The uninstaller hands over to a copy of itself and returns; the folder goes when that copy is done.
    for (let i = 0; i < 600 && existsSync(product.dir); i += 1) await sleep(1000);
    const seconds = Math.round((Date.now() - started) / 1000);
    let ok = step(`${label}: the silent uninstall removed the whole folder`, run.status === 0 && !existsSync(product.dir), { exit: run.status, seconds, folderLeft: existsSync(product.dir) });
    ok = step(`${label}: Windows no longer lists the app`, !keyExists(`${UNINSTALL}\\${product.name}`), {}) && ok;
    // By design the silent uninstaller keeps HKCU\Software\<Publisher>\<Product>. Remove it, if it is only this install's.
    const publisherKey = `HKCU\\Software\\${product.publisher}`;
    const under = subkeys(publisherKey);
    if (under === null) ok = step(`${label}: the publisher key is gone`, true, { note: "the uninstaller removed it itself" }) && ok;
    else if (under.length === 1 && under[0] === product.name && (value(`${publisherKey}\\${product.name}`, "") ?? "").toLowerCase() === win(product.dir).toLowerCase()) {
      const removed = reg("delete", publisherKey, "/f");
      ok = step(`${label}: the publisher key the uninstaller leaves was deleted by the test`, removed.ok && !keyExists(publisherKey), { key: publisherKey }) && ok;
    } else ok = step(`${label}: the publisher key holds only this install`, false, { key: publisherKey, subkeys: under }) && ok;
    if (ok) installed.delete(product.key);
    return ok;
  }

  /** After a failed step: take away what this run installed, whatever state it is in. */
  async function forceClean(product) {
    const dir = product.dir;
    const notes = [];
    if (existsSync(path.join(dir, "uninstall.exe"))) {
      spawnSync(path.join(dir, "uninstall.exe"), ["/S"], { env: envFor(profileFor("cleanup")), cwd: evidence, timeout: 10 * 60 * 1000, windowsVerbatimArguments: true });
      for (let i = 0; i < 300 && existsSync(dir); i += 1) await sleep(1000);
      notes.push("ran the uninstaller");
    }
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
      notes.push("removed the rest of the folder");
    }
    const key = `${UNINSTALL}\\${product.name}`;
    if (keyExists(key) && (value(key, "InstallLocation") ?? "").toLowerCase().includes(win(dir).toLowerCase())) notes.push(`deleted ${key}: ${reg("delete", key, "/f").ok}`);
    const publisherKey = `HKCU\\Software\\${product.publisher}`;
    const under = subkeys(publisherKey);
    if (under && under.length === 1 && under[0] === product.name && (value(`${publisherKey}\\${product.name}`, "") ?? "").toLowerCase() === win(dir).toLowerCase()) notes.push(`deleted ${publisherKey}: ${reg("delete", publisherKey, "/f").ok}`);
    installed.delete(product.key);
    return notes;
  }

  let stopped = null;
  try {
    // --- Each app alone. ---
    for (const product of PRODUCTS) {
      const label = `${product.name} alone`;
      const profile = profileFor(product.key);
      const ok = install(product, profile, label) && start(product, profile, label);
      const gone = await uninstall(product, profile, label);
      if (!ok || !gone) {
        stopped = `${label} failed`;
        break;
      }
    }
    // --- Both side by side. ---
    if (!stopped) {
      const profile = profileFor("both");
      let ok = true;
      for (const product of PRODUCTS) ok = install(product, profile, `side by side, ${product.name}`) && ok;
      if (ok) for (const product of PRODUCTS) ok = start(product, profile, `side by side, ${product.name}`) && ok;
      if (ok) {
        const data = PRODUCTS.map((product) => path.join(profile, "AppData", "Local", product.identifier));
        const each = data.map((folder) => existsSync(path.join(folder, "EBWebView")));
        ok = step("side by side: each app keeps its data in its own folder, named by its identifier", each.every(Boolean) && new Set(data).size === PRODUCTS.length, { folders: data.map(slash), webviewData: each }) && ok;
      }
      for (const product of PRODUCTS) ok = (await uninstall(product, profile, `side by side, ${product.name}`)) && ok;
      if (!ok) stopped = "the side-by-side step failed";
    }
  } catch (error) {
    stopped = `error: ${error.message}`;
    step("the test ran without an error of its own", false, { message: error.message });
  }

  // --- Whatever happened: nothing of this run may stay. ---
  const cleanup = {};
  for (const product of PRODUCTS) if (installed.has(product.key) || existsSync(product.dir)) cleanup[product.name] = await forceClean(product);

  const after = outside();
  const same = (name) => JSON.stringify(after[name]) === JSON.stringify(before[name]);
  step("leftover: the install folders are gone", PRODUCTS.every((product) => !existsSync(product.dir)), { root: slash(root), left: existsSync(root) ? readdirSync(root) : [] });
  step("leftover: the current user's registry has the same keys as before (Software, Uninstall, Run)", same("softwareKeys") && same("uninstallKeys") && same("runValues"), { software: same("softwareKeys"), uninstall: same("uninstallKeys"), run: same("runValues") });
  step("leftover: no Start-menu or desktop shortcut of either app, as before", same("shortcuts") && after.shortcuts.every((found) => found === false), { shortcuts: after.shortcuts });
  step("leftover: the user's own app data and profile folders look as before", same("appData") && same("defaultInstallFolders") && same("toolFolder"), { appData: same("appData"), defaultInstallFolders: after.defaultInstallFolders, toolFolder: after.toolFolder });
  step("leftover: nothing was queued for the next restart (HKLM untouched)", same("pendingRenames"), {});
  step("leftover: neither app is running", PRODUCTS.flatMap((product) => processesNamed(product.binary)).length === 0, {});

  const failed = save({ ...(stopped ? { stopped } : {}), cleanup, root: slash(root) });
  console.log(`install-test: ${failed.length || stopped ? "FAIL" : "PASS"} ${steps.length - failed.length} of ${steps.length}${stopped ? ` (stopped: ${stopped})` : ""}`);
  process.exit(failed.length || stopped ? 1 : 0);
}

main().catch((error) => {
  console.error(`install-test: ${error.message}`);
  process.exitCode = 1;
});
