import 'fake-indexeddb/auto';
import {openDB, deleteDB} from 'idb';
import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {closeEventStore,getSessionCheckpointStore,loadAllRaw} from './events';
import {setActiveAccountId,eventDatabaseName} from './localNamespace';
import type {CheckpointEnvelope} from './checkpointIdentity';
let account:string, dbName:string;
const history={id:'0000000TST' + '0000000000000008',device:'0000000TST' + '0000000000000005',type:'review',concept:'previous-word',lang:'fi',mode:'typed',rating:4,ts:'2026-09-05T12:00:00.000Z',synced:false};
function checkpoint():CheckpointEnvelope{const now=Date.now();return {schema:1,id:'saved-checkpoint',product:'lab',accountId:account,language:'fi',lessonId:'lesson:fi',mode:'learn',contentVersion:'v1',planFingerprint:'frozen',revision:0,createdAt:now,updatedAt:now,expiresAt:now+604800000,status:'active',state:{draft:'kept answer'}};}
beforeEach(async()=>{await closeEventStore().catch(()=>{});account='startup-'+crypto.randomUUID();setActiveAccountId(account);dbName=eventDatabaseName();});
afterEach(async()=>{vi.restoreAllMocks();await closeEventStore().catch(()=>{});await deleteDB(dbName);setActiveAccountId('anonymous');});
async function seed(version=3){const db=await openDB(dbName,version,{upgrade(d){const events=d.createObjectStore('events',{keyPath:'id'});events.createIndex('by-concept','concept');events.createIndex('by-ts','ts');if(version===3)d.createObjectStore('sessionCheckpoints',{keyPath:'key'});}});await db.add('events',history);db.close();}
it('retries a rejected database-open promise without closing or losing the saved session',async()=>{
 await seed();const saved=checkpoint();await getSessionCheckpointStore().commit({checkpoint:saved,expectedRevision:null,operationId:'saved',events:[]});await closeEventStore();
 const original=indexedDB.open.bind(indexedDB);vi.spyOn(indexedDB,'open').mockImplementationOnce((name)=>original(name,2));
 await expect(getSessionCheckpointStore().read(saved)).rejects.toMatchObject({name:'VersionError'});
 await expect(getSessionCheckpointStore().read(saved)).resolves.toEqual(saved);
 expect(await loadAllRaw()).toEqual([history]);
});
it('retries an aborted v2-to-current migration, preserving all prior events and rolling back the new store',async()=>{
 await seed(2);const original=IDBDatabase.prototype.createObjectStore;
 const spy=vi.spyOn(IDBDatabase.prototype,'createObjectStore').mockImplementation(function(this:IDBDatabase,name,options){const store=original.call(this,name,options);if(name==='sessionCheckpoints')queueMicrotask(()=>store.transaction.abort());return store;});
 await expect(loadAllRaw()).rejects.toMatchObject({name:'AbortError'});spy.mockRestore();
 const old=await openDB(dbName,2);expect(old.version).toBe(2);expect(old.objectStoreNames.contains('sessionCheckpoints')).toBe(false);expect(await old.getAll('events')).toEqual([history]);old.close();
 await expect(loadAllRaw()).resolves.toEqual([history]);
 const upgraded=await openDB(dbName);expect(upgraded.version).toBe(6);expect(upgraded.objectStoreNames.contains('sessionCheckpoints')).toBe(true);expect(await upgraded.count('sessionCheckpoints')).toBe(0);upgraded.close();
});
it('closing after an open failure completes cleanly without needing a database handle',async()=>{
 await seed();const original=indexedDB.open.bind(indexedDB);vi.spyOn(indexedDB,'open').mockImplementationOnce(name=>original(name,2));
 await expect(loadAllRaw()).rejects.toMatchObject({name:'VersionError'});
 await expect(closeEventStore()).resolves.toBeUndefined();
 expect(await loadAllRaw()).toEqual([history]);
});
it('a synchronous storage denial cannot create a checkpoint or credit',async()=>{
 await seed();const saved=checkpoint();const spy=vi.spyOn(indexedDB,'open').mockImplementation(()=>{throw new DOMException('Storage denied','SecurityError');});
 await expect(getSessionCheckpointStore().commit({checkpoint:saved,expectedRevision:null,operationId:'denied',events:[history as any]})).rejects.toMatchObject({name:'SecurityError'});spy.mockRestore();
 const db=await openDB(dbName,3);expect(await db.count('sessionCheckpoints')).toBe(0);expect(await db.getAll('events')).toEqual([history]);db.close();
});
