import { describe, expect, it } from 'vitest';
import { projectCash, type CashEvent } from '../src/cash-ledger.js';

const ev = (id: string, type: CashEvent['type'], data: Record<string, unknown>, date = '2026-01-10'): CashEvent =>
  ({ id, type, effectiveDate: date, recordedAt: `${date}T12:00:00Z`, ...data }) as CashEvent;

describe('independent cash-envelope replay', () => {
  it('conserves opening cash, income, allocation and funded cash spend', () => {
    const p = projectCash([
      ev('o', 'cash-opening', { account: 'checking', amount: 1000 }),
      ev('i', 'income', { account: 'checking', amount: 500 }),
      ev('a', 'allocation', { category: 'food', delta: 600 }),
      ev('s', 'cash-spend', { account: 'checking', category: 'food', amount: 200 }),
    ]);
    expect(p).toEqual({ balances: { checking: 1300 }, totalCash: 1300, categoryAvailable: { food: 400 }, readyToAssign: 900, incomeTotal: 500, expenseTotal: 200 });
  });
  it('permits signed allocations below zero and above cash', () => {
    expect(projectCash([ev('a', 'allocation', { category: 'food', delta: -1 })]).categoryAvailable.food).toBe(-1);
    expect(projectCash([ev('o', 'cash-opening', { account: 'c', amount: 10 }), ev('a', 'allocation', { category: 'food', delta: 11 })]).categoryAvailable.food).toBe(11);
  });
  it('transfers cash between known accounts without changing cash totals', () => {
    const p = projectCash([ev('o', 'cash-opening', { account: 'a', amount: 100 }), ev('ob', 'cash-opening', { account: 'b', amount: 0 }), ev('t', 'cash-transfer', { fromAccount: 'a', toAccount: 'b', amount: 40 })]);
    expect(p.balances).toEqual({ a: 60, b: 40 }); expect(p.totalCash).toBe(100); expect(p.incomeTotal).toBe(0); expect(p.expenseTotal).toBe(0);
  });
  it('sorts by effective date stably and excludes future events at cutoff', () => {
    const p = projectCash([ev('i', 'income', { account: 'c', amount: 10 }, '2026-01-02'), ev('o', 'cash-opening', { account: 'c', amount: 5 }, '2026-01-01'), ev('f', 'income', { account: 'c', amount: 99 }, '2026-02-01')], '2026-01-31');
    expect(p.balances.c).toBe(15); expect(p.incomeTotal).toBe(10);
  });
  it('allows overspend and incremental cover without inventing available cash', () => {
    const base=[ev('o','cash-opening',{account:'c',amount:1000}),ev('a','allocation',{category:'food',delta:900}),ev('b','allocation',{category:'rent',delta:100}),ev('s','cash-spend',{account:'c',category:'food',amount:1000})];
    expect(projectCash(base).categoryAvailable.food).toBe(-100);
    expect(projectCash([...base,ev('cover','allocation',{category:'food',delta:50})]).categoryAvailable.food).toBe(-50);
    expect(projectCash([...base,ev('new','allocation',{category:'new',delta:1})]).categoryAvailable.new).toBe(1);
    expect(projectCash([...base,ev('deepen','allocation',{category:'food',delta:-1})]).categoryAvailable.food).toBe(-101);
  });
  it('rejects invalid metadata, duplicate ids, unknown accounts, invalid transfers and unsafe totals', () => {
    expect(() => projectCash([ev('', 'income', { account: 'c', amount: 1 })])).toThrow();
    expect(() => projectCash([ev('x', 'income', { account: 'c', amount: 1 }), ev('x', 'income', { account: 'c', amount: 1 })])).toThrow();
    expect(() => projectCash([ev('s', 'cash-spend', { account: 'missing', category: 'food', amount: 1 })])).toThrow();
    expect(() => projectCash([ev('o', 'cash-opening', { account: 'c', amount: 1 }), ev('t', 'cash-transfer', { fromAccount: 'c', toAccount: 'c', amount: 1 })])).toThrow();
    expect(() => projectCash([ev('a', 'cash-opening', { account: 'c', amount: Number.MAX_SAFE_INTEGER }), ev('b', 'income', { account: 'c', amount: 1 })])).toThrow();
  });
  it('does not mutate input events', () => {
    const events = [ev('o', 'cash-opening', { account: 'c', amount: 10 })]; const snapshot = structuredClone(events);
    projectCash(events); expect(events).toEqual(snapshot);
  });
});
