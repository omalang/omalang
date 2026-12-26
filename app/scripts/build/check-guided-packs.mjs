/*
 * GUIDED-V0-RETIRE (#2142): a served Guided file is for the live course.
 *
 * Every file under public/content/<language>/guided/ that names a course
 * version (a pack, or the card-face table) must name the version of the
 * language's manifest.json, and every `guided-*.json` pack must name one. A
 * pack compiled for another course version holds lesson and card ids that may
 * not be this course's: the app refuses it at run time (guidedPackForCourse),
 * so a stale file would sit in the build, unused or half used, and fail
 * silently. This check fails the build instead. It reads files only, writes
 * nothing and prints ids and counts (never lesson text).
 *
 * One card per word (W5): in a tree-3 course a card-face row must not hide the
 * lines of a card. Every row with `gloss` or `hide_senses` on a card that has
 * `lines` is named by language, lesson and card number and fails the build.
 *
 * Run from app/:
 *   node scripts/build/check-guided-packs.mjs [contentDir]
 * contentDir defaults to public/content; the staged out/content has the same
 * layout. Exit 0 when every file is for the live course, 1 otherwise.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { admittedLanguages, digest, exactLanguageRoots, expectedPacks, parse, regular, selectedGuided, validateSelection } from './alpha-guided.mjs';

function readJson(file, strict = false) {
  try {
    const bytes = strict ? regular(file) : fs.readFileSync(file);
    return { value: strict ? parse(bytes) : JSON.parse(bytes.toString()), bytes };
  } catch {
    return { error: true };
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

const isCardFaceName = (name) => /^card-face\./i.test(name);

function isCardFace(name, table) {
  return isRecord(table) && (isCardFaceName(name) || /^guided-card-face\./.test(table.schema));
}

/** The card rows that replace or hide a card's senses, or null when the table's rows cannot be read. */
function hidingRows(table) {
  if (table.lessons === undefined) return []; // no lessons, no rows
  if (!Array.isArray(table.lessons)) return null;
  const rows = [];
  for (const lesson of table.lessons) {
    if (!isRecord(lesson) || !isId(lesson.foundations_lesson_id) || !Array.isArray(lesson.cards)) return null;
    for (const card of lesson.cards) {
      if (!isRecord(card) || !isId(card.card_id)) return null;
      // `hide_senses: false` is the same as no field (guidedCardFace.ts).
      if (card.gloss !== undefined || (card.hide_senses !== undefined && card.hide_senses !== false)) {
        rows.push({ lesson: lesson.foundations_lesson_id, card: card.card_id });
      }
    }
  }
  return rows;
}

/**
 * The published cards of a tree-3 course, found through its own index: every card number, and those with
 * `lines`. `cards` is absent for another tree. A file that is missing or does not fit the index is a problem.
 */
function publishedCards(courseDir, language, live, strict) {
  const read = (...name) => {
    const file = path.join(courseDir, ...name);
    return JSON.parse((strict ? regular(file) : fs.readFileSync(file)).toString());
  };
  const indexName = `index.${live}.json`;
  const badIndex = { problems: [`${language}: ${indexName} is missing or unreadable`] };
  let index;
  try { index = read(indexName); } catch { return badIndex; }
  if (!isRecord(index)) return badIndex;
  if (index.library_tree?.schema_version !== 3) return { problems: [] };
  if (index.version !== live || index.language !== language) return badIndex;
  const shelves = [index.lessons, index.bonus ?? [], index.supplemental ?? []];
  if (!shelves.every(Array.isArray) || index.lessons.length === 0) return badIndex;
  const cards = new Set();
  const withLines = new Set();
  const chunks = new Map();
  const badChunks = new Set();
  for (const row of shelves.flat()) {
    if (!isRecord(row) || typeof row.id !== 'string' || !Array.isArray(row.m) ||
        typeof row.subunit !== 'string' || !/^[A-Za-z0-9_-]+$/.test(row.subunit)) return badIndex;
    const { subunit } = row;
    if (!chunks.has(subunit)) {
      let chunk;
      try { chunk = read('chunks', live, `${subunit}.json`); } catch { /* reported below */ }
      chunks.set(subunit, isRecord(chunk) && chunk.version === live && isRecord(chunk.lessons) ? chunk.lessons : {});
    }
    const lessons = chunks.get(subunit);
    const members = Object.hasOwn(lessons, row.id) ? lessons[row.id] : undefined;
    // The chunk holds exactly the lesson's indexed cards, in the same order.
    if (!Array.isArray(members) || members.length !== row.m.length ||
        !members.every((member, i) => isRecord(member) && typeof member.nid === 'string' && member.nid === row.m[i]?.[0])) {
      badChunks.add(subunit);
      continue;
    }
    for (const member of members) {
      cards.add(member.nid);
      if (Object.hasOwn(member, 'lines')) withLines.add(member.nid);
    }
  }
  return {
    problems: [...badChunks].map((subunit) => `${language}: chunk ${subunit} is missing, unreadable or differs from the index`),
    cards, withLines,
  };
}

/** W5: the rows of one card-face table that would hide the lines of a card. */
function hiddenLineProblems(label, language, table, course) {
  // Without a readable tree-3 course only a table without lessons can be judged: it has no row.
  if (!course.cards) return table.lessons === undefined ? [] : course.problems;
  const rows = hidingRows(table);
  if (rows === null) return [...course.problems, `${label}: card-face rows are not readable`];
  const problems = [...course.problems];
  for (const { lesson, card } of rows) {
    if (course.withLines.has(card)) {
      problems.push(`${language}: lesson ${lesson}, card ${card}: a card-face row hides the lines of the card`);
    } else if (!course.cards.has(card) && course.problems.length === 0) {
      problems.push(`${language}: lesson ${lesson}, card ${card}: a card-face row names a card the course does not have`);
    }
  }
  return problems;
}

