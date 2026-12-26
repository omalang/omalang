// The public sample builds without a Reader catalogue or course releases.
// Private builds require a signed inventory and course records.
import { verifyGeneration } from '../not-public.mjs';
import { bindReviews, hostReviews, reviewEnvironment } from './host-face-reviews.mjs';
import { folderTree, inspectCourse, reportReviews } from '../not-public.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import {
  DEV_CHANNEL_MARKER,
  DEV_CHANNEL_MARKER_TEXT,
  isDevChannel,
  pagesHeadersFile,
  pagesRedirectsFile,
  previewFeatures,
  privateAlpha,
  PRIVATE_ALPHA_HOST,
  PRIVATE_ALPHA_KIND,
  PRIVATE_ALPHA_MARKER,
  PRIVATE_ALPHA_MARKER_TEXT,
  PUBLIC_RELEASE_LANGUAGES,
  publicLanguageAdmissionMessage,
  publicReleaseLanguages,
  SHELL_REWRITES,
} from '../../hosting-rules.mjs';
import {
  deniedPathHits,
  languageFolderHits,
  previewBuildEnv,
  previewContentHits,
  readerSectionHits,
  releaseDiagnostic,
  releaseHitProblems,
  stagedOutputProblems,
  UNRELEASED_LANGUAGE,
  isR2Object,
} from './check-public-build.mjs';
import { grammarReleaseLayers, preflightPruneInput, pruneUnpointedReleases } from './grammar-releases.mjs';
import {
  pruneErrorMessage, pruneUnreachableObjects, sentenceLayerFolders, sentenceObjectLayers, sentenceOrdinalLanguages,
} from './sentence-objects.mjs';
import { packageReaderShellSegments } from './reader-shell-segments.mjs';
import {
  DEV_ALLOW_LIVE_ENV,
  DEV_BUILD_VALUE_NAMES,
  DEV_BUILD_VALUES_FILE_ENV,
  DevBuildValuesError,
  devBuildValuesFile,
  readDevBuildValues,
} from './dev-build-values.mjs';
import { COURSES } from '../../src/lib/courseLanguages.mjs';
import { schemaFor, parse as strictJson, admittedLanguages, selectedGuided } from './alpha-guided.mjs';
import {
  alphaInventory, assemblePrivateContent, checkInventory, checkTreeFiles, freshOutput, layerDigests, priorPack,
  simpleTreeRegistry, linuxLifecycle, readLinuxProfile, preflightEnv, sourceInventory, svReleaseOnly, treeDigest,
  verifyTheme3,
} from '../not-public.mjs';
import { guidedPackProblems } from './check-guided-packs.mjs';
import { nextSampleEnv, publicSampleValue } from './public-sample.mjs';

function readerCatalogue() {
  throw new HostBuildError("The Reader catalogue needs course records that aren't in this repository");
}

const COURSE_ROLES = ['outline', 'membership', 'pedagogy', 'locator', 'grammar_eligibility', 'course_gating', 'lakes'];
const GRAMMAR_POINTER = 'grammar/catalog.pointer.json';
const EXPORT_RECORD = 'polku-omalang-export.json';
const THEME_MERGE = 'theme_merge.v1.json';
const OMALANG_INVENTORY_ENV = 'POLKU_OMALANG_BUILD_INVENTORY_SHA256';
const THEME3_ENV = 'NEXT_PUBLIC_POLKU_THEME3';
const THEME3_SCOPE_NAMES = new Set([
  THEME3_ENV, 'NEXT_PUBLIC_POLKU_PRODUCT', 'POLKU_BUILD_CHANNEL', 'POLKU_DEPLOY_TARGET',
  'POLKU_INDEXABLE', 'POLKU_PREVIEW', 'VERCEL', 'CF_PAGES',
]);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSha256 = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const publicSamplePlans = new WeakSet();
const isJsonBasename = (value) => typeof value === 'string' && /^[^./\\:\x00-\x1f][^/\\:\x00-\x1f]*\.json$/.test(value);
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export const TARGETS = Object.freeze(['server', 'static', 'cloudflare']);

export const APP_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

export class HostBuildError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'HostBuildError';
    this.exitCode =
      Number.isInteger(options.exitCode) && options.exitCode !== 0
        ? options.exitCode
        : 1;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

class Theme3ScopeError extends HostBuildError {
  constructor() {
    super('NEXT_PUBLIC_POLKU_THEME3 requires a pinned Omalang DEV export or a local Omalang preview');
  }
}

function copyEnvironment(environment) {
  const source = environment ?? process.env;
  const copy = {};
  for (const key of Object.keys(source)) {
    // This setting is consumed by the dev build driver only.
    if (key.toUpperCase() === DEV_BUILD_VALUES_FILE_ENV) continue;
    const value = source[key];
    if (value !== undefined) copy[key] = value;
  }
  return copy;
}

export function normalizeTarget(target) {
  if (target === undefined || target === null) return 'server';
  if (typeof target !== 'string' || !TARGETS.includes(target)) {
    throw new HostBuildError(
      `unknown target; expected one of ${TARGETS.join(', ')} (${releaseDiagnostic('invalid-target')})`,
    );
  }
  return target;
}

export function parseTarget(argv = []) {
  if (!Array.isArray(argv)) {
    throw new HostBuildError('target arguments must be an array');
  }
  const args = [...argv];
  if (args.length === 0) return 'server';
  if (!args.every((argument) => typeof argument === 'string')) {
    throw new HostBuildError('target arguments must be strings');
  }

  let value;
  if (args[0] === '--target') {
    if (args.length === 1) {
      throw new HostBuildError('target value is required after --target');
    }
    if (args.length > 2) {
      throw new HostBuildError('unexpected arguments after the --target value');
    }
    value = args[1];
  } else if (args[0].startsWith('--target=')) {
    if (args.length > 1) {
      throw new HostBuildError('unexpected arguments after --target');
    }
    value = args[0].slice('--target='.length);
  } else {
    if (args.length !== 1 || args[0].startsWith('-')) {
      throw new HostBuildError(`unknown arguments (${releaseDiagnostic('invalid-target')})`);
    }
    value = args[0];
  }

  if (!value) {
    throw new HostBuildError('target value is required');
  }
  return normalizeTarget(value);
}

// The launcher writes this input beside the checkout before npm starts. Its
// fields come from the tool pins and successful preflight, not npm's env.
const OMALANG_LIFECYCLE_SCRIPT = 'node scripts/cf/build-cloudflare.mjs';
const PACKAGE_ENTRY = 'scripts/cf/build-cloudflare.mjs';
const guardedSteps = new WeakMap();
const guardedPlans = new WeakSet();
const omalangSteps = new WeakSet();
const unpinnedPlanScopes = new WeakMap();
const unpinnedStepScopes = new WeakMap();

function hasOmalangLaunch(appRoot) {
  return fs.lstatSync(preflightPaths(appRoot).launchPath, { throwIfNoEntry: false }) !== undefined;
}

function assertCleanEnvironment(actual, expected, boundary) {
  const values = new Map();
  for (const [name, value] of Object.entries(actual)) {
    const key = name.toUpperCase();
    if (values.has(key)) throw new HostBuildError(boundary + ' has an environment name collision');
    values.set(key, value);
  }
  for (const [name, value] of Object.entries(expected)) {
    const key = name.toUpperCase();
    if (!values.has(key) || values.get(key) !== value) {
      throw new HostBuildError(boundary + ' environment differs at ' + name);
    }
    values.delete(key);
  }
  if (values.size) throw new HostBuildError(boundary + ' has undeclared environment names');
}

function hasTheme3(env) {
  return Object.keys(env).some((name) => name.toUpperCase() === THEME3_ENV);
}

function theme3BuildScope(target, env) {
  const names = Object.keys(env);
  const folded = names.map((name) => name.toUpperCase());
  // Reject names whose interpretation could differ between the plan and the
  // Windows child, including case aliases of the local preview selectors.
  const ambiguous = new Set(folded).size !== names.length ||
    names.some((name, index) => name !== folded[index] && THEME3_SCOPE_NAMES.has(folded[index]));
  return Object.freeze({
    target,
    channel: env.POLKU_BUILD_CHANNEL,
    localPreview: !ambiguous && env.NEXT_PUBLIC_POLKU_PRODUCT === 'omalang' && env.POLKU_INDEXABLE !== '1' &&
      previewBuildEnv({ ...env, POLKU_DEPLOY_TARGET: target }),
  });
}

function permitsTheme3(scope) {
  return scope?.localPreview && (scope.target === 'static' || scope.target === 'server') &&
    (scope.channel === undefined || scope.channel === 'dev');
}

function assertTheme3Scope(scope, env) {
  if (!permitsTheme3(scope) || env[THEME3_ENV] !== '1') throw new Theme3ScopeError();
}

function assertNoLocalEnvironment(appRoot, boundary) {
  const names = fs.readdirSync(appRoot);
  if (names.some((name) => /^\.env/i.test(name))) {
    throw new HostBuildError(boundary + ' has a local environment input');
  }
  if (names.some((name) => /^\.npmrc$/i.test(name))) {
    throw new HostBuildError(boundary + ' has a project npmrc');
  }
}

function omalangLifecycle(appRoot, actual) {
  const boundary = 'Omalang npm lifecycle';
  if (!['win32', 'linux'].includes(process.platform) || process.cwd() !== appRoot ||
      !isDeepStrictEqual(process.argv.slice(1), [path.join(appRoot, PACKAGE_ENTRY)])) {
    throw new HostBuildError(boundary + ' must enter from the candidate app');
  }
  assertNoLocalEnvironment(appRoot, boundary);
  const launchPath = preflightPaths(appRoot).launchPath;
  const launch = plainJson(externalFile(launchPath, path.dirname(appRoot)));
  if (process.platform === 'linux') {
    try { return linuxLifecycle(appRoot, launch, preflightPaths(appRoot), actual); }
    catch (error) {
      // An accounts refusal names its variable and holds no value.
      if (error instanceof DevBuildValuesError) throw new HostBuildError(error.message);
      throw new HostBuildError(boundary + ' has invalid Linux launch pins');
    }
  }
  if (!isRecord(launch) || launch.version !== 1 || !isSha256(launch.inventorySha256) ||
      !Object.hasOwn(launch, 'theme3') || typeof launch.theme3 !== 'boolean' ||
      ![launch.node, launch.systemRoot, launch.taskRoot].every((file) =>
        typeof file === 'string' && path.isAbsolute(file)) ||
      (launch.turbopackRoot != null && !path.isAbsolute(launch.turbopackRoot))) {
    throw new HostBuildError(boundary + ' has invalid launch pins');
  }

  const packageFile = path.join(appRoot, 'package.json');
  const packageBytes = plainBytes(packageFile);
  if (sha256(packageBytes) !== launch.packageSha256 ||
      sha256(plainBytes(path.join(appRoot, PACKAGE_ENTRY))) !== launch.entrySha256 ||
      process.execPath !== launch.node) {
    throw new HostBuildError(boundary + ' tool or package identity differs');
  }
  const pkg = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(packageBytes));
  if (pkg.scripts?.['build:cloudflare'] !== OMALANG_LIFECYCLE_SCRIPT ||
      typeof pkg.name !== 'string' || typeof pkg.version !== 'string') {
    throw new HostBuildError(boundary + ' script identity differs');
  }

  const { node, systemRoot, taskRoot } = launch;
  const system32 = path.join(systemRoot, 'System32');
  const nodeDir = path.dirname(node);
  const npm = path.join(nodeDir, 'node_modules/npm');
  const binDirs = [];
  for (let dir = appRoot; ; dir = path.dirname(dir)) {
    binDirs.push(path.join(dir, 'node_modules/.bin'));
    if (path.dirname(dir) === dir) break;
  }
  binDirs.push(path.join(npm, 'node_modules/@npmcli/run-script/lib/node-gyp-bin'), nodeDir, system32, systemRoot);
  const prefix = path.join(appRoot, '${APPDATA}', 'npm');
  const taskHome = path.join(taskRoot, 'home');
  const temp = path.join(taskRoot, 'temp');
  const expected = {
    SystemRoot: systemRoot,
    SystemDrive: path.parse(systemRoot).root.slice(0, 2),
    WINDIR: systemRoot,
    ComSpec: path.join(system32, 'cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PATH: binDirs.join(path.delimiter),
    TEMP: temp,
    TMP: temp,
    HOME: taskHome,
    npm_config_userconfig: path.join(taskRoot, 'user.npmrc'),
    npm_config_globalconfig: path.join(taskRoot, 'global.npmrc'),
    npm_config_cache: path.join(taskRoot, 'cache'),
    npm_config_offline: 'true',
    npm_config_update_notifier: 'false',
    npm_config_ignore_scripts: 'true',
    npm_config_workspaces: 'false',
    POLKU_BUILD_CHANNEL: 'dev',
    NEXT_PUBLIC_POLKU_PRODUCT: 'omalang',
    NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES: launch.languages,
    NEXT_PUBLIC_POLKU_GUIDED: '1',
    NEXT_PUBLIC_POLKU_WOVEN_GRAMMAR: '1',
    NEXT_PUBLIC_POLKU_SIGN_UP: 'false',
    POLKU_PACKS_BUILD: '0',
    [OMALANG_INVENTORY_ENV]: launch.inventorySha256,
    ...(launch.theme3 ? { [THEME3_ENV]: '1' } : {}),
    ...Object.fromEntries(DEV_BUILD_VALUE_NAMES.map((name) => [name, ''])),
    ...(launch.turbopackRoot ? { POLKU_TURBOPACK_ROOT: launch.turbopackRoot } : {}),
    // Exact derivations of the reviewed Windows npm 11.9.0 lifecycle.
    COLOR: '0',
    EDITOR: path.join(systemRoot, 'notepad.exe'),
    INIT_CWD: appRoot,
    NODE: node,
    PROMPT: '$P$G',
    npm_command: 'run',
    npm_config_global_prefix: prefix,
    npm_config_init_module: path.join(taskHome, '.npm-init.js'),
    npm_config_local_prefix: appRoot,
    npm_config_node_gyp: path.join(npm, 'node_modules/node-gyp/bin/node-gyp.js'),
    npm_config_noproxy: '',
    npm_config_npm_version: '11.9.0',
    npm_config_prefix: prefix,
    npm_config_user_agent: 'npm/11.9.0 node/' + process.version + ' win32 ' + process.arch + ' workspaces/false',
    npm_execpath: path.join(npm, 'bin/npm-cli.js'),
    npm_lifecycle_event: 'build:cloudflare',
    npm_lifecycle_script: OMALANG_LIFECYCLE_SCRIPT,
    npm_node_execpath: node,
    npm_package_json: packageFile,
    npm_package_name: pkg.name,
    npm_package_version: pkg.version,
  };
  assertCleanEnvironment(actual, expected, boundary);
  return { env: expected };
}

