import type { ChunkFile, ContentIndex, LessonMember, LessonMeta, MemberTriple } from "./content";
import { closed, hashText, hex } from "./alphaWire";

export interface Teaching {
  meaning: string;
  fingerprint: string;
  review_of: [string,number] | null;
}

export function opener(value: unknown): boolean {
  return !!value && typeof value==="object" &&
    (Object.hasOwn(value,"course_opener") || Object.values(value).some(opener));
}

export function teachingProblem(index: ContentIndex): string | undefined {
  if (index.library_tree?.schema_version === 3) {
    const faces = new Map<string,string>();
    for (const row of [...index.lessons, ...index.bonus ?? [], ...index.supplemental ?? []]) {
      if (Object.hasOwn(row,"teaching") || Object.hasOwn(row,"review_of") || opener(row) ||
          !Array.isArray(row.cards) || !row.m.length || row.cards.length !== row.m.length) return "invalid card vector";
      const seen = new Set<string>();
      for (const [i, card] of row.cards.entries()) {
        if (!card || !closed(card,"rid fingerprint") || !hex(card.fingerprint) ||
            typeof card.rid !== "string" || !/^[1-9][0-9]*$/.test(card.rid) ||
            card.rid !== row.m[i][0] || seen.has(card.rid)) return "invalid card identity";
        if (faces.has(card.rid) && faces.get(card.rid) !== card.fingerprint) return "conflicting static card";
        faces.set(card.rid,card.fingerprint);
        seen.add(card.rid);
      }
    }
    return;
  }
  const ordinary = new Map(index.lessons.map(row=>[row.id,row]));
  const owners = new Map<string, [string,number]>();
  const senses = new Map<string,Map<string,string>>();
  for (const row of [...index.lessons,...index.bonus??[],...index.supplemental??[]]) {
    if (opener(row)) return "retired course_opener";
    if (Object.hasOwn(row,"pedagogy") && (!row.pedagogy || typeof row.pedagogy!=="object" || Array.isArray(row.pedagogy))) return "invalid pedagogy";
    if (!ordinary.has(row.id)) {
      if (Object.hasOwn(row,"teaching")) return "teaching on extra shelf";
      continue;
    }
    if (!Array.isArray(row.teaching) || row.teaching.length!==row.m.length) return "missing teaching annotations";
    const seen = new Set<string>();
    for (const [i,t] of row.teaching.entries()) {
      if (!t || !closed(t,"meaning fingerprint review_of") || typeof t.meaning!=="string" ||
          !t.meaning.trim() || !hex(t.fingerprint)) return "invalid teaching identity";
      const [nid] = row.m[i];
      if (seen.has(nid)) return "duplicate realization";
      seen.add(nid);
      let meanings = senses.get(nid);
      if (!meanings) senses.set(nid,meanings=new Map());
      if ((meanings.has(t.meaning) && meanings.get(t.meaning)!==t.fingerprint) ||
        (!meanings.has(t.meaning) && [...meanings.values()].includes(t.fingerprint))) return "conflicting teaching fingerprint";
      meanings.set(t.meaning,t.fingerprint);
      if (meanings.size>2) return "unsupported sense";
      if (t.review_of===null) {
        if (owners.has(t.meaning)) return "multiple teaching owners";
        owners.set(t.meaning,[row.id,i]);
      }
    }
  }
  for (const row of index.lessons) for (const {meaning,review_of:ref} of row.teaching!) {
    if (ref===null) continue;
    const owner=owners.get(meaning);
    if (!owner || !Array.isArray(ref) || ref.length!==2 || ref[0]===row.id ||
      owner[0]!==ref[0] || owner[1]!==ref[1]) return "invalid direct review owner";
  }
}

type Slot = {row:LessonMeta; i:number};
const keys = new WeakMap<ContentIndex,Map<MemberTriple,string>>();
const aliases=new WeakMap<ContentIndex,ReadonlyMap<string,string>>();
/** Tree-3 courses in which each word's key is its own number: every release proves it. */
const ownKeys=new WeakSet<ContentIndex>();
const legacyWordKeys=new WeakMap<ContentIndex,ReadonlyMap<string,string>>();
export function bindLegacyWordKeys(index:ContentIndex,keys:ReadonlyMap<string,string>) {
  if (index.library_tree?.schema_version === 3) throw Error("Wrong history context");
  legacyWordKeys.set(index,new Map(keys));
}
/** Only for a course whose files are the released ones and whose predecessor, if any, is tree 3 too. */
export function useOwnKeys(index:ContentIndex) {
  if (index.library_tree?.schema_version !== 3) throw Error("Wrong history context");
  aliases.delete(index);
  ownKeys.add(index);
}
export const usesOwnKeys=(index:ContentIndex)=>ownKeys.has(index);
export function mappedTeachingKeys(index:ContentIndex,transfers:ReadonlyMap<string,string>) {
  if (index.library_tree?.schema_version === 3) {
    const words = new Set([...index.lessons,...index.bonus??[],...index.supplemental??[]].flatMap(row=>row.m.map(t=>t[0])));
    if (words.size !== transfers.size || new Set(transfers.values()).size !== words.size ||
        [...words].some(rid => !transfers.get(rid)?.trim())) throw Error("Incomplete scheduling history");
    ownKeys.delete(index);
    aliases.set(index,new Map(transfers));
    return;
  }
  aliases.set(index,transfers);
  keys.delete(index);
  const owners=new Set<string>();
  for (const row of index.lessons) for(const triple of ownedTriples(row)){
    const key=teachingKey(index,triple);
    if(owners.has(key))throw Error('Ambiguous scheduling identity');
    owners.add(key);
  }
}
function teachingKeys(index:ContentIndex) {
  const cached=keys.get(index);
  if (cached) return cached;
  const byMeaning=new Map<string,Slot>();
  const senses=new Map<string,Set<string>>();
  for (const row of index.lessons) row.teaching?.forEach((t,i)=>{
    const nid=row.m[i][0];
    if (!senses.has(nid)) senses.set(nid,new Set());
    senses.get(nid)!.add(t.meaning);
    if (!t.review_of) byMeaning.set(t.meaning,{row,i});
  });
  const result=new Map<MemberTriple,string>();
  for (const row of index.lessons) row.teaching?.forEach((t,i)=>{
    const owner=byMeaning.get(t.meaning)!;
    const nid=owner.row.m[owner.i][0];
    result.set(row.m[i],aliases.get(index)?.get(t.meaning) ?? (senses.get(nid)!.size===1 ? nid : senseKey(index.language,t.meaning)));
  });
  keys.set(index,result);
  return result;
}

