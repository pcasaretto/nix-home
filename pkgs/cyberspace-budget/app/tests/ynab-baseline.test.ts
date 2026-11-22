import { describe, expect, it } from 'vitest';
import { projectUnified, type UnifiedEvent } from '../src/unified-ledger.js';

const base = {
 id:'baseline', type:'imported-baseline', effectiveDate:'2026-11-15', recordedAt:'2026-11-15T12:00:00Z',
 sourceHash:'a'.repeat(64),
 accounts:[{id:'checking',type:'checking',balance:10000},{id:'visa',type:'card',balance:2500},{id:'brokerage',type:'tracking',balance:50000}],
 categories:[{id:'food',available:2000}], cardPaymentReserves:{visa:1000},
} as unknown as UnifiedEvent;
const event=(id:string,type:UnifiedEvent['type'],data:Record<string,unknown>):UnifiedEvent=>({id,type,effectiveDate:'2026-11-16',recordedAt:'2026-11-16T12:00:00Z',...data} as UnifiedEvent);

describe('imported migration baseline',()=>{
 it('seeds budget cash, liability, tracking, category availability and reserve exactly once',()=>{
  expect(projectUnified([base])).toMatchObject({ bankBalances:{checking:10000},totalBankCash:10000,liabilities:{visa:2500},trackingBalances:{brokerage:50000},envelopes:{food:2000},cardReserves:{visa:1000},readyToAssign:7000,expenseTotal:0});
 });
 it('continues native activity from the baseline without treating tracking as budget cash',()=>{
  const p=projectUnified([base,event('s','cash-spend',{account:'checking',category:'food',amount:500})]);
  expect(p).toMatchObject({bankBalances:{checking:9500},trackingBalances:{brokerage:50000},envelopes:{food:1500},readyToAssign:7000,expenseTotal:500});
 });
 it('rejects a native write dated before baseline',()=>{
  expect(()=>projectUnified([base,{...event('s','income',{account:'checking',amount:100}),effectiveDate:'2026-11-14'}])).toThrow(/before imported baseline/);
 });
});
