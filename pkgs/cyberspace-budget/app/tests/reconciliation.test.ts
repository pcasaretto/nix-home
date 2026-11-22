import { describe, expect, it } from 'vitest';
import { previewReconciliation } from '../src/reconciliation.js';

const events = [
 { id:'p1',type:'card-purchase',account:'visa',amount:1200,effectiveDate:'2026-01-03',category:null },
 { id:'p2',type:'card-purchase',account:'visa',amount:500,effectiveDate:'2026-02-02',category:'food' },
 { id:'pay',type:'card-payment',account:'visa',amount:700,effectiveDate:'2026-02-05',sourceAccount:'checking' },
] as any[];
const input = { events, sourceRevision:3, account:'visa', cutoff:'2026-02-05', statementBalanceMinor:-1000, includedTransactionIds:['p1','p2','pay'], completeHistoryAttested:true };
describe('manual statement reconciliation preview',()=>{
 it('uses explicit reviewed IDs and signed liability balance; excludes later payments',()=>{
  const result=previewReconciliation(input);
  expect(result).toMatchObject({calculatedBalanceMinor:-1000,statementBalanceMinor:-1000,discrepancyMinor:0,includedEventIds:['p1','p2','pay'],excludedEventIds:[],reconcilable:true});
 });
 it('rejects missing complete-history attestation instead of assuming zero opening liability',()=>expect(()=>previewReconciliation({...input,completeHistoryAttested:false})).toThrow(/complete history/));
 it('does not fabricate an adjustment on mismatch',()=>{
  const result=previewReconciliation({...input,statementBalanceMinor:-900});
  expect(result).toMatchObject({discrepancyMinor:-100,reconcilable:false});
  expect(result).not.toHaveProperty('adjustment');
 });
 it('retains uncategorized warning independently',()=>expect(previewReconciliation(input).unresolvedUncategorizedIds).toEqual(['p1']));

 it('rejects unsupported corrections and voids instead of computing a misleading balance',()=>{
  expect(()=>previewReconciliation({...input,events:[...events,{id:'c1',type:'purchase-correct',targetId:'p1',amount:1300,effectiveDate:'2026-02-04',recordedAt:'2026-02-04T00:00:00Z'}] as any})).toThrow(/correction/);
  expect(()=>previewReconciliation({...input,events:[...events,{id:'v1',type:'purchase-void',targetId:'p1',effectiveDate:'2026-02-04',recordedAt:'2026-02-04T00:00:00Z'}] as any})).toThrow(/void/);
 });
 it('rejects unreviewed, duplicate and wrong-account IDs',()=>{
  expect(()=>previewReconciliation({...input,includedTransactionIds:['unknown']})).toThrow();
  expect(()=>previewReconciliation({...input,includedTransactionIds:['p1','p1']})).toThrow();
  expect(()=>previewReconciliation({...input,account:'other'})).toThrow();
 });
});
