import { describe, expect, it } from 'vitest';
import { projectUnified, type UnifiedEvent } from '../src/unified-ledger.js';
import { buildReport } from '../src/reporting.js';
import { previewReconciliation } from '../src/reconciliation.js';

const e=(id:string,type:UnifiedEvent['type'],date:string,fields:Record<string,unknown>)=>({id,type,effectiveDate:date,recordedAt:`${date}T12:00:00Z`,...fields}) as UnifiedEvent;
const base:UnifiedEvent[]=[
 e('opening-checking','cash-opening','2026-01-01',{account:'checking',amount:200000}),
 e('opening-savings','cash-opening','2026-01-01',{account:'savings',amount:50000}),
 e('jan-income','income','2026-01-02',{account:'checking',amount:100000}),
 e('jan-food-allocation','allocation','2026-01-03',{category:'food',delta:30000}),
 e('jan-home-allocation','allocation','2026-01-03',{category:'home',delta:20000}),
 e('jan-cash-food','cash-spend','2026-01-10',{account:'checking',category:'food',amount:5000}),
 e('jan-funded-card','card-purchase','2026-01-15',{account:'visa',category:'home',amount:8000}),
 e('jan-uncategorized-unfunded','card-purchase','2026-01-29',{account:'visa',category:null,amount:12000}),

 e('feb-income','income','2026-02-01',{account:'checking',amount:50000}),
 e('feb-food-allocation','allocation','2026-02-02',{category:'food',delta:15000}),
 e('feb-home-allocation','allocation','2026-02-02',{category:'home',delta:10000}),
 // Resolve funding first. Classification remains outstanding independently.
 e('feb-fund-prior','reserve-allocation','2026-02-03',{account:'visa',purchaseId:'jan-uncategorized-unfunded',sourceAccount:'checking',amount:12000}),
 // Categorizing after funding must not reserve this purchase again.
 e('feb-categorize-prior','categorize','2026-02-04',{targetId:'jan-uncategorized-unfunded',category:'food'}),
 e('feb-correction','purchase-correct','2026-02-07',{targetId:'jan-funded-card',amount:6000}),
 e('feb-partial-payment','card-payment','2026-02-08',{account:'visa',sourceAccount:'checking',amount:5000}),
 e('feb-final-payment','card-payment','2026-02-09',{account:'visa',sourceAccount:'checking',amount:13000}),
 e('feb-void','purchase-void','2026-02-10',{targetId:'jan-cash-food'}),
];
function checkpoint(events:UnifiedEvent[],date:string,expected:{bank:number;envelopes:Record<string,number>;reserves:Record<string,number>;liabilities:Record<string,number>;rta:number;expense:number}) {
 const p=projectUnified(events,date);
 expect(p.totalBankCash,JSON.stringify({bank:p.bankBalances,liabilities:p.liabilities,reserves:p.cardReserves,source:p.sourceEventIds})).toBe(expected.bank);
 expect(p.readyToAssign+Object.values(p.envelopes).reduce((a,b)=>a+b,0)+Object.values(p.cardReserves).reduce((a,b)=>a+b,0)).toBe(expected.bank);
 expect(p).toMatchObject({envelopes:expected.envelopes,cardReserves:expected.reserves,liabilities:expected.liabilities,readyToAssign:expected.rta,expenseTotal:expected.expense});
 return p;
}
describe('two-month financial acceptance reference',()=>{
 it('keeps independent uncategorized and unfunded card issues through rollover and corrections',()=>{
  // Independently computed: opening 2500 + Jan income 1000 - cash spend 50 = 3450; Jan liability is 200.
  const jan=checkpoint(base,'2026-01-31',{bank:345000,envelopes:{food:25000,home:12000},reserves:{visa:8000},liabilities:{visa:20000},rta:300000,expense:25000});
  expect(jan.uncategorized).toEqual(['jan-uncategorized-unfunded']);
  // February income raises cash to 4000 after the retroactive cash void; 180 of payments leave 3820.
  const feb=checkpoint(base,'2026-02-28',{bank:382000,envelopes:{food:45000,home:24000},reserves:{visa:0},liabilities:{visa:0},rta:313000,expense:18000});
  expect(feb.uncategorized).toEqual([]);
  expect(feb.sourceEventIds).toContain('jan-uncategorized-unfunded');
  expect(feb.sourceEventIds).toContain('feb-categorize-prior');
  expect(feb.sourceEventIds).toContain('feb-correction');
  expect(feb.sourceEventIds).toContain('feb-void');
  expect(buildReport(base,base.length,{startDate:'2026-01-01',endDate:'2026-02-28',groupBy:'category'})).toMatchObject({expenseMinor:18000});
  expect(base.find(x=>x.id==='jan-funded-card')).toMatchObject({amount:8000});
 });
 it('preserves original source IDs and event payloads under month-specific projections',()=>{
  const snapshot=structuredClone(base);
  const jan=projectUnified(base,'2026-01-31'),feb=projectUnified(base,'2026-02-28');
  expect(jan.sourceEventIds).not.toContain('feb-fund-prior');
  expect(feb.sourceEventIds).toContain('feb-fund-prior');
  expect(base).toEqual(snapshot);
 });
 it('tracks a paid-card refund as a separate card-credit asset',()=>{
  const unsupported=e('paid-refund','card-refund','2026-02-11',{account:'visa',purchaseId:'jan-funded-card',amount:1000});
  expect(projectUnified([...base,unsupported] as unknown as UnifiedEvent[])).toMatchObject({liabilities:{visa:-1000},cardCredits:{visa:1000},totalBudgetAssets:383000,readyToAssign:313000,expenseTotal:17000,envelopes:{food:45000,home:25000}});
 });
 it('supports a linked pre-payment refund within the remaining purchase amount',()=>{
  const events:UnifiedEvent[]=[e('open','cash-opening','2026-03-01',{account:'checking',amount:10000}),e('assign','allocation','2026-03-01',{category:'food',delta:5000}),e('purchase','card-purchase','2026-03-02',{account:'visa',category:'food',amount:3000}),e('refund','card-refund','2026-03-03',{account:'visa',purchaseId:'purchase',amount:1000})] as UnifiedEvent[];
  expect(projectUnified(events)).toMatchObject({bankBalances:{checking:10000},envelopes:{food:3000},cardReserves:{visa:2000},liabilities:{visa:2000},expenseTotal:2000,readyToAssign:5000});
  expect(buildReport(events,events.length,{startDate:'2026-03-01',endDate:'2026-03-31',groupBy:'category'})).toMatchObject({expenseMinor:2000,groups:[{key:'food',amount:2000,transactionIds:['purchase','refund']}]});
  const reconciliation=previewReconciliation({events,sourceRevision:events.length,account:'visa',cutoff:'2026-03-03',statementBalanceMinor:-2000,includedTransactionIds:['purchase','refund'],completeHistoryAttested:true});
  expect(reconciliation).toMatchObject({calculatedBalanceMinor:-2000,discrepancyMinor:0,reconcilable:true,includedEventIds:['purchase','refund']});
  expect(()=>projectUnified([...events,e('excess','card-refund','2026-03-04',{account:'visa',purchaseId:'purchase',amount:2001})] as unknown as UnifiedEvent[])).toThrow(/refund exceeds/);

 });
});
