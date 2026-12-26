/*
 * The connection watch reader: "nothing was seen" must only count when the
 * watch can show that it was looking.
 *
 *   node --test scripts/tauri/watch-result.nodetest.mjs
 *
 * Every case writes a small evidence folder of its own under the test temp
 * folder (POLKU_TEST_TMP, else the system's) and reads it back. Nothing is
 * started and no machine is asked anything.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LIMITS, readWatch } from "./watch-result.mjs";

const ROOT = 1000;
const START = 1_700_000_000_000;
const END = START + 20_000;
const base = process.env.POLKU_TEST_TMP ?? os.tmpdir();
mkdirSync(base, { recursive: true });
const made = [];
test.after(() => {
  for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

/** A complete, valid watch of a 20 s run; `change` edits it before writing. */
function evidence(change = () => {}) {
  const files = {
    watch: [
      { kind: "ready", at: START - 500, machineRows: 400, machineRemote: 90, watcherPid: 77 },
      { kind: "attached", at: START + 20, pid: ROOT },
      ...Array.from({ length: 21 }, (_, i) => ({ kind: "sample", at: START + 30 + i * 1000, tookMs: 700, tree: 6, rows: 400, owned: 0, remote: 0, machineRemote: 90, alive: i < 20 })),
      { kind: "ended", at: END + 800, samples: 21, failedSamples: 0, processes: 4, remoteTcp: 0 },
    ],
    processes: [
      { t: 10, pid: ROOT, parent: 1, name: "ykipolku.exe" },
      { t: 900, pid: 2000, parent: ROOT, name: "msedgewebview2.exe" },
      { t: 900, pid: 2001, parent: 2000, name: "msedgewebview2.exe" },
      { t: 900, pid: 2002, parent: 2000, name: "msedgewebview2.exe" },
    ],
    tcp: null,
  };
  const call = { rootPid: ROOT, appStartMs: START, appEndMs: END, watchExit: 0 };
  change(files, call);
  const folder = mkdtempSync(path.join(base, "watch-"));
  made.push(folder);
  for (const [name, lines] of Object.entries(files)) {
    if (lines === null) continue;
    const text = typeof lines === "string" ? lines : lines.map((line) => JSON.stringify(line)).join("\n") + "\n";
    writeFileSync(path.join(folder, name === "watch" ? "watch.jsonl" : `${name}.jsonl`), text);
  }
  return readWatch(folder, call);
}

/** Makes the receipt say that `count` connections were recorded, seen from the fourth look on. */
function recorded(files, count) {
  files.watch.find((line) => line.kind === "ended").remoteTcp = count;
  files.watch.filter((line) => line.kind === "sample").forEach((line, i) => {
    if (i >= 3) line.remote = count;
  });
}
const CONNECTION = { t: 3000, pid: 2001, remote: "203.0.113.7", port: 443, state: "Established" };

const mentions = (result, part) => result.problems.some((problem) => problem.includes(part));

test("a complete watch with no connection is a clean result", () => {
  const result = evidence();
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  assert.equal(result.engineTcp.length, 0);
  assert.equal(result.facts.samples, 21);
});

test("a complete watch reads a file written by PowerShell (byte order mark)", () => {
  const result = evidence((files) => {
    files.watch = `﻿${files.watch.map((line) => JSON.stringify(line)).join("\r\n")}\r\n`;
  });
  assert.equal(result.ok, true, result.problems.join("; "));
});

test("a connection of the network process is seen and judged; the runtime's own is set apart", () => {
  const result = evidence((files) => {
    files.tcp = [
      { t: 3000, pid: 2001, remote: "203.0.113.7", port: 443, state: "Established" },
      { t: 3500, pid: 2000, remote: "198.51.100.9", port: 443, state: "Established" },
      { t: 4000, pid: ROOT, remote: "192.0.2.5", port: 80, state: "Established" },
    ];
    recorded(files, 3);
  });
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.deepEqual(result.engineTcp.map((c) => c.pid), [2001, ROOT]);
  assert.deepEqual(result.runtimeTcp.map((c) => c.pid), [2000]);
});

// ---- unavailable observation ------------------------------------------------

test("no receipt at all is not a clean result", () => {
  const result = evidence((files) => {
    files.watch = null;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "nothing was observed"));
});

test("an empty evidence folder is not a clean result", () => {
  const result = evidence((files) => {
    files.watch = null;
    files.processes = null;
  });
  assert.equal(result.ok, false);
  assert.ok(result.problems.length >= 3);
});

