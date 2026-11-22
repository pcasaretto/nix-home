import { afterEach, describe, expect, it } from 'vitest';
// @ts-ignore Node 22 built-ins.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore Node 22 built-ins.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';

const running: Array<{ server: ReturnType<typeof createApiServer>; dir: string }> = [];
afterEach(async () => { for (const item of running.splice(0)) { await new Promise<void>(resolve => item.server.close(() => resolve())); rmSync(item.dir, { recursive: true, force: true }); } });

describe('bank CSV preview/apply API', () => {
  it('imports explicit income and funded categorized spending as a revision-bound atomic batch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bank-csv-api-')), dbPath = join(dir, 'ledger.sqlite');
    const server = createApiServer({ dbPath, token: 'bank-csv-test' }); running.push({ server, dir });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as {port:number}).port}`;
    const headers = { Authorization: 'Bearer bank-csv-test', 'Content-Type': 'application/json' };
    const post = (path:string, body:unknown, extra:Record<string,string>={}) => fetch(base+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
    const create = await post('/api/accounts',{operationId:'open-checking',expectedRevision:0,id:'checking',name:'Checking',type:'checking',openingDate:'2026-01-01',openingBalance:10000});
    expect(create.status).toBe(201);
    const category = await post('/api/category-metadata/events',{operationId:'category',expectedRevision:1,events:[{id:'cat-food',type:'category-created',categoryId:'food',name:'Food',groupId:null,order:0}]});
    expect(category.status).toBe(201);
    const setup = await post('/api/unified/events',{operationId:'setup',expectedRevision:2,events:[{id:'income-old',type:'income',effectiveDate:'2026-01-02',recordedAt:'2026-01-02T00:00:00Z',account:'checking',amount:5000},{id:'allocation',type:'allocation',effectiveDate:'2026-01-02',recordedAt:'2026-01-02T00:00:00Z',category:'food',delta:2000}]});
    expect(setup.status).toBe(201);
    const request={csv:'Date,Memo,Ref,Amount\n2026-01-03,Payroll,pay-1,25.00\n2026-01-04,Groceries,shop-1,-8.00\n',mapping:{date:'Date',description:'Memo',reference:'Ref',amount:'Amount',positiveMeans:'inflow',dateFormat:'YYYY-MM-DD',decimalMark:'.',delimiter:',',zeroAmount:'review',missingAmount:'review'},expectedRevision:4};
    const path='/api/accounts/checking/import/csv';
    const previewResponse=await post(path+'/preview',request);
    expect(previewResponse.status).toBe(200);
    const preview:any=await previewResponse.json();
    expect(preview).toMatchObject({accountId:'checking',sourceRevision:4,reconciliationStatus:'not-reconciled'});
    expect(preview.rows).toHaveLength(2);
    expect(preview.rows.map((row:any)=>row.candidate)).toEqual([{type:'income',effectiveDate:'2026-01-03',account:'checking',amount:2500},{type:'cash-spend',effectiveDate:'2026-01-04',account:'checking',category:null,amount:800}]);
    const decisions=[{sourceRow:2,action:'income'},{sourceRow:3,action:'cash-spend',category:'food'}];
    const apply=await post(path+'/apply',{...request,decisions,operationId:'bank-import-1',preview});
    expect(apply.status,JSON.stringify(await apply.clone().json())).toBe(201);
    expect(await (await fetch(base+'/api/unified/projection',{headers})).json()).toMatchObject({bankBalances:{checking:16700},incomeTotal:7500,expenseTotal:800});
    expect((await fetch(base+'/api/unified/events',{headers}).then(r=>r.json() as any)).events.filter((e:any)=>String(e.id).startsWith('bank-csv:'))).toHaveLength(2);
    const receipt=await apply.json();
    expect(await (await post(path+'/apply',{...request,decisions,operationId:'bank-import-1',preview})).json()).toEqual(receipt);
    expect((await post(path+'/apply',{...request,decisions,operationId:'bank-import-2',preview})).status).toBe(409);
    expect((await post(path+'/preview',request,{...headers,Authorization:'Bearer bad'})).status).toBe(401);
    expect((await post(path+'/preview',request,{...headers,Origin:'https://evil.invalid'})).status).toBe(403);
    const repeated={csv:'Date,Memo,Ref,Amount\n2026-01-03,Payroll,pay-1,25.00\n',mapping:request.mapping,expectedRevision:6};
    const repeatPreview=await post(path+'/preview',repeated);expect(repeatPreview.status).toBe(200);const repeat:any=await repeatPreview.json();
    expect(repeat.rows[0].knownExternalReference).toBe(true);expect(repeat.rows[0].matchCandidates).toHaveLength(1);
    const matchDecision=[{sourceRow:2,action:'match-existing',candidateId:repeat.rows[0].matchCandidates[0].eventId}];
    const matched=await post(path+'/apply',{...repeated,decisions:matchDecision,operationId:'bank-match-1',preview:repeat});expect(matched.status,JSON.stringify(await matched.clone().json())).toBe(201);expect((await matched.json()).eventCount).toBe(0);
    const conflict={...repeated,csv:'Date,Memo,Ref,Amount\n2026-01-03,Payroll,pay-1,26.00\n'};
    const conflictPreview=await post(path+'/preview',conflict),conflictData:any=await conflictPreview.json();expect(conflictData.rows[0].issues).toContain('external reference conflicts with a previously imported row');
    expect((await post(path+'/apply',{...conflict,decisions:[{sourceRow:2,action:'income'}],operationId:'bank-conflict',preview:conflictData})).status).toBe(400);
    const badCategory={...repeated,csv:'Date,Memo,Ref,Amount\n2026-01-05,Groceries,new-ref,-1.00\n'};
    const badCategoryPreview=await post(path+'/preview',badCategory),badCategoryData=await badCategoryPreview.json();
    expect((await post(path+'/apply',{...badCategory,decisions:[{sourceRow:2,action:'cash-spend',category:'invented'}],operationId:'bank-unknown-category',preview:badCategoryData})).status).toBe(400);
    expect((await (await fetch(base+'/api/unified/sync-info',{headers})).json() as any).revision).toBe(6);
    expect((await post(path+'/apply',{...repeated,decisions:matchDecision,operationId:'bank-match-stale',preview:{...repeat,sourceRevision:5}})).status).toBe(409);
    expect((await post(path+'/apply',{...repeated,decisions:matchDecision,operationId:'bank-match-forged',preview:{...repeat,rows:[]}})).status).toBe(409);
  });

  it('returns the original bank import receipt after SQLite/server restart', async () => {
    const dir=mkdtempSync(join(tmpdir(),'bank-csv-restart-')),dbPath=join(dir,'ledger.sqlite');
    let server=createApiServer({dbPath,token:'restart-token'});const entry={server,dir};running.push(entry);
    const start=async()=>{await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${(server.address() as {port:number}).port}`;};
    let base=await start();const headers={Authorization:'Bearer restart-token','Content-Type':'application/json'};
    const post=(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)});
    await post('/api/accounts',{operationId:'restart-open',expectedRevision:0,id:'checking',name:'Checking',type:'checking',openingDate:'2026-02-01',openingBalance:1000});
    const request={csv:'Date,Memo,Amount\n2026-02-02,Pay,2.00\n',mapping:{date:'Date',description:'Memo',amount:'Amount',positiveMeans:'inflow',dateFormat:'YYYY-MM-DD',decimalMark:'.',delimiter:',',zeroAmount:'review',missingAmount:'review'},expectedRevision:1};
    const preview=await post('/api/accounts/checking/import/csv/preview',request);expect(preview.status).toBe(200);const value=await preview.json();
    const apply={...request,operationId:'restart-import',decisions:[{sourceRow:2,action:'income'}],preview:value};
    const committed=await post('/api/accounts/checking/import/csv/apply',apply);expect(committed.status).toBe(201);const receipt=await committed.json();
    await new Promise<void>(resolve=>server.close(()=>resolve()));server=createApiServer({dbPath,token:'restart-token'});entry.server=server;base=await start();
    expect(await (await post('/api/accounts/checking/import/csv/apply',apply)).json()).toEqual(receipt);
    expect(await (await fetch(base+'/api/unified/projection',{headers})).json()).toMatchObject({bankBalances:{checking:1200},incomeTotal:200});
  });
});
