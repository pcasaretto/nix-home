import { describe, expect, it } from 'vitest';
import { projectUnified, type UnifiedEvent } from '../src/unified-ledger.js';

const ev = (id: string, type: UnifiedEvent['type'], data: Record<string, unknown>, date = '2026-01-10'): UnifiedEvent =>
  ({ id, type, effectiveDate: date, recordedAt: `${date}T12:00:00Z`, ...data }) as UnifiedEvent;
const open = ev('open', 'cash-opening', { account: 'checking', amount: 1000 });

describe('unified cash and card projection', () => {
  it('reserves a funded card purchase and payment reduces cash, reserve, and liability', () => {
    const events = [open, ev('a', 'allocation', { category: 'food', delta: 300 }), ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 100, id: 'p' }), ev('pay', 'card-payment', { account: 'visa', sourceAccount: 'checking', amount: 100 })] as UnifiedEvent[];
    const before = projectUnified(events.slice(0, 3));
    expect(before).toMatchObject({ bankBalances: { checking: 1000 }, envelopes: { food: 200 }, cardReserves: { visa: 100 }, readyToAssign: 700, liabilities: { visa: 100 }, expenseTotal: 100 });
    expect(projectUnified(events)).toMatchObject({ bankBalances: { checking: 900 }, envelopes: { food: 200 }, cardReserves: { visa: 0 }, readyToAssign: 700, liabilities: { visa: 0 }, expenseTotal: 100 });
  });
  it('keeps an uncategorized debt issue after direct reserve funding and full payment', () => {
    const events = [open, ev('u', 'card-purchase', { account: 'visa', category: null, amount: 100 }), ev('r', 'reserve-allocation', { account: 'visa', purchaseId: 'u', sourceAccount: 'checking', amount: 100 }), ev('pay', 'card-payment', { account: 'visa', sourceAccount: 'checking', amount: 100 })];
    expect(projectUnified(events)).toMatchObject({ uncategorized: ['u'], bankBalances: { checking: 900 }, cardReserves: { visa: 0 }, liabilities: { visa: 0 }, readyToAssign: 900 });
  });
  it('carries envelopes across months and cutoff excludes future events', () => {
    const events = [open, ev('a', 'allocation', { category: 'food', delta: 200 }, '2026-01-31'), ev('later', 'income', { account: 'checking', amount: 500 }, '2026-02-01')];
    expect(projectUnified(events, '2026-02-01').readyToAssign).toBe(1300);
    expect(projectUnified(events, '2026-01-31').readyToAssign).toBe(800);
  });
  it('rejects overdrafts, unreserved payment, unknown references, unsupported corrections, and unsafe values', () => {
    expect(projectUnified([open, ev('pay', 'card-payment', { account: 'visa', sourceAccount: 'checking', amount: 1 })])).toMatchObject({bankBalances:{checking:999},liabilities:{visa:-1},readyToAssign:1000});
    expect(() => projectUnified([open, ev('x', 'categorize', { targetId: 'missing', category: 'food' })] as UnifiedEvent[])).toThrow();
    expect(() => projectUnified([open, ev('x', 'void', { targetId: 'open' })] as UnifiedEvent[])).toThrow();
    expect(() => projectUnified([ev('open', 'cash-opening', { account: 'c', amount: Number.MAX_SAFE_INTEGER }), ev('i', 'income', { account: 'c', amount: 1 })])).toThrow();
  });
  it('does not mutate input records', () => { const events = [open]; const copy = structuredClone(events); projectUnified(events); expect(events).toEqual(copy); });
  it('categorizes a funded and paid uncategorized charge without reserving twice', () => {
    const events: UnifiedEvent[] = [open, ev('u', 'card-purchase', { account: 'visa', category: null, amount: 100 }), ev('r', 'reserve-allocation', { account: 'visa', purchaseId: 'u', sourceAccount: 'checking', amount: 100 }), ev('pay', 'card-payment', { account: 'visa', sourceAccount: 'checking', amount: 40 }), ev('cat', 'categorize', { targetId: 'u', category: 'food' })] as UnifiedEvent[];
    expect(projectUnified(events)).toMatchObject({ bankBalances: { checking: 960 }, cardReserves: { visa: 60 }, liabilities: { visa: 60 }, envelopes: {}, expenseTotal: 100, uncategorized: [] });
  });
  it('permits a partial payment up to cash, liability, and reserve', () => {
    expect(() => projectUnified([open, ev('a', 'allocation', { category: 'food', delta: 100 }), ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 100 }), ev('pay', 'card-payment', { account: 'visa', sourceAccount: 'checking', amount: 40 })] as UnifiedEvent[])).not.toThrow();
  });
  it('supports paid refunds as a credit asset and spends that credit before creating debt', () => {
    const events: UnifiedEvent[] = [
      ev('o','cash-opening',{account:'checking',amount:10000}),
      ev('a','allocation',{category:'food',delta:3000}),
      ev('p','card-purchase',{account:'visa',category:'food',amount:3000}),
      ev('pay','card-payment',{account:'visa',sourceAccount:'checking',amount:3000}),
      ev('r','card-refund',{account:'visa',purchaseId:'p',amount:1000},'2026-01-11'),
    ];
    expect(projectUnified(events)).toMatchObject({totalBankCash:7000,liabilities:{visa:-1000},cardCredits:{visa:1000},totalBudgetAssets:8000,envelopes:{food:1000},cardReserves:{visa:0},readyToAssign:7000,expenseTotal:2000});
    const spendCredit: UnifiedEvent[]=[...events,ev('p2','card-purchase',{account:'visa',category:'food',amount:600})];
    expect(projectUnified(spendCredit)).toMatchObject({liabilities:{visa:-400},cardCredits:{visa:400},envelopes:{food:400},cardReserves:{visa:0},readyToAssign:7000});
  });
  it('rejects unknown and repeated void targets', () => {
    const missing = ev('v', 'purchase-void', { targetId: 'missing' }) as UnifiedEvent;
    expect(() => projectUnified([open, missing])).toThrow();
    const events = [open, ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 10 }), ev('v', 'purchase-void', { targetId: 'p' }), ev('v2', 'purchase-void', { targetId: 'p' })] as UnifiedEvent[];
    expect(() => projectUnified(events)).toThrow();
  });
  it('keeps event history immutable through categorization', () => {
    const events = [open, ev('p', 'card-purchase', { account: 'visa', category: null, amount: 10 }), ev('c', 'categorize', { targetId: 'p', category: 'food' })] as UnifiedEvent[];
    const copy = structuredClone(events); expect(() => projectUnified(events)).not.toThrow(); expect(events).toEqual(copy);
  });
  it('voids an unpaid funded card purchase and restores its envelope', () => {
    const events: UnifiedEvent[] = [open, ev('a', 'allocation', { category: 'food', delta: 300 }), ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 100 }), ev('v', 'purchase-void', { targetId: 'p' }, '2026-01-11')];
    expect(projectUnified(events)).toMatchObject({ bankBalances: { checking: 1000 }, envelopes: { food: 300 }, cardReserves: { visa: 0 }, liabilities: { visa: 0 }, expenseTotal: 0, sourceEventIds: ['open', 'a', 'p', 'v'] });
  });
  it('voids cash spending and restores bank cash and envelope', () => {
    const events: UnifiedEvent[] = [open, ev('a', 'allocation', { category: 'food', delta: 100 }), ev('s', 'cash-spend', { account: 'checking', category: 'food', amount: 40 }), ev('v', 'purchase-void', { targetId: 's' })];
    expect(projectUnified(events)).toMatchObject({ bankBalances: { checking: 1000 }, envelopes: { food: 100 }, expenseTotal: 0 });
  });
  it('voids an unfunded uncategorized purchase without leaving a category issue', () => {
    const events: UnifiedEvent[] = [open, ev('p', 'card-purchase', { account: 'visa', category: null, amount: 100 }), ev('r', 'reserve-allocation', { account: 'visa', purchaseId: 'p', sourceAccount: 'checking', amount: 100 }), ev('v', 'purchase-void', { targetId: 'p' })];
    expect(projectUnified(events)).toMatchObject({ bankBalances: { checking: 1000 }, cardReserves: { visa: 0 }, liabilities: { visa: 0 }, expenseTotal: 0, uncategorized: [] });
  });
  it('honors historical cutoff before a later void', () => {
    const events: UnifiedEvent[] = [open, ev('a', 'allocation', { category: 'food', delta: 100 }), ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 60 }), ev('v', 'purchase-void', { targetId: 'p' }, '2026-02-01')];
    expect(projectUnified(events, '2026-01-31')).toMatchObject({ envelopes: { food: 40 }, liabilities: { visa: 60 }, expenseTotal: 60, sourceEventIds: ['open', 'a', 'p'] });
    expect(projectUnified(events).envelopes).toEqual({ food: 100 });
  });
  it('explicitly rejects voiding a purchase with a payment', () => {
    const events: UnifiedEvent[] = [open, ev('a', 'allocation', { category: 'food', delta: 100 }), ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 100 }), ev('pay', 'card-payment', { account: 'visa', sourceAccount: 'checking', amount: 50 }), ev('v', 'purchase-void', { targetId: 'p' })];
    expect(() => projectUnified(events)).toThrow('paid purchase void requires unsupported refund/credit semantics');
  });
  it('corrects an unpaid categorized card purchase downward and releases the excess envelope reserve once', () => {
    const events: UnifiedEvent[] = [open, ev('a', 'allocation', { category: 'food', delta: 300 }), ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 100 }), ev('c', 'purchase-correct', { targetId: 'p', amount: 60 }, '2026-01-11')];
    expect(projectUnified(events)).toMatchObject({ envelopes: { food: 240 }, cardReserves: { visa: 60 }, liabilities: { visa: 60 }, expenseTotal: 60, sourceEventIds: ['open', 'a', 'p', 'c'] });
  });
  it('corrects an unpaid categorized card purchase upward using category funds once', () => {
    const events: UnifiedEvent[] = [open, ev('a', 'allocation', { category: 'food', delta: 300 }), ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 100 }), ev('c', 'purchase-correct', { targetId: 'p', amount: 150 }, '2026-01-11')];
    expect(projectUnified(events)).toMatchObject({ envelopes: { food: 150 }, cardReserves: { visa: 150 }, liabilities: { visa: 150 }, expenseTotal: 150 });
  });
  it('splits a card increase into available category funding and unfunded liability', () => {
    const events: UnifiedEvent[] = [open, ev('a', 'allocation', { category: 'food', delta: 100 }), ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 100 }), ev('c', 'purchase-correct', { targetId: 'p', amount: 101 }, '2026-01-11')];
    expect(projectUnified(events)).toMatchObject({ envelopes: { food: 0 }, cardReserves: { visa: 100 }, liabilities: { visa: 101 }, expenseTotal: 101 });
  });
  it('corrects cash purchase spending and leaves earlier as-known cutoff unchanged', () => {
    const events: UnifiedEvent[] = [open, ev('a', 'allocation', { category: 'food', delta: 100 }), ev('s', 'cash-spend', { account: 'checking', category: 'food', amount: 40 }), ev('c', 'purchase-correct', { targetId: 's', amount: 60 }, '2026-01-11')];
    expect(projectUnified(events, '2026-01-10')).toMatchObject({ bankBalances: { checking: 960 }, envelopes: { food: 60 }, expenseTotal: 40, sourceEventIds: ['open', 'a', 's'] });
    expect(projectUnified(events)).toMatchObject({ bankBalances: { checking: 940 }, envelopes: { food: 40 }, expenseTotal: 60, sourceEventIds: ['open', 'a', 's', 'c'] });
  });
  it('allows signed cash corrections and rejects malformed references', () => {
    const events: UnifiedEvent[] = [open, ev('a', 'allocation', { category: 'food', delta: 100 }), ev('s', 'cash-spend', { account: 'checking', category: 'food', amount: 40 }), ev('c', 'purchase-correct', { targetId: 's', amount: 101 }, '2026-01-11')];
    expect(projectUnified(events)).toMatchObject({bankBalances:{checking:899},envelopes:{food:-1},expenseTotal:101});
    expect(projectUnified([open, ev('a', 'allocation', { category: 'food', delta: 100 }), ev('s', 'cash-spend', { account: 'checking', category: 'food', amount: 40 }), ev('c', 'purchase-correct', { targetId: 's', amount: 101 }, '2026-01-11')])).toMatchObject({bankBalances:{checking:899},envelopes:{food:-1},expenseTotal:101});
  });
  it('rejects corrections after a void, unknown targets, and paid card purchases', () => {
    const base = [open, ev('a', 'allocation', { category: 'food', delta: 200 }), ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 100 })] as UnifiedEvent[];
    expect(() => projectUnified([...base, ev('v', 'purchase-void', { targetId: 'p' }), ev('c', 'purchase-correct', { targetId: 'p', amount: 50 })] as UnifiedEvent[])).toThrow();
    expect(() => projectUnified([...base, ev('c', 'purchase-correct', { targetId: 'missing', amount: 50 })] as UnifiedEvent[])).toThrow();
    expect(() => projectUnified([...base, ev('pay', 'card-payment', { account: 'visa', sourceAccount: 'checking', amount: 20 }), ev('c', 'purchase-correct', { targetId: 'p', amount: 80 })] as UnifiedEvent[])).toThrow('paid purchase correction requires unsupported refund/credit semantics');
  });
  it('preserves immutable source event records and IDs through correction replay', () => {
    const events: UnifiedEvent[] = [open, ev('a', 'allocation', { category: 'food', delta: 200 }), ev('p', 'card-purchase', { account: 'visa', category: 'food', amount: 100 }), ev('c', 'purchase-correct', { targetId: 'p', amount: 60 }, '2026-01-11')];
    const snapshot = structuredClone(events); expect(projectUnified(events).sourceEventIds).toEqual(['open', 'a', 'p', 'c']); expect(events).toEqual(snapshot);
  });
});
