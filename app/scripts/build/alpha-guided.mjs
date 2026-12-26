import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { checkInventory } from '../not-public.mjs';
import { courseList, courseRow } from '../../src/lib/courseLanguages.mjs';
import { emptyGrammar } from './empty-grammar.mjs';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
export const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  equal(Object.keys(obj).sort(), [...keys].sort());
export function requireAlpha(ok) {
  if (!ok) throw new Error('Invalid private Guided evidence');
}
export function regular(file) {
  const stat = fs.lstatSync(file);
  requireAlpha(stat.isFile() && stat.nlink === 1 && path.resolve(file) === fs.realpathSync.native(file));
  return fs.readFileSync(file);
}
// Content also carries real-valued probabilities (including 1.0).
// Only integer fields and proof vectors have the integer wire contract.
const integerFields=new Set(('schema schema_version lessons exercise_instances ordinal position node nodeIndex nodes choices count '+
  'visible grammar_count allowed blocked p003Revision at total_lessons length bytes encoded encodedBytes cap '+
  'members member_bytes starter_lessons max_file_bytes').split(' '));
const integerPairs=new Set(['opens','answers','resumes']);
export function parse(bytes) {
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  let keys=0,zeroLessons=false;
  const nonIntegers=new WeakSet();
  const result=JSON.parse(text,function(key,value,context){
    if (value && typeof value==='object' && !Array.isArray(value)) keys+=Object.keys(value).length;
    if (typeof value==='number') {
      // Inspect the authenticated token. Conversion to double can turn a
      // fraction or exponent into the exact integer the proof expects.
      requireAlpha(Number.isFinite(value));
      if(key==='lessons'){
        requireAlpha(/^(?:0|[1-9]\d*)$/.test(context.source));
        if(context.source==='0')zeroLessons=true;
      }
      if(!/^-?(?:0|[1-9]\d*)$/.test(context.source) || !Number.isSafeInteger(value)){
        requireAlpha(!integerFields.has(key));
        if(Array.isArray(this))nonIntegers.add(this);
      }
    }
    if(integerPairs.has(key))requireAlpha(!nonIntegers.has(value));
    return value;
  });
  // Match complete strings (including values), so colons in text cannot be counted.
  for(const token of text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)) if(token[1]) keys--;
  requireAlpha(keys===0);
  if(zeroLessons){
    const generated=result && typeof result==='object' && typeof result.language==='string' ? emptyGrammar(result.language) : null;
    requireAlpha(generated && Buffer.from(bytes).equals(generated.files['grammar/'+generated.receiptPath]));
  }
  return result;
}

export function admittedLanguages(csv) {
  const languages = courseList(csv);
  requireAlpha(languages);
  return languages;
}

export function exactLanguageRoots(content, admitted) {
  const dirs = fs.readdirSync(content, { withFileTypes: true })
    .filter(entry => !entry.isFile()).map(entry => entry.name).sort();
  // Folders come in the alphabet's order, an admission in the order of the course list.
  requireAlpha(equal(dirs, [...admitted].sort()));
}

export function schemaFor(language, filename) {
  const version = courseRow(language)?.pack;
  requireAlpha(version && filename === 'guided-v' + version + '.' + language + '.json');
  return 'guided-pack.v' + version;
}

export function validateSelection(map, admitted) {
  requireAlpha(Array.isArray(admitted) && equal(admittedLanguages(admitted.join(',')), admitted) && exact(map, admitted));
  for (const language of admitted) {
    const row = map[language];
    requireAlpha(exact(row, ['filename', 'schema', 'course_version', 'sha256']) &&
      row.schema === schemaFor(language, row.filename) && hex(row.sha256) &&
      typeof row.course_version === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(row.course_version));
  }
  return map;
}

export function selectedGuided(file, sha256, admitted) {
  const bytes = regular(file);
  requireAlpha(digest(bytes) === sha256);
  const map = validateSelection(parse(bytes), admitted);
  // Only nested objects with string leaves are valid. Count keys in the input
  // as well, so JSON.parse cannot silently discard a duplicate member.
  const source = bytes.toString('utf8');
  requireAlpha([...source.matchAll(/"(?:[^"\\]|\\.)*"\s*:/g)].length === admitted.length * 5);
  return map;
}

export function expectedPacks(csv, admitted) {
  const rows = csv.split(',').map(pair => {
    const [language, filename, ...extra] = pair.split('=');
    requireAlpha(!extra.length);
    return [language, { filename, schema: schemaFor(language, filename) }];
  });
  const result = Object.fromEntries(rows);
  requireAlpha(rows.length === admitted.length && exact(result, admitted));
  return result;
}

// Used only by the Next config. Keep every operator path outside the generated
// module. A missing or changed admission must never become a legacy fallback.
export function browserAlpha(appRoot, buildId) {
  const prefix = path.dirname(appRoot) + '.omalang-';
  const launchFile = prefix + 'launch.json';
  const pinFile = prefix + 'course-pin.json';
  if (!fs.lstatSync(launchFile, { throwIfNoEntry: false })) {
    requireAlpha(!process.env.POLKU_PRIVATE_CONTENT_ROOT);
    requireAlpha(!fs.existsSync(pinFile) || !Object.hasOwn(parse(regular(pinFile)), 'alpha'));
    return '';
  }
  const launch = parse(regular(launchFile));
  if (launch.version === 1 && process.platform === 'win32') return '';
  const inv = regular(prefix + 'build-inventory.json');
  const pin = regular(pinFile);
  const { alpha } = parse(pin);
  requireAlpha(launch.version === 2 && launch.languages === alpha.admitted &&
    launch.languages === process.env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES && buildId && buildId !== 'dev' && digest(inv) === launch.inventorySha256 &&
    digest(pin) === parse(inv).pinSha256 && digest(JSON.stringify(alpha)) === parse(inv).alphaSha256);
  const {contentRoot,contentRootSha256,profileSha256}=parse(inv);
  const bytes=regular(path.join(launch.taskRoot,'alpha-profile.json'));
  const profile=parse(bytes);
  requireAlpha(hex(contentRootSha256) && profileSha256===launch.profileSha256 && digest(bytes)===profileSha256 &&
    contentRoot===process.env.POLKU_PRIVATE_CONTENT_ROOT && profile.contentRoot===contentRoot &&
    profile.contentRootSha256===contentRootSha256 && profile.appRoot===appRoot &&
    path.isAbsolute(contentRoot) && fs.realpathSync(contentRoot)===contentRoot &&
    !contentRoot.startsWith(path.dirname(appRoot)+'/'));
  checkInventory(contentRoot, parse(pin),{exactRoots:true});
  const {releases,languages}=parse(pin);
  const stored=parse(inv);
  for(const lang of languages) {
    for(const [name,sha] of stored.courses?.[lang]?.files??[]) {
      if(name.startsWith('grammar/') || name==='search.'+releases[lang].version+'.json')requireAlpha(digest(regular(path.join(contentRoot,lang,name)))===sha);
    }
  }
  const courses=Object.fromEntries(languages.map(lang=>[lang,{...releases[lang].contentSha256,
    ...Object.fromEntries((stored.courses?.[lang]?.files??[]).filter(([name])=>name==='search.'+releases[lang].version+'.json')),
    ...(stored.courses?.[lang]?.prior && {[stored.courses[lang].prior.name]:stored.courses[lang].prior.sha256}),
    'manifest.json':releases[lang].manifestSha256}]));
  return JSON.stringify({ ...alpha, buildId, inventorySha256: digest(inv),courses });
}
