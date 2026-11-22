import type { UnifiedEvent } from './unified-ledger.js';

export type BudgetMonth = Readonly<{
  month: string;
  categories: Record<string, { assigned: number | null; activity: number | null }>;
  /** Whether categories absent from this record have known zero movement; baseline categories remain explicit nulls when evidence is missing. */
  defaultKnown: boolean;
}>;

type PlanHistoryRow = Readonly<{ sourceHash?: unknown; normalized?: unknown }>;

const add = (current: number, delta: number): number | null => {
  const next = current + delta;
  return Number.isSafeInteger(next) ? next : null;
};
const monthOf = (date: string) => date.slice(0, 7);

/** Current local month through local today, inclusive; future-dated and future-month events are excluded. */
export function currentBudgetMonth(events: readonly UnifiedEvent[], planRows: readonly PlanHistoryRow[] = [], now = new Date()): BudgetMonth {
  const year = now.getFullYear(), monthIndex = now.getMonth();
  const month = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
  const cutoff = `${month}-${String(now.getDate()).padStart(2, '0')}`;
  const baseline = events.find((event): event is Extract<UnifiedEvent, { type: 'imported-baseline' }> => event.type === 'imported-baseline');
  const cutover = baseline && monthOf(baseline.effectiveDate) === month;
  const categories: Record<string, { assigned: number | null; activity: number | null }> = Object.create(null);
  const addCategory = (id: string) => { categories[id] ??= { assigned: 0, activity: 0 }; };
  if (cutover && baseline) for (const category of baseline.categories) addCategory(category.id);

  const planByCategory = new Map<string, ({ assigned: number; activity: number } | null)[]>();
  if (cutover && baseline) {
    for (const row of planRows) {
      const normalized = row.normalized;
      if (row.sourceHash !== baseline.sourceHash || !normalized || typeof normalized !== 'object' || Array.isArray(normalized)) continue;
      const plan = normalized as Record<string, unknown>;
      if (plan.month !== month || typeof plan.categoryId !== 'string' || !plan.categoryId.trim()) continue;
      const matches = planByCategory.get(plan.categoryId) ?? [];
      if (!Number.isSafeInteger(plan.assignedMinor) || !Number.isSafeInteger(plan.activityMinor) || !Number.isSafeInteger(plan.availableMinor)) matches.push(null);
      else matches.push({ assigned: plan.assignedMinor as number, activity: plan.activityMinor as number });
      planByCategory.set(plan.categoryId, matches);
    }
    for (const category of baseline.categories) {
      const rows = planByCategory.get(category.id);
      const one = rows?.length === 1 ? rows[0] : null;
      categories[category.id] = one ? { ...one } : { assigned: null, activity: null };
    }
  }

  const active = events.filter(event => monthOf(event.effectiveDate) === month && event.effectiveDate <= cutoff && (!baseline || !cutover || event.effectiveDate >= baseline.effectiveDate));
  const purchases = new Map<string, { category: string | null; amount: number; type: 'cash-spend' | 'card-purchase'; effectiveDate: string }>();
  for (const event of events) if ((event.type === 'cash-spend' || event.type === 'card-purchase') && event.effectiveDate <= cutoff) purchases.set(event.id, { category: event.category, amount: event.amount, type: event.type, effectiveDate: event.effectiveDate });
  const actions = new Map<string, UnifiedEvent>();
  for (const event of events) if (event.effectiveDate <= cutoff && (event.type === 'categorize' || event.type === 'purchase-correct' || event.type === 'purchase-void')) actions.set(event.targetId, event);
  const voided = new Set([...actions].filter(([, action]) => action.type === 'purchase-void').map(([id]) => id));

  const movement = (category: string, field: 'assigned' | 'activity', amount: number) => {
    addCategory(category);
    const current = categories[category][field];
    categories[category][field] = current === null ? null : add(current, amount);
  };
  for (const event of active) {
    if (event.type === 'allocation') movement(event.category, 'assigned', event.delta);
    else if (event.type === 'cash-spend' || event.type === 'card-purchase') {
      if (voided.has(event.id)) continue;
      const target = purchases.get(event.id)!;
      const action = actions.get(event.id);
      if (action?.type === 'categorize') target.category = action.category;
      if (target.category) movement(target.category, 'activity', -(action?.type === 'purchase-correct' ? action.amount : target.amount));
    } else if (event.type === 'card-refund') {
      const purchase = purchases.get(event.purchaseId);
      if (purchase && !voided.has(event.purchaseId)) {
        const action = actions.get(event.purchaseId);
        const category = action?.type === 'categorize' ? action.category : purchase.category;
        if (category) movement(category, 'activity', event.amount);
      }
    }
  }
  const defaultKnown = !baseline || !cutover || baseline.categories.every(category => categories[category.id]?.assigned !== null && categories[category.id]?.activity !== null);
  return { month, categories, defaultKnown };
}
