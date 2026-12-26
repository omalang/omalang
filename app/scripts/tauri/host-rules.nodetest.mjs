/*
 * The build-time check of the export's rule files must agree with what the
 * shell's parser (app/src-tauri/src/rules.rs) accepts and refuses. The cases
 * are the same as in the Rust unit tests.
 * Run with `node --test scripts/tauri/host-rules.nodetest.mjs` from app/.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pagesHeadersFile, pagesRedirectsFile, SHELL_REWRITES } from "../../hosting-rules.mjs";
import { checkHeaders, checkRedirects } from "./host-rules.mjs";

test("the export's own rule files are accepted", () => {
  assert.deepEqual(checkRedirects(pagesRedirectsFile(SHELL_REWRITES)), []);
  assert.deepEqual(checkHeaders(pagesHeadersFile(false)), []);
  assert.deepEqual(checkRedirects("# note\n\n/old /new\n"), []);
  assert.deepEqual(checkHeaders("# note\n/*\n  # inner note\n  X-A: 1\n"), []);
});

test("redirect lines the shell cannot read are problems", () => {
  for (const bad of [
    "/a https://example.org/ 302",
    "/a //example.org/ 302",
    "/a /b/:splat 200",
    "/a /b/* 200",
    "/a /b 404",
    "/a /b 200 extra",
    "/a",
    "a /b 200",
    "/a/*/b/* /c 200",
    "/a /b abc",
  ]) {
    assert.equal(checkRedirects(bad).length, 1, bad);
  }
});

test("header lines the shell cannot read are problems", () => {
  for (const bad of [
    "  X-A: 1\n",
    "/*\n  no colon here\n",
    "/*\n  Bad Name: 1\n",
    "/*\n  X-A: café\n",
    "https://example.org/*\n  X-A: 1\n",
    "/*\n  ! X-A\n",
  ]) {
    assert.equal(checkHeaders(bad).length, 1, JSON.stringify(bad));
  }
});
