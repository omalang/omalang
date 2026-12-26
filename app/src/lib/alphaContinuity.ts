import type { ContentIndex } from "./content";
import { closed } from "./alphaWire";
import { mappedTeachingKeys,teachingKey } from './teaching';
import { openDB } from "idb";

export interface ProgressMapping {
  schema_version:1;
  language:string;
  from_version:string;
  to_version:string;
  lessons:[string,string][];
  senses:[string,string,string,string][];
}

import type { VerifiedHistory, WordMapping } from "./simpleTreeContinuity";

const checked = new WeakMap<ContentIndex,ProgressMapping | WordMapping>();
/** Remember a course and what a learner's records are compared with. Its files are checked before. */
export function rememberCourse(index:ContentIndex, mapping:WordMapping,
  prior?:Prior | (()=>Promise<Prior>), earlier:readonly string[]=[]) {
  checked.set(index,mapping);
  earlierVersions.set(index,earlier);
  priorReads.delete(index);
  if (prior) predecessors.set(index,prior);
}
export function bindMapping(index:ContentIndex, value:unknown) {
  if (index.library_tree?.schema_version === 3) throw Error("Word mapping required");
  const map=value as ProgressMapping;
  if (!map || !closed(map,"schema_version language from_version to_version lessons senses") ||
      map.schema_version!==1 || map.language!==index.language || map.to_version!==index.version ||
      typeof map.from_version!=="string" || !/^[a-zA-Z0-9-]+$/.test(map.from_version) ||
      map.from_version===map.to_version || !Array.isArray(map.lessons) || !Array.isArray(map.senses)) throw Error("Invalid progress mapping");
  const rows=new Map([...index.lessons,...index.bonus??[],...index.supplemental??[]].map(row=>[row.id,row]));
  for (const [width,pairs] of [[2,map.lessons],[4,map.senses]] as const) {
    const before=new Set<string>(), after=new Set<string>();
    for(const pair of pairs) {
      if(!Array.isArray(pair) || pair.length!==width || pair.some(s=>typeof s!=="string" || !s.trim())) throw Error("Invalid progress key");
      const source=JSON.stringify(pair.slice(0,width/2)), target=JSON.stringify(pair.slice(width/2));
      const row=rows.get(pair[width/2]);
      if(before.has(source) || after.has(target) || !row ||
         (width===4 && !row.teaching?.some(t=>t.meaning===pair[3] && !t.review_of))) throw Error("Ambiguous progress transfer");
      before.add(source);
      after.add(target);
    }
  }
  checked.set(index,map);
  return map;
}

/** `floor`: the count of a learner who skipped a version. The live count stays at it until their events catch up. */
export type Transition = {credit:number;baseline:string[];transferred:string[];floor?:number};
export function cutover(old:Set<string>,current:Set<string>,map:ProgressMapping | WordMapping,credit=old.size):Transition {
  const mapped=map.lessons.filter(([from])=>old.has(from)).map(([,to])=>to);
  // Expanded lessons retain their old credit. Only a completed target can reopen.
  const transferred=mapped.filter(to=>current.has(to));
  return {credit,baseline:[...new Set([...current,...mapped])],transferred};
}
export function liveCredit(transition:Transition,completed:Set<string>) {
  const earned=earnedCredit(transition,completed);
  return transition.floor===undefined ? earned : Math.max(earned,transition.floor);
}
function earnedCredit(transition:Transition,completed:Set<string>) {
  const baseline=new Set(transition.baseline);
  return transition.credit + [...completed].filter(id=>!baseline.has(id)).length -
    transition.transferred.filter(id=>!completed.has(id)).length;
}

