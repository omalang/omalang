import { offlineDb } from './offlineDb';
import type {
  ComponentRecord,
  DownloadIntent,
  DownloadTarget,
  FileComponent,
  Reservation,
} from './offlineDb';

const SENTENCES_PREFIX = 'sentences:';

type ComponentKey = [string, string, string];

function componentKey(lang: string, key: string, component: string): ComponentKey {
  return [lang, key, component];
}

function readIntentComponents(value: unknown): FileComponent[] {
  if (value !== null && typeof value === 'object') {
    const components = (value as { components?: unknown }).components;
    if (Array.isArray(components)) {
      return components as FileComponent[];
    }
  }
  return [];
}

function isSentencesKey(key: string): boolean {
  return key.startsWith(SENTENCES_PREFIX);
}

function sentenceRoot(key: string): string {
  return key.slice(SENTENCES_PREFIX.length);
}

export function intentPinKey(lang: string): string {
  return `course:${lang}:intent`;
}

export async function getRecord(
  lang: string,
  key: string,
  component: string,
): Promise<ComponentRecord | undefined> {
  const db = await offlineDb();
  return db.get('components', componentKey(lang, key, component));
}

export async function putRecord(record: ComponentRecord): Promise<void> {
  const db = await offlineDb();
  await db.put('components', record);
}

export async function deleteRecord(lang: string, key: string, component: string): Promise<void> {
  const db = await offlineDb();
  await db.delete('components', componentKey(lang, key, component));
}

export async function listRecords(lang?: string): Promise<ComponentRecord[]> {
  const db = await offlineDb();
  const records = await db.getAll('components');
  return lang === undefined ? records : records.filter(record => record.lang === lang);
}

export async function intent(lang: string): Promise<FileComponent[]> {
  const db = await offlineDb();
  return readIntentComponents(await db.get('pins', intentPinKey(lang))).slice();
}

