/**
 * The full proof of a course's words: the key history, the fingerprints and the transfer. Every release runs it before the
 * upload. In the app only a course after a tree-2 predecessor needs it, so nothing there may import this file statically.
 */
import { rememberCourse } from "./alphaContinuity";
import { canonical, closed, hashText, hex } from "./alphaWire";
import type { ContentIndex } from "./content";
import { all, type VerifiedHistory, type WordMapping } from "./simpleTreeContinuity";
import { bindLegacyWordKeys, mappedTeachingKeys, teachingProblem } from "./teaching";

type History = {
  language: string;
  version: string;
  index_sha256: string;
  active: [string, string, string][];
  retired: string[];
};

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid simple-tree word history");
}

const keyHash = (language: string, key: string) => hashText(canonical([language, key]));

export function wordFingerprint(slots: Iterable<string>) {
  const unique = [...new Set(slots)].sort();
  check(unique.length && unique.every(hex));
  return hashText(canonical(unique));
}

export function loadKeyHistory(index: ContentIndex, indexHash: string, raw: unknown, legacyRaw?: unknown) {
  const history = raw as History;
  const schema = index.library_tree?.schema_version;
  check((schema === 2 || schema === 3) && !teachingProblem(index));
  check(history && closed(history, "language version index_sha256 active retired") &&
    history.language === index.language && history.version === index.version &&
    hex(indexHash) && history.index_sha256 === indexHash &&
    Array.isArray(history.active) && Array.isArray(history.retired));
  const retired = new Set(history.retired);
  check(history.retired.every(hex) && canonical([...retired].sort()) === canonical(history.retired));
  const slots = new Map<string, Set<string>>();
  const addSlot = (rid: string, fp: string) => {
    const values = slots.get(rid) ?? new Set<string>();
    values.add(fp);
    slots.set(rid, values);
  };
  if (schema === 3) {
    check(legacyRaw === undefined);
    for (const row of all(index)) for (const card of row.cards!) addSlot(card.rid, card.fingerprint);
  } else {
    const extra = new Map<string, [string, number, string]>();
    for (const row of index.lessons) {
      check(Array.isArray(row.teaching) && row.teaching.length === row.m.length);
      for (const [i, triple] of row.m.entries()) {
        const fp = row.teaching[i]?.fingerprint;
        check(hex(fp));
        addSlot(String(triple[0]), fp!);
      }
    }
    for (const shelf of ["bonus", "supplemental"] as const) {
      for (const row of (index[shelf] ?? [])) {
        check(!("teaching" in row));
        for (const [i, triple] of row.m.entries()) {
          check(Array.isArray(triple) && /^[1-9][0-9]*$/.test(String(triple[0])));
          const key = row.id + "\u0000" + i;
          check(!extra.has(key));
          extra.set(key, [row.id, i, String(triple[0])]);
        }
      }
    }
    if (extra.size === 0) {
      check(legacyRaw === undefined);
    } else {
      const legacy = legacyRaw as {language:string;version:string;index_sha256:string;slots:unknown};
      check(legacy && closed(legacy, "language version index_sha256 slots") &&
        legacy.language === index.language && legacy.version === index.version &&
        legacy.index_sha256 === indexHash && Array.isArray(legacy.slots));
      const seen = new Map<string, string>();
      let last = "";
      for (const entry of legacy.slots) {
        check(Array.isArray(entry) && entry.length === 4);
        const [lid, slot, rid, fp] = entry;
        check(typeof lid === "string" && Number.isSafeInteger(slot) && slot >= 0 &&
          typeof rid === "string" && /^[1-9][0-9]*$/.test(rid) && hex(fp));
        const encoded = canonical(entry);
        check(encoded > last);
        last = encoded;
        const key = lid + "\u0000" + slot;
        const expected = extra.get(key);
        check(expected && expected[2] === rid && !seen.has(key));
        seen.set(key, fp);
      }
      check(seen.size === extra.size);
      for (const [lid, i, rid] of extra.values()) {
        const fp = seen.get(lid + "\u0000" + i);
        check(fp !== undefined);
        addSlot(rid, fp!);
      }
    }
  }
  const keys = new Map<string, string>();
  const fingerprints = new Map<string, string>();
  let last = "";
  for (const row of history.active) {
    check(Array.isArray(row) && row.length === 3 && canonical(row) > last);
    last = canonical(row);
    const [rid, fp, key] = row;
    const values = slots.get(rid);
    check(values && !keys.has(rid) && fp === wordFingerprint(values) &&
      typeof key === "string" && key.trim() && !retired.has(keyHash(index.language, key)));
    keys.set(rid, key);
    fingerprints.set(rid, fp);
  }
  check(keys.size === slots.size && new Set(keys.values()).size === keys.size);
  return { index, keys, fingerprints, retired };
}

