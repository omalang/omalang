/**
 * Content sink for the pack loader (App P2): every member path of P1's
 * non-sentence forms (FORMAT §5/§6) is accepted, and goes where the offline
 * app keeps it today:
 * - versioned files the worker's content route serves (matchContent: index,
 *   map and role files, chunks, search, grammar releases) into CacheStorage
 *   `polku-content-<language>` at the request URL, each with its offline
 *   ledger row carrying this release's reference, added in one read-and-write
 *   transaction (no other release's reference is lost). A file counts as
 *   present only when both the entry and that reference exist; a present entry
 *   with the right bytes is reused and only its ledger row is repaired;
 * - mutable pointer files (matchPointer: manifest.json, pathways.v<n>.json,
 *   grammar/catalog.pointer.json) as snapshot rows of the release's course
 *   version, written last, after every other file of the pack and (r9) only
 *   once the pack is published; before the publish `admitsDeferred` answers
 *   release-frozen for a frozen release, writing nothing; a pointer file is
 *   held only while its row has exactly the pack's bytes (`holds`);
 * - any other member (a role file under another name, a release version the
 *   worker's routes do not match, map files such as beginner.v1.json): no
 *   offline store serves it today, so it is verified, counted as present and
 *   not stored (P4 owns any offline copy).
 */
import type { CapGuard } from '@/lib/offline/capGuard';
import { offlineDb, type LedgerRef, type LedgerRow } from '@/lib/offline/offlineDb';
import type { CachePort } from '@/lib/offline/ports';
import { putPackSnapshots } from '@/lib/offline/releaseStore';
import { componentOfPath, contentCacheName, matchContent } from '@/offline-sw/contentRoute';
import { matchPointer } from '@/offline-sw/pointerRoute';
import { isPackMemberPath } from './packFormat';
import { STORAGE_OPEN_TIMEOUT_MS, digestHex, openWithin, type PackSink } from './packLoader';

export interface ContentSinkDeps {
  /** The site origin the app fetches content from (web: location.origin). */
  readonly origin: string;
  readonly cache: CachePort;
  /** Admits the bytes to put; its estimate is refreshed after them (the ledger rows are written here). */
  readonly guard: Pick<CapGuard, 'admitWrite' | 'refreshEstimate'>;
  readonly openTimeoutMs?: number;
}

/** Characters a member path may not hold to be stored: they would change the URL the app requests. */
const URL_UNSAFE = /[?#%\s]/;

type OfflineDb = Awaited<ReturnType<typeof offlineDb>>;

/** Adds `wanted` to the ledger row of `key` in one transaction, keeping every other reference. */
async function addLedgerRef(db: OfflineDb, key: string, lang: string, bytes: number, wanted: LedgerRef): Promise<void> {
  const tx = db.transaction('ledger', 'readwrite');
  const done = tx.done;
  void done.catch(() => undefined);
  try {
    const row: LedgerRow | undefined = await tx.store.get(key);
    const refs = row?.refs ?? [];
    const has = refs.some((item) => item.key === wanted.key && item.component === wanted.component);
    await tx.store.put({ ...row, key, layer: 'content', lang, bytes, lastUsed: Date.now(), refs: has ? refs : [...refs, wanted] });
    await done;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already finished */ }
    await done.catch(() => undefined);
    throw error;
  }
}

