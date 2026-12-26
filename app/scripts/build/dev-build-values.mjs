/*
 * Dev build values (DEVSYNC A1, high tier). A private dev-channel build
 * (previewFeatures in hosting-rules.mjs) takes the dev Supabase pair and the
 * account-delete URL from one file outside the repo, POLKU_DEV_BUILD_VALUES_FILE,
 * and nowhere else. scripts/build/host-build.mjs puts them in the build
 * children's environment only. No message, error or return text of this
 * module holds a value: it names variables, line numbers and paths only.
 *
 * Live refusal: the SHA-256 of the URL host must not be in
 * LIVE_SUPABASE_HOST_SHA256. The master computes each digest with
 * `node scripts/build/dev-build-values.mjs --host-digest <NAME=VALUE file>`
 * (it prints the digest only). An empty or malformed list refuses every build
 * that read a values file. The anon key must be a public key and a supplied
 * delete URL must be the project's account-delete function.
 * Channel A alpha: the live-host refusal is lifted only
 * when the build environment holds POLKU_DEV_ALLOW_LIVE=1 exactly (never read
 * from the values file); every other check still applies.
 * `--scan-log <values file> <log file>` prints only how often the values occur
 * in a log, so a log can be checked without anyone seeing a value.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEV_BUILD_VALUES_FILE_ENV = 'POLKU_DEV_BUILD_VALUES_FILE';

export const DEV_BUILD_VALUE_NAMES = Object.freeze([
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'NEXT_PUBLIC_ACCOUNT_DELETE_FUNCTION_URL',
]);

const REQUIRED_NAMES = Object.freeze([
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
]);

/**
 * SHA-256 (hex) of each live Supabase project host. Owner input (A4).
 * @type {ReadonlyArray<string>}
 */
export const LIVE_SUPABASE_HOST_SHA256 = Object.freeze([
  '523137b2bdbcbefec161d753ff14ca6f3a003a8f40720c1a7d6b68ed83eabdd9',
]);

/** The build-environment opt-in that lets a dev build name a live host; only the value `1` counts. */
export const DEV_ALLOW_LIVE_ENV = 'POLKU_DEV_ALLOW_LIVE';

const DIGEST_RE = /^[0-9a-f]{64}$/;
const PLAIN_VALUE_RE = /^[^\s"'`]+$/;
const PUBLISHABLE_KEY_RE = /^sb_publishable_[A-Za-z0-9_-]{8,}$/;
const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
/** The deployed account-delete function path (Platform plan r2, part 2 step 4). */
export const DELETE_FUNCTION_PATH = '/functions/v1/account-delete';

export class DevBuildValuesError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DevBuildValuesError';
  }
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {NodeJS.Platform} platform
 */
export function devBuildValuesFile(env = process.env, platform = process.platform) {
  const file = env[DEV_BUILD_VALUES_FILE_ENV];
  if (!file) {
    throw new DevBuildValuesError(`BLOCKED-HOST dev build values: set ${DEV_BUILD_VALUES_FILE_ENV} to an absolute file path`);
  }
  const filePath = platform === 'win32' ? path.win32 : path.posix;
  if (!filePath.isAbsolute(file) || (platform === 'win32' && filePath.parse(file).root.length === 1)) {
    throw new DevBuildValuesError(`BLOCKED-HOST dev build values: ${DEV_BUILD_VALUES_FILE_ENV} must be an absolute file path`);
  }
  return file;
}

export function hostDigest(hostname) {
  return createHash('sha256').update(hostname, 'utf8').digest('hex');
}

function plainHttpsHost(text, name, { rootOnly }) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new DevBuildValuesError(`dev build values: ${name} is not a URL`);
  }
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    text.includes('?') ||
    text.includes('#') ||
    url.hostname === '' ||
    url.hostname.endsWith('.') ||
    (rootOnly && url.pathname !== '/')
  ) {
    throw new DevBuildValuesError(
      `dev build values: ${name} must be a plain https URL${rootOnly ? ' with no path' : ''}`,
    );
  }
  return url.hostname;
}

/**
 * B1: the browser bundle carries this key, so only a public key may pass: a
 * publishable key, or a legacy JWT whose payload role is 'anon'. A secret key,
 * a service_role (or any other role) JWT, a JWT whose header or payload does
 * not decode to a JSON object, and any other form are refused. The message
 * never holds the key or its payload.
 * @param {string} key
 */
export function checkPublicKey(key) {
  const refuse = () => {
    throw new DevBuildValuesError(
      'dev build values: NEXT_PUBLIC_SUPABASE_ANON_KEY is not a public key (a publishable key or an anon JWT); nothing was built',
    );
  };
  if (PUBLISHABLE_KEY_RE.test(key)) return;
  if (!JWT_RE.test(key)) refuse();
  // r3, B1: both the header and the payload segment must decode to a JSON
  // object, so a clipped or damaged legacy key is refused here instead of
  // building previews that cannot sign in. No signing secret is needed.
  const [headerPart, payloadPart] = key.split('.');
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  } catch {
    refuse();
  }
  if (header === null || typeof header !== 'object' || Array.isArray(header)) refuse();
  if (payload === null || typeof payload !== 'object' || payload.role !== 'anon') refuse();
}

