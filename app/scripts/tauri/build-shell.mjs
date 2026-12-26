/*
 * Build the desktop shell around a staged export. One build; an installer
 * only when asked for.
 *
 *   node scripts/tauri/build-shell.mjs --product ykipolku|omalang|fixture
 *        --work <folder for this build's config, log and result>
 *        [--stage <stage folder from stage-dist.mjs>]   (not for fixture)
 *        [--release] [--proof] [--dev-test] [--cap-minutes 45]
 *        [--installer --content <content folder to pack>]   (release builds of a product only)
 *
 * With --installer the release build is also packed into a Windows installer
 * (NSIS, per user, unsigned), with the settings of src-tauri/installer/ and
 * the named content folder as `content` beside the program. The packing tools
 * (NSIS, Tauri's NSIS helper, the WebView2 bootstrapper) are fetched by the
 * Tauri tool on first use into <profile>\AppData\Local\tauri. The profile is
 * the folder named by POLKU_TOOLS_PROFILE, which must not be on the system
 * drive; the packing step runs with USERPROFILE set to it.
 * The content folder is copied into a new folder beside --work,
 * <work>.packed-content, and that copy is checked against the reviewed record
 * the first check read (stage-dist.mjs installerContentRecord and
 * packInstallerContent); the installer packs the copy, which is hashed again
 * before and after the build.
 *
 * --dev-test builds a private test program from a stage made with
 * stage-dist.mjs --dev-test (devTest: true in its manifest). Neither goes
 * without the other. RESULT.json and the summary carry the same mark, and an
 * installer is refused.
 *
 * The build is locked and offline: it uses Cargo.lock as it is and the crates
 * already in CARGO_HOME, and it stops if either is not enough.
 * Linux and Windows builds remap Rust build paths. Their
 * releases check and embed a private copy of staged text and write the checked
 * binary bytes to --work.
 * Needs in the environment: CARGO_HOME, CARGO_TARGET_DIR, TMP, TEMP,
 * POLKU_TAURI_CLI (path of @tauri-apps/cli's tauri.js) and, on Windows,
 * POLKU_VCVARS (path of vcvars64.bat).
 */
import { desktopShellPolicy } from "./desktop-release-policy.mjs";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { releaseDiagnostic } from "../build/check-public-build.mjs";
import { publicStageProblems } from "../build/check-public-stage.mjs";
import { desktopBuildPaths, scanBinaryPaths, scanStagedDistPaths } from "./build-path-scan.mjs";
import { flag, needEnv, option, runCapped, sha256File } from "./run-tools.mjs";
import { desktopLanguageProblems, devTestProblems, installerContentRecord, packingCheck, packInstallerContent, stageDistMessage } from "./stage-dist.mjs";
import { desktopReleasePolicy, recordedDesktopReleasePolicy, sameDesktopReleasePolicy } from "./desktop-release-policy.mjs";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SHELL = path.join(APP, "src-tauri");
const PRODUCTS = ["ykipolku", "omalang", "fixture"];

class ShellBuildError extends Error {}

function refuse(code, text) {
  throw new ShellBuildError(text ? `${text} (${releaseDiagnostic(code)})` : releaseDiagnostic(code));
}

function shellStep(code, work) {
  try {
    return work();
  } catch {
    refuse(code);
  }
}

function review(problems, title) {
  if (problems.length) throw new ShellBuildError(`${title}:\n  ${problems.join("\n  ")}`);
}

function readStageManifest(stage) {
  const text = shellStep("stage-manifest-read-failed", () => readFileSync(path.join(stage, "manifest.json"), "utf8"));
  return shellStep("stage-manifest-invalid", () => JSON.parse(text));
}