/** The next version after the one that `previous` belongs to. `prior` is what the learner completed in that one. */
function nextCutover(previous:Transition|undefined,prior:Set<string>,completed:Set<string>,map:WordMapping):Transition {
  const next=cutover(prior,completed,map,previous ? earnedCredit(previous,prior) : prior.size);
  if (!previous) return next;
  // A lesson that was credited once and is open again stays credited: finishing it later adds nothing.
  const transferred=new Set(previous.transferred);
  const open=new Set(previous.baseline.filter(id=>!transferred.has(id) && !prior.has(id)));
  const baseline=[...new Set([...next.baseline,...map.lessons.filter(([from])=>open.has(from)).map(([,to])=>to)])];
  const {floor}=previous;
  return {...next,baseline,...(floor!==undefined && floor>next.credit && {floor})};
}

type Prior = Pick<VerifiedHistory,"index"|"guided">;
const predecessors=new WeakMap<ContentIndex,Prior | (()=>Promise<Prior>)>();
const priorReads=new WeakMap<ContentIndex,Promise<Prior>>();
/** The versions before the predecessor, from the course's own row: a learner may have skipped some. */
const earlierVersions=new WeakMap<ContentIndex,readonly string[]>();
/** The predecessor's history, read once when asked for; a failed read is not kept. */
function priorOf(index:ContentIndex):Promise<Prior|undefined> {
  const entry=predecessors.get(index);
  if (!entry) return Promise.resolve(undefined);
  if (typeof entry!=="function") return Promise.resolve(entry);
  const kept=priorReads.get(index);
  if (kept) return kept;
  let read:Promise<Prior>;
  read=Promise.resolve().then(entry).catch(error=>{
    if (priorReads.get(index)===read) priorReads.delete(index);
    throw error;
  });
  priorReads.set(index,read);
  return read;
}
export function validateTransition(index:ContentIndex,prior:ContentIndex) {
  const map=checked.get(index);
  if(!map || map.schema_version!==1 || prior.language!==index.language || prior.version!==map.from_version)
    throw Error('Wrong predecessor');
  const old=new Map([...prior.lessons,...prior.bonus??[],...prior.supplemental??[]].map(row=>[row.id,row]));
  for(const [from] of map.lessons)if(!old.has(from))throw Error('Unknown predecessor lesson');
  const transfers=new Map<string,string>();
  for(const [from,meaning,,target] of map.senses){
    const row=old.get(from);
    if(!row)throw Error('Unknown predecessor owner');
    if(!row.teaching)continue; // Preserve legacy raw keys. Never assign ambiguous evidence by position.
    const i=row.teaching.findIndex(t=>t.meaning===meaning && !t.review_of);
    if(i<0 || transfers.has(target))throw Error('Unverified sense transfer');
    transfers.set(target,teachingKey(prior,row.m[i]));
  }
  mappedTeachingKeys(index,transfers);
  predecessors.set(index,{index:prior});
}
/** The predecessor's files on this device, each under its sha256. */
export const openSealed=async()=>openDB('omalang-predecessors',1,{upgrade(db){db.createObjectStore('sealed');}});
export async function priorIndex(hash:string,read:()=>Promise<ArrayBuffer>){
  const {sha256Hex,decode}=await import('./alphaBinding');
  const db=await openSealed();
  try{
    const bytes=await db.get('sealed',hash) ?? await read();
    if(!(bytes instanceof ArrayBuffer) || await sha256Hex(bytes)!==hash) throw Error('Previous index differs');
    const prior=decode(bytes);
    await db.put('sealed',bytes,hash);
    return prior;
  }finally{db.close();}
}
type CutoverInput = { snapshot:import("./events").EventLogSnapshot; revision:number; account:string; epoch:string;
  /** Lessons are finished on their words (grammarSeparate.ts), here as in the version it is compared with. */
  wordsOnly?:boolean;
  /** The history has not arrived yet: remember a recount, and leave the credit unstored until it does. */
  postpone?:()=>void };
