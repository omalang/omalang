import { dropRow } from '../lib/offline/ledger';
import { offlineDb } from '../lib/offline/offlineDb';
import {
  NAV_CACHE,
  type DocumentRow,
  type DocumentStoreDeps,
  type NavCacheLike,
} from './navigationRoute';

export function createDocumentStoreDeps(opts: {
  caches: { open(name: string): Promise<unknown> };
  guard: DocumentStoreDeps['guard'];
}): DocumentStoreDeps {
  const navCache = async (): Promise<NavCacheLike> =>
    (await opts.caches.open(NAV_CACHE)) as NavCacheLike;

  const documentRows = async (): Promise<DocumentRow[]> => {
    const db = await offlineDb();
    const rows = await db.getAll('ledger');
    return rows
      .filter((row) => row.layer === 'document')
      .map((row) => ({ key: row.key, refs: row.refs, lastUsed: row.lastUsed }));
  };

  return {
    navCache,
    guard: opts.guard,
    documentRows,
    drop: dropRow,
  };
}