test("a helper that could not look at start (failed line, exit 2) is not a clean result", () => {
  const result = evidence((files, call) => {
    files.watch = [{ kind: "failed", at: START - 400, stage: "start", message: "Access is denied." }];
    files.processes = null;
    call.watchExit = 2;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "did not end well"));
  assert.ok(mentions(result, "Access is denied"));
});

test("looks that failed are not a clean result, even with a tidy end", () => {
  const result = evidence((files, call) => {
    files.watch = files.watch.map((line, i) => (line.kind === "sample" && i % 2 ? { kind: "sample-error", at: line.at, message: "Get-NetTCPConnection: no such class" } : line));
    const ended = files.watch.find((line) => line.kind === "ended");
    ended.samples = files.watch.filter((line) => line.kind === "sample").length;
    ended.failedSamples = files.watch.filter((line) => line.kind === "sample-error").length;
    call.watchExit = 3;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "look(s) failed"));
  assert.ok(mentions(result, "reported an error"));
});

test("a machine whose connection list is empty for this account gives no control", () => {
  const result = evidence((files) => {
    for (const line of files.watch) if ("machineRemote" in line) line.machineRemote = 0;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "no control"));
});

test("an unknown helper exit code is not a clean result", () => {
  for (const exit of [null, undefined, 1]) {
    const result = evidence((files, call) => {
      call.watchExit = exit;
    });
    assert.equal(result.ok, false, `exit ${exit}`);
  }
});

// ---- interrupted observation --------------------------------------------------

test("a watch that was cut off (no ended line) is not a clean result", () => {
  const result = evidence((files, call) => {
    files.watch = files.watch.filter((line) => line.kind !== "ended").slice(0, 8);
    call.watchExit = null;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "cut off"));
  assert.ok(mentions(result, "before the app ended"));
});

test("a watch that stopped looking early is not a clean result, even with an ended line", () => {
  const result = evidence((files) => {
    const keep = files.watch.filter((line) => line.kind !== "sample" || line.at < START + 9000);
    keep.find((line) => line.kind === "ended").samples = keep.filter((line) => line.kind === "sample").length;
    files.watch = keep;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "before the app ended"));
});

test("a watch that started late is not a clean result", () => {
  const result = evidence((files) => {
    const keep = files.watch.filter((line) => line.kind !== "sample" || line.at > START + LIMITS.leadMs + 1500);
    keep.find((line) => line.kind === "ended").samples = keep.filter((line) => line.kind === "sample").length;
    files.watch = keep;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "after the app started"));
});

test("a gap in the looks is not a clean result", () => {
  const result = evidence((files) => {
    const keep = files.watch.filter((line) => line.kind !== "sample" || line.at < START + 4000 || line.at > START + 4000 + LIMITS.gapMs + 1500);
    keep.find((line) => line.kind === "ended").samples = keep.filter((line) => line.kind === "sample").length;
    files.watch = keep;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "apart"));
});

test("too few looks are no watch", () => {
  const result = evidence((files, call) => {
    const samples = files.watch.filter((line) => line.kind === "sample").slice(0, 3);
    files.watch = [...files.watch.filter((line) => line.kind !== "sample" && line.kind !== "ended"), ...samples, { kind: "ended", at: START + 3500, samples: 3, failedSamples: 0 }];
    call.appEndMs = START + 3200;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "only 3 look(s)"));
});

// ---- observation of the wrong thing --------------------------------------------

test("a watch of another process is not a watch of the app", () => {
  const result = evidence((files) => {
    files.watch.find((line) => line.kind === "attached").pid = 4242;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "not at the app's PID"));
});

test("without the webview's processes, connections cannot be told apart", () => {
  const result = evidence((files) => {
    files.processes = files.processes.slice(0, 1);
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "cannot be told apart"));
});

test("a missing process list is not a clean result", () => {
  const result = evidence((files) => {
    files.processes = null;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "no process list"));
});

test("an unreadable line is not skipped in silence", () => {
  const result = evidence((files) => {
    files.tcp = '{"t":1,"pid":2001,"remote":"203.0.113.7","port":443}\n{"t":2,"pid":20\n';
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "unreadable"));
});

test("unknown start and end times are not a clean result", () => {
  const result = evidence((files, call) => {
    call.appEndMs = undefined;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "times are not known"));
});

// ---- the connection file must be the one the receipt speaks of ----------------
// If the receipt records connections, require a complete connection file.

test("a complete connection file that agrees with the receipt is a clean reading", () => {
  const result = evidence((files) => {
    files.tcp = [CONNECTION];
    recorded(files, 1);
  });
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(result.engineTcp.length, 1);
});

