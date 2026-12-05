/**
 * Sentence sink for the pack loader (App P2): `sentences/objects/<h>.json`
 * members go into IndexedDB `objects` under key `<h>` (gzip, as saveObject
 * stores them), one pack file per transaction. `sentences/manifest.json` is
 * checked against the release's `sentence_root` and never stored (it counts
 * as present): P3 takes the root from the installed release. Without
 * DecompressionStream nothing counts as present and nothing is stored: the
 * install answers storage-unavailable. No offline-store import, so the
 * sentence worker can bundle it. The pack is published only while every
 * object is in `objects`, read in the publishing transaction (`atPublish`).
 */
import { MAX_SENTENCE_OBJECT_BYTES, hasObjects, saveObjects } from '@/lib/sentenceStorageDb';
import type { PackSink } from './packLoader';

const OBJECT = /^sentences\/objects\/([0-9a-f]{64})\.json$/;
const MANIFEST = 'sentences/manifest.json';

function objectHash(path: string): string | undefined {
  return OBJECT.exec(path)?.[1];
}

export const sentencePackSink: PackSink = {
  accepts(_language, path) {
    return path === MANIFEST || objectHash(path) !== undefined;
  },

  check(language, release, member) {
    if (member.path === MANIFEST) {
      try {
        const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(member.data)) as { language?: unknown; root?: unknown };
        return release.sentence_root !== null && value.language === language && value.root === release.sentence_root;
      } catch {
        return false;
      }
    }
    // The loader has checked that the name is the member's SHA-256 (FORMAT §2).
    return member.data.byteLength <= MAX_SENTENCE_OBJECT_BYTES;
  },

  async present(_language, _release, paths) {
    // A stored object counts only when it can be read back (readObject needs
    // gunzip); otherwise the install answers storage-unavailable (P3's fallback).
    if (typeof DecompressionStream === 'undefined') throw new Error('gzip codec unavailable');
    const found = await hasObjects(paths.flatMap((path) => objectHash(path) ?? []));
    return new Set(paths.filter((path) => path === MANIFEST || found.has(objectHash(path) ?? '')));
  },

  atPublish: {
    store: 'objects',
    async held(objects, _language, paths) {
      // The manifest is never stored and counts as held (as in present).
      const found = new Set<string>();
      for (const path of paths) {
        const hash = objectHash(path);
        if (hash === undefined || (await objects.getKey(hash)) !== undefined) found.add(path);
      }
      return found;
    },
  },

  async store(_language, _release, members) {
    const objects = members.flatMap((member) => {
      const hash = objectHash(member.path);
      return hash === undefined ? [] : [{ hash, bytes: member.data }];
    });
    try {
      const result = await saveObjects(objects);
      return result === 'stored' ? null : result === 'unsupported' ? 'storage-unavailable' : 'storage-refused';
    } catch {
      return 'storage-refused';
    }
  },
};
