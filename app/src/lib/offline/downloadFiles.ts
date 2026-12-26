import type { FileComponent } from './offlineDb';
import type { ReleaseLists } from './releaseStore';

export interface RangeFilesInput {
  whole: boolean;
  lessonIds: readonly string[];
  lessons: readonly { id: string; subunit?: string }[];
  version: string | undefined;
  lists: ReleaseLists | undefined;
  isDocument?: (path: string) => boolean;
  includeAudio: boolean;
  audioRows?: readonly { url: string; lessons: readonly string[] }[];
}

export type RangeFilesResult =
  | { ok: true; fileKeys: Partial<Record<FileComponent, string[]>>; audioLessonIds: string[] }
  | { ok: false; reason: 'missing-data' };

function missing(): RangeFilesResult {
  return { ok: false, reason: 'missing-data' };
}

function addUnique(out: string[], seen: Set<string>, value: string): void {
  if (seen.has(value)) return;
  seen.add(value);
  out.push(value);
}

function uniqueStrings(values: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) addUnique(out, seen, value);
  return out;
}

function encodeLessonId(id: string): string | undefined {
  try {
    return encodeURIComponent(id);
  } catch {
    return undefined;
  }
}

function putComponent(
  fileKeys: Partial<Record<FileComponent, string[]>>,
  component: FileComponent,
  values: string[]
): void {
  if (values.length > 0) fileKeys[component] = values;
}

export function rangeFiles(input: RangeFilesInput): RangeFilesResult {
  const lessonList = input.lists?.lessons;
  if (lessonList === undefined || lessonList.length === 0) return missing();

  if (input.whole) {
    const fileKeys: Partial<Record<FileComponent, string[]>> = {};
    putComponent(fileKeys, 'lessons', uniqueStrings(lessonList));

    const search = input.lists?.search;
    if (search !== undefined) putComponent(fileKeys, 'search', uniqueStrings(search));

    const grammar = input.lists?.grammar;
    if (grammar !== undefined) putComponent(fileKeys, 'grammar', uniqueStrings(grammar));

    let audioLessonIds: string[] = [];
    if (input.includeAudio) {
      const rows = input.audioRows ?? [];
      if (rows.length > 0) {
        putComponent(fileKeys, 'audio', uniqueStrings(rows.map(row => row.url)));
        audioLessonIds = input.lessons.map(lesson => lesson.id);
      }
    }

    return { ok: true, fileKeys, audioLessonIds };
  }

  const lessonIds = input.lessonIds;
  const version = input.version;
  if (lessonIds.length === 0 || !version) return missing();

  const lessonsById = new Map<string, { id: string; subunit?: string }>();
  for (const lesson of input.lessons) {
    if (!lessonsById.has(lesson.id)) lessonsById.set(lesson.id, lesson);
  }

  const listedPaths = new Set(lessonList);
  const lessonFiles: string[] = [];
  const lessonSeen = new Set<string>();

  for (const path of lessonList) {
    if (!path.startsWith('chunks/')) addUnique(lessonFiles, lessonSeen, path);
  }

  for (const id of lessonIds) {
    const lesson = lessonsById.get(id);
    if (lesson === undefined) return missing();

    const subunit = lesson.subunit;
    if (subunit === undefined || subunit === '') return missing();

    const chunkPath = `chunks/${version}/${subunit}.json`;
    if (!listedPaths.has(chunkPath)) return missing();

    addUnique(lessonFiles, lessonSeen, chunkPath);
  }

  const isDocument = input.isDocument;
  if (isDocument !== undefined) {
    for (const id of lessonIds) {
      const encoded = encodeLessonId(id);
      if (encoded === undefined) continue;

      const sessionPath = `/session/${encoded}`;
      if (isDocument(sessionPath)) addUnique(lessonFiles, lessonSeen, sessionPath);

      const libraryPath = `/library/${encoded}`;
      if (isDocument(libraryPath)) addUnique(lessonFiles, lessonSeen, libraryPath);
    }
  }

  const fileKeys: Partial<Record<FileComponent, string[]>> = {};
  putComponent(fileKeys, 'lessons', lessonFiles);

  let audioLessonIds: string[] = [];
  if (input.includeAudio) {
    const rows = input.audioRows ?? [];
    if (rows.length > 0) {
      const wanted = new Set(lessonIds);
      const audioUrls: string[] = [];
      const audioSeen = new Set<string>();

      for (const row of rows) {
        if (row.lessons.some(id => wanted.has(id))) {
          addUnique(audioUrls, audioSeen, row.url);
        }
      }

      putComponent(fileKeys, 'audio', audioUrls);
      audioLessonIds = [...lessonIds];
    }
  }

  return { ok: true, fileKeys, audioLessonIds };
}
