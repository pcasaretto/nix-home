import { describe, expect, it } from 'vitest';
import { proposeUnifiedBudget, type UnifiedBudgetProposalRequest } from '../src/unified-budget-proposal.js';
import type { UnifiedEvent } from '../src/unified-ledger.js';
import { projectCategoryMetadata } from '../src/category-metadata.js';

const event = (id: string, type: UnifiedEvent['type'], date: string, fields: Record<string, unknown>): UnifiedEvent => ({ id, type, effectiveDate: date, recordedAt: `${date}T12:00:00Z`, ...fields }) as UnifiedEvent;
const request = (events: UnifiedEvent[], extra: Partial<UnifiedBudgetProposalRequest> = {}): UnifiedBudgetProposalRequest => ({ targetMonth: '2026-04', completeMonths: ['2026-01','2026-02','2026-03'], confirmCompleteHistory: true, excludedCategoryIds: ['protected'], policy: 'top-up-available-to-average', sourceRevision: events.length, events, ...extra });

describe('unified typed budget proposal', () => {
  it('averages cash and card spending, excludes transfers/payments/openings, rounds integer minor units and previews top-ups', () => {
    const events = [
      event('open','cash-opening','2026-01-01',{account:'bank',amount:2500}),
      event('open2','cash-opening','2026-01-01',{account:'savings',amount:0}),
      event('a1','allocation','2026-01-02',{category:'food',delta:200}),
      event('a2','allocation','2026-02-02',{category:'food',delta:200}),
      event('a3','allocation','2026-03-02',{category:'food',delta:200}),
      event('c1','cash-spend','2026-01-10',{account:'bank',category:'food',amount:100}),
      event('p1','card-purchase','2026-02-10',{account:'visa',category:'food',amount:101}),
      event('p2','card-purchase','2026-03-10',{account:'visa',category:'food',amount:100}),
      event('pay','card-payment','2026-03-11',{account:'visa',sourceAccount:'bank',amount:50}),
      event('t','cash-transfer','2026-03-12',{fromAccount:'bank',toAccount:'savings',amount:40}),
      event('x','allocation','2026-04-01',{category:'protected',delta:50}),
    ];
    const p = proposeUnifiedBudget(request(events));
    expect(p.rows.find(r => r.categoryId === 'food')).toMatchObject({ averageMinor: 100, availableBeforeMinor: 299, targetAvailableMinor: 299, deltaMinor: 0 });
    expect(p.rows.find(r => r.categoryId === 'protected')).toMatchObject({ availableBeforeMinor: 50, deltaMinor: 0, excluded: true });
    expect(p).toMatchObject({ fundingAvailableMinor: 1850, fundingRequirementMinor: 0, eligible: true });
  });
  it('requires explicit completed history and policy confirmation', () => {
    const base = request([]);
    expect(() => proposeUnifiedBudget({...base, confirmCompleteHistory: false})).toThrow(/confirm/);
    expect(() => proposeUnifiedBudget({...base, policy: 'replace-assignments' as never})).toThrow(/policy/);
  });
  it('rejects incomplete/nonconsecutive history and warns without blocking deliberate shortfalls', () => {
    const events = [event('o','cash-opening','2026-01-01',{account:'bank',amount:1000}), ...['2026-01','2026-02','2026-03'].flatMap((m,i)=>[event(`a${i}`,'allocation',`${m}-01`,{category:'food',delta:100}),event(`s${i}`,'cash-spend',`${m}-10`,{account:'bank',category:'food',amount:100})]),event('protect','allocation','2026-03-20',{category:'protected',delta:700})];
    expect(() => proposeUnifiedBudget(request(events,{completeMonths:['2026-01','2026-02','2026-04']}))).toThrow(/consecutive/);
    const p = proposeUnifiedBudget(request(events,{targetMonth:'2026-04'}));
    expect(p.rows.find(r=>r.categoryId==='food')).toMatchObject({averageMinor:100,availableBeforeMinor:0,deltaMinor:100});
    expect(p).toMatchObject({fundingRequirementMinor:100,fundingAvailableMinor:0,shortfallMinor:100,eligible:true});
  });
  it('does not count deficits as funding or count covering them as new positive commitments', () => {
    const events=[event('o','cash-opening','2026-01-01',{account:'bank',amount:900}),...['2026-01','2026-02','2026-03'].map((month,i)=>event(`s${i}`,'cash-spend',`${month}-10`,{account:'bank',category:'food',amount:200})),event('protect','allocation','2026-03-20',{category:'protected',delta:250})];
    expect(proposeUnifiedBudget(request(events))).toMatchObject({fundingAvailableMinor:50,fundingRequirementMinor:800,shortfallMinor:150,eligible:true});
  });
  it('accounts for voided purchases and does not double count voided activity', () => {
    const events = [event('o','cash-opening','2026-01-01',{account:'bank',amount:1000}),event('a','allocation','2026-01-01',{category:'food',delta:100}),event('s','cash-spend','2026-01-10',{account:'bank',category:'food',amount:80}),event('v','purchase-void','2026-01-11',{targetId:'s'})];
    expect(proposeUnifiedBudget(request(events)).rows.find(r=>r.categoryId==='food')?.averageMinor).toBe(0);
  });
  it('resolves group exclusions from metadata and unions/deduplicates explicit categories', () => {
    const metadata=projectCategoryMetadata([{id:'g',type:'group-created',groupId:'home',name:'Home',order:0},{id:'c1',type:'category-created',categoryId:'rent',name:'Rent',groupId:'home',order:0},{id:'c2',type:'category-created',categoryId:'power',name:'Power',groupId:'home',order:1}],19);
    const p=proposeUnifiedBudget(request([], {excludedCategoryIds:['rent'],excludedGroupIds:['home'],metadata}));
    expect(p.resolvedCategoryIds).toEqual(['power','rent']);
    expect(p).toMatchObject({excludedGroupIds:['home'],metadataSourceRevision:19});
    expect(p.rows.every(row=>row.excluded&&row.deltaMinor===0)).toBe(true);
    expect(()=>proposeUnifiedBudget(request([],{excludedGroupIds:['typo'],metadata}))).toThrow(/unknown excluded group/);
  });
});