function faceCheck(fn) {
  try { return fn(); }
  catch (error) {
    const message = /^code face-review-required, count [0-9]+$/.test(error?.message)
      ? error.message : releaseDiagnostic('face-review-required');
    throw new HostBuildError(message);
  }
}

export function createBuildPlan(options = {}) {
  const target = normalizeTarget(options.target);
  const appRoot = path.resolve(options.appRoot ?? APP_ROOT);
  let env = copyEnvironment(options.env);
  // A signed launch file identifies the export independently of
  // the selectors supplied by npm or by an explicit caller environment.
  const guarded = hasOmalangLaunch(appRoot);
  let selection;
  // True only when the Linux lifecycle says the signed profile turns accounts on.
  let accounts = false;
  if (!guarded && Object.keys(env).some(k=>/^POLKU_PRIVATE_CONTENT_ROOT$/i.test(k))) throw new HostBuildError('Private source requires launch');
  if (!guarded && Object.keys(env).some((name) => /^POLKU_BUILD_KIND$/i.test(name))) {
    throw new HostBuildError('POLKU_BUILD_KIND requires the signed Omalang launch');
  }
  if (Object.keys(env).some(name => /^OMALANG_ALPHA_SELECTION(?:_SHA256)?$/i.test(name))) {
    throw new HostBuildError('Private Guided selectors require a guarded checker');
  }
  let originalScope;
  const omalang = omalangDev(target, env);
  if (guarded && !omalang) {
    throw new HostBuildError('Omalang launch product, channel or target differs');
  }
  if (omalang && Object.keys(env).some((name) => name.toUpperCase() === DEV_ALLOW_LIVE_ENV)) {
    throw new HostBuildError('Omalang DEV forbids POLKU_DEV_ALLOW_LIVE');
  }
  if (guarded) {
    ({ env, selection, accounts = false } = omalangLifecycle(appRoot, process.env));
    if (options.env !== undefined) {
      assertCleanEnvironment(options.env, env, 'Omalang npm lifecycle');
    }
  } else {
    const flagged = hasTheme3(env);
    if (omalang && (options.env === undefined || flagged)) {
      throw new HostBuildError('Omalang export requires a validated Omalang Lane launch');
    }
    originalScope = theme3BuildScope(target, env);
    if (flagged) assertTheme3Scope(originalScope, env);
  }
  const omalangInventorySha256 = env[OMALANG_INVENTORY_ENV];
  delete env[OMALANG_INVENTORY_ENV];

  let publicSample;
  try {
    publicSample = publicSampleValue(appRoot, target, env.POLKU_PUBLIC_SAMPLE) === '1';
  } catch (error) {
    throw new HostBuildError(error.message, { cause: error });
  }
  if (publicSample) {
    regularFiles(path.join(appRoot, 'public', 'sample-pack'));
    env.NEXT_PUBLIC_POLKU_PRODUCT = 'omalang';
  }

  const review = faceCheck(() => reviewEnvironment({ ...env, POLKU_DEPLOY_TARGET: target }, publicSample));
  env = review.env;

  if (isDevChannel(env) && env.POLKU_INDEXABLE === '1') {
    throw new HostBuildError(
      'refusing: a dev-channel build (POLKU_BUILD_CHANNEL=dev) cannot be indexable; unset POLKU_INDEXABLE',
    );
  }

  // AS-02: every child gets the requested target explicitly. `next build` adds
  // the project's env files to its environment, but an inherited value wins
  // over every file, so a server build can never turn into a static export
  // that skips the export finalization below.
  env.POLKU_DEPLOY_TARGET = target;

  if (omalang && !publicSample) {
    throw new HostBuildError("The first lesson needs course records that aren't in this repository");
  }

  // Omalang DEV uses local learner state. Even a readable protected values
  // file must never be opened for this product. Empty values stay present.
  // The one exception is a Linux launch with the signed accounts setting.
  // The lifecycle has compared these values with the profile's hashed file.
  if (omalang && accounts) {
    for (const name of DEV_BUILD_VALUE_NAMES) {
      if (!env[name]) throw new HostBuildError(`dev build values: ${name} is missing`);
    }
    // Recorded clips stay off; the device's own voice stays on (addendum 6).
    env.NEXT_PUBLIC_POLKU_AUDIO = 'device';
    (options.log ?? console.log)(`dev build values: Omalang accounts on: ${DEV_BUILD_VALUE_NAMES.join(', ')} (values not shown)`);
  } else if (omalang) {
    for (const name of DEV_BUILD_VALUE_NAMES) env[name] = '';
    (options.log ?? console.log)('dev build values: Omalang accounts off');
  } else if (previewFeatures(env)) {
    // Configured DEV builds blank inherited values before loading the file.
    for (const name of DEV_BUILD_VALUE_NAMES) env[name] = '';
    if (options.devValuesFile || options.resolveDevValuesFile) {
      const log = options.log ?? console.log;
      let loaded;
      try {
        const file = options.devValuesFile || options.resolveDevValuesFile(options.env ?? process.env);
        loaded = readDevBuildValues(file, {
          liveDigests: options.liveHostDigests,
          readFile: options.readDevValuesFile,
          env,
        });
      } catch (error) {
        if (error instanceof DevBuildValuesError) throw new HostBuildError(error.message);
        throw new HostBuildError('dev build values: could not be checked; nothing was built');
      }
      if (loaded.status === 'loaded') {
        Object.assign(env, loaded.values);
        // OD-1 (a): the dev project has no audio clips; audio stays off as before.
        env.NEXT_PUBLIC_POLKU_AUDIO = '0';
        log(`dev build values: loaded ${Object.keys(loaded.values).join(', ')} (values not shown)`);
        if (loaded.liveAllowed) {
          log(`dev build values: live host allowed by ${DEV_ALLOW_LIVE_ENV}=1 (channel A alpha); values not shown`);
        }
      } else {
        log('dev build values: none read (file missing or unreadable); sign-in stays off');
      }
    }
  }

  const script = (relativePath) => path.join(appRoot, relativePath);
  const makeStep = (id, args) => ({
    id,
    command: process.execPath,
    args,
    cwd: appRoot,
    env: { ...env },
  });
  const appShell = makeStep('build-app-shell', [script('scripts/offline/build-app-shell.cjs')]);
  if (publicSample) {
    const manifest = JSON.parse(fs.readFileSync(script('public/sample-pack/manifest.json'), 'utf8'));
    const language = manifest?.language;
    if (typeof language !== 'string' || !/^[a-z]{2,3}$/.test(language)) {
      throw new HostBuildError('public sample pack manifest must name a valid language code');
    }
    appShell.env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES = language;
  }

  let steps = [
    makeStep('write-build-id', [
      script('scripts/offline/write-build-id.cjs'),
    ]),
    makeStep('build-sentence-worker', [
      script('scripts/build-sentence-worker.mjs'),
    ]),
    makeStep('next-build', [
      script('node_modules/next/dist/bin/next'),
      'build',
    ]),
    appShell,
  ];

  if (!publicSample) readerCatalogue();
  steps.push(makeStep('check-guided-packs', [script('scripts/build/check-guided-packs.mjs'), env.POLKU_PRIVATE_CONTENT_ROOT ?? script('public/content')]));

  if (publicSample) {
    const skipped = ['build-reader-catalogue', 'build-release-size-manifest', 'build-packs', 'check-guided-packs'];
    const log = options.log ?? console.log;
    for (const id of skipped) log(`public sample: skipped ${id}`);
    steps = steps.filter(({ id }) => !skipped.includes(id));
  }

  if (omalang) {
    for (const step of steps) omalangSteps.add(step);
  }
  if (guarded) {
    const expected = Object.freeze({ ...env });
    const launchHash = selection && sha256(plainBytes(preflightPaths(appRoot).launchPath));
    const authority = selection && Object.freeze({ ...selection });
    for (const step of steps) {
      if (['build-release-size-manifest', 'check-guided-packs'].includes(step.id)) {
        step.args.push('--languages', env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES);
        if (step.id === 'build-release-size-manifest') {
          step.args.push('--verify');
          if(selection) step.args.push('--root',env.POLKU_PRIVATE_CONTENT_ROOT);
        }
      }
      const checker = selection && step.id === 'check-guided-packs';
      const child = checker ? Object.freeze({ ...expected, ...selection }) : expected;
      if (checker) step.env = { ...child };
      guardedSteps.set(step, Object.freeze({
        id: step.id, command: step.command, cwd: step.cwd,
        args: Object.freeze([...step.args]), env: child, checker: !!checker, launchHash, authority,
      }));
    }
    Object.freeze(steps);
  }
  const outDir = path.join(appRoot, 'out');
  const plan = {
    target,
    appRoot,
    env,
    omalangInventorySha256,
    outDir,
    pages: target === 'cloudflare',
    requiresOut: target !== 'server',
    steps,
  };
  bindReviews(plan, review);
  if (publicSample) publicSamplePlans.add(plan);
  if (guarded) {
    guardedPlans.add(plan);
    Object.freeze(env);
    Object.freeze(plan);
  } else {
    unpinnedPlanScopes.set(plan, originalScope);
    for (const step of steps) unpinnedStepScopes.set(step, originalScope);
  }
  return plan;
}

export const planHostBuild = createBuildPlan;
export const createHostBuildPlan = createBuildPlan;

export const nodeFileSystem = Object.freeze({
  existsSync: fs.existsSync,
  readFileSync: fs.readFileSync,
  writeFileSync: fs.writeFileSync,
  copyFileSync: fs.copyFileSync,
  readdirSync: fs.readdirSync,
  lstatSync: fs.lstatSync,
  rmSync: fs.rmSync,
});

/**
 * @param {number} [index]
 * @param {ReturnType<typeof createBuildPlan>} [plan]
 */
