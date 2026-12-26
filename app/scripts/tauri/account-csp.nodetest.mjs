import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { desktopShellPolicy } from "./desktop-release-policy.mjs";
import { exportEnv } from "./export-web.mjs";

const { app: { security: { csp } } } = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url)));

test("the packaged policy adds only the supplied Supabase origin", () => {
  const origin = "http://127.0.0.1:55421";
  const input = {
    NEXT_PUBLIC_SUPABASE_URL: origin + "/",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture",
  };
  assert.equal(desktopShellPolicy(csp, undefined), csp);
  assert.equal(desktopShellPolicy(csp, input.NEXT_PUBLIC_SUPABASE_URL),
    csp.replace("connect-src 'self';", `connect-src 'self' ${origin};`));
  assert.equal(exportEnv({ ...input, POLKU_DESKTOP_ACCOUNTS: "1" }, "ykipolku").NEXT_PUBLIC_SUPABASE_URL, undefined);
  assert.throws(() => desktopShellPolicy(csp, origin + "/other"), /Invalid desktop Supabase origin/);
  assert.throws(() => desktopShellPolicy(csp, "https://*.example.test"), /Invalid desktop Supabase origin/);
});

test("Omalang desktop export refuses missing course records with or without accounts", () => {
  for (const settings of [{}, { POLKU_DESKTOP_ACCOUNTS: "1" }]) {
    assert.throws(() => exportEnv(settings, "omalang"), /checkSelectors: this step needs files that are not in the public repository/);
  }
});
