import { offlineDb } from './offlineDb';
import type { FileComponent, ReleaseFilesRow, SnapshotRow } from './offlineDb';
import { materializeSuccessor } from './successorTarget';
import { isGrammarBuildId, isGrammarDigest, matchesGrammarText, needsBuildQualifiedSnapshot,
  type GrammarGrant, type GrammarIdentity } from './grammarIdentity';

export type ReleaseLists = Partial<Record<FileComponent, readonly string[]>>;

export interface ReleaseSummary {
  schema: number;
  language: string;
  release: string;
  pointers: string[];
  components: Record<string, { list?: string } & Record<string, unknown>>;
}

export class BundleMismatchError extends Error {
  readonly code = 'bundle-mismatch';

  readonly path: string;
  constructor(path: string) {
    super(`bundle-mismatch: ${path}`);
    this.path = path;
    this.name = 'BundleMismatchError';
  }
}

export class PromotionRefusedError extends Error {
  readonly code = 'promotion-refused';

  readonly reason: 'intent-incomplete' | 'bundle-incomplete' | 'target-incomplete';
  constructor(reason: 'intent-incomplete' | 'bundle-incomplete' | 'target-incomplete') {
    super(`promotion-refused: ${reason}`);
    this.reason = reason;
    this.name = 'PromotionRefusedError';
  }
}

export class StagingBusyError extends Error {
  readonly code = 'staging-busy';

  readonly staging: string;
  constructor(staging: string) {
    super(`staging-busy: ${staging}`);
    this.staging = staging;
    this.name = 'StagingBusyError';
  }
}

export type Fetcher = (path: string) => Promise<Response>;

const CHECKABLE_COMPONENTS = ['lessons', 'search', 'grammar'] as const;
const VERSIONED_JSON_PATH = /^[\w./-]*[0-9a-f]{8}[\w./-]*\.json$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function parseJson(body: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(body) as unknown };
  } catch {
    return { ok: false };
  }
}

function snapshotRange(lang: string, release: string): IDBKeyRange {
  return IDBKeyRange.bound([lang, release, ''], [lang, release, '\uffff']);
}

function releaseFilesRange(lang: string, release: string): IDBKeyRange {
  return IDBKeyRange.bound([lang, release, ''], [lang, release, '\uffff']);
}

export function pinKey(lang: string, name: 'discovered' | 'retained' | 'staging'): string {
  return `course:${lang}:${name}`;
}

function grammarSnapshotKey(lang: string, buildId: string): string {
  return `build:${buildId}:grammar-pointer:${lang}`;
}

async function verifiedGrammarPin(lang: string, body: string, buildId: string | undefined, identity: GrammarIdentity | undefined) {
  if (!isGrammarBuildId(buildId) || !identity || !isGrammarDigest(identity.pointerSha256) ||
      !await matchesGrammarText(body, identity.pointerSha256)) return undefined;
  return { key: `${grammarSnapshotKey(lang, buildId)}:${identity.pointerSha256}`, body };
}

export function releaseMembership(manifest: unknown): { files: string[]; dirs: string[] } {
  if (!isObject(manifest) || !nonEmptyString(manifest.version)) {
    throw new TypeError('manifest.version must be a non-empty string');
  }

  const version = manifest.version;
  const files: string[] = [];
  const seen = new Set<string>();
  const addFile = (value: unknown) => {
    if (nonEmptyString(value) && !seen.has(value)) {
      seen.add(value);
      files.push(value);
    }
  };

  addFile(`index.${version}.json`);
  addFile(`search.${version}.json`);

  for (const field of [
    'outline',
    'membership',
    'pedagogy',
    'locator',
    'progress_mapping',
    'course_gating',
    'lakes',
    'grammar_eligibility',
  ] as const) {
    addFile(manifest[field]);
  }

  const dirs = [`chunks/${version}/`];
  if (nonEmptyString(manifest.search_shards)) dirs.push(manifest.search_shards);

  return { files, dirs };
}

