import { projectUnified, type UnifiedEvent } from './unified-ledger.js';

export type BankType = 'checking' | 'savings' | 'cash';
export type BankPreviewInput = Readonly<{ events: readonly UnifiedEvent[]; sourceRevision: number; accountId: string; accountType: BankType; accountName: string; cutoff: string; statedClosingBalance: number; reviewedIds: readonly string[]; completeHistory: boolean }>;
export type BankPreview = Readonly<{ accountId: string; accountType: BankType; accountName: string; cutoff: string; openingBalance: number; anchorEventId: string; reviewedIds: readonly string[]; excludedIds: readonly string[]; workingBalance: number; calculatedStatementBalance: number; statedClosingBalance: number; discrepancy: number; sourceRevision: number; completeHistory: true; manualSelection: true; unresolvedUncategorizedIds: readonly string[] }>;

const validDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const types: BankType[] = ['checking', 'savings', 'cash'];
const safeAdd = (a: number, b: number) => { const n = a + b; if (!Number.isSafeInteger(n)) throw Error('balance exceeds safe integer range'); return n; };
export function previewBankReconciliation(i: BankPreviewInput): BankPreview {
  if (!i || typeof i !== 'object' || !Array.isArray(i.events) || !Array.isArray(i.reviewedIds) || i.reviewedIds.some(id => typeof id !== 'string' || !id.trim()) || typeof i.completeHistory !== 'boolean') throw Error('invalid bank reconciliation input');
  if (typeof i.accountId !== 'string' || !i.accountId.trim() || typeof i.accountName !== 'string' || !i.accountName.trim() || !types.includes(i.accountType)) throw Error('registered checking, savings, or cash account required');
  if (!validDate(i.cutoff)) throw Error('invalid statement cutoff');
  if (!Number.isSafeInteger(i.sourceRevision) || i.sourceRevision < 0 || !Number.isSafeInteger(i.statedClosingBalance)) throw Error('invalid revision or statement balance');

  const ordered = [...i.events].filter(e => e.effectiveDate <= i.cutoff).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  const registry = new Map<string, { type: string; name: string }>();
  for (const e of ordered) {
    if (e.type === 'account-created' || e.type === 'account-registered') registry.set(e.account, { type: e.accountType, name: e.name });
    else if (e.type === 'account-renamed' && registry.has(e.account)) registry.get(e.account)!.name = e.name;
  }
  const account = registry.get(i.accountId);
  if (!account || account.type !== i.accountType || account.name !== i.accountName) throw Error('account identity/type does not match registered account at cutoff');
  const anchors = ordered.filter((e): e is Extract<UnifiedEvent, { type: 'account-created' | 'cash-opening' }> => (e.type === 'account-created' || e.type === 'cash-opening') && e.account === i.accountId);
  const anchor = anchors.at(-1);
  if (!anchor) throw Error('opening or prior approved balance anchor required; completeness attestation is insufficient');
  if (!i.completeHistory) throw Error('complete history attestation required');

  const candidates = ordered.filter(e =>
    (e.type === 'account-created' && e.account === i.accountId) ||
    (e.type === 'cash-opening' && e.account === i.accountId) ||
    (e.type === 'income' && e.account === i.accountId) ||
    (e.type === 'cash-spend' && e.account === i.accountId) ||
    (e.type === 'cash-transfer' && (e.fromAccount === i.accountId || e.toAccount === i.accountId)) ||
    (e.type === 'card-payment' && e.sourceAccount === i.accountId));
  const ids = new Set(i.reviewedIds);
  if (ids.size !== i.reviewedIds.length) throw Error('duplicate reviewed transaction ID');
  for (const id of ids) if (!candidates.some(e => e.id === id)) throw Error(`reviewed ID is not an eligible account event at cutoff: ${id}`);
  if (!ids.has(anchor.id)) throw Error('reviewed IDs must include the opening/prior balance anchor');

  // The shared projector defines purchase correction/void semantics. Reject only when those semantics alter this account's cash-spend history.
  const spends = new Map(ordered.filter((e): e is Extract<UnifiedEvent, { type: 'cash-spend' }> => e.type === 'cash-spend').map(e => [e.id, e]));
  for (const e of ordered) if ((e.type === 'purchase-correct' || e.type === 'purchase-void') && spends.has(e.targetId) && spends.get(e.targetId)!.account === i.accountId) throw Error('cash-spend correction/void is not supported by bank reconciliation');

  const projection = projectUnified(i.events, i.cutoff);
  const working = projection.bankBalances[i.accountId] ?? 0;
  let calculated = 0;
  const issues: string[] = [];
  for (const e of candidates) if (ids.has(e.id)) {
    let delta = 0;
    switch (e.type) {
      case 'account-created': delta = e.openingBalance; break;
      case 'cash-opening': delta = e.amount; break;
      case 'income': delta = e.amount; break;
      case 'cash-spend': delta = -e.amount; if (!e.category) issues.push(e.id); break;
      case 'cash-transfer': delta = e.fromAccount === i.accountId ? -e.amount : e.amount; break;
      case 'card-payment': delta = -e.amount; break;
    }
    calculated = safeAdd(calculated, delta);
  }
  const discrepancy = safeAdd(calculated, -i.statedClosingBalance);
  return { accountId: i.accountId, accountType: i.accountType, accountName: i.accountName, cutoff: i.cutoff, openingBalance: anchor.type === 'account-created' ? anchor.openingBalance : anchor.amount, anchorEventId: anchor.id, reviewedIds: [...ids], excludedIds: candidates.filter(e => !ids.has(e.id)).map(e => e.id), workingBalance: working, calculatedStatementBalance: calculated, statedClosingBalance: i.statedClosingBalance, discrepancy, sourceRevision: i.sourceRevision, completeHistory: true, manualSelection: true, unresolvedUncategorizedIds: issues };
}
