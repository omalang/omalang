import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { pagesRedirectsFile, SHELL_REWRITES } from "../../hosting-rules.mjs";

const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javac") : "javac";
const matcher = fileURLToPath(new URL("../app/src/main/java/com/omalang/app/StaticRoutes.java", import.meta.url));
const exportedRules = pagesRedirectsFile(SHELL_REWRITES);
let classes;

before(() => {
  classes = mkdtempSync(join(tmpdir(), "android-route-test-"));
  const probe = join(classes, "RouteProbe.java");
  writeFileSync(probe, `
package com.omalang.app;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;

public class RouteProbe {
    public static void main(String[] args) throws Exception {
        List<String> assets = Arrays.asList(args[0].split(","));
        try (BufferedReader input = new BufferedReader(
                new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            StaticRoutes routes = StaticRoutes.parse(input);
            for (int i = 1; i < args.length; i++) {
                String path = args[i];
                if (!StaticRoutes.isLocalPath(path)) {
                    System.out.println("400");
                    continue;
                }
                StaticRoutes.Rule rule = routes.match(path);
                if (rule != null && rule.isRedirect()) {
                    System.out.println(rule.status + " " + rule.destination);
                    continue;
                }
                String asset = StaticRoutes.resolveAsset(path, rule, assets::contains);
                System.out.println(asset == null ? "404" : "200 " + asset);
            }
        }
    }
}
`);
  execFileSync(javac, ["-d", classes, matcher, probe]);
});

after(() => {
  if (classes) rmSync(classes, { recursive: true, force: true });
});

function resolve(rules, assets, ...paths) {
  return execFileSync(java, ["-cp", classes, "com.omalang.app.RouteProbe", assets.join(","), ...paths],
    { input: rules, encoding: "utf8" }).trimEnd().split(/\r?\n/);
}

test("all emitted rules resolve their destinations, including reader payloads and the worker", () => {
  const cases = exportedRules.trim().split("\n").map(line => {
    const [source, target, status] = line.split(/\s+/);
    const asset = target.endsWith("/__shell") ? target + ".html" : target;
    return {
      path: source.replace("*", "päivää"),
      asset,
      expected: status === "200" ? `200 ${asset}` : `${status} ${target}`,
    };
  });

  assert.deepEqual(resolve(exportedRules, cases.map(row => row.asset), ...cases.map(row => row.path)),
    cases.map(row => row.expected));
});

test("exported assets take precedence over a 200 rewrite", () => {
  assert.deepEqual(resolve(exportedRules,
    ["/session/__shell.html", "/session/real/index.html", "/session/real.txt"],
    "/session/real", "/session/real.txt", "/session/other"),
  ["200 /session/real/index.html", "200 /session/real.txt", "200 /session/__shell.html"]);
});

test("a family member's data comes from the shell, a list page's from its own files", () => {
  assert.deepEqual(resolve(exportedRules,
    ["/pathways/__shell.txt", "/pathways/__shell/__next._tree.txt", "/pathways/__shell/__next-page-segment.txt",
      "/pathways/__next._tree.txt", "/pathways/browse.txt"],
    "/pathways/work.txt", "/pathways/work/__next._tree.txt", "/pathways/work/__next.pathways.$d$pathwayId.__PAGE__.txt",
    "/pathways/__next._tree.txt", "/pathways/browse.txt"),
  ["200 /pathways/__shell.txt", "200 /pathways/__shell/__next._tree.txt", "200 /pathways/__shell/__next-page-segment.txt",
    "200 /pathways/__next._tree.txt", "200 /pathways/browse.txt"]);
});

test("redirects take precedence over both exported assets and rewrites", () => {
  assert.deepEqual(resolve(exportedRules, ["/reader.html", "/pathways/browse.html"], "/reader", "/pathways/browse"),
    ["302 /reader/library", "302 /pathways"]);
});

test("root and clean URLs resolve static HTML and unknown paths return 404", () => {
  assert.deepEqual(resolve(exportedRules, ["/index.html", "/settings.html", "/a.html", "/a/index.html"],
    "/", "/settings", "/settings/", "/a", "/a/", "/missing", "/missing.js", "/sessions/other", "/session/missing"),
    ["200 /index.html", "200 /settings.html", "200 /settings.html", "200 /a.html", "200 /a/index.html",
      "404", "404", "404", "404"]);
});

test("rule order, default status and an empty or nested splat", () => {
  const fixture = "# Notes\r\n\r\n/old /new\r\n/rewrite/* /first 200\n/rewrite/a /later 302\n";
  assert.deepEqual(resolve(fixture, ["/first.html"], "/old", "/rewrite/", "/rewrite/a", "/rewrite/a/b"),
    ["302 /new", "200 /first.html", "200 /first.html", "200 /first.html"]);
});

test("named placeholders and literal punctuation in a pattern", () => {
  const fixture = "/sample/:lang/next.$tree.txt /tree.txt 200\n";
  assert.deepEqual(resolve(fixture, ["/tree.txt"],
    "/sample/fi/next.$tree.txt", "/sample/fi/extra/next.$tree.txt", "/sample/fi/nextX$tree.txt"),
    ["200 /tree.txt", "404", "404"]);
});

test("invalid paths cannot resolve assets", () => {
  assert.deepEqual(resolve(exportedRules, ["/index.html"], "//index.html", "/a/../index.html", "/a/./index.html",
    "/a\\index.html", "/a//index.html", "/a\u007f/index.html"),
    ["400", "400", "400", "400", "400", "400"]);
});

test("unsupported rule lines fail to parse", () => {
  for (const fixture of ["/a /b 404", "/a https://example.invalid/", "/a //elsewhere/", "/a /* 200", "/a/*/* /b 200"]) {
    const result = spawnSync(java, ["-cp", classes, "com.omalang.app.RouteProbe", "", "/a"],
      { input: fixture, encoding: "utf8" });
    assert.equal(result.status, 1, fixture);
    assert.match(result.stderr, /_redirects .* at line 1/);
  }
});
