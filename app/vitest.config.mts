import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { configDefaults, defineConfig } from "vitest/config";

// Where Vite and Vitest keep their cache. Left alone it is node_modules/.vite, and a worktree reaches
// node_modules through a junction, so every worktree would write into one folder outside itself. Each
// tree gets its own folder here (ignored by git); POLKU_VITE_CACHE_DIR names another one, and a task
// config that merges its own cacheDir over this config still wins.
const cacheDir = process.env.POLKU_VITE_CACHE_DIR?.trim() || fileURLToPath(new URL("./.vite-cache", import.meta.url));

// Limit contention on busy hosts while leaving one core free on smaller runners (#218).
const maxWorkers = Math.min(8, Math.max(1, availableParallelism() - 1));

// Minimal config: map the app's `@/` path alias for vitest. Most suites
// vi.mock their aliased imports (hoisted past resolution), so the gap only
// surfaces when a test exercises a component whose aliased import is real.
export default defineConfig({
  cacheDir,
  test: {
    // Resolve the bundled path once. Loading Playwright in every isolated suite is expensive.
    provide: { bundledChromium: chromium.executablePath() },
    maxWorkers,
    testTimeout: 15_000,
    hookTimeout: 15_000,
    // One fixed environment for every test file, whatever the host has set (see vitest.setup.ts).
    setupFiles: ["./vitest.setup.ts"],
    // The Android tests run with `node --test`, not vitest.
    exclude: [...configDefaults.exclude, "android/**"],
  },
  resolve: {
    alias: {
      "@/shell": fileURLToPath(new URL("./src/components", import.meta.url)),
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
