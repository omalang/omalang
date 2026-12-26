/*
 * The connection watch, for the proof run and the release check alike:
 * starting the helper (watch-tree.ps1) and reading what it wrote.
 *
 * The rule of this file: "nothing was seen" only counts when the watch can
 * show that it was looking. A missing file, a helper that ended badly, a look
 * that failed, a gap in the looks, or a watch that started late or stopped
 * early are all problems, and a result with problems is NOT a clean result.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { endTree } from "./run-tools.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Limits of a valid watch. A look takes about half a second. */
export const LIMITS = {
  /** The first look must come at most this long after the app started. */
  leadMs: 3000,
  /** Two looks in a row, and the last look and the app's end, at most this far apart. */
  gapMs: 5000,
  /** Fewer looks than this is no watch. */
  minSamples: 5,
};

/** Reads a .jsonl file. Returns { lines, unreadable, missing }. */
export function readJsonLines(file) {
  if (!existsSync(file)) return { lines: [], unreadable: 0, missing: true };
  const lines = [];
  let unreadable = 0;
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const line = raw.replace(/^\uFEFF/, "").trim();
    if (!line) continue;
    try {
      lines.push(JSON.parse(line));
    } catch {
      unreadable += 1;
    }
  }
  return { lines, unreadable, missing: false };
}

/**
 * Starts the watch helper and waits until it has shown that it can look.
 * Rejects when it cannot: then no app should be started at all.
 * Returns { attach(pid), finished (promise of the exit code, null when it had to be ended), stop() }.
 */
export async function startWatcher(evidence, env, { readyMs = 30000 } = {}) {
  if (process.platform !== "win32") throw new Error("the connection watch is written for Windows");
  const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const pidFile = path.join(evidence, "watch-pid.txt");
  const receipt = path.join(evidence, "watch.jsonl");
  const child = spawn(powershell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "watch-tree.ps1"), "-Out", evidence, "-PidFile", pidFile], { env, stdio: "ignore" });
  let exit;
  const finished = new Promise((resolve) => child.on("close", (code) => {
    exit = code;
    resolve(code);
  }));
  const from = Date.now();
  for (;;) {
    const { lines } = readJsonLines(receipt);
    if (lines.some((line) => line.kind === "ready")) break;
    const failed = lines.find((line) => line.kind === "failed");
    if (failed || exit !== undefined || Date.now() - from > readyMs) {
      if (exit === undefined) endTree(child.pid);
      throw new Error(`the connection watch did not start: ${failed?.message ?? (exit !== undefined ? `helper ended with code ${exit}` : `not ready after ${readyMs} ms`)}`);
    }
    await sleep(50);
  }
  return {
    pid: child.pid,
    attach: (pid) => writeFileSync(pidFile, `${pid}\n`),
    /** Waits for the helper's own end; ends it when it does not come. Resolves with its exit code, or null. */
    done: async (waitMs = 20000) => {
      const code = await Promise.race([finished, sleep(waitMs).then(() => undefined)]);
      if (code !== undefined) return code;
      endTree(child.pid);
      return null;
    },
  };
}

/**
 * Reads and validates one watch.
 *   rootPid      the app's PID
 *   appStartMs   when the app was started (ms since 1970)
 *   appEndMs     when the app ended or was ended
 *   watchExit    the helper's exit code (null or undefined when unknown)
 * Returns { ok, problems, facts, processes, tcp, engineTcp, runtimeTcp }.
 * `engineTcp` and `runtimeTcp` are only meaningful when `ok` is true.
 */
