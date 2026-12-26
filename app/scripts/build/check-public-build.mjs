/*
 * Prove a build export carries neither the retired unlock route nor preview
 * grammar content.
 *
 * Code: no URL or query opens lessons in any build (spec C2); the one way is
 * the learning-mode switch (src/lib/learningMode.ts). The retired
 * ?test=unlock route's literals (RETIRED_UNLOCK_STRINGS) must not appear in
 * any JavaScript file, public or preview.
 *
 * Content: no JSON under content/<lang>/grammar/ (pointer, receipt or
 * catalogue) may carry a top-level preview: true or review_status
 * "unreviewed". A symlink, junction or other entry that is neither a regular
 * file nor a directory, from content/ down to and under a grammar folder, is
 * a hit too (LINKED_ENTRY): it is named, never followed and never read.
 * host-build.mjs refuses a public build while public/ holds a hit
 * (previewContentHits); this scan checks the export itself. All Pages files
 * must be free of sentence IDs in their paths and bytes.
 *
 * Fails on any hit, or when there is no JavaScript to scan (a scan of nothing
 * proves nothing). Run from app/ after a static build:
 *   node scripts/build/check-public-build.mjs out
 */
import * as fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { deniedInPublicRelease, publicLanguageAdmissionMessage, publicReleaseLanguages, PUBLIC_RELEASE_LANGUAGES, PUBLIC_LICENCES } from '../../hosting-rules.mjs';

export const RETIRED_UNLOCK_STRINGS = Object.freeze(['test=unlock', 'polku-preview-test-unlock']);

/** The marker for an entry the content check names but does not follow. */
export const LINKED_ENTRY = 'linked or special file (not followed)';

/**
 * Whether a build's environment makes it a preview build: spec C1, the rule
 * next.config.ts applies to POLKU_PREVIEW. Keep the two in step.
 */
export function previewBuildEnv(env) {
  return (
    env.POLKU_PREVIEW === '1' &&
    !env.VERCEL &&
    !env.CF_PAGES &&
    env.POLKU_DEPLOY_TARGET !== 'cloudflare'
  );
}

function filesUnder(dir, extension) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...filesUnder(full, extension));
    else if (entry.isFile() && entry.name.endsWith(extension)) files.push(full);
  }
  return files;
}

function isDirectory(dir) {
  return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
}

/** lstat, which never follows a link; null when nothing is there. */
function entryStats(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

/** A symlink, a junction, or any entry that is neither a regular file nor a directory. */
function linkedOrSpecial(stats) {
  return stats.isSymbolicLink() || (!stats.isFile() && !stats.isDirectory());
}

/** The flags of one grammar JSON file (a regular file). */
function jsonHits(file, relative) {
  let value;
  try {
    const text = fs.readFileSync(file, 'utf8');
    // The app's TextDecoder drops a leading byte-order mark; so does this.
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return [{ file: relative, marker: 'unreadable JSON' }];
  }
  if (value === null || typeof value !== 'object') return [];
  const hits = [];
  if (value.preview === true) hits.push({ file: relative, marker: 'preview: true' });
  if (value.review_status === 'unreviewed') hits.push({ file: relative, marker: 'review_status: unreviewed' });
  return hits;
}

/** Every hit inside a grammar folder, in name order: linked entries (unfollowed) and flagged JSON. */
function grammarFolderHits(root, dir) {
  const hits = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const relative = path.relative(root, full);
    const stats = fs.lstatSync(full);
    if (linkedOrSpecial(stats)) hits.push({ file: relative, marker: LINKED_ENTRY });
    else if (stats.isDirectory()) hits.push(...grammarFolderHits(root, full));
    else if (name.endsWith('.json')) hits.push(...jsonHits(full, relative));
  }
  return hits;
}

/**
 * Preview grammar files under root/content/<lang>/grammar/, as
 * { file (relative to root), marker }. A file that is not JSON counts as a
 * hit: it cannot be shown to be a release. A linked or special entry on the
 * way (content/, a language folder, a grammar folder) or inside a grammar
 * folder is a hit too (spec C9): it is named, never followed, never read.
 */