function hasAnyCheckableList(lists: ReleaseLists): boolean {
  return CHECKABLE_COMPONENTS.some(component => lists[component] !== undefined);
}

function unionListPaths(lists: ReleaseLists): Set<string> {
  const union = new Set<string>();
  for (const component of CHECKABLE_COMPONENTS) {
    const list = lists[component];
    if (list) {
      for (const item of list) union.add(item);
    }
  }
  return union;
}

function collectVersionedJsonPaths(value: unknown, collected: Set<string>): void {
  if (typeof value === 'string') {
    if (VERSIONED_JSON_PATH.test(value)) collected.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectVersionedJsonPaths(item, collected);
    return;
  }
  if (isObject(value)) {
    for (const item of Object.values(value)) collectVersionedJsonPaths(item, collected);
  }
}

export function pointerMatches(
  lang: string,
  release: string,
  path: string,
  body: string,
  lists?: ReleaseLists,
): boolean {
  void lang;
  const parsed = parseJson(body);
  if (!parsed.ok) return false;

  const value = parsed.value;
  if (path === 'manifest.json') {
    return isObject(value) && value.version === release;
  }

  if (!lists || !hasAnyCheckableList(lists)) return false;

  if (path === 'grammar/catalog.pointer.json') {
    const grammar = lists.grammar;
    if (!grammar || !isObject(value) || !nonEmptyString(value.release_receipt_path)) return false;
    return grammar.includes(`grammar/${value.release_receipt_path}`);
  }

  const union = unionListPaths(lists);
  if (isObject(value) && typeof value.content_version === 'string') {
    if (value.content_version !== release) return false;
  }

  const collected = new Set<string>();
  collectVersionedJsonPaths(value, collected);
  for (const item of collected) {
    if (!union.has(item)) return false;
  }
  return true;
}

function readSummary(value: unknown): ReleaseSummary {
  if (!isObject(value)) {
    return { schema: 0, language: '', release: '', pointers: [], components: {} };
  }

  const rawPointers: unknown[] = Array.isArray(value.pointers) ? value.pointers : [];
  const components = isObject(value.components)
    ? (value.components as ReleaseSummary['components'])
    : ({} as ReleaseSummary['components']);

  return {
    schema: typeof value.schema === 'number' ? value.schema : 0,
    language: typeof value.language === 'string' ? value.language : '',
    release: typeof value.release === 'string' ? value.release : '',
    pointers: rawPointers.filter((item): item is string => typeof item === 'string'),
    components,
  };
}

function isFileComponent(value: string): value is FileComponent {
  return value === 'lessons' || value === 'search' || value === 'grammar' || value === 'audio';
}

function readIntentComponents(value: unknown): FileComponent[] {
  if (!isObject(value) || !Array.isArray(value.components)) return [];
  if (typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)) return [];

  const components = value.components;
  const result: FileComponent[] = [];
  for (let index = 0; index < components.length; index += 1) {
    const item = components[index];
    if (typeof item !== 'string' || !isFileComponent(item)) return [];
    result.push(item);
  }
  return result;
}

function listPaths(component: string, files: unknown): string[] {
  if (!isObject(files)) return [];
  const rawFiles: unknown[] = Array.isArray(files.files) ? files.files : [];
  const key = component === 'audio' ? 'url' : 'path';
  const paths: string[] = [];
  for (const item of rawFiles) {
    if (isObject(item)) {
      const value = item[key];
      if (nonEmptyString(value)) paths.push(value);
    }
  }
  return paths;
}

function listsFromRows(rows: ReleaseFilesRow[]): ReleaseLists | undefined {
  const componentRows = rows.filter(row => row.component !== 'summary');
  if (componentRows.length === 0) return undefined;

  const lists: ReleaseLists = {};
  for (const row of componentRows) {
    if (isFileComponent(row.component)) {
      lists[row.component] = listPaths(row.component, row.files);
    }
  }
  return lists;
}

