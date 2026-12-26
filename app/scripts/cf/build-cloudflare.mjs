/*
 * Build the Cloudflare Pages static export.
 *
 * Thin entry point for the shared host-build driver: ordered content
 * generation, Next export, the existing postbuild app-shell step, the
 * generated worker copy, and Pages _headers/_redirects all live in the
 * shared runner. Run from app/ as `node scripts/cf/build-cloudflare.mjs`.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { hostBuildMessage, runHostBuild } from '../build/host-build.mjs';
import { devBuildValuesFile } from '../build/dev-build-values.mjs';

export async function main(options = {}) {
  return runHostBuild('cloudflare', { ...options, resolveDevValuesFile: devBuildValuesFile });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(hostBuildMessage(error));
    process.exitCode =
      error &&
      Number.isInteger(error.exitCode) &&
      error.exitCode !== 0
        ? error.exitCode
        : 1;
  });
}
