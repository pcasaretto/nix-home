import { describe, expect, it } from 'vitest';
import { buildReport } from '../src/reporting.js';
import { proposeUnifiedBudget } from '../src/unified-budget-proposal.js';
import { previewReconciliation } from '../src/reconciliation.js';
import type { UnifiedEvent } from '../src/unified-ledger.js';

const ev=(id:string,type:UnifiedEvent['type'],effectiveDate:string,fields:Record<string,unknown>)=>({id,type,effectiveDate,recordedAt:`${effectiveDate}T12:00:00Z`,...fields}) as UnifiedEvent;
const history:UnifiedEvent[]=[ev('opening','cash-opening','2026-01-01',{account:'bank',amount:100000}),ev('alloc','allocation','2026-01-02',{category:'food',delta:30000}),ev('buy','card-purchase','2026-01-10',{account:'visa',category:'food',amount:10000}),ev('refund','card-refund','2026-03-02',{account:'visa',purchaseId:'buy',amount:2000})];
describe('card credit integration',()=>{
 it('dates refund expense and drilldown at refund effective date, preserving purchase gross',()=>{
  const jan=buildReport(history,4,{startDate:'2026-01-01',endDate:'2026-01-31',groupBy:'month'}),mar=buildReport(history,4,{startDate:'2026-03-01',endDate:'2026-03-31',groupBy:'month'});
  expect(jan.expenseMinor).toBe(10000);expect(jan.transactions.map(x=>x.id)).toEqual(['buy']);expect(mar.expenseMinor).toBe(-2000);expect(mar.transactions[0]).toMatchObject({id:'refund',date:'2026-03-02',type:'card-refund',account:'visa',category:'food',amount:-2000,purchaseId:'buy'});
 });
 it('uses signed refund movements in net-spending average and exposes negative allocation policy',()=>{
  const events=[...history,ev('feb','cash-spend','2026-02-10',{account:'bank',category:'food',amount:3000})];
  const proposal=proposeUnifiedBudget({events,targetMonth:'2026-04',completeMonths:['2026-01','2026-02','2026-03'],confirmCompleteHistory:true,excludedCategoryIds:[],policy:'top-up-available-to-average',sourceRevision:5});
  expect(proposal.rows.find(x=>x.categoryId==='food')?.referenceSpendingMinor).toEqual([10000,3000,-2000]);
  expect(proposal.rows.find(x=>x.categoryId==='food')?.averageMinor).toBe(3667);
  expect(proposal).toHaveProperty('netNegativeMonthPolicy');
 });
 it('converts signed owed/credit statement liability and accepts a reviewed credit',()=>{
  const events=[ev('purchase','card-purchase','2026-01-10',{account:'visa',category:'food',amount:10000}),ev('payment','card-payment','2026-02-01',{account:'visa',sourceAccount:'bank',amount:10000}),ev('refund','card-refund','2026-03-02',{account:'visa',purchaseId:'purchase',amount:2000})];
  const preview=previewReconciliation({events,sourceRevision:3,account:'visa',cutoff:'2026-03-02',statementBalanceMinor:2000,includedTransactionIds:['purchase','payment','refund'],completeHistoryAttested:true});
  expect(preview).toMatchObject({calculatedBalanceMinor:2000,statementBalanceMinor:2000,discrepancyMinor:0,reconcilable:true});
 });
});
