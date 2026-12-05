import type { CacheStorageLike } from './shellCache';
import type { ShellClientRow } from '../lib/offline/offlineDb';

export const LEGACY_INDEX_CACHE = 'polku-sentence-index';
export const LEGACY_INDEX_PATH = '/__polku_sentence_shell_active';

const LEGACY_SHELL_RE = /^polku-sentence-shell-(v1|[0-9a-z]+-[0-9a-z]+)$/;

export function isLegacyShellName(name: string): boolean {
  return LEGACY_SHELL_RE.test(name);
}

export function legacyCachesDeletable(input: {
  allIds: readonly string[];
  controlledIds: readonly string[];
  windowIds: readonly string[];
  helloBuilds: ReadonlyMap<string, string>;
  knownBuilds: ReadonlySet<string>;
  legacyRegistered: boolean;
}): boolean {
  if (input.legacyRegistered !== false) return false;

  const controlled = new Set(input.controlledIds);
  for (const id of input.allIds) {
    if (!controlled.has(id)) return false;
  }

  for (const id of input.windowIds) {
    const buildId = input.helloBuilds.get(id);
    if (typeof buildId !== 'string' || !input.knownBuilds.has(buildId)) {
      return false;
    }
  }

  return true;
}

export async function legacyCachesPresent(caches: CacheStorageLike): Promise<boolean> {
  const names = await caches.keys();
  return names.some((name) => name === LEGACY_INDEX_CACHE || isLegacyShellName(name));
}

export async function deleteLegacyCaches(
  caches: CacheStorageLike,
  origin: string,
): Promise<string[]> {
  let keys: readonly string[];
  try {
    keys = await caches.keys();
  } catch {
    return [];
  }

  const present = new Set(keys);
  const targets = new Set<string>();

  if (present.has(LEGACY_INDEX_CACHE)) {
    targets.add(LEGACY_INDEX_CACHE);

    try {
      const index = await caches.open(LEGACY_INDEX_CACHE);
      const marker = await index.match(new URL(LEGACY_INDEX_PATH, origin).href);
      if (marker) {
        const name = await marker.text();
        if (isLegacyShellName(name)) targets.add(name);
      }
    } catch {
      // A bad index entry must not stop cache deletion.
    }
  }

  for (const name of keys) {
    if (isLegacyShellName(name)) targets.add(name);
  }

  const deleted: string[] = [];
  for (const name of targets) {
    try {
      if (await caches.delete(name)) deleted.push(name);
    } catch {
      // One failed delete must not stop the others.
    }
  }

  return deleted;
}

export async function matchLegacyAsset(
  caches: CacheStorageLike,
  url: string,
): Promise<Response | undefined> {
  try {
    const names = await caches.keys();
    for (const name of names) {
      if (!isLegacyShellName(name)) continue;

      try {
        const cache = await caches.open(name);
        const match = await cache.match(url);
        if (match) return match;
      } catch {
        // Try the next legacy cache.
      }
    }
  } catch {
    return undefined;
  }

  return undefined;
}

export interface LegacyDeps {
  caches: CacheStorageLike;
  origin: string;
  rows(): Promise<ShellClientRow[]>;
  allIds(): Promise<string[]>;
  controlledIds(): Promise<string[]>;
  windowIds(): Promise<string[]>;
  knownBuilds(): Promise<ReadonlySet<string>>;
}

export function latestRow(rows: readonly ShellClientRow[]): ShellClientRow | undefined {
  let latest: ShellClientRow | undefined;
  let latestSeen = -Infinity;

  for (const row of rows) {
    const seen = typeof row.seenAt === 'number' && Number.isFinite(row.seenAt)
      ? row.seenAt
      : 0;

    if (latest === undefined || seen > latestSeen) {
      latest = row;
      latestSeen = seen;
    }
  }

  return latest;
}

export async function legacyCleanup(deps: LegacyDeps): Promise<string[]> {
  try {
    const rows = await deps.rows();
    const latest = latestRow(rows);
    if (!latest) return [];

    const legacyRegistered = latest.legacyClozeRegistered !== false;
    const helloBuilds = new Map<string, string>();

    for (const row of rows) {
      if (typeof row.clientId === 'string' && typeof row.buildId === 'string') {
        helloBuilds.set(row.clientId, row.buildId);
      }
    }

    const [allIds, controlledIds, windowIds, knownBuilds] = await Promise.all([
      deps.allIds(),
      deps.controlledIds(),
      deps.windowIds(),
      deps.knownBuilds(),
    ]);

    if (!legacyCachesDeletable({
      allIds,
      controlledIds,
      windowIds,
      helloBuilds,
      knownBuilds,
      legacyRegistered,
    })) {
      return [];
    }

    return await deleteLegacyCaches(deps.caches, deps.origin);
  } catch {
    return [];
  }
}
