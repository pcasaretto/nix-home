import { describe, expect, it } from 'vitest';
// @ts-ignore Node built-ins available at runtime.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';

describe('durable import history API',()=>{
 it('stores immutable register and plan rows across restart without changing ledger projection',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'import-history-')),dbPath=join(dir,'ledger.sqlite'),hash='a'.repeat(64);
  const token='secret',headers={Authorization:'Bearer secret','Content-Type':'application/json'};
  const baseline={operationId:'base',expectedRevision:0,events:[{id:'base-event',type:'imported-baseline',effectiveDate:'2026-01-01',recordedAt:'2026-01-01T00:00:00.000Z',sourceHash:hash,accounts:[{id:'checking',type:'checking',balance:9000}],categories:[{id:'food',available:7000}],cardPaymentReserves:{}}]};
  const launch=async()=>{const api=createApiServer({dbPath,token});await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));return {api,base:`http://127.0.0.1:${(api.address() as any).port}`};};
  const close=async(api:any)=>new Promise<void>(r=>api.close(()=>r()));
  try {
   let {api,base}=await launch();
   const post=(b:string,x:any)=>fetch(b+'/api/unified/events',{method:'POST',headers,body:JSON.stringify(x)});
   expect((await post(base,baseline)).status).toBe(201);
   const before=await (await fetch(base+'/api/unified/projection',{headers})).json();
   const batch={sourceHash:hash,kind:'Register',account:'checking',rows:[{sourceOrdinal:0,rawColumns:['date','payee','amount'],normalized:{date:'2026-01-02',payee:'Market',amountMinor:-125}} ,{sourceOrdinal:1,rawColumns:['2026-01-03','Cafe','-250'],normalized:{date:'2026-01-03',payee:'Cafe',amountMinor:-250}}]};
   expect((await fetch(base+'/api/import-history',{method:'POST',headers,body:JSON.stringify(batch)})).status).toBe(201);
   const plan={sourceHash:hash,kind:'Plan',account:null,rows:[{sourceOrdinal:0,rawColumns:['category','month','budgeted'],normalized:{category:'food',month:'2026-01',amountMinor:7000}}]};
   expect((await fetch(base+'/api/import-history',{method:'POST',headers,body:JSON.stringify(plan)})).status).toBe(201);
   const page=await (await fetch(base+'/api/import-history?kind=Register&account=checking&month=2026-01&limit=1',{headers})).json();
   expect(page).toMatchObject({total:2,hasMore:true,rows:[{sourceOrdinal:0,rawColumns:['date','payee','amount'],normalized:{date:'2026-01-02',payee:'Market',amountMinor:-125}}]});
   expect((await fetch(base+'/api/import-history',{method:'POST',headers,body:JSON.stringify(batch)})).status).toBe(201);
   expect((await fetch(base+'/api/import-history',{method:'POST',headers,body:JSON.stringify({...batch,rows:[{...batch.rows[0],normalized:{...batch.rows[0].normalized,amountMinor:-999}},batch.rows[1]]})})).status).toBe(409);
   const after=await (await fetch(base+'/api/unified/projection',{headers})).json();expect(after).toEqual(before);
   await close(api);({api,base}=await launch());
   expect((await (await fetch(base+'/api/import-history?limit=10',{headers})).json()).total).toBe(3);
   expect(await (await fetch(base+'/api/unified/projection',{headers})).json()).toEqual(before);
   await close(api);
  } finally {rmSync(dir,{recursive:true,force:true});}
 });
});