export function runNodeStep(step, index = undefined, plan = undefined) {
  const shellSummary = step.id === 'build-app-shell';
  const guidedSummary = step.id === 'check-guided-packs';
  // This child formats its own counted diagnostics. Opaque tool output may
  // contain paths or IDs, so it never inherits the build's streams.
  const stdio = step.id === 'build-packs' ? 'inherit'
    : shellSummary || guidedSummary ? ['ignore', 'pipe', 'ignore'] : 'ignore';
  const pinned = guardedSteps.get(step);
  const snapshot = Object.freeze({ ...step.env });
  if (!pinned?.checker && Object.keys(snapshot).some(k => /^OMALANG_ALPHA_SELECTION(?:_SHA256)?$/i.test(k))) {
    throw new HostBuildError('Unexpected Guided selector');
  }
  if (!pinned && (omalangSteps.has(step) || omalangDev(snapshot.POLKU_DEPLOY_TARGET, snapshot) ||
      (typeof step.cwd === 'string' && hasOmalangLaunch(path.resolve(step.cwd))))) {
    throw new HostBuildError('Omalang export requires a validated Omalang Lane launch');
  }
  if (pinned) {
    const boundary = 'Omalang build step ' + pinned.id;
    if (step.id !== pinned.id || step.command !== pinned.command || step.cwd !== pinned.cwd ||
        !isDeepStrictEqual(step.args, pinned.args)) {
      throw new HostBuildError(boundary + ' command identity differs');
    }
    if (pinned.launchHash && !isDeepStrictEqual(snapshot, pinned.env)) {
      throw new HostBuildError(boundary + ' differs');
    }
    assertCleanEnvironment(snapshot, pinned.env, boundary);
    assertNoLocalEnvironment(pinned.cwd, boundary);
  } else if (hasTheme3(snapshot)) {
    const originalStepScope = unpinnedStepScopes.get(step);
    // runPlan supplies the enclosing plan even when a step was replaced.
    const originalPlanScope = plan === undefined ? originalStepScope : unpinnedPlanScopes.get(plan);
    if ((plan !== undefined && plan.steps?.[index] !== step) || !permitsTheme3(originalPlanScope) ||
        (originalStepScope && !permitsTheme3(originalStepScope))) {
      throw new Theme3ScopeError();
    }
    assertTheme3Scope(theme3BuildScope(snapshot.POLKU_DEPLOY_TARGET, snapshot), snapshot);
  }
  const readback = () => {
    if (!pinned?.authority) return null;
    if (sha256(plainBytes(preflightPaths(pinned.cwd).launchPath)) !== pinned.launchHash) {
      throw new HostBuildError('Private launch changed');
    }
    const admitted = admittedLanguages(pinned.env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES);
    const selected = selectedGuided(pinned.authority.OMALANG_ALPHA_SELECTION,
      pinned.authority.OMALANG_ALPHA_SELECTION_SHA256, admitted);
    if (!pinned.checker) return null;
    const result = guidedPackProblems(pinned.args[1], { admitted, selected, exactRoots:true });
    if (result.problems.length) throw new HostBuildError('Private Guided readback differs');
    return 'check-guided-packs: ' + result.files + ' files in ' + admitted.length + ' languages, 0 problems';
  };
  const expectedSummary = readback();
  const result = spawnSync(pinned?.command ?? step.command, pinned?.args ?? step.args, {
    cwd: pinned?.cwd ?? step.cwd,
    // Pin both names before Next loads dotenv, after verifying the planned step.
    env: step.id === 'next-build'
      ? { ...snapshot, ...nextSampleEnv(publicSamplePlans.has(plan) ? '1' : '0') }
      : snapshot,
    stdio,
    encoding: 'utf8',
    shell: false,
  });
  if (readback() !== expectedSummary || (pinned?.checker && result.stdout !== expectedSummary + '\n')) {
    throw new HostBuildError('Private Guided checker summary differs');
  }
  if (shellSummary) {
    for (const line of (result.stdout ?? '').split(/\r?\n/)) {
      if (/^app shell (full|referenced): \d+ entries, \d+ bytes, cap \d+$/.test(line) ||
          /^app shell STOPPED: all pages and scripts need \d+ bytes, limit \d+; nothing written$/.test(line)) console.log(line);
    }
  } else if (guidedSummary && result.status === 0 && !result.error && !result.signal) {
    const summaries = (result.stdout ?? '').split(/\r?\n/).filter((line) =>
      /^check-guided-packs: [0-9]+ files in [0-9]+ languages, 0 problems$/.test(line));
    if (summaries.length === 1) console.log(summaries[0]);
  }
  return result;
}

export const spawnStep = runNodeStep;
export const defaultRunner = runNodeStep;

export function countFiles(dir, io = nodeFileSystem) {
  let count = 0;
  for (const entry of io.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += countFiles(full, io);
    } else {
      count += 1;
    }
  }
  return count;
}

export function hostBuildMessage(error) {
  return error instanceof HostBuildError ? error.message : `build refused: ${releaseDiagnostic('build-failed')}`;
}

function buildStep(code, work) {
  try {
    return work();
  } catch {
    throw new HostBuildError(`build refused: ${releaseDiagnostic(code)}`);
  }
}

function assertInside(root, candidate, label) {
  const relative = path.relative(root, candidate);
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new HostBuildError(`${label} escapes the app folder (${releaseDiagnostic('output-outside-app')})`);
  }
}

function assertRegularFile(file, io, label) {
  if (!io.existsSync(file)) {
    throw new HostBuildError(`missing ${label} (${releaseDiagnostic('required-file-missing')})`);
  }
  if (typeof io.lstatSync === 'function') {
    const stats = buildStep('metadata-failed', () => io.lstatSync(file));
    if (stats.isSymbolicLink()) {
      throw new HostBuildError(`${label} is a symbolic link (${releaseDiagnostic('linked-or-special')})`);
    }
    if (typeof stats.isFile === 'function' && !stats.isFile()) {
      throw new HostBuildError(`${label} is not a regular file (${releaseDiagnostic('linked-or-special')})`);
    }
  }
}

function requireExportIndex(appRoot, outDir, io) {
  const indexFile = path.join(outDir, 'index.html');
  assertInside(appRoot, indexFile, 'out/index.html');
  assertRegularFile(indexFile, io, 'out/index.html');
}

function copyGeneratedWorker(appRoot, outDir, io) {
  const source = path.join(appRoot, 'public/app-shell-sw.js');
  const target = path.join(outDir, 'app-shell-sw.js');
  assertInside(appRoot, source, 'public/app-shell-sw.js');
  assertInside(appRoot, target, 'out/app-shell-sw.js');
  assertRegularFile(source, io, 'generated public/app-shell-sw.js');
  if (io.existsSync(target) && typeof io.lstatSync === 'function') {
    const stats = buildStep('metadata-failed', () => io.lstatSync(target));
    if (stats.isSymbolicLink()) {
      throw new HostBuildError(
        `refusing to write out/app-shell-sw.js through a symbolic link (${releaseDiagnostic('linked-or-special')})`,
      );
    }
  }
  try {
    if (typeof io.copyFileSync === 'function') {
      io.copyFileSync(source, target);
    } else {
      io.writeFileSync(target, io.readFileSync(source));
    }
  } catch {
    throw new HostBuildError(`failed to copy generated app-shell worker (${releaseDiagnostic('copy-failed')})`);
  }
}

function writeCloudflareFiles(outDir, env, io) {
  const readerSegmentProblem = packageReaderShellSegments(outDir, io, SHELL_REWRITES);
  if (readerSegmentProblem) throw new HostBuildError(`export refused: ${readerSegmentProblem}`);
  const indexable = env.POLKU_INDEXABLE === '1';
  try {
    io.writeFileSync(
      path.join(outDir, '_headers'),
      pagesHeadersFile(indexable),
      'utf8',
    );
    io.writeFileSync(
      path.join(outDir, '_redirects'),
      pagesRedirectsFile(SHELL_REWRITES),
      'utf8',
    );
    if (previewFeatures(env)) {
      io.writeFileSync(
        path.join(outDir, DEV_CHANNEL_MARKER),
        DEV_CHANNEL_MARKER_TEXT,
        'utf8',
      );
      if (privateAlpha(env)) {
        io.writeFileSync(
          path.join(outDir, PRIVATE_ALPHA_MARKER),
          PRIVATE_ALPHA_MARKER_TEXT,
          'utf8',
        );
      }
    }
  } catch {
    throw new HostBuildError(`failed to write Cloudflare Pages metadata (${releaseDiagnostic('write-failed')})`);
  }
}

// Remove restricted routes from public exports, then count any remaining paths.
function removeOwnerPaths(outDir, io) {
  const list = () => buildStep('scan-failed', () => deniedPathHits(outDir));
  let failed = 0;
  for (const hit of list()) {
    try {
      io.rmSync(path.join(outDir, hit.file), { recursive: true, force: true });
    } catch {
      failed += 1;
    }
  }
  // A remover that threw still fails the build after a clean rescan.
  const problems = releaseHitProblems(list());
  if (failed) problems.push(releaseDiagnostic('removal-failed', failed));
  if (problems.length > 0) {
    throw new HostBuildError(`public build refused: ${problems.join('; ')}`);
  }
}

// Sentence ordinal maps are publishing inputs. Remove them only from the export.
export function sentenceOrdinalHits(contentDir) {
  return sentenceOrdinalLanguages(contentDir);
}

export function dropSentenceOrdinals(outDir, io = nodeFileSystem) {
  const contentDir = path.join(outDir, 'content');
  const found = () => {
    try {
      return sentenceOrdinalHits(contentDir);
    } catch (error) {
      throw new HostBuildError(`export refused: ${pruneErrorMessage(error)}`);
    }
  };
  const removed = [];
  let failed = 0;
  for (const name of found()) {
    try {
      io.rmSync(path.join(contentDir, name, 'sentences', 'ordinals.json'), { force: true });
      removed.push(name);
    } catch {
      failed += 1;
    }
  }
  const left = found();
  const problems = [];
  if (left.length > 0) {
    problems.push(`sentence ordinals left in out/ (${left.join('; ')})`);
  }
  if (failed > 0) {
    problems.push(`sentence ordinals could not be removed (code removal-failed, count ${failed})`);
  }
  if (problems.length > 0) {
    throw new HostBuildError(`export refused: ${problems.join('; ')}`);
  }
  return removed;
}

// Export only objects reachable from the signed root. Leave the source unchanged.
export function dropUnreachableSentenceObjects(outDir, io = nodeFileSystem) {
  try {
    return pruneUnreachableObjects(path.join(outDir, 'content'), (file) => io.rmSync(file, { force: true }));
  } catch (error) {
    throw new HostBuildError(`export refused: ${pruneErrorMessage(error)}`);
  }
}

// Keep the release named by the pointer. Reject unreadable or unsafe paths before removing anything.
export function dropUnpointedGrammarReleases(outDir, io = nodeFileSystem) {
  try {
    return pruneUnpointedReleases(path.join(outDir, 'content'), (target) => io.rmSync(target, { recursive: true, force: true }), { realFolders: [outDir] });
  } catch (error) {
    throw new HostBuildError(`export refused: ${pruneErrorMessage(error)}`);
  }
}

// Require a known product. Only Lab keeps every language.
export const RELEASE_LIMITED_PRODUCTS = Object.freeze({ lab: false, ykipolku: true, omalang: true });

export function releaseLimitedProduct(env) {
  const product = env.NEXT_PUBLIC_POLKU_PRODUCT ?? '';
  if (!Object.hasOwn(RELEASE_LIMITED_PRODUCTS, product)) {
    throw new HostBuildError(
      `public build refused: set NEXT_PUBLIC_POLKU_PRODUCT to one of ${Object.keys(RELEASE_LIMITED_PRODUCTS).join(', ')} (${releaseDiagnostic('invalid-product')})`,
    );
  }
  return RELEASE_LIMITED_PRODUCTS[product];
}

function limitedReleaseLanguages(env) {
  if (!releaseLimitedProduct(env)) return null;
  try {
    return publicReleaseLanguages(env);
  } catch (error) {
    const message = publicLanguageAdmissionMessage(error);
    if (message) throw new HostBuildError(`public build refused: ${message}`);
    throw error;
  }
}

function omalangDev(target, env) {
  return target === 'cloudflare' && isDevChannel(env) && env.NEXT_PUBLIC_POLKU_PRODUCT === 'omalang';
}

export function preflightPaths(appRoot) {
  const checkout = path.dirname(appRoot);
  const prefix = path.join(path.dirname(checkout), path.basename(checkout) + '.omalang-');
  return {
    pinPath: prefix + 'course-pin.json',
    proofPath: prefix + 'pack-proof',
    inventoryPath: prefix + 'build-inventory.json',
    lockPath: prefix + 'preflight.lock',
    launchPath: prefix + 'launch.json',
  };
}

function plainBytes(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new HostBuildError('Omalang release requires single-link regular files');
  return fs.readFileSync(file);
}

function plainJson(file) {
  const value = strictJson(plainBytes(file));
  if (!isRecord(value)) throw new HostBuildError('Omalang release requires JSON objects');
  return value;
}

function realDirectory(dir) {
  if (!fs.lstatSync(dir).isDirectory() || path.relative(dir, fs.realpathSync.native(dir))) {
    throw new HostBuildError('Omalang release requires a resolved regular directory');
  }
}

function overlaps(left, right) {
  const inside = (parent, child) => {
    const relative = path.relative(parent, child);
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
  };
  return inside(left, right) || inside(right, left);
}

function externalFile(file, ...trees) {
  if (typeof file !== 'string' || !path.isAbsolute(file) ||
      path.relative(file, fs.realpathSync.native(file)) || trees.some((tree) => overlaps(file, tree))) {
    throw new HostBuildError('Omalang preflight requires resolved owner inputs outside candidate, export and stage');
  }
  return file;
}

