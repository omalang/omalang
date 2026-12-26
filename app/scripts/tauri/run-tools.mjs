/*
 * Small helpers shared by the desktop-shell scripts: arguments, a child
 * process with a wall-clock cap that ends only its own process tree, hashes.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, readFileSync } from "node:fs";

export function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  if (at === -1) {
    if (fallback === undefined) throw new Error(`missing --${name}`);
    return fallback;
  }
  const value = process.argv[at + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`--${name} needs a value`);
  return value;
}

export function flag(name) {
  return process.argv.includes(`--${name}`);
}

export function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

export function needEnv(names) {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`set ${missing.join(", ")} first (every build folder must be named, none defaults to C:)`);
}

/** Ends one process tree by its root PID. Never by name. */
export function endTree(pid) {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/**
 * Runs a command with a wall-clock cap. Output goes to `logFile`. Resolves with
 * { pid, exit, capped, seconds }. On the cap, only this child's tree is ended.
 */
export function runCapped(command, args, { cwd, env, logFile, capSeconds, onStart, logOutput = true }) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const log = logOutput ? createWriteStream(logFile, { flags: "a" }) : null;
    const child = spawn(command, args, { cwd, env, stdio: log ? ["ignore", "pipe", "pipe"] : "ignore", detached: process.platform !== "win32" });
    child.on("error", reject);
    if (log) {
      child.stdout.pipe(log, { end: false });
      child.stderr.pipe(log, { end: false });
    }
    if (onStart) onStart(child.pid);
    let capped = false;
    const timer = setTimeout(() => {
      capped = true;
      endTree(child.pid);
    }, capSeconds * 1000);
    child.on("close", (exit) => {
      clearTimeout(timer);
      log?.end();
      resolve({ pid: child.pid, exit, capped, seconds: Math.round((Date.now() - started) / 1000) });
    });
  });
}
