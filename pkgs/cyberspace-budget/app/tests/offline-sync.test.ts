import { describe, expect, it, vi } from 'vitest';
import { indexedDB } from 'fake-indexeddb';
import { OfflineStore } from '../src/offline-store';
import { createOfflineSync } from '../src/offline-sync';
import { SQLiteEventRepository } from '../src/event-repository';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let n=0; const opts={indexedDB,name:()=>`sync-${++n}`};

describe('offline sync coordinator',()=>{
 it('retries the byte-identical stored request after SQLite commits but the response is lost',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'offline-retry-')), path=join(dir,'events.sqlite'), name=opts.name(), operationId='lost-response-op';
  const repo=new SQLiteEventRepository(path); let calls=0; const delivered:string[]=[];
  const transport={bootstrap:async()=>({databaseId:'sqlite-test',scannedThrough:0,hasMore:false,events:[]}),push:async(request:any)=>{calls++;delivered.push(JSON.stringify(request));const receipt=repo.append(request);if(calls===1)throw Error('network failed after commit');return {receipt,events:repo.readStream('unified').map(e=>({stream:'unified',revision:e.revision as number,data:e,operationId})),cursor:repo.revision,databaseId:'sqlite-test'};},pull:async()=>({databaseId:'sqlite-test',events:[],scannedThrough:repo.revision,hasMore:false})};
  try {
   const first=await OfflineStore.open({indexedDB,name}); const coordinator=createOfflineSync({store:first,transport,origin:'https://example.test',identity:'budget-a',newId:()=>operationId});
   await coordinator.enqueue({id:'economic-event',operationId,kind:'income',amountMinor:12500});
   await expect(coordinator.sync()).rejects.toThrow('network failed after commit'); expect(repo.revision).toBe(1); first.close();
   const reopened=await OfflineStore.open({indexedDB,name}); const retry=createOfflineSync({store:reopened,transport,origin:'https://example.test',identity:'budget-a',newId:()=>{throw Error('must retry stored operation');}});
   await retry.sync();
   expect(calls).toBe(2); expect(delivered[1]).toBe(delivered[0]);
   const request=JSON.parse(delivered[0]); expect(request).toMatchObject({operationId,expectedRevision:0});
   expect(repo.readStream('unified')).toHaveLength(1); expect(repo.readStream('unified')[0]).toMatchObject({id:'economic-event',amountMinor:12500});
   expect(repo.readOperation(operationId)?.receipt).toMatchObject({operationId,eventCount:1,firstRevision:1,lastRevision:1});
   expect(await reopened.pending()).toEqual([]); expect(await reopened.receipts()).toHaveLength(1); expect((await reopened.receipts())[0].receipt).toMatchObject({operationId,eventCount:1});
   reopened.close();
  } finally {repo.close();rmSync(dir,{recursive:true,force:true});}
 });
 it('retries a frozen operation with exact identity after lost acknowledgment; stores authoritative events',async()=>{
  const name=opts.name(), store=await OfflineStore.open({indexedDB,name}); let calls=0; const transport={bootstrap:async()=>({databaseId:'db',scannedThrough:0,hasMore:false,events:[]}),push:async(p:any)=>{calls++;expect(p.operationId).toBe('op');expect(p.expectedRevision).toBe(0);if(calls===1)throw Error('lost ack');return {receipt:{operationId:'op',firstRevision:1,lastRevision:1,eventCount:1},events:[{stream:'unified',revision:1,data:{x:1}}],cursor:1};},pull:async()=>({databaseId:'db',events:[],scannedThrough:1,hasMore:false})};
  const c=createOfflineSync({store,transport,origin:'https://example.test',identity:'budget-a',newId:()=> 'op'});await c.enqueue({event:{id:'x'}});await expect(c.sync()).rejects.toThrow('lost ack');await c.sync();expect(calls).toBe(2);expect(await store.pending()).toEqual([]);expect(await store.events('unified')).toHaveLength(1);store.close();
 });
 it('retains work on auth and blocks conflicts without rebasing dependent operations',async()=>{const store=await OfflineStore.open({indexedDB,name:opts.name()});const push=vi.fn().mockRejectedValueOnce(Object.assign(Error('unauthorized'),{status:401})).mockRejectedValue(Object.assign(Error('conflict'),{status:409}));const c=createOfflineSync({store,transport:{bootstrap:async()=>({databaseId:'db',scannedThrough:0,hasMore:false,events:[]}),push,pull:async()=>({databaseId:'db',events:[],scannedThrough:0,hasMore:false})},origin:'https://example.test',identity:'budget-a',newId:(()=>{let i=0;return()=>`op${++i}`})()});await c.enqueue({event:{id:'a'}});await c.enqueue({event:{id:'b'}});await expect(c.sync()).rejects.toMatchObject({status:401});expect(await store.pending()).toHaveLength(2);await expect(c.sync()).rejects.toMatchObject({status:409});expect(push).toHaveBeenCalledTimes(2);expect(push.mock.calls[1][0].expectedRevision).toBe(0);expect(await store.pending()).toHaveLength(2);store.close();});
});
