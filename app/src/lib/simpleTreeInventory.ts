import {
  binding, check, decode, keepPackBytes, privateGuided, rememberPack, sha256Hex, validId, validRevision, validateSwedish, validateTuple,
  verifiedBytes, type Binding, type SvBinding, type SvTuple,
} from "./alphaBinding";
import { closed, hex, canonical } from "./alphaWire";
import { patternLesson } from "./courseLanguages.mjs";
import { SV_OWNER } from "./guidedGateOwners";
import { CURATED_COUNTS } from "./curatedLessons";
import type { ContentIndex, ContentManifest } from "./content";
import type { VerifiedHistory, WordMapping } from "./simpleTreeContinuity";
import type { GrammarCatalog } from "./grammarCatalog";
import { parseGuidedPack, type GuidedPack } from "./guidedPack";
import { useOwnKeys } from "./teaching";
import type { Theme3LibrarySelection } from "./theme3Contract";

type FilePin = { length: number; sha256: string };
type Inventory = {
  language: string;
  generation: string;
  tree: 3;
  version: string;
  profile_sha256: string;
  predecessor: string | null;
  absence_sha256: string | null;
  files: Record<string, FilePin>;
  /** The versions before the predecessor. Absent when there are none. */
  earlier?: readonly string[];
};

// Build-time selection only. An index, manifest or response cannot select its own trust root.
// A long selection comes in up to four pieces (linux-profile.mjs, treeEnv). Next fills in only names written out in full.
const pieces = [
  process.env.NEXT_PUBLIC_OMALANG_SIMPLE_TREE,
  process.env.NEXT_PUBLIC_OMALANG_SIMPLE_TREE_2,
  process.env.NEXT_PUBLIC_OMALANG_SIMPLE_TREE_3,
  process.env.NEXT_PUBLIC_OMALANG_SIMPLE_TREE_4,
];
const gap = pieces.some((piece,i)=>i>0 && !!piece && !pieces[i-1]);
const installed = pieces[0] === undefined ? undefined : pieces.join("");
/** The list of older versions: only beside a predecessor, sorted, each name once, and none that is named elsewhere. */
function validVersions({earlier,version,predecessor}:Inventory) {
  return predecessor!==null && Array.isArray(earlier) && earlier.length>0 && earlier.every((name:unknown,i)=>
    typeof name==="string" && /^[a-zA-Z0-9_-]+$/.test(name) && name!==version && name!==predecessor &&
    name!=="first-delivery" && (i===0 || earlier[i-1]<name));
}
const inventories = new Map<string, Inventory>();
export function inventory(language: string): Inventory | undefined {
  if (gap) throw Error("Invalid course selection");
  if (installed === undefined) return;
  if (inventories.has(language)) return inventories.get(language);
  const registry = JSON.parse(installed);
  if (!Object.hasOwn(registry,language)) return;
  const row: Inventory = registry[language];
  const fields="language generation tree version profile_sha256 predecessor absence_sha256 files";
  if (!row || !closed(row,Object.hasOwn(row,"earlier") ? fields+" earlier" : fields) ||
      row.language!==language || row.tree!==3 || typeof row.generation!=="string" || !row.generation.trim() ||
      !hex(row.profile_sha256) || typeof row.version!=="string" || !/^[a-f0-9]{8}$/.test(row.version) ||
      !(row.predecessor===null ? hex(row.absence_sha256) :
        row.absence_sha256===null && typeof row.predecessor==="string" &&
        /^[a-zA-Z0-9_-]+$/.test(row.predecessor) && row.predecessor!==row.version && row.predecessor!=="first-delivery") ||
      (Object.hasOwn(row,"earlier") && !validVersions(row)))
    throw Error("Invalid course selection");
  for (const [name,pin] of Object.entries(row.files)) {
    if (!/^[\p{L}\p{N}._/-]+$/u.test(name) || name.split("/").some(part=>!part || part==="." || part==="..") ||
        !pin || !closed(pin,"length sha256") || !Number.isSafeInteger(pin.length) || pin.length<=0 || !hex(pin.sha256))
      throw Error("Invalid course inventory");
    Object.freeze(pin);
  }
  Object.freeze(row.files);
  if (row.earlier) Object.freeze(row.earlier);
  inventories.set(language,Object.freeze(row));
  return row;
}