/**
 * Report Guided validation problems and the counts of files and languages read.
 * @param {string} contentDir
 * @param {{ admitted?: string[], selected?: object, structural?: object, exactRoots?: boolean }} [options]
 */
export function guidedPackProblems(contentDir, { admitted, selected, structural, exactRoots = false } = {}) {
  if (selected !== undefined) validateSelection(selected, admitted);
  const selection = selected ?? structural;
  const problems = [];
  if (selection && exactRoots === true) {
    try { exactLanguageRoots(contentDir, admitted); }
    catch { problems.push('Guided language set differs'); }
  }
  let files = 0;
  const languages = admitted ?? fs
    .readdirSync(contentDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(contentDir, entry.name, 'guided')))
    .map((entry) => entry.name)
    .sort();
  for (const language of languages) {
    const row = selection?.[language];
    const manifest = readJson(path.join(contentDir, language, 'manifest.json'), !!row);
    const live = manifest.value?.version;
    if (typeof live !== 'string' || live.trim().length === 0) {
      problems.push(`${language}: manifest.json has no readable version`);
      continue;
    }
    const guidedDir = path.join(contentDir, language, 'guided');
    if (admitted && !fs.existsSync(guidedDir)) {
      problems.push(`${language}: Guided folder missing`);
      continue;
    }
    const names = fs.readdirSync(guidedDir)
      .filter((name) => row ? /\.json$/i.test(name) || /^guided-/i.test(name) : name.endsWith('.json'))
      .sort();
    if (admitted && !names.includes(row?.filename ?? `guided-v1.${language}.json`)) {
      problems.push(`${language}: current Guided pack missing`);
    }
    for (const name of names) {
      files += 1;
      const label = `${language}/guided/${name}`;
      const read = readJson(path.join(guidedDir, name), !!row);
      if (row && name !== row.filename && (/^guided-/i.test(name) || /^guided-pack\./.test(read.value?.schema))) {
        problems.push(language + ': shadow Guided pack');
      }
      if (row && name === row.filename && (read.value?.language !== language || read.value.schema !== row.schema ||
          read.value.course_version !== live || (selected && (row.course_version !== live || digest(read.bytes) !== row.sha256)))) {
        problems.push(language + ': selected Guided pack differs');
      }
      if (read.error) {
        problems.push(`${label}: not readable JSON`);
        continue;
      }
      if (isCardFaceName(name) && !isRecord(read.value)) {
        problems.push(`${label}: not a card-face table`);
        continue;
      }
      if (isCardFace(name, read.value)) {
        const course = publishedCards(path.join(contentDir, language), language, live, !!row);
        problems.push(...hiddenLineProblems(label, language, read.value, course));
      }
      const hasVersion = read.value !== null && typeof read.value === 'object' && Object.hasOwn(read.value, 'course_version');
      if (!hasVersion) {
        if (name.startsWith('guided-')) problems.push(`${label}: a pack with no course_version`);
        continue;
      }
      const version = read.value.course_version;
      if (typeof version !== 'string' || version.trim().length === 0) {
        problems.push(`${label}: course_version must be a nonblank string`);
      } else if (version !== live) {
        problems.push(`${label}: course_version ${version} is not the live ${live}`);
      }
    }
  }
  return { problems, files, languages: languages.length };
}

export function main(argv = process.argv.slice(2), out = console, env = process.env) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const contentDir = path.resolve(argv[0] ?? path.join(here, '..', '..', 'public', 'content'));
  const admitted = argv[2]?.split(',');
  const file = env.OMALANG_ALPHA_SELECTION;
  const sha = env.OMALANG_ALPHA_SELECTION_SHA256;
  const authenticated = file !== undefined || sha !== undefined;
  const flagged = argv.includes('--expected-packs');
  let structural;
  if (authenticated || flagged) {
    if (argv[0]?.startsWith('--') || argv[1] !== '--languages') return 2;
    try { admittedLanguages(argv[2]); } catch { return 2; }
    if (authenticated && (!file?.trim() || !sha?.trim() || flagged || argv.length !== 3)) return 2;
    if (flagged) {
      if (argv.length !== 5 || argv[3] !== '--expected-packs') return 2;
      try { structural = expectedPacks(argv[4], admitted); } catch { return 2; }
    }
  } else if (argv[0]?.startsWith('--') || argv.length > 1 && (argv.length !== 3 || argv[1] !== '--languages' ||
      !admitted.every((code) => /^[a-z]{2}$/.test(code)) || new Set(admitted).size !== admitted.length)) {
    out.error('check-guided-packs: expected [contentDir] [--languages <csv>]');
    return 2;
  }
  let result;
  try {
    const selected = authenticated ? selectedGuided(file, sha, admitted) : undefined;
    result = guidedPackProblems(contentDir, { admitted, selected, structural });
  } catch {
    out.error('check-guided-packs: invalid evidence or files');
    return 1;
  }
  const { problems, files, languages } = result;
  for (const problem of problems) out.error(`check-guided-packs: ${problem}`);
  out.log(`check-guided-packs: ${files} files in ${languages} languages, ${problems.length} problems`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
