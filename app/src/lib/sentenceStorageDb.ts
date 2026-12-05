import { openDB, type IDBPDatabase } from 'idb';

let opening: Promise<IDBPDatabase> | undefined;
const pinned = new Set<string>();
export function pinSentenceObjects(hashes: string[]) { pinned.clear();for(const hash of hashes)pinned.add(hash); }
/** Test seam: the objects the cache trim must keep. */
export function pinnedSentenceObjects(): string[] { return [...pinned]; }
export function sentenceDb() {
  return opening ??= openDB('polku-sentence-content-v3', 1, {
    upgrade(db) {
      for (const name of ['objects', 'cardPostings', 'sentenceMeta', 'directories', 'releases', 'downloads', 'candidateOrder', 'sessions']) db.createObjectStore(name);
    },
    terminated() { opening = undefined; },
    blocking() { void opening?.then(db => db.close()); opening = undefined; },
  }).catch(error => { opening = undefined; throw error; });
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('');
}

export async function compress(bytes: Uint8Array): Promise<Blob | undefined> {
  if (typeof CompressionStream === 'undefined') return undefined;
  return new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
}

/**
 * The largest sentence object the app accepts, fetched or cached. Raised from
 * 96 KiB to 128 KiB (2026-09-27) because fi's packed weights object reached
 * the old limit; the release build keeps its own per-kind limits. A release
 * may only use the room once this has deployed: older clients reject it.
 */
export const MAX_SENTENCE_OBJECT_BYTES = 128 * 1024;

export async function readObject(hash: string): Promise<Uint8Array | undefined> {
  try {
    const db = await sentenceDb();
    const blob: Blob | undefined = await db.get('objects', hash);
    if (!blob || typeof DecompressionStream === 'undefined') return undefined;
    const bytes = new Uint8Array(await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    if (bytes.byteLength > MAX_SENTENCE_OBJECT_BYTES || await sha256(bytes) !== hash) {
      await db.delete('objects', hash);
      return undefined;
    }
    void db.put('downloads',{size:blob.size,touched:Date.now()},hash).catch(()=>{});
    return bytes;
  } catch { return undefined; }
}

export async function saveObject(hash: string, bytes: Uint8Array): Promise<boolean> {
  if(await sha256(bytes)!==hash)throw new Error('Cannot persist unverified sentence object');
  const blob = await compress(bytes);
  if (!blob) return false; // On-demand mode on browsers without a gzip codec.
  async function write() {
    const db = await sentenceDb();
    const tx = db.transaction(['objects', 'downloads'], 'readwrite');
    // A refused put (WebKit refuses the Blob) aborts the transaction, and idb's
    // `done` rejects too: awaited together, every rejection is handled, so a
    // refusal stays a quiet fallback instead of an unhandled AbortError.
    await Promise.all([
      tx.objectStore('objects').put(blob, hash),
      tx.objectStore('downloads').put({size:blob!.size,touched:Date.now()}, hash),
      tx.done,
    ]);
  }
  try {await trimSentenceCache(blob.size);await write();return true;}
  catch {
    // Evict once and retry once. This database never contains event history.
    try{await trimSentenceCache(4*1024*1024,true);await write();return true;}catch{return false;}
  }
}

/** Which of these objects the store holds. Presence only: readObject still checks each one when it is read. */
export async function hasObjects(hashes: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  if (hashes.length === 0) return found;
  const db = await sentenceDb();
  const tx = db.transaction('objects');
  await Promise.all([
    ...hashes.map(async hash => { if (await tx.store.getKey(hash) !== undefined) found.add(hash); }),
    tx.done,
  ]);
  return found;
}

/**
 * Stores several sentence objects in one transaction, all or none (the pack
 * loader, App P2). Each must hash to its key and fit MAX_SENTENCE_OBJECT_BYTES.
 * Trims the cache once for their total, and evicts once and retries once, as
 * saveObject does. 'unsupported': no gzip codec in either direction (readObject
 * could never read the object back); 'refused': no room, or the browser
 * refused the write or the database. Every issued request and the transaction
 * have settled before it answers or retries.
 */
export async function saveObjects(objects: readonly { hash: string; bytes: Uint8Array }[]): Promise<'stored' | 'unsupported' | 'refused'> {
  if (objects.length === 0) return 'stored';
  for (const object of objects) {
    if (object.bytes.byteLength > MAX_SENTENCE_OBJECT_BYTES || await sha256(object.bytes) !== object.hash) {
      throw new Error('Cannot persist unverified sentence object');
    }
  }
  if (typeof DecompressionStream === 'undefined') return 'unsupported';
  const blobs: Blob[] = [];
  for (const object of objects) {
    const blob = await compress(object.bytes);
    if (!blob) return 'unsupported';
    blobs.push(blob);
  }
  const total = blobs.reduce((sum, blob) => sum + blob.size, 0);
  async function write() {
    const db = await sentenceDb();
    const tx = db.transaction(['objects', 'downloads'], 'readwrite');
    const touched = Date.now();
    const requests: Promise<unknown>[] = [];
    try {
      objects.forEach((object, index) => {
        requests.push(tx.objectStore('objects').put(blobs[index], object.hash));
        requests.push(tx.objectStore('downloads').put({ size: blobs[index].size, touched }, object.hash));
      });
    } catch (error) {
      // A put that throws while it is being queued (DataCloneError) does not
      // abort the transaction by itself: abort it, so no earlier put commits.
      try { tx.abort(); } catch { /* transaction already finished */ }
      await Promise.allSettled([...requests, tx.done]);
      throw error;
    }
    const settled = await Promise.allSettled([...requests, tx.done]);
    const failed = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
  try { await trimSentenceCache(total); await write(); return 'stored'; }
  catch {
    try { await trimSentenceCache(Math.max(total, 4 * 1024 * 1024), true); await write(); return 'stored'; } catch { return 'refused'; }
  }
}

async function trimSentenceCache(incoming:number,forced=false):Promise<void>{
  const db=await sentenceDb();
  const estimate=await globalThis.navigator?.storage?.estimate?.().catch(()=>({quota:undefined,usage:undefined}));
  const cap=Math.min(256*1024*1024,estimate?.quota?Math.floor(estimate.quota*.2):256*1024*1024);
  if(incoming>cap)throw new DOMException('Sentence cache quota is insufficient','QuotaExceededError');
  let size=0;const oldest:{hash:string;size:number;touched:number}[]=[];
  let cursor=await db.transaction('downloads').store.openCursor();
  while(cursor){const value=cursor.value as {size?:number;touched?:number};size+=value?.size??0;
    if(!pinned.has(String(cursor.key))){oldest.push({hash:String(cursor.key),size:value?.size??0,touched:value?.touched??0});oldest.sort((a,b)=>a.touched-b.touched);if(oldest.length>128)oldest.pop();}
    cursor=await cursor.continue();
  }
  let needed=forced?incoming:Math.max(0,size+incoming-cap);
  if(estimate?.quota&&estimate.usage&&estimate.usage>estimate.quota*.8)needed=Math.max(needed,incoming);
  if(!needed)return;
  const tx=db.transaction(['objects','downloads'],'readwrite');
  for(const item of oldest){await tx.objectStore('objects').delete(item.hash);await tx.objectStore('downloads').delete(item.hash);needed-=item.size;if(needed<=0)break;}
  await tx.done;
}
