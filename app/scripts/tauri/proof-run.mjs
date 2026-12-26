/*
 * One runtime proof run of a proof build of the desktop shell.
 *
 *   node scripts/tauri/proof-run.mjs --exe <proof build .exe> --content <content folder>
 *        --product ykipolku|omalang|lab --evidence <new folder>
 *        [--profile <webview profile folder>] [--survey] [--offscreen] [--dwell-ms 7000] [--cap-seconds 900]
 *
 * With --content-beside instead of --content, the run names no content folder:
 * the program must find `content` beside itself, as an installed or unpacked
 * release program does.
 *
 * It starts the app, which walks through the routes and the probe page by
 * itself and then closes. The routes are those that have an expected outcome
 * in route-expectations.mjs, so the list and the table cannot drift apart. A helper watches the app's own process tree (TCP
 * connections to other machines); it is started first and must show that it
 * can look before the app starts, and its exit code is kept in run.json.
 * No picture of a window or screen is taken.
 * With --offscreen the window is placed outside every display, so it does
 * not appear on screen. Everything the run
 * writes is inside the evidence folder (or the profile folder, when one is
 * named so that a second run can show that stored data survives a restart).
 * At the cap, only this run's own process tree is ended.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { endTree, flag, option, sha256File } from "./run-tools.mjs";
import { requireProofLessons, routesFor } from "./route-expectations.mjs";
import { startWatcher } from "./watch-result.mjs";

async function main() {
  requireProofLessons();
  const exe = path.resolve(option("exe"));
  const beside = flag("content-beside");
  const content = beside ? path.join(path.dirname(exe), "content") : path.resolve(option("content"));
  const product = option("product");
  const routes = routesFor(product).map((entry) => entry.route);
  const evidence = path.resolve(option("evidence"));
  const profile = path.resolve(option("profile", path.join(evidence, "profile")));
  const survey = flag("survey");
  const offscreen = flag("offscreen");
  // A page reports what it shows 2.5 s and 5 s after loading; the dwell must leave room for both.
  const dwell = Number(option("dwell-ms", "7000"));
  const cap = Number(option("cap-seconds", "900"));
  if (dwell < 6500) throw new Error("--dwell-ms must be at least 6500: the second page report comes 5 s after loading");
  if (existsSync(evidence)) throw new Error(`${evidence} exists; each run gets a new evidence folder`);
  for (const [name, file] of [["--exe", exe], ["--content", content]]) {
    if (!existsSync(file)) throw new Error(`${name} not found: ${file}`);
  }
  for (const name of ["tmp", "appdata", "localappdata"]) mkdirSync(path.join(evidence, name), { recursive: true });
  mkdirSync(profile, { recursive: true });
  const pages = path.join(evidence, "pages.txt");
  writeFileSync(pages, `${routes.join("\n")}\n`);

  const env = {
    ...process.env,
    POLKU_PROOF_DIR: evidence,
    POLKU_PROOF_PAGES: pages,
    POLKU_PROOF_DWELL_MS: String(dwell),
    POLKU_PROOF_PROFILE: profile,
    POLKU_CONTENT_DIR: content,
    TMP: path.join(evidence, "tmp"),
    TEMP: path.join(evidence, "tmp"),
    APPDATA: path.join(evidence, "appdata"),
    LOCALAPPDATA: path.join(evidence, "localappdata"),
  };
  // The program's own lookup is the thing under test: no folder is named to it.
  if (beside) delete env.POLKU_CONTENT_DIR;
  if (survey) env.POLKU_PROOF_SURVEY = "1";
  else delete env.POLKU_PROOF_SURVEY;
  if (offscreen) env.POLKU_PROOF_OFFSCREEN = "1";
  else delete env.POLKU_PROOF_OFFSCREEN;
  delete env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;

  // The watch first: without a working watch there is no run.
  const watch = await startWatcher(evidence, env);
  const started = Date.now();
  const app = spawn(exe, [], { env, cwd: evidence, stdio: "ignore" });
  watch.attach(app.pid);
  const run = {
    exe: exe.replaceAll("\\", "/"),
    exeSha256: sha256File(exe),
    content: content.replaceAll("\\", "/"),
    contentBeside: beside,
    product,
    pages: routes,
    profile: profile.replaceAll("\\", "/"),
    survey,
    offscreen,
    dwellMs: dwell,
    capSeconds: cap,
    pid: app.pid,
    startMs: started,
    startUtc: new Date(started).toISOString(),
  };
  writeFileSync(path.join(evidence, "run.json"), `${JSON.stringify(run, null, 1)}\n`);
  console.log(`proof-run: app started, PID ${app.pid}, evidence ${evidence}`);

  let capped = false;
  const timer = setTimeout(() => {
    capped = true;
    endTree(app.pid);
  }, cap * 1000);
  const exit = await new Promise((resolve) => app.on("close", resolve));
  clearTimeout(timer);
  const ended = Date.now();
  const watchExit = await watch.done();
  Object.assign(run, { exit, capped, seconds: Math.round((ended - started) / 1000), endMs: ended, endUtc: new Date(ended).toISOString(), watchExit });
  writeFileSync(path.join(evidence, "run.json"), `${JSON.stringify(run, null, 1)}\n`);
  console.log(JSON.stringify({ exit, capped, seconds: run.seconds, watchExit }));
  if (capped || exit !== 0 || watchExit !== 0) process.exit(1);
}

main().catch((error) => {
  console.error(`proof-run: ${error.message}`);
  process.exit(1);
});
