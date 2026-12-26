import { progressSince, resetEpochFor } from "@/lib/progressBoundary";
import { cachedContentIndex, indexCardIds, rememberCourseManifest } from './content';
import { persistedCourseCardIds, persistedRankPrefix } from './courseMembership';
import { bootstrapMaxRank, bootstrapRank, pathRankPrefix } from './clozeBootstrapRank';
import { getActiveAccountId, accountOwnedStorageKey } from './localNamespace';
import { clozeDueSnapshot, clozeCardIds, sentenceReportedHashes } from './scheduler';
import { loadEventLog } from './events';
import { localStore } from './safeStorage';
import { getStoredOfflineEnabled } from './settings';
import { isDesktopShell } from './desktopShell';
import { debugFlags, SHELL_SW_SCOPE, SHELL_SW_URL } from './offline/offlineBoot';
import { guidedGatesSatisfied, type StorageSelection } from './sentenceStorageTypes';
import { completedPieces } from './wovenLesson';
import { noteSentenceRoot, withheldOccurrences } from './reviewUnservable';

let worker: Worker | undefined;
let sequence=0;
const pending=new Map<number,{resolve:(v:unknown)=>void;reject:(e:Error)=>void}>();
const SHELL_READY_TIMEOUT_MS=15000;
let shellPrimePromise:Promise<void>|undefined;
function send<T>(message: Record<string,unknown>):Promise<T> {
  if(!worker) {
    // Served as a prebuilt module worker from /public. The bundler in this Next
    // version emits `new Worker(new URL(...))` as a static asset (raw source),
    // which broke every selection in production; `npm run build:sentence-worker`
    // bundles `sentenceStorage.worker.js` before build/dev. The internal alias
    // keeps worker startup inside the narrow /cloze service-worker scope.
    worker=new Worker('/cloze/sentence-worker.mjs',{type:'module',name:'polku-sentence'});
    worker.onmessage=event=>{
      if(event.data?.type==='polku-sentence-accounting'||event.data?.type==='polku-sentence-foreground'){
        void import('./sentenceBridge').then(m=>m.handleSentenceAccounting(event.data)).catch(()=>{});
        return;
      }
      const handler=pending.get(event.data.id);pending.delete(event.data.id);if(event.data.error)handler?.reject(new Error(event.data.error));else handler?.resolve(event.data.result);
    };
    worker.onerror=()=>{for(const h of pending.values())h.reject(new Error('Sentence worker failed'));pending.clear();worker?.terminate();worker=undefined;};
  }
  const id=++sequence;
  return new Promise<T>((resolve,reject)=>{pending.set(id,{resolve:v=>resolve(v as T),reject});worker!.postMessage({...message,id});});
}
export function sendSentenceWorker<T>(message: Record<string,unknown>):Promise<T> {
  return send(message);
}

/** The current course's card set from the flashcard layer's already-loaded
 *  index, or undefined. The versioned index is the only authoritative source,
 *  but fetching it here would add a cold-start request to sentence practice,
 *  which the typed cloze path may not make. A missing in-memory index
 *  falls back to local persisted membership only for a matching manifest
 *  version. Unknown or stale membership never costs another request. */
async function cachedCourseCardIds(language:string,courseVersion:string|undefined):Promise<Set<string>|undefined> {
  const index=cachedContentIndex(language);
  if(!index)return persistedCourseCardIds(language,courseVersion);
  if(courseVersion!==undefined&&index.version!==courseVersion)return undefined;
  return indexCardIds(index);
}

/** Learner position r for the bootstrap index, from the index the
 *  app already holds, else the persisted prefix for the same version. Unknown
 *  r (no local index) leaves the engine on its postings walk. */
const rankPrefixCache=new Map<string,string[][]>();
async function learnerPosition(language:string,courseVersion:string|undefined,members:ReadonlySet<string>):Promise<{rank:number;maxRank?:number;version:string}|undefined>{
  const index=cachedContentIndex(language);
  let prefix:string[][]|undefined;
  let version:string|undefined;
  if(index&&(courseVersion===undefined||index.version===courseVersion)){
    const key=`${language}:${index.version}`;
    prefix=rankPrefixCache.get(key);
    if(!prefix){prefix=pathRankPrefix(index);rankPrefixCache.clear();rankPrefixCache.set(key,prefix);}
    version=index.version;
  }else{prefix=await persistedRankPrefix(language,courseVersion);version=courseVersion;}
  if(!prefix||version===undefined)return undefined;
  const maxRank=bootstrapMaxRank(prefix,members);
  return {rank:bootstrapRank(prefix,members),...(maxRank===undefined?{}:{maxRank}),version};
}

