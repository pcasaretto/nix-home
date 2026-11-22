import { describe, expect, it } from 'vitest';
import { indexedDB } from 'fake-indexeddb';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';
import { SQLiteEventRepository } from '../src/event-repository.js';
import { OfflineStore } from '../src/offline-store.js';
import { createHttpSyncTransport, createOfflineSync } from '../src/offline-sync.js';
import { createOfflineRegister } from '../src/offline-register.js';

let seq=0; const idbName=()=>`sync-http-adapter-${++seq}`;
async function listen(server:any){await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${server.address().port}`;}
async function close(server:any){await new Promise<void>(resolve=>server.close(()=>resolve()));}

describe('HTTP offline sync adapter',()=>{
 it('normalizes real flat HTTP feed events before offline register projection',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'sync-flat-event-')),dbPath=join(dir,'db.sqlite'),name=idbName();
  const repo=new SQLiteEventRepository(dbPath);repo.append({operationId:'seed-operation',expectedRevision:0,stream:'unified',events:[{id:'real-purchase',type:'card-purchase',effectiveDate:'2026-11-09',recordedAt:'2026-11-09T12:00:00Z',account:'visa',category:'food',amount:450,operationId:'seed-operation',stream:'unified'}]});repo.close();
  const server=createApiServer({dbPath,token:'sync-secret'}),base=await listen(server),store=await OfflineStore.open({indexedDB,name});
  try{const transport=createHttpSyncTransport(base,'sync-secret'),register=createOfflineRegister({store,transport,origin:base,identity:'owner-budget'});const snapshot=await register.bootstrap();expect(snapshot.projection.liabilities.visa).toBe(450);expect(await store.events('unified')).toEqual([{stream:'unified',revision:1,data:{id:'real-purchase',type:'card-purchase',effectiveDate:'2026-11-09',recordedAt:'2026-11-09T12:00:00Z',account:'visa',category:'food',amount:450}}]);const pushed=await transport.push({operationId:'local-operation',expectedRevision:1,stream:'unified',events:[{id:'real-opening',type:'cash-opening',effectiveDate:'2026-11-09',recordedAt:'2026-11-09T13:00:00Z',account:'bank',amount:1000}]});expect(pushed.events).toEqual([{stream:'unified',revision:2,data:{id:'real-opening',type:'cash-opening',effectiveDate:'2026-11-09',recordedAt:'2026-11-09T13:00:00Z',account:'bank',amount:1000}}]);}
  finally{store.close();await close(server);rmSync(dir,{recursive:true,force:true});}
 });
 it('pins database identity and pulls authoritative events across empty filtered global ranges and restart',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'sync-adapter-')),dbPath=join(dir,'db.sqlite'),name=idbName(),repo=new SQLiteEventRepository(dbPath);
  for(let i=0;i<225;i++){
   const stream=i<120?'card':i%3===0?'cash':'unified',operationId=`op-${i}`,event:any={id:`e-${i}`,operationId};
   if(stream==='unified')Object.assign(event,{type:'category',effectiveDate:'2026-01-01',recordedAt:'2026-01-01T00:00:00Z'});
   repo.append({operationId,expectedRevision:repo.revision,stream,events:[event],...(stream==='unified'&&i%2===0?{evidence:{kind:'interleaved-evidence',sourceId:`source-${i}`}}:{})});
  }
  repo.close(); let server=createApiServer({dbPath,token:'sync-secret'}),base=await listen(server);
  try{
   const store=await OfflineStore.open({indexedDB,name});const adapter=createOfflineSync({store,transport:createHttpSyncTransport(base,'sync-secret'),origin:base,identity:'owner-budget'});
   await adapter.sync();const events=await store.events('unified');
   const verify=new SQLiteEventRepository(dbPath),expected=verify.readStream('unified');verify.close();
   expect(events.map(e=>e.revision)).toEqual(expected.map(e=>e.revision));expect(new Set(events.map(e=>e.revision)).size).toBe(events.length);
   expect((await store.checkpoints()).some(c=>c.revision===100)).toBe(true); expect((await store.checkpoints()).some(c=>c.revision===225)).toBe(true);store.close();
   await close(server);server=createApiServer({dbPath,token:'sync-secret'});base=await listen(server);
   const reopened=await OfflineStore.open({indexedDB,name}),again=createOfflineSync({store:reopened,transport:createHttpSyncTransport(base,'sync-secret'),origin:base,identity:'owner-budget'});await again.sync();
   expect(await reopened.events('unified')).toEqual(events);reopened.close();
  }finally{await close(server);rmSync(dir,{recursive:true,force:true});}
 },15000);
 it('refuses to mix a different server database in the pinned local namespace',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'sync-mismatch-')),a=createApiServer({dbPath:join(dir,'a.sqlite'),token:'sync-secret'}),b=createApiServer({dbPath:join(dir,'b.sqlite'),token:'sync-secret'}),name=idbName();let baseA=await listen(a),baseB=await listen(b),store=await OfflineStore.open({indexedDB,name});
  try{await createOfflineSync({store,transport:createHttpSyncTransport(baseA,'sync-secret'),origin:baseA,identity:'same-budget'}).sync();await expect(createOfflineSync({store,transport:createHttpSyncTransport(baseB,'sync-secret'),origin:baseA,identity:'same-budget'}).sync()).rejects.toThrow(/identity changed/i);expect((await store.checkpoints()).length).toBe(1);}
  finally{store.close();await close(a);await close(b);rmSync(dir,{recursive:true,force:true});}
 });
});
