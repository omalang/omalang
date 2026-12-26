/*
 * `npm run build` must not make a static export (CF-A1, closure B1).
 *
 * next.config.ts makes `next build` a static export when POLKU_DEPLOY_TARGET
 * is "static" or "cloudflare" (STATIC_EXPORT). The public release checks are
 * in the build driver, scripts/build/host-build.mjs: before the build it
 * refuses preview grammar and Reader files without a public licence, and after
 * it removes the owner paths from out/. The driver runs each of its steps
 * itself, by path, and never runs npm's prebuild. So this guard, the first
 * command of package.json `prebuild`, stops only a static target reached
 * through the package's own build, before anything is written. The server
 * build (no target, or "server") goes on exactly as before.
 *
 * The target that counts is the one next.config.ts will see. Before it loads
 * next.config.ts, `next build` adds the project's env files to its environment
 * with @next/env's loadEnvConfig(dir, false), dir being the folder it runs in
 * (next/dist/server/config.js). The guard calls that same function, from the
 * @next/env that next itself loads, the same way, in the folder it runs in;
 * npm runs `prebuild` in the same folder as `next build`. For the production
 * build the loader reads .env.production.local, .env.local (not when NODE_ENV
 * is "test"), .env.production and .env; for each name the first file that
 * sets it wins, and the environment the build inherits wins over every file.
 * The loader's messages are silenced, and the guard prints no value but the
 * target's.
 *
 * It runs whenever this file is run; it exports nothing.
 */
import { createRequire } from 'node:module';

const fromNext = createRequire(createRequire(import.meta.url).resolve('next/package.json'));
const quiet = { info() {}, error() {} };
const target = fromNext('@next/env').loadEnvConfig(process.cwd(), false, quiet).combinedEnv.POLKU_DEPLOY_TARGET;
if (target === 'static' || target === 'cloudflare') {
  console.error(
    `refusing: npm run build with POLKU_DEPLOY_TARGET=${target} skips the public release checks; use npm run build:cloudflare or npm run build:static`,
  );
  process.exit(1);
}
