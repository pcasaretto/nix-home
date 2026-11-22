import { describe, expect, it } from 'vitest';
// @ts-ignore
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
// @ts-ignore
import { DatabaseSync } from 'node:sqlite';
import { createApiServer } from '../src/server.js';

const jan=[
 {id:'opening-checking',type:'cash-opening',effectiveDate:'2026-01-01',recordedAt:'2026-01-01T12:00:00Z',account:'checking',amount:200000},
 {id:'opening-savings',type:'cash-opening',effectiveDate:'2026-01-01',recordedAt:'2026-01-01T12:00:00Z',account:'savings',amount:50000},
 {id:'jan-income',type:'income',effectiveDate:'2026-01-02',recordedAt:'2026-01-02T12:00:00Z',account:'checking',amount:100000},
 {id:'jan-food-allocation',type:'allocation',effectiveDate:'2026-01-03',recordedAt:'2026-01-03T12:00:00Z',category:'food',delta:30000},
 {id:'jan-home-allocation',type:'allocation',effectiveDate:'2026-01-03',recordedAt:'2026-01-03T12:00:00Z',category:'home',delta:20000},
 {id:'jan-cash-food',type:'cash-spend',effectiveDate:'2026-01-10',recordedAt:'2026-01-10T12:00:00Z',account:'checking',category:'food',amount:5000},
 {id:'jan-funded-card',type:'card-purchase',effectiveDate:'2026-01-15',recordedAt:'2026-01-15T12:00:00Z',account:'visa',category:'home',amount:8000},
 {id:'jan-uncategorized-unfunded',type:'card-purchase',effectiveDate:'2026-01-29',recordedAt:'2026-01-29T12:00:00Z',account:'visa',category:null,amount:12000},
];
const feb=[
 {id:'feb-income',type:'income',effectiveDate:'2026-02-01',recordedAt:'2026-02-01T12:00:00Z',account:'checking',amount:50000},
 {id:'feb-food-allocation',type:'allocation',effectiveDate:'2026-02-02',recordedAt:'2026-02-02T12:00:00Z',category:'food',delta:15000},
 {id:'feb-home-allocation',type:'allocation',effectiveDate:'2026-02-02',recordedAt:'2026-02-02T12:00:00Z',category:'home',delta:10000},
 {id:'feb-fund-prior',type:'reserve-allocation',effectiveDate:'2026-02-03',recordedAt:'2026-02-03T12:00:00Z',account:'visa',purchaseId:'jan-uncategorized-unfunded',sourceAccount:'checking',amount:12000},
 {id:'feb-categorize-prior',type:'categorize',effectiveDate:'2026-02-04',recordedAt:'2026-02-04T12:00:00Z',targetId:'jan-uncategorized-unfunded',category:'food'},
 {id:'feb-correction',type:'purchase-correct',effectiveDate:'2026-02-07',recordedAt:'2026-02-07T12:00:00Z',targetId:'jan-funded-card',amount:6000},
 {id:'feb-partial-payment',type:'card-payment',effectiveDate:'2026-02-08',recordedAt:'2026-02-08T12:00:00Z',account:'visa',sourceAccount:'checking',amount:5000},
 {id:'feb-final-payment',type:'card-payment',effectiveDate:'2026-02-09',recordedAt:'2026-02-09T12:00:00Z',account:'visa',sourceAccount:'checking',amount:13000},
 {id:'feb-void',type:'purchase-void',effectiveDate:'2026-02-10',recordedAt:'2026-02-10T12:00:00Z',targetId:'jan-cash-food'},
];