export async function priorCompletion(index:ContentIndex,input?:CutoverInput) {
  const history=await priorOf(index);
  if(!history)return;
  const prior=history.index;
  const [{buildCourseStateSummary},{completedLessons},{getDerivationRevision}]=await Promise.all([
    import('./courseState'),import('./lakeState'),import('./scheduler')
  ]);
  const revision=input?.revision??getDerivationRevision();
  const summary=await buildCourseStateSummary(prior.language as import('./content').LanguageCode,prior,revision,Date.now());
  if(summary.lessonErrors.size || getDerivationRevision()!==revision)throw Error('Predecessor progress changed');
  const wordsOnly = input?.wordsOnly===true;
  const evidence = !wordsOnly && prior.library_tree?.schema_version===3
    ? await (await import("./guidedRuntime")).patternCompletionEvidence(prior,input?.snapshot??await (await import("./events")).loadEventLog(),revision,history.guided)
    : undefined;
  if (getDerivationRevision()!==revision || (evidence && input &&
      (evidence.account!==input.account || evidence.epoch!==input.epoch))) throw Error("Prior snapshot changed");
  return completedLessons(summary,prior,evidence,wordsOnly);
}

interface State {
  version:string;
  count:number;
  completed:string[];
  transition?:Transition;
  scheduleIds:Record<string,string>;
  /** The versions of this course, the learner's own and those they skipped. Absent for a tree-2 course without a first delivery. */
  versions?:string[];
}
/** The database of the course records: every account's and the guest's. */
export const COURSE_RECORDS_DATABASE="omalang-course-continuity";
const openHistory=()=>openDB(COURSE_RECORDS_DATABASE,1,{upgrade(db){db.createObjectStore("history");}});
/** Whether a key of either shape below is this account's. By its parsed first part: account names can begin alike. */
function belongsTo(key:IDBValidKey,account:string) {
  try{
    const parts:unknown=JSON.parse(String(key));
    return Array.isArray(parts) && parts[0]===account;
  }catch{return false;} // Not a key this file writes, so nobody's to delete.
}
/** Delete a deleted account's course records, and no one else's. Creates no database when there is none. */
export async function deleteCourseRecords(account:string):Promise<void> {
  let missing=false;
  const db=await openDB(COURSE_RECORDS_DATABASE,undefined,{upgrade(_db,_old,_new,tx){
    // Only a database that isn't there is upgraded here. Stopping its creation leaves none behind.
    missing=true;
    tx.done.catch(()=>undefined);
    tx.abort();
  }}).catch(error=>{
    if(missing)return undefined;
    throw error;
  });
  if(!db)return;
  try{
    const tx=db.transaction("history","readwrite");
    // Waited for together, so a transaction that breaks off leaves no rejected promise behind.
    await Promise.all([
      tx.done,
      tx.store.getAllKeys().then(keys=>Promise.all(keys.filter(key=>belongsTo(key,account)).map(key=>tx.store.delete(key)))),
    ]);
  }finally{db.close();}
}
const sharedKey=(account:string,language:string,epoch:string)=>JSON.stringify([account,language,epoch]);
const ownKey=(account:string,language:string,epoch:string,version:string)=>JSON.stringify([account,language,epoch,version]);
/**
 * The content versions whose checkpoints belong to this course's count: a first delivery's own, and in a version made
 * from it, those it went through. Undefined where the count may take every checkpoint of the epoch, as before.
 */
