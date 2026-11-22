import { describe, expect, it } from 'vitest';
// @ts-ignore
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
// @ts-ignore
import { DatabaseSync } from 'node:sqlite';
import { projectUnified, type UnifiedEvent } from '../src/unified-ledger.js';
import { createApiServer } from '../src/server.js';

const event=(id:string,type:UnifiedEvent['type'],fields:Record<string,unknown>):UnifiedEvent=>({id,type,effectiveDate:'2026-01-01',recordedAt:'2026-01-01T12:00:00Z',...fields}) as UnifiedEvent;
const open=event('open','cash-opening',{account:'bank',amount:1000});
const purchase=event('purchase','card-purchase',{account:'visa',category:'food',amount:400});

describe('financial reserve safety',()=>{
 it('allows signed allocation beyond remaining cash while conserving the ledger',()=>{
  const events=[open,event('allocation','allocation',{category:'food',delta:400}),purchase];
  const p=projectUnified([...events,event('double-assign','allocation',{category:'rent',delta:700})]);
  expect(p).toMatchObject({totalBankCash:1000,envelopes:{food:0,rent:700},cardReserves:{visa:400},readyToAssign:-100});
 });
 it('allows signed reserves and reports negative available cash',()=>{
  const events=[event('open','cash-opening',{account:'bank',amount:700}),event('one','card-purchase',{account:'visa',category:null,amount:400}),event('two','card-purchase',{account:'mastercard',category:null,amount:400}),event('reserve-one','reserve-allocation',{account:'visa',purchaseId:'one',sourceAccount:'bank',amount:400})];
  expect(projectUnified([...events,event('reserve-two','reserve-allocation',{account:'mastercard',purchaseId:'two',sourceAccount:'bank',amount:400})])).toMatchObject({readyToAssign:-100,cardReserves:{visa:400,mastercard:400}});
 });
 it('allows releasing an envelope and reallocating the same cash while conserving balances',()=>{
  const projection=projectUnified([open,event('allocate','allocation',{category:'food',delta:700}),event('release','allocation',{category:'food',delta:-300}),event('new-allocation','allocation',{category:'rent',delta:300})]);
  expect(projection).toMatchObject({totalBankCash:1000,envelopes:{food:400,rent:300},cardReserves:{},readyToAssign:300});
 });
 it('does not treat another category\'s overspend as spendable funding for allocations or reserves',()=>{
  const start=[event('opening','cash-opening',{account:'bank',amount:1000}),event('fund-food','allocation',{category:'food',delta:400}),event('fund-rent','allocation',{category:'rent',delta:300}),event('card','card-purchase',{account:'visa',category:null,amount:400}),event('reserve','reserve-allocation',{account:'visa',purchaseId:'card',sourceAccount:'bank',amount:100}),event('overspend','cash-spend',{account:'bank',category:'food',amount:500})];
  const projection=projectUnified(start);
  expect(projection).toMatchObject({totalBankCash:500,envelopes:{food:-100,rent:300},cardReserves:{visa:100},readyToAssign:200});
  expect(projectUnified([...start,event('invented-allocation','allocation',{category:'savings',delta:101})]).envelopes.savings).toBe(101);
  expect(projectUnified([...start,event('invented-reserve','reserve-allocation',{account:'visa',purchaseId:'card',sourceAccount:'bank',amount:101})]).cardReserves.visa).toBe(201);
  expect(projectUnified([...start,event('exact-allocation','allocation',{category:'savings',delta:100})]).envelopes.savings).toBe(100);
  expect(projectUnified([...start,event('exact-reserve','reserve-allocation',{account:'visa',purchaseId:'card',sourceAccount:'bank',amount:100})]).cardReserves.visa).toBe(200);
  const covered=projectUnified([...start,event('cover-deficit','allocation',{category:'food',delta:100})]);
  expect(covered).toMatchObject({totalBankCash:500,envelopes:{food:0,rent:300},cardReserves:{visa:100},readyToAssign:100});
  expect(covered.totalBankCash).toBe(covered.readyToAssign+Object.values(covered.envelopes).reduce((a,b)=>a+b,0)+Object.values(covered.cardReserves).reduce((a,b)=>a+b,0));
 });
 it('allows incremental deficit cover and signed negative allocations',()=>{
  const base=[event('o','cash-opening',{account:'bank',amount:1000}),event('a','allocation',{category:'food',delta:900}),event('b','allocation',{category:'rent',delta:100}),event('s','cash-spend',{account:'bank',category:'food',amount:1000})];
  const partial=projectUnified([...base,event('cover','allocation',{category:'food',delta:100}),event('release','allocation',{category:'rent',delta:-50})]);
  expect(partial.envelopes).toMatchObject({food:0,rent:50});expect(projectUnified([...base,event('deepen','allocation',{category:'food',delta:-1})]).envelopes.food).toBe(-101);
 });
 it('uses card credit as budget assets but not bank cash',()=>{
  const base=[event('credit','imported-baseline',{sourceHash:'a'.repeat(64),accounts:[{id:'visa',type:'card',balance:-500}],categories:[],cardPaymentReserves:{}})];
  expect(projectUnified([...base,event('assign','allocation',{category:'food',delta:500})])).toMatchObject({totalBankCash:0,totalBudgetAssets:500,readyToAssign:0,envelopes:{food:500}});
  expect(()=>projectUnified([...base,event('payment','card-payment',{account:'visa',sourceAccount:'missing-bank',amount:1})])).toThrow(/unknown cash account/);
 });
 it('preserves acceptance invariants throughout valid events',()=>{
  const events=[open,event('alloc','allocation',{category:'food',delta:500}),event('card','card-purchase',{account:'visa',category:'food',amount:200}),event('uncat','card-purchase',{account:'visa',category:null,amount:300}),event('reserve','reserve-allocation',{account:'visa',purchaseId:'uncat',sourceAccount:'bank',amount:300}),event('release','allocation',{category:'food',delta:-100})];
  for(let i=1;i<=events.length;i++){
   const p=projectUnified(events.slice(0,i));
   expect(p.readyToAssign).toBeGreaterThanOrEqual(0);
   expect(p.totalBankCash).toBe(p.readyToAssign+Object.values(p.envelopes).reduce((a,b)=>a+b,0)+Object.values(p.cardReserves).reduce((a,b)=>a+b,0));
   expect(p.totalBankCash-Object.values(p.envelopes).reduce((a,b)=>a+b,0)-Object.values(p.cardReserves).reduce((a,b)=>a+b,0)).toBeGreaterThanOrEqual(0);
  }
 });
 it('accepts signed HTTP allocation and exact retries without duplicate writes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'reserve-safety-')),dbPath=join(dir,'ledger.sqlite');let api=createApiServer({dbPath,token:'test-token'});
  await new Promise<void>(resolve=>api.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${(api.address() as any).port}`;
  const post=(body:unknown)=>fetch(`${base}/api/unified/events`,{method:'POST',headers:{Authorization:'Bearer test-token','Content-Type':'application/json'},body:JSON.stringify(body)});
  const snapshot=()=>{const db=new DatabaseSync(dbPath);try{return {events:db.prepare('SELECT COUNT(*) n FROM events').get().n,receipts:db.prepare('SELECT COUNT(*) n FROM operation_receipts').get().n,revision:db.prepare('SELECT COALESCE(MAX(revision),0) n FROM events').get().n};}finally{db.close();}};
  try{
   expect((await post({operationId:'seed',expectedRevision:0,events:[open,event('fund','allocation',{category:'food',delta:400}),purchase]})).status).toBe(201);
   const before=snapshot();
   const body={operationId:'signed-overallocate',expectedRevision:3,events:[event('bad','allocation',{category:'rent',delta:700})]};
   const accepted=await post(body);expect(accepted.status).toBe(201);const receipt=await accepted.json();
   const after=snapshot();expect(after.events).toBe(4);expect(after.receipts).toBe(2);expect(after.revision).toBe(4);
   const retry=await post(body);expect(retry.status).toBe(201);expect(await retry.json()).toEqual(receipt);expect(snapshot()).toEqual(after);
  }finally{await new Promise<void>(resolve=>api.close(()=>resolve()));rmSync(dir,{recursive:true,force:true});}
 });
});
