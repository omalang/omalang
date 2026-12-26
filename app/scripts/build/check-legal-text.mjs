/*
 * Release guard for the privacy and terms pages (AP-4, owner item L1).
 *
 * A public release must carry both pages, readable, with the reviewed text, operator
 * name and contact address: no placeholder and no blank value. The draft holds
 * marked placeholders until L1. A placeholder is one of
 * LEGAL_PLACEHOLDER_MARKERS or, in a legal page or a legal source file, any
 * bracketed run of three or more capital letters and spaces
 * (LEGAL_MARKER_PATTERN), so a new kind of marker cannot slip past.
 *
 * Two checks, each run where its input exists:
 *  - legalArtifactProblems(dir, layout): the built release itself. Both pages
 *    present and readable (the HTML with one legal main holding the page's
 *    own heading and the operator and contact elements, and its payload),
 *    the operator and contact nonblank and the same on both pages, no placeholder in the page files, and no listed marker in
 *    the client JavaScript. Layout "export" is a static export or a stage
 *    folder; layout "hosted" is a server build's .next folder.
 *  - legalSourceReport(appRoot): the candidate sources. All five legal
 *    source files present, the operator and contact values in src/lib/legal.ts
 *    readable and nonblank (Omalang's own contact too, when present), and no
 *    placeholder in any of the five.
 *
 * Where they run:
 *  - Public staging runs legalReleaseProblems on the artifact. A caller with
 *    a known producing app root, such as Pages staging its checkout's out/
 *    or out-cf/, also checks all five sources and compares the operator and
 *    contact against the artifact. Moved exports are checked independently
 *    of the sources unless the caller supplies their producing root.
 *    The private dev channel stages with devStageProblems, so channel A may
 *    show the draft.
 *  - package.json prebuild runs `--hosted-source` (the sources, before the
 *    build) and postbuild runs `--hosted-output` (the built .next pages, after
 *    it, comparing the operator and each product's contact against the sources).
 *    Both refuse only on a hosted build (VERCEL or CF_PAGES set, Vercel sets
 *    VERCEL on every build it runs). A local build prints what it found and goes on.
 *  - `node scripts/build/check-legal-text.mjs out` runs both checks on an export
 *    and the candidate sources, and compares the operator and each product's
 *    contact (the public candidate gate, PL-2).
 */
import * as fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const LEGAL_ROUTES = Object.freeze(['privacy', 'terms']);

/** The heading each legal page carries inside its main (the page's h1). */
export const LEGAL_ROUTE_TITLES = Object.freeze({ privacy: 'Privacy notice', terms: 'Terms of use' });

/** The files that hold the legal pages' text and values, relative to app/. */
export const LEGAL_SOURCE_FILES = Object.freeze([
  'src/lib/legal.ts',
  'src/lib/legalText.ts',
  'src/components/LegalPage.tsx',
  'src/app/privacy/page.tsx',
  'src/app/terms/page.tsx',
]);

/** The placeholders the draft uses. Checked in every client JavaScript file too. */
export const LEGAL_PLACEHOLDER_MARKERS = Object.freeze([
  '[OPERATOR NAME]',
  '[CONTACT ADDRESS]',
  '[CHECK]',
  '[OWNER TEXT]',
  '[REPORTS DB]',
  'TODO-ADDRESS',
]);

/** Any bracketed run of three or more capital letters and spaces. */
export const LEGAL_MARKER_PATTERN = /\[[A-Z][A-Z ]{2,}\]/g;

/** The values in src/lib/legal.ts, each on one line in exactly this form. */
const VALUE_LINE = (name) => new RegExp(`^export const ${name}: string = ("(?:[^"\\\\\\n]|\\\\.)*");$`, 'm');
export const LEGAL_VALUE_NAMES = Object.freeze({
  operator: 'LEGAL_OPERATOR_NAME',
  contact: 'LEGAL_CONTACT_ADDRESS',
  contactOmalang: 'LEGAL_CONTACT_ADDRESS_OMALANG',
});

