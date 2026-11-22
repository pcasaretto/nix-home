export type CashOpeningEvent = Readonly<{ id: string; type: 'cash-opening'; effectiveDate: string; recordedAt: string; account: string; amount: number }>;
export type IncomeEvent = Readonly<{ id: string; type: 'income'; effectiveDate: string; recordedAt: string; account: string; amount: number }>;
export type AllocationEvent = Readonly<{ id: string; type: 'allocation'; effectiveDate: string; recordedAt: string; category: string; delta: number }>;
export type CashSpendEvent = Readonly<{ id: string; type: 'cash-spend'; effectiveDate: string; recordedAt: string; account: string; category: string; amount: number }>;
export type CashTransferEvent = Readonly<{ id: string; type: 'cash-transfer'; effectiveDate: string; recordedAt: string; fromAccount: string; toAccount: string; amount: number }>;
export type CashEvent = CashOpeningEvent | IncomeEvent | AllocationEvent | CashSpendEvent | CashTransferEvent;
export interface CashProjection {
  balances: Record<string, number>;
  totalCash: number;
  categoryAvailable: Record<string, number>;
  readyToAssign: number;
  incomeTotal: number;
  expenseTotal: number;
}

const validDate = (date: unknown): date is string => {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
};
const safe = (n: number): number => {
  if (!Number.isSafeInteger(n)) throw Error('amount exceeds safe integer range');
  return n;
};
const add = (a: number, b: number): number => safe(a + b);
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
const identifier = (s: unknown): s is string => typeof s === 'string' && s.length > 0;

export function projectCash(events: readonly CashEvent[], asOfDate?: string): CashProjection {
  if (asOfDate !== undefined && !validDate(asOfDate)) throw Error('invalid as-of date');
  const ids = new Set<string>();
  for (const event of events) {
    if (!event || !identifier(event.id) || !validDate(event.effectiveDate) || typeof event.recordedAt !== 'string' || !Number.isFinite(Date.parse(event.recordedAt))) throw Error('invalid event metadata');
    if (ids.has(event.id)) throw Error('duplicate event ID');
    ids.add(event.id);
    if (event.type === 'cash-opening') {
      if (!identifier(event.account) || !Number.isSafeInteger(event.amount)) throw Error('invalid cash opening');
    } else if (event.type === 'income') {
      if (!identifier(event.account) || !positive(event.amount)) throw Error('invalid income');
    } else if (event.type === 'allocation') {
      if (!identifier(event.category) || !Number.isSafeInteger(event.delta)) throw Error('invalid allocation');
    } else if (event.type === 'cash-spend') {
      if (!identifier(event.account) || !identifier(event.category) || !positive(event.amount)) throw Error('invalid cash spend');
    } else if (event.type === 'cash-transfer') {
      if (!identifier(event.fromAccount) || !identifier(event.toAccount) || event.fromAccount === event.toAccount || !positive(event.amount)) throw Error('invalid cash transfer');
    } else throw Error('unsupported cash event type');
  }

  const balances: Record<string, number> = {};
  const categoryAvailable: Record<string, number> = {};
  let incomeTotal = 0;
  let expenseTotal = 0;
  const active = events.map((event, index) => ({ event, index }))
    .filter(({ event }) => asOfDate === undefined || event.effectiveDate <= asOfDate)
    .sort((a, b) => a.event.effectiveDate.localeCompare(b.event.effectiveDate) || a.index - b.index);
  const balanceOf = (account: string) => {
    if (!Object.hasOwn(balances, account)) throw Error(`unknown account: ${account}`);
    return balances[account];
  };
  for (const { event } of active) {
    switch (event.type) {
      case 'cash-opening':
        balances[event.account] = add(balances[event.account] ?? 0, event.amount);
        break;
      case 'income':
        balances[event.account] = add(balances[event.account] ?? 0, event.amount);
        incomeTotal = add(incomeTotal, event.amount);
        break;
      case 'allocation': {
        const current = categoryAvailable[event.category] ?? 0;
        const next = add(current, event.delta);
        categoryAvailable[event.category] = next;
        break;
      }
      case 'cash-spend': {
        const accountBalance = balanceOf(event.account);
        const envelope = categoryAvailable[event.category] ?? 0;
        balances[event.account] = add(accountBalance, -event.amount);
        categoryAvailable[event.category] = add(envelope, -event.amount);
        expenseTotal = add(expenseTotal, event.amount);
        break;
      }
      case 'cash-transfer': {
        const from = balanceOf(event.fromAccount);
        const to = balanceOf(event.toAccount);
        balances[event.fromAccount] = add(from, -event.amount);
        balances[event.toAccount] = add(to, event.amount);
        break;
      }
    }
  }
  const totalCash = Object.values(balances).reduce(add, 0);
  const allocated = Object.values(categoryAvailable).reduce(add, 0);
  return { balances, totalCash, categoryAvailable, readyToAssign: add(totalCash, -allocated), incomeTotal, expenseTotal };
}