/**
 * What the full proof reads of the predecessor: its index, key history and older slots, and its archive. A start after
 * a tree-3 predecessor reads only the index and the archive.
 * The service worker doesn't keep all of these, so this device keeps them itself (sealedFile).
 */
export function predecessorFiles(auth: Inventory | undefined): string[] {
  if (!auth || auth.predecessor===null) return [];
  const {predecessor,files}=auth, slots="legacy-slots."+predecessor+".json";
  return ["index."+predecessor+".json","key-history."+predecessor+".json",...(Object.hasOwn(files,slots) ? [slots] : []),
    ...Object.keys(files).filter(name=>name.startsWith("guided/"+predecessor+"/"))];
}

export async function readSimpleFile(auth: Inventory, name:string, response?:Response) {
  if (!response && predecessorFiles(auth).includes(name)) return decode((await sealedFile(auth,name)).bytes);
  const member=memberOf(auth,name);
  return opened(auth,name,await verifiedBytes(response ?? await fetchExact(member.path), member));
}
/** The content of a checked file of this course. The lesson pack stays in memory for the lessons. */
function opened(auth: Inventory, name: string, bytes: ArrayBuffer) {
  if (privateGuided() && name===packName(auth)) keepPackBytes(auth.language,bytes);
  return decode(bytes);
}

const packName = (auth: Inventory) => "guided/"+auth.version+"/pack.json";
const locatorName = (auth: Inventory) => "locator."+auth.version+".json";
const transferName = (auth: Inventory) => "progress-mapping."+auth.version+".json";
const navigationName = (auth: Inventory) => "navigation."+auth.version+".json";
export type EarlyRead = (name: string) => Promise<ArrayBuffer>;
/**
 * Ask at once for the four small files of this version that every start needs, while its index is on its way. Length
 * and SHA-256 are checked here. Nothing is remembered outside this one call: `loadSimpleIndex` reads each file in its
 * turn, and a file's failure waits here until then.
 */
export function startCourseFiles(auth: Inventory, signal: AbortSignal): EarlyRead {
  const files=new Map([locatorName(auth),packName(auth),transferName(auth),navigationName(auth)].map(name=>{
    const bytes=(async()=>{
      const member=memberOf(auth,name);
      return verifiedBytes(await fetchExact(member.path,signal),member);
    })();
    bytes.catch(()=>undefined);
    return [name,bytes];
  }));
  return async name=>{
    const bytes=files.get(name);
    if (!bytes) throw Error("Unpinned course file");
    return bytes;
  };
}

/** A version before the predecessor (or the predecessor itself), and where its Swedish check was stored. */
export interface EarlierCourse {
  version: string;
  sv: null | { releaseId: string; packSha256: string; p003Revision: string | number | null; owner: SvTuple | null };
}
/** The verified archive of the predecessor. Evidence only: it is never played and opens no gate. */
export type PriorGuided = Readonly<{
  index: ContentIndex; pack: GuidedPack; packSha256: string; mode: "private" | "ordinary";
  sv?: SvBinding; catalog?: GrammarCatalog; earlier: readonly EarlierCourse[];
}>;
type PriorContext = Readonly<{
  mode: "private" | "ordinary";
  index_sha256: string;
  earlier: readonly EarlierCourse[];
  binding: {
    language: string; generation: string; row: Binding["row"]; members: { length: number; sha256: string }[];
    course: { index_sha256: string }; sv: SvBinding | null;
  };
}>;
type Read = (name: string) => Promise<unknown>;
type FetchFile = (path: string) => Promise<Response>;