export async function checkpointVersions(index:ContentIndex,account:string,epoch:string):Promise<ReadonlySet<string>|undefined> {
  const map=checked.get(index);
  if(map?.from_version==='first-delivery')return new Set([index.version]);
  const db=await openHistory();
  try{
    const row:State|undefined=await db.get('history',sharedKey(account,index.language,epoch));
    if(map?.schema_version===2 && row?.version!==index.version)
      return new Set([...(earlierVersions.get(index)??[]),map.from_version,index.version]);
    return row?.version===index.version && row.versions ? new Set(row.versions) : undefined;
  }finally{db.close();}
}
export async function reconcile(index:ContentIndex,account:string,epoch:string,completed:Set<string>,
  schedule:string,sha:string,current:()=>boolean,input?:CutoverInput) {
  const map=checked.get(index);
  if (!map) throw Error("Missing authenticated progress mapping");
  const db=await openHistory();
  try {
    // A first delivery keeps its own record, so it neither reads nor replaces that of a course it can't be compared with.
    const shared=sharedKey(account,index.language,epoch);
    const own=(version:string)=>ownKey(account,index.language,epoch,version);
    const independent=map.from_version==='first-delivery';
    const key=independent ? own(index.version) : shared;
    // Only a course bound by its words knows the versions a learner may have skipped.
    const word=!independent && map.schema_version===2 ? map : undefined;
    const earlier=word ? earlierVersions.get(index) ?? [] : [];
    const read=async(get:(key:string)=>Promise<State|undefined>)=>{
      const row=await get(key);
      if(independent || row?.version===index.version || row?.version===map.from_version)return row;
      // The next version starts from the first delivery it was made from.
      if(!word)return await get(own(map.from_version)) ?? row;
      const known=row && earlier.includes(row.version);
      // A record that names this course but is of none of its known versions is of a newer one.
      if(!known && row?.versions?.some(name=>name===index.version || name===word.from_version || earlier.includes(name)))
        throw Error("Unverified course transition");
      const first=await get(own(word.from_version)) ?? (known ? row : undefined);
      if(first)return first;
      // The course's one first delivery is its oldest version, so this comes last. The list's order says nothing of time.
      const skipped=(await Promise.all(earlier.map(version=>get(own(version))))).filter(found=>!!found);
      if(skipped.length>1)throw Error("Unverified course transition");
      return skipped[0]; // Any other record is of an unrelated course: this learner starts as in a new browser.
    };
    const initial=await read(k=>db.get('history',k));
    const postponed=!!(word && input?.postpone && initial?.version!==index.version);
    if (postponed) input!.postpone!();
    const lazy=typeof predecessors.get(index)==="function";
    const old=initial?.version===index.version ? undefined
      : lazy && initial===undefined && input && input.snapshot.all.every(event=>{
        const lang=(event as {lang?:unknown}).lang;
        return typeof lang==="string" && lang!==index.language;
      }) ? new Set<string>()
      : await priorCompletion(index,input);
    const tx=db.transaction("history","readwrite");
    const previous=await read(k=>tx.store.get(k));
    if (!current()) throw Error("Progress owner changed");
    // No record of its own or its predecessor's: only a browser that held no other first delivery is a new one.
    if (!previous && !independent && !word) {
      const prefix=shared.slice(0,-1)+',';
      if (await tx.store.openKeyCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'))) throw Error("Unverified course transition");
    }
    const scheduleIds=previous?.scheduleIds??{};
    if (scheduleIds[schedule] && scheduleIds[schedule]!==sha) throw Error("Schedule ID collision");
    scheduleIds[schedule]=sha;
    let transition=previous?.transition;
    if(!previous && old)transition=cutover(old,completed,map);
    if (previous && previous.version!==index.version) {
      if (previous.version===map.from_version) {
        const prior=old ?? new Set(previous.completed);
        transition=word ? nextCutover(previous.transition,prior,completed,word)
          : cutover(prior,completed,map,previous.transition?liveCredit(previous.transition,prior):prior.size);
      } else if (old && earlier.includes(previous.version)) {
        transition={...cutover(old,completed,map,Math.min(old.size,previous.count)),floor:previous.count};
      } else throw Error("Unverified course transition");
    }
    const count=transition ? liveCredit(transition,completed) : completed.size;
    const versions=independent ? [index.version]
      : word ? [...new Set([...previous?.versions??[],...earlier,word.from_version,index.version])]
      : previous?.versions && [...new Set([...previous.versions,index.version])];
    const state:State={version:index.version,completed:[...completed],count,transition,scheduleIds,...(versions && {versions})};
    if (!postponed || previous?.version===index.version) await tx.store.put(state,key);
    await tx.done;
    return count;
  } finally {db.close();}
}