/** The course version read once per practice session. */
const sessionCourseVersions=new Map<string,string|undefined>();
/** Discovery windows one call may run before handing "searching" back to the
 *  page. Each window is still bounded by the engine's object allowance; this
 *  only stops the page re-reading the learner's state between windows. */
const MAX_WINDOWS_PER_CALL=400;

async function courseVersionFor(language:string,session:string,account:string):Promise<string|undefined>{
  const key=`${account}:${language}:${session}`;
  if(sessionCourseVersions.has(key))return sessionCourseVersions.get(key);
  let courseVersion:string|undefined;
  if(navigator.onLine){
    const response=await fetch(`/content/${language}/manifest.json`,{cache:'no-store'});
    if(!response.ok)throw new Error('Current course manifest unavailable');
    const manifest=await response.json();
    courseVersion=manifest.version;
    if(typeof courseVersion!=='string')throw new Error('Invalid current course manifest');
    // What the manifest says about gating stays known for the index this
    // session may load without reading the manifest again.
    rememberCourseManifest(language,manifest);
  }
  sessionCourseVersions.set(key,courseVersion);
  while(sessionCourseVersions.size>4)sessionCourseVersions.delete(sessionCourseVersions.keys().next().value as string);
  return courseVersion;
}

/** Called once the learner's state is read, before the worker selects: the
 *  course version this session read and how many course cards they know. */
export type SentenceSelectingHook=(courseVersion:string|undefined,knownCards:number)=>void;

/** A sentence opens once the learner knows every word in it. */
function filterMembership(membership: ReadonlySet<string>, courseCards: ReadonlySet<string> | undefined) {
  return courseCards ? new Set([...membership].filter(card => courseCards.has(card))) : membership;
}

export async function loadStoredSentence(language:string,session:string,visited:string[],onSelecting?:SentenceSelectingHook,flags?:{preferNew?:boolean;dueOnly?:boolean}):Promise<StorageSelection> {
  const account=getActiveAccountId();
  // A new session: start the worker and its release read now, alongside the
  // course manifest and local reads below, rather than after them (bug 5).
  if(!sessionCourseVersions.has(`${account}:${language}:${session}`))void send({type:'prepare',language}).catch(()=>{});
  const courseVersion=await courseVersionFor(language,session,account);
  const [membership,log,reportedHashes,clozeDue]=await Promise.all([clozeCardIds(language),loadEventLog(),sentenceReportedHashes(language),clozeDueSnapshot(language)]);
  const epoch=resetEpochFor(log.progressResets,language);
  // A card learned and later removed from the tree must stop unlocking its
  // sentences. The engine then rules them out through the ordinary
  // required-card gate, so no engine change is needed for that.
  const courseCards=await cachedCourseCardIds(language,courseVersion);
  const members=filterMembership(membership,courseCards);
  // Page work that can overlap the selection starts here, not after it
  // (sentence multiple choice locates the blank's chunk). It never blocks it.
  try{onSelecting?.(courseVersion,members.size);}catch{/* optional */}
  const attempts=progressSince(log.attempts,epoch).flatMap(event=>{
    const p=event.payload;
    return event.lang===language && p.context==='cloze' && typeof p.occurrence_id==='string' && typeof p.sentence_revision_id==='string' && typeof p.sentence_id==='string'
      ? [{occurrence:p.occurrence_id,revision:p.sentence_revision_id,card:event.concept,sentence:p.sentence_id}] : [];
  });
  const defectiveOccurrences=withheldOccurrences(log,language);
  // The grammar the learner knows orders new sentences; it never closes one.
  const learnedPoints=[...completedPieces(progressSince(log.all,epoch),language)].sort();
  // Run discovery windows back to back on the same inputs; "searching" only
  // means this window found nothing yet (no page re-poll per window).
  const position=await learnerPosition(language,courseVersion,members);
  const request={language,account,session,membership:[...members],attempts,visited,blockedCards:[],learnedPoints,reportedHashes,defectiveOccurrences,courseVersion,clozeDue:clozeDue.due,clozeNow:clozeDue.now,
    ...(flags?.preferNew ? {preferNew: true} : {}), ...(flags?.dueOnly ? {dueOnly: true} : {}),
    ...(position===undefined?{}:{bootstrapRank:position.rank,bootstrapRankVersion:position.version,
      ...(position.maxRank===undefined?{}:{bootstrapMaxRank:position.maxRank})})};
  let result=await send<StorageSelection>({type:'select',request});
  for(let windows=1;result.status==='searching'&&windows<MAX_WINDOWS_PER_CALL;windows++){
    if(account!==getActiveAccountId())throw new Error('Account changed during sentence selection');
    result=await send<StorageSelection>({type:'select',request});
  }
  if(account!==getActiveAccountId())throw new Error('Account changed during sentence selection');
  // A list of sentences that can't be shown holds for one release only.
  noteSentenceRoot(language,result.root);
  // Recheck exact replay membership after network/worker work, before rendering.
  if(result.sentence){
    const gates=result.guidedGates;
    const gated=gates!==undefined && !(Array.isArray(gates) && gates.length===0);
    const [current,latestReports]=await Promise.all([clozeCardIds(language),sentenceReportedHashes(language)]);
    if(account!==getActiveAccountId())throw new Error('Account changed during sentence selection');
    const reportMap=new Map(latestReports);
    const cards=filterMembership(current,courseCards);
    if(result.sentence.required_card_ids.some(id=>!cards.has(id))
       || (gated && !guidedGatesSatisfied(gates,cards,new Set()))
       || result.fingerprints?.some(([id,hash])=>reportMap.get(id)?.includes(hash))) {
      return {status:'searching',mode:result.mode,root:result.root};
    }
  }
  return result.status==='selected'?{...result,courseVersion}:result;
}

