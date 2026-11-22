import {describe,it,expect} from 'vitest';
import {buildReport} from '../src/reporting.js';
import type {UnifiedEvent} from '../src/unified-ledger.js';
const e=(id:string,type:UnifiedEvent['type'],data:Record<string,unknown>,date='2026-01-10')=>({id,type,effectiveDate:date,recordedAt:`${date}T12:00:00Z`,...data}) as UnifiedEvent;
describe('deterministic unified reporting',()=>{
 it('combines cash/card purchases, honors categorization and voids, excludes transfers/payments, and drills down exactly',()=>{
  const events:UnifiedEvent[]=[e('open','cash-opening',{account:'bank',amount:1000}),e('open2','cash-opening',{account:'savings',amount:0}),e('alloc','allocation',{category:'food',delta:500}),e('cash','cash-spend',{account:'bank',category:'food',amount:100}),e('card','card-purchase',{account:'visa',category:null,amount:200}),e('cat','categorize',{targetId:'card',category:'food'}),e('reserve','reserve-allocation',{account:'visa',purchaseId:'card',sourceAccount:'bank',amount:200}),e('voided','cash-spend',{account:'bank',category:'food',amount:50}),e('void','purchase-void',{targetId:'voided'}),e('income','income',{account:'bank',amount:300}),e('transfer','cash-transfer',{fromAccount:'bank',toAccount:'savings',amount:10}),e('payment','card-payment',{account:'visa',sourceAccount:'bank',amount:10})];
  const r=buildReport(events,10,{startDate:'2026-01-01',endDate:'2026-01-31',groupBy:'category'});
  expect(r).toMatchObject({sourceRevision:10,expenseMinor:300,incomeMinor:300,groups:[{key:'food',amount:300,transactionIds:['cash','card']}]});
  expect(r.transactions.map(x=>x.id)).toEqual(['cash','card','income']);
 });
 it('rejects invalid dates, unsupported filters, and overlong range',()=>{for(const q of [{startDate:'2026-02-30',endDate:'2026-03-01',groupBy:'category'},{startDate:'2025-01-01',endDate:'2026-03-01',groupBy:'category'},{startDate:'2026-01-01',endDate:'2026-01-01',groupBy:'payee'},{startDate:'2026-01-01',endDate:'2026-01-01',groupBy:'category',payee:'x'}])expect(()=>buildReport([],0,q)).toThrow();});
});
