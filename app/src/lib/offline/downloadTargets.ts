import {
  offlineDb,
  type DownloadTarget,
  type FileComponent,
} from './offlineDb';

const COMPONENTS: readonly FileComponent[] = ['lessons', 'search', 'grammar', 'audio'];
const FILE_COMPONENTS: readonly FileComponent[] = ['lessons', 'search', 'grammar'];

export interface DownloadPress {
  scope: 'whole' | 'range';
  lessonIds: readonly string[];
  fileKeys: Partial<Record<FileComponent, readonly string[]>>;
  includeAudio: boolean;
}

function uniqueSorted(values: readonly string[]): string[] {
  return Array.from(new Set(values)).sort();
}

function unionSorted(a: readonly string[] | undefined, b: readonly string[] | undefined): string[] {
  return uniqueSorted([...(a ?? []), ...(b ?? [])]);
}

export async function getTarget(lang: string, release: string): Promise<DownloadTarget | undefined> {
  const db = await offlineDb();
  const key: [string, string] = [lang, release];
  return db.get('targets', key);
}

export async function listTargets(lang: string): Promise<DownloadTarget[]> {
  const db = await offlineDb();
  return db.getAll('targets', IDBKeyRange.bound([lang, ''], [lang, '\uffff']));
}

export async function removeTarget(lang: string, release: string): Promise<void> {
  const db = await offlineDb();
  const key: [string, string] = [lang, release];
  await db.delete('targets', key);
}

export async function extendTarget(
  lang: string,
  release: string,
  press: DownloadPress,
  now = Date.now(),
): Promise<{ previous?: DownloadTarget; target: DownloadTarget; added: Partial<Record<FileComponent, string[]>> }> {
  const db = await offlineDb();
  const tx = db.transaction('targets', 'readwrite');
  const store = tx.objectStore('targets');
  const key: [string, string] = [lang, release];
  const previous = await store.get(key);

  const fileKeys: Partial<Record<FileComponent, string[]>> = {};
  const added: Partial<Record<FileComponent, string[]>> = {};

  for (const component of FILE_COMPONENTS) {
    const previousKeys = previous?.fileKeys[component] ?? [];
    const pressedKeys = press.fileKeys[component] ?? [];
    const union = unionSorted(previousKeys, pressedKeys);
    if (union.length > 0) fileKeys[component] = union;

    const previousSet = new Set(previousKeys);
    const newKeys = uniqueSorted(pressedKeys).filter(candidate => !previousSet.has(candidate));
    if (newKeys.length > 0) added[component] = newKeys;
  }

  const previousAudioKeys = previous?.fileKeys.audio ?? [];
  let audioKeys = previousAudioKeys.slice();
  let audioLessonIds = (previous?.audioLessonIds ?? []).slice();
  if (press.includeAudio) {
    audioKeys = unionSorted(previousAudioKeys, press.fileKeys.audio ?? []);
    audioLessonIds = unionSorted(previous?.audioLessonIds ?? [], press.lessonIds);

    const previousAudioSet = new Set(previousAudioKeys);
    const newAudioKeys = uniqueSorted(press.fileKeys.audio ?? []).filter(
      candidate => !previousAudioSet.has(candidate),
    );
    if (newAudioKeys.length > 0) added.audio = newAudioKeys;
  }
  if (audioKeys.length > 0) fileKeys.audio = audioKeys;

  const target: DownloadTarget = {
    lang,
    release,
    version: 1,
    scope: previous?.scope === 'whole' || press.scope === 'whole' ? 'whole' : 'range',
    lessonIds: unionSorted(previous?.lessonIds ?? [], press.lessonIds),
    fileKeys,
    audioLessonIds,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };

  await store.put(target);
  await tx.done;
  return { previous, target, added };
}

export function targetMembership(
  target: DownloadTarget | undefined,
  intent: readonly FileComponent[],
): Map<FileComponent, 'all' | ReadonlySet<string>> {
  const membership = new Map<FileComponent, 'all' | ReadonlySet<string>>();
  const intentSet = new Set(intent);

  for (const component of intent) {
    membership.set(component, 'all');
  }

  if (target) {
    for (const component of COMPONENTS) {
      if (intentSet.has(component)) continue;
      const keys = target.fileKeys[component];
      if (keys && keys.length > 0) {
        membership.set(component, new Set(keys));
      }
    }
  }

  return membership;
}

export function additionalBytes(
  target: DownloadTarget,
  file: {
    size(component: FileComponent, key: string): number;
    covered(component: FileComponent, key: string): boolean;
  },
): number {
  let total = 0;

  for (const component of COMPONENTS) {
    for (const key of target.fileKeys[component] ?? []) {
      if (file.covered(component, key)) continue;
      const size = file.size(component, key);
      if (Number.isFinite(size)) total += size;
    }
  }

  return total;
}

export function targetComplete(
  target: DownloadTarget,
  done: (component: FileComponent, key: string) => boolean,
): boolean {
  let hasKey = false;

  for (const component of COMPONENTS) {
    for (const key of target.fileKeys[component] ?? []) {
      hasKey = true;
      if (!done(component, key)) return false;
    }
  }

  return hasKey;
}