export function readWatch(evidence, { rootPid, appStartMs, appEndMs, watchExit }, limits = LIMITS) {
  const problems = [];
  const receipt = readJsonLines(path.join(evidence, "watch.jsonl"));
  const processFile = readJsonLines(path.join(evidence, "processes.jsonl"));
  // No tcp.jsonl is the normal case of a run without a connection: the file
  // is only made for the first connection. So the file alone says nothing:
  // the receipt has to show that the watch was looking, AND the file has to
  // hold exactly the connections the receipt says were recorded (below).
  const tcpFile = readJsonLines(path.join(evidence, "tcp.jsonl"));

  if (receipt.missing) problems.push("no watch receipt (watch.jsonl is missing): nothing was observed");
  for (const [name, file] of [["watch.jsonl", receipt], ["processes.jsonl", processFile], ["tcp.jsonl", tcpFile]]) {
    if (file.unreadable) problems.push(`${name} holds ${file.unreadable} unreadable line(s)`);
  }
  if (watchExit !== 0) problems.push(`the watch helper did not end well (exit code ${watchExit === null || watchExit === undefined ? "unknown" : watchExit})`);

  const of = (kind) => receipt.lines.filter((line) => line.kind === kind);
  const ready = of("ready")[0];
  const attached = of("attached")[0];
  const ended = of("ended")[0];
  const samples = of("sample").filter((line) => Number.isFinite(line.at)).sort((a, b) => a.at - b.at);
  const errors = [...of("sample-error"), ...of("failed")];

  if (!ready) problems.push("the watch never showed that it can look (no ready line)");
  else if (!(ready.machineRows > 0)) problems.push("the watch saw no TCP row on the whole machine: it cannot see connections");
  if (!attached) problems.push("the watch never got the app's PID (no attached line)");
  else if (attached.pid !== rootPid) problems.push(`the watch looked at PID ${attached.pid}, not at the app's PID ${rootPid}`);
  if (!ended) problems.push("the watch was cut off (no ended line)");
  else if (ended.failedSamples !== 0) problems.push(`${ended.failedSamples} look(s) failed`);
  if (errors.length) problems.push(`${errors.length} look(s) reported an error: ${String(errors[0].message ?? "").slice(0, 160)}`);
  if (samples.length < limits.minSamples) problems.push(`only ${samples.length} look(s); at least ${limits.minSamples} are needed`);
  if (ended && Number.isFinite(ended.samples) && ended.samples !== samples.length) problems.push(`the receipt names ${ended.samples} looks but holds ${samples.length}`);

  let lead = null;
  let tail = null;
  let widest = 0;
  if (!Number.isFinite(appStartMs) || !Number.isFinite(appEndMs) || appEndMs < appStartMs) problems.push("the app's start and end times are not known");
  else if (samples.length) {
    lead = samples[0].at - appStartMs;
    tail = appEndMs - samples[samples.length - 1].at;
    for (let i = 1; i < samples.length; i += 1) widest = Math.max(widest, samples[i].at - samples[i - 1].at);
    if (lead > limits.leadMs) problems.push(`the first look came ${lead} ms after the app started (limit ${limits.leadMs} ms)`);
    if (tail > limits.gapMs) problems.push(`the last look came ${tail} ms before the app ended (limit ${limits.gapMs} ms)`);
    if (widest > limits.gapMs) problems.push(`two looks were ${widest} ms apart (limit ${limits.gapMs} ms)`);
  }
  // The control: at some point the watch saw connections to other machines,
  // with their owners, somewhere on this machine. Without it, "none for the
  // app" could also mean "this account sees none at all".
  const machineRemote = Math.max(0, ready?.machineRemote ?? 0, ...samples.map((line) => line.machineRemote ?? 0));
  if (!(machineRemote > 0)) problems.push("the watch saw no connection to another machine anywhere on this machine, so it has no control for 'none'");

  const processes = processFile.lines;
  const tcp = tcpFile.lines;
  if (processFile.missing) problems.push("no process list (processes.jsonl is missing)");
  else if (!processes.some((p) => p.pid === rootPid)) problems.push("the app's own process is not in the process list");
  // The webview's browser process is the direct child of the app; the network
  // process is one of its children.
  const browserPids = new Set(processes.filter((p) => p.parent === rootPid).map((p) => p.pid));
  const engine = processes.filter((p) => browserPids.has(p.parent));
  if (!processFile.missing && (browserPids.size === 0 || engine.length === 0)) problems.push("the webview's processes were not seen under the app, so connections cannot be told apart");
  const known = new Set(processes.map((p) => p.pid));
  if (tcp.some((c) => !known.has(c.pid))) problems.push("a connection is recorded for a process that is not in the process list");

  // Both lists must match the receipt. The helper counts each process and each
  // connection it writes down and puts both counts into its "ended" line, and
  // every look says how many connections to other machines the tree had at
  // that moment. A list that is missing, empty or cut off at a line end while
  // the receipt names more must not read as "fewer" or "none".
  const whole = (value) => Number.isInteger(value) && value >= 0;
  const wellFormed = (c) => Number.isInteger(c.pid) && typeof c.remote === "string" && c.remote.length > 0 && Number.isInteger(c.port);
  if (tcp.some((c) => !wellFormed(c))) problems.push("tcp.jsonl holds a line that is not a connection (pid, remote, port)");
  if (new Set(tcp.map((c) => `${c.pid}|${c.remote}|${c.port}`)).size !== tcp.length) problems.push("tcp.jsonl names a connection twice");
  if (processes.some((p) => !Number.isInteger(p.pid) || !Number.isInteger(p.parent))) problems.push("processes.jsonl holds a line that is not a process (pid, parent)");
  if (new Set(processes.map((p) => p.pid)).size !== processes.length) problems.push("processes.jsonl names a process twice");
  if (ended) {
    if (!whole(ended.remoteTcp)) problems.push("the receipt does not say how many connections it recorded");
    else if (ended.remoteTcp !== tcp.length) {
      const state = tcpFile.missing ? "tcp.jsonl is missing" : tcp.length === 0 ? "tcp.jsonl is empty" : `tcp.jsonl holds ${tcp.length}`;
      problems.push(`the receipt recorded ${ended.remoteTcp} connection(s) to other machines, but ${state}: the connection evidence is incomplete`);
    }
    if (!whole(ended.processes)) problems.push("the receipt does not say how many processes it recorded");
    else if (ended.processes !== processes.length) problems.push(`the receipt recorded ${ended.processes} process(es), but processes.jsonl holds ${processes.length}: the process evidence is incomplete`);
  }
  // A look counts ROWS (two sockets to one address are two rows), while the
  // file and the receipt's count hold each connection once (process, address,
  // port). So the looks cannot give the exact number; they can only say
  // whether there was any connection at all, and that must agree too.
  if (samples.some((line) => !whole(line.remote))) problems.push("a look does not say how many connections to other machines it saw");
  else {
    const looksWith = samples.filter((line) => line.remote > 0).length;
    if (looksWith > 0 && tcp.length === 0) problems.push(`${looksWith} look(s) saw a connection to another machine, but tcp.jsonl holds none: the connection evidence is incomplete`);
    if (looksWith > 0 && ended && ended.remoteTcp === 0) problems.push(`${looksWith} look(s) saw a connection to another machine, but the receipt recorded none`);
    if (looksWith === 0 && ended && ended.remoteTcp > 0) problems.push(`the receipt recorded ${ended.remoteTcp} connection(s), but no look saw one`);
  }

  return {
    ok: problems.length === 0,
    problems,
    facts: { samples: samples.length, firstLookAfterStartMs: lead, lastLookBeforeEndMs: tail, widestGapMs: widest, machineRemote, watchExit: watchExit ?? null, processes: processes.length, connections: tcp.length },
    processes,
    tcp,
    // Connections of the webview's browser process itself (the WebView2
    // runtime's own): recorded, not judged. Everything else in the tree is
    // judged: the app's own process and the webview's child processes, the
    // network process among them.
    runtimeTcp: tcp.filter((c) => browserPids.has(c.pid)),
    engineTcp: tcp.filter((c) => !browserPids.has(c.pid)),
  };
}