export async function captureBundle(
  lang: string,
  release: string,
  fetcher: Fetcher,
): Promise<'written' | 'frozen'> {
  const summaryPath = `release-size.${release}.json`;
  const summaryResponse = await fetcher(summaryPath);
  if (!summaryResponse.ok) {
    throw new Error(`capture-fetch-failed: ${summaryPath} ${summaryResponse.status}`);
  }

  const rawSummary = await summaryResponse.json() as unknown;
  const summary = readSummary(rawSummary);
  if (summary.release !== release) {
    throw new BundleMismatchError(summaryPath);
  }

  const listRows: ReleaseFilesRow[] = [];
  const lists: ReleaseLists = {};

  for (const [component, entry] of Object.entries(summary.components)) {
    if (!isObject(entry)) continue;
    const listPath = entry.list;
    if (typeof listPath !== 'string') continue;

    const listResponse = await fetcher(listPath);
    if (!listResponse.ok) {
      throw new Error(`capture-fetch-failed: ${listPath} ${listResponse.status}`);
    }

    const listBody = await listResponse.json() as unknown;
    listRows.push({ lang, release, component, files: listBody });
    if (isFileComponent(component)) {
      lists[component] = listPaths(component, listBody);
    }
  }

  const pointers: { path: string; body: string; etag?: string }[] = [];
  for (const path of summary.pointers) {
    const response = await fetcher(path);
    if (!response.ok) {
      throw new Error(`capture-fetch-failed: ${path} ${response.status}`);
    }

    const body = await response.text();
    const pointer: { path: string; body: string; etag?: string } = { path, body };
    const etag = response.headers.get('etag');
    if (etag !== null) pointer.etag = etag;
    pointers.push(pointer);
  }

  for (const pointer of pointers) {
    if (!pointerMatches(lang, release, pointer.path, pointer.body, lists)) {
      throw new BundleMismatchError(pointer.path);
    }
  }

  const db = await offlineDb();
  const tx = db.transaction(['snapshots', 'releaseFiles'], 'readwrite');
  const snapshots = tx.objectStore('snapshots');
  const releaseFiles = tx.objectStore('releaseFiles');
  const done = tx.done;
  void done.catch(() => undefined);

  try {
    const existing = await snapshots.getAll(snapshotRange(lang, release));
    if (existing.some(row => row.frozen)) {
      await done;
      return 'frozen';
    }

    for (const row of listRows) {
      await releaseFiles.put(row);
    }
    await releaseFiles.put({ lang, release, component: 'summary', files: rawSummary });

    const fetchedAt = Date.now();
    for (const pointer of pointers) {
      const row: SnapshotRow = {
        lang,
        release,
        path: pointer.path,
        body: pointer.body,
        fetchedAt,
        validated: true,
        frozen: false,
      };
      if (pointer.etag !== undefined) row.etag = pointer.etag;
      await snapshots.put(row);
    }

    await done;
    return 'written';
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

export async function getReleaseFiles(
  lang: string,
  release: string,
  component: string,
): Promise<unknown | undefined> {
  const db = await offlineDb();
  const row = await db.get('releaseFiles', [lang, release, component]);
  return row?.files;
}

export async function putReleaseFiles(
  lang: string,
  release: string,
  component: string,
  files: unknown,
): Promise<void> {
  const db = await offlineDb();
  await db.put('releaseFiles', { lang, release, component, files });
}

export async function releaseLists(lang: string, release: string): Promise<ReleaseLists | undefined> {
  const db = await offlineDb();
  const rows = await db.getAll('releaseFiles', releaseFilesRange(lang, release));
  return listsFromRows(rows);
}

export async function bundleComplete(lang: string, release: string): Promise<boolean> {
  const db = await offlineDb();
  const summaryRow = await db.get('releaseFiles', [lang, release, 'summary']);
  if (!summaryRow || !isObject(summaryRow.files) || !Array.isArray(summaryRow.files.pointers)) {
    return false;
  }

  const rawPointers: unknown[] = summaryRow.files.pointers;
  const pointers = rawPointers.filter((item): item is string => typeof item === 'string');
  const snapshots = await db.getAll('snapshots', snapshotRange(lang, release));
  return pointers.every(path => snapshots.some(row => row.path === path && row.validated === true));
}

export async function beginStaging(lang: string, release: string, fetcher: Fetcher): Promise<void> {
  const db = await offlineDb();
  const stagingKey = pinKey(lang, 'staging');
  const current = await db.get('pins', stagingKey);
  if (current === release) return;
  if (nonEmptyString(current)) throw new StagingBusyError(current);

  if (!(await bundleComplete(lang, release))) {
    await captureBundle(lang, release, fetcher);
  }

  await materializeSuccessor(lang, release, fetcher);

  const tx = db.transaction('pins', 'readwrite');
  const pins = tx.objectStore('pins');
  const done = tx.done;
  void done.catch(() => undefined);

  try {
    const rechecked = await pins.get(stagingKey);
    if (rechecked === release) {
      await done;
      return;
    }
    if (nonEmptyString(rechecked)) {
      throw new StagingBusyError(rechecked);
    }

    await pins.put(release, stagingKey);
    await done;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

export async function abandonStaging(lang: string, now = Date.now()): Promise<string | undefined> {
  const db = await offlineDb();
  const tx = db.transaction(['pins', 'components'], 'readwrite');
  const pins = tx.objectStore('pins');
  const components = tx.objectStore('components');
  const done = tx.done;
  void done.catch(() => undefined);

  try {
    const stagingKey = pinKey(lang, 'staging');
    const stagingValue = await pins.get(stagingKey);
    if (!nonEmptyString(stagingValue)) {
      await done;
      return undefined;
    }

    await pins.delete(stagingKey);
    const records = await components.getAll();
    for (const record of records) {
      if (record.lang === lang && record.key === stagingValue && record.purpose === 'staging') {
        await components.put({ ...record, state: 'superseded', updatedAt: now });
      }
    }

    await done;
    return stagingValue;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

export async function promoteRelease(
  lang: string,
  target: string,
  opts: { now?: number; beforeCommit?: () => void } = {},
): Promise<void> {
  const now = opts.now ?? Date.now();
  const db = await offlineDb();
  const tx = db.transaction(['pins', 'components', 'snapshots', 'releaseFiles', 'targets'], 'readwrite');
  const pins = tx.objectStore('pins');
  const components = tx.objectStore('components');
  const snapshots = tx.objectStore('snapshots');
  const releaseFiles = tx.objectStore('releaseFiles');
  const targets = tx.objectStore('targets');
  const done = tx.done;
  void done.catch(() => undefined);

  try {
    const intentComponents = readIntentComponents(await pins.get(`course:${lang}:intent`));
    for (const component of intentComponents) {
      const record = await components.get([lang, target, component]);
      if (!record || record.state !== 'done') {
        throw new PromotionRefusedError('intent-incomplete');
      }
    }

    const storedTarget = await targets.get([lang, target]);
    if (storedTarget) {
      const intentSet = new Set<FileComponent>(intentComponents);
      const targetComponents: readonly FileComponent[] = ['lessons', 'search', 'grammar', 'audio'];
      for (const component of targetComponents) {
        if (intentSet.has(component)) continue;
        const keys = storedTarget.fileKeys[component];
        if (!keys || keys.length === 0) continue;
        const record = await components.get([lang, target, component]);
        if (!record || record.state !== 'done') {
          throw new PromotionRefusedError('target-incomplete');
        }
      }
    }

    const summaryRow = await releaseFiles.get([lang, target, 'summary']);
    const summaryFiles = summaryRow?.files;
    if (!isObject(summaryFiles) || !Array.isArray(summaryFiles.pointers)) {
      throw new PromotionRefusedError('bundle-incomplete');
    }

    const pointers = summaryFiles.pointers.filter(
      (item): item is string => typeof item === 'string',
    );
    const targetSnapshots = await snapshots.getAll(snapshotRange(lang, target));
    for (const path of pointers) {
      if (!targetSnapshots.some(row => row.path === path && row.validated === true)) {
        throw new PromotionRefusedError('bundle-incomplete');
      }
    }

    const oldRetainedValue = await pins.get(pinKey(lang, 'retained'));
    const oldRetained = nonEmptyString(oldRetainedValue) ? oldRetainedValue : undefined;

    await pins.put(target, pinKey(lang, 'retained'));
    for (const row of targetSnapshots) {
      await snapshots.put({ ...row, frozen: true });
    }
    await pins.delete(pinKey(lang, 'staging'));

    if (oldRetained !== undefined && oldRetained !== target) {
      await targets.delete([lang, oldRetained]);
      const records = await components.getAll();
      for (const record of records) {
        if (record.lang === lang && record.key === oldRetained) {
          await components.put({ ...record, state: 'superseded', updatedAt: now });
        }
      }
    }

    opts.beforeCommit?.();
    await done;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

export async function recordDiscovered(lang: string, body: string): Promise<string> {
  const parsed = parseJson(body);
  if (!parsed.ok || !isObject(parsed.value) || !nonEmptyString(parsed.value.version)) {
    throw new TypeError('manifest.version must be a non-empty string');
  }

  const release = parsed.value.version;
  const db = await offlineDb();
  const tx = db.transaction(['pins', 'snapshots'], 'readwrite');
  const pins = tx.objectStore('pins');
  const snapshots = tx.objectStore('snapshots');
  const done = tx.done;
  void done.catch(() => undefined);

  try {
    await pins.put(release, pinKey(lang, 'discovered'));
    const existing = await snapshots.getAll(snapshotRange(lang, release));
    if (!existing.some(row => row.frozen)) {
      await snapshots.put({
        lang,
        release,
        path: 'manifest.json',
        body,
        fetchedAt: Date.now(),
        validated: true,
        frozen: false,
      });
    }
    await done;
    return release;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

export async function recordPointer(
  lang: string,
  path: string,
  body: string,
  buildId?: string,
  identity?: GrammarIdentity,
): Promise<'written' | 'skipped'> {
  if (path === 'manifest.json') {
    throw new TypeError('recordPointer does not handle manifest.json');
  }

  const qualified = needsBuildQualifiedSnapshot(lang, path);
  const pin = qualified ? await verifiedGrammarPin(lang, body, buildId, identity) : undefined;
  if (qualified && !pin) return 'skipped';

  const db = await offlineDb();
  const tx = db.transaction(['pins', 'snapshots', 'releaseFiles'], 'readwrite');
  const pins = tx.objectStore('pins');
  const snapshots = tx.objectStore('snapshots');
  const releaseFiles = tx.objectStore('releaseFiles');
  const done = tx.done;
  void done.catch(() => undefined);

  try {
    if (pin) await pins.put(pin.body, pin.key);

    const discoveredValue = await pins.get(pinKey(lang, 'discovered'));
    const discovered = nonEmptyString(discoveredValue) ? discoveredValue : undefined;
    if (discovered === undefined) {
      console.debug('SKIP snapshot-unattributed', lang, path);
      await done;
      return 'skipped';
    }

    const existing = await snapshots.getAll(snapshotRange(lang, discovered));
    if (existing.some(row => row.frozen)) {
      console.debug('SKIP snapshot-unattributed', lang, path);
      await done;
      return 'skipped';
    }

    const rows = await releaseFiles.getAll(releaseFilesRange(lang, discovered));
    const lists = listsFromRows(rows);
    const validated = pointerMatches(lang, discovered, path, body, lists);
    await snapshots.put({
      lang,
      release: discovered,
      path,
      body,
      fetchedAt: Date.now(),
      validated,
      frozen: false,
    });
    await done;
    return 'written';
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

/**
 * Writes the pointer files of an installed content pack as snapshot
 * rows of `release`, all in one transaction. `validated` is pointerMatches
 * against the release's captured lists, exactly as recordPointer sets it.
 * A frozen release is never written: 'unchanged' when it already holds every
 * file with the same body, 'conflict' when one is missing or differs.
 * An admitted grammar pointer is qualified in the same transaction, including
 * when all of the corresponding frozen rows already match.
 */
export async function putPackSnapshots(
  lang: string,
  release: string,
  files: readonly { path: string; body: string }[],
  now = Date.now(),
  grant?: GrammarGrant,
): Promise<'written' | 'unchanged' | 'conflict'> {
  const grammar = files.find(file => needsBuildQualifiedSnapshot(lang, file.path));
  const pin = grammar && grant ? await verifiedGrammarPin(lang, grammar.body, grant.buildId, grant.identity) : undefined;
  if (grant && (!pin || !grant.current())) return 'conflict';

  const db = await offlineDb();
  const tx = db.transaction(['snapshots', 'releaseFiles', 'pins'], 'readwrite');
  const snapshots = tx.objectStore('snapshots');
  const releaseFiles = tx.objectStore('releaseFiles');
  const done = tx.done;
  void done.catch(() => undefined);

  try {
    const existing = await snapshots.getAll(snapshotRange(lang, release));
    const frozen = existing.some(row => row.frozen);
    if (frozen) {
      const same = files.every(file => existing.some(row => row.path === file.path && row.body === file.body));
      if (!same) { await done; return 'conflict'; }
    } else {
      const lists = listsFromRows(await releaseFiles.getAll(releaseFilesRange(lang, release)));
      for (const file of files) {
        await snapshots.put({
          lang, release, path: file.path, body: file.body, fetchedAt: now,
          validated: pointerMatches(lang, release, file.path, file.body, lists), frozen: false,
        });
      }
    }
    if (grant && !grant.current()) throw new Error('Grammar controller changed during pack publication');
    if (pin) await tx.objectStore('pins').put(pin.body, pin.key);
    if (grant && !grant.current()) throw new Error('Grammar controller changed during pack publication');
    await done;
    return frozen ? 'unchanged' : 'written';
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

export async function selectServingRelease(lang: string): Promise<string | undefined> {
  const db = await offlineDb();
  const retained = await db.get('pins', pinKey(lang, 'retained'));
  if (nonEmptyString(retained)) return retained;

  const discovered = await db.get('pins', pinKey(lang, 'discovered'));
  return nonEmptyString(discovered) ? discovered : undefined;
}

export async function snapshotForBuild(
  lang: string,
  path: string,
  activeBuildId: string | undefined,
  identity?: GrammarIdentity,
): Promise<Pick<SnapshotRow, 'body' | 'release'> | undefined> {
  if (!needsBuildQualifiedSnapshot(lang, path)) return snapshotFor(lang, path);

  if (!isGrammarBuildId(activeBuildId) || !identity || !isGrammarDigest(identity.pointerSha256)) return undefined;
  const key = grammarSnapshotKey(lang, activeBuildId);
  const db = await offlineDb();
  const current = await db.get('pins', `${key}:${identity.pointerSha256}`);
  const previous = await db.get('pins', key);
  const bom = String.fromCharCode(0xfeff);

  for (const body of [current, previous, typeof previous === 'string' ? bom + previous : undefined]) {
    if (!nonEmptyString(body) || !await matchesGrammarText(body, identity.pointerSha256)) continue;
    const parsed = parseJson(body.startsWith(bom) ? body.slice(1) : body);
    if (parsed.ok && isObject(parsed.value) && parsed.value.language === lang && parsed.value.schema_version === 1 &&
        parsed.value.release_id === identity.releaseId) return { body, release: identity.releaseId };
  }
  return undefined;
}

export async function snapshotFor(lang: string, path: string): Promise<SnapshotRow | undefined> {
  const release = await selectServingRelease(lang);
  if (release === undefined) return undefined;

  const db = await offlineDb();
  return db.get('snapshots', [lang, release, path]);
}
