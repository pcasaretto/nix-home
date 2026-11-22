import { fundingHeadroom, projectUnified, type UnifiedEvent } from './unified-ledger.js';
import type { CategoryMetadataProjection } from './category-metadata.js';

export interface UnifiedBudgetProposalRequest {
  events: readonly UnifiedEvent[];
  targetMonth: string;
  completeMonths: readonly string[];
  confirmCompleteHistory: boolean;
  excludedCategoryIds: readonly string[];
  excludedGroupIds?: readonly string[];
  metadata?: CategoryMetadataProjection;
  policy: 'top-up-available-to-average';
  sourceRevision: number;
}
export interface UnifiedBudgetProposalRow {
  categoryId: string;
  referenceSpendingMinor: number[];
  averageMinor: number;
  availableBeforeMinor: number;
  targetAvailableMinor: number;
  deltaMinor: number;
  excluded: boolean;
}
export interface UnifiedBudgetProposal {
  targetMonth: string;
  referenceMonths: string[];
  sourceRevision: number;
  policy: 'top-up-available-to-average';
  rows: UnifiedBudgetProposalRow[];
  fundingAvailableMinor: number;
  fundingRequirementMinor: number;
  shortfallMinor: number;
  eligible: boolean;
  excludedGroupIds: string[];
  resolvedCategoryIds: string[];
  metadataSourceRevision: number | null;
  netNegativeMonthPolicy: 'retain-negative-net-month-in-average; allocation target floors at zero';
}
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const safe = (n: number): number => { if (!Number.isSafeInteger(n)) throw Error('money must be a safe integer'); return n; };
const nextMonth = (m: string): string => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };
const monthEnd = (m: string): string => `${nextMonth(m)}-01`;

export function proposeUnifiedBudget(request: UnifiedBudgetProposalRequest): UnifiedBudgetProposal {
  const { events, targetMonth, completeMonths, excludedCategoryIds, sourceRevision } = request;
  if (!monthPattern.test(targetMonth) || !Number.isSafeInteger(sourceRevision) || sourceRevision < 0) throw Error('invalid target month or revision');
  if (request.policy !== 'top-up-available-to-average') throw Error('unsupported proposal policy');
  if (request.confirmCompleteHistory !== true) throw Error('explicit confirmation of complete history is required');
  const refs = [...completeMonths].sort();
  if (refs.length !== 3 || new Set(refs).size !== 3 || refs.some(m => !monthPattern.test(m) || m >= targetMonth) || refs.some((m, i) => i > 0 && nextMonth(refs[i - 1]) !== m)) throw Error('history must be exactly three consecutive completed months');
  const groupIds=[...new Set(request.excludedGroupIds??[])];
  if (groupIds.length !== (request.excludedGroupIds??[]).length || groupIds.some(id=>!id.trim())) throw Error('excluded groups must be unique group IDs');
  const metadata=request.metadata;
  if(groupIds.length && !metadata) throw Error('group exclusions require category metadata');
  if(groupIds.some(id=>!metadata!.groups.some(g=>g.id===id))) throw Error('unknown excluded group ID');
  const groupCategories=metadata?.categories.filter(c=>groupIds.some(id=>c.groupId===id)&&!c.archived).map(c=>c.id)??[];
  const resolvedCategoryIds=[...new Set([...excludedCategoryIds,...groupCategories])].sort();
  if (new Set(excludedCategoryIds).size !== excludedCategoryIds.length || excludedCategoryIds.some(id => !id.trim())) throw Error('excluded categories must be unique explicit category IDs');
  const current = projectUnified(events, monthEnd(targetMonth));
  const voided = new Map(events.filter((e): e is Extract<UnifiedEvent, {type:'purchase-void'}> => e.type === 'purchase-void').map(e => [e.targetId, e.effectiveDate]));
  const categories = new Set<string>([...Object.keys(current.envelopes), ...resolvedCategoryIds]);
  const categoryByPurchase = new Map<string, string | null>();
  for (const e of events) {
    if (e.type === 'card-purchase') categoryByPurchase.set(e.id, e.category);
    if (e.type === 'categorize') categoryByPurchase.set(e.targetId, e.category);
    if (e.type === 'cash-spend' || e.type === 'card-purchase') if (e.effectiveDate.slice(0, 7) <= targetMonth) categories.add(e.type === 'cash-spend' ? e.category : (categoryByPurchase.get(e.id) ?? ''));
  }
  const spending = new Map<string, number>();
  for (const e of events) {
    const m = e.effectiveDate.slice(0, 7);
    if (!refs.includes(m)) continue;
    if (e.type === 'cash-spend' && !(voided.get(e.id) && voided.get(e.id)! <= monthEnd(m))) {
      const key = `${m}:${e.category}`; spending.set(key, safe((spending.get(key) ?? 0) + e.amount)); categories.add(e.category);
    } else if (e.type === 'card-purchase' && !(voided.get(e.id) && voided.get(e.id)! <= monthEnd(m))) {
      const category = categoryByPurchase.get(e.id);
      if (category) { const key = `${m}:${category}`; spending.set(key, safe((spending.get(key) ?? 0) + e.amount)); categories.add(category); }
    } else if(e.type==='card-refund') {
      const purchase=events.find((candidate):candidate is Extract<UnifiedEvent,{type:'card-purchase'}>=>candidate.type==='card-purchase'&&candidate.id===e.purchaseId);
      const category=purchase?categoryByPurchase.get(purchase.id):null;
      if(category){const key=`${m}:${category}`;spending.set(key,safe((spending.get(key)??0)-e.amount));categories.add(category);}
    }
  }
  const excluded = new Set(resolvedCategoryIds);
  const rows = [...categories].filter(Boolean).sort().map(categoryId => {
    const samples = refs.map(m => spending.get(`${m}:${categoryId}`) ?? 0);
    const averageMinor = Math.max(0,safe(Math.floor((samples.reduce((a, b) => safe(a + b), 0) + 1) / 3)));
    const availableBeforeMinor = current.envelopes[categoryId] ?? 0;
    const targetAvailableMinor = excluded.has(categoryId) ? availableBeforeMinor : Math.max(availableBeforeMinor, averageMinor);
    return { categoryId, referenceSpendingMinor: samples, averageMinor, availableBeforeMinor, targetAvailableMinor, deltaMinor: safe(targetAvailableMinor - availableBeforeMinor), excluded: excluded.has(categoryId) };
  });
  const fundingRequirementMinor = rows.reduce((n, r) => safe(n + r.deltaMinor), 0);
  const headroom = fundingHeadroom(current);
  const fundingAvailableMinor = headroom > 0n ? safe(Number(headroom)) : 0;
  const newCommitments = rows.reduce((n, r) => safe(n + (Math.max(0, r.targetAvailableMinor) - Math.max(0, r.availableBeforeMinor))), 0);
  const shortfallMinor = Math.max(0, newCommitments - fundingAvailableMinor);
  return { targetMonth, referenceMonths: refs, sourceRevision, policy: request.policy, rows, fundingAvailableMinor, fundingRequirementMinor, shortfallMinor, eligible: true, excludedGroupIds:groupIds, resolvedCategoryIds, metadataSourceRevision:metadata?.revision??null,netNegativeMonthPolicy:'retain-negative-net-month-in-average; allocation target floors at zero' as const };
}