function freezeContext<T>(value:T):T {
  if (value && typeof value==="object") {
    for (const child of Object.values(value)) freezeContext(child);
    Object.freeze(value);
  }
  return value;
}

const exact = (value: unknown, fields: string) => !!value && typeof value==="object" && closed(value,fields);
const filled = (value: unknown) => typeof value==="string" && !!value.trim();
const contextName = (auth: Inventory) => "guided/"+auth.predecessor+"/context.json";

function validEarlier(rows: readonly EarlierCourse[], auth: Inventory) {
  if (!Array.isArray(rows)) return false;
  return rows.every((row,i)=>{
    if (!exact(row,"version sv") || typeof row.version!=="string" || !/^[a-f0-9]{8}$/.test(row.version) ||
        row.version===auth.version || row.version===auth.predecessor || (i>0 && rows[i-1].version>=row.version)) return false;
    const sv=row.sv;
    if (sv===null) return true;
    if (auth.language!=="sv" || !exact(sv,"releaseId packSha256 p003Revision owner") || !validId(sv.releaseId) ||
        !hex(sv.packSha256) || (sv.p003Revision===null)!==(sv.owner===null)) return false;
    if (sv.owner!==null) {
      check(validRevision(sv.p003Revision));
      validateTuple(sv.owner,SV_OWNER);
    }
    return true;
  });
}

/** Everything that context.json can prove by itself and with the pins of the installed course. */
function parsePriorContext(raw: unknown, auth: Inventory): PriorContext {
  const ctx=raw as PriorContext, b=ctx?.binding, sv=b?.sv;
  const hash=auth.files["index."+auth.predecessor+".json"]?.sha256;
  if (!exact(ctx,"binding index_sha256 mode earlier") || !["private","ordinary"].includes(ctx.mode) ||
      !hex(hash) || ctx.index_sha256!==hash || !exact(b,"language generation row members course sv") ||
      !exact(b.course,"index_sha256") || b.course.index_sha256!==hash || b.language!==auth.language ||
      !filled(b.generation) || !exact(b.row,"filename schema course_version sha256") || !filled(b.row.filename) ||
      !filled(b.row.schema) || b.row.course_version!==auth.predecessor || !hex(b.row.sha256) ||
      !Array.isArray(b.members) || b.members.length!==(b.language==="sv"?2:1) ||
      !b.members.every(m=>exact(m,"length sha256") && Number.isSafeInteger(m.length) && m.length>0 && hex(m.sha256)) ||
      b.members[0].sha256!==b.row.sha256 || (b.language==="sv")!==(sv!==null) || !validEarlier(ctx.earlier,auth))
    throw Error("Invalid prior assessment binding");
  if (sv!==null) validateSwedish(sv);
  return freezeContext(ctx);
}

const pathOf = (auth: Inventory, name: string) => "/content/"+auth.language+"/"+name;
const memberOf = (auth: Inventory, name: string) => {
  if (!Object.hasOwn(auth.files,name)) throw Error("Unpinned course file");
  return {path:pathOf(auth,name),...auth.files[name]};
};
const fetchExact = (path: string, signal?: AbortSignal) => fetch(path,{redirect:"error",signal});

type Sealed = Awaited<ReturnType<typeof import("./alphaContinuity").openSealed>> | undefined;
const stores = new WeakMap<Inventory,{db:Promise<Sealed>;users:number}>();
/** Work with the store of the predecessor's files. Whoever comes while it is open shares it; the last one closes it. */
async function withSealed<T>(auth: Inventory, work: (db: Sealed) => Promise<T>): Promise<T> {
  const {openSealed}=await import("./alphaContinuity");
  let store=stores.get(auth);
  if (!store) stores.set(auth,store={db:openSealed().catch(()=>undefined),users:0});
  store.users++;
  try { return await work(await store.db); }
  finally {
    if (--store.users===0) {
      stores.delete(auth);
      (await store.db)?.close();
    }
  }
}
async function intact(kept: unknown, member: FilePin) {
  return kept instanceof ArrayBuffer && kept.byteLength===member.length && await sha256Hex(kept)===member.sha256;
}
/** Whether this device holds every file of the predecessor whole. Fetches nothing. */
export async function predecessorStored(auth: Inventory | undefined): Promise<boolean> {
  const names=predecessorFiles(auth);
  if (!auth || !names.length) return true;
  return withSealed(auth,async db=>{
    for (const name of names) {
      const member=memberOf(auth,name);
      if (!db || !await intact(await db.get("sealed",member.sha256),member)) return false;
    }
    return true;
  });
}

