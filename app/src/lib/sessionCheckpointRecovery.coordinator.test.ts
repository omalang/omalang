import 'fake-indexeddb/auto';
import {openDB} from 'idb';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {closeEventStore} from './events';
import {eventDatabaseName,setActiveAccountId} from './localNamespace';
import {inspectLearnResume,discardLearnSlot} from './sessionCheckpointRuntime';
import {createCheckpointStore,type CheckpointDatabase} from './checkpointStore';
import type {CheckpointContext} from './checkpointIdentity';
import {PRODUCT} from './product';

afterEach(async()=>{vi.restoreAllMocks();await closeEventStore();setActiveAccountId('anonymous');});
describe('Checkpoint recovery lifecycle',()=>{
 it('retains the opaque malformed token between the exported inspect and discard calls',async()=>{
  const accountId='recovery-runtime-'+crypto.randomUUID();setActiveAccountId(accountId);
  const name=eventDatabaseName();
  const seed=await openDB(name,3,{upgrade(d){const events=d.createObjectStore('events',{keyPath:'id'});events.createIndex('by-concept','concept');events.createIndex('by-ts','ts');d.createObjectStore('sessionCheckpoints',{keyPath:'key'});}});
  const key=JSON.stringify([PRODUCT.id,accountId,'fi','family:fi','learn']);
  await seed.put('sessionCheckpoints',{key,checkpoint:null,note:'malformed fixture'});
  seed.close();
   const inspected=await inspectLearnResume({language:'fi',lessonId:'family:fi',contentVersion:'fixture-version',availableMembers:[]});
   if(inspected.kind!=='recovery')throw Error('Expected recovery');
   expect(inspected.reason).toBe('malformed');
   expect(await discardLearnSlot({language:'fi',lessonId:'family:fi',token:inspected.token})).toEqual({kind:'retired'});
  const db=await openDB(name);
  try{
   expect(await db.get('sessionCheckpoints',key)).toBeUndefined();
   expect(await db.count('events')).toBe(0);
  }finally{db.close();}
 });
 it('rejects retirement if the account changes while the row read is pending',async()=>{
  const context:CheckpointContext={product:'lab',accountId:'a',language:'fi',lessonId:'family:fi',mode:'learn',contentVersion:'v1',planFingerprint:'p1'};
  let owner={product:'lab',accountId:'a'};
  const db=await openDB<CheckpointDatabase>('retire-owner-'+crypto.randomUUID(),1,{upgrade(d){d.createObjectStore('events',{keyPath:'id'});d.createObjectStore('sessionCheckpoints',{keyPath:'key'});}});
  const store=createCheckpointStore({database:async()=>db,owner:()=>owner,onEventsCommitted:()=>{}});
  const key=JSON.stringify(['lab','a','fi','family:fi','learn']);
  const row={key,checkpoint:null,note:'must remain'};
  try{
   await db.put('sessionCheckpoints',row as never);const inspected=await store.inspectSlot(context);
   if(inspected.kind!=='malformed')throw Error('Expected malformed');
   const original=IDBObjectStore.prototype.get;
   vi.spyOn(IDBObjectStore.prototype,'get').mockImplementation(function(this:IDBObjectStore,query){const request=original.call(this,query);if(this.name==='sessionCheckpoints')owner={product:'lab',accountId:'b'};return request;});
   await expect(store.retireSlot({context,token:inspected.token,disposition:'discarded'})).rejects.toThrow(/owner/i);
   vi.restoreAllMocks();expect(await db.get('sessionCheckpoints',key)).toEqual(row);
  }finally{vi.restoreAllMocks();db.close();}
 });
});