export function contentPackSink(deps: ContentSinkDeps): PackSink {
  const pathname = (language: string, path: string) => `/content/${language}/${path}`;
  const isPointer = (language: string, path: string) => !URL_UNSAFE.test(path) && matchPointer(pathname(language, path)) !== undefined;
  const isCached = (language: string, path: string) => !URL_UNSAFE.test(path) && matchContent(pathname(language, path)) !== undefined;
  const url = (language: string, path: string) => new URL(pathname(language, path), deps.origin).href;
  const db = () => openWithin(() => offlineDb(), deps.openTimeoutMs ?? STORAGE_OPEN_TIMEOUT_MS);
  const ref = (release: { course_version: string }, path: string): LedgerRef => ({ key: release.course_version, component: componentOfPath(path) });

  return {
    accepts(_language, path) {
      return isPackMemberPath(path) && !path.startsWith('sentences/');
    },

    deferred(language, path) {
      return isPointer(language, path);
    },

    check(language, release, member) {
      if (!isPointer(language, member.path)) return true;
      try {
        const body = new TextDecoder('utf-8', { fatal: true }).decode(member.data);
        if (member.path !== 'manifest.json') return true;
        // The manifest names the release it belongs to (base pointerMatches rule).
        return (JSON.parse(body) as { version?: unknown }).version === release.course_version;
      } catch {
        return false;
      }
    },

    async present(language, release, paths) {
      const found = new Set<string>();
      const ledger = await db();
      for (const path of paths) {
        if (!isCached(language, path)) {
          if (!isPointer(language, path)) found.add(path);
          continue;
        }
        const key = url(language, path);
        if (!(await deps.cache.match(key, contentCacheName(language)))) continue;
        const wanted = ref(release, path);
        const row = await ledger.get('ledger', key);
        if (row?.refs.some((item) => item.key === wanted.key && item.component === wanted.component)) found.add(path);
      }
      return found;
    },

    async holds(language, release, members) {
      // A pointer file counts as served only when the snapshot row of this
      // course version holds exactly its bytes, whoever wrote the row.
      const found = new Set<string>();
      const snapshots = await db();
      const encoder = new TextEncoder();
      for (const member of members) {
        if (!isPointer(language, member.path)) continue;
        const row = await snapshots.get('snapshots', [language, release.course_version, member.path]);
        if (row && (await digestHex(encoder.encode(row.body))) === member.sha256) found.add(member.path);
      }
      return found;
    },

    async admitsDeferred(language, release, members) {
      // r9: asked before the publish; writes nothing. A frozen course version
      // keeps its rows unless they already hold these bodies (as putPackSnapshots).
      const pointers = members.filter((member) => isPointer(language, member.path));
      if (pointers.length === 0) return null;
      try {
        const rows = await (await db()).getAll('snapshots', IDBKeyRange.bound([language, release.course_version, ''], [language, release.course_version, '\uffff']));
        if (!rows.some((row) => row.frozen)) return null;
        const decoder = new TextDecoder('utf-8', { fatal: true });
        return pointers.every((member) => rows.some((row) => row.path === member.path && row.body === decoder.decode(member.data))) ? null : 'release-frozen';
      } catch {
        return 'storage-unavailable';
      }
    },

    async store(language, release, members) {
      try {
        const ledger = await db();
        const files = members.filter((member) => isCached(language, member.path));
        const pointers = members
          .filter((member) => isPointer(language, member.path))
          .map((member) => ({ path: member.path, body: new TextDecoder('utf-8', { fatal: true }).decode(member.data) }));
        // An entry already cached with the same bytes is reused; only its ledger row is written.
        const needsPut = new Set<string>();
        for (const member of files) {
          const hit = await deps.cache.match(url(language, member.path), contentCacheName(language));
          if (!hit || (await digestHex(new Uint8Array(await hit.arrayBuffer()))) !== member.sha256) needsPut.add(member.path);
        }
        const incoming = files.reduce((sum, member) => sum + (needsPut.has(member.path) ? member.data.byteLength : 0), 0);
        if (incoming > 0 && !(await deps.guard.admitWrite('content', incoming)).ok) return 'storage-refused';
        try {
          for (const member of files) {
            const key = url(language, member.path);
            if (needsPut.has(member.path)) {
              await deps.cache.put(contentCacheName(language), key, new Response(member.data as Uint8Array<ArrayBuffer>, {
                headers: { 'content-type': 'application/json' },
              }));
            }
            await addLedgerRef(ledger, key, language, member.data.byteLength, ref(release, member.path));
          }
        } finally {
          if (incoming > 0) await deps.guard.refreshEstimate().catch(() => undefined);
        }
        if (pointers.length > 0 && (await putPackSnapshots(language, release.course_version, pointers)) === 'conflict') {
          return 'release-frozen';
        }
        return null;
      } catch (error) {
        return error instanceof DOMException && error.name === 'QuotaExceededError' ? 'storage-refused' : 'storage-unavailable';
      }
    },
  };
}
