import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cases = [
  ["0.1.0", null, 100000],
  ["0.1.0", "3", 100003],
  ["0.1.0", "00", 100000],
  ["1.2.3", "99", 100200399],
  ["0.999.999", "99", 99999999],
  ["0.0.0", "1", 1],
  ["0.0.0", "0", "range"],
  ["21.0.0", "0", 2100000000],
  ["21.0.0", "1", "range"],
  ["999999999999999999999.0.0", null, "range"],
  ["0.1", null, "version"],
  ["0.1.0-beta.1", null, "version"],
  ["0.1.0\n", null, "version"],
  ["00.1.0", null, "version"],
  ["0.1000.0", null, "version"],
  ["0.1.1000", null, "version"],
  [null, "0", "version"],
  ["0.1.0", "", "counter"],
  ["0.1.0", "-1", "counter"],
  ["0.1.0", "100", "counter"],
  ["0.1.0", "1.5", "counter"],
  ["0.1.0", " 3", "counter"],
];

test("Gradle computes Play version codes and rejects invalid input", () => {
  const home = process.env.GRADLE_USER_HOME || join(homedir(), ".gradle");
  const wrapper = readFileSync(new URL("../gradle/wrapper/gradle-wrapper.properties", import.meta.url), "utf8");
  const [, distribution] = wrapper.match(/\/(gradle-[\d.]+)-(?:bin|all)\.zip/);
  const [groovy] = globSync(`wrapper/dists/${distribution}-*/*/${distribution}/lib/groovy-*.jar`, { cwd: home });
  assert.ok(groovy, "Run the cached Gradle wrapper before the release version test.");
  const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
  const script = fileURLToPath(new URL("../app/release-version.gradle", import.meta.url));
  const probe = `
    import groovy.json.JsonOutput
    import groovy.json.JsonSlurper
    def ext = new Expando()
    new GroovyShell(new Binding(ext: ext)).evaluate(new File(args[0]))
    def results = new JsonSlurper().parseText(args[1]).collect { version, counter ->
        try {
            ext.playVersionCode(version, counter)
        } catch (IllegalArgumentException error) {
            if (error.message.startsWith('app/package.json version ')) return 'version'
            if (error.message.startsWith('OMALANG_BUILD ')) return 'counter'
            if (error.message.startsWith('Android versionCode ')) return 'range'
            throw error
        }
    }
    println JsonOutput.toJson(results)
  `;
  const classPath = join(home, dirname(groovy), "*");
  const output = execFileSync(java, ["-cp", classPath, "groovy.ui.GroovyMain", "-e", probe, script,
    JSON.stringify(cases.map(([version, counter]) => [version, counter]))], { encoding: "utf8" });
  const results = JSON.parse(output);
  assert.equal(results.length, cases.length);
  for (const [index, actual] of results.entries()) {
    const [version, counter, expected] = cases[index];
    assert.equal(actual, expected, JSON.stringify({ version, counter }));
  }
});
