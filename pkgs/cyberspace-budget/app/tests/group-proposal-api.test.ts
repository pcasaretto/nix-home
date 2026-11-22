import { describe, expect, it } from 'vitest';
// @ts-ignore Node 22+ built-in SQLite.
import { DatabaseSync } from 'node:sqlite';
// @ts-ignore Node built-ins.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';

const metadataSeed=[{id:'g',type:'group-created',groupId:'travel',name:'Travel',order:0},{id:'c',type:'category-created',categoryId:'flights',name:'Flights',groupId:'travel',order:0},{id:'o',type:'category-created',categoryId:'other',name:'Other',groupId:null,order:1}];
const unified=(id:string,type:string,date:string,fields:Record<string,unknown>)=>({id,type,effectiveDate:date,recordedAt:`${date}T12:00:00Z`,...fields});
async function fixture(run:(ctx:{post:(path:string,body:unknown)=>Promise<Response>;get:(path:string)=>Promise<any>;restart:()=>Promise<void>;dbPath:string;close:()=>Promise<void>})=>Promise<void>){
 const dir=mkdtempSync(join(tmpdir(),'budget-group-http-')),dbPath=join(dir,'db.sqlite'),token='test-secret';let api=createApiServer({dbPath,token});
 const listen=()=>new Promise<void>(r=>api.listen(0,'127.0.0.1',r));await listen();
 const base=()=>`http://127.0.0.1:${(api.address() as any).port}`,headers={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
 const close=()=>new Promise<void>(r=>api.close(()=>r()));
 const ctx={dbPath,post:(path:string,body:unknown)=>fetch(base()+path,{method:'POST',headers,body:JSON.stringify(body)}),get:(path:string)=>fetch(base()+path,{headers}).then(r=>r.json()),close,restart:async()=>{await close();api=createApiServer({dbPath,token});await listen();}};
 try{await run(ctx);}finally{await close();rmSync(dir,{recursive:true,force:true});}
}
const appendMetadata=(post:(p:string,b:unknown)=>Promise<Response>,operationId:string,expectedRevision:number,events:unknown[])=>post('/api/category-metadata/events',{operationId,expectedRevision,events});
const appendUnified=(post:(p:string,b:unknown)=>Promise<Response>,operationId:string,expectedRevision:number,events:unknown[])=>post('/api/unified/events',{operationId,expectedRevision,events});
const proposal=(revision:number,operationId='group-proposal')=>({targetMonth:'2026-04',completeMonths:['2026-01','2026-02','2026-03'],confirmCompleteHistory:true,excludedCategoryIds:['flights'],excludedGroupIds:['travel'],policy:'top-up-available-to-average',expectedRevision:revision,operationId});

describe('group exclusion HTTP/SQLite safety',()=>{
 it('previews real group spending, applies only included deltas and retries receipt after restart',async()=>fixture(async({post,get,restart,dbPath})=>{
  expect((await appendMetadata(post,'metadata',0,metadataSeed)).status).toBe(201);
  const seed=[unified('open','cash-opening','2026-01-01',{account:'bank',amount:20000}),unified('travel-assignment','allocation','2026-01-02',{category:'flights',delta:2000}),unified('other-assignment','allocation','2026-01-02',{category:'other',delta:2000}),...['2026-01','2026-02','2026-03'].flatMap((m,i)=>[unified(`income-${i}`,'income',`${m}-01`,{account:'bank',amount:1000}),unified(`flight-spend-${i}`,'cash-spend',`${m}-10`,{account:'bank',category:'flights',amount:300}),unified(`other-spend-${i}`,'cash-spend',`${m}-11`,{account:'bank',category:'other',amount:600})])];
  let revision=3;for(const [i,event] of seed.entries()){const response=await appendUnified(post,`seed-${i}`,revision,[event]);expect(response.status,await response.clone().text()).toBe(201);revision++;}
  const req=proposal(revision);const previewResponse=await post('/api/unified/proposal/preview',req);expect(previewResponse.status).toBe(200);const preview=await previewResponse.json();
  expect(preview).toMatchObject({excludedGroupIds:['travel'],resolvedCategoryIds:['flights'],metadataSourceRevision:revision,fundingAvailableMinor:19000,fundingRequirementMinor:400,eligible:true});
  expect(preview.rows.find((r:any)=>r.categoryId==='flights')).toMatchObject({referenceSpendingMinor:[300,300,300],availableBeforeMinor:1100,averageMinor:300,targetAvailableMinor:1100,deltaMinor:0,excluded:true});
  expect(preview.rows.find((r:any)=>r.categoryId==='other')).toMatchObject({referenceSpendingMinor:[600,600,600],availableBeforeMinor:200,averageMinor:600,targetAvailableMinor:600,deltaMinor:400,excluded:false});
  const response=await post('/api/unified/proposal/apply',{...req,preview});expect(response.status).toBe(201);const receipt=await response.json();expect(receipt.eventCount).toBe(1);
  expect(await get('/api/unified/projection')).toMatchObject({envelopes:{flights:1100,other:600},readyToAssign:18600});
  const count=seed.length+1;expect((await get('/api/unified/events')).events).toHaveLength(count);
  await restart();expect(await (await post('/api/unified/proposal/apply',{...req,preview})).json()).toEqual(receipt);expect((await get('/api/unified/events')).events).toHaveLength(count);
  const db=new DatabaseSync(dbPath);try{expect(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE operation_id=?').get('group-proposal')).toEqual({count:1});}finally{db.close();}
 }));
 it.each([{type:'category-moved',categoryId:'flights',groupId:null},{type:'category-archived',categoryId:'flights'}])('rejects stale group membership after $type without unified events or receipt',async change=>fixture(async({post,get,dbPath})=>{
  expect((await appendMetadata(post,'metadata',0,metadataSeed)).status).toBe(201);expect((await appendUnified(post,'cash',3,[unified('open','cash-opening','2026-01-01',{account:'bank',amount:10000})])).status).toBe(201);
  const req=proposal(4,'stale-proposal'),pr=await post('/api/unified/proposal/preview',req);expect(pr.status).toBe(200);const preview=await pr.json();
  expect((await appendMetadata(post,'metadata-change',4,[{id:'change',...change}])).status).toBe(201);const before=await get('/api/unified/events');
  const applied=await post('/api/unified/proposal/apply',{...req,preview});expect(applied.status).toBe(409);expect(await get('/api/unified/events')).toEqual(before);
  const db=new DatabaseSync(dbPath);try{expect(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE operation_id=?').get('stale-proposal')).toEqual({count:0});}finally{db.close();}
 }));
 it('rejects unknown group without writes and deduplicates explicit category plus group membership',async()=>fixture(async({post,get})=>{
  expect((await appendMetadata(post,'metadata',0,metadataSeed)).status).toBe(201);const rev=3,body=proposal(rev,'union');
  const before=await get('/api/unified/events');expect((await post('/api/unified/proposal/preview',{...body,excludedGroupIds:['unknown']})).status).toBe(400);expect(await get('/api/unified/events')).toEqual(before);
  const res=await post('/api/unified/proposal/preview',body);expect(res.status).toBe(200);const p=await res.json();expect(p.resolvedCategoryIds).toEqual(['flights']);expect(p.rows.find((r:any)=>r.categoryId==='flights')).toMatchObject({excluded:true,deltaMinor:0});
 }));
});
