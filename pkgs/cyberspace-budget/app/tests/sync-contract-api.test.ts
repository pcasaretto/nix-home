import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';
import { SQLiteEventRepository } from '../src/event-repository.js';

const auth={Authorization:'Bearer sync-secret','Content-Type':'application/json'};
describe('unified sync HTTP contract',()=>{
 it('scans interleaved global revisions deterministically and pages filtered-empty intervals',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'sync-http-')),dbPath=join(dir,'db.sqlite'); let server=createApiServer({dbPath,token:'sync-secret'});
  const start=async()=>{await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${(server.address() as any).port}`;}; let base=await start();
  const get=async(path:string,headers=auth)=>fetch(base+path,{headers});
  try {
   // Use repository appends for independent stream fixtures, matching the production global revision allocator.
   const repo=new SQLiteEventRepository(dbPath);
   repo.append({operationId:'legacy-1',expectedRevision:0,stream:'card',events:[{id:'legacy-1',operationId:'legacy-1'}]});
   repo.append({operationId:'cash-1',expectedRevision:1,stream:'cash',events:[{id:'cash-1',operationId:'cash-1'}]});
   repo.append({operationId:'unified-1',expectedRevision:2,stream:'unified',events:[{id:'u1',operationId:'unified-1',type:'category',effectiveDate:'2026-01-01',recordedAt:'2026-01-01T00:00:00Z'}]});
   repo.append({operationId:'evidence-1',expectedRevision:3,stream:'unified',events:[],evidence:{kind:'test-evidence'}});
   repo.append({operationId:'legacy-2',expectedRevision:3,stream:'card',events:[{id:'legacy-2',operationId:'legacy-2'}]});
   repo.append({operationId:'unified-2',expectedRevision:4,stream:'unified',events:[{id:'u2',operationId:'unified-2',type:'category',effectiveDate:'2026-01-02',recordedAt:'2026-01-02T00:00:00Z'}]});
   repo.close();
   const info=await (await get('/api/unified/sync-info')).json() as any;
   expect(info).toMatchObject({revision:5}); expect(info.dbId).toMatch(/^[0-9a-f-]{36}$/);expect(info.databaseId).toBe(info.dbId);
   expect((await get('/api/unified/sync-info',{})).status).toBe(401);
   const first=await (await get('/api/unified/sync?after=0&span=2&limit=10')).json() as any;
   expect(first).toMatchObject({scannedThrough:2,hasMore:true}); expect(first.events).toEqual([]);
   const second=await (await get('/api/unified/sync?after=first&span=2&limit=10')).status; expect(second).toBe(400);
   const page2=await (await get('/api/unified/sync?after=2&span=2&limit=10')).json() as any;
   expect(page2.scannedThrough).toBe(4); expect(page2.events.map((e:any)=>e.revision)).toEqual([3]);
   const page3=await (await get('/api/unified/sync?after=4&span=2&limit=10')).json() as any;
   expect(page3.scannedThrough).toBe(5); expect(page3.events.map((e:any)=>e.revision)).toEqual([5]); expect(page3.hasMore).toBe(false);
   expect((await get('/api/unified/events?after=0')).status).toBe(200);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(dir,{recursive:true,force:true});}
 });
});
