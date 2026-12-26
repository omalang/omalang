import fs from 'node:fs';
import path from 'node:path';
import { DEV_CHANNEL_MARKER } from '../../hosting-rules.mjs';
import { prohibitedContentIdHits, prohibitedStageFileHits, releaseDiagnostic, releaseHitProblems, scanFailureDiagnostic, scanPublicBuild } from './check-public-build.mjs';
import { legalReleaseProblems } from './check-legal-text.mjs';
import { unpointedReleaseProblems } from './grammar-releases.mjs';
import { pruneErrorMessage, sentenceLayerFolders, unreachableObjectProblems } from './sentence-objects.mjs';

// The app's own reader of a guided pack. Where it can't be loaded (a copy of these scripts without the app's source),
// a pack with a marker is refused, never passed.
const parseGuidedPack = await import('../not-public.mjs')
  .then(({ loadContentModules }) => loadContentModules(['guidedPack']))
  .then(([reader]) => reader.parseGuidedPack, () => null);

function lstatOrNull(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false }) ?? null;
}

/**
 * Why a folder may not be published as a public release (CF-A1), one line
 * each; empty when it may. One contract, never relaxed: no dev-channel marker
 * of any text, a regular 404.html (a removed page then answers 404, not
 * another page with 200), a clean public-build scan, no v2 course whose
 * Patterns have no signed typed part, and both legal pages complete with no
 * placeholder. When the producing app root is supplied,
 * the legal pages must also match that checkout's complete sources (AP-4).
 * @param {string} dir
 * @param {string} [appRoot]
 * @param {Parameters<typeof scanPublicBuild>[1]} [buildOptions]
 */
export function publicStageProblems(dir, appRoot, buildOptions) {
  const content = path.join(dir, 'content');
  // Validate labels before the public-build scan can report a content path.
  try {
    sentenceLayerFolders(content);
  } catch (error) {
    return [`sentence objects could not be checked: ${pruneErrorMessage(error)}`];
  }
  const problems = [];
  try {
    if (lstatOrNull(path.join(dir, DEV_CHANNEL_MARKER))) {
      problems.push(releaseDiagnostic('dev-marker-present'));
    }
    const notFoundPage = lstatOrNull(path.join(dir, '404.html'));
    if (!notFoundPage || !notFoundPage.isFile()) problems.push(releaseDiagnostic('not-found-page'));
  } catch {
    problems.push(releaseDiagnostic('metadata-failed'));
  }
  problems.push(...scanProblems(() => releaseHitProblems(scanPublicBuild(dir, buildOptions).found)));
  problems.push(...scanProblems(() => {
    const count = legalReleaseProblems(dir, appRoot).length;
    return count ? [releaseDiagnostic('legal-pages', count)] : [];
  }, 'legal-scan-failed'));
  problems.push(...scanProblems(() => {
    const counts = v2Packs(content).map((pack) => { try { return typedParts(pack); } catch { return 'refused'; } });
    const refused = counts.filter((parts) => parts === 'refused').length;
    const untyped = counts.filter((parts) => parts?.signed === 0).length;
    return [...(refused ? [releaseDiagnostic('guided-pack-refused', refused)] : []), ...(untyped ? [releaseDiagnostic('no-typed-parts', untyped)] : [])];
  }, 'guided-pack-unreadable'));
  for (const problem of unreachableObjectProblems(content)) problems.push(problem);
  for (const problem of unpointedReleaseProblems(content)) problems.push(problem);
  return problems;
}

/** Every guided-pack.v2 file under content/<language>/guided/, parsed. A JSON file there that can't be read throws. */
function v2Packs(content) {
  return (lstatOrNull(content)?.isDirectory() ? fs.readdirSync(content, { withFileTypes: true }) : [])
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(content, entry.name, 'guided'))
    .filter((guided) => lstatOrNull(guided)?.isDirectory())
    .flatMap((guided) => fs.readdirSync(guided, { recursive: true }).map((name) => path.join(guided, name)))
    .filter((file) => file.endsWith('.json') && lstatOrNull(file)?.isFile())
    .map((file) => JSON.parse(fs.readFileSync(file, 'utf8')))
    .filter((pack) => pack?.schema === 'guided-pack.v2');
}

/**
 * The example pairs of a v2 pack's Patterns (each first example and every bank pair), and how many have a signed
 * production. Null for any other pack and for one with no such pair. In a pack with a marker or a pin, the app's own
 * reader decides what is signed; it throws when it refuses the pack.
 * @returns {{ signed: number, pairs: number } | null}
 */
export function typedParts(pack) {
  if (pack?.schema !== 'guided-pack.v2') return null;
  const pairsOf = (lessons, first) => lessons.flatMap((lesson) => lesson.items ?? []).filter((item) => item.kind === 'pattern')
    .flatMap((item) => [item[first], ...item.examples]);
  const marked = 'fragment_production' in pack || 'fragment_production' in (pack.inputs ?? {});
  if (marked && !parseGuidedPack) throw new Error('the app reader is not here');
  const pairs = marked ? pairsOf(parseGuidedPack(pack).lessons, 'firstExample') : pairsOf(pack.lessons, 'first_example');
  return pairs.length ? { signed: marked ? pairs.filter((pair) => pair.production).length : 0, pairs: pairs.length } : null;
}

/** Dev preflight and the final copy plan use the same ID policy as scanPublicBuild. */
export function stageIdProblems(dir, withdrawnIds, copies, openSite = false) {
  return scanProblems(() => releaseHitProblems(copies
    ? prohibitedStageFileHits(copies, withdrawnIds, { openSite })
    : prohibitedContentIdHits(dir, { withdrawnIds, openSite })));
}

export function scanProblems(scan, code = 'scan-failed') {
  try {
    return scan();
  } catch (error) {
    return [scanFailureDiagnostic(error, code)];
  }
}