/** The listed markers in text, in list order. */
export function listedMarkersIn(text) {
  return LEGAL_PLACEHOLDER_MARKERS.filter((marker) => text.includes(marker));
}

/** The listed markers and every pattern match in text, each once, sorted. */
export function legalMarkersIn(text) {
  const found = new Set(listedMarkersIn(text));
  for (const match of text.matchAll(new RegExp(LEGAL_MARKER_PATTERN.source, 'g'))) found.add(match[0]);
  return [...found].sort();
}

/** Whether a build runs on a hosting provider's build service. */
export function hostedBuild(env) {
  return Boolean(env && (env.VERCEL || env.CF_PAGES));
}

const slash = (file) => file.split(path.sep).join('/');
const statOf = (file) => fs.lstatSync(file, { throwIfNoEntry: false }) ?? null;

function decode(text) {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** The text of the first element carrying `attribute` in html, decoded and trimmed; null when there is none. */
export function elementText(html, attribute) {
  const match = html.match(new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\s${attribute}=""[^>]*>([\\s\\S]*?)</\\1>`));
  return match ? decode(match[2]).trim() : null;
}

/** The content of each <main> carrying data-lk-screen="<route>" in html, up to its closing tag. */
export function legalMains(html, route) {
  const found = [];
  for (const match of html.matchAll(/<main\b[^>]*>/g)) {
    if (!match[0].includes(`data-lk-screen="${route}"`)) continue;
    const start = match.index + match[0].length;
    const end = html.indexOf('</main>', start);
    found.push(end === -1 ? html.slice(start) : html.slice(start, end));
  }
  return found;
}

/** The data-legal-product value on the opening tag of the <main data-lk-screen="<route>"> in html; null when absent. */
export function legalMainProduct(html, route) {
  for (const match of html.matchAll(/<main\b[^>]*>/g)) {
    if (!match[0].includes(`data-lk-screen="${route}"`)) continue;
    return match[0].match(/\sdata-legal-product="([a-z]+)"/)?.[1] ?? null;
  }
  return null;
}

/** Problems of one value (operator or contact): blank, or holding a placeholder. */
function valueProblems(label, value) {
  if (value === null) return [`${label}: missing`];
  if (value.trim() === '') return [`${label}: blank`];
  return legalMarkersIn(value).map((marker) => `${label}: legal page placeholder: ${marker}`);
}

const LAYOUTS = Object.freeze({
  export: { base: '', payload: '.txt', folders: (route) => [route], js: [''] },
  hosted: { base: 'server/app', payload: '.rsc', folders: (route) => [`${route}.segments`], js: ['static'] },
});

function filesUnder(dir) {
  const files = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const stats = fs.lstatSync(full);
    if (stats.isDirectory()) files.push(...filesUnder(full));
    else files.push({ full, regular: stats.isFile() });
  }
  return files;
}

/**
 * Problems of a built release, one line each, sorted; empty when both legal
 * pages are complete. `dir` is an export or stage folder (layout "export") or
 * a .next folder (layout "hosted"). Also returns the operator, contact and
 * product (data-legal-product) the pages show (null when they differ or are missing).
 */
export function legalArtifactReport(dir, layout = 'export') {
  const shape = LAYOUTS[layout];
  if (!shape) throw new Error(`unknown layout ${layout}`);
  const problems = [];
  const shown = { operator: new Set(), contact: new Set(), product: new Set() };
  const routeRoot = path.join(dir, shape.base);
  for (const route of LEGAL_ROUTES) {
    const html = path.join(routeRoot, `${route}.html`);
    const payload = path.join(routeRoot, `${route}${shape.payload}`);
    const label = (file) => slash(path.relative(dir, file));
    const htmlStats = statOf(html);
    if (!htmlStats || !htmlStats.isFile() || htmlStats.size === 0) {
      problems.push(`${label(html)}: missing, empty or not a regular file`);
    } else {
      const text = fs.readFileSync(html, 'utf8');
      const mains = legalMains(text, route);
      if (mains.length !== 1) {
        problems.push(`${label(html)}: ${mains.length === 0 ? 'no' : 'more than one'} <main data-lk-screen="${route}">`);
      } else {
        // The heading and the operator and contact count only inside the legal main.
        const inner = mains[0];
        const heading = inner.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/);
        if (!heading || decode(heading[1]).trim() !== LEGAL_ROUTE_TITLES[route]) {
          problems.push(`${label(html)}: no heading "${LEGAL_ROUTE_TITLES[route]}" in its main`);
        }
        for (const key of ['operator', 'contact']) {
          const value = elementText(inner, `data-legal-${key}`);
          problems.push(...valueProblems(`${label(html)} ${key}`, value));
          if (value) shown[key].add(value);
        }
        // Count untagged pages separately so a tagged and an untagged page disagree.
        shown.product.add(legalMainProduct(text, route) ?? '');
      }
      for (const marker of legalMarkersIn(text)) problems.push(`${label(html)}: legal page placeholder: ${marker}`);
    }
    const payloadStats = statOf(payload);
    if (!payloadStats || !payloadStats.isFile() || payloadStats.size === 0) {
      problems.push(`${label(payload)}: missing, empty or not a regular file`);
    } else {
      for (const marker of legalMarkersIn(fs.readFileSync(payload, 'utf8'))) problems.push(`${label(payload)}: legal page placeholder: ${marker}`);
    }
    for (const folder of shape.folders(route)) {
      const full = path.join(routeRoot, folder);
      const stats = statOf(full);
      if (!stats) continue;
      if (!stats.isDirectory()) {
        problems.push(`${label(full)}: not a regular folder`);
        continue;
      }
      for (const file of filesUnder(full)) {
        if (!file.regular) problems.push(`${label(file.full)}: not a regular file`);
        else for (const marker of legalMarkersIn(fs.readFileSync(file.full, 'utf8'))) problems.push(`${label(file.full)}: legal page placeholder: ${marker}`);
      }
    }
  }
  for (const key of ['operator', 'contact', 'product']) {
    if (shown[key].size > 1) problems.push(`the two pages show different ${key} values`);
  }
  for (const base of shape.js) {
    const root = path.join(dir, base);
    if (!statOf(root)) continue;
    for (const file of filesUnder(root)) {
      if (!file.regular || !file.full.endsWith('.js')) continue;
      for (const marker of listedMarkersIn(fs.readFileSync(file.full, 'utf8'))) {
        problems.push(`${slash(path.relative(dir, file.full))}: legal page placeholder: ${marker}`);
      }
    }
  }
  const one = (set) => (set.size === 1 ? [...set][0] : null);
  return { problems: problems.sort(), operator: one(shown.operator), contact: one(shown.contact), product: one(shown.product) || null };
}

export function legalArtifactProblems(dir, layout = 'export') {
  return legalArtifactReport(dir, layout).problems;
}

/** The values in a legal.ts text, as written (null when a line is missing or not in the one form). */
export function legalValues(text) {
  const values = {};
  for (const [key, name] of Object.entries(LEGAL_VALUE_NAMES)) {
    const match = text.match(VALUE_LINE(name));
    let value = null;
    if (match) {
      try { value = JSON.parse(match[1]); } catch { value = null; }
    }
    values[key] = value;
  }
  return values;
}

/**
 * Problems of the candidate sources under appRoot, one line each, sorted;
 * empty when all five legal source files are present, the operator and contacts
 * (including Omalang's when present) are readable and nonblank, and no file
 * holds a placeholder. Also returns the values (null when unreadable).
 */
export function legalSourceReport(appRoot) {
  const problems = [];
  let values = { operator: null, contact: null, contactOmalang: null };
  for (const file of LEGAL_SOURCE_FILES) {
    const full = path.join(appRoot, file);
    const stats = statOf(full);
    if (!stats || !stats.isFile()) {
      problems.push(`${file}: missing or not a regular file`);
      continue;
    }
    const text = fs.readFileSync(full, 'utf8');
    for (const marker of legalMarkersIn(text)) problems.push(`${file}: legal page placeholder: ${marker}`);
    if (file === 'src/lib/legal.ts') {
      values = legalValues(text);
      for (const key of ['operator', 'contact']) {
        if (values[key] === null) problems.push(`${file} ${key}: not readable (one line: export const ${LEGAL_VALUE_NAMES[key]}: string = "...";)`);
        else if (values[key].trim() === '') problems.push(`${file} ${key}: blank`);
      }
      // Omalang's own contact (app-small-asks-1213): optional, but when the name is there its line must be readable and nonblank.
      if (values.contactOmalang === null && text.includes(LEGAL_VALUE_NAMES.contactOmalang)) {
        problems.push(`${file} contactOmalang: not readable (one line: export const ${LEGAL_VALUE_NAMES.contactOmalang}: string = "...";)`);
      } else if (values.contactOmalang !== null && values.contactOmalang.trim() === '') {
        problems.push(`${file} contactOmalang: blank`);
      }
    }
  }
  return { problems: problems.sort(), ...values };
}

/** Problems when the release shows other values than the candidate sources hold. */
function matchProblems(artifact, sources) {
  const problems = [];
  if (artifact.operator !== null && sources.operator !== null && artifact.operator !== sources.operator.trim()) {
    problems.push('the built pages show another operator than src/lib/legal.ts: not this release');
  }
  // Each product shows its own contact (app-small-asks-1213): Omalang's pages LEGAL_CONTACT_ADDRESS_OMALANG, every other page LEGAL_CONTACT_ADDRESS.
  const omalang = artifact.product === 'omalang';
  const expected = omalang ? sources.contactOmalang : sources.contact;
  if (artifact.contact !== null && omalang && expected === null) {
    problems.push("the built pages are Omalang's, but src/lib/legal.ts has no readable LEGAL_CONTACT_ADDRESS_OMALANG: not this release");
  } else if (artifact.contact !== null && expected !== null && artifact.contact !== expected.trim()) {
    problems.push('the built pages show another contact than src/lib/legal.ts: not this release');
  }
  return problems;
}

/**
 * Check the public artifact and, when supplied, its producing app's sources
 * and their match. One line per problem, sorted within each part.
 * @param {string} dir
 * @param {string} [appRoot]
 */
export function legalReleaseProblems(dir, appRoot) {
  const built = legalArtifactReport(dir, 'export');
  if (appRoot === undefined) return built.problems;
  const sources = legalSourceReport(appRoot);
  return [...built.problems, ...sources.problems, ...matchProblems(built, sources)];
}

export function main(argv = process.argv.slice(2), { env = process.env, appRoot = process.cwd(), log = console.log, error = console.error } = {}) {
  const mode = argv[0] ?? 'out';
  const hosted = hostedBuild(env);
  let problems;
  let what;
  if (mode === '--hosted-source') {
    problems = legalSourceReport(appRoot).problems;
    what = 'the legal source files';
  } else if (mode === '--hosted-output') {
    const sources = legalSourceReport(appRoot);
    const built = legalArtifactReport(path.join(appRoot, '.next'), 'hosted');
    problems = [...built.problems, ...matchProblems(built, sources)];
    what = 'the built legal pages (.next)';
  } else {
    const outDir = path.resolve(appRoot, mode);
    if (!statOf(outDir) || !fs.statSync(outDir).isDirectory()) {
      error(`no build output at ${outDir}`);
      return 1;
    }
    problems = legalReleaseProblems(outDir, appRoot);
    for (const problem of problems) error(`not a releasable legal page: ${problem}`);
    if (problems.length > 0) return 1;
    log('legal pages releasable: both pages complete, no placeholders, sources match');
    return 0;
  }
  if (problems.length === 0) {
    log(`legal text: ${what} are complete`);
    return 0;
  }
  if (!hosted) {
    log(`legal text: ${problems.length} problems in ${what}; allowed outside a hosted build`);
    return 0;
  }
  for (const problem of problems) error(`not allowed in a hosted build: ${problem}`);
  return 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    process.exitCode = main();
  } catch (failure) {
    console.error(failure instanceof Error ? failure.message : String(failure));
    process.exitCode = 1;
  }
}
