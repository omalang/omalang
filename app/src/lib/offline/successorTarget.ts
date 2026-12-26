import { offlineDb } from './offlineDb';
import type { DownloadTarget, FileComponent } from './offlineDb';
import { rangeFiles } from './downloadFiles';
import { getTarget } from './downloadTargets';
import {
  getReleaseFiles,
  pinKey,
  releaseLists,
  type Fetcher,
} from './releaseStore';

interface IndexLesson {
  id: string;
  subunit?: string;
}

interface AudioRow {
  url: string;
  lessons: string[];
}

const FILE_COMPONENTS: readonly FileComponent[] = ['lessons', 'search', 'grammar', 'audio'];

function missingData(): Error {
  return new Error('successor-target: missing-data');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function uniqueSorted(values: readonly string[]): string[] {
  return Array.from(new Set(values)).sort();
}

function sortedFileKeys(
  input: Partial<Record<FileComponent, readonly string[]>>,
): Partial<Record<FileComponent, string[]>> {
  const out: Partial<Record<FileComponent, string[]>> = {};
  for (const component of FILE_COMPONENTS) {
    const values = input[component];
    if (!values || values.length === 0) continue;
    out[component] = uniqueSorted(values);
  }
  return out;
}

function readIndex(value: unknown): { version: string; lessons: IndexLesson[] } {
  if (!isObject(value) || !nonEmptyString(value.version) || !Array.isArray(value.lessons)) {
    throw missingData();
  }

  const lessons: IndexLesson[] = [];
  const addEntries = (entries: unknown) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!isObject(entry) || !nonEmptyString(entry.id)) continue;
      const lesson: IndexLesson = { id: entry.id };
      if (nonEmptyString(entry.subunit)) lesson.subunit = entry.subunit;
      lessons.push(lesson);
    }
  };

  addEntries(value.lessons);
  addEntries(value.bonus);
  addEntries(value.supplemental);

  return { version: value.version, lessons };
}

function parseAudioRows(rawRows: unknown[]): AudioRow[] | undefined {
  const rows: AudioRow[] = [];
  for (const item of rawRows) {
    if (!isObject(item)) return undefined;
    if (!nonEmptyString(item.url)) return undefined;
    if (!Array.isArray(item.lessons)) return undefined;

    const lessons: string[] = [];
    for (const lesson of item.lessons) {
      if (typeof lesson !== 'string') return undefined;
      lessons.push(lesson);
    }
    rows.push({ url: item.url, lessons });
  }
  return rows;
}

export function readAudioRows(value: unknown): AudioRow[] | undefined {
  if (Array.isArray(value)) return parseAudioRows(value);
  if (isObject(value) && Array.isArray(value.files)) return parseAudioRows(value.files);
  return undefined;
}

export function hasAudioList(summary: unknown): boolean {
  if (!isObject(summary) || !isObject(summary.components)) return false;
  const audio = summary.components.audio;
  return isObject(audio) && nonEmptyString(audio.list);
}

/**
 * Best effort: titles of the dropped lessons, read from the retained release's
 * index, in `dropped` order. Untitled lessons are skipped. Never throws.
 */
async function droppedTitles(
  lang: string,
  retained: string,
  dropped: readonly string[],
  fetcher: Fetcher,
): Promise<string[]> {
  try {
    const lists = await releaseLists(lang, retained);
    const indexPath = lists?.lessons?.find(path => /^index\.[^/]+\.json$/.test(path));
    if (indexPath === undefined) return [];

    const response = await fetcher(indexPath);
    if (!response.ok) return [];
    const value: unknown = await response.json();
    if (!isObject(value)) return [];

    const titles = new Map<string, string>();
    const addEntries = (entries: unknown) => {
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        if (!isObject(entry) || !nonEmptyString(entry.id) || !nonEmptyString(entry.title)) continue;
        if (!titles.has(entry.id)) titles.set(entry.id, entry.title);
      }
    };
    addEntries(value.lessons);
    addEntries(value.bonus);
    addEntries(value.supplemental);

    const out: string[] = [];
    for (const id of dropped) {
      const title = titles.get(id);
      if (title !== undefined) out.push(title);
    }
    return out;
  } catch {
    return [];
  }
}

export async function materializeSuccessor(
  lang: string,
  release: string,
  fetcher: Fetcher,
): Promise<void> {
  const db = await offlineDb();
  const retainedValue = await db.get('pins', pinKey(lang, 'retained'));
  if (!nonEmptyString(retainedValue)) return;
  if (retainedValue === release) return;

  const saved = await getTarget(lang, retainedValue);
  if (saved === undefined) return;

  const lists = await releaseLists(lang, release);
  if (!lists || !lists.lessons) throw missingData();

  const indexPath = lists.lessons.find(path => /^index\.[^/]+\.json$/.test(path));
  if (indexPath === undefined) throw missingData();

  let index: { version: string; lessons: IndexLesson[] };
  try {
    const response = await fetcher(indexPath);
    if (!response.ok) throw missingData();
    index = readIndex(await response.json() as unknown);
  } catch {
    throw missingData();
  }

  const indexIds = new Set(index.lessons.map(lesson => lesson.id));
  const savedLessonIds = uniqueSorted(saved.lessonIds);
  const kept = savedLessonIds.filter(id => indexIds.has(id));
  const keptSet = new Set(kept);
  const dropped = savedLessonIds.filter(id => !indexIds.has(id));

  const lessonMapped = rangeFiles({
    whole: saved.scope === 'whole',
    lessonIds: kept,
    lessons: index.lessons,
    version: index.version,
    lists,
    includeAudio: false,
  });
  if (!lessonMapped.ok) throw missingData();

  const fileKeys = sortedFileKeys(lessonMapped.fileKeys);
  let audioLessonIds: string[] = [];

  const summary = await getReleaseFiles(lang, release, 'summary');
  if (hasAudioList(summary)) {
    const audioValue = await getReleaseFiles(lang, release, 'audio');
    const audioRows = readAudioRows(audioValue);
    if (audioRows === undefined) throw missingData();

    const keptAudioIds = uniqueSorted(saved.audioLessonIds).filter(id => keptSet.has(id));
    if (keptAudioIds.length > 0) {
      const audioMapped = rangeFiles({
        whole: false,
        lessonIds: keptAudioIds,
        lessons: index.lessons,
        version: index.version,
        lists,
        includeAudio: true,
        audioRows,
      });
      if (!audioMapped.ok) throw missingData();

      const audioKeys = audioMapped.fileKeys.audio;
      if (audioKeys && audioKeys.length > 0) fileKeys.audio = uniqueSorted(audioKeys);
    }

    audioLessonIds = keptAudioIds;
  }

  const target: DownloadTarget = {
    lang,
    release,
    version: 1,
    scope: saved.scope,
    lessonIds: kept,
    fileKeys,
    audioLessonIds,
    createdAt: saved.createdAt,
    updatedAt: Date.now(),
  };
  if (dropped.length > 0) {
    target.droppedLessonIds = dropped;
    const titles = await droppedTitles(lang, retainedValue, dropped, fetcher);
    if (titles.length > 0) target.droppedLessonTitles = titles;
  }

  await db.put('targets', target);
}
