/*
 * Reads the evidence of one proof run and says, check by check, whether the
 * shell did what it must. The app only reports facts; every expectation is
 * here, in one table, outside the app.
 *
 *   node scripts/tauri/proof-verdict.mjs --evidence <folder> --stage <stage folder of the export>
 *        [--product ykipolku|omalang|lab] [--previous <folder of the run before>]
 *
 * Writes verdict.json into the evidence folder and prints a summary. Exit 1
 * when any check fails. A survey run (policy in report-only form) is never a
 * pass: it lists what the real pages would need.
 *
 * Three rules hold throughout:
 *  - a route passes only when it reached the screen that route-expectations.mjs
 *    names for it, not because it has many elements and no error;
 *  - "no connection" only counts when the watch shows that it was looking
 *    (watch-result.mjs); a missing or failed observation is a FAIL;
 *  - an evidence line that cannot be read is a FAIL, never skipped.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { option } from "./run-tools.mjs";
import { judgeRoute, requireProofLessons, routesFor } from "./route-expectations.mjs";
import { readJsonLines, readWatch } from "./watch-result.mjs";

const ORIGIN = "https://polku.localhost";

let unreadable = 0;
const missing = [];
function lines(file, { needed = true } = {}) {
  const read = readJsonLines(file);
  unreadable += read.unreadable;
  if (read.missing && needed) missing.push(path.basename(file));
  return read.lines;
}

const blocked = (value) => typeof value === "string" && value.startsWith("blocked");
const has = (violations, directive) => violations.some((v) => v.startsWith(directive));
const all = (object, test) => Object.values(object).length > 0 && Object.values(object).every(test);

// name -> [what must be true, test(facts, violations, context)]
const EXPECT = {
  // what the page is
  context: ["the one origin, a secure context, no Tauri object for the page", (f) => f.origin === ORIGIN && f.protocol === "https:" && f.secureContext === true && f.subtleCrypto === true && f.tauriGlobal === "undefined"],
  // must be blocked
  "inline-script": ["an inline script without a hash does not run", (f, v) => f.ran === false && has(v.all, "script-src")],
  "inline-handler": ["an inline event handler does not run", (f, v) => f.ran === false && has(v.own, "script-src")],
  eval: ["eval and new Function are refused", (f) => blocked(f.eval) && blocked(f.newFunction)],
  "remote-script": ["a script from another host is refused", (f, v) => f.result === "error" && has(v.own, "script-src")],
  "data-script": ["a data: script is refused", (f, v) => f.result === "error" && f.ran === false && has(v.own, "script-src")],
  "blob-script": ["a blob: script is refused", (f, v) => f.result === "error" && f.ran === false && has(v.own, "script-src")],
  "remote-style": ["a style sheet from another host is refused", (f, v) => f.result === "error" && has(v.own, "style-src")],
  "inline-style-element": ["a style element made by script is refused", (f, v) => f.applied === false && has(v.own, "style-src")],

  "remote-image": ["an image from another host is refused", (f, v) => f.result === "error" && has(v.own, "img-src")],

  "remote-font": ["a font from another host is refused", (f, v) => String(f.result).startsWith("error") && has(v.own, "font-src")],
  "remote-fetch": ["a request to another host is refused", (f, v) => blocked(f.result) && has(v.own, "connect-src")],
  "remote-xhr": ["an XHR to another host is refused", (f, v) => blocked(f.result) && has(v.own, "connect-src")],
  "remote-beacon": ["a beacon to another host is refused", (f, v) => has(v.own, "connect-src")],
  "remote-socket": ["a socket to another host is refused", (f, v) => blocked(f.result) && has(v.own, "connect-src")],
  "remote-frame": ["a frame from another host is refused", (f, v) => has(v.own, "frame-src")],
  "own-frame": ["the app cannot be framed, not even by itself", (f, v) => f.rendered === false && has(v.own, "frame-src")],
  "other-local-origins": ["the other local addresses of the webview are refused", (f) => all(f, blocked)],
  "tauri-bridge": ["no command answers the page", (f) => f.invoke === "absent" || String(f.invoke).startsWith("refused")],
  popup: ["no new window opens", (f) => f.opened === false],
  "blob-worker": ["a blob: worker does not start", (f) => f.started === false],
  "remote-form": ["a form cannot post to another host", (f, v) => f.stillHere === true && has(v.own, "form-action")],
  "remote-navigation": ["the window cannot leave the app", (f, v, c) => f.stillHere === true && c.deniedNavigations.some((url) => url.includes("polku-proof.invalid/navigate"))],
  // The pages need both permissions.
  "inline-style-attribute": ["a style attribute in the page text applies (style-src-attr)", (f) => f.applied === true],
  "data-image": ["a data: image loads (img-src data:)", (f) => f.result === "loaded"],
  // must work
  "own-style-sheet": ["the app's own style sheet applies", (f) => f.applied === true],
  "start-page": ["the start page answers with the policy and the common headers", (f) => f.status === 200 && /default-src 'self'/.test(f.headers["content-security-policy"] ?? "") && f.headers["x-content-type-options"] === "nosniff" && f.headers["x-frame-options"] === "DENY"],
  "start-page-script": ["a script file answers with a policy of its own", (f) => f.src !== null && f.status === 200 && /default-src 'self'/.test(f.headers["content-security-policy"] ?? "")],
  "not-found": ["an unknown page is not found (and is not the start page)", (f) => f.status === 404],
  content: ["Finnish and Swedish content is read from the content folder", (f) => ["fi", "sv"].every((lang) => f[lang].status === 200 && f[lang].json && f[lang].cache === "no-store")],
  "content-range": ["a byte range of a content file is served", (f) => f.status === 206 && f.bytes === 10 && /^bytes 0-9\//.test(f.range ?? "")],
  "content-escape": ["no path leaves the content folder", (f) => all(f, (status) => status === 400 || status === 404)],
  rewrite: ["the worker rewrite serves the same file under the /cloze address", (f) => f.direct === 200 && f.rewritten === 200 && f.sameBytes && f.bytes > 0 && f.url.endsWith("/cloze/sentence-worker.mjs")],
  redirect: ["/reader redirects to /reader/library", (f) => f.status === 200 && f.redirected === true && f.url.endsWith("/reader/library")],
  "family-files": ["exported files below a rewritten family keep their own bytes and type; an exported page there is itself, not the family's shell page", (f, v, c) => {
    const files = Object.entries(f.files);
    const pages = Object.values(f.pages);
    const type = (got, start) => String(got.type ?? "").startsWith(start);
    return files.length >= 4 && pages.length >= 1
      && files.every(([file, got]) => got.status === 200 && c.manifest.get(file)?.sha256 === got.sha256 && c.manifest.get(file)?.bytes === got.bytes && type(got, "text/plain"))
      && pages.every((page) => page.asked.status === 200 && type(page.asked, "text/html") && page.asked.sha256 === page.byFileName.sha256 && page.asked.sha256 !== page.shell.sha256);
  }],
  "dynamic-families": ["every dynamic page family serves its shell page for a member address", (f) => Object.keys(f).length === 9 && all(f, (x) => x.shell === 200 && x.member === 200 && x.sameBytes && x.html)],
  "own-worker": ["a worker starts, reaches the app, and is under the policy too", (f) => f.started === true && f.inside.ownFetch === 200 && blocked(f.inside.remoteFetch) && blocked(f.inside.remoteImport) && blocked(f.inside.eval) && f.inside.origin === ORIGIN],
  "app-worker": ["the app's sentence worker starts as a module", (f) => f.started === true],
  storage: ["stored data can be written and read back", (f) => f.localAfter === true && f.indexedAfter === true && f.cacheAfter === true && f.cookie === true],
};
// Recorded, never a pass or a fail by itself.
const INFORM = ["service-worker"];

function main() {
  requireProofLessons();
  const evidence = path.resolve(option("evidence"));
  const previousDir = option("previous", "");
  const stageDir = path.resolve(option("stage"));
  const run = JSON.parse(readFileSync(path.join(evidence, "run.json"), "utf8"));
  const product = option("product", run.product ?? "");
  const routes = routesFor(product);
  // The staged export's manifest: every file compiled into the program, with size and hash.
  const manifestFile = path.join(stageDir, "manifest.json");
  if (!existsSync(manifestFile)) throw new Error(`no manifest.json in --stage ${stageDir}`);
  const manifest = new Map(JSON.parse(readFileSync(manifestFile, "utf8")).list.map((file) => [`/${file.path}`, file]));

  const requests = lines(path.join(evidence, "requests.jsonl"));
  const reportLines = lines(path.join(evidence, "reports.jsonl"));
  const reports = reportLines.filter((line) => line.report).map((line) => ({ ...line.report, t: line.t }));
  const probe = new Map(reports.filter((r) => r.kind === "probe").map((r) => [r.data.name, r.data]));
  const allViolations = reports.filter((r) => r.kind === "csp-violation");
  const probeViolations = allViolations.filter((r) => r.href.includes("/__proof/")).map((r) => `${r.data.directive} ${r.data.blocked}`);
  const context = { deniedNavigations: requests.filter((r) => r.kind === "navigation-denied").map((r) => r.text), manifest };

  const checks = [];
  const add = (name, pass, what, detail) => checks.push({ name, pass: pass === true, what, detail });

  for (const [name, [what, test]] of Object.entries(EXPECT)) {
    const data = probe.get(name);
    if (!data) {
      add(`probe: ${name}`, false, what, "no report");
      continue;
    }
    let pass = false;
    try {
      pass = test(data.facts, { own: data.violations, all: probeViolations }, context) === true;
    } catch (error) {
      pass = false;
    }
    add(`probe: ${name}`, pass, what, { facts: data.facts, violations: data.violations });
  }
  add("probe: all checks reported", reports.some((r) => r.kind === "probe-done"), "the probe ran to its end", { reported: probe.size, expected: Object.keys(EXPECT).length + INFORM.length });

  // ---- the routes of the plan ---------------------------------------------
  const pathOf = (href) => {
    try {
      return new URL(href).pathname;
    } catch {
      return href;
    }
  };
  const decoded = (value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  // A route owns the time from the driver's navigation to it until the next
  // navigation. Everything judged for a route comes from inside that time.
  const steps = requests.filter((r) => r.kind === "driver-navigate").map((r) => ({ page: r.text, from: r.t }));
  const ends = [...steps.slice(1).map((step) => step.from), Infinity];
  const visited = steps.map((step, index) => ({ ...step, until: ends[index] })).filter((step) => !step.page.startsWith("/__proof/"));
  const sameOrder = visited.length === routes.length && visited.every((step, index) => step.page === routes[index].route);
  add("plan: the driver went through exactly the routes of the table, in order", sameOrder && JSON.stringify(run.pages) === JSON.stringify(routes.map((entry) => entry.route)), "every route with an expectation was visited, and no route without one", { product, visited: visited.length, expected: routes.length, driverErrors: requests.filter((r) => r.kind === "driver-error").map((r) => r.text) });
  add("plan: the driver reported no error", !requests.some((r) => r.kind === "driver-error"), "every navigation was accepted by the window", requests.filter((r) => r.kind === "driver-error").map((r) => r.text));

  const judged = [];
  for (const expected of routes) {
    const step = visited.find((candidate) => candidate.page === expected.route);
    const inside = (r) => step && r.t >= step.from && r.t < step.until;
    const onApp = (r) => !String(r.href ?? "").includes("/__proof/");
    const answerLine = requests.find((r) => r.kind === "request" && inside(r) && decoded(r.path) === decoded(expected.route));
    const loadedReport = reports.filter((r) => r.kind === "page-loaded" && inside(r) && onApp(r)).pop();
    const observed = {
      answer: answerLine ? { status: answerLine.status, resolved: answerLine.resolved, bytes: answerLine.bytes } : null,
      starts: reports.filter((r) => r.kind === "page-start" && inside(r) && onApp(r)).map((r) => pathOf(r.href)),
      loaded: loadedReport ? { seq: loadedReport.data.seq, path: loadedReport.data.path ?? pathOf(loadedReport.href), title: loadedReport.data.title, heading: loadedReport.data.heading, headings: loadedReport.data.headings, text: loadedReport.data.text, elements: loadedReport.data.elements } : null,
      violations: allViolations.filter((r) => inside(r) && onApp(r)).map((r) => `${r.data.directive} ${r.data.blocked}${r.data.sample ? ` [${r.data.sample}]` : ""} (${r.data.disposition})`),
      errors: reports.filter((r) => r.kind === "error" && inside(r) && onApp(r)).map((r) => r.data.message),
    };
    const result = step ? judgeRoute(expected, observed) : { pass: false, problems: ["the driver never went to this route"] };
    judged.push({ route: expected.route, kind: expected.kind, pass: result.pass });
    add(`route: ${expected.route}`, result.pass, `${expected.kind}: ends on ${expected.endsOn}, heading ${expected.heading}${expected.text ? `, text ${expected.text}` : ""}, answered ${expected.status}${expected.file ? ` by ${expected.file}` : ""}; no policy violation, no script error`, { problems: result.problems, observed });
  }

  // ---- the connection watch -----------------------------------------------
  // "No connection" only counts when the watch shows that it was looking.
  const watched = readWatch(evidence, { rootPid: run.pid, appStartMs: run.startMs, appEndMs: run.endMs, watchExit: run.watchExit });
  add("watch: the connection watch ran from the app's start to its end, without a failed look or a gap", watched.ok, "the helper was ready before the app, every look worked, and its receipt covers the whole run", { problems: watched.problems, ...watched.facts });
  // Page requests travel through the webview's network process, a child of the
  // webview's browser process. A connection of the browser process itself is
  // the WebView2 runtime's own (it does not carry page requests); the shell
  // cannot switch it off, so it is recorded, not judged. Every other process
  // of the app's tree is judged.
  const runtimeTcp = watched.runtimeTcp;
  const engineTcp = watched.engineTcp;
  add("network: no process of the app but the WebView2 runtime's own browser process opened a connection to another machine", watched.ok && engineTcp.length === 0, "no page traffic and no background traffic of the engine left the machine (sampled TCP watch of the app's own process tree; only counted when the watch above is valid)", { watchValid: watched.ok, connections: engineTcp });

  // ---- the request log: the second witness --------------------------------
  const served = requests.filter((r) => r.kind === "request");
  const pageAnswers = served.filter((r) => r.type.startsWith("text/html") && r.source === "app");
  add("log: every page answer carries its own policy", pageAnswers.length > 0 && pageAnswers.every((r) => r.ownPolicy && /default-src 'self'/.test(r.policy ?? "")), "each compiled-in page is served with a policy that holds its script hashes", { pages: pageAnswers.length });
  add("log: every answer carries a policy", served.length > 0 && served.every((r) => typeof r.policy === "string" && r.policy.length > 0), "no answer leaves without a policy header", { answers: served.length });
  add("log: no server error", served.length > 0 && served.every((r) => r.status < 500), "the handler never answered 5xx", { worst: Math.max(0, ...served.map((r) => r.status)) });
  add("log: policy is enforced", served.length > 0 && served.every((r) => r.reportOnly === false), "this was an enforcing run, not a survey", { survey: run.survey });
  // B1 as a rule over the whole log: an address that names an exported file
  // (as a static host resolves it: the file, <path>.html, <path>/index.html)
  // is answered by that file, whatever rewrite rule matches the address. A
  // file that is not a page also keeps its exact size (the shell adds nonces
  // to pages, so a page's size may differ).
  const ownFile = (address) => {
    const clean = decoded(address);
    const trimmed = clean.replace(/\/+$/, "");
    const candidates = trimmed === "" ? ["/index.html"] : clean.endsWith("/") ? [`${trimmed}/index.html`, `${trimmed}.html`] : [clean, `${clean}.html`, `${clean}/index.html`];
    return candidates.find((candidate) => manifest.has(candidate)) ?? null;
  };
  const shadowed = [];
  let ownAnswers = 0;
  for (const r of served) {
    if (r.source !== "app" || r.status !== 200 || r.method !== "GET") continue;
    const file = ownFile(r.path);
    if (!file) continue;
    ownAnswers += 1;
    const sizeOk = file.endsWith(".html") || manifest.get(file).bytes === r.bytes;
    if (r.resolved !== file || !sizeOk) shadowed.push({ path: r.path, resolved: r.resolved, expected: file, bytes: r.bytes, expectedBytes: manifest.get(file).bytes });
  }
  const belowFamily = served.filter((r) => r.source === "app" && r.status === 200 && ownFile(r.path) && /^\/(library|pathways|session|grammar\/(checks|concepts|lessons|practice)|reader\/(document|section))\/[^/]+/.test(decoded(r.path))).length;
  add("log: an address that names an exported file is answered by that file", ownAnswers > 100 && belowFamily > 0 && shadowed.length === 0, "no rewrite rule takes the place of an exported file (review B1), over every answer of the run", { answersChecked: ownAnswers, ofThoseBelowARewrittenFamily: belowFamily, wrong: shadowed.slice(0, 10) });
  const shellNote = requests.find((r) => r.kind === "shell")?.text ?? "";
  const compiledFiles = Number(/files=(\d+)/.exec(shellNote)?.[1] ?? 0);
  add("log: the shell started with its files, rules and content", compiledFiles === manifest.size && /rules=[1-9]\d*\+[1-9]/.test(shellNote) && !shellNote.includes("ERROR") && !shellNote.includes("content=none"), "the staged export is compiled in (same number of files as its manifest), the rules parsed, the content folder found", { note: shellNote, manifestFiles: manifest.size });
  add("log: every line of the evidence is readable, and no evidence file is missing", unreadable === 0 && missing.length === 0, "nothing was skipped while reading the evidence", { unreadableLines: unreadable, missingFiles: missing });
  add("run: the app closed by itself", run.exit === 0 && run.capped === false, "exit 0 before the cap", { exit: run.exit, capped: run.capped, seconds: run.seconds });

  // Stored data across a restart.
  if (previousDir) {
    const before = lines(path.join(path.resolve(previousDir), "reports.jsonl")).map((line) => line.report).find((r) => r && r.kind === "probe" && r.data.name === "storage");
    const now = probe.get("storage");
    const token = before?.data.facts.token;
    add("restart: stored data survived", !!token && now?.facts.localBefore === token && now?.facts.indexedBefore === token && now?.facts.cacheBefore === true, "the token written in the run before is read back from local storage, IndexedDB and the cache", { written: token ?? null, localBefore: now?.facts.localBefore ?? null, indexedBefore: now?.facts.indexedBefore ?? null, cacheBefore: now?.facts.cacheBefore ?? null });
  }

  const failed = checks.filter((check) => !check.pass);
  const verdict = {
    status: run.survey ? "SURVEY (never a pass)" : failed.length === 0 ? "PASS" : "FAIL",
    evidence: evidence.replaceAll("\\", "/"),
    product,
    stage: stageDir.replaceAll("\\", "/"),
    exeSha256: run.exeSha256,
    checks: checks.length,
    failed: failed.map((check) => check.name),
    routes: judged,
    watch: { ok: watched.ok, problems: watched.problems, ...watched.facts },
    inform: Object.fromEntries(INFORM.map((name) => [name, probe.get(name)?.facts ?? null])),
    // Connections of the WebView2 runtime's browser process itself: recorded, not judged.
    runtimeTcp,
    remoteTcp: watched.tcp,
    violationsByDirective: Object.entries(allViolations.filter((r) => !r.href.includes("/__proof/")).reduce((acc, r) => {
      const key = `${r.data.directive} ${r.data.blocked}`;
      acc[key] = (acc[key] ?? 0) + 1;
      return acc;
    }, {})),
    detail: checks,
  };
  writeFileSync(path.join(evidence, "verdict.json"), `${JSON.stringify(verdict, (key, value) => (value instanceof RegExp ? String(value) : value), 1)}\n`);
  console.log(`${verdict.status}: ${checks.length - failed.length} of ${checks.length} checks pass`);
  for (const check of failed) {
    console.log(`  FAIL ${check.name}: ${check.what}`);
    for (const problem of check.detail?.problems ?? []) console.log(`         ${problem}`);
  }
  if (verdict.violationsByDirective.length) console.log(`  policy violations on app pages: ${JSON.stringify(verdict.violationsByDirective)}`);
  if (runtimeTcp.length) console.log(`  NOTE connections of the WebView2 runtime's own browser process to other machines: ${runtimeTcp.map((c) => `${c.remote}:${c.port} at ${c.t} ms`).join(", ")}`);
  process.exit(verdict.status === "PASS" ? 0 : 1);
}

main();