function regularFiles(root) {
  realDirectory(root);
  const files = new Map();
  function walk(dir, prefix) {
    const names = new Set();
    for (const name of fs.readdirSync(dir).sort()) {
      if (/[\\:\x00-\x1f\x7f]|[. ]$/.test(name) || DEVICE_NAME.test(name.split('.')[0]) ||
          names.has(name.toLowerCase())) {
        throw new HostBuildError('Omalang release has an unsafe or ambiguous path');
      }
      names.add(name.toLowerCase());
      const file = path.join(dir, name);
      const relative = prefix + name;
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) walk(file, relative + '/');
      else if (stat.isFile() && stat.nlink === 1) files.set(relative, file);
      else throw new HostBuildError('Omalang release requires single-link regular files and plain directories');
    }
  }
  walk(root, '');
  return files;
}

function fileIdentities(files) {
  return [...files.keys()].sort().map((name) => [name, sha256(plainBytes(files.get(name)))]);
}

function inventorySha256(entries) {
  return sha256(entries.map(([name, hash]) => hash + '  ' + name + '\n').join(''));
}

function exportOmissions(content, names) {
  const omit = new Set();
  const fileNames = [...names];
  if (sentenceOrdinalLanguages(content).length) omit.add('sentences/ordinals.json');
  for (const { unreachable } of sentenceObjectLayers(content)) {
    for (const name of unreachable) omit.add('sentences/objects/' + name);
  }
  for (const { unpointed } of grammarReleaseLayers(content)) {
    for (const name of unpointed) {
      const release = 'grammar/releases/' + name;
      for (const file of fileNames) if (file === release || file.startsWith(release + '/')) omit.add(file);
    }
  }
  return [...omit].sort();
}

function assertSignedInventory(files, entry, language, scope) {
  // Generated shell and build metadata live outside signed course folders.
  // Inside a course only the documented export removals can change membership.
  const omit = new Set(scope === 'export' ? entry.omit : []);
  const expected = entry.files.filter(([name]) => !omit.has(name));
  if (files.size !== expected.length || !isDeepStrictEqual(fileIdentities(files), expected)) {
    throw new HostBuildError(`Omalang ${language}: signed ${scope} inventory differs`);
  }
}

function readBuildInventory(appRoot, paths, pinBytes, languages, expectedSha256) {
  if (!isSha256(expectedSha256)) throw new HostBuildError('Omalang private build inventory digest required');
  const { inventoryPath } = paths;
  const bytes = plainBytes(externalFile(inventoryPath, path.dirname(appRoot)));
  if (sha256(bytes) !== expectedSha256) throw new HostBuildError('Omalang private build inventory digest differs');
  const stored = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!isRecord(stored) || stored.pinSha256 !== sha256(pinBytes) || !isRecord(stored.courses) ||
      Object.keys(stored.courses).length !== languages.length) {
    throw new HostBuildError('Omalang build inventory is not bound to the Course pin');
  }
  for (const language of languages) {
    const entry = stored.courses[language];
    if (!isRecord(entry) || !Array.isArray(entry.files) || !Array.isArray(entry.omit) ||
        !entry.files.every((pair) => Array.isArray(pair) && pair.length === 2 &&
          typeof pair[0] === 'string' && isSha256(pair[1])) ||
        inventorySha256(entry.files) !== entry.snapshotSha256) {
      throw new HostBuildError(`Omalang ${language}: invalid signed build inventory`);
    }
    const names = new Set(entry.files.map(([name]) => name));
    if (names.size !== entry.files.length || !entry.omit.every((name) => names.has(name))) {
      throw new HostBuildError(`Omalang ${language}: invalid signed build inventory membership`);
    }
  }
  return stored;
}

function checkOmalangPublic(root, languages, content = path.join(root,'content')) {
  const refusals = releaseHitProblems([
    ...languageFolderHits(content, { languages, requireReleased: true, allowUnreleased: true }),
    ...previewContentHits(root, { languages, content }),
    ...readerSectionHits(root),
  ]);
  if (refusals.length) throw new HostBuildError(`Omalang release refused: ${refusals.join('; ')}`);
}

async function verifyReaderPublication(root, publication, mode, io, required) {
  const { readerCatalogueText, readerDirectoryEntries } = await readerCatalogue();
  const directory = path.join(root, 'sections');
  const entries = await readerDirectoryEntries(directory);
  if (!entries) {
    if (required) throw new HostBuildError('missing Reader publication directory');
    return;
  }
  realDirectory(directory);
  const remaining = new Set(entries);
  const { catalogue, excluded, readmeSha256 } = publication;
  const expected = Object.entries(catalogue.assets).map(([url, hash]) => [path.basename(url), hash]);
  if (readmeSha256) expected.push(['README.md', readmeSha256]);
  expected.push(['catalogue.json', sha256(readerCatalogueText(catalogue))]);
  for (const [name, hash] of expected) {
    if (!remaining.delete(name)) throw new HostBuildError('missing Reader publication file');
    if (sha256(plainBytes(path.join(directory, name))) !== hash) {
      throw new HostBuildError('Reader export digest differs from the planned publication');
    }
  }
  for (const name of remaining) {
    if (mode === 'final' || !excluded.has(name)) throw new HostBuildError('unexpected Reader export file');
    const stat = fs.lstatSync(path.join(directory, name));
    if (!stat.isFile() || stat.nlink !== 1) throw new HostBuildError('excluded Reader file is not a single-link regular file');
  }
  if (mode === 'prune') {
    for (const name of remaining) io.rmSync(path.join(directory, name));
  }
}

export function treeRelease(input, language, files, registry, omit = []) {
  const name = 'index.' + input.version + '.json';
  if (!isJsonBasename(name)) throw new HostBuildError('Invalid release version');
  const index = plainJson(files.get(name));
  const row = registry[language];
  const simple = index.library_tree?.schema_version === 3;
  if (Object.hasOwn(input, 'simpleTree') || simple !== !!row ||
      (simple && (row.version !== index.version || row.version !== input.version || row.language !== language))) {
    throw new HostBuildError('Omalang ' + language + ': missing or mismatched simple-tree registry row');
  }
  if (!simple) return input;
  const exported = new Map(files);
  for (const omitted of omit) exported.delete(omitted);
  return { ...input, simpleTree: row, layerSha256: layerDigests(exported, language, isR2Object) };
}

export function guidedCopies({ releases, alpha }, language) {
  const copies = new Map();
  for (const { language: lang } of COURSES) {
    const release = releases[lang];
    if ((language && language !== lang) || !release?.simpleTree) continue;
    const selected = alpha?.selected[lang];
    const name = 'guided/' + release.version + '/pack.json';
    let prior;
    try {
      prior = priorPack(release.simpleTree);
      schemaFor(lang, selected?.filename);
      if (selected.course_version !== release.version || selected.sha256 !== release.guidedPack.sha256 ||
          release.simpleTree.files[name]?.sha256 !== selected.sha256) throw new Error('copy differs');
    } catch {
      throw new HostBuildError('Omalang ' + lang + ': unverified Guided pack copy');
    }
    const base = language ? '' : 'content/' + lang + '/';
    copies.set(base + name, selected.sha256);
    if (prior) copies.set(base + prior.name, prior.sha256);
  }
  return copies;
}

export function checkPackOff(files, scope, packMagic, copies = new Map()) {
  for (const [name, file] of files) {
    if (/(?:^|\/)packs\/|(?:^|\/)pack\.json(?:\.sha256)?$|\.pack$/i.test(name) &&
        (!copies.has(name) || sha256(plainBytes(file)) !== copies.get(name))) {
      throw new HostBuildError(`Omalang ${scope} contains a pack asset`);
    }
    if (!packMagic) continue;
    const handle = fs.openSync(file, 'r');
    try {
      const prefix = Buffer.alloc(packMagic.length);
      if (fs.readSync(handle, prefix, 0, prefix.length, 0) === prefix.length && prefix.equals(packMagic)) {
        throw new HostBuildError(`Omalang ${scope} contains a pack asset`);
      }
    } finally {
      fs.closeSync(handle);
    }
  }
}

function themeMergeIsAdmitted(file, admitted) {
  const { langs, lang_sizes, provenance } = plainJson(file);
  if (!Array.isArray(langs) || !langs.length || new Set(langs).size !== langs.length ||
      !langs.every((language) => typeof language === 'string' && /^[a-z]{2}$/.test(language)) ||
      !isRecord(lang_sizes) || !isDeepStrictEqual(Object.keys(lang_sizes).sort(), [...langs].sort()) ||
      !Array.isArray(provenance?.langs) || !isDeepStrictEqual([...provenance.langs].sort(), [...langs].sort())) {
    throw new HostBuildError('Omalang export has ambiguous shared theme metadata');
  }
  return langs.every((language) => admitted.includes(language));
}

export async function omalangValidators() {
  const [{ loadContentModules }, { obsoleteContentFiles }, releaseSize, releaseName] = await Promise.all([
    import('../not-public.mjs'), import('../not-public.mjs'),
    import('../not-public.mjs'), import('../not-public.mjs'),
  ]);
  const modules = await loadContentModules([
    'content', 'grammarCatalog', 'guidedPack', 'guidedLessons', 'courseGating',
    'lakeSchedule', 'courseLocator', 'courseGatingLoader', 'pathwayPreview', 'packs/packPointer',
    'packs/packFormat', 'packs/packPlan', 'sentenceStorageDb',
  ]);
  return Object.assign({ obsoleteContentFiles }, releaseSize.default, releaseName.default, ...modules);
}