/**
 * A pinned file of the predecessor, from this device when it is there and whole, else fetched and kept. A damaged copy
 * is fetched again. `stored` is false when the device couldn't keep it; an online load goes on without.
 */
export async function sealedFile(auth: Inventory, name: string, fetchFile: FetchFile = path=>fetchExact(path)) {
  const member=memberOf(auth,name);
  return withSealed(auth,async db=>{
    const kept: ArrayBuffer | undefined=await db?.get("sealed",member.sha256).catch(()=>undefined);
    if (kept && await intact(kept,member)) return {bytes:kept,stored:true};
    if (kept!==undefined) await db!.delete("sealed",member.sha256).catch(()=>undefined);
    const bytes=await verifiedBytes(await fetchFile(member.path),member);
    const stored=!!db && await db.put("sealed",bytes,member.sha256).then(()=>true,()=>false);
    return {bytes,stored};
  });
}

const contexts = new WeakMap<Inventory,Promise<PriorContext>>();
/** The predecessor's context, read once for each selected course. A failed read is tried again. */
function keptContext(auth: Inventory, fetchFile?: FetchFile) {
  let context=contexts.get(auth);
  if (!context) {
    context=sealedFile(auth,contextName(auth),fetchFile).then(({bytes})=>parsePriorContext(decode(bytes),auth));
    contexts.set(auth,context);
    context.catch(()=>contexts.delete(auth));
  }
  return context;
}

/** The name of the predecessor's context when the installed course has an archive. */
export function archiveContext(auth: Inventory | undefined): string | undefined {
  if (!auth || auth.predecessor===null) return;
  const name=contextName(auth);
  return Object.hasOwn(auth.files,name) ? name : undefined;
}

/** The versions before the installed course, and where the Swedish check of each was stored. */
export async function earlierCourses(auth: Inventory | undefined, fetchFile?: FetchFile): Promise<readonly EarlierCourse[]> {
  if (!auth || !archiveContext(auth)) return [];
  const {binding:{row,sv},earlier}=await keptContext(auth,fetchFile);
  return Object.freeze([...earlier,freezeContext({version:row.course_version,sv:sv && {
    releaseId:sv.releaseId, packSha256:row.sha256, p003Revision:sv.owner ? sv.p003Revision : null, owner:sv.owner ?? null,
  }})]);
}