export async function addIntent(
  lang: string,
  component: FileComponent,
  now = Date.now(),
): Promise<FileComponent[]> {
  const db = await offlineDb();
  const tx = db.transaction('pins', 'readwrite');
  const store = tx.objectStore('pins');
  const key = intentPinKey(lang);
  const done = tx.done;
  void done.catch(() => undefined);

  try {
    const components = readIntentComponents(await store.get(key));
    if (components.includes(component)) {
      await done;
      return components.slice();
    }

    const next: DownloadIntent = {
      components: [...components, component],
      updatedAt: now,
    };
    await store.put(next, key);
    await done;
    return next.components.slice();
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

export async function removeIntent(
  lang: string,
  component: FileComponent,
  now = Date.now(),
): Promise<FileComponent[]> {
  const db = await offlineDb();
  const tx = db.transaction('pins', 'readwrite');
  const store = tx.objectStore('pins');
  const key = intentPinKey(lang);
  const done = tx.done;
  void done.catch(() => undefined);

  try {
    const components = readIntentComponents(await store.get(key));
    if (!components.includes(component)) {
      await done;
      return components.slice();
    }

    const nextComponents = components.filter(item => item !== component);
    const next: DownloadIntent = {
      components: nextComponents,
      updatedAt: now,
    };
    await store.put(next, key);
    await done;
    return nextComponents.slice();
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

export interface LangPins {
  retained?: string | null;
  staging?: string | null;
  discovered?: string | null;
  intent: readonly FileComponent[];
}

export interface ShellGenerations {
  active?: string | null;
  previous?: string | null;
  liveClients?: readonly string[];
}

export interface ProtectionSet {
  files: Set<string>;
  roots: Map<string, Set<string>>;
  shell: Set<string>;
  /** fileKey(lang, release, component) -> normalized keys saved by a partial download. */
  scoped: ReadonlyMap<string, ReadonlySet<string>>;
}

export function fileKey(lang: string, release: string, component: string): string {
  return `${lang}|${release}|${component}`;
}

const SCOPED_COMPONENTS: readonly FileComponent[] = ['lessons', 'search', 'grammar', 'audio'];
const NORMALIZE_BASE = 'https://polku.invalid';

/**
 * Normalizes a saved target key (or a ledger row key, passed as 'audio') to pathname + search.
 * Audio keys are clip URLs; other components are list paths under /content/<lang>/.
 */
export function scopedFileKey(lang: string, component: string, key: string): string {
  const path = component === 'audio' ? key : `/content/${lang}/${key}`;
  try {
    const resolved = new URL(path, NORMALIZE_BASE);
    return `${resolved.pathname}${resolved.search}`;
  } catch {
    return path;
  }
}

export function protectedRoots(
  lang: string,
  records: readonly ComponentRecord[],
  reservations: readonly Reservation[],
): Set<string> {
  const roots = new Set<string>();

  for (const record of records) {
    if (record.lang === lang && record.state === 'done' && isSentencesKey(record.key)) {
      roots.add(sentenceRoot(record.key));
    }
  }

  for (const reservation of reservations) {
    if (reservation.lang === lang && isSentencesKey(reservation.key)) {
      roots.add(sentenceRoot(reservation.key));
    }
  }

  return roots;
}

export function protectedSet(
  pins: ReadonlyMap<string, LangPins>,
  records: readonly ComponentRecord[],
  reservations: readonly Reservation[],
  generations: ShellGenerations,
  targets: readonly DownloadTarget[] = [],
): ProtectionSet {
  const fileRecords = new Map<string, ComponentRecord>();
  for (const record of records) {
    if (!isSentencesKey(record.key)) {
      fileRecords.set(fileKey(record.lang, record.key, record.component), record);
    }
  }

  const candidates = new Map<string, { lang: string; release: string; component: string }>();
  const addCandidate = (lang: string, release: string | null | undefined, component: string): void => {
    if (release === null || release === undefined) return;
    const key = fileKey(lang, release, component);
    if (!candidates.has(key)) {
      candidates.set(key, { lang, release, component });
    }
  };

  for (const [lang, p] of pins) {
    for (const component of p.intent) {
      addCandidate(lang, p.retained, component);
      addCandidate(lang, p.staging, component);
    }
  }

  for (const record of fileRecords.values()) {
    addCandidate(record.lang, record.key, record.component);
  }

  const files = new Set<string>();
  for (const [key, candidate] of candidates) {
    const rec = fileRecords.get(key);
    if (rec?.state === 'superseded') continue;

    const p = pins.get(candidate.lang);
    const inIntent = (p?.intent ?? []).some(component => component === candidate.component);
    if (!inIntent) continue;

    const retained = p?.retained;
    const staging = p?.staging;
    const retainedBranch = retained !== null && retained !== undefined && candidate.release === retained;
    const stagingBranch = staging !== null && staging !== undefined && candidate.release === staging;
    const initialDownloadBranch =
      rec?.purpose === 'download' && (retained === null || retained === undefined);

    if (retainedBranch || stagingBranch || initialDownloadBranch) {
      files.add(key);
    }
  }

  const sentenceLangs = new Set<string>();
  for (const record of records) {
    if (isSentencesKey(record.key)) sentenceLangs.add(record.lang);
  }
  for (const reservation of reservations) {
    if (isSentencesKey(reservation.key)) sentenceLangs.add(reservation.lang);
  }

  const roots = new Map<string, Set<string>>();
  for (const lang of sentenceLangs) {
    const langRoots = protectedRoots(lang, records, reservations);
    if (langRoots.size > 0) {
      roots.set(lang, langRoots);
    }
  }

  const shell = new Set<string>();
  for (const value of [generations.active, generations.previous]) {
    if (typeof value === 'string' && value.length > 0) {
      shell.add(value);
    }
  }
  for (const value of generations.liveClients ?? []) {
    if (typeof value === 'string' && value.length > 0) {
      shell.add(value);
    }
  }

  const scoped = new Map<string, Set<string>>();
  for (const target of targets) {
    const p = pins.get(target.lang);
    const retained = p?.retained;
    const staging = p?.staging;
    const noRetained = retained === null || retained === undefined;
    const releaseKept =
      (!noRetained && target.release === retained) ||
      (staging !== null && staging !== undefined && target.release === staging);
    const fullComponents = new Set<string>(p?.intent ?? []);

    for (const component of SCOPED_COMPONENTS) {
      const keys = target.fileKeys[component];
      if (!keys || keys.length === 0 || fullComponents.has(component)) continue;

      const key = fileKey(target.lang, target.release, component);
      const rec = fileRecords.get(key);
      if (rec?.state === 'superseded') continue;
      if (!(releaseKept || (noRetained && rec?.purpose === 'download'))) continue;

      let set = scoped.get(key);
      if (!set) {
        set = new Set<string>();
        scoped.set(key, set);
      }
      for (const item of keys) {
        set.add(scopedFileKey(target.lang, component, item));
      }
    }
  }

  return { files, roots, shell, scoped };
}
