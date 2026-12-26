/*
 * #2123 (CG-8): the grammar release folders a release carries. Under
 * <content>/<language>/grammar/ the pointer catalog.pointer.json names the one
 * release the app loads (grammarCatalog.ts reads the pointer, then the two
 * files it names: catalog_path and release_receipt_path, both relative to
 * grammar/). Every other entry of grammar/releases/ is an older or a test
 * release: nothing links to it, but a host serves it by its path, and one of
 * them can hold withdrawn sentence ids. This module finds the entries of
 * grammar/releases/ that the pointer does not name and removes them from a
 * release output. The rule is derived from the live pointer, never from a
 * folder name: whatever the pointer names stays, byte for byte.
 *
 * Deleting is only allowed on a layout this module can fully vouch for, and
 * everything is checked for EVERY language before the first removal:
 *   - the pointer is a regular file holding an object whose two paths are
 *     strings and each is releases/<folder>/<file...> (a path outside releases/, or a
 *     file directly under releases/, is an unsupported layout);
 *   - both named paths are walked component by component: every component must
 *     be an exact entry of its folder's listing (a pointer that spells a folder
 *     in another case than the disk does not name it: on a case-insensitive
 *     volume it would pass lstat while the removal plan, built from the
 *     listing, deleted the pointed folder), none may be a link or junction
 *     (a link inside the retained folder could lead to a sibling release), the
 *     folder and every intermediate component must be folders and the last one
 *     a regular file; so the set to keep is never empty, dangling or aliased;
 *   - the content folder, <language>, grammar and releases are real folders,
 *     not links or junctions (each level is read with lstat), and so are the
 *     folders the caller names above the content folder (options.realFolders: an
 *     export's out/ or a Vercel copy's public/): a link there, or at
 *     grammar/releases, would make rm delete the SOURCE's own entries;
 *   - no entry that would be removed is, or holds, a link.
 * Any other case refuses and removes nothing. Messages are fixed texts with
 * language codes and counts: no path, folder name or file name, and no raw
 * system error text, ever reaches a log. Read with the real `fs`; only removal
 * goes through the caller's `rm`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { assertPlainContentEntry, preflightSentenceObjectFolders, PruneError, pruneErrorMessage } from './sentence-objects.mjs';

const LANGUAGE_CODE = /^[a-z]{2,3}$/;

function refuse(language, text) {
  throw new PruneError(language ? `${language}: ${text}` : text);
}

/** lstat, or null when the path does not exist; any other failure refuses with a fixed text. */
function lstatOrNull(target, language) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    return refuse(language, 'grammar metadata could not be read (code metadata-failed, count 1)');
  }
}

function listing(dir, language) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return refuse(language, 'grammar entries could not be listed (code listing-failed, count 1)');
  }
}

/**
 * Walk parts under baseDir one component at a time: each must be an exact entry of its folder's listing, none may be a
 * link or junction, every one but the last must be a folder and the last must be of the given kind.
 */
function assertExactPath(baseDir, parts, kind, language, missing) {
  let dir = baseDir;
  parts.forEach((part, index) => {
    if (!listing(dir, language).includes(part)) refuse(language, missing);
    const next = path.join(dir, part);
    const st = lstatOrNull(next, language);
    if (!st) refuse(language, missing);
    if (st.isSymbolicLink()) refuse(language, 'a link in a path the grammar pointer names (code linked-or-special, count 1)');
    const wantFile = kind === 'file' && index === parts.length - 1;
    if (wantFile ? !st.isFile() : !st.isDirectory()) refuse(language, missing);
    dir = next;
  });
}

/** The pointer's two paths, split into segments, and the release folders they name. */
function readPointer(grammarDir, language) {
  const file = path.join(grammarDir, 'catalog.pointer.json');
  const st = lstatOrNull(file, language);
  const invalid = 'the grammar pointer catalog.pointer.json is missing or not JSON';
  if (!st || !st.isFile()) return refuse(language, invalid);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return refuse(language, 'the grammar pointer could not be read (code read-failed, count 1)');
  }
  let pointer;
  try {
    pointer = JSON.parse(text);
  } catch {
    return refuse(language, invalid);
  }
  if (!pointer || typeof pointer !== 'object' || Array.isArray(pointer)) return refuse(language, 'the grammar pointer is not an object');
  const named = new Set();
  const files = [];
  for (const field of ['catalog_path', 'release_receipt_path']) {
    const value = pointer[field];
    if (typeof value !== 'string' || value === '') return refuse(language, `the grammar pointer ${field} is not a path under grammar/`);
    const parts = value.split('/');
    if (parts.length < 3 || parts[0] !== 'releases') {
      return refuse(language, `the grammar pointer ${field} is not a file inside a release folder of releases/ (unsupported layout)`);
    }
    named.add(parts[1]);
    files.push(parts);
  }
  return { named, files };
}

/** The folder names of grammar/releases/ the pointer names (through catalog_path or release_receipt_path); never empty. */
export function namedGrammarReleases(grammarDir) {
  return readPointer(grammarDir, '').named;
}

/** Walk a folder that would be removed: a link anywhere in it, or an entry that cannot be read, refuses. */
function assertNoLinks(target, language) {
  const st = lstatOrNull(target, language);
  if (!st) return;
  if (st.isSymbolicLink()) refuse(language, 'a link inside a grammar release entry that would be removed (code linked-or-special, count 1)');
  assertPlainContentEntry(st);
  if (st.isFile()) return;
  for (const name of listing(target, language)) assertNoLinks(path.join(target, name), language);
}