function shellReleasePolicy(manifest, product, installer) {
  const policy = shellStep("desktop-release-policy-invalid", () =>
    manifest?.releasePolicy === undefined && product === "ykipolku"
      ? desktopReleasePolicy(product)
      : recordedDesktopReleasePolicy(manifest?.releasePolicy));
  if (policy.product !== product) refuse("desktop-release-policy-mismatch");
  if (installer && product === "omalang") {
    const setting = process.env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES ?? policy.languages.join(",");
    const installerPolicy = shellStep("desktop-release-policy-mismatch", () => desktopReleasePolicy(product, setting));
    if (!sameDesktopReleasePolicy(policy, installerPolicy)) refuse("desktop-release-policy-mismatch");
  }
  return policy;
}

/** Every file below a folder, as paths relative to it, sorted. */
function filesBelow(folder, prefix = "") {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...filesBelow(path.join(folder, entry.name), relative));
    else found.push(relative);
  }
  return found.sort();
}

/** `child` is `parent`, or inside it. */
function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

/** Something, even a broken link, already has this name. */
function taken(file) {
  return Boolean(lstatSync(file, { throwIfNoEntry: false }));
}

function privateDist(source, work) {
  const [dist, parent] = shellStep("stage-dist-read-failed", () => [realpathSync(source), realpathSync(work)]);
  if (inside(dist, parent)) refuse("stage-path-overlap", "--work must be outside the staged dist");
  return shellStep("stage-dist-read-failed", () => {
    const copy = mkdtempSync(path.join(parent, "frontend-"));
    cpSync(dist, copy, {
      recursive: true,
      filter(file) {
        const info = lstatSync(file);
        if (!info.isDirectory() && !info.isFile()) throw new Error("a staged entry is not a regular file");
        return true;
      },
    });
    return copy;
  });
}