export function sentenceDownloadsDeferred():boolean {
  return localStore().getItem(accountOwnedStorageKey('sentence-downloads-deferred'))==='true';
}
export function setSentenceDownloadsDeferred(value:boolean):void {
  localStore().setItem(accountOwnedStorageKey('sentence-downloads-deferred'),String(value));
  if(value)void send({type:'defer'});
}
function waitForShell<T>(promise:Promise<T>,message:string):Promise<T> {
  return new Promise<T>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error(message)),SHELL_READY_TIMEOUT_MS);
    promise.then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});
  });
}

async function activeSentenceShellWorker(registration:ServiceWorkerRegistration):Promise<ServiceWorker> {
  let candidate=registration.waiting??registration.installing??registration.active;
  if(!candidate){
    const ready=await waitForShell(navigator.serviceWorker.ready,'Sentence offline shell service worker activation timed out');
    candidate=ready.waiting??ready.installing??ready.active;
  }
  if(!candidate)throw new Error('Sentence offline shell service worker did not activate');
  const selected=candidate;
  if(selected.state==='activated')return selected;
  return new Promise<ServiceWorker>((resolve,reject)=>{
    const timer=setTimeout(()=>{selected.removeEventListener('statechange',onStateChange);reject(new Error('Sentence offline shell service worker installation timed out'));},SHELL_READY_TIMEOUT_MS);
    const onStateChange=()=>{
      if(selected.state==='activated'){
        clearTimeout(timer);
        selected.removeEventListener('statechange',onStateChange);
        resolve(selected);
      }else if(selected.state==='redundant'){
        clearTimeout(timer);
        selected.removeEventListener('statechange',onStateChange);
        reject(new Error('Sentence offline shell service worker installation failed'));
      }
    };
    selected.addEventListener('statechange',onStateChange);
    onStateChange();
  });
}


/** Called only after the first exercise is interactive; no corpus precache.
 *  Registers the root shell once per page load. A success is kept so later
 *  exercises do not register again; a failure is forgotten so a later
 *  exercise can retry. */
export function prepareSentenceOfflineShell():Promise<void> {
  if(isDesktopShell())return Promise.resolve();
  if(shellPrimePromise)return shellPrimePromise;
  const attempt=(async()=>{
    if(!('serviceWorker' in navigator))throw new Error('Sentence offline shell service worker unavailable');
    if(debugFlags(localStore()).flags.has('noregister'))throw new Error('Sentence offline shell registration disabled');
    if(!getStoredOfflineEnabled())throw new Error('Sentence offline shell: offline is off');
    const raw=navigator.serviceWorker.register(SHELL_SW_URL,{scope:SHELL_SW_SCOPE,updateViaCache:'none'});
    let rawUnregisterStarted=false;
    void raw.then(
      (registration)=>{
        if(!getStoredOfflineEnabled()&&!rawUnregisterStarted){
          rawUnregisterStarted=true;
          try{
            void registration.unregister?.()?.catch?.(()=>{});
          }catch{
            // Unregistration is best-effort.
          }
        }
      },
      ()=>{},
    );
    const registration=await waitForShell(
      raw,
      'Sentence offline shell service worker registration timed out',
    );
    if(!getStoredOfflineEnabled()){
      if(!rawUnregisterStarted){
        rawUnregisterStarted=true;
        try{
          await registration.unregister?.();
        }catch{
          // Unregistration is best-effort.
        }
      }
      throw new Error('Sentence offline shell: offline is off');
    }
    await activeSentenceShellWorker(registration);
  })();
  shellPrimePromise=attempt;
  attempt.catch(()=>{if(shellPrimePromise===attempt)shellPrimePromise=undefined;});
  return attempt;
}

/** Test seam: forget this page load's prime. */
export function resetSentenceOfflineShellForTest():void {
  shellPrimePromise=undefined;
}