async function archive(auth:Inventory,read?:Read) {
  const dir="guided/"+auth.predecessor+"/";
  const ctx=read ? parsePriorContext(await read(contextName(auth)),auth) : await keptContext(auth);
  const file=read ?? (name=>readSimpleFile(auth,name));
  const {binding:{members,sv}}=ctx;
  for (const [i,m] of members.entries()) {
    const pin=auth.files[dir+(i===0?"pack":"face")+".json"];
    if (!pin || pin.length!==m.length || pin.sha256!==m.sha256) throw Error("Prior member changed");
  }
  let catalog: GrammarCatalog | undefined;
  if (sv) {
    if (auth.files[dir+"pointer.json"]?.sha256!==sv.pointerSha256 ||
        auth.files[dir+"receipt.json"]?.sha256!==sv.receiptSha256 ||
        auth.files[dir+"catalog.json"]?.sha256!==sv.catalogSha256) throw Error("Missing Swedish companions");
    const {parseGrammarCatalogPointer,parseGrammarCatalog}=await import("./grammarCatalog");
    const {validReleaseReceipt}=await import("./grammarReferenceData");
    const pointer=parseGrammarCatalogPointer(await file(dir+"pointer.json"),"sv");
    const receipt=await file(dir+"receipt.json");
    const raw=await file(dir+"catalog.json");
    catalog=parseGrammarCatalog(raw);
    if (!await file(dir+"face.json") || pointer.releaseId!==sv.releaseId ||
        pointer.catalogSha256!==sv.catalogSha256 || pointer.receiptSha256!==sv.receiptSha256 ||
        !validReleaseReceipt(receipt,pointer,"sv") || catalog.language!=="sv" || catalog.release!==sv.releaseId ||
        (receipt as {preview?:boolean}).preview || (raw as {preview?:boolean}).preview)
      throw Error("Invalid Swedish archive");
  }
  return {ctx,catalog};
}

const packs = new WeakMap<ContentIndex,GuidedPack>();
export function patternPack(index:ContentIndex) {
  const pack = packs.get(index);
  if (!pack) throw Error("Missing verified Pattern sequence");
  return pack;
}

/**
 * Check the Guided pack of this course and link it to its index. For the predecessor, check its whole archive instead
 * and return it: that pack is evidence, so it gets no link and is never remembered.
 */
export async function loadPriorGuidedEvidence(index:ContentIndex, auth:Inventory, read?:Read): Promise<PriorGuided|undefined> {
  const prefix = index.library_tree?.pathways.find(p=>p.id==="foundations")?.prefix;
  if (!prefix || !CURATED_COUNTS.includes(prefix.length)) throw Error("Missing Guided prefix");
  const ids = new Set(prefix.map(e=>e.lesson_id));
  const all = [...index.lessons,...index.bonus??[],...index.supplemental??[]];
  const rows = new Map(all.map(row=>[row.id,row]));
  for (const row of all) if (ids.has(row.id)!==Object.hasOwn(row,"required_patterns"))
    throw Error("Invalid Pattern requirement");
  if (ids.size!==prefix.length || [...ids].some(id=>!Array.isArray(rows.get(id)?.required_patterns)) ||
      prefix.some((h,i)=>!patternLesson(index.language,i+1,prefix.length) && rows.get(h.lesson_id)?.required_patterns?.length))
    throw Error("Invalid Guided requirements");
  const prior=index.version===auth.predecessor;
  if (prior && !index.lessons.some(l=>l.required_patterns?.length)) return;
  const context=prior ? await archive(auth,read) : undefined;
  const name = "guided/"+index.version+"/pack.json";
  const pack = parseGuidedPack(await (read ? read(name) : readSimpleFile(auth,name)));
  if (pack.language!==index.language || pack.courseVersion!==index.version || pack.lessons.length!==prefix.length)
    throw Error("Wrong Guided version");
  for (const [i,lesson] of pack.lessons.entries()) {
    const row = rows.get(lesson.foundationsLessonId);
    const patterns = lesson.items?.filter(item=>item.kind==="pattern").map(item=>item.itemId) ??
      lesson.points.map(point=>point.pointId);
    if (!row || row.id!==prefix[i].lesson_id || lesson.position!==i+1 ||
        canonical(lesson.cardIds)!==canonical(row.m.map(t=>t[0])) ||
        canonical([...new Set(patterns)])!==canonical(row.required_patterns) ||
        (!patternLesson(index.language,i+1,prefix.length) && patterns.length)) throw Error("Guided sequence changed");
  }
  if (context) {
    const {ctx,catalog}=context, sv=ctx.binding.sv ?? undefined;
    if (pack.schema!==ctx.binding.row.schema) throw Error("Wrong prior pack schema");
    if (sv && !(await import("./sv955Gate")).matchesForm(pack,sv)) throw Error("Invalid prior Swedish form");
    return Object.freeze({index,pack,packSha256:ctx.binding.row.sha256,mode:ctx.mode,sv,catalog,earlier:ctx.earlier});
  }
  // Predecessors never get here. The Swedish Pattern gates accept only a pack linked to the active release.
  if (pack.language==="sv" && privateGuided()) {
    const release=binding("sv");
    check(index.version===auth.version && release.row.course_version===index.version &&
      release.row.schema===pack.schema && release.row.sha256===auth.files[name].sha256);
    rememberPack(pack,release,await earlierCourses(auth));
  }
  packs.set(index,pack);
}

