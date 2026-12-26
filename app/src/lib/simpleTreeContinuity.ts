import { canonical } from "./alphaWire";
import type { ContentIndex } from "./content";
import type { PriorGuided } from "./simpleTreeInventory";

export interface WordMapping {
  schema_version: 2;
  language: string;
  from_version: string;
  to_version: string;
  lessons: [string, string][];
  words: [string, string, string, string][];
}

/** `guided`: the verified archive of an earlier course with grammar cards. */
export type VerifiedHistory = {
  index: ContentIndex;
  keys: Map<string, string>;
  fingerprints: Map<string, string>;
  retired: Set<string>;
  guided?: PriorGuided;
};

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid lesson successors");
}

export const all = (index: ContentIndex) => [...index.lessons, ...index.bonus ?? [], ...index.supplemental ?? []];

const links = new WeakMap<ContentIndex,Map<string,string>>();
export function bindSuccessors(index:ContentIndex, prior:ContentIndex|undefined, value:unknown, mapping:WordMapping, proved=false) {
  check(Array.isArray(value));
  const old = proved ? undefined : new Set(prior ? all(prior).map(row=>row.id) : []);
  const current = new Set(all(index).map(row=>row.id));
  const parents = new Map<string,number>();
  const entries = new Map<string,string[]>();
  for (const pair of value) {
    check(Array.isArray(pair) && pair.length===2 &&
      (proved ? typeof pair[0]==="string" && !entries.has(pair[0]) : old!.delete(pair[0])) &&
      Array.isArray(pair[1]) && pair[1].every((id:unknown)=>typeof id==="string" && current.has(id)) &&
      new Set(pair[1]).size===pair[1].length);
    entries.set(pair[0],pair[1]);
    for (const id of pair[1]) parents.set(id,(parents.get(id)??0)+1);
  }
  check((!old || old.size===0) && Array.isArray(mapping?.lessons));
  const pairs=[...entries].filter(([,ids])=>ids.length===1 && parents.get(ids[0])===1).map(([id,ids])=>[id,ids[0]]);
  check(canonical(mapping.lessons)===canonical(pairs));
  const redirects=new Map<string,string>();
  for (const [from,ids] of entries) if (!current.has(from) && ids.length) redirects.set(from,ids[0]);
  links.set(index,redirects);
}

export function lessonSuccessor(index:ContentIndex,id:string) {
  return links.get(index)?.get(id);
}