export async function checkedCourse(content, language, release, files, runtime, alpha) {
  const read = (name) => plainJson(files.get(name));
  const digest = (name) => sha256(plainBytes(files.get(name)));
  const bound = {};
  function readBound(name) {
    bound[name] = digest(name);
    if (release.simpleTree && name === 'navigation.' + version + '.json') return strictJson(plainBytes(files.get(name)));
    return read(name);
  }
  const { version, guidedPack } = release;
  const coursePrefix = `/content/${language}/`;
  const selected = alpha?.selected[language];
  const guidedUrl = selected?.schema === 'guided-pack.v2' ? runtime.guidedV2PackPath(language) : runtime.guidedV1PackPath(language);
  if (!guidedUrl.startsWith(coursePrefix)) throw new HostBuildError('Guided path differs');
  const guided = guidedUrl.slice(coursePrefix.length);
  if (!runtime.isReleaseVersion(version) || guidedPack?.file !== path.posix.basename(guided) ||
      digest('manifest.json') !== release.manifestSha256 || digest(GRAMMAR_POINTER) !== release.grammarPointerSha256 ||
      digest(guided) !== guidedPack.sha256) {
    throw new HostBuildError(`Omalang ${language}: signed release identities differ`);
  }
  const manifest = read('manifest.json');
  if (manifest.version !== version || manifest.search_shards !== `search/${version}/`) {
    throw new HostBuildError(`Omalang ${language}: manifest version or search path differs`);
  }
  if (manifest.course_format !== undefined && manifest.course_format !== 2) {
    throw new HostBuildError(`Omalang ${language}: unavailable course format`);
  }
  if (manifest.course_format === 2 &&
      (manifest.course_gating !== `course-gating.${version}.json` ||
        !runtime.GATING_FILE_NAME.test(manifest.course_gating))) {
    throw new HostBuildError(`Omalang ${language}: invalid v2 course gating basename`);
  }
  const roles = {};
  for (const role of COURSE_ROLES) {
    if (!isJsonBasename(manifest[role])) throw new HostBuildError(`Omalang ${language}: invalid manifest role`);
    roles[role] = readBound(manifest[role]);
  }
  const index = readBound('index.'+version+'.json');
  if (index.library_tree?.schema_version === 3 || release.simpleTree) {
    if (!alpha || !release.simpleTree || index.library_tree?.schema_version !== 3)
      throw new HostBuildError('Omalang ' + language + ': missing or mismatched simple-tree registry row');
    checkTreeFiles(files, language, release);
  }
  const gating = runtime.validateCourseGating(roles.course_gating, version, index);
  if (!gating || !runtime.validateLakeSchedule(roles.lakes, gating)) {
    throw new HostBuildError(`Omalang ${language}: invalid course gating or lakes`);
  }
  const fetchCourse = async (url) => {
    const file = url.startsWith(coursePrefix) && files.get(url.slice(coursePrefix.length));
    return file ? new Response(plainBytes(file)) : new Response(null, { status: 404 });
  };
  if (manifest.course_format === 2 &&
      (manifest.grammar_eligibility !== `grammar-eligibility.${version}.json` ||
        roles.grammar_eligibility.content_version !== version ||
        manifest.lakes !== `lakes.${version}.json` ||
        !runtime.locatorFromPublished(roles.locator, version,index) ||
        !await runtime.loadPathwayPreview(language, version, fetchCourse))) {
    throw new HostBuildError(`Omalang ${language}: unavailable course roles or pathways`);
  }
  runtime.validateContentIndex(index, language, version);
  if (!index.lessons.length) throw new HostBuildError(`Omalang ${language}: empty course index`);
  const chunks = new Map();
  const lessonCards = new Map();
  for (const lesson of [...index.lessons, ...(index.bonus ?? []), ...(index.supplemental ?? [])]) {
    const { id, subunit, m } = lesson;
    if (!isJsonBasename(`${subunit}.json`) || typeof subunit !== 'string' || !subunit ||
        typeof id !== 'string' || !id || !Array.isArray(m) ||
        !m.every((entry) => Array.isArray(entry) && entry.length === 3 && typeof entry[0] === 'string' && entry[0] &&
          typeof entry[1] === 'string' && entry[1] && (index.member_format === 'nid-lemma-variant'
            ? Number.isSafeInteger(entry[2]) && entry[2] >= 0
            : typeof entry[2] === 'string' && /^[0-9a-f]{8}$/.test(entry[2])))) {
      throw new HostBuildError(`Omalang ${language}: invalid indexed lesson`);
    }
    if (!chunks.has(subunit)) {
      const chunk = readBound(`chunks/${version}/${subunit}.json`);
      runtime.validateChunkFile(chunk, language, subunit, version);
      chunks.set(subunit, chunk);
    }
    const lessons = chunks.get(subunit).lessons;
    if (!Object.hasOwn(lessons, id) || !Array.isArray(lessons[id])) {
      throw new HostBuildError(`Omalang ${language}: indexed lesson missing from chunk`);
    }
    lessonCards.set(id, new Set(lessons[id].map((card) => card?.nid)));
  }
  if(alpha) {
    await verifyTheme3({manifest,index,roles,readBound,hashes:bound,chunks,language,simpleTree:release.simpleTree,guided:read(guided)});
  }
  if (!isDeepStrictEqual(bound, release.contentSha256)) {
    throw new HostBuildError(`Omalang ${language}: signed current role, index or chunk digests differ`);
  }
  function searchRows(name, validRow) {
    const document = read(name);
    try {
      runtime.validateSearchFile(document, language, version);
    } catch {
      throw new HostBuildError(`Omalang ${language}: unusable search corpus or shard`);
    }
    if (!document.rows.every((row) => Array.isArray(row) && row.length === 7 && validRow(row))) {
      throw new HostBuildError(`Omalang ${language}: unusable search corpus or shard`);
    }
    return document.rows;
  }
  const aggregate = searchRows(`search.${version}.json`, (row) =>
    row.every((cell) => typeof cell === 'string') && row[0] &&
    runtime.searchableTerms(row).some((term) => term.trim()));
  if (!aggregate.some(([nid, , , , lesson]) => lessonCards.get(lesson)?.has(nid))) {
    throw new HostBuildError(`Omalang ${language}: unusable search corpus for indexed lessons`);
  }
  const { keys } = read(`search/${version}/keys.json`);
  if (!Array.isArray(keys) || !keys.length || new Set(keys).size !== keys.length) {
    throw new HostBuildError(`Omalang ${language}: invalid search keys`);
  }
  for (const key of keys) {
    if (typeof key !== 'string' || !isJsonBasename(key + '.json')) {
      throw new HostBuildError(`Omalang ${language}: invalid search key`);
    }
    searchRows(`search/${version}/${DEVICE_NAME.test(key) ? '_' + key : key}.json`, (row) =>
      row.slice(0, 5).every((cell) => typeof cell === 'string') &&
      Number.isSafeInteger(row[5]) && row[5] >= 0 &&
      (typeof row[6] === 'string' || row[6] === null));
  }
  const pack = runtime.parseGuidedPack(read(guided));
  if (pack.schema !== (selected?.schema ?? 'guided-pack.v1') || !runtime.guidedPackForCourse(pack, language, version, () => {})) {
    throw new HostBuildError(`Omalang ${language}: invalid Guided pack`);
  }
  const lists = alpha ? await import('../not-public.mjs') : null;
  const grammar = alpha && lists.ordinary(
    language, release.grammarPointerSha256, (rel) => plainBytes(files.get('grammar/' + rel)));
  const catalogue = await runtime.loadGrammarCatalog(language, fetchCourse, { pointerPath: coursePrefix + GRAMMAR_POINTER });
  if (!catalogue || (alpha && catalogue.lessons.length !== grammar.ordinaryExpected) || runtime.verifyRelease(runtime.nodeTree(content), language).length) {
    throw new HostBuildError(`Omalang ${language}: grammar or ordinary release inventory differs`);
  }
  if (alpha && language === 'sv') {
    const { sv } = alpha;
    if (catalogue.release !== sv.releaseId) throw new HostBuildError('Swedish release binding differs');
    if (!svReleaseOnly(sv)) {
      const lesson = catalogue.lessons.find(l => l.lessonId === sv.lessonId);
      if (!lesson || lesson.conceptId !== sv.conceptId ||
          !isDeepStrictEqual(lesson.transferExerciseInstanceIds, sv.transferIds)) {
        throw new HostBuildError('Swedish lesson binding differs');
      }
    }
    const roster = svReleaseOnly(sv) ? lists.swedishRoster() : lists.swedishFullRoster();
    if (!isDeepStrictEqual(catalogue.lessons.map(l => l.lessonId), Object.values(roster).flat()))
      throw new HostBuildError('Swedish lesson list differs');
  }
  // The stager's retention planner also validates the selected descriptor and
  // its manifest, index, chunks, search and bundle digests.
  runtime.obsoleteContentFiles([...files].map(([rel, abs]) => ({ rel: `content/${language}/${rel}`, abs })), {}, true);
  return bound;
}

// Inline v4 roots use the sentence loader's compact sorted JSON with a final LF.
// Emit sorted keys directly because JSON.stringify reorders integer-like keys.
function canonicalSentenceJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalSentenceJson).join(',') + ']';
  if (!isRecord(value)) return JSON.stringify(value);
  return '{' + Object.keys(value).sort()
    .map((key) => JSON.stringify(key) + ':' + canonicalSentenceJson(value[key])).join(',') + '}';
}

// The three policies the sentence reader takes (sentenceStorageEngine.ts); v2 has a gap over several words, v3 has no sentence numbers.
const SENTENCE_POLICIES = new Set(['card-only/bootstrap-64-16-v1', 'card-only/bootstrap-64-16-v2', 'card-only/bootstrap-64-16-v3']);

export function verifySentenceLayer(files, language, runtime) {
  const manifest = files.get('sentences/manifest.json');
  if (!manifest) return;
  try {
    const pointer = plainJson(manifest);
    if (![3, 4].includes(pointer.schema_version) || pointer.language !== language || !isSha256(pointer.root) ||
        (pointer.schema_version === 4 && !isRecord(pointer.root_document))) throw new Error('invalid sentence pointer');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const inline = pointer.schema_version === 4 ? Buffer.from(canonicalSentenceJson(pointer.root_document) + '\n') : null;
    runtime.sentenceObjects(pointer.root, (address) => {
      const file = files.get(`sentences/objects/${address}.json`);
      const root = address === pointer.root;
      const bytes = root && inline ? inline : file ? plainBytes(file) : null;
      if (!bytes) return null;
      if (bytes.length > runtime.MAX_SENTENCE_OBJECT_BYTES || sha256(bytes) !== address ||
          (root && inline && file && !plainBytes(file).equals(bytes))) throw new Error('invalid addressed bytes');
      const text = decoder.decode(bytes);
      if (root) {
        const doc = JSON.parse(text);
        if (doc?.schema_version !== 3 || doc.language !== language ||
            !SENTENCE_POLICIES.has(doc.policy) || !isSha256(doc.shards) ||
            !(isSha256(doc.postings) || isRecord(doc.postings)) ||
            !(isSha256(doc.metadata) || isRecord(doc.metadata))) throw new Error('invalid sentence root');
      }
      return text;
    });
  } catch {
    throw new HostBuildError(`Omalang ${language}: sentence object graph differs`);
  }
}

function assertCoursePin(pin, languages) {
  if (!/^[a-f0-9]{40}$/.test(pin.candidateRevision ?? '') || typeof pin.courseTableRevision !== 'string' ||
      !pin.courseTableRevision.trim() || !isSha256(pin.courseTableSha256) || !isDeepStrictEqual(pin.languages, languages) ||
      !isRecord(pin.releases) || Object.keys(pin.releases).length !== languages.length) {
    throw new HostBuildError('Omalang Course pin identity differs');
  }
  for (const language of languages) {
    const release = pin.releases[language];
    if (!isRecord(release) || typeof release.packApplicable !== 'boolean' || !isRecord(release.contentSha256) ||
        (release.packApplicable
          ? !isSha256(release.packCurrent?.id) || !release.packCurrent.packs?.length
          : Object.hasOwn(release, 'packCurrent'))) {
      throw new HostBuildError(`Omalang ${language}: invalid Course release pin`);
    }
  }
}

export function readCourseDecision(appRoot, stageDir, pinsPath, csv) {
  const checkout = path.dirname(appRoot);
  const pins = plainJson(externalFile(pinsPath, checkout, stageDir));
  const hasAlias = Object.keys(pins).some((name) => name !== 'theme3' && name.toLowerCase() === 'theme3');
  if (hasAlias || (Object.hasOwn(pins, 'theme3') && typeof pins.theme3 !== 'boolean')) {
    throw new HostBuildError('Omalang owner pin theme3 must be a boolean');
  }
  const report = externalFile(pins.courseTable, checkout, stageDir);
  const bytes = plainBytes(report);
  if (sha256(bytes) !== pins.courseTableSha256) throw new HostBuildError('Omalang Course table digest differs');
  const table = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (table?.revision !== pins.courseTableRevision || table.candidateRevision !== pins.candidateRevision ||
      typeof table.revision !== 'string' || !table.revision.trim() ||
      !/^[a-f0-9]{40}$/.test(table.candidateRevision ?? '') || !Array.isArray(table.rows)) {
    throw new HostBuildError('Omalang Course table identity differs');
  }
  const seen = new Set();
  const cleared = [];
  for (const row of table.rows) {
    if (typeof row?.code !== 'string' || !/^[a-z]{2}$/.test(row.code) || seen.has(row.code) ||
        !['CLEARS NOW', 'CLOSE', 'NOT YET'].includes(row.verdict)) {
      throw new HostBuildError('Omalang Course table contains an invalid or duplicate row');
    }
    seen.add(row.code);
    if (row.verdict === 'CLEARS NOW') cleared.push(row.code);
  }
  if (cleared.length === 0) throw new HostBuildError('Omalang Course decision admits no courses');
  const languages = limitedReleaseLanguages({
    NEXT_PUBLIC_POLKU_PRODUCT: 'omalang', NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES: cleared.join(','),
  });
  if (pins.alpha !== undefined && (pins.alpha?.admitted !== csv || !isDeepStrictEqual(languages, cleared))) {
    throw new HostBuildError('Private admission differs from ordered Course decision');
  }
  if (csv !== undefined && csv !== languages.join(',')) {
    throw new HostBuildError('Omalang language CSV differs from the Course decision');
  }
  if (!isRecord(pins.releases) || Object.keys(pins.releases).length !== languages.length ||
      !languages.every((code) => Object.hasOwn(pins.releases, code)) ||
      !(pins.deployedRecord === null || (typeof pins.deployedRecord === 'string' && path.isAbsolute(pins.deployedRecord))) ||
      !(pins.withdrawals === null || (typeof pins.withdrawals === 'string' && path.isAbsolute(pins.withdrawals))) ||
      (pins.deployedRecord === null && pins.withdrawals !== null)) {
    throw new HostBuildError('Omalang independent release or history input differs');
  }
  return { pins, languages };
}

export async function verifyPrivatePack(out, language, currentFiles, release, previous, runtime) {
  const files = regularFiles(path.join(out, language, 'packs'));
  const used = new Set();
  function read(name) {
    used.add(name);
    return plainBytes(files.get(name));
  }
  const pointer = await runtime.verifyPackPointer(read('pack.json'), read('pack.json.sha256').toString('utf8'), language);
  if (pointer.current.course_version !== release.version || pointer.current.id !== release.packCurrentId) {
    throw new HostBuildError(`Omalang ${language}: private pack current identity differs`);
  }
  const expectedPrevious = previous
    ? (await runtime.verifyPackPointer(plainBytes(previous.receipt.pointer),
      plainBytes(previous.receipt.sidecar).toString('utf8'), language)).current : null;
  if ((expectedPrevious?.course_version ?? null) !== (previous?.version ?? null) ||
      !isDeepStrictEqual(pointer.previous, expectedPrevious)) {
    throw new HostBuildError(`Omalang ${language}: private pack predecessor differs`);
  }
  const packs = [];
  for (const [generation, sources] of [[pointer.current, currentFiles], [pointer.previous, previous?.snapshot]]) {
    if (!generation) continue;
    const inventory = verifyGeneration(language, generation, read, runtime, member => {
      const source = generation === pointer.current ? sources.get(member.path)
        : sources.get(`content/${language}/${member.path}`);
      return sha256(plainBytes(source)) === member.sha256;
    }, message => new HostBuildError(message));
    if (generation === pointer.current) packs.push(...inventory);
  }
  if (files.size !== used.size) throw new HostBuildError('Omalang private proof has unexpected files');
  return { id: pointer.current.id, packs };
}