test("the receipt recorded a connection, the connection file is missing: not a clean result", () => {
  const result = evidence((files) => {
    files.tcp = null;
    recorded(files, 1);
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "recorded 1 connection(s) to other machines, but tcp.jsonl is missing"));
  assert.ok(mentions(result, "connection evidence is incomplete"));
});

test("the receipt recorded a connection, the connection file is empty: not a clean result", () => {
  for (const empty of ["", "\n", "\uFEFF\r\n"]) {
    const result = evidence((files) => {
      files.tcp = empty;
      recorded(files, 1);
    });
    assert.equal(result.ok, false, JSON.stringify(empty));
    assert.ok(mentions(result, "but tcp.jsonl is empty"), JSON.stringify(empty));
  }
});

test("the connection file is cut off at a line end (whole lines lost): not a clean result", () => {
  const three = [CONNECTION, { ...CONNECTION, remote: "198.51.100.9" }, { ...CONNECTION, pid: ROOT, remote: "192.0.2.5", port: 80 }];
  for (const kept of [2, 1]) {
    const result = evidence((files) => {
      files.tcp = three.slice(0, kept);
      recorded(files, 3);
    });
    assert.equal(result.ok, false, `${kept} of 3 lines`);
    assert.ok(mentions(result, `recorded 3 connection(s) to other machines, but tcp.jsonl holds ${kept}`), `${kept} of 3 lines`);
  }
});

test("the lost line can be the judged one: the reading is invalid, not 'only the runtime's own'", () => {
  // The receipt recorded two connections; the file kept the runtime's own
  // (PID 2000) and lost the network process's (PID 2001).
  const result = evidence((files) => {
    files.tcp = [{ ...CONNECTION, pid: 2000, remote: "198.51.100.9" }];
    recorded(files, 2);
  });
  assert.equal(result.ok, false);
  assert.equal(result.engineTcp.length, 0, "the judged list alone would look clean");
});

test("a look saw a connection, but the end line and the file say none: not a clean result", () => {
  const result = evidence((files) => {
    files.watch.filter((line) => line.kind === "sample")[5].remote = 1;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "1 look(s) saw a connection to another machine, but tcp.jsonl holds none"));
  assert.ok(mentions(result, "but the receipt recorded none"));
});

test("more connections in the file than the receipt recorded is not a clean result either", () => {
  const result = evidence((files) => {
    files.tcp = [CONNECTION, { ...CONNECTION, remote: "198.51.100.9" }];
    recorded(files, 1);
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "but tcp.jsonl holds 2"));
});

test("a receipt without its counts is not a clean result", () => {
  for (const field of ["remoteTcp", "processes"]) {
    const result = evidence((files) => {
      delete files.watch.find((line) => line.kind === "ended")[field];
    });
    assert.equal(result.ok, false, field);
    assert.ok(mentions(result, "the receipt does not say how many"), field);
  }
  const noCount = evidence((files) => {
    delete files.watch.filter((line) => line.kind === "sample")[2].remote;
  });
  assert.equal(noCount.ok, false);
  assert.ok(mentions(noCount, "a look does not say how many"));
});

test("a connection line without its fields, or named twice, is not a clean result", () => {
  const broken = evidence((files) => {
    files.tcp = [{ t: 3000, pid: 2001 }];
    recorded(files, 1);
  });
  assert.equal(broken.ok, false);
  assert.ok(mentions(broken, "not a connection"));
  const twice = evidence((files) => {
    files.tcp = [CONNECTION, CONNECTION];
    recorded(files, 2);
  });
  assert.equal(twice.ok, false);
  assert.ok(mentions(twice, "names a connection twice"));
});

test("a process list cut off at a line end is not a clean result", () => {
  const result = evidence((files) => {
    files.processes = files.processes.slice(0, 3);
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "recorded 4 process(es), but processes.jsonl holds 3"));
});

test("two sockets to one address are two rows in a look and one recorded connection: that agrees", () => {
  const result = evidence((files) => {
    files.tcp = [{ ...CONNECTION, pid: 2000 }];
    recorded(files, 1);
    files.watch.filter((line) => line.kind === "sample").forEach((line) => {
      if (line.remote) line.remote = 2;
    });
  });
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(result.runtimeTcp.length, 1);
  assert.equal(result.engineTcp.length, 0);
});

test("a receipt that recorded a connection no look ever saw is not a clean result", () => {
  const result = evidence((files) => {
    files.tcp = [CONNECTION];
    files.watch.find((line) => line.kind === "ended").remoteTcp = 1;
  });
  assert.equal(result.ok, false);
  assert.ok(mentions(result, "but no look saw one"));
});
