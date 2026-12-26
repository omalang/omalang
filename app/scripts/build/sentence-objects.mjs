/*
 * #2123 (CG-5): the sentence objects a release carries. Under
 * <content>/<language>/sentences/ the pointer manifest.json names a root, and
 * the objects the root names (directly or through other objects) are the
 * only ones a learner's app ever asks for. Older publications are kept in the
 * source tree (publishing is additive) and every host serves them by hash.
 * This module finds the files of objects/ that the root does not name, and
 * removes them from a release output. It never changes a reachable object and
 * never writes the source tree (the callers pass an export or a throwaway
 * copy). Read with the real `fs`; only removal goes through the caller's `rm`.
 */
import fs from 'node:fs';
import path from 'node:path';

const HEX64 = /^[0-9a-f]{64}$/;
export const LANGUAGE_CODE = /^[a-z]{2,3}$/;

// Only diagnostics constructed by the prune modules may cross a release boundary.
export class PruneError extends Error {}

export function pruneErrorMessage(error) {
  return error instanceof PruneError ? error.message : 'code scan-failed, count 1';
}

export function assertPlainContentEntry(stats) {
  if (stats.isSymbolicLink() || (!stats.isFile() && !stats.isDirectory())) {
    throw new PruneError('code linked-or-special, count 1');
  }
}

function metadata(file, optional = true) {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: !optional });
  } catch {
    throw new PruneError('sentence metadata could not be read (code metadata-failed, count 1)');
  }
}

function listing(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    throw new PruneError('sentence entries could not be listed (code listing-failed, count 1)');
  }
}

// A language label is used in diagnostics only after this check. Plain
// files at the content root are never probed for children.
export function sentenceLayerFolders(contentDir) {
  if (!metadata(contentDir)?.isDirectory()) return [];
  const layers = [];
  for (const language of listing(contentDir)) {
    const dir = path.join(contentDir, language);
    const entry = metadata(dir, false);
    assertPlainContentEntry(entry);
    if (entry.isFile()) continue;
    const sentences = path.join(dir, 'sentences');
    const info = metadata(sentences);
    if (!info) continue;
    assertPlainContentEntry(info);
    if (info.isFile()) continue;
    if (!LANGUAGE_CODE.test(language)) {
      throw new PruneError('sentence layer refused (code invalid-language, count 1)');
    }
    layers.push({ language, sentences });
  }
  return layers;
}

function objectFolder(sentences) {
  const objects = path.join(sentences, 'objects');
  const info = metadata(objects);
  if (!info) return null;
  assertPlainContentEntry(info);
  if (!info.isDirectory()) throw new PruneError('sentence objects entry refused (code not-a-folder, count 1)');
  return objects;
}

export function preflightSentenceObjectFolders(contentDir) {
  for (const { sentences } of sentenceLayerFolders(contentDir)) objectFolder(sentences);
}

export function sentenceOrdinalLanguages(contentDir) {
  return sentenceLayerFolders(contentDir)
    .filter(({ sentences }) => metadata(path.join(sentences, 'ordinals.json')))
    .map(({ language }) => language);
}

function readJson(file, invalid) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new PruneError('sentence file could not be read (code read-failed, count 1)');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new PruneError(invalid);
  }
}

function addresses(node, found) {
  if (Array.isArray(node)) {
    for (const value of node) addresses(value, found);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (HEX64.test(key)) found.add(key);
      addresses(value, found);
    }
  } else if (typeof node === 'string' && HEX64.test(node)) {
    found.add(node);
  }
}

/** The file names (`<hash>.json`) of objects/ that the pointer's root names, directly or through other objects. */
export function reachableObjectNames(sentencesDir) {
  const file = path.join(sentencesDir, 'manifest.json');
  const invalidPointer = 'the sentence pointer manifest.json is missing or not JSON';
  if (!metadata(file)) throw new PruneError(invalidPointer);
  const pointer = readJson(file, invalidPointer);
  if (!pointer || typeof pointer !== 'object') throw new PruneError('the sentence pointer is not an object');
  const pending = new Set();
  addresses(pointer.root_document ?? {}, pending);
  if (typeof pointer.root === 'string' && HEX64.test(pointer.root)) pending.add(pointer.root);
  const seen = new Set();
  const names = new Set();
  while (pending.size > 0) {
    const [address] = pending;
    pending.delete(address);
    if (seen.has(address)) continue;
    seen.add(address);
    const file = path.join(sentencesDir, 'objects', `${address}.json`);
    if (!metadata(file)) continue;
    names.add(`${address}.json`);
    const document = readJson(file, 'a sentence object the root names is not JSON');
    addresses(document, pending);
  }
  return names;
}

/**
 * Per language that has a sentences/objects folder: the files of objects/ the root does not name.
 * A folder of objects without a readable pointer throws (nothing can be said to be reachable).
 * @returns {{ language: string, files: number, unreachable: string[] }[]}
 */
export function sentenceObjectLayers(contentDir) {
  const layers = [];
  for (const { language, sentences } of sentenceLayerFolders(contentDir)) {
    const objects = objectFolder(sentences);
    if (!objects) continue;
    const reachable = reachableObjectNames(sentences);
    const files = listing(objects);
    layers.push({ language, files: files.length, unreachable: files.filter((name) => !reachable.has(name)) });
  }
  return layers;
}

function summary(layers) {
  return layers
    .filter((layer) => layer.unreachable.length > 0)
    .map((layer) => `${layer.language}: ${layer.unreachable.length}`)
    .join('; ');
}

/** One line per problem, empty when every object file is named by its root (read only; for a stage or a build input). */
export function unreachableObjectProblems(contentDir) {
  try {
    const count = sentenceObjectLayers(contentDir).reduce((total, layer) => total + layer.unreachable.length, 0);
    return count ? [`sentence objects the signed root does not name (code sentence-unreachable, count ${count})`] : [];
  } catch (error) {
    const problem = pruneErrorMessage(error);
    return [`sentence objects could not be checked: ${problem}${problem.includes('code ') ? '' : ' (code scan-failed, count 1)'}`];
  }
}

/**
 * Remove every file of objects/ the root does not name, rescan, and throw when any is left or a removal failed.
 * A removal that throws does not stop the others; the error is never dropped, even when the rescan finds nothing.
 * @param {string} contentDir
 * @param {(file: string) => void} rm
 * @returns {{ language: string, removed: number }[]} the languages that lost files
 */
export function pruneUnreachableObjects(contentDir, rm) {
  const removed = [];
  let failed = 0;
  for (const layer of sentenceObjectLayers(contentDir)) {
    let count = 0;
    for (const name of layer.unreachable) {
      try {
        rm(path.join(contentDir, layer.language, 'sentences', 'objects', name));
        count += 1;
      } catch {
        failed += 1;
      }
    }
    if (count > 0) removed.push({ language: layer.language, removed: count });
  }
  const left = summary(sentenceObjectLayers(contentDir));
  const problems = [];
  if (left) problems.push(`sentence objects the signed root does not name are left (${left})`);
  if (failed > 0) problems.push(`sentence objects could not be removed (code removal-failed, count ${failed})`);
  if (problems.length > 0) throw new PruneError(problems.join('; '));
  return removed;
}
