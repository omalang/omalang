/*
 * Prove app/public holds exactly the commit before a public release build
 * (CF-A1). Next copies public/ into out/ whole, so an untracked or ignored
 * file there (a private book's sections, a local owner export, a stray file in
 * a generated folder) or a changed tracked file would be published.
 *
 * Nothing is exempt, not even a file an earlier build wrote (app-shell-sw.js,
 * sections/catalogue.json, content/<lang>/release-size.*.json,
 * content/<lang>/release-files/): the build writes those itself from the
 * commit. So run this on a fresh worktree of the commit, before any build step;
 * after a build it names the generated files, by design.
 *
 * Git's three listings say nothing about a tracked file the index marks
 * skip-worktree (a sparse checkout) or assume-unchanged: such a file can be
 * absent or different on disk while all three are empty. So every tracked file
 * under public/ must also be a plain index entry (`git ls-files -v` tag H) and
 * be present on disk.
 *
 * Git is the program named by POLKU_GIT (an absolute path); it is never looked
 * up on PATH. Run from app/:
 *   node scripts/build/check-public-tree.mjs
 * Exit 0 when public/ matches the commit, 1 otherwise.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The most output one git listing may give (CF-A1). spawnSync's default is
 * 1 MiB, and a full public/ listing can be larger, which ends it with ENOBUFS.
 * 256 MiB is far above that.
 */
export const GIT_LISTING_MAX_BUFFER = 256 * 1024 * 1024;

/** Why a git listing failed: its stderr, the spawn or transport error (code and message), the signal and the exit status. */
function gitFailure(result) {
  if (!result) return 'no result';
  const details = [];
  const stderr = typeof result.stderr === 'string' ? result.stderr.trim() : '';
  if (stderr) details.push(stderr);
  if (result.error) details.push(`${result.error.code ?? 'error'}: ${result.error.message}`);
  if (result.signal) details.push(`signal ${result.signal}`);
  if (Number.isInteger(result.status) && result.status !== 0) details.push(`exit ${result.status}`);
  return details.join('; ');
}

/** What git lists under public/, paths relative to appRoot with forward slashes. */
export function gitListings(appRoot, git, spawn = spawnSync) {
  const run = (args) => {
    const result = spawn(git, args, {
      cwd: appRoot,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: GIT_LISTING_MAX_BUFFER,
      env: { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' },
    });
    if (!result || result.error || result.status !== 0) {
      const detail = gitFailure(result);
      throw new Error(`git ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`);
    }
    return String(result.stdout).split('\0').filter((entry) => entry !== '');
  };
  return {
    untracked: run(['ls-files', '-z', '--others', '--', 'public']),
    changed: run(['ls-files', '-z', '--modified', '--deleted', '--', 'public']),
    staged: run(['diff-index', '--cached', '--name-only', '-z', '--relative', 'HEAD', '--', 'public']),
    index: run(['ls-files', '-z', '-v', '--', 'public']),
  };
}

/** One line per file that keeps public/ from matching the commit, sorted. */
export function publicTreeProblems({ untracked, changed, staged }) {
  const problems = untracked.map((file) => `untracked or ignored: ${file}`);
  for (const file of new Set([...changed, ...staged])) {
    problems.push(`changed from the commit: ${file}`);
  }
  return problems.sort();
}

/** Whether something, even a broken link, has this name on disk. */
const onDisk = (file) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;

/**
 * One line per tracked public file git cannot vouch for (CF-A1). `index` is
 * `git ls-files -z -v -- public`: each entry is a tag, a space and the path.
 * Only tag H is a plain index entry; S (skip-worktree, a sparse checkout), a
 * lower-case tag (assume-unchanged) or M (unmerged) leaves the three listings
 * blind to that file. Every tracked file must also be present on disk
 * (`present`: onDisk; tests pass a stand-in).
 */
export function indexProblems(appRoot, index, present = onDisk) {
  const problems = [];
  for (const entry of index) {
    const tag = entry.slice(0, 1);
    const file = entry.slice(2);
    if (tag !== 'H') problems.push(`not verifiable from the index (tag ${tag}): ${file}`);
    if (!present(path.join(appRoot, file))) problems.push(`missing on disk: ${file}`);
  }
  return problems;
}

export function main({ appRoot = process.cwd(), git = process.env.POLKU_GIT, spawn = spawnSync, present = onDisk } = {}) {
  if (typeof git !== 'string' || !path.isAbsolute(git) || !fs.existsSync(git)) {
    console.error('POLKU_GIT must be the absolute path of the git program');
    return 1;
  }
  const listings = gitListings(appRoot, git, spawn);
  const problems = [...publicTreeProblems(listings), ...indexProblems(appRoot, listings.index, present)].sort();
  if (problems.length > 0) {
    for (const problem of problems) console.error(`public/ is not the commit: ${problem}`);
    return 1;
  }
  console.log('public/ matches the commit');
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