async function main() {
  const product = shellStep("shell-arguments", () => option("product"));
  const work = shellStep("shell-arguments", () => path.resolve(option("work")));
  const release = flag("release");
  const proof = flag("proof");
  const installer = flag("installer");
  const devTest = flag("dev-test");
  const capMinutes = Number(option("cap-minutes", "45"));
  if (!PRODUCTS.includes(product)) refuse("desktop-product-invalid");
  if (release && proof) refuse("shell-arguments", "a proof build requires a debug build");
  if (installer && (!release || product === "fixture")) refuse("shell-arguments", "an installer requires a product release build");
  if (devTest && installer) refuse("shell-arguments", "a dev test stage makes no installer");
  if (devTest && product === "fixture") refuse("shell-arguments", "--dev-test requires a dev test stage");
  const windows = process.platform === "win32";
  const linux = process.platform === "linux";
  if (installer && !windows) refuse("installer-platform-invalid", "the installer step requires Windows");
  // An installer packs a new copy of the checked content, made beside
  // --work as <work>.packed-content, never the --content folder itself.
  // --work and --content may not hold each other, and the copy's folder must be
  // new, so nothing this build writes lands in what it packs.
  const content = installer ? shellStep("shell-arguments", () => path.resolve(option("content"))) : null;
  const packDir = installer ? `${work}.packed-content` : null;
  if (installer && (inside(content, work) || inside(work, content))) refuse("stage-path-overlap", "--work and --content must not contain each other");
  if (installer && taken(packDir)) refuse("stage-destination-not-empty", "the packaging folder already exists");
  shellStep("build-environment-invalid", () => needEnv(["CARGO_HOME", "CARGO_TARGET_DIR", "TMP", "TEMP", "POLKU_TAURI_CLI", ...(windows ? ["POLKU_VCVARS"] : []), ...(installer ? ["POLKU_TOOLS_PROFILE"] : [])]));
  const buildPaths = shellStep("build-environment-invalid", () =>
    desktopBuildPaths(process.platform, APP, path.dirname(APP), process.env));
  // The Tauri tool keeps the packing tools in the user's local app-data folder
  // (<profile>\AppData\Local\tauri). It asks Windows for that folder, and
  // Windows builds it from USERPROFILE: the LOCALAPPDATA variable changes
  // nothing. Run the packing step with USERPROFILE set to a folder
  // named by POLKU_TOOLS_PROFILE, and the result fails when anything landed in
  // the real profile after all.
  const toolsProfile = installer ? path.resolve(process.env.POLKU_TOOLS_PROFILE) : null;
  const toolFolder = installer ? path.join(toolsProfile, "AppData", "Local", "tauri") : null;
  const realToolFolder = path.join(os.homedir(), "AppData", "Local", "tauri");
  if (installer && toolsProfile.toLowerCase().startsWith((process.env.SystemDrive ?? "C:").toLowerCase())) {
    refuse("installer-tools-on-system-drive", "POLKU_TOOLS_PROFILE must be off the system drive");
  }
  if (installer) mkdirSync(path.join(toolsProfile, "AppData", "Local"), { recursive: true });
  const realToolsBefore = installer && existsSync(realToolFolder) ? filesBelow(realToolFolder).length : 0;
  if (existsSync(path.join(work, "RESULT.json"))) refuse("stage-destination-not-empty", "the work folder already holds a build result");
  mkdirSync(work, { recursive: true });

  // One merged config for this build: the product's names, the staged export.
  const base = JSON.parse(readFileSync(path.join(SHELL, "tauri.conf.json"), "utf8"));
  const overlay = product === "fixture" ? {} : JSON.parse(readFileSync(path.join(SHELL, `tauri.${product}.conf.json`), "utf8"));
  let manifest = null;
  let releasePolicy = null;
  let record = null;
  let inventory = null;
  let distFiles = null;
  let stagedDistPathScan = null;
  if (product !== "fixture") {
    const stage = shellStep("shell-arguments", () => path.resolve(option("stage")));
    manifest = readStageManifest(stage);
    releasePolicy = shellReleasePolicy(manifest, product, installer);
    const devTestStage = manifest?.devTest === true;
    if (installer && devTestStage) refuse("shell-arguments", "a dev test stage makes no installer");
    if (devTestStage && !devTest) refuse("shell-arguments", "a dev test stage requires --dev-test");
    if (devTest && !devTestStage) refuse("shell-arguments", "--dev-test requires a dev test stage");
    const staged = path.join(stage, "dist");
    const dist = release && buildPaths ? privateDist(staged, work) : staged;
    const entries = shellStep("stage-dist-read-failed", () => readdirSync(dist));
    // Both the virtual route and the export's HTML alias are reserved.
    if (entries.includes("__desktop") || entries.includes("__desktop.html")) {
      refuse("stage-desktop-route-reserved");
    }
    // The compiled dist has no course content. The installer checks the package separately.
    const notPublic = publicStageProblems(dist, undefined, {
      languages: releasePolicy.languages,
      requireReleased: false,
    });
    review(devTest ? devTestProblems(notPublic) : notPublic, "the staged export is not a public release");
    // An installer packs only a reviewed content package: the content
    // folder this stage recorded, or a starter box's content folder. This
    // check of --content refuses a wrong folder before anything is built. It
    // reads the package's record once (a box's files included), and the copy
    // that is packed is checked against that same record below.
    if (installer) {
      const checked = installerContentRecord(content, manifest);
      review(checked.problems, "the content folder is not a reviewed content package");
      // The package packed here carries only the languages this product releases.
      const languages = desktopLanguageProblems(content, product, {
        releasePolicy,
        partial: checked.record.kind === "box",
      });
      review(languages, `the content folder is not a public release for ${product}`);
      record = checked.record;
    }
    if (!Array.isArray(manifest?.list) || manifest.list.some((file) => typeof file?.path !== "string")) {
      refuse("stage-manifest-list-invalid");
    }
    if (release && buildPaths) {
      distFiles = new Set(shellStep("stage-dist-read-failed", () => filesBelow(dist)));
      stagedDistPathScan = shellStep("stage-dist-read-failed", () =>
        scanStagedDistPaths(dist, distFiles, buildPaths.markers));
      review(stagedDistPathScan.hits, "the staged export contains build-machine markers");
    }
    // A path relative to src-tauri. An absolute Windows path ("D:/...") would be
    // read as a web address with the scheme "d", and nothing would be compiled in.
    const relative = path.relative(SHELL, dist);
    if (path.isAbsolute(relative)) refuse("stage-drive-mismatch", "the stage and shell must share a drive");
    overlay.build = { frontendDist: relative.replaceAll("\\", "/") };
  }
  if (manifest?.supabaseOrigin != null && product !== "omalang") {
    refuse("desktop-release-policy-invalid");
  }
  const policy = shellStep("desktop-release-policy-invalid", () =>
    desktopShellPolicy(base.app.security.csp, manifest?.supabaseOrigin));
  if (policy !== base.app.security.csp) overlay.app = { ...overlay.app, security: { ...overlay.app?.security, csp: policy } };
  if (proof) {
    // A proof build never carries a product's permanent identity: its data
    // folder and its name are its own.
    overlay.identifier = `${overlay.identifier ?? base.identifier}.proof`;
    overlay.productName = `${overlay.productName ?? base.productName} PROOF`;
    overlay.mainBinaryName = `${overlay.mainBinaryName ?? base.mainBinaryName}-proof`;
  }
  let packed = null;
  if (installer) {
    // The installer's settings are their own files, so a plain build stays
    // exactly what it was: the shared settings, then the product's (version,
    // publisher, icon), then the content folder of this build.
    const shared = JSON.parse(readFileSync(path.join(SHELL, "installer", "installer.conf.json"), "utf8"));
    const own = JSON.parse(readFileSync(path.join(SHELL, "installer", `${product}.conf.json`), "utf8"));
    if (!shellStep("metadata-failed", () => statSync(content).isDirectory())) refuse("not-a-folder", "--content is not a folder");
    const relative = path.relative(SHELL, packDir);
    if (path.isAbsolute(relative)) refuse("stage-drive-mismatch", "the packaging folder and shell must share a drive");
    // The installer packs this copy. The copy itself is checked against
    // the reviewed record the check above read, and that record alone gives
    // the inventory that the later checks and RESULT.json use.
    const copy = packInstallerContent(content, record, packDir);
    review(copy.problems, "the packaging copy is not a reviewed content package");
    review(desktopLanguageProblems(packDir, product, {
      releasePolicy,
      partial: record.kind === "box",
    }), `the content folder is not a public release for ${product}`);
    inventory = copy.inventory;
    if (inventory.files === 0) refuse("inventory-empty", "the content folder is empty");
    packed = { content: content.replaceAll("\\", "/"), packDir: packDir.replaceAll("\\", "/"), ...inventory };
    overlay.version = own.version;
    overlay.bundle = {
      ...shared.bundle,
      ...own.bundle,
      // The shell reads `content` beside the program (its resource folder).
      resources: { [`${relative.replaceAll("\\", "/")}/`]: "content/" },
    };
  }
  const configFile = path.join(work, "tauri.build.conf.json");
  writeFileSync(configFile, `${JSON.stringify(overlay, null, 1)}\n`);
  const toolsBefore = toolFolder && existsSync(toolFolder) ? filesBelow(toolFolder) : [];

  const cli = [process.execPath, process.env.POLKU_TAURI_CLI, "build", ...(release ? [] : ["--debug"]), ...(installer ? ["--bundles", "nsis"] : ["--no-bundle"]), "--ci", "--config", configFile];
  const features = [];
  if (proof) features.push("proof");
  if (linux && product === "omalang") features.push("omarchy-theme");
  if (features.length) cli.push("--features", features.join(","));
  cli.push("--", "--locked", "--offline");

  let command;
  let args;
  if (windows) {
    // The compiler needs the Visual Studio environment of this one process tree.
    const script = path.join(work, "build.cmd");
    const quoted = cli.map((part) => `"${part}"`).join(" ");
    writeFileSync(script, `@echo off\r\ncall "${process.env.POLKU_VCVARS}"\r\nif errorlevel 1 exit /b %errorlevel%\r\n${quoted}\r\nexit /b %errorlevel%\r\n`);
    command = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
    args = ["/d", "/c", script];
  } else {
    [command, ...args] = cli;
  }

  // This build's last write is done; the packaging copy must still be the checked inventory.
  const before = packed ? packingCheck(packDir, inventory) : null;
  if (before && !before.unchanged) review([before.error ?? releaseDiagnostic("inventory-mismatch")], "the packaging folder changed before the build");
  const lockBefore = sha256File(path.join(SHELL, "Cargo.lock"));
  const logFile = path.join(work, "build.log");
  const buildStart = Date.now();
  const env = { ...process.env, CARGO_NET_OFFLINE: "true", ...(installer ? { USERPROFILE: toolsProfile } : {}) };
  if (buildPaths) {
    Object.assign(env, buildPaths.variables);
    // Encoded flags keep paths with spaces intact and take precedence over RUSTFLAGS.
    const flags = env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f") ?? env.RUSTFLAGS?.split(/\s+/) ?? [];
    for (const [source, replacement] of buildPaths.remaps) {
      flags.push(`--remap-path-prefix=${source}=${replacement}`);
    }
    env.CARGO_ENCODED_RUSTFLAGS = flags.filter(Boolean).join("\x1f");
  }
  const run = await runCapped(command, args, {
    cwd: APP,
    env,
    logFile,
    capSeconds: capMinutes * 60,
    logOutput: false,
  });

  const binaryName = `${overlay.mainBinaryName ?? base.mainBinaryName}${windows ? ".exe" : ""}`;
  const built = path.join(env.CARGO_TARGET_DIR, release ? "release" : "debug", binaryName);
  // The packaging copy is hashed again after the build: an installer is
  // only reported when what was packed is still exactly the checked inventory.
  // A copy that is gone or cannot be read counts as changed, so the receipt
  // below is still written.
  const after = packed ? packingCheck(packDir, inventory) : null;
  const packedUnchanged = after ? after.unchanged : null;
  const reasons = [];
  if (run.capped) reasons.push(releaseDiagnostic("build-capped"));
  else if (run.exit !== 0) reasons.push(releaseDiagnostic("step-failed"));
  else if (!existsSync(built)) reasons.push(releaseDiagnostic("required-file-missing"));
  if (packedUnchanged === false) reasons.push(after.error ?? releaseDiagnostic("inventory-mismatch"));
  let ok = reasons.length === 0;
  const scanRelease = buildPaths && release;
  const program = ok && (manifest || scanRelease) ? readFileSync(built) : null;
  // The export must be inside the program: look for the names of its files.
  let compiledIn = null;
  if (program && manifest) {
    const names = ["_redirects", "_headers", "index.html", ...manifest.list.filter((file) => file.path.startsWith("_next/static/")).slice(0, 3).map((file) => file.path)];
    const missing = names.filter((name) => (distFiles && !distFiles.has(name)) || !program.includes(Buffer.from(`/${name}`)));
    compiledIn = { checked: names.length, missing };
    if (missing.length) {
      reasons.push(releaseDiagnostic("compiled-files-missing", missing.length));
      ok = false;
    }
  }
  let binaryPathScan = null;
  if (program && scanRelease) {
    binaryPathScan = scanBinaryPaths(program, buildPaths.binaryMarkers ?? buildPaths.markers);
    if (binaryPathScan.hits.length) {
      reasons.push(`the release binary contains build-machine markers: ${binaryPathScan.hits.join(", ")}`);
      ok = false;
    }
  }
  let binary = null;
  if (ok) {
    binary = path.join(work, binaryName);
    if (scanRelease) {
      writeFileSync(binary, program, { mode: 0o755 });
      chmodSync(binary, 0o755);
    } else {
      copyFileSync(built, binary);
    }
  }
  // The installer: exactly one setup file must have been made by this build.
  let setup = null;
  if (ok && installer) {
    const folder = path.join(env.CARGO_TARGET_DIR, "release", "bundle", "nsis");
    const made = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith("-setup.exe") && statSync(path.join(folder, name)).mtimeMs >= buildStart) : [];
    const realToolsAfter = existsSync(realToolFolder) ? filesBelow(realToolFolder).length : 0;
    if (made.length !== 1 || !existsSync(toolFolder) || realToolsAfter !== realToolsBefore) {
      ok = false;
      if (made.length !== 1) reasons.push(releaseDiagnostic("installer-artifact-count", Math.max(1, made.length)));
      if (!existsSync(toolFolder)) reasons.push(releaseDiagnostic("installer-tools-missing"));
      if (realToolsAfter !== realToolsBefore) reasons.push(releaseDiagnostic("installer-tools-profile-changed", Math.abs(realToolsAfter - realToolsBefore)));
    } else {
      const file = path.join(work, made[0]);
      copyFileSync(path.join(folder, made[0]), file);
      // The packing tools as they are now, each with its hash, and which of
      // them this build fetched.
      const tools = filesBelow(toolFolder).filter((name) => /(^|\/)(makensis\.exe|nsis_tauri_utils\.dll|MicrosoftEdgeWebview2Setup\.exe)$/i.test(name));
      // The setup file's own size and hash. The packed content's inventory is
      // RESULT.json `packing` only: it has the same field names and must never
      // overwrite these.
      setup = {
        file: file.replaceAll("\\", "/"),
        bytes: statSync(file).size,
        sha256: sha256File(file),
        signed: false,
        version: overlay.version,
        toolFolder: toolFolder.replaceAll("\\", "/"),
        tools: tools.map((name) => ({ name, sha256: sha256File(path.join(toolFolder, name)), fetchedByThisBuild: !toolsBefore.includes(name) })),
      };
    }
  }
  const lockAfter = sha256File(path.join(SHELL, "Cargo.lock"));
  const result = {
    status: ok ? "ok" : packedUnchanged === false ? "failed: the packaging folder changed during the build" : run.capped ? "stopped at the cap" : compiledIn?.missing.length ? "failed: the export is not inside the program" : binaryPathScan?.hits.length ? "failed: the release binary contains build-machine markers" : installer && !setup && run.exit === 0 ? "failed: no installer was made" : "failed",
    installer: setup,
    packing: packed ? { ...packed, unchangedAfterBuild: packedUnchanged, readError: after.error } : null,
    compiledIn,
    stagedDistPathScan,
    binaryPathScan,
    product,
    profile: release ? "release" : "debug",
    proof,
    ...(devTest ? { devTest } : {}),
    names: { productName: overlay.productName ?? base.productName, identifier: overlay.identifier ?? base.identifier, binary: binaryName },
    policy,
    export: manifest ? { dist: manifest.dist, files: manifest.files, pages: manifest.pages, sha256: manifest.sha256 } : "fixture page",
    command: cli,
    jobs: process.env.CARGO_BUILD_JOBS ?? null,
    folders: { CARGO_HOME: process.env.CARGO_HOME, CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR, TMP: process.env.TMP },
    lockSha256: lockAfter,
    lockUnchanged: lockBefore === lockAfter,
    binary: binary ? binary.replaceAll("\\", "/") : null,
    binaryBytes: binary ? readFileSync(binary).length : null,
    binarySha256: binary ? sha256File(binary) : null,
    ...run,
    utc: new Date().toISOString(),
  };
  const summary = JSON.stringify({
    status: ok ? "ok" : "failed",
    reasons,
    files: manifest?.list.length ?? 0,
    packedFiles: inventory?.files ?? 0,
    installerBytes: setup?.bytes ?? 0,
    ...(devTest ? { devTest } : {}),
  }, null, 1);
  writeFileSync(path.join(work, "RESULT.json"), `${JSON.stringify(result, null, 1)}\n`);
  writeFileSync(logFile, `${summary}\n`);
  console.log(summary);
  if (!ok) process.exit(1);
}

main().catch((error) => {
  console.error(`build-shell: ${error instanceof ShellBuildError ? error.message : stageDistMessage(error, "shell-build-failed")}`);
  process.exitCode = 1;
});