export const senseKey = (language:string,meaning:string)=>"sense:"+language+":"+encodeURIComponent(meaning);
export function teachingKey(index:ContentIndex,triple:MemberTriple) {
  if (index.library_tree?.schema_version === 3) {
    const key = ownKeys.has(index) ? triple[0] : aliases.get(index)?.get(triple[0]);
    if (!key) throw Error("Missing verified word key");
    return key;
  }
  const override = legacyWordKeys.get(index)?.get(triple[0]);
  if (override !== undefined) return override;
  return index.library_tree ? teachingKeys(index).get(triple) ?? triple[0] : triple[0];
}
export function ownedTriples(meta:LessonMeta) {
  return meta.teaching ? meta.m.filter((_,i)=>meta.teaching![i].review_of===null) : meta.m;
}

// Chunk objects always retain wire IDs. Only the player's copy receives the
// scheduling identity, so answer, Undo and saved terms use the same key.
export function playerMember(index:ContentIndex,row:LessonMeta,m:LessonMember):LessonMember {
  if (index.library_tree?.schema_version === 3) {
    const matches = row.m.filter(t=>t[0]===m.nid);
    const slot = matches.length === 1 ? matches[0] : undefined;
    if (!slot || m.nid!==m.realization_id) throw Error("Word identity mismatch");
    return {...m,nid:teachingKey(index,slot)};
  }
  if (!row.teaching) return m;
  const i=row.m.findIndex(([id])=>id===m.nid);
  if (i<0 || row.teaching[i].meaning!==m.notion_id) throw Error("Teaching identity mismatch");
  return {...m,nid:teachingKey(index,row.m[i])};
}

export function checkTeachingChunk(index:ContentIndex, chunk:ChunkFile, subunit:string,
  fingerprint:(m:LessonMember)=>string, compact:(m:LessonMember)=>string) {
  if (!index.library_tree) return;
  const rows=[...index.lessons,...index.bonus??[],...index.supplemental??[]].filter(row=>row.subunit===subunit);
  if (chunk.version!==index.version || Object.keys(chunk.lessons).length!==rows.length) throw Error("Teaching chunk mismatch");
  for (const row of rows) {
    const members=chunk.lessons[row.id];
    if (!members || members.length!==row.m.length) throw Error("Teaching membership mismatch");
    if (index.library_tree.schema_version === 3) {
      if (!row.cards || row.cards.length !== members.length) throw Error("Missing card annotations");
      row.cards.forEach((card,i)=>{
        const m = members[i];
        if (!m || Object.hasOwn(m,"teaching") || Object.hasOwn(m,"review_of") ||
            m.nid !== card.rid || m.realization_id !== card.rid || row.m[i][0] !== card.rid ||
            hashText(fingerprint(m)) !== card.fingerprint || compact(m) !== row.m[i][2]) throw Error("Static card mismatch");
      });
      continue;
    }
    row.teaching?.forEach((t,i)=>{
      const m=members[i];
      const [nid,,hash]=row.m[i];
      if (m.nid!==nid || m.realization_id!==nid || m.notion_id!==t.meaning ||
        hashText(fingerprint(m))!==t.fingerprint || (typeof hash==="string" && compact(m)!==hash)) {
        throw Error("Teaching card mismatch");
      }
    });
  }
}

/**
 * A lesson file of a course whose words have their own keys (useOwnKeys). Its bytes are the released ones and the release
 * has checked its cards, so only its fit to the index is checked: the same lessons, with the same words in the same order.
 */
export function checkReleasedChunk(index:ContentIndex, chunk:ChunkFile, subunit:string) {
  const rows=[...index.lessons,...index.bonus??[],...index.supplemental??[]].filter(row=>row.subunit===subunit);
  const lessons:unknown=chunk.lessons;
  if (chunk.version!==index.version || !lessons || typeof lessons!=="object" || Array.isArray(lessons) ||
      Object.keys(lessons).length!==rows.length) throw Error("Teaching chunk mismatch");
  for (const row of rows) {
    const members:unknown=Object.hasOwn(lessons,row.id) ? chunk.lessons[row.id] : undefined;
    if (!Array.isArray(members) || members.length!==row.m.length) throw Error("Teaching membership mismatch");
    if (row.m.some(([rid],i)=>members[i]?.nid!==rid || members[i].realization_id!==rid)) throw Error("Static card mismatch");
  }
}

/** Check actual lesson rows before visibility filtering or adding practice suggestions. */
export function verifySimpleMembers(row: LessonMeta | undefined, members: readonly LessonMember[]) {
  if (!row || row.m.length !== members.length || !members.length ||
      new Set(row.m.map(t=>t[0])).size !== members.length ||
      members.some((m,i)=>m.nid!==row.m[i][0] || m.realization_id!==m.nid))
    throw Error("Missing or ambiguous lesson member");
}