export function validateWordTransition(current: VerifiedHistory, raw: unknown, prior?: VerifiedHistory): WordMapping {
  const { index, keys, fingerprints, retired } = current;
  const map = raw as WordMapping;
  check(map && closed(map, "schema_version language from_version to_version lessons words") &&
    map.schema_version === 2 && map.language === index.language && map.to_version === index.version &&
    map.from_version === (prior?.index.version ?? "first-delivery") && map.from_version !== index.version &&
    Array.isArray(map.lessons) && Array.isArray(map.words));
  if (prior?.index.library_tree?.schema_version===3 && prior.index.lessons.some(l=>l.required_patterns?.length) &&
      prior.guided?.index!==prior.index)
    throw Error("Prior tree-3 Patterns require protected transition support");
  if (prior) check(prior.index.language === index.language && map.from_version !== "first-delivery");
  const oldLessons = new Set(prior && all(prior.index).map(l => l.id));
  const newLessons = new Set(all(index).map(l => l.id));
  for (const pair of map.lessons) {
    check(Array.isArray(pair) && pair.length === 2 && oldLessons.delete(pair[0]) && newLessons.delete(pair[1]));
  }
  // From tree 3 the same realization ID is the same word, whatever changed on its card.
  const tree3 = prior?.index.library_tree?.schema_version === 3;
  const sources = new Set<string>(), targets = new Set<string>();
  for (const row of map.words) {
    check(prior && Array.isArray(row) && row.length === 4);
    const [old, rid, before, after] = row;
    check(!sources.has(old) && !targets.has(rid) && hex(before) && hex(after) &&
      (before === after || (tree3 && old === rid)) &&
      prior.fingerprints.get(old) === before && fingerprints.get(rid) === after &&
      keys.get(rid) === prior.keys.get(old));
    sources.add(old);
    targets.add(rid);
  }
  const used = new Set(prior?.keys.values());
  const expected = new Set(prior?.retired);
  for (const [rid, key] of prior?.keys ?? []) {
    if (!sources.has(rid)) expected.add(keyHash(index.language, key));
  }
  for (const [rid, key] of keys) {
    if (targets.has(rid)) continue;
    check(key === rid && !used.has(key) && !prior?.keys.has(rid));
    // A word that comes back takes its own ID as key again.
    if (tree3) expected.delete(keyHash(index.language, key));
  }
  check(expected.size === retired.size && [...expected].every(h => retired.has(h)));
  if (prior) {
    if (prior.index.library_tree?.schema_version === 3) mappedTeachingKeys(prior.index, prior.keys);
    else bindLegacyWordKeys(prior.index, prior.keys);
  }
  mappedTeachingKeys(index, keys);
  return map;
}

export function bindWordMapping(index:ContentIndex, mapping:unknown,
  current:VerifiedHistory, prior?:VerifiedHistory, earlier:readonly string[]=[]) {
  if (current.index !== index) throw Error("Wrong history context");
  const verified = validateWordTransition(current,mapping,prior);
  rememberCourse(index,verified,prior,earlier);
}
