/*
 * Reads the connection watch of an existing evidence folder again, with the
 * reader as it is now, without starting anything.
 *
 *   node scripts/tauri/watch-recheck.mjs --evidence <folder> [--write]
 *
 * For a proof run or a release check: it takes the app's PID, its start and
 * end and the helper's exit code from run.json, and prints what
 * watch-result.mjs makes of watch.jsonl, processes.jsonl and tcp.jsonl.
 * With --write the result is also kept as watch-recheck.json in the folder.
 * Exit 1 when the watch is not valid or a judged process had a connection.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { flag, option } from "./run-tools.mjs";
import { readWatch } from "./watch-result.mjs";

const evidence = path.resolve(option("evidence"));
const run = JSON.parse(readFileSync(path.join(evidence, "run.json"), "utf8"));
const watched = readWatch(evidence, { rootPid: run.pid, appStartMs: run.startMs, appEndMs: run.endMs, watchExit: run.watchExit });
const result = {
  evidence: evidence.replaceAll("\\", "/"),
  watchValid: watched.ok,
  problems: watched.problems,
  ...watched.facts,
  judgedConnections: watched.engineTcp,
  runtimeConnections: watched.runtimeTcp,
  clean: watched.ok && watched.engineTcp.length === 0,
};
if (flag("write")) writeFileSync(path.join(evidence, "watch-recheck.json"), `${JSON.stringify(result, null, 1)}\n`);
console.log(`${result.clean ? "CLEAN" : "NOT CLEAN"} ${path.basename(evidence)}: watch ${watched.ok ? "valid" : "INVALID"}, ${result.samples} looks, ${result.connections} connection(s) recorded, ${watched.engineTcp.length} of a judged process, ${watched.runtimeTcp.length} of the runtime's own`);
for (const problem of watched.problems) console.log(`  ${problem}`);
process.exit(result.clean ? 0 : 1);
