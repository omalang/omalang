import { getRecord } from './componentRecords';
import { getTarget } from './downloadTargets';
import { offlineDb } from './offlineDb';
import type { ComponentRecord, DownloadTarget, FileComponent } from './offlineDb';
import type { DownloadRowInput } from './offlineDownloadRow';
import { pinKey } from './releaseStore';

export interface SavedPartsDeps {
  pin(lang: string, name: 'retained' | 'discovered'): Promise<string | undefined>;
  target(lang: string, release: string): Promise<DownloadTarget | undefined>;
  record(lang: string, release: string, component: string): Promise<ComponentRecord | undefined>;
}

export interface SavedPartsResult {
  parts: DownloadRowInput['parts'];
  droppedTitles: string[];
}

const PART_ORDER: readonly FileComponent[] = ['lessons', 'search', 'grammar', 'audio'];

async function readPin(lang: string, name: 'retained' | 'discovered'): Promise<string | undefined> {
  const db = await offlineDb();
  const value: unknown = await db.get('pins', pinKey(lang, name));
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

const DEFAULT_DEPS: SavedPartsDeps = {
  pin: readPin,
  target: getTarget,
  record: getRecord,
};

function empty(): SavedPartsResult {
  return { parts: [], droppedTitles: [] };
}

async function savedTarget(
  lang: string,
  deps: SavedPartsDeps,
): Promise<{ release: string; target: DownloadTarget } | undefined> {
  const retained = await deps.pin(lang, 'retained');
  if (retained) {
    const target = await deps.target(lang, retained);
    if (target) {
      return { release: retained, target };
    }
  }
  const discovered = await deps.pin(lang, 'discovered');
  if (discovered) {
    const target = await deps.target(lang, discovered);
    if (target) {
      return { release: discovered, target };
    }
  }
  return undefined;
}

/**
 * The saved target's parts for the Download row. Read-only; never throws.
 * Dropped-lesson titles come from the target, captured at materialization.
 */
export async function savedParts(
  lang: string,
  deps: Partial<SavedPartsDeps> = {},
): Promise<SavedPartsResult> {
  const resolved: SavedPartsDeps = { ...DEFAULT_DEPS, ...deps };
  try {
    const saved = await savedTarget(lang, resolved);
    if (!saved) {
      return empty();
    }
    const fileKeys = saved.target.fileKeys ?? {};
    const components = PART_ORDER.filter((component) => {
      const keys = fileKeys[component];
      return Array.isArray(keys) && keys.length > 0;
    });
    const parts = await Promise.all(
      components.map(async (component) => ({
        component,
        record: await resolved.record(lang, saved.release, component),
      })),
    );
    return { parts, droppedTitles: saved.target.droppedLessonTitles ?? [] };
  } catch {
    return empty();
  }
}