const folderIdentity = stat => stat.dev + '/' + stat.ino;

class CopyChangedError extends HostBuildError {}

function copyChanged() {
  throw new CopyChangedError('Omalang preflight copy was replaced during the run');
}

// The private source is read-only and cpSync keeps folder modes, but removing
// an entry needs write permission on its folder. Walks the scratch folder only,
// from its recorded identity: each folder is opened through its open parent
// without following a link, compared, then changed on that handle. File modes
// stay as copied.
function ownerWritableFolders(scratch, identity) {
  if (process.platform !== 'linux') return;
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = fs.constants;
  function visit(target, expected) {
    let fd;
    try {
      fd = fs.openSync(target, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    } catch (error) {
      if (['ELOOP', 'ENOTDIR', 'ENOENT'].includes(error.code)) copyChanged();
      throw error;
    }
    try {
      const stat = fs.fstatSync(fd, { bigint: true });
      if (folderIdentity(stat) !== expected) copyChanged();
      if (!(stat.mode & 0o200n)) fs.fchmodSync(fd, Number(stat.mode & 0o7777n) | 0o200);
      const opened = '/proc/self/fd/' + fd;
      for (const name of fs.readdirSync(opened)) {
        const child = opened + '/' + name;
        const look = fs.lstatSync(child, { bigint: true });
        if (look.isDirectory()) visit(child, folderIdentity(look));
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  visit(scratch, identity);
}

function removeScratch(scratch, identity) {
  if (!fs.lstatSync(scratch, { throwIfNoEntry: false })) return;
  ownerWritableFolders(scratch, identity);
  if (folderIdentity(fs.lstatSync(scratch, { bigint: true })) !== identity) copyChanged();
  fs.rmSync(scratch, { recursive: true, force: true });
}

async function preflightOmalang(appRoot, env, { pins: pinsPath, stageDir, languages: csv, contentRoot }) {
  const root = path.join(appRoot, 'public');
  const outDir = path.join(appRoot, 'out');
  const paths = preflightPaths(appRoot);
  const { pinPath, proofPath } = paths;
  realDirectory(appRoot);
  const checkout = path.dirname(appRoot);
  if (typeof stageDir !== 'string' || !path.isAbsolute(stageDir) || overlaps(stageDir, checkout) ||
      Object.values(paths).some((output) => overlaps(stageDir, output)) ||
      [stageDir, outDir].some((file) => fs.lstatSync(file, { throwIfNoEntry: false }))) {
    throw new HostBuildError('Omalang preflight requires fresh, disjoint stage and export paths');
  }
  const { pins, languages } = readCourseDecision(appRoot, stageDir, pinsPath, csv);
  if ((pins.alpha!==undefined)!==(contentRoot!==undefined)) throw new HostBuildError('Private source differs');
  const source=contentRoot ?? path.join(root,'content');
  let profile, alpha, inventory;
  if (pins.alpha !== undefined) {
    profile = readLinuxProfile(pins.alpha.taskRoot, appRoot, pinsPath, stageDir, true);
    if (csv !== profile.p.languages || !isDeepStrictEqual(profile.languages, languages) ||
        !isDeepStrictEqual(env, preflightEnv(profile.p)) || !isDeepStrictEqual(profile.pins, pins)) {
      throw new HostBuildError('Linux preflight differs');
    }
    if(contentRoot!==profile.p.contentRoot) throw new HostBuildError('Private source differs');
    inventory=sourceInventory(source,languages,true);
    if(inventory.contentRootSha256!==profile.p.contentRootSha256) throw new HostBuildError('Private source digest differs');
    alpha = alphaInventory(source, languages, pins.releases, profile.selected,
      pins.alpha.selectionSha256, pins.alpha.sv, {...pins.alpha,previousDeploymentSha256:profile.admission.previous_deployment_sha256},
      {exactRoots:true});
  }
  realDirectory(path.dirname(stageDir));
  checkExportOutput(appRoot, outDir, false, null);
  const { readerDirectoryEntries } = await readerCatalogue();
  await readerDirectoryEntries(path.join(root, 'sections'));
  regularFiles(root);
  checkOmalangPublic(root, languages,source);
  const runtime = await omalangValidators();
  const { loadDeployedOmalangHistory } = await import('../not-public.mjs');
  let history;
  try {
    if (pins.deployedRecord !== null) {
      realDirectory(pins.deployedRecord);
      if (overlaps(pins.deployedRecord, checkout) || overlaps(pins.deployedRecord, stageDir) ||
          Object.values(paths).some((output) => overlaps(pins.deployedRecord, output))) {
        throw new HostBuildError('Omalang deployment record must be disjoint');
      }
    }
    if (pins.withdrawals !== null) externalFile(pins.withdrawals, checkout, stageDir);
    history = loadDeployedOmalangHistory({
      record: pins.deployedRecord, withdrawals: pins.withdrawals,
      from: root, to: stageDir, languages, releases: pins.releases, alpha,
      admissionPath: profile && path.join(profile.p.taskRoot, 'alpha-admission.json'),
      outside: [source, proofPath],
      kind: profile && Object.hasOwn(profile.p, 'privateAlpha') ? PRIVATE_ALPHA_KIND : undefined,
    });
  } catch (error) {
    if (error?.name === 'SecurityFatalError') throw error;
    throw new HostBuildError('Omalang deployed predecessor could not be verified');
  }
  const scratch = fs.mkdtempSync(path.join(path.dirname(pinPath), '.omalang-proof-'));
  const scratchIdentity = folderIdentity(fs.lstatSync(scratch, { bigint: true }));
  const proof = path.join(scratch, 'proof');
  const releases = {};
  const courses = {};
  let first;
  try {
    for (const language of languages) {
      const input = pins.releases[language];
      if (!isRecord(input) || typeof input.packApplicable !== 'boolean' ||
          !isSha256(input.snapshotSha256) || (input.packApplicable
            ? !isSha256(input.packCurrentId) : Object.hasOwn(input, 'packCurrentId'))) {
        throw new HostBuildError(`Omalang ${language}: missing signed pack applicability or snapshot identity`);
      }
      const courseRoot = path.join(scratch, language);
      const content = path.join(courseRoot, 'content');
      const destination = path.join(content, language);
      fs.cpSync(path.join(source, language), destination, { recursive: true, errorOnExist: true, force: false });
      ownerWritableFolders(scratch, scratchIdentity);
      const files = regularFiles(destination);
      const identities = fileIdentities(files);
      if (inventorySha256(identities) !== input.snapshotSha256) {
        throw new HostBuildError(`Omalang ${language}: signed full release snapshot digest differs`);
      }
      preflightPruneInput(content);
      checkOmalangPublic(courseRoot, [language]);
      const omit = exportOmissions(content, files.keys());
      const boundInput = treeRelease(input, language, files, profile ? simpleTreeRegistry(profile.p) : {}, omit);
      const copies = guidedCopies({ releases: { [language]: boundInput }, alpha }, language);
      checkPackOff(files, 'source release', Buffer.from(runtime.PACK_MAGIC), copies);
      const { problems } = guidedPackProblems(content, { admitted: [language], selected: alpha && { [language]: alpha.selected[language] } });
      if (problems.length) throw new HostBuildError(`Omalang ${language}: Guided validation failed`);
      verifySentenceLayer(files, language, runtime);
      const contentSha256 = await checkedCourse(content, language, boundInput, files, runtime, alpha);
      courses[language] = {
        snapshotSha256: input.snapshotSha256,
        files: identities,
        omit,
      };
      const { version, manifestSha256, grammarPointerSha256, guidedPack, packApplicable } = input;
      const release = { version, manifestSha256, grammarPointerSha256,
        ...(boundInput.simpleTree && { simpleTree: boundInput.simpleTree, layerSha256: boundInput.layerSha256 }),
        guidedPack: { file: guidedPack.file, sha256: guidedPack.sha256 }, contentSha256, packApplicable };
      if (packApplicable) {
        const previous = history[language];
        if(profile && previous) {
          const name='index.'+previous.version+'.json';
          const historical=previous.snapshot.get('content/'+language+'/'+name);
          const mapping=plainJson(files.get('progress-mapping.'+version+'.json'));
          if(mapping.from_version!==previous.version)throw new HostBuildError('Progress predecessor differs');
          courses[language].prior={name,sha256:sha256(plainBytes(historical))};
        }
        if (previous) preflightPruneInput(previous.snapshotDir);
        throw new HostBuildError("Pack generation needs course records that aren't in this repository");
      }
      releases[language] = release;
    }
    const { candidateRevision, courseTableRevision, courseTableSha256 } = pins;
    if (profile && treeDigest(proof) !== profile.p.strictProofSha256) throw new HostBuildError('Strict proof differs');
    const pin = { candidateRevision, courseTableRevision, courseTableSha256, languages, releases, ...(alpha && { alpha }) };
    assertCoursePin(pin, languages);
    const applicable = languages.filter((language) => releases[language].packApplicable);
    if (applicable.length && (!isDeepStrictEqual(fs.readdirSync(proof).sort(), [...applicable].sort()) ||
        applicable.some((language) => !isDeepStrictEqual(fs.readdirSync(path.join(proof, language)), ['packs'])))) {
      throw new HostBuildError('Omalang private proof has unexpected courses or directories');
    }
    const admitted = folderTree(source);
    reportReviews(languages.map(lang => inspectCourse(admitted, lang, new Map())));
    const publishedInventorySha256 = await publishPreflight(paths, pin, courses, applicable.length ? proof : null, profile && {...inventory,profileSha256:profile.profileSha256});
    return { ...pin, appRoot, outDir, target: 'cloudflare', fileCount: null, pinPath,
      proofPath: applicable.length ? proofPath : null, inventorySha256: publishedInventorySha256 };
  } catch (error) {
    first = { error };
    throw error;
  } finally {
    try {
      // After a swap nothing in the scratch folder is trusted: leave it as it is.
      if (!(first?.error instanceof CopyChangedError)) removeScratch(scratch, scratchIdentity);
    } catch (error) {
      // A failing clean-up must not hide the run's own error, unless only the
      // clean-up's error is a SecurityFatalError.
      const fatal = value => value?.name === 'SecurityFatalError';
      if (!first || (fatal(error) && !fatal(first.error))) throw error;
    }
  }
}

async function acquirePublicationLock(lockPath) {
  const deadline = Date.now() + 30_000;
  while (true) {
    try {
      fs.mkdirSync(lockPath);
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = fs.lstatSync(lockPath, { throwIfNoEntry: false });
      if (existing && !existing.isDirectory()) throw new HostBuildError('Omalang preflight lock is not a plain directory');
      if (Date.now() >= deadline) throw new HostBuildError('Omalang preflight publication lock timed out');
      await delay(50);
    }
  }
}

async function publishPreflight({ lockPath, pinPath, proofPath, inventoryPath }, pin, courses, proof, source) {
  const pinBytes = jsonBytes(pin);
  const inventoryBytes = jsonBytes({ pinSha256: sha256(pinBytes), courses, ...source, ...(pin.alpha && { alphaSha256: sha256(JSON.stringify(pin.alpha)) }) });
  await acquirePublicationLock(lockPath);
  let ownProof = false;
  let ownInventory = false;
  try {
    const pinExists = fs.lstatSync(pinPath, { throwIfNoEntry: false });
    const proofExists = fs.lstatSync(proofPath, { throwIfNoEntry: false });
    const inventoryExists = fs.lstatSync(inventoryPath, { throwIfNoEntry: false });
    if (pinExists && !plainBytes(pinPath).equals(pinBytes)) {
      throw new HostBuildError('Omalang preflight differs from the existing Course pin');
    }
    if (inventoryExists && !plainBytes(inventoryPath).equals(inventoryBytes)) {
      throw new HostBuildError('Omalang preflight differs from the existing build inventory');
    }
    if (proofExists && (!proof || !isDeepStrictEqual(fileIdentities(regularFiles(proofPath)), fileIdentities(regularFiles(proof))))) {
      throw new HostBuildError('Omalang preflight differs from the existing private proof');
    }
    if (proof && !proofExists) {
      fs.renameSync(proof, proofPath);
      ownProof = true;
    }
    if (!inventoryExists) {
      writePublicationJson(inventoryPath, inventoryBytes);
      ownInventory = true;
    }
    // The pin is the commit marker. Competing publishers may inspect or
    // roll back these paths only while holding this checkout's lock.
    if (!pinExists) writePublicationJson(pinPath, pinBytes);
    return sha256(inventoryBytes);
  } catch (error) {
    if (ownInventory) fs.unlinkSync(inventoryPath);
    if (ownProof) fs.rmSync(proofPath, { recursive: true });
    throw error;
  } finally {
    fs.rmdirSync(lockPath);
  }
}

function writePublicationJson(file, bytes) {
  try {
    fs.writeFileSync(file, bytes, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') fs.rmSync(file, { force: true });
    throw error;
  }
}

function writeNewJson(file, value) {
  fs.writeFileSync(file, jsonBytes(value), { flag: 'wx' });
}

function jsonBytes(value) {
  return Buffer.from(JSON.stringify(value, null, 2) + '\n');
}

async function verifyOmalangTree(root, pin, runtime, inventory, finalized = false, content=path.join(root,'content')) {
  const files = regularFiles(finalized?root:content);
  const { languages, releases } = pin;
  checkOmalangPublic(root, languages, content);
  const selected = checkInventory(content, pin, { exactRoots: finalized || !!pin.alpha });
  const { problems } = guidedPackProblems(content, { admitted: languages, selected, exactRoots: finalized || !!pin.alpha });
  if (problems.length) throw new HostBuildError('Omalang release: Guided validation failed');
  for (const language of languages) {
    const prefix = finalized ? `content/${language}/` : language+'/';
    const course = new Map([...files].filter(([name]) => name.startsWith(prefix))
      .map(([name, file]) => [name.slice(prefix.length), file]));
    assertSignedInventory(course, inventory[language], language, finalized ? 'export' : 'source');
    await checkedCourse(content, language, releases[language], course, runtime, pin.alpha);
  }
  if (finalized) {
    const shared = fs.readdirSync(content, { withFileTypes: true })
      .filter((entry) => entry.isFile() &&
        (entry.name !== THEME_MERGE || !themeMergeIsAdmitted(path.join(content, entry.name), languages)));
    if (shared.length) throw new HostBuildError('Omalang export has an unapproved shared content file');
    checkPackOff(files, 'export', Buffer.from(runtime.PACK_MAGIC), guidedCopies(pin));
  }
}

// Before Next runs, an export's output folder must be a plain
// folder inside the app folder and apart from a plain public/ (Next replaces
// the folder it exports into). After Next ran it must exist; a public export
// limited to the released languages must also hold them as plain folders and
// no link, before any later step or removal writes there.
function checkExportOutput(appRoot, outDir, built, languages) {
  const problems = stagedOutputProblems(appRoot, outDir, { built });
  if (problems.length > 0) {
    throw new HostBuildError(`export refused: ${problems.join('; ')}`);
  }
  if (!built || !languages) return;
  const hits = buildStep('scan-failed', () => languageFolderHits(path.join(outDir, 'content'), {
    languages,
    requireReleased: true,
    allowUnreleased: true,
  }));
  if (hits.length > 0) {
    throw new HostBuildError(
      `public build refused: ${releaseHitProblems(hits).join('; ')}`,
    );
  }
}

// A public export ships only the released languages
// for the product. checkExportOutput has already
// passed, so every folder named here is a plain folder of the staged output.
// A removal that throws does not stop the others; the rescan then counts the
// folders left, as removeOwnerPaths does.
function keepReleasedLanguages(outDir, io, languages) {
  const contentDir = path.join(outDir, 'content');
  const list = (options) => buildStep('scan-failed', () => languageFolderHits(contentDir, { languages, ...options }));
  let removed = 0;
  let failed = 0;
  for (const hit of list()) {
    if (hit.marker !== UNRELEASED_LANGUAGE) continue;
    try {
      io.rmSync(path.join(outDir, hit.file), { recursive: true, force: true });
      removed += 1;
    } catch {
      failed += 1;
    }
  }
  const problems = releaseHitProblems(list({ requireReleased: true }));
  if (failed) problems.push(releaseDiagnostic('removal-failed', failed));
  if (problems.length > 0) {
    throw new HostBuildError(`public build refused: ${problems.join('; ')}`);
  }
  return removed;
}

const BUILD_STEP_LABELS = new Set([
  'write-build-id', 'build-reader-catalogue', 'build-sentence-worker',
  'build-release-size-manifest', 'next-build', 'build-lesson-one', 'build-app-shell', 'build-packs', 'check-guided-packs',
]);

function stepLabel(step, index) {
  return BUILD_STEP_LABELS.has(step?.id) ? step.id : `step ${index + 1}`;
}

function checkStepResult(result, step, index) {
  const label = stepLabel(step, index);
  if (result && typeof result === 'object') {
    if (result.error) {
      throw new HostBuildError(
        `${label} failed (${releaseDiagnostic('step-failed')})`,
      );
    }
    if (result.signal) {
      throw new HostBuildError(
        `${label} terminated by signal (${releaseDiagnostic('step-signalled')})`,
        { exitCode: 1 },
      );
    }
    if (result.status === null || result.status === undefined) {
      throw new HostBuildError(`${label} returned no exit status (${releaseDiagnostic('step-status-missing')})`, {
        exitCode: 1,
      });
    }
    if (
      typeof result.status !== 'number' ||
      !Number.isInteger(result.status)
    ) {
      throw new HostBuildError(`${label} returned an invalid exit status (${releaseDiagnostic('step-status-invalid')})`, {
        exitCode: 1,
      });
    }
    if (result.status !== 0) {
      throw new HostBuildError(
        `${label} exited with status ${result.status} (${releaseDiagnostic('step-failed')})`,
        { exitCode: result.status > 0 ? result.status : 1 },
      );
    }
    return;
  }
  if (typeof result === 'number' && Number.isInteger(result)) {
    if (result !== 0) {
      throw new HostBuildError(`${label} exited with status ${result} (${releaseDiagnostic('step-failed')})`, {
        exitCode: result > 0 ? result : 1,
      });
    }
    return;
  }
  throw new HostBuildError(`${label} returned no exit status (${releaseDiagnostic('step-status-missing')})`, {
    exitCode: 1,
  });
}

export async function runPlan(plan, options = {}) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.steps)) {
    throw new HostBuildError('invalid build plan');
  }
  const target = normalizeTarget(plan.target);
  const appRoot = path.resolve(plan.appRoot ?? APP_ROOT);
  const outDir = path.resolve(plan.outDir ?? path.join(appRoot, 'out'));
  const io = options.fs ?? options.fileSystem ?? nodeFileSystem;
  const runner =
    options.runner ?? options.runStep ?? options.runProcess ?? defaultRunner;
  let checkedExport = target === 'server';
  const env = plan.env ?? {};
  const omalang = omalangDev(target, env);
  if (runner === defaultRunner && !guardedPlans.has(plan) && (omalang || hasOmalangLaunch(appRoot))) {
    throw new HostBuildError('Omalang export requires a validated Omalang Lane launch');
  }
  const publicSample = publicSamplePlans.has(plan);
  const omalangReader = !publicSample && target !== 'server' && env.NEXT_PUBLIC_POLKU_PRODUCT === 'omalang';
  const publicExport = target !== 'server' && !previewFeatures(env);
  let languages = omalangReader ? limitedReleaseLanguages(env) : null;
  const publicDir = path.join(appRoot, 'public');
  let pin;
  let runtime;
  let buildInventory, sourceSeal, ticket;
  const sourceRoot=env.POLKU_PRIVATE_CONTENT_ROOT ?? path.join(publicDir,'content');

  if (target !== 'server') {
    checkExportOutput(appRoot, outDir, false, null);
  }

  if (omalang) {
    if (env.POLKU_PACKS_BUILD !== '0' || plan.steps.some(({ id }) => id === 'build-packs')) {
      throw new HostBuildError('Omalang DEV requires POLKU_PACKS_BUILD=0 for the export');
    }
    if (env.NEXT_PUBLIC_POLKU_OMALANG_LANGUAGES !== languages.join(',')) {
      throw new HostBuildError('Omalang build requires canonical admitted languages');
    }
  }

  // Inspect the Reader source before the licence scan and bind its admitted
  // references before the catalogue generator or Next writes either tree.
  let reader = null;
  if (omalangReader) {
    const { planReaderPublication } = await readerCatalogue();
    reader = await planReaderPublication(path.join(publicDir, 'sections'), languages);
  }
  const requireReader = omalang || reader?.hasDirectory;
  if (omalang) {
    checkOmalangPublic(publicDir, languages,sourceRoot);
    const paths = preflightPaths(appRoot);
    const pinBytes = plainBytes(externalFile(paths.pinPath, path.dirname(appRoot)));
    pin = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pinBytes));
    if (!isRecord(pin)) throw new HostBuildError('Omalang Course pin identity differs');
    assertCoursePin(pin, languages);
    const stored = readBuildInventory(appRoot, paths, pinBytes, languages, plan.omalangInventorySha256);
    buildInventory=stored.courses;
    if(pin.alpha) {
      if(!guardedPlans.has(plan) || appRoot!==APP_ROOT || sourceRoot!==stored.contentRoot ||
        plan.steps.filter(s=>s.id==='next-build').length!==1) throw new HostBuildError('Invalid private build');
      sourceSeal={contentRoot:sourceRoot,contentRootSha256:stored.contentRootSha256,files:stored.files};
      ticket=freshOutput(appRoot,outDir,sourceRoot);
    }
    runtime = await omalangValidators();
    await verifyOmalangTree(publicDir, pin, runtime, buildInventory,false,sourceRoot);
  }

  // Refuse preview grammar files and private Reader sections before Next copies public assets.
  if (!omalang && !previewBuildEnv(env)) {
    const refusals = buildStep('scan-failed', () => releaseHitProblems([
      ...previewContentHits(publicDir),
      ...readerSectionHits(publicDir),
    ]));
    if (refusals.length) throw new HostBuildError(`public build refused: ${refusals.join('; ')}`);
  }

  // A public export (every export but the private dev channel)
  // names a known product before the first step; the dev channel is unchanged.
  if (publicExport && !omalangReader && !publicSample) languages = limitedReleaseLanguages(env);

  const review = faceCheck(() => hostReviews(plan, languages, omalangReader));
  let deferred;
  async function dispatch(step, index) {
    let result;
    try {
      result = await runner(step, index, plan);
    } catch (error) {
      if (runner === defaultRunner && (error instanceof Theme3ScopeError ||
          (guardedSteps.has(step) && error instanceof HostBuildError))) throw error;
      const exitCode =
        error &&
        typeof error === 'object' &&
        Number.isInteger(error.exitCode) &&
        error.exitCode !== 0
          ? error.exitCode
          : 1;
      throw new HostBuildError(
        `${stepLabel(step, index)} failed (${releaseDiagnostic('step-failed')})`,
        { exitCode },
      );
    }
    checkStepResult(result, step, index);
  }

  for (let index = 0; index < plan.steps.length; index += 1) {
    let step = plan.steps[index];
    if (step.id === 'build-reader-catalogue') readerCatalogue();
    if (omalang && !guardedSteps.has(step) && ['build-release-size-manifest', 'check-guided-packs'].includes(step.id)) {
      step = { ...step, args: [...step.args, '--languages', languages.join(',')] };
      if (step.id === 'build-release-size-manifest') step.args.push('--verify');
    }
    if (reader && (step.id === 'next-build' || step.id === 'build-app-shell')) {
      await verifyReaderPublication(publicDir, reader, 'source', io, requireReader);
    }
    if (review) faceCheck(() => review.checkStep(step));
    if (review?.strict && step.id === 'build-packs') {
      deferred = { step, index };
      continue;
    }
    if(ticket && step.id==='next-build' && fs.lstatSync(outDir,{throwIfNoEntry:false})) throw new HostBuildError('Unexpected export');
    await dispatch(step, index);
    if(ticket && step.id==='next-build') assemblePrivateContent(ticket,sourceSeal,pin);

    if (!checkedExport && step && step.id === 'next-build') {
      requireExportIndex(appRoot, outDir, io);
      checkExportOutput(appRoot, outDir, true, languages);
      if (reader) await verifyReaderPublication(outDir, reader, 'prune', io, requireReader);
      if (omalang) {
        regularFiles(outDir);
        keepReleasedLanguages(outDir, io, languages);
        removeOwnerPaths(outDir, io);
        const theme = path.join(outDir, 'content', THEME_MERGE);
        if (io.existsSync(theme) && !themeMergeIsAdmitted(theme, languages)) io.rmSync(theme);
      }
      checkedExport = true;
    }
  }

  if (!checkedExport) {
    requireExportIndex(appRoot, outDir, io);
  }

  if (target !== 'server') {
    // Checked again after the last step, before anything below writes or removes.
    checkExportOutput(appRoot, outDir, true, languages);
    if (publicSample) {
      assertRegularFile(path.join(outDir, 'sample-pack', 'manifest.json'), io, 'sample pack manifest');
      if (fs.lstatSync(path.join(outDir, 'content'), { throwIfNoEntry: false })) {
        throw new HostBuildError('public sample export contains a content folder');
      }
    }
    if (reader) await verifyReaderPublication(outDir, reader, 'final', io, requireReader);
    try {
      sentenceLayerFolders(path.join(outDir, 'content'));
    } catch (error) {
      throw new HostBuildError(`export refused: ${pruneErrorMessage(error)}`);
    }
    copyGeneratedWorker(appRoot, outDir, io);
    if (target === 'cloudflare') {
      writeCloudflareFiles(outDir, plan.env ?? {}, io);
    }
    if (!previewFeatures(plan.env ?? {})) {
      removeOwnerPaths(outDir, io);
      if (languages) {
        const removed = keepReleasedLanguages(outDir, io, languages);
        console.log(
          `languages under out/content: kept ${languages.join(', ')}; removed ${removed} language folder(s)`,
        );
      } else if (!publicSample) {
        console.log('languages under out/content: product lab keeps every language');
      }
    }
    // After every other removal, so a refusal above still logs nothing.
    const droppedOrdinals = dropSentenceOrdinals(outDir, io);
    if (droppedOrdinals.length > 0) {
      console.log(`sentence ordinals: removed ${droppedOrdinals.length} from out/content (${droppedOrdinals.join(', ')})`);
    }
    const droppedObjects = dropUnreachableSentenceObjects(outDir, io);
    if (droppedObjects.length > 0) {
      const total = droppedObjects.reduce((sum, entry) => sum + entry.removed, 0);
      console.log(
        `sentence objects: removed ${total} the signed root does not name from out/content (${droppedObjects.map((entry) => `${entry.language} ${entry.removed}`).join(', ')})`,
      );
    }
    const droppedReleases = dropUnpointedGrammarReleases(outDir, io);
    if (droppedReleases.length > 0) {
      const total = droppedReleases.reduce((sum, entry) => sum + entry.removed, 0);
      console.log(
        `grammar releases: removed ${total} the pointer does not name from out/content (${droppedReleases.map((entry) => `${entry.language} ${entry.removed}`).join(', ')})`,
      );
    }
    if (omalang) {
      const hits = languageFolderHits(path.join(outDir, 'content'), { languages, requireReleased: true });
      if (hits.length) throw new HostBuildError(`Omalang export refused: ${releaseHitProblems(hits).join('; ')}`);
      for (const language of languages) {
        const source = regularFiles(path.join(sourceRoot,language));
        assertSignedInventory(source, buildInventory[language], language, 'source');
      }
      if(sourceSeal && !isDeepStrictEqual(sourceInventory(sourceRoot,languages,true),sourceSeal)) throw new HostBuildError('Private course changed');
      await verifyOmalangTree(outDir, pin, runtime, buildInventory, true);
      const buildId = plainBytes(path.join(appRoot, '.next', 'BUILD_ID')).toString('utf8').trim();
      if (!runtime.isReleaseVersion(buildId) || buildId === 'dev') throw new HostBuildError('Omalang export has an invalid build ID');
      const assets = path.join(outDir, '_next', 'static', buildId);
      realDirectory(assets);
      writeNewJson(path.join(assets, 'polku-picker-admission.json'), { buildId, languages });
      writeNewJson(path.join(outDir, EXPORT_RECORD), {
        ...pin, product: 'omalang', channel: 'dev', buildId,
        ...(privateAlpha(plan.env ?? {}) ? { kind: PRIVATE_ALPHA_KIND, host: PRIVATE_ALPHA_HOST } : {}),
      });
    }
    if (review?.strict) {
      const pack = faceCheck(() => review.finish(deferred));
      if (pack) {
        await dispatch(pack, deferred.index);
        checkExportOutput(appRoot, outDir, true, languages);
      }
    }
    const fileCount = buildStep('listing-failed', () => countFiles(outDir, io));
    console.log(`${fileCount} files under out/`);
    return { target, appRoot, outDir, fileCount };
  }

  return { target, appRoot, outDir, fileCount: null };
}

