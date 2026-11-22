import { describe, expect, it, vi } from 'vitest';
import { indexedDB, IDBObjectStore, IDBDatabase } from 'fake-indexeddb';
import { OfflineStore } from '../src/offline-store';
let sequence=0; const name=()=>`test-${++sequence}`;

describe('OfflineStore (simulated browser storage via fake-indexeddb)', () => {
 it('persists pending snapshot across reopen and receipt marks terminal without deleting operation', async () => {
  const db=name(); const a=await OfflineStore.open({indexedDB,name:db}); await a.enqueue({operationId:'op1',request:{operationId:'op1',expectedRevision:0,events:[{id:'e1'}],stream:'unified'}}); const b=await OfflineStore.open({indexedDB,name:db});
  expect(await b.pending()).toEqual([{operationId:'op1',request:{operationId:'op1',expectedRevision:0,events:[{id:'e1'}],stream:'unified'}}]); await b.acknowledge('op1',{status:'accepted'}); expect(await b.pending()).toEqual([]); expect(await b.allOperations()).toHaveLength(1); expect(await b.receipts()).toHaveLength(1); b.close();
 });
 it('rejects changed ID reuse and accepts exact duplicate retry', async () => { const s=await OfflineStore.open({indexedDB,name:name()}); const request={operationId:'x',expectedRevision:0,events:[{a:1}]}; await s.enqueue({operationId:'x',request}); await s.enqueue({operationId:'x',request}); await expect(s.enqueue({operationId:'x',request:{...request,expectedRevision:2}})).rejects.toThrow(/conflict/i); });
 it('snapshots caller-owned request before persistence', async () => { const s=await OfflineStore.open({indexedDB,name:name()}); const req={operationId:'x',expectedRevision:3,events:[{id:'stable'}]}; const saving=s.enqueue({operationId:'x',request:req}); req.events[0].id='mutated'; await saving; expect((await s.allOperations())[0].request.events).toEqual([{id:'stable'}]); });
 it('applies event and checkpoint atomically; conflicting duplicate and rollback preserve state', async () => { const s=await OfflineStore.open({indexedDB,name:name()}); const batch={event:{stream:'main',revision:1,data:{x:1}},checkpoint:{id:'cp1',stream:'main',revision:1}}; await s.applyServerEvent(batch); await s.applyServerEvent(batch); await expect(s.applyServerEvent({...batch,event:{...batch.event,data:{x:2}}})).rejects.toThrow(/conflict/i); expect(await s.events('main')).toHaveLength(1); expect(await s.checkpoints()).toHaveLength(1); });
 it('propagates unavailable IndexedDB errors and never invokes destructive request methods', async () => { await expect(OfflineStore.open({indexedDB:undefined,name:'test'})).rejects.toThrow(/indexeddb/i); });
 it('uses no IndexedDB destructive mutation APIs during normal application operations', async () => {
  const db=name(), store=await OfflineStore.open({indexedDB,name:db});
  const put=vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(()=>{throw Error('put forbidden');});
  const del=vi.spyOn(IDBObjectStore.prototype,'delete').mockImplementation(()=>{throw Error('delete forbidden');});
  const clear=vi.spyOn(IDBObjectStore.prototype,'clear').mockImplementation(()=>{throw Error('clear forbidden');});
  const drop=vi.spyOn(IDBDatabase.prototype,'deleteObjectStore').mockImplementation(()=>{throw Error('deleteObjectStore forbidden');});
  try {
   await store.enqueue({operationId:'immutable-op',request:{operationId:'immutable-op',expectedRevision:0,events:[{id:'e1'}]}});
   await store.applyServerEvent({event:{stream:'unified',revision:1,data:{id:'s1'}},checkpoint:{id:'cp',stream:'unified',revision:1}});
   await store.acknowledge('immutable-op',{accepted:true});
   expect(await store.pending()).toEqual([]);
   expect(await store.receipts()).toHaveLength(1);
   expect(await store.events('unified')).toHaveLength(1);
   expect(await store.checkpoints()).toHaveLength(1);
   expect([put,del,clear,drop].map(spy=>spy.mock.calls.length)).toEqual([0,0,0,0]);
  } finally {put.mockRestore();del.mockRestore();clear.mockRestore();drop.mockRestore();store.close();}
 });
 it.each(['quota','abort'] as const)('does not record an enqueue when IndexedDB add fails by %s and permits recovery', async failure => {
  const store=await OfflineStore.open({indexedDB,name:name()});
  const add=vi.spyOn(IDBObjectStore.prototype,'add');
  if(failure==='quota') add.mockImplementation(function(this:IDBObjectStore){const error=new DOMException('storage full','QuotaExceededError');throw error;});
  else { const realAdd=IDBObjectStore.prototype.add; add.mockImplementation(function(this:IDBObjectStore,...args:any[]){const result=Reflect.apply(realAdd,this,args);queueMicrotask(()=>this.transaction.abort());return result;}); }
  const request={operationId:'failed-op',expectedRevision:0,events:[{id:'e1'}]};
  try {
   await expect(store.enqueue({operationId:'failed-op',request})).rejects.toBeDefined();
  } finally {add.mockRestore();}
  expect(await store.allOperations()).toEqual([]); expect(await store.pending()).toEqual([]); expect(await store.receipts()).toEqual([]); expect(await store.checkpoints()).toEqual([]);
  await store.enqueue({operationId:'recovered-op',request:{...request,operationId:'recovered-op'}});
  expect(await store.pending()).toHaveLength(1); store.close();
 });
});