describe('financial acceptance over real SQLite HTTP API',()=>it('appends/retries/restarts a two-month ledger exactly once and demonstrates refund rejection explicitly',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'financial-acceptance-')),dbPath=join(dir,'ledger.sqlite'),auth={Authorization:'Bearer acceptance-token','Content-Type':'application/json'};
 let api=createApiServer({dbPath,token:'acceptance-token'});
 const start=async()=>{await new Promise<void>(resolve=>api.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${(api.address() as any).port}`;};
 let base=await start();
 const post=(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers:auth,body:JSON.stringify(body)});
 const projection=(date:string)=>fetch(`${base}/api/unified/projection?asOfDate=${date}`,{headers:auth}).then(r=>r.json());
 const dbSnapshot=()=>{const db=new DatabaseSync(dbPath);try{return {events:db.prepare('SELECT COUNT(*) AS n FROM events').get().n,receipts:db.prepare('SELECT COUNT(*) AS n FROM operation_receipts').get().n,revision:db.prepare('SELECT COALESCE(MAX(revision),0) AS n FROM events').get().n};}finally{db.close();}};
 try{
  const first=await post('/api/unified/events',{operationId:'financial-jan',expectedRevision:0,events:jan});expect(first.status).toBe(201);const janReceipt=await first.json();
  expect(janReceipt).toMatchObject({firstRevision:1,lastRevision:8,eventCount:8});
  expect(await projection('2026-01-31')).toMatchObject({totalBankCash:345000,envelopes:{food:25000,home:12000},cardReserves:{visa:8000},liabilities:{visa:20000},readyToAssign:300000,expenseTotal:25000,uncategorized:['jan-uncategorized-unfunded']});
  const second=await post('/api/unified/events',{operationId:'financial-feb',expectedRevision:8,events:feb});expect(second.status).toBe(201);const febReceipt=await second.json();expect(febReceipt).toMatchObject({firstRevision:9,lastRevision:17,eventCount:9});
  const final=await projection('2026-02-28');expect(final).toMatchObject({totalBankCash:382000,envelopes:{food:45000,home:24000},cardReserves:{visa:0},liabilities:{visa:0},readyToAssign:313000,expenseTotal:18000,uncategorized:[]});
  expect(final.readyToAssign+Object.values(final.envelopes).reduce((a:number,b:number)=>a+b,0)+Object.values(final.cardReserves).reduce((a:number,b:number)=>a+b,0)).toBe(final.totalBankCash);
  expect(final.sourceEventIds).toEqual([...jan,...feb].map(e=>e.id));
  const report=await fetch(`${base}/api/unified/report?startDate=2026-01-01&endDate=2026-02-28&groupBy=category`,{headers:auth}).then(r=>r.json());
  expect(report).toMatchObject({expenseMinor:18000});expect(report.transactions.some((e:any)=>e.type==='card-payment')).toBe(false);
  const refund={id:'paid-refund',type:'card-refund',effectiveDate:'2026-02-11',recordedAt:'2026-02-11T12:00:00Z',account:'visa',purchaseId:'jan-funded-card',amount:1000};
  const paidRefundResponse=await post('/api/unified/events',{operationId:'paid-refund-op',expectedRevision:17,events:[refund]});expect(paidRefundResponse.status).toBe(201);const paidRefundReceipt=await paidRefundResponse.json();
  expect(await projection('2026-02-28')).toMatchObject({totalBankCash:382000,cardCredits:{visa:1000},totalBudgetAssets:383000,envelopes:{food:45000,home:25000},readyToAssign:313000,expenseTotal:17000});
  expect(await (await post('/api/unified/events',{operationId:'financial-feb',expectedRevision:8,events:feb})).json()).toEqual(febReceipt);
  const refundBatch=[
   {id:'march-purchase',type:'card-purchase',effectiveDate:'2026-03-01',recordedAt:'2026-03-01T12:00:00Z',account:'visa',category:'food',amount:4000},
   {id:'march-refund',type:'card-refund',effectiveDate:'2026-03-02',recordedAt:'2026-03-02T12:00:00Z',account:'visa',purchaseId:'march-purchase',amount:1000},
  ];
  const refundApply=await post('/api/unified/events',{operationId:'prepayment-refund',expectedRevision:18,events:refundBatch});expect(refundApply.status).toBe(201);const refundReceipt=await refundApply.json();
  // Feb's paid refund leaves a 1,000 credit; March purchase consumes it, then
  // its 1,000 refund reduces the remaining 3,000 debt to 2,000.
  expect(await projection('2026-03-31')).toMatchObject({totalBankCash:382000,envelopes:{food:42000,home:25000},cardReserves:{visa:2000},liabilities:{visa:2000},readyToAssign:313000,expenseTotal:20000});

  const afterRefund=dbSnapshot();
  await new Promise<void>(resolve=>api.close(()=>resolve()));api=createApiServer({dbPath,token:'acceptance-token'});base=await start();
  expect(await (await post('/api/unified/events',{operationId:'financial-feb',expectedRevision:8,events:feb})).json()).toEqual(febReceipt);
  expect(await (await post('/api/unified/events',{operationId:'paid-refund-op',expectedRevision:17,events:[refund]})).json()).toEqual(paidRefundReceipt);
  expect(await (await post('/api/unified/events',{operationId:'prepayment-refund',expectedRevision:18,events:refundBatch})).json()).toEqual(refundReceipt);
  expect(dbSnapshot()).toEqual(afterRefund);
  expect(await projection('2026-02-28')).toMatchObject({totalBankCash:382000,readyToAssign:313000,liabilities:{visa:-1000},cardCredits:{visa:1000}});
  const db=new DatabaseSync(dbPath),jobsDb=new DatabaseSync(`${dbPath}.agent-jobs.sqlite`);try{
   jobsDb.prepare("INSERT INTO agent_job_events(command_id,job_id,revision,type,payload,fingerprint) VALUES('test-command','test-job',1,'queued','{}','test')").run();
   jobsDb.prepare("INSERT INTO agent_job_commands(command_id,fingerprint,sequence) VALUES('test-command','test',1)").run();
   for(const store of [db,jobsDb]){
    const tables=store.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r:any)=>r.name);
    for(const table of tables){expect(()=>store.exec(`UPDATE "${table}" SET rowid=rowid`),table).toThrow();expect(()=>store.exec(`DELETE FROM "${table}"`),table).toThrow();}
   }
  }finally{jobsDb.close();db.close();}
 }finally{await new Promise<void>(resolve=>api.close(()=>resolve()));rmSync(dir,{recursive:true,force:true});}
}));
