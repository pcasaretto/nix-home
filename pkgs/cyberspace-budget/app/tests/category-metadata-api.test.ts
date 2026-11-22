import { describe, expect, it } from 'vitest';
// @ts-ignore Node built-ins available at runtime.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';

describe('category metadata API', () => {
 it('authenticates metadata reads and appends validated batches idempotently at the global revision', async () => {
  const dir=mkdtempSync(join(tmpdir(),'category-metadata-')), dbPath=join(dir,'db.sqlite');
  const api=createApiServer({dbPath,token:'secret'}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`, headers={Authorization:'Bearer secret','Content-Type':'application/json'};
  const batch={operationId:'metadata-1',expectedRevision:0,events:[{id:'g1',type:'group-created',groupId:'home',name:'Home',order:0},{id:'c1',type:'category-created',categoryId:'food',name:'Food',groupId:'home',order:0}]};
  try {
   expect((await fetch(base+'/api/category-metadata')).status).toBe(401);
   const first=await fetch(base+'/api/category-metadata/events',{method:'POST',headers,body:JSON.stringify(batch)}); expect(first.status).toBe(201); const receipt=await first.json();
   await expect((await fetch(base+'/api/category-metadata/events',{method:'POST',headers,body:JSON.stringify(batch)})).json()).resolves.toEqual(receipt);
   expect(await (await fetch(base+'/api/category-metadata',{headers})).json()).toMatchObject({revision:2,groups:[{id:'home',name:'Home'}],categories:[{id:'food',groupId:'home'}]});
   expect((await fetch(base+'/api/category-metadata/events',{method:'POST',headers,body:JSON.stringify({...batch,operationId:'bad-ref',expectedRevision:2,events:[{id:'bad',type:'category-created',categoryId:'bad',name:'Bad',groupId:'missing',order:0}]})})).status).toBe(400);
   expect((await fetch(base+'/api/category-metadata/events',{method:'POST',headers,body:JSON.stringify({...batch,operationId:'stale',expectedRevision:0})})).status).toBe(409);
  } finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
});
