import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javac") : "javac";
const source = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/DeviceSpeechVoices.java", import.meta.url));
let classes;

before(() => {
  classes = mkdtempSync(join(tmpdir(), "android-device-speech-test-"));
  const probe = join(classes, "VoiceProbe.java");
  writeFileSync(probe, `
package com.omalang.app;

import com.omalang.app.DeviceSpeechVoices.Candidate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public class VoiceProbe {
    public static void main(String[] args) {
        var voices = new ArrayList<>(List.of(
            new Candidate("finnish-local", "fi-FI", false, false),
            new Candidate("finnish-network", "fi-FI", true, false),
            new Candidate("finnish-missing", "fi-FI", false, true),
            new Candidate("generic", "sv", false, false),
            new Candidate("swedish-local", "sv-SE", false, false)));
        if (args.length > 2) Collections.reverse(voices);
        Candidate selected = DeviceSpeechVoices.byName(voices, voice -> voice, args[0], args[1]);
        System.out.println(selected == null ? "unavailable" : selected.name() + " " + selected.lang());
    }
}
`);
  execFileSync(javac, ["-d", classes, source, probe]);
});

after(() => {
  if (classes) rmSync(classes, { recursive: true, force: true });
});

function select(...options) {
  return execFileSync(java, ["-cp", classes, "com.omalang.app.VoiceProbe", ...options], { encoding: "utf8" }).trim();
}

test("rejects a network voice even when it matches the requested language", () => {
  assert.equal(select("fi-FI", "finnish-network"), "unavailable");
});

test("rejects an offline voice whose data is not installed", () => {
  assert.equal(select("fi-FI", "finnish-missing"), "unavailable");
});

test("rejects a voice in another language", () => {
  assert.equal(select("fi-FI", "swedish-local"), "unavailable");
});

test("allows a regional fallback within the requested language", () => {
  assert.equal(select("sv-FI", "generic"), "generic sv");
  assert.equal(select("sv-FI", "swedish-local"), "swedish-local sv-SE");
});

test("selects the same installed voice by name after the engine reorders voices", () => {
  assert.equal(select("fi-FI", "finnish-local"), "finnish-local fi-FI");
  assert.equal(select("fi-FI", "finnish-local", "reverse"), "finnish-local fi-FI");
});
