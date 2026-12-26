'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const BUILD_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const BUILD_ID_FILE = path.join(__dirname, '..', '..', '.polku-build-id');

function formatUtcTimestamp(now) {
  return now.toISOString().replace(/\D/g, '').slice(0, 14);
}

function resolveBuildId(env = {}, now) {
  const override = env.POLKU_BUILD_ID_OVERRIDE;
  let value;

  if (typeof override === 'string' && override.length > 0) {
    value = override;
  } else {
    const commit = env.VERCEL_GIT_COMMIT_SHA;
    if (typeof commit === 'string' && commit.length > 0) {
      value = commit.slice(0, 12);
    } else {
      value = `local-${formatUtcTimestamp(now)}`;
    }
  }

  if (!BUILD_ID_RE.test(value)) {
    throw new Error(`invalid build id: ${value}`);
  }

  return value;
}

function readGrammarFile(root, relative, optional = false) {
  const parts = relative.split('/');
  let file = root;
  try {
    if (!fs.lstatSync(file).isDirectory()) throw new Error('Invalid grammar content root: ' + file);
    for (const [index, part] of parts.entries()) {
      file = path.join(file, part);
      const stat = fs.lstatSync(file);
      const expected = index === parts.length - 1 ? stat.isFile() : stat.isDirectory();
      if (!expected) throw new Error('Grammar path is not a regular file or directory: ' + relative);
    }
  } catch (error) {
    if (optional && error.code === 'ENOENT') return undefined;
    throw error;
  }
  return fs.readFileSync(file);
}

function readJson(bytes) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

function readGrammarPair(contentRoot, language, requirePointers) {
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  if (!/^[a-z]{2}$/.test(language)) throw new Error('Invalid grammar language: ' + language);
  const base = `${language}/grammar/`;
  const pointerBytes = readGrammarFile(contentRoot, base + 'catalog.pointer.json', !requirePointers);
  if (pointerBytes === undefined) return;
  const pointer = readJson(pointerBytes);
  if (pointer?.schema_version !== 1 || pointer.language !== language ||
      typeof pointer.release_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pointer.release_id) ||
      typeof pointer.catalog_path !== 'string' || !/^releases\/[A-Za-z0-9][A-Za-z0-9._-]*\/catalog\.json$/.test(pointer.catalog_path) ||
      typeof pointer.release_receipt_path !== 'string' || !/^releases\/[A-Za-z0-9][A-Za-z0-9._-]*\/release-receipt\.json$/.test(pointer.release_receipt_path) ||
      typeof pointer.catalog_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pointer.catalog_sha256) ||
      typeof pointer.receipt_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pointer.receipt_sha256)) {
    throw new Error('Invalid admitted grammar pointer: ' + language);
  }
  const catalog = readGrammarFile(contentRoot, base + pointer.catalog_path);
  const receipt = readGrammarFile(contentRoot, base + pointer.release_receipt_path);
  if (hash(catalog) !== pointer.catalog_sha256 ||
      hash(receipt) !== pointer.receipt_sha256) {
    throw new Error('Admitted grammar artifact digest mismatch: ' + language);
  }
  const identity = {
    pointerSha256: hash(pointerBytes),
    releaseId: pointer.release_id,
    catalogPath: `/content/${base}${pointer.catalog_path}`,
    receiptPath: `/content/${base}${pointer.release_receipt_path}`,
    catalogSha256: pointer.catalog_sha256,
    receiptSha256: pointer.receipt_sha256,
  };
  return { identity, pointer, catalog, receipt };
}

function buildGrammarIdentities(contentRoot, languages, requirePointers) {
  const table = {};
  for (const language of languages) {
    if (language === 'fi') continue;
    const pair = readGrammarPair(contentRoot, language, requirePointers);
    if (pair) table[language] = pair.identity;
  }
  return table;
}

function buildGrammarPublication(contentRoot, languages, requirePointers, parseReference) {
  const identities = {};
  const references = {};
  for (const language of languages) {
    const pair = readGrammarPair(contentRoot, language, requirePointers && language !== 'fi');
    if (!pair) continue;
    const { pointer, identity, receipt, catalog } = pair;
    if (language !== 'fi') identities[language] = identity;
    const excluded = pointer.content_status !== 'production' || pointer.fixture === true ||
      pointer.preview === true || pointer.review_status === 'unreviewed';
    if (parseReference(language, identity, readJson(receipt), readJson(catalog), excluded)) {
      references[language] = identity;
    }
  }
  return { identities, references };
}

if (require.main === module) {
  try {
    const buildId = resolveBuildId(process.env, new Date());
    fs.writeFileSync(BUILD_ID_FILE, buildId);
    console.log(`build id ${buildId}`);
    process.exitCode = 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

module.exports = { BUILD_ID_FILE, resolveBuildId, buildGrammarIdentities, buildGrammarPublication };