export function previewContentHits(root, { languages, content = path.join(root, 'content') } = {}) {
  const contentStats = entryStats(content);
  if (contentStats === null) return [];
  if (linkedOrSpecial(contentStats)) return [{ file: path.relative(root, content), marker: LINKED_ENTRY }];
  if (!contentStats.isDirectory()) return [];
  const hits = [];
  for (const language of fs.readdirSync(content).sort()) {
    const languageDir = path.join(content, language);
    const languageStats = fs.lstatSync(languageDir);
    // A linked language folder may hold a grammar folder that can't be checked without following it.
    if (linkedOrSpecial(languageStats)) {
      hits.push({ file: path.relative(root, languageDir), marker: LINKED_ENTRY });
      continue;
    }
    if (!languageStats.isDirectory() || (languages && !languages.includes(language))) continue;
    const grammar = path.join(languageDir, 'grammar');
    const grammarStats = entryStats(grammar);
    if (grammarStats === null) continue;
    if (linkedOrSpecial(grammarStats)) hits.push({ file: path.relative(root, grammar), marker: LINKED_ENTRY });
    else if (grammarStats.isDirectory()) hits.push(...grammarFolderHits(root, grammar));
  }
  return hits;
}

const SENTENCE_NUMBER = new RegExp(`${'sent'}_[0-9a-f]{32}`, 'i');
const SENTENCE_NUMBER_HIT = 'prohibited-sent-id';
const STRICT_WITHDRAWN = 'withdrawn-id';
// The open site: no sentence number of any form and no source name, in any file or path.
const OPEN_NUMBER = 'prohibited-sent-id';
const SOURCE_NAME = 'sentence-source-name';
const OPEN_NUMBER_RE = /\bsent_/gi;
const NAME_BEGINNING_RE = /\bsent_p\.(?:\$\{|["'`])/y;
const SOURCE_NAME_RE = /(?<![0-9A-Za-z])[a-z]{2,3}-(?:ex-\d+-\d+|cm-[0-9a-f]+)(?![0-9A-Za-z])/;
const APP_CODE_RE = /^(?:_next\/static\/.+\.js|sentence-worker\.mjs)$/;

function openNumberIn(text, appCode) {
  // \b counts an underscore as a letter. A blank after it makes the word after it start there, as for the export gate.
  const words = text.replace(/_(?=sent)/gi, '_ ');
  for (const { index } of words.matchAll(OPEN_NUMBER_RE)) {
    NAME_BEGINNING_RE.lastIndex = index;
    if (!appCode || !NAME_BEGINNING_RE.test(words)) return true;
  }
  return false;
}

// Share the exact Pages exclusion with stage-deploy. Ordinals, manifests
// and files that merely resemble loose R2 objects are still staged content.
export function isR2Object(relPath) {
  return /^content\/[a-z]{2,3}\/sentences\/objects\/[0-9a-f]{64}\.json$/.test(relPath);
}

/** Check the paths and bytes in a Pages copy plan, including retained files. */
export function prohibitedStageFileHits(files, withdrawnIds = new Set(), { openSite = false } = {}) {
  const hits = [];
  const withdrawn = withdrawnIds.size
    ? new RegExp([...withdrawnIds].map(RegExp.escape).join('|'), 'i') : null;
  for (const { abs, rel } of files) {
    if (!openSite && isR2Object(rel)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    // Count affected files once per reason, independent of occurrence count.
    if (SENTENCE_NUMBER.test(rel) || SENTENCE_NUMBER.test(text)) {
      hits.push({ file: rel, marker: SENTENCE_NUMBER_HIT });
    } else if (openSite && (openNumberIn(rel, false) || openNumberIn(text, APP_CODE_RE.test(rel)))) {
      hits.push({ file: rel, marker: OPEN_NUMBER });
    }
    if (openSite && (SOURCE_NAME_RE.test(rel) || SOURCE_NAME_RE.test(text))) {
      hits.push({ file: rel, marker: SOURCE_NAME });
    }
    if (withdrawn && (withdrawn.test(rel) || withdrawn.test(text))) {
      hits.push({ file: rel, marker: STRICT_WITHDRAWN });
    }
  }
  return hits;
}

/** Scan the whole Pages tree, with or without an explicit withdrawal list. */
export function prohibitedContentIdHits(root, { withdrawnIds = new Set(), openSite = false } = {}) {
  const hits = [];
  const files = [];
  function visit(abs, rel, stats) {
    if (linkedOrSpecial(stats)) {
      hits.push({ file: rel, marker: LINKED_ENTRY });
    } else if (stats.isDirectory()) {
      for (const name of fs.readdirSync(abs).sort()) {
        const child = path.join(abs, name);
        visit(child, rel ? rel + '/' + name : name, fs.lstatSync(child));
      }
    } else {
      files.push({ abs, rel });
    }
  }
  const stats = entryStats(root);
  if (stats) visit(root, '', stats);
  return hits.concat(prohibitedStageFileHits(files, withdrawnIds, { openSite }));
}

/** The marker for an owner-only path in a public export (CF-A1). */
export const DENIED_IN_PUBLIC_RELEASE = 'owner-only path (public release deny list)';

/**
 * Owner-only paths under root (hosting-rules.mjs PUBLIC_RELEASE_DENY), as
 * { file (relative to root), marker }, in name order. A denied folder is named
 * once and not entered; a link is matched by its name and never followed.
 */
export function deniedPathHits(root) {
  const hits = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const relative = path.relative(root, full);
      if (deniedInPublicRelease(relative.split(path.sep).join('/'))) {
        hits.push({ file: relative, marker: DENIED_IN_PUBLIC_RELEASE });
      } else if (fs.lstatSync(full).isDirectory()) {
        walk(full);
      }
    }
  };
  walk(root);
  return hits;
}

/** The marker for a Reader file that no public licence covers (CF-A1). */
export const UNLICENSED_READER_FILE = 'Reader file without a public licence';

/** Files in sections/ that the build writes or that describe the folder. */
const READER_FOLDER_FILES = Object.freeze(['README.md', 'catalogue.json']);
const MANIFEST_SUFFIX = '.manifest.json';

/**
 * Reader files under root/sections/ that no public licence covers, as
 * { file (relative to root), marker }, in name order. Allowed: README.md,
 * catalogue.json, each <id>.manifest.json that parses and declares one of
 * the public Reader licences, and each section
 * file <section id>.json that such a manifest names. A manifest is judged only
 * on its own licence: another manifest naming it as a section never admits it.
 * Every other entry (a private book's manifest or sections, a stray file, a
 * folder) is a hit. A linked or special entry is a LINKED_ENTRY hit, never
 * followed or read.
 */
export function readerSectionHits(root) {
  const dir = path.join(root, 'sections');
  const dirStats = entryStats(dir);
  if (dirStats === null) return [];
  if (linkedOrSpecial(dirStats)) return [{ file: path.relative(root, dir), marker: LINKED_ENTRY }];
  if (!dirStats.isDirectory()) return [];
  const names = fs.readdirSync(dir).sort();
  const licensedManifests = new Set();
  const namedSections = new Set();
  for (const name of names) {
    const full = path.join(dir, name);
    if (!name.endsWith(MANIFEST_SUFFIX) || !fs.lstatSync(full).isFile()) continue;
    let manifest;
    try {
      const text = fs.readFileSync(full, 'utf8');
      manifest = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch {
      continue;
    }
    const licence = manifest && typeof manifest.licence === 'string' ? manifest.licence.trim() : '';
    if (!PUBLIC_LICENCES.has(licence)) continue;
    licensedManifests.add(name);
    for (const section of Array.isArray(manifest.sections) ? manifest.sections : []) {
      if (section && typeof section.id === 'string') namedSections.add(`${section.id}.json`);
    }
  }
  const hits = [];
  for (const name of names) {
    const full = path.join(dir, name);
    const stats = fs.lstatSync(full);
    const allowed = name.endsWith(MANIFEST_SUFFIX)
      ? licensedManifests.has(name)
      : READER_FOLDER_FILES.includes(name) || namedSections.has(name);
    if (linkedOrSpecial(stats)) {
      hits.push({ file: path.relative(root, full), marker: LINKED_ENTRY });
    } else if (stats.isDirectory() || !allowed) {
      hits.push({ file: path.relative(root, full), marker: UNLICENSED_READER_FILE });
    }
  }
  return hits;
}

/** The marker for a language folder that is not in the release (A5 / #479). */
export const UNRELEASED_LANGUAGE = 'language folder outside the release';
/** The marker for a released language folder that is not there (A5 / #479). */
export const MISSING_RELEASED_LANGUAGE = 'released language folder missing';

export function releaseDiagnostic(code, count = 1) {
  return `code ${code}, count ${count}`;
}

const HIT_CODES = new Map([
  ...RETIRED_UNLOCK_STRINGS.map((marker) => [marker, 'retired-unlock']),
  [LINKED_ENTRY, 'linked-or-special'],
  [SENTENCE_NUMBER_HIT, SENTENCE_NUMBER_HIT],
  [STRICT_WITHDRAWN, STRICT_WITHDRAWN],
  [SOURCE_NAME, SOURCE_NAME],
  ['unreadable JSON', 'grammar-unreadable'],
  ['preview: true', 'preview-grammar'],
  ['review_status: unreviewed', 'grammar-unreviewed'],
  [DENIED_IN_PUBLIC_RELEASE, 'owner-only'],
  [UNLICENSED_READER_FILE, 'reader-unlicensed'],
  [UNRELEASED_LANGUAGE, 'language-unreleased'],
  [MISSING_RELEASED_LANGUAGE, 'language-missing'],
]);

// Hit paths are for filesystem operations and inspection. Diagnostics use
// only the known reason and the number of findings with that reason.
export function releaseHitProblems(hits) {
  const counts = new Map();
  for (const { marker } of hits) {
    const code = HIT_CODES.get(marker) ?? 'release-finding';
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts].map(([code, count]) => releaseDiagnostic(code, count));
}

/**
 * Language folders of a content folder that a public release may not carry
 * (A5 / #479), as { file (content/<name>), marker }, in name order. Read only;
 * nothing is followed. A content folder that is a link or not a folder, and
 * any entry in it that is a link or special, is LINKED_ENTRY. Every folder not
 * in the release list is UNRELEASED_LANGUAGE, unless allowUnreleased
 * (the export driver's check before it removes them). Files stay allowed.
 * With requireReleased, a missing content folder or released language folder
 * is MISSING_RELEASED_LANGUAGE; without it a missing content folder is fine
 * (a desktop stage's dist/ holds none).
 */
export function languageFolderHits(contentDir, {
  languages = PUBLIC_RELEASE_LANGUAGES,
  requireReleased = false,
  allowUnreleased = false,
} = {}) {
  const label = (name) => (name ? path.join('content', name) : 'content');
  const stats = entryStats(contentDir);
  if (!stats) return requireReleased ? [{ file: label(), marker: MISSING_RELEASED_LANGUAGE }] : [];
  if (stats.isSymbolicLink() || !stats.isDirectory()) return [{ file: label(), marker: LINKED_ENTRY }];
  const hits = [];
  const realFolders = new Set();
  for (const name of fs.readdirSync(contentDir).sort()) {
    const entry = fs.lstatSync(path.join(contentDir, name));
    if (linkedOrSpecial(entry)) {
      hits.push({ file: label(name), marker: LINKED_ENTRY });
    } else if (entry.isDirectory()) {
      realFolders.add(name);
      if (!allowUnreleased && !languages.includes(name)) {
        hits.push({ file: label(name), marker: UNRELEASED_LANGUAGE });
      }
    }
  }
  if (requireReleased) {
    for (const language of languages) {
      const linked = hits.some((hit) => hit.file === label(language));
      if (!realFolders.has(language) && !linked) {
        hits.push({ file: label(language), marker: MISSING_RELEASED_LANGUAGE });
      }
    }
  }
  // Name order whatever the kind of hit, missing released folders included.
  return hits.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/**
 * Why an export's output folder may not be built into or pruned (A5 / #479),
 * one line each; empty when it may. The folder must lie inside the app folder
 * and apart from public/ (the source Next copies from): not public/, not
 * inside it, not holding it. public/ itself must be a plain folder or absent:
 * a linked or unreadable source root could alias the output, so it is
 * refused. Each existing path step below the app folder, down to
 * <out>/content, must be a plain folder, never a link: nothing is resolved,
 * so an unresolved link fails closed. With built (after Next ran), the output
 * folder itself must exist.
 */
export function stagedOutputProblems(appRoot, outDir, { built = false } = {}) {
  const root = path.resolve(appRoot);
  const out = path.resolve(outDir);
  const source = path.join(root, 'public');
  const within = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  };
  if (out === root || !within(root, out)) {
    return [releaseDiagnostic('output-outside-app')];
  }
  if (within(source, out) || within(out, source)) {
    return [releaseDiagnostic('output-overlaps-source')];
  }
  let sourceStats;
  try {
    sourceStats = entryStats(source);
  } catch {
    return [releaseDiagnostic('metadata-failed')];
  }
  if (sourceStats && (linkedOrSpecial(sourceStats) || !sourceStats.isDirectory())) {
    return [releaseDiagnostic('linked-or-special')];
  }
  const steps = [...path.relative(root, out).split(path.sep), 'content'];
  let current = root;
  for (let index = 0; index < steps.length; index += 1) {
    current = path.join(current, steps[index]);
    let stats;
    try {
      stats = entryStats(current);
    } catch {
      return [releaseDiagnostic('metadata-failed')];
    }
    if (!stats) {
      // Nothing below a missing step exists. After Next ran, the output folder must.
      return built && index < steps.length - 1 ? [releaseDiagnostic('output-missing')] : [];
    }
    if (linkedOrSpecial(stats) || !stats.isDirectory()) {
      return [releaseDiagnostic('linked-or-special')];
    }
  }
  return [];
}

class PublicBuildScanError extends Error {
  constructor(code, message) {
    const diagnostic = releaseDiagnostic(code);
    super(`${message} (${diagnostic})`);
    this.diagnostic = diagnostic;
  }
}

export function scanFailureDiagnostic(error, fallback = 'scan-failed') {
  if (error instanceof PublicBuildScanError) return error.diagnostic;
  return publicLanguageAdmissionMessage(error) ?? releaseDiagnostic(fallback);
}

/**
 * Scan an export folder: its JavaScript file count, then every retired unlock
 * string, preview file, owner-only path, unlicensed Reader file and language
 * folder outside the release found.
 */
export function scanPublicBuild(outDir, {
  env = process.env,
  languages = publicReleaseLanguages(env),
  requireReleased = env.NEXT_PUBLIC_POLKU_PRODUCT === 'omalang',
  withdrawnIds = new Set(),
  openSite = false,
} = {}) {
  const output = fs.statSync(outDir, { throwIfNoEntry: false });
  if (!output?.isDirectory()) throw new PublicBuildScanError('output-missing', 'no build output');
  const files = filesUnder(outDir, '.js').sort();
  if (files.length === 0) throw new PublicBuildScanError('javascript-missing', 'no JavaScript files');
  const found = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const marker of RETIRED_UNLOCK_STRINGS) {
      if (text.includes(marker)) found.push({ file: path.relative(outDir, file), marker });
    }
  }
  found.push(...previewContentHits(outDir));
  found.push(...deniedPathHits(outDir));
  found.push(...readerSectionHits(outDir));
  found.push(...languageFolderHits(path.join(outDir, 'content'), { languages, requireReleased }));
  // The grammar and language checks also flag links. Count each path once.
  const linked = new Set(found.filter(({ marker }) => marker === LINKED_ENTRY).map(({ file }) => file));
  for (const hit of prohibitedContentIdHits(outDir, { withdrawnIds, openSite })) {
    hit.file = hit.file.split('/').join(path.sep);
    if (hit.marker !== LINKED_ENTRY || !linked.has(hit.file)) found.push(hit);
  }
  return { fileCount: files.length, found };
}

export function main(argv = process.argv.slice(2)) {
  const outDir = path.resolve(argv[0] ?? 'out');
  const { fileCount, found } = scanPublicBuild(outDir);
  if (found.length > 0) {
    for (const problem of releaseHitProblems(found)) {
      console.error(`not allowed in a public build: ${problem}`);
    }
    return 1;
  }
  console.log(
    `build output clean: ${fileCount} JavaScript files; no unlock route, preview content, owner-only path or unlicensed Reader file`,
  );
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`not allowed in a public build: ${scanFailureDiagnostic(error)}`);
    process.exitCode = 1;
  }
}
