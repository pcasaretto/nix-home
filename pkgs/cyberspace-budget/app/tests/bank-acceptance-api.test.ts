import { describe, expect, it } from 'vitest';
// @ts-ignore Node 22+ built-ins.
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
// @ts-ignore Node 22+ built-ins.
import { tmpdir } from 'node:os';
// @ts-ignore Node 22+ built-in.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';
import { createBackup, restoreBackup } from '../src/backup.js';

describe('bank acceptance and isolated recovery over authenticated HTTP/SQLite', () => {
  it('imports reviewed bank activity once, reconciles evidence, and serves the recovered ledger', async () => {
    const dir=mkdtempSync(join(tmpdir(),'bank-acceptance-')), dbPath=join(dir,'financial.sqlite'), backupRoot=join(dir,'backups'), restoreDir=join(dir,'restore');
    let server=createApiServer({dbPath,token:'bank-acceptance-test'});
    const launch=async()=>{await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${(server.address() as any).port}`;};
    let base=await launch(); const headers={Authorization:'Bearer bank-acceptance-test','Content-Type':'application/json'};
    const post=(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)});
    const get=(path:string)=>fetch(base+path,{headers});
    const projection=()=>get('/api/unified/projection').then(r=>r.json());
    const snapshot=()=>{const db=new DatabaseSync(dbPath);try{return {events:(db.prepare('SELECT COUNT(*) n FROM events').get() as any).n,receipts:(db.prepare('SELECT COUNT(*) n FROM operation_receipts').get() as any).n,revision:(db.prepare('SELECT COALESCE(MAX(revision),0) n FROM events').get() as any).n};}finally{db.close();}};
    try {
      for(const [id,name,type,openingBalance] of [['checking','Checking','checking',100000],['savings','Savings','savings',50000],['card','Daily Card','card',0]] as const){const r=await post('/api/accounts',{operationId:`open-${id}`,expectedRevision:id==='checking'?0:id==='savings'?1:2,id,name,type,openingDate:'2026-06-01',openingBalance});expect(r.status,JSON.stringify(await r.clone().json())).toBe(201);}
      const metadata=await post('/api/category-metadata/events',{operationId:'food-metadata',expectedRevision:3,events:[{id:'food-category',type:'category-created',categoryId:'food',name:'Food',groupId:null,order:0}]});expect(metadata.status).toBe(201);
      const seeded=await post('/api/unified/events',{operationId:'bank-seed',expectedRevision:4,events:[
        {id:'food-allocation',type:'allocation',effectiveDate:'2026-06-02',recordedAt:'2026-06-02T10:01:00Z',category:'food',delta:10000},
        {id:'bank-transfer',type:'cash-transfer',effectiveDate:'2026-06-04',recordedAt:'2026-06-04T10:00:00Z',fromAccount:'checking',toAccount:'savings',amount:15000},
        {id:'card-food-purchase',type:'card-purchase',effectiveDate:'2026-06-05',recordedAt:'2026-06-05T10:00:00Z',account:'card',category:'food',amount:3000},
        {id:'bank-card-payment',type:'card-payment',effectiveDate:'2026-06-06',recordedAt:'2026-06-06T10:00:00Z',account:'card',sourceAccount:'checking',amount:3000}
      ]});expect(seeded.status,JSON.stringify(await seeded.clone().json())).toBe(201);
      const pending=await post('/api/unified/events',{operationId:'pending-after-statement',expectedRevision:8,events:[{id:'pending-withdrawal',type:'cash-spend',effectiveDate:'2026-06-06',recordedAt:'2026-06-06T11:00:00Z',account:'checking',category:'food',amount:2000}]});expect(pending.status).toBe(201);
      const csv='Date,Memo,Amount\n2026-06-02,Payroll,200.00\n2026-06-03,Groceries,-50.00\n2026-06-04,Transfer,-150.00\n2026-06-06,Card payment,-30.00\n';
      const mapping={date:'Date',description:'Memo',amount:'Amount',positiveMeans:'inflow',dateFormat:'YYYY-MM-DD',decimalMark:'.',delimiter:',',zeroAmount:'review',missingAmount:'review'};
      const request={csv,mapping,expectedRevision:9}; const route='/api/accounts/checking/import/csv';
      const previewResponse=await post(route+'/preview',request);expect(previewResponse.status).toBe(200);const preview:any=await previewResponse.json();
      expect(preview.rows.map((r:any)=>r.sourceRow)).toEqual([2,3,4,5]);
      expect(preview.rows.map((r:any)=>r.matchCandidates.map((c:any)=>c.eventId))).toEqual([[],[],['bank-transfer'],['bank-card-payment']]);
      const decisions=[{sourceRow:2,action:'income'},{sourceRow:3,action:'cash-spend',category:'food'},{sourceRow:4,action:'match-existing',candidateId:'bank-transfer'},{sourceRow:5,action:'match-existing',candidateId:'bank-card-payment'}];
      const applyRequest={...request,operationId:'bank-csv-review',decisions,preview};const applied=await post(route+'/apply',applyRequest);expect(applied.status,JSON.stringify(await applied.clone().json())).toBe(201);const importReceipt=await applied.json();expect(importReceipt.eventCount).toBe(2);
      const exactRetry=await post(route+'/apply',applyRequest);expect(await exactRetry.json()).toEqual(importReceipt);
      expect((await post(route+'/apply',{...applyRequest,operationId:'bank-csv-reuse'})).status).toBe(409);
      const p:any=await projection();
      // Openings are not income; the unreviewed pending withdrawal lowers working cash and raises spending.
      expect(p).toMatchObject({bankBalances:{checking:95000,savings:65000},totalBankCash:160000,incomeTotal:20000,expenseTotal:10000,liabilities:{card:0},cardReserves:{card:0}});
      expect(p.readyToAssign).toBeGreaterThanOrEqual(0);expect(p.readyToAssign+Object.values(p.envelopes).reduce((a:number,b:number)=>a+b,0)+Object.values(p.cardReserves).reduce((a:number,b:number)=>a+b,0)).toBe(160000);
      const csvEvidence:any=(await get('/api/unified/events').then(r=>r.json())).events;
      const rawReceiptDb=new DatabaseSync(dbPath);let evidence:any;try{evidence=rawReceiptDb.prepare("SELECT evidence FROM operation_receipts WHERE operation_id='bank-csv-review'").get();}finally{rawReceiptDb.close();}
      const storedCsvEvidence=JSON.parse(evidence.evidence);expect(storedCsvEvidence).toMatchObject({kind:'bank-csv-import',sourceHash:preview.sourceHash,request:{csv}});expect(storedCsvEvidence.preview.rows).toEqual(preview.rows);
      const manual={accountType:'checking',accountName:'Checking',cutoff:'2026-06-06',statedClosingBalance:97000,reviewedIds:['open-checking:0',`bank-csv:${preview.sourceHash}:2`,`bank-csv:${preview.sourceHash}:3`,'bank-transfer','bank-card-payment'],completeHistory:true};
      const reconPath='/api/accounts/checking/reconciliation/preview';const reconResponse=await post(reconPath,manual);expect(reconResponse.status).toBe(200);const recon:any=await reconResponse.json();
      expect(recon).toMatchObject({openingBalance:100000,calculatedStatementBalance:97000,workingBalance:95000,discrepancy:0});expect(recon.excludedIds).toContain('pending-withdrawal');
      const approval={...manual,operationId:'bank-statement-approval',sourceRevision:recon.sourceRevision,preview:recon};const beforeApproval=snapshot(),projectionBeforeApproval=await projection();const approved=await post('/api/accounts/checking/reconciliation/approve',approval);expect(approved.status).toBe(201);const approvalReceipt=await approved.json();expect(snapshot()).toEqual({...beforeApproval,receipts:beforeApproval.receipts+1});expect(await projection()).toEqual(projectionBeforeApproval);
      const records:any=await get('/api/accounts/reconciliations').then(r=>r.json());expect(records.records).toMatchObject([{status:'snapshot-bound',receipt:approvalReceipt,evidence:{kind:'bank-reconciliation',request:manual,preview:recon}}]);
      const badCases=[{...manual,operationId:'wrong-close',statedClosingBalance:96999},{...manual,operationId:'no-anchor',reviewedIds:['bank-payroll']},{...manual,operationId:'unknown-id',reviewedIds:[...manual.reviewedIds,'missing-event']}];for(const body of badCases){const r=await post('/api/accounts/checking/reconciliation/approve',{...body,sourceRevision:recon.sourceRevision,preview:recon});expect(r.status).toBeGreaterThanOrEqual(400);}expect(snapshot()).toEqual({...beforeApproval,receipts:beforeApproval.receipts+1});
      await new Promise<void>(resolve=>server.close(()=>resolve()));
      const backup=await createBackup(dbPath,backupRoot,{quiescent:true});expect(backup.manifest.components.map((c:any)=>c.kind)).toContain('financial');
      mkdirSync(restoreDir);await restoreBackup(backup.directory,restoreDir);const restoredPath=join(restoreDir,'financial.sqlite');
      expect(backup.manifest.components.find((c:any)=>c.kind==='agent-jobs')?.status).toBe('present');
      expect(backup.manifest.components.find((c:any)=>c.kind==='financial')?.dbId).toBeTruthy();
      expect(readdirSync(restoreDir).sort()).toEqual(['financial.sqlite','financial.sqlite.agent-jobs.sqlite']);
      server=createApiServer({dbPath:restoredPath,token:'bank-acceptance-test'});base=await launch();
      const recoveredAccounts:any=await get('/api/accounts').then(r=>r.json());
      expect(recoveredAccounts.accounts).toEqual(expect.arrayContaining([{id:'checking',name:'Checking',type:'checking',closed:false,balance:95000},{id:'savings',name:'Savings',type:'savings',closed:false,balance:65000},{id:'card',name:'Daily Card',type:'card',closed:false,balance:0}]));
      expect(await get('/api/unified/sync-info').then(r=>r.json())).toMatchObject({databaseId:backup.manifest.components.find((c:any)=>c.kind==='financial')?.dbId,revision:beforeApproval.revision});
      expect(await projection()).toMatchObject({totalBankCash:160000,incomeTotal:20000,expenseTotal:10000});
      expect(await (await post(route+'/apply',applyRequest)).json()).toEqual(importReceipt);
      expect((await get('/api/accounts/reconciliations').then(r=>r.json()) as any).records).toMatchObject([{status:'snapshot-bound',receipt:approvalReceipt}]);
      const restoredReceipts=snapshot();expect(restoredReceipts).toEqual({...beforeApproval,receipts:beforeApproval.receipts+1});expect((await post(route+'/apply',applyRequest)).status).toBe(201);
      const final:any=await projection();expect(final).toMatchObject({bankBalances:{checking:95000,savings:65000},totalBankCash:160000,incomeTotal:20000,expenseTotal:10000});
      expect(csvEvidence.filter((event:any)=>event.id.startsWith(`bank-csv:${preview.sourceHash}:`))).toHaveLength(2);
    } finally { await new Promise<void>(resolve=>server.close(()=>resolve())); rmSync(dir,{recursive:true,force:true}); }
  });
});