export function parseDevBuildValues(text) {
  /** @type {Record<string, string>} */
  const values = {};
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    const at = line.indexOf('=');
    const name = at > 0 ? line.slice(0, at).trim() : '';
    if (!DEV_BUILD_VALUE_NAMES.includes(name)) {
      throw new DevBuildValuesError(
        `dev build values: line ${index + 1} is not NAME=VALUE with an allowed name`,
      );
    }
    if (Object.hasOwn(values, name)) {
      throw new DevBuildValuesError(`dev build values: ${name} appears twice`);
    }
    const value = line.slice(at + 1).trim();
    if (value === '') {
      throw new DevBuildValuesError(`dev build values: ${name} is empty`);
    }
    if (!PLAIN_VALUE_RE.test(value)) {
      throw new DevBuildValuesError(
        `dev build values: ${name} must be unquoted with no spaces`,
      );
    }
    values[name] = value;
  });
  for (const name of REQUIRED_NAMES) {
    if (!Object.hasOwn(values, name)) {
      throw new DevBuildValuesError(`dev build values: ${name} is missing`);
    }
  }
  return values;
}

function checkValueShapes(values, liveDigests) {
  if (
    !Array.isArray(liveDigests) ||
    liveDigests.length === 0 ||
    !liveDigests.every((digest) => typeof digest === 'string' && DIGEST_RE.test(digest))
  ) {
    throw new DevBuildValuesError(
      'refusing: the live-host digest list is empty or malformed; nothing was built',
    );
  }
  const host = plainHttpsHost(values.NEXT_PUBLIC_SUPABASE_URL, 'NEXT_PUBLIC_SUPABASE_URL', {
    rootOnly: true,
  });
  checkPublicKey(values.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const deleteUrl = values.NEXT_PUBLIC_ACCOUNT_DELETE_FUNCTION_URL;
  if (deleteUrl !== undefined) {
    plainHttpsHost(deleteUrl, 'NEXT_PUBLIC_ACCOUNT_DELETE_FUNCTION_URL', { rootOnly: false });
    // B2: exactly the deployed function on the project's origin (scheme, host
    // and port), never another port or a sibling function.
    const target = new URL(deleteUrl);
    const project = new URL(values.NEXT_PUBLIC_SUPABASE_URL);
    if (target.origin !== project.origin || target.pathname !== DELETE_FUNCTION_PATH) {
      throw new DevBuildValuesError(
        'dev build values: NEXT_PUBLIC_ACCOUNT_DELETE_FUNCTION_URL must be the account-delete function on the NEXT_PUBLIC_SUPABASE_URL origin',
      );
    }
  }
  return host;
}

/** Hosted builds require a live project. */
export function checkHostedBuildValues(values, liveDigests = LIVE_SUPABASE_HOST_SHA256) {
  const host = checkValueShapes(values, liveDigests);
  if (!liveDigests.includes(hostDigest(host))) {
    throw new DevBuildValuesError('refusing: hosted build values must name the live Supabase project; nothing was built');
  }
}

/**
 * @param {Record<string, string>} values
 * @param {ReadonlyArray<string>} [liveDigests]
 * @param {{ env?: Record<string, string | undefined> }} [options] the build environment, read for DEV_ALLOW_LIVE_ENV only
 * @returns {{ liveAllowed: boolean }} true only when a live host was let through by the flag
 */
export function checkDevBuildValues(values, liveDigests = LIVE_SUPABASE_HOST_SHA256, { env = {} } = {}) {
  const host = checkValueShapes(values, liveDigests);
  const liveHost = liveDigests.includes(hostDigest(host));
  if (liveHost && env?.[DEV_ALLOW_LIVE_ENV] !== '1') {
    throw new DevBuildValuesError(
      'refusing: the dev build values name the live Supabase project; nothing was built',
    );
  }
  return { liveAllowed: liveHost };
}

/**
 * Returns { status: 'absent' } when the file cannot be read (missing,
 * unreadable, or a directory). Otherwise returns the checked values or
 * throws a DevBuildValuesError.
 * @param {string} file
 * @param {{ liveDigests?: ReadonlyArray<string>, readFile?: (file: string, encoding: 'utf8') => unknown, env?: Record<string, string | undefined> }} [options]
 * @returns {{ status: 'absent' } | { status: 'loaded', values: Readonly<Record<string, string>>, liveAllowed?: true }}
 */
export function readDevBuildValues(
  file,
  { liveDigests = LIVE_SUPABASE_HOST_SHA256, readFile = fs.readFileSync, env = {} } = {},
) {
  let text;
  try {
    text = readFile(file, 'utf8');
  } catch {
    return { status: 'absent' };
  }
  const values = parseDevBuildValues(text);
  const { liveAllowed } = checkDevBuildValues(values, liveDigests, { env });
  const loaded = { status: 'loaded', values: Object.freeze({ ...values }) };
  return liveAllowed ? { ...loaded, liveAllowed: true } : loaded;
}

/**
 * The digest of the NEXT_PUBLIC_SUPABASE_URL host in a NAME=VALUE file.
 * @param {string} file
 * @param {(file: string, encoding: 'utf8') => unknown} [readFile]
 */
export function digestFromFile(file, readFile = fs.readFileSync) {
  const prefix = 'NEXT_PUBLIC_SUPABASE_URL=';
  const lines = String(readFile(file, 'utf8'))
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith(prefix));
  if (lines.length !== 1) {
    throw new DevBuildValuesError(
      'host digest: the file must hold exactly one NEXT_PUBLIC_SUPABASE_URL line',
    );
  }
  const host = plainHttpsHost(lines[0].slice(prefix.length).trim(), 'NEXT_PUBLIC_SUPABASE_URL', {
    rootOnly: true,
  });
  return hostDigest(host);
}