/*
 * The Vercel server build serves public/ as Vercel copied it from
 * the repository; that copy is the deployment input. The repository's root
 * .vercelignore leaves the unreleased language folders out of the copy, so no
 * build, local or hosted, ever removes a file. Before `next build`
 * (package.json prebuild, scripts/build/check-vercel-input.mjs) a Vercel
 * build (VERCEL is "1") checks that input, read only: the product must be a
 * known one (releaseLimitedProduct, H2), and for a product limited to the
 * released languages public/ must be a plain folder whose content holds
 * exactly the YKIPolku language folders. Omalang uses a static export.
 * Lab keeps every language. Outside Vercel nothing is checked.
 */
export function checkVercelDeploymentInput(options = {}) {
  const appRoot = path.resolve(options.appRoot ?? APP_ROOT);
  const env = options.env ?? process.env;
  const io = options.fs ?? nodeFileSystem;
  const log = options.log ?? console.log;
  if (env.VERCEL !== '1') {
    log('vercel deployment input: not a Vercel build (VERCEL is not "1"); nothing checked');
    return { checked: false };
  }
  const product = env.NEXT_PUBLIC_POLKU_PRODUCT;
  // Every product, Lab included, leaves the sentence ordinal maps out of the deployment.
  let ordinalHits;
  try {
    ordinalHits = sentenceOrdinalHits(path.join(appRoot, 'public', 'content'));
  } catch (error) {
    throw new HostBuildError(`public build refused: ${pruneErrorMessage(error)}`);
  }
  if (ordinalHits.length > 0) {
    throw new HostBuildError(
      `public build refused: the Vercel deployment input still holds sentence ordinals (${ordinalHits.join('; ')}); the root .vercelignore must leave app/public/content/<language>/sentences/ordinals.json out`,
    );
  }
  if (product === 'omalang') {
    throw new HostBuildError(`public build refused: Omalang uses the static export (${releaseDiagnostic('vercel-omalang-unsupported')})`);
  }
  if (!releaseLimitedProduct(env)) {
    log(`vercel deployment input: product ${product} is owner-only; languages not limited`);
    return { checked: true, product };
  }
  const languages = PUBLIC_RELEASE_LANGUAGES;
  const publicDir = path.join(appRoot, 'public');
  const publicStats = buildStep('metadata-failed', () => fs.lstatSync(publicDir, { throwIfNoEntry: false }));
  const problems = !publicStats || publicStats.isSymbolicLink() || !publicStats.isDirectory()
    ? [releaseDiagnostic('linked-or-special')]
    : buildStep('scan-failed', () => releaseHitProblems(
      languageFolderHits(path.join(publicDir, 'content'), { languages, requireReleased: true })));
  if (problems.length > 0) {
    throw new HostBuildError(
      `public build refused: the Vercel deployment input is not limited to the released languages (${problems.join('; ')}); the root .vercelignore must leave every other language folder out`,
    );
  }
  const held = languages.map(
    (name) => `${name} (${buildStep('listing-failed', () => countFiles(path.join(publicDir, 'content', name), io))} files)`,
  );
  log(`vercel deployment input: product ${product}; holds ${held.join(', ')} and no other language folder`);
  return { checked: true, product };
}

