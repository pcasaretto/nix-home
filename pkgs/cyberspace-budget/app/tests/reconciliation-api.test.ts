import { describe, expect, it } from 'vitest';
// @ts-ignore
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';
// @ts-ignore
import { DatabaseSync } from 'node:sqlite';

describe('reconciliation HTTP API',()=>{it('previews and approves immutable evidence, lists snapshot-bound records and replays after restart',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'recon-api-')),dbPath=join(dir,'db.sqlite'),auth={Authorization:'Bearer secret','Content-Type':'application/json'};let api=createApiServer({dbPath,token:'secret'});
 const start=async()=>{await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));return `http://127.0.0.1:${(api.address() as any).port}`};let base=await start();const post=(path:string,b:any)=>fetch(base+path,{method:'POST',headers:auth,body:JSON.stringify(b)});
 try{await post('/api/unified/events',{operationId:'seed',expectedRevision:0,events:[{id:'purchase',type:'card-purchase',effectiveDate:'2026-02-01',recordedAt:'2026-02-01T00:00:00Z',account:'visa',amount:1200,category:'food'}]});
 const request={account:'visa',cutoff:'2026-02-28',statementLiabilityMinor:1200,includedTransactionIds:['purchase'],completeHistory:true};const previewResponse=await post('/api/unified/reconciliation/preview',request);expect(previewResponse.status).toBe(200);const preview=await previewResponse.json();expect(preview.statementBalanceMinor).toBe(-1200);
 const approve={...request,operationId:'approve-1',sourceRevision:1,preview};const result=await post('/api/unified/reconciliation/approve',approve);expect(result.status).toBe(201);const receipt=await result.json();expect(receipt.eventCount).toBe(0);
 expect((await (await fetch(base+'/api/unified/reconciliation',{headers:auth})).json()).records[0].status).toBe('snapshot-bound');
 const db=new DatabaseSync(dbPath);expect(db.prepare("select count(*) n from events where stream='unified'").get().n).toBe(1);db.close();
 await new Promise<void>(r=>api.close(()=>r()));api=createApiServer({dbPath,token:'secret'});base=await start();expect(await (await post('/api/unified/reconciliation/approve',approve)).json()).toEqual(receipt);
 const changed=await post('/api/unified/reconciliation/approve',{...approve,account:'other'});expect(changed.status).toBe(409);
 }finally{await new Promise<void>(r=>api.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});
it('rejects mismatch, stale revisions, forged previews, bad IDs, and unsupported history without writes',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'recon-invalid-')),dbPath=join(dir,'db.sqlite'),api=createApiServer({dbPath,token:'secret'});await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${(api.address() as any).port}`,headers={Authorization:'Bearer secret','Content-Type':'application/json'};
 const post=(path:string,b:any)=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(b)});
 try{
 await post('/api/unified/events',{operationId:'seed2',expectedRevision:0,events:[{id:'p',type:'card-purchase',effectiveDate:'2026-02-01',recordedAt:'2026-02-01T00:00:00Z',account:'visa',amount:1200,category:'food'}]});
 const request={account:'visa',cutoff:'2026-02-28',statementLiabilityMinor:1200,includedTransactionIds:['p'],completeHistory:true};
 const preview=(await (await post('/api/unified/reconciliation/preview',request)).json());
 const snapshot=()=>{const db=new DatabaseSync(dbPath);try{return {events:db.prepare('select count(*) n from events').get().n,receipts:db.prepare('select count(*) n from operation_receipts').get().n,revision:db.prepare('select coalesce(max(revision),0) n from events').get().n}}finally{db.close()}};
 const before=snapshot();
 for(const body of [
  {...request,operationId:'mismatch',sourceRevision:1,preview:{...preview,statementBalanceMinor:-1100,reconcilable:true}},
  {...request,operationId:'stale',sourceRevision:0,preview},
  {...request,operationId:'forged',sourceRevision:1,preview:{...preview,includedEventIds:[],excludedEventIds:['p']}},
  {...request,operationId:'unknown',sourceRevision:1,includedTransactionIds:['missing'],preview},
 ]) expect((await post('/api/unified/reconciliation/approve',body)).status).toBeGreaterThanOrEqual(400);
 expect((await post('/api/unified/reconciliation/preview',{...request,completeHistory:false})).status).toBe(400);
 expect(snapshot()).toEqual(before);
 }finally{await new Promise<void>(r=>api.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});});
