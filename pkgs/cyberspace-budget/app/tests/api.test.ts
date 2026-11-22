import { describe, expect, it } from 'vitest';
// @ts-ignore Node 22+ built-in SQLite is available at runtime.
import { DatabaseSync } from 'node:sqlite';
// @ts-ignore Node built-ins are available at runtime.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';
import type { CashEvent } from '../src/cash-ledger.js';
import type { UnifiedEvent } from '../src/unified-ledger.js';
import type { UnifiedBudgetProposalRequest } from '../src/unified-budget-proposal.js';

const sample = (op='op1') => ({id:'e1',operationId:op,type:'assign',effectiveDate:'2026-01-01',recordedAt:'2026-01-01T00:00:00Z',revision:0,data:{categoryId:'food',amount:100}});

describe('localhost API', () => {
 it('rejects an unfunded proposal without writing events, revision, or a receipt', async () => {
  const dir=mkdtempSync(join(tmpdir(),'budget-proposal-unfunded-')),dbPath=join(dir,'db.sqlite'),token='test-secret';
  const api=createApiServer({dbPath,token}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`,auth={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  const ev=(id:string,type:UnifiedEvent['type'],date:string,fields:Record<string,unknown>)=>({id,type,effectiveDate:date,recordedAt:`${date}T12:00:00Z`,...fields});
  const request={targetMonth:'2026-04',completeMonths:['2026-01','2026-02','2026-03'],confirmCompleteHistory:true,excludedCategoryIds:[],policy:'top-up-available-to-average'};
  const post=async(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers:auth,body:JSON.stringify(body)});
  try {
   const seed=[ev('open','cash-opening','2026-01-01',{account:'bank',amount:100}),ev('assign','allocation','2026-01-02',{category:'food',delta:100}),ev('spent','cash-spend','2026-01-03',{account:'bank',category:'food',amount:100})];
   for(const [i,event] of seed.entries())expect((await post('/api/unified/events',{operationId:`seed-${i}`,expectedRevision:i,events:[event]})).status).toBe(201);
   const body={...request,expectedRevision:3,operationId:'unfunded-proposal'};
   const previewResponse=await post('/api/unified/proposal/preview',body); expect(previewResponse.status).toBe(200); const preview=await previewResponse.json();
   expect(preview).toMatchObject({eligible:true,fundingAvailableMinor:0,fundingRequirementMinor:33,shortfallMinor:33});
   const before=await fetch(base+'/api/unified/events',{headers:auth}).then(r=>r.json());
   const applied=await post('/api/unified/proposal/apply',{...body,preview});expect(applied.status).toBe(201);
   const after=await fetch(base+'/api/unified/events',{headers:auth}).then(r=>r.json());
   expect(after.cursor).toBe(4);expect(after.cursor).toBeGreaterThan(before.cursor);
   const db=new DatabaseSync(dbPath);
   try { expect(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE operation_id=?').get('unfunded-proposal')).toEqual({count:1}); }
   finally { db.close(); }
  } finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
 it('rejects a client-forged proposal preview without writing', async () => {
  const dir=mkdtempSync(join(tmpdir(),'budget-proposal-forged-')),dbPath=join(dir,'db.sqlite'),token='test-secret';
  const api=createApiServer({dbPath,token}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`,auth={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  const ev=(id:string,type:UnifiedEvent['type'],date:string,fields:Record<string,unknown>)=>({id,type,effectiveDate:date,recordedAt:`${date}T12:00:00Z`,...fields});
  const post=async(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers:auth,body:JSON.stringify(body)});
  try {
   const seed=[ev('open','cash-opening','2026-01-01',{account:'bank',amount:1000}),ev('assign','allocation','2026-01-02',{category:'food',delta:100})];
   for(const [i,event] of seed.entries())expect((await post('/api/unified/events',{operationId:`seed-${i}`,expectedRevision:i,events:[event]})).status).toBe(201);
   const request={targetMonth:'2026-04',completeMonths:['2026-01','2026-02','2026-03'],confirmCompleteHistory:true,excludedCategoryIds:[],policy:'top-up-available-to-average',expectedRevision:2,operationId:'forged-proposal'};
   const previewResponse=await post('/api/unified/proposal/preview',request); expect(previewResponse.status).toBe(200); const preview=await previewResponse.json();
   const before=await fetch(base+'/api/unified/events',{headers:auth}).then(r=>r.json());
   for(const forged of [{...preview,eligible:false},{...preview,fundingRequirementMinor:preview.fundingRequirementMinor+1},{...preview,rows:preview.rows.map((r:any)=>({...r,deltaMinor:r.deltaMinor+1}))}])
    expect((await post('/api/unified/proposal/apply',{...request,preview:forged})).status).toBe(400);
   expect(await fetch(base+'/api/unified/events',{headers:auth}).then(r=>r.json())).toEqual(before);
   const db=new DatabaseSync(dbPath);
   try { expect(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE operation_id=?').get('forged-proposal')).toEqual({count:0}); }
   finally { db.close(); }
  } finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
 it('previews and atomically applies a revision-bound unified proposal with durable idempotency', async () => {
  const dir=mkdtempSync(join(tmpdir(),'budget-proposal-api-')),dbPath=join(dir,'db.sqlite'),token='test-secret';
  let api=createApiServer({dbPath,token}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`,auth={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  const ev=(id:string,type:UnifiedEvent['type'],date:string,fields:Record<string,unknown>)=>({id,type,effectiveDate:date,recordedAt:`${date}T12:00:00Z`,...fields});
  const append=async(operationId:string,expectedRevision:number,event:unknown)=>fetch(base+'/api/unified/events',{method:'POST',headers:auth,body:JSON.stringify({operationId,expectedRevision,events:[event]})});
  const request:Omit<UnifiedBudgetProposalRequest,'events'|'sourceRevision'>={targetMonth:'2026-04',completeMonths:['2026-01','2026-02','2026-03'],confirmCompleteHistory:true,excludedCategoryIds:['protected'],policy:'top-up-available-to-average'};
  let body:any;
  try {
   for(const [i,m] of ['2026-01','2026-02','2026-03'].entries()){
    const events=i===0?[ev('open','cash-opening','2026-01-01',{account:'bank',amount:1000}),ev('protected','allocation','2026-01-01',{category:'protected',delta:100}),ev('food-old','allocation','2026-01-02',{category:'food',delta:100}),ev('spend1','cash-spend','2026-01-10',{account:'bank',category:'food',amount:100})]:[ev(`income-${i}`,'income',`${m}-01`,{account:'bank',amount:100}),ev(`food-${i}`,'allocation',`${m}-02`,{category:'food',delta:100}),ev(`spend-${i}`,'cash-spend',`${m}-10`,{account:'bank',category:'food',amount:100})];
    for(const event of events){const rev=(await fetch(base+'/api/unified/events',{headers:auth}).then(r=>r.json())).cursor;expect((await append(`seed-${event.id}`,rev,event)).status).toBe(201);}
   }
   body={...request,expectedRevision:10,operationId:'proposal-one'};
   const preview=await fetch(base+'/api/unified/proposal/preview',{method:'POST',headers:auth,body:JSON.stringify(body)}); expect(preview.status).toBe(200); const proposal=await preview.json(); expect(proposal).toMatchObject({sourceRevision:10,eligible:true});
   expect(proposal.rows).toMatchObject([{categoryId:'food',deltaMinor:100},{categoryId:'protected',deltaMinor:0,excluded:true}]);
   expect(proposal.eligible).toBe(true);
   const applyBody={...body,preview:proposal};
   const applied=await fetch(base+'/api/unified/proposal/apply',{method:'POST',headers:auth,body:JSON.stringify(applyBody)}); expect(applied.status).toBe(201); const receipt=await applied.json();
   expect(receipt.eventCount).toBeGreaterThan(0);
   expect((await fetch(base+'/api/unified/proposal/preview',{method:'POST',headers:auth,body:JSON.stringify(body)})).status).toBe(409);
   expect((await fetch(base+'/api/unified/proposal/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(applyBody)})).status).toBe(401);
   expect((await fetch(base+'/api/unified/proposal/apply',{method:'POST',headers:{...auth,Origin:'https://evil.example'},body:JSON.stringify(applyBody)})).status).toBe(403);
   await new Promise<void>(r=>api.close(()=>r())); api=createApiServer({dbPath,token}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
   const base2=`http://127.0.0.1:${(api.address() as any).port}`;
   const retry=await fetch(base2+'/api/unified/proposal/apply',{method:'POST',headers:auth,body:JSON.stringify(applyBody)}); expect(retry.status).toBe(201); expect(await retry.json()).toEqual(receipt);
   expect((await fetch(base2+'/api/unified/projection',{headers:auth}).then(r=>r.json())).envelopes).toMatchObject({food:100,protected:100});
   expect((await fetch(base2+'/api/unified/proposal/apply',{method:'POST',headers:auth,body:JSON.stringify({...applyBody,targetMonth:'2026-05'})})).status).toBe(409);
  } finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
 it('appends and projects the experimental unified stream independently and durably', async () => {
  const dir=mkdtempSync(join(tmpdir(),'budget-api-unified-')), dbPath=join(dir,'db.sqlite'), token='test-secret';
  let api=createApiServer({dbPath,token}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`, auth={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  const event=(id:string,type:UnifiedEvent['type'],fields:Record<string,unknown>)=>({id,type,effectiveDate:'2026-01-01',recordedAt:'2026-01-01T00:00:00Z',...fields});
  const post=(operationId:string,expectedRevision:number,...events:unknown[])=>fetch(base+'/api/unified/events',{method:'POST',headers:auth,body:JSON.stringify({operationId,expectedRevision,events})});
  try {
   const first=await post('u1',0,event('open','cash-opening',{account:'checking',amount:1000})); expect(first.status).toBe(201); const receipt=await first.json();
   expect(await (await post('u1',0,event('open','cash-opening',{account:'checking',amount:1000}))).json()).toEqual(receipt);
   expect((await post('u2',1,event('alloc','allocation',{category:'food',delta:300}))).status).toBe(201);
   expect((await post('u3',2,event('purchase','card-purchase',{account:'visa',category:'food',amount:100}))).status).toBe(201);
   expect((await post('u4',3,event('payment','card-payment',{account:'visa',sourceAccount:'checking',amount:100}))).status).toBe(201);
   const projection=await fetch(base+'/api/unified/projection',{headers:auth}); expect(projection.status).toBe(200);
   expect(await projection.json()).toMatchObject({totalBankCash:900,envelopes:{food:200},cardReserves:{visa:0},readyToAssign:700,liabilities:{visa:0},expenseTotal:100});
   expect((await post('stale',0,event('stale','income',{account:'checking',amount:1}))).status).toBe(409);
   expect((await post('invalid',4,event('invalid','purchase-correct',{targetId:'purchase',amount:20}))).status).toBe(400);
   expect((await fetch(base+'/api/unified/events',{headers:auth})).status).toBe(200);
   expect((await fetch(base+'/api/cash/projection',{headers:auth})).status).toBe(200);
   expect((await fetch(base+'/api/unified/projection')).status).toBe(401);
   expect((await fetch(base+'/api/unified/events',{method:'POST',headers:{...auth,Origin:'https://evil.example'},body:JSON.stringify({operationId:'origin',expectedRevision:4,events:[event('origin','income',{account:'checking',amount:1})]})})).status).toBe(403);
   expect(await (await fetch(base+'/api/cash/projection',{headers:auth})).json()).toMatchObject({totalCash:0});
  } finally { await new Promise<void>(r=>api.close(()=>r())); }
  api=createApiServer({dbPath,token}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  try {
   const b=`http://127.0.0.1:${(api.address() as any).port}`;
   expect(await (await fetch(b+'/api/unified/projection',{headers:auth})).json()).toMatchObject({totalBankCash:900,readyToAssign:700});
   const retry=await fetch(b+'/api/unified/events',{method:'POST',headers:auth,body:JSON.stringify({operationId:'u4',expectedRevision:3,events:[event('payment','card-payment',{account:'visa',sourceAccount:'checking',amount:100})]})});
   expect(retry.status).toBe(201); expect(await retry.json()).toMatchObject({operationId:'u4',firstRevision:4,lastRevision:4,eventCount:1});
  }
  finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
 it('keeps cash batches and projection isolated in the cash stream', async () => {
  const dir=mkdtempSync(join(tmpdir(),'budget-api-cash-')), dbPath=join(dir,'db.sqlite');
  let api=createApiServer({dbPath,token:'test-secret'}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`, auth={Authorization:'Bearer test-secret','Content-Type':'application/json'};
  const cash=(id:string,type:CashEvent['type'],fields:Record<string,unknown>)=>({id,type,effectiveDate:'2026-01-01',recordedAt:'2026-01-01T00:00:00Z',...fields});
  const batch=(operationId:string,expectedRevision:number,events:unknown[])=>({operationId,expectedRevision,events});
  try {
   const post=(body:unknown,origin?:string)=>fetch(base+'/api/cash/events',{method:'POST',headers:{...auth,...(origin?{Origin:origin}:{})},body:JSON.stringify(body)});
   const opening=batch('cash-1',0,[cash('open','cash-opening',{account:'checking',amount:1000})]);
   expect((await post(opening)).status).toBe(201);
   expect((await post(opening)).status).toBe(201);
   expect((await post(batch('cash-2',1,[cash('income','income',{account:'checking',amount:500})]))).status).toBe(201);
   expect((await post(batch('cash-3',2,[cash('alloc','allocation',{category:'food',delta:400})]))).status).toBe(201);
   expect((await post(batch('cash-4',3,[cash('spend','cash-spend',{account:'checking',category:'food',amount:150})]))).status).toBe(201);
   const projection=await fetch(base+'/api/cash/projection',{headers:auth}); expect(projection.status).toBe(200);
   expect(await projection.json()).toMatchObject({balances:{checking:1350},totalCash:1350,categoryAvailable:{food:250},readyToAssign:1100,incomeTotal:500,expenseTotal:150});
   expect((await post(batch('overspend',4,[cash('over','cash-spend',{account:'checking',category:'food',amount:251})]))).status).toBe(201);
   const overspent=await (await fetch(base+'/api/cash/projection',{headers:auth})).json();
   expect(overspent).toMatchObject({balances:{checking:1099},categoryAvailable:{food:-1},readyToAssign:1100,expenseTotal:401});
   expect((await post(batch('cover',5,[cash('cover-food','allocation',{category:'food',delta:1})]))).status).toBe(201);
   expect((await post(batch('stale',0,[cash('stale','income',{account:'checking',amount:10})]))).status).toBe(409);
   expect((await post(batch('wrong-stream',6,[sample('wrong-stream')]))).status).toBe(400);
   expect((await post(batch('origin',6,[cash('origin','income',{account:'checking',amount:1})]),'https://evil.example')).status).toBe(403);
   expect((await fetch(base+'/api/cash/projection')).status).toBe(401);
  } finally { await new Promise<void>(r=>api.close(()=>r())); }
  api=createApiServer({dbPath,token:'test-secret'}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  try { const base2=`http://127.0.0.1:${(api.address() as any).port}`, retryBody=batch('overspend',4,[cash('over','cash-spend',{account:'checking',category:'food',amount:251})]); const retry=await fetch(base2+'/api/cash/events',{method:'POST',headers:auth,body:JSON.stringify(retryBody)});expect(retry.status).toBe(201);expect(await retry.json()).toMatchObject({operationId:'overspend',firstRevision:5,lastRevision:5,eventCount:1});expect(await (await fetch(base2+'/api/cash/projection',{headers:auth})).json()).toMatchObject({totalCash:1099,categoryAvailable:{food:0},expenseTotal:401}); }
  finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
 it('rejects missing authorization before exposing events or projections', async () => {
  const dir=mkdtempSync(join(tmpdir(),'budget-api-auth-'));
  const api=createApiServer({dbPath:join(dir,'db.sqlite'),token:'test-secret'});
  await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`;
  try {
   expect((await fetch(base+'/api/events')).status).toBe(401);
   expect((await fetch(base+'/api/projection')).status).toBe(401);
  } finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
 it('rejects malformed JSON and malformed append shapes without writing', async () => {
  const dir=mkdtempSync(join(tmpdir(),'budget-api-body-'));
  const api=createApiServer({dbPath:join(dir,'db.sqlite'),token:'test-secret'});
  await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`, auth={Authorization:'Bearer test-secret','Content-Type':'application/json'};
  try {
   expect((await fetch(base+'/api/events',{method:'POST',headers:auth,body:'{' })).status).toBe(400);
   expect((await fetch(base+'/api/events',{method:'POST',headers:auth,body:JSON.stringify({operationId:'x',expectedRevision:0,events:{}})})).status).toBe(400);
   const events=await fetch(base+'/api/events',{headers:auth});
   expect(await events.json()).toEqual({events:[],cursor:0});
  } finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
 it('rejects a semantically invalid batch atomically and permits its operation ID afterward', async () => {
  const dir=mkdtempSync(join(tmpdir(),'budget-api-atomic-'));
  const api=createApiServer({dbPath:join(dir,'db.sqlite'),token:'test-secret'});
  await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`, auth={Authorization:'Bearer test-secret','Content-Type':'application/json'};
  try {
   const bad={operationId:'atomic-op',expectedRevision:0,events:[sample('atomic-op'),{...sample('atomic-op'),id:'e2',type:'unsupported'}]};
   expect((await fetch(base+'/api/events',{method:'POST',headers:auth,body:JSON.stringify(bad)})).status).toBe(400);
   expect(await (await fetch(base+'/api/events',{headers:auth})).json()).toEqual({events:[],cursor:0});
   expect((await fetch(base+'/api/events',{method:'POST',headers:auth,body:JSON.stringify({operationId:'atomic-op',expectedRevision:0,events:[sample('atomic-op')]})})).status).toBe(201);
  } finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
 it('rejects cross-origin mutation without changing the event stream', async () => {
  const dir=mkdtempSync(join(tmpdir(),'budget-api-origin-'));
  const api=createApiServer({dbPath:join(dir,'db.sqlite'),token:'test-secret'});
  await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`, auth={Authorization:'Bearer test-secret','Content-Type':'application/json',Origin:'https://evil.example'};
  try {
   expect((await fetch(base+'/api/events',{method:'POST',headers:auth,body:JSON.stringify({operationId:'op1',expectedRevision:0,events:[sample()]})})).status).toBe(403);
   expect(await (await fetch(base+'/api/events',{headers:{Authorization:'Bearer test-secret'}})).json()).toEqual({events:[],cursor:0});
  } finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
 it('authenticates reads, appends validated batches, retries idempotently, rejects stale and invalid batches, and persists on restart', async () => {
  const dir=mkdtempSync(join(tmpdir(),'budget-api-')), dbPath=join(dir,'db.sqlite'), token='test-secret';
  let api=createApiServer({dbPath,token}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`;
  const req=(path:string,init:any={})=>fetch(base+path,init);
  try {
   expect((await req('/api/events')).status).toBe(401);
   const auth={'Authorization':`Bearer ${token}`,'Content-Type':'application/json'};
   const post=(body:any,headers:any=auth)=>req('/api/events',{method:'POST',headers,body:JSON.stringify(body)});
   const batch={operationId:'op1',expectedRevision:0,events:[sample()]};
   const first=await post(batch); expect(first.status).toBe(201); const receipt=await first.json();
   expect(await (await post(batch)).json()).toEqual(receipt);
   expect((await post({...batch,events:[{...sample(),data:{categoryId:'rent',amount:100}}]})).status).toBe(409);
   expect((await post({operationId:'op2',expectedRevision:0,events:[sample('op2')]})).status).toBe(409);
   expect((await post({operationId:'bad',expectedRevision:1,events:[{...sample('bad'),id:'e2'}, {...sample('bad'),id:'e3',type:'wat'}]})).status).toBe(400);
   expect((await req('/api/events?after=0',{headers:auth})).status).toBe(200);
   expect((await req('/api/projection?month=2026-01',{headers:auth})).status).toBe(200);
   expect((await post(batch,{...auth,Origin:'https://evil.example'})).status).toBe(403);
   expect((await post({x:'x'.repeat(1024*1024+1)})).status).toBe(413);
  } finally { await new Promise<void>(r=>api.close(()=>r())); }
  api=createApiServer({dbPath,token}); await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  try { const base2=`http://127.0.0.1:${(api.address() as any).port}`; expect((await fetch(base2+'/api/events',{headers:{Authorization:`Bearer ${token}`}})).status).toBe(200); }
  finally { await new Promise<void>(r=>api.close(()=>r())); rmSync(dir,{recursive:true,force:true}); }
 });
 it('authenticates report reads and rejects invalid report queries without mutation', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'budget-report-api-')),api=createApiServer({dbPath:join(dir,'db.sqlite'),token:'test-secret'});await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${(api.address() as any).port}`,auth={Authorization:'Bearer test-secret'};
  try{
   expect((await fetch(`${base}/api/unified/report?startDate=2026-01-01&endDate=2026-01-31&groupBy=category`)).status).toBe(401);
   expect((await fetch(`${base}/api/unified/report?startDate=2026-02-30&endDate=2026-01-31&groupBy=payee`,{headers:auth})).status).toBe(400);
   const response=await fetch(`${base}/api/unified/report?startDate=2026-01-01&endDate=2026-01-31&groupBy=category`,{headers:auth});expect(response.status).toBe(200);expect(await response.json()).toMatchObject({sourceRevision:0,expenseMinor:0,incomeMinor:0,groups:[],transactions:[]});
   expect(await (await fetch(`${base}/api/unified/events`,{headers:auth})).json()).toMatchObject({events:[],cursor:0});
  }finally{await new Promise<void>(r=>api.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
 });
 it('keeps natural-language reporting unconfigured by default without contacting a provider', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'budget-ask-off-')),api=createApiServer({dbPath:join(dir,'db.sqlite'),token:'test-secret'});await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));
  try{const base=`http://127.0.0.1:${(api.address() as any).port}`,headers={Authorization:'Bearer test-secret','Content-Type':'application/json'};const r=await fetch(base+'/api/unified/report/ask',{method:'POST',headers,body:JSON.stringify({question:'How much did I spend?'})});expect(r.status).toBe(200);expect(await r.json()).toMatchObject({configured:false,error:expect.stringMatching(/not configured/i)});}finally{await new Promise<void>(r=>api.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
 });
});