/**
 * B4: how many times the values file's values (and its Supabase URL host)
 * occur in a log text. Only the count leaves this function.
 * @param {Record<string, string>} values
 * @param {string} text
 */
export function countValuesInText(values, text) {
  const needles = [...Object.values(values)];
  if (values.NEXT_PUBLIC_SUPABASE_URL) {
    try {
      needles.push(new URL(values.NEXT_PUBLIC_SUPABASE_URL).hostname);
    } catch {
      // parseDevBuildValues does not check URLs; a bad URL adds no host needle.
    }
  }
  let count = 0;
  for (const needle of needles) {
    if (!needle) continue;
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
      count += 1;
    }
  }
  return count;
}

/**
 * r3, B4: a captured build log as text. UTF-8 (with or without a BOM) and
 * BOM-marked UTF-16LE (Windows PowerShell's default for `>` and Out-File) are
 * decoded; any other log that holds a NUL byte (UTF-16 without a BOM,
 * UTF-16BE, UTF-32, including a UTF-32LE BOM) is refused, so an unreadable capture can never pass as a
 * zero count. A string (an injected test reader) is used as it is.
 * @param {unknown} data
 * @returns {string}
 */
export function decodeLog(data) {
  if (typeof data === 'string') return data;
  const bytes = Buffer.from(/** @type {Uint8Array} */ (data));
  // r4, B4: a UTF-32LE BOM (FF FE 00 00) starts with the UTF-16LE BOM, so it
  // is refused before the UTF-16LE branch (a UTF-16LE log whose first
  // character is NUL is refused too: fail closed).
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xfe &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x00
  ) {
    throw new DevBuildValuesError(
      'scan log: the log is not UTF-8 or BOM-marked UTF-16LE; capture it as UTF-8 and scan again',
    );
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.subarray(2).toString('utf16le');
  }
  const body =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes;
  if (body.includes(0)) {
    throw new DevBuildValuesError(
      'scan log: the log is not UTF-8 or BOM-marked UTF-16LE; capture it as UTF-8 and scan again',
    );
  }
  return body.toString('utf8');
}

const USAGE =
  'usage: dev-build-values.mjs --host-digest <NAME=VALUE file> | --scan-log <values file> <log file>';

/**
 * @param {string[]} argv
 * @param {{ stdout?: (line: string) => void, stderr?: (line: string) => void, readFile?: (file: string, encoding?: 'utf8') => unknown }} [io]
 */
export function main(argv, { stdout = console.log, stderr = console.error, readFile } = {}) {
  if (Array.isArray(argv) && argv.length === 2 && argv[0] === '--host-digest') {
    try {
      stdout(digestFromFile(argv[1], readFile));
      return 0;
    } catch (error) {
      stderr(
        error instanceof DevBuildValuesError ? error.message : 'host digest: could not read the file',
      );
      return 1;
    }
  }
  if (Array.isArray(argv) && argv.length === 3 && argv[0] === '--scan-log') {
    const read = readFile ?? fs.readFileSync;
    try {
      const values = parseDevBuildValues(String(read(argv[1], 'utf8')));
      // r3, B4: the log is read as bytes (no encoding argument) and decoded by decodeLog.
      const count = countValuesInText(values, decodeLog(read(argv[2])));
      stdout(`values-in-log: ${count}`);
      return count === 0 ? 0 : 1;
    } catch (error) {
      stderr(
        error instanceof DevBuildValuesError ? error.message : 'scan log: could not read a file',
      );
      return 2;
    }
  }
  stderr(USAGE);
  return 2;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exitCode = main(process.argv.slice(2));
}