export async function loadVerifiedHistory(data:ContentIndex, auth:Inventory): Promise<VerifiedHistory> {
  const schema=data.library_tree?.schema_version;
  let guided:PriorGuided|undefined;
  const {validateTheme3Contract} = await import("./theme3Contract");
  if (schema===3) {
    if (validateTheme3Contract(data,3).mode!=="v2") throw Error("Invalid tree");
    guided=await loadPriorGuidedEvidence(data,auth);
  } else if (schema===2) {
    if (validateTheme3Contract(data,2).mode!=="v2") throw Error("Invalid tree");
    // Historical reader semantics: skip predecessor packs for legacy indexes.
  } else throw Error("Invalid tree");
  return {...await provenWords(data,auth),...(guided && {guided})};
}

/** The word history of a course whose contract is checked, proved against every card row. */
async function provenWords(data:ContentIndex, auth:Inventory): Promise<VerifiedHistory> {
  const schema=data.library_tree?.schema_version;
  const {loadKeyHistory} = await import("./releaseProof");
  const hash=auth.files["index."+data.version+".json"]?.sha256;
  if (!hex(hash ?? "")) throw Error("Missing pinned index digest");
  const history=await readSimpleFile(auth,"key-history."+data.version+".json");
  if (schema===2 && ((data.bonus?.length ?? 0)+(data.supplemental?.length ?? 0))>0) {
    const legacy=await readSimpleFile(auth,"legacy-slots."+data.version+".json");
    return loadKeyHistory(data,hash,history,legacy);
  }
  return loadKeyHistory(data,hash,history);
}

