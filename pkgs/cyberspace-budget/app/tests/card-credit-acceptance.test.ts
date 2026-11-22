import { describe, expect, it } from 'vitest';
import { projectUnified, type UnifiedEvent } from '../src/unified-ledger.js';

const e = (id: string, type: string, day: number, data: Record<string, unknown>): UnifiedEvent => ({ id, type, effectiveDate: `2026-01-${String(day).padStart(2, '0')}`, recordedAt: `2026-01-${String(day).padStart(2, '0')}T12:00:00Z`, ...data } as UnifiedEvent);
const opening = (extra: UnifiedEvent[] = []) => [e('open','cash-opening',1,{account:'bank',amount:10000}), e('allocate','allocation',2,{category:'food',delta:3000}), ...extra];
const project = (events: UnifiedEvent[]) => projectUnified(events);

describe('positive card credit accounting', () => {
  it('does not create cash credit from a refund of unfunded debt', () => {
    const p = project([e('open','cash-opening',1,{account:'bank',amount:10000}),e('buy','card-purchase',2,{account:'visa',category:'food',amount:1000}),e('refund','card-refund',3,{account:'visa',purchaseId:'buy',amount:1000})]);
    expect(p).toMatchObject({totalBankCash:10000,cardCredits:{},envelopes:{},cardReserves:{},liabilities:{visa:0},readyToAssign:10000,expenseTotal:0});
  });
  it('spends credit fully while reducing liability and never inventing reserves', () => {
    const p = project(opening([e('prior','card-purchase',3,{account:'visa',category:'food',amount:1000}), e('paid','card-payment',4,{account:'visa',sourceAccount:'bank',amount:1000}), e('refund','card-refund',5,{account:'visa',purchaseId:'prior',amount:1000}), e('spend','card-purchase',6,{account:'visa',category:'food',amount:600})]));
    expect(p).toMatchObject({totalBankCash:9000,cardCredits:{},envelopes:{food:2400},cardReserves:{},liabilities:{visa:-400},readyToAssign:7000,expenseTotal:600});
  });
  it('reserves only category-funded amount after consuming positive credit', () => {
    const events = opening([e('prior','card-purchase',3,{account:'visa',category:'food',amount:1000}),e('paid','card-payment',4,{account:'visa',sourceAccount:'bank',amount:1000}),e('refund','card-refund',5,{account:'visa',purchaseId:'prior',amount:400}),e('allocate-extra','allocation',6,{category:'food',delta:200}),e('spend','card-purchase',7,{account:'visa',category:'food',amount:600})]);
    expect(project(events)).toMatchObject({totalBankCash:9000,cardCredits:{},envelopes:{food:2000},cardReserves:{visa:200},liabilities:{visa:200},readyToAssign:6800,expenseTotal:1200});
  });
  it('matches full required 3,000 refund-credit and subsequent spend checkpoints', () => {
    const events = [e('open','cash-opening',1,{account:'bank',amount:10000}),e('allocate','allocation',2,{category:'food',delta:3000}),e('purchase','card-purchase',3,{account:'visa',category:'food',amount:3000}),e('payment','card-payment',4,{account:'visa',sourceAccount:'bank',amount:3000}),e('refund','card-refund',5,{account:'visa',purchaseId:'purchase',amount:1000})];
    expect(project(events)).toMatchObject({totalBankCash:7000,cardCredits:{visa:1000},envelopes:{food:1000},cardReserves:{},liabilities:{visa:-1000},readyToAssign:7000,expenseTotal:2000});
    expect(project([...events,e('spend','card-purchase',6,{account:'visa',category:'food',amount:600})])).toMatchObject({totalBankCash:7000,cardCredits:{visa:400},envelopes:{food:400},cardReserves:{},liabilities:{visa:-400},readyToAssign:7000,expenseTotal:2600});
    const firstSpend=[...events,e('spend','card-purchase',6,{account:'visa',category:'food',amount:600})];
    expect(project(firstSpend)).toMatchObject({cardCredits:{visa:400},envelopes:{food:400},cardReserves:{},liabilities:{visa:-400},readyToAssign:7000,expenseTotal:2600});
    expect(project([...firstSpend,e('allocate-extra','allocation',7,{category:'food',delta:200}),e('spend-again','card-purchase',8,{account:'visa',category:'food',amount:600})])).toMatchObject({totalBankCash:7000,cardCredits:{},envelopes:{food:0},cardReserves:{visa:200},liabilities:{visa:200},readyToAssign:6800,expenseTotal:3200});
  });
});
