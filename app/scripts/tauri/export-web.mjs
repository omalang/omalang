/*
 * Build the static web export that the desktop shell wraps, with local-only
 * settings. Accounts are off unless explicitly enabled for Omalang.
 *
 *   node scripts/tauri/export-web.mjs --web <app folder of the web checkout>
 *        --product ykipolku|omalang|lab --out <export folder> [--cap-minutes 20]
 *
 * It runs the web checkout's own Cloudflare build (scripts/cf/build-cloudflare.mjs),
 * then moves its `out` folder to --out and writes <export>.result.json beside it.
 * The web checkout may be another commit than this script's: the shell takes
 * the export as an input. An older checkout's build may keep owner paths, so
 * its finished `out` folder must first pass this checkout's public release
 * check (scripts/build/check-public-stage.mjs). A folder that fails
 * is not moved: it stays where the build wrote it, and the result records the
 * failure and each problem.
 *
 * POLKU_GIT is required: the absolute path of the git program; git is never
 * looked up on PATH. A web folder that is not a git repository is exported
 * with commit null, so a source copy that holds no .git works as it is. Git
 * runs with LC_ALL=C and LANGUAGE=C.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { desktopReviews } from "./desktop-face-reviews.mjs";
import { checkSelectors, withoutFaceRecords } from "../not-public.mjs";
import { releaseDiagnostic } from "../build/check-public-build.mjs";
import { publicStageProblems } from "../build/check-public-stage.mjs";
import { desktopAccountOrigin, desktopReleasePolicy } from "./desktop-release-policy.mjs";
import { needEnv, option, runCapped } from "./run-tools.mjs";

const PRODUCTS = ["ykipolku", "omalang", "lab"];
// Settings that would point the build at an account service or carry a key.
export const ACCOUNT_SETTINGS = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "NEXT_PUBLIC_POLKU_SIGN_UP"];
// Settings that would make the export a private or preview build: the
// desktop app is a public release, whatever the shell running this has set.
const PRIVATE_BUILD_SETTINGS = ["POLKU_BUILD_CHANNEL", "POLKU_PREVIEW"];

/** Desktop exports are offline unless explicitly built with Omalang accounts. */
export function exportEnv(base, product) {
  if (product === "omalang") checkSelectors(base);
  const env = { ...(product === "omalang" ? base : withoutFaceRecords(base)), NEXT_PUBLIC_POLKU_PRODUCT: product, NEXT_TELEMETRY_DISABLED: "1" };
  const enabled = product === "omalang" && env.POLKU_DESKTOP_ACCOUNTS === "1";
  for (const name of PRIVATE_BUILD_SETTINGS) delete env[name];
  if (!enabled) {
    for (const name of ACCOUNT_SETTINGS) delete env[name];
  } else {
    env.NEXT_PUBLIC_SUPABASE_URL = desktopAccountOrigin(env.NEXT_PUBLIC_SUPABASE_URL);
    if (!env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()) throw new Error("Missing desktop Supabase public key");
  }
  return env;
}

/** The git program, or a POLKU_GIT error. Checked before any call is made. */
function gitProgram(git) {
  const wrong = () =>
    new Error(`POLKU_GIT must be the absolute path of the git program, not ${JSON.stringify(git)}; set it to the git program's full path`);
  if (typeof git !== "string" || git === "" || !path.isAbsolute(git)) throw wrong();
  let stat;
  try {
    stat = statSync(git);
  } catch {
    throw wrong();
  }
  if (!stat.isFile()) throw wrong();
  return git;
}

function firstLine(text) {
  return text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
}

function statusError(web, args, result) {
  return new Error(`git ${args.join(" ")} exited ${result.status} in ${web}: ${firstLine(result.stderr)}`);
}

function notRepository() {
  return { repository: false, commit: null, dirty: "", diff: "" };
}

/**
 * The web folder's git state, read with the git program named by POLKU_GIT.
 * `repository` is false outside a work tree; then commit is null and there is
 * nothing to record as a change. Every call and its result is checked.
 */
export function gitState(web, { git = process.env.POLKU_GIT, spawn = spawnSync } = {}) {
  const program = gitProgram(git);
  // One git call, from the named program only, never by bare name and never through a shell.
  const run = (args) => {
    // The fixed locale keeps git's messages in English, so the not-a-repository text is the one matched below.
    const env = { ...withoutFaceRecords(process.env), LC_ALL: "C", LANGUAGE: "C" };
    const result = spawn(program, args, { cwd: web, encoding: "utf8", windowsHide: true, env });
    const named = `git ${args.join(" ")}`;
    if (!result || typeof result !== "object") throw new Error(`${named} returned no result; git is ${program}`);
    if (result.error) throw new Error(`${named} could not run (${result.error.code ?? "no code"}): ${result.error.message}; git is ${program}`);
    if (typeof result.stdout !== "string" || typeof result.stderr !== "string") throw new Error(`${named} returned no text output; git is ${program}`);
    return result;
  };

  const insideArgs = ["rev-parse", "--is-inside-work-tree"];
  const inside = run(insideArgs);
  if (inside.status !== 0) {
    if (/not a git repository/i.test(inside.stderr)) return notRepository();
    throw statusError(web, insideArgs, inside);
  }
  // In a .git folder the answer is "false": not a work tree, so no repository here.
  if (inside.stdout.trim() !== "true") return notRepository();

  const headArgs = ["rev-parse", "HEAD"];
  const head = run(headArgs);
  if (head.status !== 0) throw statusError(web, headArgs, head);
  const commit = head.stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`git rev-parse HEAD gave no 40-character commit id in ${web}: ${JSON.stringify(commit)}`);

  const statusArgs = ["status", "--porcelain", "--", "."];
  const status = run(statusArgs);
  if (status.status !== 0) throw statusError(web, statusArgs, status);
  const dirty = status.stdout.trim();
  let diff = "";
  if (dirty) {
    const diffArgs = ["diff", "--", "."];
    const changed = run(diffArgs);
    if (changed.status !== 0) throw statusError(web, diffArgs, changed);
    diff = changed.stdout;
  }
  return { repository: true, commit, dirty, diff };
}

