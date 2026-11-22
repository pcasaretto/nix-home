import { describe, expect, it } from 'vitest';
import { currentBudgetMonth } from '../src/budget-month.js';
import type { UnifiedEvent } from '../src/unified-ledger.js';

const hash = 'a'.repeat(64);
const baseline: UnifiedEvent = {
  id:'baseline', type:'imported-baseline', effectiveDate:'2026-11-01', recordedAt:'2026-11-01T00:00:00.000Z',
  sourceHash:hash, accounts:[{id:'checking',type:'checking',balance:10000}], categories:[{id:'food',available:900},{id:'new',available:50}], cardPaymentReserves:{},
};
const event = (id:string, type:UnifiedEvent['type'], data:Record<string,unknown>, date='2026-11-10'):UnifiedEvent => ({id,type,effectiveDate:date,recordedAt:`${date}T12:00:00.000Z`,...data} as UnifiedEvent);
const now = new Date(2026,10,20,12);

describe('current budget month',()=>{
  it('reports signed native assignments, purchases, refunds and applied corrections without using available as movement',()=>{
    const events:UnifiedEvent[]=[baseline,
      event('assign','allocation',{category:'food',delta:300}),
      event('release','allocation',{category:'food',delta:-50}),
      event('spend','cash-spend',{account:'checking',category:'food',amount:100}),
      event('purchase','card-purchase',{account:'visa',category:'food',amount:800}),
      event('correct','purchase-correct',{targetId:'purchase',amount:600}),
      event('refund','card-refund',{account:'visa',purchaseId:'purchase',amount:100}),
      event('future','allocation',{category:'future',delta:700},'2026-11-21'),
      event('next-month','allocation',{category:'later',delta:900},'2026-12-01'),
      event('born','allocation',{category:'born',delta:10}),
      event('born-release','allocation',{category:'born',delta:-10}),
    ];
    const month=currentBudgetMonth(events,[
      {sourceHash:hash,normalized:{month:'2026-11',categoryId:'food',assignedMinor:1200,activityMinor:-400,availableMinor:99999}},
      {sourceHash:hash,normalized:{month:'2026-11',categoryId:'new',assignedMinor:0,activityMinor:0,availableMinor:50}},
    ],now);
    expect(month).toEqual({month:'2026-11',defaultKnown:true,categories:{food:{assigned:1450,activity:-1000},new:{assigned:0,activity:0},born:{assigned:0,activity:0}}});
  });

  it('requires a unique exact-hash Plan row per baseline category and keeps native additions separate',()=>{
    const month=currentBudgetMonth([baseline,event('native','allocation',{category:'food',delta:-25}),event('born','allocation',{category:'after-baseline',delta:25})],[
      {sourceHash:hash,normalized:{month:'2026-11',categoryId:'food',assignedMinor:100,activityMinor:-20,availableMinor:80}},
      {sourceHash:hash,normalized:{month:'2026-11',categoryId:'food',assignedMinor:100,activityMinor:-20,availableMinor:80}},
      {sourceHash:'b'.repeat(64),normalized:{month:'2026-11',categoryId:'new',assignedMinor:700,activityMinor:-700,availableMinor:0}},
    ],now);
    expect(month.categories).toEqual({food:{assigned:null,activity:null},new:{assigned:null,activity:null},'after-baseline':{assigned:25,activity:0}});
    expect(month.defaultKnown).toBe(false);
  });
  it('applies voids and prior-month categorization to refunds of uncategorized card purchases',()=>{
    const events:UnifiedEvent[]=[
      event('spend','cash-spend',{account:'checking',category:'food',amount:200}),
      event('void','purchase-void',{targetId:'spend'}),
      event('old-purchase','card-purchase',{account:'visa',category:null,amount:500},'2026-10-30'),
      event('reclass','categorize',{targetId:'old-purchase',category:'food'},'2026-10-31'),
      event('old-refund','card-refund',{account:'visa',purchaseId:'old-purchase',amount:80}),
    ];
    expect(currentBudgetMonth(events,[],now)).toEqual({month:'2026-11',defaultKnown:true,categories:{food:{assigned:0,activity:80}}});
    expect(currentBudgetMonth([],[],new Date(2026,11,1))).toEqual({month:'2026-12',defaultKnown:true,categories:{}});
  });
});
