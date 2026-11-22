import {expect,it} from 'vitest';
// @ts-ignore
import {mkdtempSync,rmSync} from 'node:fs';
// @ts-ignore
import {tmpdir} from 'node:os';
// @ts-ignore
import {join} from 'node:path';
// @ts-ignore
import {DatabaseSync} from 'node:sqlite';
import {createApiServer} from '../src/server.js';

it('persists unified category overspending, retries it exactly once after restart, and covers it incrementally',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'unified-overspending-')),dbPath=join(dir,'ledger.sqlite');
 const headers={Authorization:'Bearer synthetic-overspending-token','Content-Type':'application/json'};
 let api=createApiServer({dbPath,token:'synthetic-overspending-token'}),base='';
 const start=async()=>{await new Promise<void>(resolve=>api.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${(api.address() as any).port}`;};
 const stop=()=>new Promise<void>(resolve=>api.close(()=>resolve()));
 const post=(body:unknown)=>fetch(base+'/api/unified/events',{method:'POST',headers,body:JSON.stringify(body)});
 const projection=async()=>{const r=await fetch(base+'/api/unified/projection',{headers});expect(r.status).toBe(200);return r.json();};
 const event=(id:string,type:string,fields:Record<string,unknown>)=>({id,type,effectiveDate:'2026-01-01',recordedAt:'2026-01-01T12:00:00Z',...fields});
 const rows=()=>{const db=new DatabaseSync(dbPath,{readOnly:true});try{return {events:db.prepare('SELECT COUNT(*) n FROM events').get()!.n,receipts:db.prepare('SELECT COUNT(*) n FROM operation_receipts').get()!.n};}finally{db.close();}};
 await start();
 try{
  const seed={operationId:'seed',expectedRevision:0,events:[event('opening','cash-opening',{account:'bank',amount:100000}),event('assigned','allocation',{category:'food',delta:10000})]};
  expect((await post(seed)).status).toBe(201);
  const spend=event('overspent','cash-spend',{account:'bank',category:'food',amount:12500});
  const operation={operationId:'overspend',expectedRevision:2,events:[spend]};
  const accepted=await post(operation);expect(accepted.status).toBe(201);const receipt=await accepted.json();
  expect(receipt).toMatchObject({firstRevision:3,lastRevision:3,eventCount:1});
  expect(await projection()).toMatchObject({bankBalances:{bank:87500},envelopes:{food:-2500},expenseTotal:12500,readyToAssign:90000});
  const beforeRestart=rows();
  await stop();api=createApiServer({dbPath,token:'synthetic-overspending-token'});await start();
  const retry=await post(operation);expect(retry.status).toBe(201);expect(await retry.json()).toEqual(receipt);expect(rows()).toEqual(beforeRestart);
  expect(await projection()).toMatchObject({bankBalances:{bank:87500},envelopes:{food:-2500},expenseTotal:12500});
  const conflict=await post({...operation,events:[{...spend,amount:12501}]});expect(conflict.status).toBe(409);expect(rows()).toEqual(beforeRestart);
  for(const [id,fields] of [['unknown',{account:'unknown',amount:1}],['invalid',{account:'bank',amount:0}]] as const){
   const bad=await post({operationId:id,expectedRevision:3,events:[event(id,'cash-spend',{category:'food',...fields})]});expect(bad.status).toBe(400);expect(rows()).toEqual(beforeRestart);
  }
  const overReturn={operationId:'over-return',expectedRevision:3,events:[event('negative-return','allocation',{category:'food',delta:-2000})]};
  expect((await post(overReturn)).status).toBe(201);
  expect(await projection()).toMatchObject({envelopes:{food:-4500},bankBalances:{bank:87500},expenseTotal:12500});
  const negativeRows=rows();await stop();api=createApiServer({dbPath,token:'synthetic-overspending-token'});await start();
  expect(await projection()).toMatchObject({envelopes:{food:-4500},bankBalances:{bank:87500},expenseTotal:12500});
  expect((await post(overReturn)).status).toBe(201);expect(rows()).toEqual(negativeRows);
  expect((await post({operationId:'partial-cover',expectedRevision:4,events:[event('partial','allocation',{category:'food',delta:1000})]})).status).toBe(201);
  expect(await projection()).toMatchObject({envelopes:{food:-3500},bankBalances:{bank:87500},expenseTotal:12500,readyToAssign:91000});
  expect((await post({operationId:'finish-cover',expectedRevision:5,events:[event('covered','allocation',{category:'food',delta:1500})]})).status).toBe(201);
  expect(await projection()).toMatchObject({envelopes:{food:-2000},bankBalances:{bank:87500},expenseTotal:12500,readyToAssign:89500});

  // Editing a funded category releases existing money; it does not edit the
  // opening allocation or spending, nor increase any account balance.
  const topUp=event('top-up-edit','allocation',{category:'food',delta:2457});
  expect((await post({operationId:'add-funding',expectedRevision:6,events:[topUp]})).status).toBe(201);
  const beforeRelease=rows();
  const tooMuch=event('too-large-return','allocation',{category:'food',delta:-2458});
  expect((await post({operationId:'over-release',expectedRevision:7,events:[tooMuch]})).status).toBe(201);
  expect(rows()).toEqual({events:beforeRelease.events+1,receipts:beforeRelease.receipts+1});
  const release=event('return-funding','allocation',{category:'food',delta:-1234});
  expect((await post({operationId:'stale-return',expectedRevision:6,events:[release]})).status).toBe(409);
  expect(rows()).toEqual({events:beforeRelease.events+1,receipts:beforeRelease.receipts+1});
  const adjustment={operationId:'return-funding',expectedRevision:8,events:[release]};
  const acceptedReturn=await post(adjustment);
  expect(acceptedReturn.status).toBe(201);
  const returnReceipt=await acceptedReturn.json();
  expect(returnReceipt).toMatchObject({firstRevision:9,lastRevision:9,eventCount:1});
  const afterReturn=rows();
  await stop();api=createApiServer({dbPath,token:'synthetic-overspending-token'});await start();
  const returnRetry=await post(adjustment);
  expect(returnRetry.status).toBe(201);expect(await returnRetry.json()).toEqual(returnReceipt);
  expect(rows()).toEqual(afterReturn);
  expect(await projection()).toMatchObject({envelopes:{food:-3235},bankBalances:{bank:87500},expenseTotal:12500,readyToAssign:90735});

  const page=await(await fetch(base+'/api/unified/events?after=0',{headers})).json();
  expect(page.events.filter((e:any)=>e.type==='cash-spend')).toHaveLength(1);
  expect(page.events.find((e:any)=>e.id===spend.id)).toMatchObject(spend);
  expect(page.events.find((e:any)=>e.id==='assigned')).toMatchObject(seed.events[1]);
  expect(page.events.find((e:any)=>e.id==='return-funding')).toMatchObject(release);
  expect(page.cursor).toBe(9);
 }finally{await stop();rmSync(dir,{recursive:true,force:true});}
});
