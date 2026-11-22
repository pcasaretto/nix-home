import { describe, expect, it } from 'vitest';
import { EventStore, project, type BudgetEvent } from '../src/domain.js';
const ev=(id:string, type:BudgetEvent['type'], data:Record<string,unknown>, month='2026-01'):BudgetEvent=>({id,operationId:id,type,effectiveDate:`${month}-10`,recordedAt:`${month}-10T12:00:00Z`,revision:0,data} as BudgetEvent);
describe('append-only budget domain',()=>{
 it('funds/reserves card purchase; payment is transfer, not expense',()=>{
 const events:BudgetEvent[]=[ev('a','assign',{categoryId:'food',amount:10000}),ev('p','card-purchase',{accountId:'visa',categoryId:'food',amount:4000})];
 const p=project(events); expect(p.paymentReserves.visa).toBe(4000); expect(p.expenseMinor).toBe(4000);
 const paid=project([...events,ev('pay','card-payment',{accountId:'visa',amount:4000})]); expect(paid.expenseMinor).toBe(4000); expect(paid.paymentReserves.visa).toBe(0);
 });
 it('keeps funding and uncategorized issues independently across month rollover',()=>{
 const p=project([ev('x','card-purchase',{accountId:'v',amount:900,categoryId:null})]);
 expect(p.fundingGaps.v).toBe(900); expect(p.uncategorized).toContain('x');
 });
 it('categorization does not invent funding; supports immutable correction/void',()=>{
 const original=ev('x','card-purchase',{accountId:'v',amount:900,categoryId:null});
 const categorized={...ev('c','categorize',{targetId:'x',categoryId:'food'}),recordedAt:'2026-01-11T12:00:00Z'};
 const p=project([original,categorized]); expect(p.uncategorized).toEqual([]); expect(p.fundingGaps.v).toBe(900);
 expect(project([original]).sourceEventIds).toEqual(['x']);
 });
 it('void reverses every purchase total and preserves history',()=>{
 const a=ev('a','assign',{categoryId:'food',amount:900}); const x=ev('x','card-purchase',{accountId:'v',categoryId:'food',amount:900}); const v=ev('v1','void',{targetId:'x'}); const p=project([a,x,v]);
 expect(p.expenseMinor).toBe(0); expect(p.accountLiabilities.v).toBe(0); expect(p.paymentReserves.v).toBe(0); expect(p.fundingGaps.v).toBe(0); expect(p.sourceEventIds).toEqual(['a','x','v1']);
 });
 it('keeps known account totals at zero when its final purchase is voided',()=>{
 const p=project([ev('x','card-purchase',{accountId:'v',categoryId:null,amount:900}),ev('z','void',{targetId:'x'})]);
 expect(p.accountLiabilities.v).toBe(0); expect(p.paymentReserves.v).toBe(0); expect(p.fundingGaps.v).toBe(0); expect(p.cashShortfalls.v).toBe(0);
 });
 it('categorization recomputes reserve and keeps prior-month issues visible',()=>{
 const jan=ev('x','card-purchase',{accountId:'v',categoryId:null,amount:900},'2026-01'); const a=ev('a','assign',{categoryId:'food',amount:900},'2026-01'); const c=ev('c','categorize',{targetId:'x',categoryId:'food'},'2026-02'); const p=project([jan,a,c],'2026-02');
 expect(p.uncategorized).toEqual([]); expect(p.paymentReserves.v).toBe(900); expect(p.fundingGaps.v).toBe(0); expect(p.months['2026-01'].uncategorized).toEqual([]);
 });
 it('idempotency no-op, rejects stale revisions and invalid money',()=>{
 const a=ev('a','assign',{categoryId:'food',amount:10}); const store=new EventStore(); store.append(a,0); store.append(a,1); expect(store.events).toHaveLength(1); expect(()=>store.append(ev('b','assign',{categoryId:'food',amount:1}),0)).toThrow(/revision/); expect(()=>project([ev('bad','assign',{categoryId:'x',amount:1.5})])).toThrow(/integer/);
 });
 it('consumes assignment funds only once across multiple purchases',()=>{
 const p=project([ev('a','assign',{categoryId:'food',amount:100}),ev('p1','card-purchase',{accountId:'v',categoryId:'food',amount:80}),ev('p2','card-purchase',{accountId:'v',categoryId:'food',amount:80})]);
 expect(p.paymentReserves.v).toBe(100); expect(p.fundingGaps.v).toBe(60);
 });
 it('does not reuse a category assignment across months',()=>{
 const p=project([ev('a','assign',{categoryId:'food',amount:100},'2026-01'),ev('p1','card-purchase',{accountId:'v',categoryId:'food',amount:80},'2026-01'),ev('p2','card-purchase',{accountId:'v',categoryId:'food',amount:80},'2026-02')]);
 expect(p.paymentReserves.v).toBe(80); expect(p.fundingGaps.v).toBe(80);
 });
 it('excludes events effective after the requested month cutoff',()=>{
 const p=project([ev('jan','card-purchase',{accountId:'v',categoryId:null,amount:900},'2026-01'),ev('feb','categorize',{targetId:'jan',categoryId:'food'},'2026-02')],'2026-01');
 expect(p.sourceEventIds).toEqual(['jan']); expect(p.uncategorized).toEqual(['jan']);
 });
 it('uses corrected historical categorization in represented month views',()=>{
 const p=project([ev('jan','card-purchase',{accountId:'v',categoryId:null,amount:900},'2026-01'),ev('a','assign',{categoryId:'food',amount:900},'2026-01'),ev('feb','categorize',{targetId:'jan',categoryId:'food'},'2026-02')],'2026-02');
 expect(p.months['2026-01'].uncategorized).toEqual([]); expect(p.months['2026-01'].fundingGaps.v??0).toBe(0); expect(p.paymentReserves.v).toBe(900);
 });
 it('does not clamp payment overspend from reserve or liability',()=>{
 const p=project([ev('x','card-purchase',{accountId:'v',categoryId:'food',amount:100}),ev('pay','card-payment',{accountId:'v',amount:150})]);
 expect(p.accountLiabilities.v).toBe(-50); expect(p.paymentReserves.v).toBe(-150); expect(p.cashShortfalls.v).toBe(150); expect(p.fundingGaps.v).toBe(0);
 });
 it('separates cash shortfalls from outstanding card funding gaps',()=>{
 const unfunded=project([ev('u','card-purchase',{accountId:'u',categoryId:'food',amount:100}),ev('up','card-payment',{accountId:'u',amount:100})]);
 expect(unfunded.accountLiabilities.u).toBe(0); expect(unfunded.fundingGaps.u).toBe(0); expect(unfunded.cashShortfalls.u).toBe(100);
 const funded=project([ev('a','assign',{categoryId:'food',amount:100}),ev('f','card-purchase',{accountId:'f',categoryId:'food',amount:100}),ev('fp','card-payment',{accountId:'f',amount:100})]);
 expect(funded.fundingGaps.f).toBe(0); expect(funded.cashShortfalls.f??0).toBe(0);
 });
 it('does not re-add an earlier cash deficit to later payments',()=>{
 const p=project([ev('u','card-purchase',{accountId:'v',categoryId:'food',amount:100}),ev('p1','card-payment',{accountId:'v',amount:50}),ev('p2','card-payment',{accountId:'v',amount:50})]);
 expect(p.cashShortfalls.v).toBe(100);
 });
 it('retains overpayment as negative liability without phantom card funding debt',()=>{
 const p=project([ev('x','card-purchase',{accountId:'v',categoryId:'food',amount:100}),ev('pay','card-payment',{accountId:'v',amount:150})]);
 expect(p.accountLiabilities.v).toBe(-50); expect(p.fundingGaps.v).toBe(0); expect(p.cashShortfalls.v).toBe(150);
 });

 it('keeps append order authoritative and does not project a fabricated next month',()=>{
 const later=ev('a','assign',{categoryId:'food',amount:100},'2026-02'); const earlier=ev('p','card-purchase',{accountId:'v',categoryId:'food',amount:50},'2026-01');
 expect(project([later,earlier]).fundingGaps.v).toBe(50); expect(project([earlier]).months['2026-02']).toBeUndefined();
 });
});
