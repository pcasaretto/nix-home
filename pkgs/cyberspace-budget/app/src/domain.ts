export type BudgetEvent =
  | Readonly<{ id: string; operationId: string; type: 'assign'; effectiveDate: string; recordedAt: string; revision: number; data: Readonly<{ categoryId: string; amount: number }> }>
  | Readonly<{ id: string; operationId: string; type: 'card-purchase'; effectiveDate: string; recordedAt: string; revision: number; data: Readonly<{ accountId: string; categoryId: string | null; amount: number }> }>
  | Readonly<{ id: string; operationId: string; type: 'card-payment'; effectiveDate: string; recordedAt: string; revision: number; data: Readonly<{ accountId: string; amount: number }> }>
  | Readonly<{ id: string; operationId: string; type: 'categorize'; effectiveDate: string; recordedAt: string; revision: number; data: Readonly<{ targetId: string; categoryId: string }> }>
  | Readonly<{ id: string; operationId: string; type: 'void'; effectiveDate: string; recordedAt: string; revision: number; data: Readonly<{ targetId: string }> }>;

function validDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.valueOf()) && d.toISOString().slice(0, 10) === v;
}
function safeAdd(a: number, b: number): number {
  const n = a + b;
  if (!Number.isSafeInteger(n)) throw Error('cumulative amount exceeds safe integer range');
  return n;
}
function validate(e: BudgetEvent): void {
  if (!e || typeof e.id !== 'string' || !e.id || typeof e.operationId !== 'string' || !e.operationId || !Number.isSafeInteger(e.revision) || e.revision < 0 || !validDate(e.effectiveDate) || !Number.isFinite(Date.parse(e.recordedAt))) throw Error('invalid event metadata');
  const d = e.data as Record<string, unknown>;
  const exact = (keys: string[]) => { if (!d || typeof d !== 'object' || Object.keys(d).sort().join(',') !== keys.sort().join(',')) throw Error('invalid event payload'); };
  if (e.type === 'assign') { exact(['categoryId', 'amount']); if (typeof d.categoryId !== 'string' || !d.categoryId) throw Error('invalid category identifier'); }
  else if (e.type === 'card-purchase') { exact(['accountId', 'categoryId', 'amount']); if (typeof d.accountId !== 'string' || !d.accountId || !(d.categoryId === null || (typeof d.categoryId === 'string' && d.categoryId))) throw Error('invalid purchase identifier'); }
  else if (e.type === 'card-payment') { exact(['accountId', 'amount']); if (typeof d.accountId !== 'string' || !d.accountId) throw Error('invalid account identifier'); }
  else if (e.type === 'categorize') { exact(['targetId', 'categoryId']); if (typeof d.targetId !== 'string' || !d.targetId || typeof d.categoryId !== 'string' || !d.categoryId) throw Error('invalid categorization'); }
  else if (e.type === 'void') { exact(['targetId']); if (typeof d.targetId !== 'string' || !d.targetId) throw Error('invalid void target'); }
  else throw Error('unsupported event type');
  if ('amount' in d && (!Number.isSafeInteger(d.amount) || (d.amount as number) < 0)) throw Error('amount must be a non-negative safe integer');
}
function clone(e: BudgetEvent): BudgetEvent { return Object.freeze({ ...e, data: Object.freeze({ ...e.data }) }) as BudgetEvent; }
export class EventStore {
  #events: BudgetEvent[] = [];
  #operations = new Map<string, string>();
  get events(): readonly BudgetEvent[] { return Object.freeze(this.#events.map(clone)); }
  append(e: BudgetEvent, expected: number): 'appended' | 'duplicate' {
    validate(e); const fp = JSON.stringify(e); const old = this.#operations.get(e.operationId);
    if (old !== undefined) { if (old !== fp) throw Error('operation ID reused with different payload'); return 'duplicate'; }
    if (this.#events.some(x => x.id === e.id)) throw Error('duplicate event ID');
    if (expected !== this.#events.length) throw Error(`revision conflict: expected ${expected}, actual ${this.#events.length}`);
    this.#events.push(clone(e)); this.#operations.set(e.operationId, fp); return 'appended';
  }
}
export interface Projection {
  sourceEventIds: string[]; expenseMinor: number; accountLiabilities: Record<string, number>;
  bankCashMovements: Record<string, number>; paymentReserves: Record<string, number>;
  fundingGaps: Record<string, number>; cashShortfalls: Record<string, number>;
  uncategorized: string[]; months: Record<string, { fundingGaps: Record<string, number>; uncategorized: string[] }>;

}
type Purchase = { id: string; account: string; category: string | null; amount: number; month: string; voided: boolean };
export function project(events: readonly BudgetEvent[], asOfMonth?: string): Projection {
  if (asOfMonth !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(asOfMonth)) throw Error('invalid as-of month');
  const allIds = new Set<string>();
  for (const e of events) { validate(e); if (allIds.has(e.id)) throw Error('duplicate event ID'); allIds.add(e.id); }
  const active = events.map((event, index) => ({ event, index })).filter(({ event }) => !asOfMonth || event.effectiveDate.slice(0, 7) <= asOfMonth)
    .sort((a, b) => a.event.effectiveDate.localeCompare(b.event.effectiveDate) || a.index - b.index).map(x => x.event);
  const assignments = new Map<string, number>(); const purchases = new Map<string, Purchase>();
  const payments: Extract<BudgetEvent, { type: 'card-payment' }>[] = [];
  for (const e of active) {
    if (e.type === 'assign') { const key = `${e.effectiveDate.slice(0, 7)}:${e.data.categoryId}`; assignments.set(key, safeAdd(assignments.get(key) ?? 0, e.data.amount)); }
    else if (e.type === 'card-purchase') purchases.set(e.id, { id: e.id, account: e.data.accountId, category: e.data.categoryId, amount: e.data.amount, month: e.effectiveDate.slice(0, 7), voided: false });
    else if (e.type === 'categorize') { const p = purchases.get(e.data.targetId); if (!p) throw Error('unknown correction target'); p.category = e.data.categoryId; }
    else if (e.type === 'void') { const p = purchases.get(e.data.targetId); if (!p || p.voided) throw Error('unknown or voided target'); p.voided = true; }
    else payments.push(e);
  }
  const liability: Record<string, number> = {}; const bank: Record<string, number> = {}; const reserves: Record<string, number> = {};
  const gaps: Record<string, number> = {}; const cash: Record<string, number> = {}; const months: Projection['months'] = {};
  let expense = 0; const uncategorized: string[] = []; const spentByCategoryMonth = new Map<string, number>();
  const monthFor = (month: string) => months[month] ?? (months[month] = { fundingGaps: {}, uncategorized: [] });
  for (const p of purchases.values()) {
    if (p.voided) continue;
    expense = safeAdd(expense, p.amount); liability[p.account] = safeAdd(liability[p.account] ?? 0, p.amount);
    const m = monthFor(p.month);
    if (p.category === null) { uncategorized.push(p.id); m.uncategorized.push(p.id); }
    const k = `${p.month}:${p.category ?? ''}`; const usedBefore = spentByCategoryMonth.get(k) ?? 0;
    const fundedBefore = Math.min(assignments.get(k) ?? 0, usedBefore); const fundedAfter = Math.min(assignments.get(k) ?? 0, safeAdd(usedBefore, p.amount));
    const used = fundedAfter - fundedBefore; spentByCategoryMonth.set(k, safeAdd(usedBefore, p.amount));
    reserves[p.account] = safeAdd(reserves[p.account] ?? 0, used);
    const gap = p.amount - used; gaps[p.account] = safeAdd(gaps[p.account] ?? 0, gap); m.fundingGaps[p.account] = safeAdd(m.fundingGaps[p.account] ?? 0, gap);
  }
  for (const e of payments) {
    const account = e.data.accountId; bank[account] = safeAdd(bank[account] ?? 0, -e.data.amount);
    liability[account] = safeAdd(liability[account] ?? 0, -e.data.amount);
    const reserve = reserves[account] ?? 0; reserves[account] = safeAdd(reserve, -e.data.amount);
    const shortfall = Math.max(0, -reserves[account]); cash[account] = Math.max(cash[account] ?? 0, shortfall);
  }
  for (const account of new Set([...Object.keys(liability), ...Object.keys(reserves)])) {
    gaps[account] = Math.max(0, liability[account] - Math.max(0, reserves[account] ?? 0));
  }
  for (const p of purchases.values()) if (p.voided) {
    liability[p.account] ??= 0; reserves[p.account] ??= 0; gaps[p.account] ??= 0; cash[p.account] ??= 0;
  }
  return { sourceEventIds: active.map(e => e.id), expenseMinor: expense, accountLiabilities: liability, bankCashMovements: bank, paymentReserves: reserves, fundingGaps: gaps, cashShortfalls: cash, uncategorized, months };
}
