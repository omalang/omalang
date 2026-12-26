/**
 * The suite runs in one fixed environment, whatever the host has set.
 *
 * `npm run build:vercel` runs these tests on the build host, where the
 * project's own variables are present (the product, the account service's
 * address and key, and so on). Many modules read them when they load, so a
 * host value changed which product, languages and sync transport the tests
 * met: with NEXT_PUBLIC_POLKU_PRODUCT=ykipolku and the account variables set,
 * 55 tests in 12 files failed while the same tree passed on a plain machine.
 *
 * This file runs before each test file loads its modules and removes every
 * variable the app or its build scripts read. A test that needs one sets it
 * itself (vi.stubEnv), exactly as before; vi.unstubAllEnvs then returns to
 * this cleared state. Controls of the suite itself (UPDATE_ART, UPDATE_ROLES,
 * POLKU_CONTENT_ROOT, VITEST_*) are left alone.
 */

import fs from "node:fs";
import { inject, vi } from "vitest";

declare module "vitest" {
  interface ProvidedContext {
    bundledChromium: string;
  }
}

// Keep an explicit browser or Playwright's own install in preference to host Chrome.
export function defaultChromium(platform = process.platform) {
  const chrome = "/usr/bin/google-chrome-stable";
  if (platform !== "linux" || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || !fs.existsSync(chrome)) return;
  if (!fs.existsSync(inject("bundledChromium"))) process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE = chrome;
}

defaultChromium();

/** Read by the app at run time or by the build chain; not public-prefixed. */
export const PINNED_NAMES = [
  "AUTH_SECRET",
  "GITHUB_TOKEN",
  "PROGRESS_REPO",
  "SUPABASE_SERVICE_ROLE_KEY",
  "POLKU_DEPLOY_TARGET",
  "POLKU_PUBLIC_SAMPLE",
  "POLKU_BUILD_ID_OVERRIDE",
  "POLKU_INDEXABLE",
  "POLKU_OFFLINE",
  "POLKU_TURBOPACK_ROOT",
  "SHELL_MAX_ENCODED_OVERRIDE",
  "VERCEL_GIT_COMMIT_SHA",
  "CF_PAGES_COMMIT_SHA",
] as const;

/** Every build-time public setting: the product, account, audio, reader and feature settings. */
export const PINNED_PREFIX = "NEXT_PUBLIC_";

for (const name of Object.keys(process.env)) {
  if (name.startsWith(PINNED_PREFIX) || (PINNED_NAMES as readonly string[]).includes(name)) {
    delete process.env[name];
  }
}

// vi.waitFor has its own one-second default, independent of testTimeout (#218).
export const WAIT_FOR_TIMEOUT_MS = 5_000;
const rawWaitFor = vi.waitFor.bind(vi);
vi.waitFor = (callback, options) =>
  rawWaitFor(callback, typeof options === "number" || options?.timeout !== undefined
    ? options
    : { ...options, timeout: WAIT_FOR_TIMEOUT_MS });