async function main() {
  const web = path.resolve(option("web"));
  const product = option("product");
  const out = path.resolve(option("out"));
  const capMinutes = Number(option("cap-minutes", "20"));
  if (!PRODUCTS.includes(product)) throw new Error(`--product must be one of ${PRODUCTS.join(", ")}`);
  needEnv(["TMP", "TEMP"]);
  // Git is named, never found on PATH, and read before anything is written.
  const state = gitState(web);
  if (!existsSync(path.join(web, "scripts/cf/build-cloudflare.mjs"))) throw new Error(`${web} has no Cloudflare build script`);
  if (existsSync(out)) throw new Error(`${out} exists; an export is never overwritten`);
  if (existsSync(path.join(web, "out"))) throw new Error(`${web}/out exists; move or remove the old export first`);
  // A settings file could carry keys into the build. Names only; never opened.
  const settingsFiles = readdirSync(web).filter((name) => name.startsWith(".env"));
  if (settingsFiles.length) throw new Error(`settings files in the web checkout: ${settingsFiles.join(", ")}; a local-only export is built without any`);

  const env = exportEnv(process.env, product);
  const policy = desktopReleasePolicy(product, env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES);

  mkdirSync(path.dirname(out), { recursive: true });
  const logFile = `${out}.log`;
  // An export of a changed checkout is allowed, and never silent: the exact change is kept beside the result.
  if (state.dirty) writeFileSync(`${out}.web.diff`, state.diff);
  const run = await runCapped(process.execPath, ["scripts/cf/build-cloudflare.mjs"], {
    cwd: web,
    env,
    logFile,
    capSeconds: capMinutes * 60,
    onStart: (pid) => console.log(`export-web: build started, PID ${pid}, log ${logFile}`),
  });
  const finished = run.exit === 0 && !run.capped && existsSync(path.join(web, "out", "index.html"));
  // The web checkout may be an older commit whose own build keeps owner
  // paths. Its finished output must pass this checkout's public release check
  // before it is moved or recorded as an export.
  const notPublic = finished ? publicStageProblems(path.join(web, "out"), web, {
    languages: policy.languages,
    requireReleased: product === "omalang",
  }) : [];
  if (finished && !notPublic.length && product === "omalang") {
    const failures = await desktopReviews(web, out, policy.languages, env.OMALANG_FACE_RECORDS);
    if (failures) notPublic.push(releaseDiagnostic("face-review-required", failures));
  }
  if (notPublic.length) console.error(`export-web: the web output is not a public release:\n  ${notPublic.join("\n  ")}`);
  const built = finished && notPublic.length === 0;
  if (built) renameSync(path.join(web, "out"), out);
  const result = {
    status: built ? "ok" : notPublic.length ? "failed: the web output is not a public release" : run.capped ? "stopped at the cap" : "failed",
    ...policy,
    web: web.replaceAll("\\", "/"),
    repository: state.repository,
    commit: state.commit,
    trackedChanges: state.dirty ? state.dirty.split("\n").length : 0,
    accountSettingsRemoved: env.NEXT_PUBLIC_SUPABASE_URL ? [] : ACCOUNT_SETTINGS,
    supabaseOrigin: env.NEXT_PUBLIC_SUPABASE_URL ?? null,
    privateBuildSettingsRemoved: PRIVATE_BUILD_SETTINGS,
    out: built ? out.replaceAll("\\", "/") : null,
    publicProblems: notPublic,
    ...run,
    utc: new Date().toISOString(),
  };
  writeFileSync(`${out}.result.json`, `${JSON.stringify(result, null, 1)}\n`);
  console.log(JSON.stringify(result, null, 1));
  if (!built) process.exit(1);
}

/**
 * True when this file is the entry module, however the caller spelled its path:
 * a junction, a symlink, an 8.3 short name or another drive-letter case still
 * names the same file once both sides are resolved to their real path.
 */
function isEntry() {
  const entry = process.argv[1];
  if (typeof entry !== "string" || entry === "") return false;
  const self = fileURLToPath(import.meta.url);
  let here;
  let there;
  try {
    here = realpathSync.native(path.resolve(entry));
    there = realpathSync.native(self);
  } catch {
    here = path.resolve(entry);
    there = path.resolve(self);
  }
  return process.platform === "win32" ? here.toLowerCase() === there.toLowerCase() : here === there;
}

// Importing this module only defines; a build runs when this file is the entry.
if (isEntry()) {
  main().catch((error) => {
    console.error(`export-web: ${error.message}`);
    process.exitCode = 1;
  });
}