/*
 * The Vercel server build serves public/ as Vercel copied it, so
 * the export step above cannot reach it. On a Vercel build (VERCEL is "1"; the
 * copy is the build's own, never a checkout a person works in) the fourth
 * command of package.json `prebuild`, scripts/build/prune-vercel-sentence-objects.mjs,
 * removes from public/content every file of <language>/sentences/objects/ the
 * signed root does not name, rescans, and refuses the build if one is left or a
 * removal failed. Outside Vercel it removes nothing, so a local `npm run build`
 * never changes the working tree.
 */
export function pruneVercelSentenceObjects(options = {}) {
  const appRoot = path.resolve(options.appRoot ?? APP_ROOT);
  const env = options.env ?? process.env;
  const io = options.fs ?? nodeFileSystem;
  const log = options.log ?? console.log;
  if (env.VERCEL !== '1') {
    log('vercel sentence objects: not a Vercel build (VERCEL is not "1"); nothing removed');
    return { pruned: false, removed: [] };
  }
  let removed;
  try {
    removed = pruneUnreachableObjects(path.join(appRoot, 'public', 'content'), (file) => io.rmSync(file, { force: true }));
  } catch (error) {
    throw new HostBuildError(`public build refused: ${pruneErrorMessage(error)}`);
  }
  const total = removed.reduce((sum, entry) => sum + entry.removed, 0);
  log(`vercel sentence objects: removed ${total} the signed root does not name from the deployment input${removed.length > 0 ? ` (${removed.map((entry) => `${entry.language} ${entry.removed}`).join(', ')})` : ''}`);
  return { pruned: true, removed };
}

/*
 * The read-only preflight both Vercel prunes share. The command
 * scripts/build/prune-vercel-sentence-objects.mjs calls it FIRST, so that neither
 * the sentence prune nor the grammar prune can remove anything through a link
 * (public/ or a folder below it that leads into the source) or on a layout that
 * cannot be vouched for. Only when VERCEL is "1"; refusal as a HostBuildError.
 */
export function preflightVercelInput(options = {}) {
  const appRoot = path.resolve(options.appRoot ?? APP_ROOT);
  const env = options.env ?? process.env;
  if (env.VERCEL !== '1') return { checked: false };
  try {
    preflightPruneInput(path.join(appRoot, 'public', 'content'), { realFolders: [path.join(appRoot, 'public')] });
  } catch (error) {
    throw new HostBuildError(`public build refused: ${pruneErrorMessage(error)}`);
  }
  return { checked: true };
}

/*
 * The same on a Vercel build for the grammar release folders the
 * live pointer does not name: scripts/build/prune-vercel-sentence-objects.mjs
 * calls this after pruneVercelSentenceObjects. Only when VERCEL is "1" it
 * removes them from public/content (Vercel's own copy), rescans, and refuses
 * the build if one is left, a removal failed or a pointer cannot be read.
 */
export function pruneVercelGrammarReleases(options = {}) {
  const appRoot = path.resolve(options.appRoot ?? APP_ROOT);
  const env = options.env ?? process.env;
  const io = options.fs ?? nodeFileSystem;
  const log = options.log ?? console.log;
  if (env.VERCEL !== '1') {
    log('vercel grammar releases: not a Vercel build (VERCEL is not "1"); nothing removed');
    return { pruned: false, removed: [] };
  }
  let removed;
  try {
    removed = pruneUnpointedReleases(path.join(appRoot, 'public', 'content'), (target) => io.rmSync(target, { recursive: true, force: true }), {
      realFolders: [path.join(appRoot, 'public')],
    });
  } catch (error) {
    throw new HostBuildError(`public build refused: ${pruneErrorMessage(error)}`);
  }
  const total = removed.reduce((sum, entry) => sum + entry.removed, 0);
  log(`vercel grammar releases: removed ${total} the pointer does not name from the deployment input${removed.length > 0 ? ` (${removed.map((entry) => `${entry.language} ${entry.removed}`).join(', ')})` : ''}`);
  return { pruned: true, removed };
}

export async function runHostBuild(targetOrOptions, maybeOptions = {}) {
  let options;
  if (
    targetOrOptions &&
    typeof targetOrOptions === 'object' &&
    !Array.isArray(targetOrOptions)
  ) {
    options = Object.assign({}, targetOrOptions, maybeOptions);
  } else {
    options = Object.assign({}, maybeOptions, {
      target: targetOrOptions ?? maybeOptions.target ?? 'server',
    });
  }
  if (options.omalangPreflight) {
    return preflightOmalang(path.resolve(options.appRoot ?? APP_ROOT), { ...(options.env ?? process.env) },
      options.omalangPreflight);
  }
  const plan = createBuildPlan(options);
  return runPlan(plan, options);
}

export async function main(argv = process.argv.slice(2), options = {}) {
  if (argv[0] === '--omalang-preflight') {
    const command = parseArgs({
      args: argv.slice(1), tokens: true,
      options: { 'content-root': {type:'string'}, pins: { type: 'string' }, stage: { type: 'string' }, languages: { type: 'string' } },
    });
    if (new Set(command.tokens.map(({ name }) => name)).size !== command.tokens.length) {
      throw new HostBuildError('Omalang preflight option given more than once');
    }
    const { pins, stage: stageDir, languages } = command.values;
    const result = await runHostBuild('cloudflare', { ...options, omalangPreflight: { pins, stageDir, languages, contentRoot:command.values['content-root'] } });
    const { pinPath, proofPath, inventorySha256 } = result;
    console.log(`OMALANG_PREFLIGHT=${JSON.stringify({ languages: result.languages, pinPath, proofPath, inventorySha256 })}`);
    return result;
  }
  const target = parseTarget(argv);
  return runHostBuild(target, { ...options, resolveDevValuesFile: devBuildValuesFile });
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (invokedDirectly()) {
  main().catch((error) => {
    if (error?.name === 'SecurityFatalError') throw error;
    console.error(hostBuildMessage(error));
    const exitCode =
      error &&
      typeof error === 'object' &&
      Number.isInteger(error.exitCode) &&
      error.exitCode !== 0
        ? error.exitCode
        : 1;
    process.exitCode = exitCode;
  });
}
