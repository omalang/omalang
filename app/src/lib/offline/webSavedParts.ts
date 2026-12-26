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
  coverage: { release: string; scope: 'whole' | 'range'; lessonIds: readonly string[]; audioLessonIds: readonly string[] } | null;
  unknown: boolean;
}

export type SavedLessonCoverage = 'whole' | ReadonlySet<string> | null;

export function savedLessonCoverage(result: SavedPartsResult, version: string): SavedLessonCoverage {
  const { coverage } = result;
  const part = result.parts.find(p => p.component === 'lessons');
  if (result.unknown || !coverage || coverage.release !== version || part?.record?.state !== 'done') return null;
  if (coverage.scope === 'whole') return 'whole';
  return coverage.scope === 'range' && coverage.lessonIds?.length ? new Set(coverage.lessonIds) : null;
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
  record: async (lang, release, component) => {
    const record = await getRecord(lang, release, component);
    if (component === 'lessons' && record?.state === 'done') {
      const { companion } = await import('./alphaGuided');
      const guided = companion({});
      if (guided && !await guided.ready(lang, release)) return { ...record, state: 'incomplete' };
    }
    return record;
  },
};

function empty(): SavedPartsResult {
  return { parts: [], droppedTitles: [], coverage: null, unknown: false };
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
 * The saved target's parts for the Download row. Read-only; never throws. A failed read is unknown, never empty.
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
    const { scope, lessonIds, audioLessonIds, droppedLessonTitles } = saved.target;
    return { parts, droppedTitles: droppedLessonTitles ?? [], unknown: false,
      coverage: { release: saved.release, scope, lessonIds, audioLessonIds } };
  } catch {
    return { ...empty(), unknown: true };
  }
}