/** `tree`: this index's own contract, if it was checked just before. `early`: this load's `startCourseFiles`. */
export async function loadSimpleIndex(index:ContentIndex, manifest:ContentManifest|null, auth:Inventory, tree?:Theme3LibrarySelection,
  early?:EarlyRead) {
  // One start opens the store of the predecessor's files once.
  if (auth.predecessor!==null) await withSealed(auth,()=>bindSimpleIndex(index,manifest,auth,tree,early));
  else await bindSimpleIndex(index,manifest,auth,tree,early);
}
async function bindSimpleIndex(index:ContentIndex, manifest:ContentManifest|null, auth:Inventory, tree?:Theme3LibrarySelection,
  early?:EarlyRead) {
  const v=auth.version, mapping=transferName(auth), locator=locatorName(auth);
  // The files of this version. Those of the predecessor are always read in their turn (readSimpleFile).
  const read:Read=async name=>early ? opened(auth,name,await early(name)) : readSimpleFile(auth,name);
  if (index.version!==v || index.language!==auth.language || index.profile_sha256!==auth.profile_sha256 ||
      index.library_tree?.schema_version!==auth.tree || manifest?.course_format!==2 ||
      manifest.version!==v || manifest.progress_mapping!==mapping || manifest.locator!==locator ||
      manifest.progress_mapping_sha256!==auth.files[mapping]?.sha256 ||
      manifest.course_gating!=="course-gating."+v+".json" || manifest.lakes!=="lakes."+v+".json")
    throw Error("Inconsistent simple-tree manifest");
  const { locatorFromPublished } = await import("./courseLocator");
  if (!locatorFromPublished(await read(locator) as Parameters<typeof locatorFromPublished>[0],v,index))
    throw Error("Invalid simple-tree locator");
  const {validateTheme3Contract} = await import("./theme3Contract");
  if (tree?.mode!=="v2" && validateTheme3Contract(index,3).mode!=="v2") throw Error("Invalid tree");
  await loadPriorGuidedEvidence(index,auth,read);
  const previous = auth.predecessor;
  const {bindSuccessors}=await import("./simpleTreeContinuity");
  if (archiveContext(auth)) {
    const transfer=await read(mapping);
    const navigation=await read(navigationName(auth));
    bindSuccessors(index,undefined,navigation,transfer as WordMapping,true);
    const bound=checkedTransfer(transfer,index,previous);
    useOwnKeys(index);
    const load=async()=>withSealed(auth,async()=>{
      const old=await readSimpleFile(auth,"index."+previous+".json") as ContentIndex;
      if (old.language!==auth.language || old.version!==previous) throw Error("Wrong predecessor");
      if (old.library_tree?.schema_version!==3 || validateTheme3Contract(old,3,false).mode!=="v2") throw Error("Invalid tree");
      const guided=await loadPriorGuidedEvidence(old,auth);
      bindSuccessors(index,old,navigation,bound);
      if (old.lessons.some(l=>l.required_patterns?.length) && guided?.index!==old)
        throw Error("Prior tree-3 Patterns require protected transition support");
      useOwnKeys(old);
      return {index:old,guided};
    });
    const {rememberCourse}=await import("./alphaContinuity");
    rememberCourse(index,bound,load,auth.earlier ?? []);
    return;
  }
  let old: ContentIndex|undefined;
  if (previous!==null) {
    old = await readSimpleFile(auth,"index."+previous+".json") as ContentIndex;
    if (old.language!==auth.language || old.version!==previous) throw Error("Wrong predecessor");
  }
  const readTransfer=async()=>{
    const transfer=await read(mapping);
    bindSuccessors(index,old,await read(navigationName(auth)),transfer as WordMapping);
    return transfer;
  };
  if (old && old.library_tree?.schema_version!==3) {
    // Its words may have other keys than their numbers, so both courses are proved in full, with every card row.
    // Any other tree is refused.
    if (validateTheme3Contract(index,3).mode!=="v2") throw Error("Invalid tree");
    const current=await provenWords(index,auth), prior=await loadVerifiedHistory(old,auth);
    const {bindWordMapping}=await import("./releaseProof");
    bindWordMapping(index,await readTransfer(),current,prior,auth.earlier ?? []);
    return;
  }
  // From tree 3, or without a predecessor, the release has proved every card and that each word's key is its number.
  // These are the released files, so only what this start goes on with is read and checked.
  let guided: PriorGuided|undefined;
  if (old) {
    if (validateTheme3Contract(old,3,false).mode!=="v2") throw Error("Invalid tree");
    guided=await loadPriorGuidedEvidence(old,auth);
  }
  const transfer=checkedTransfer(await readTransfer(),index,previous);
  if (old?.lessons.some(l=>l.required_patterns?.length) && guided?.index!==old)
    throw Error("Prior tree-3 Patterns require protected transition support");
  const {rememberCourse}=await import("./alphaContinuity");
  useOwnKeys(index);
  if (old) useOwnKeys(old);
  rememberCourse(index,transfer,old && {index:old,guided},auth.earlier ?? []);
}

/** The transfer belongs to this course and its predecessor. Its rows are proved in the release. */
function checkedTransfer(raw:unknown, index:ContentIndex, previous:string|null) {
  const map=raw as WordMapping;
  if (!map || !closed(map,"schema_version language from_version to_version lessons words") || map.schema_version!==2 ||
      map.language!==index.language || map.to_version!==index.version || map.from_version===index.version ||
      map.from_version!==(previous ?? "first-delivery") || !Array.isArray(map.lessons) || !Array.isArray(map.words))
    throw Error("Invalid simple-tree transfer");
  return map;
}