/**
 * Per language that has a grammar/releases entry: its entries and the ones the pointer does not name. Everything the
 * module needs to vouch for the layout is checked here, for every language, before a caller removes anything.
 * @param {string} contentDir
 * @param {{ realFolders?: string[] }} [options] realFolders: folders above the content folder that must not be links
 * @returns {{ language: string, entries: number, unpointed: string[] }[]}
 */
export function grammarReleaseLayers(contentDir, options = {}) {
  for (const folder of options.realFolders ?? []) {
    const above = lstatOrNull(folder, '');
    if (above && above.isSymbolicLink()) refuse('', 'a folder above the content folder is a link (code linked-or-special, count 1)');
  }
  const top = lstatOrNull(contentDir, '');
  if (!top) return [];
  if (top.isSymbolicLink() || !top.isDirectory()) refuse('', 'the content folder is not a real folder (code linked-or-special, count 1)');
  const layers = [];
  for (const name of listing(contentDir, '').sort()) {
    const dir = path.join(contentDir, name);
    const st = lstatOrNull(dir, '');
    if (!st) continue;
    assertPlainContentEntry(st);
    if (st.isFile()) continue;
    const grammar = path.join(dir, 'grammar');
    const releases = path.join(grammar, 'releases');
    const grammarStat = lstatOrNull(grammar, '');
    if (!grammarStat) continue;
    if (!LANGUAGE_CODE.test(name)) {
      if (lstatOrNull(releases, '')) refuse('', 'a content folder that is not a language code holds grammar/releases');
      continue;
    }
    if (grammarStat.isSymbolicLink()) refuse(name, 'grammar is a link (code linked-or-special, count 1)');
    const releasesStat = lstatOrNull(releases, name);
    if (!releasesStat) continue;
    if (releasesStat.isSymbolicLink() || !releasesStat.isDirectory()) refuse(name, 'grammar/releases is a link or not a folder (code linked-or-special, count 1)');
    const { named, files } = readPointer(grammar, name);
    const names = listing(releases, name);
    for (const keep of named) assertExactPath(grammar, ['releases', keep], 'folder', name, 'the grammar pointer names a release folder that is not there');
    for (const parts of files) assertExactPath(grammar, parts, 'file', name, 'the grammar pointer names a release file that is not there');
    const unpointed = names.filter((entry) => !named.has(entry)).sort();
    for (const entry of unpointed) assertNoLinks(path.join(releases, entry), name);
    layers.push({ language: name, entries: names.length, unpointed });
  }
  return layers;
}

/**
 * The read only preflight BOTH Vercel prunes share (the sentence prune of CG-6 and the grammar prune): nothing may be
 * removed by either before this has passed. It checks the folders above the content folder and the content folder, every
 * language folder, the sentence folders the sentence prune walks (<language>/sentences and its objects folder) and the
 * whole grammar layout of every language (grammarReleaseLayers). A link anywhere on those paths refuses.
 * @param {string} contentDir
 * @param {{ realFolders?: string[] }} [options]
 */
export function preflightPruneInput(contentDir, options = {}) {
  grammarReleaseLayers(contentDir, options);
  preflightSentenceObjectFolders(contentDir);
}

function summary(layers) {
  return layers
    .filter((layer) => layer.unpointed.length > 0)
    .map((layer) => `${layer.language}: ${layer.unpointed.length}`)
    .join('; ');
}

/** One line per problem, empty when every entry of grammar/releases/ is named by its pointer (read only; for a stage). */
export function unpointedReleaseProblems(contentDir) {
  try {
    const count = grammarReleaseLayers(contentDir).reduce((total, layer) => total + layer.unpointed.length, 0);
    return count ? [`grammar release folders the pointer does not name (code grammar-unpointed, count ${count})`] : [];
  } catch (error) {
    const problem = pruneErrorMessage(error);
    return [`grammar releases could not be checked: ${problem}${problem.includes('code ') ? '' : ' (code scan-failed, count 1)'}`];
  }
}

/**
 * Remove every entry of grammar/releases/ the pointer does not name, rescan, and throw when any is left or a removal failed.
 * The layout of every language is checked first (grammarReleaseLayers); when it cannot be vouched for, rm is never called.
 * A removal that throws does not stop the others; the failure is counted, its text is not kept.
 * @param {string} contentDir
 * @param {(target: string) => void} rm removes a file or a folder with everything in it
 * @param {{ realFolders?: string[] }} [options]
 * @returns {{ language: string, removed: number }[]} the languages that lost entries
 */
export function pruneUnpointedReleases(contentDir, rm, options = {}) {
  const removed = [];
  let failed = 0;
  for (const layer of grammarReleaseLayers(contentDir, options)) {
    let count = 0;
    for (const name of layer.unpointed) {
      try {
        rm(path.join(contentDir, layer.language, 'grammar', 'releases', name));
        count += 1;
      } catch {
        failed += 1;
      }
    }
    if (count > 0) removed.push({ language: layer.language, removed: count });
  }
  const left = summary(grammarReleaseLayers(contentDir, options));
  const problems = [];
  if (left) problems.push(`grammar release folders the pointer does not name are left (${left})`);
  if (failed > 0) problems.push(`grammar releases could not be removed (code removal-failed, count ${failed})`);
  if (problems.length > 0) throw new PruneError(problems.join('; '));
  return removed;
}
