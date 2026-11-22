import type { UnifiedEvent } from './unified-ledger.js';

export type ReconciliationInput = Readonly<{
  events: readonly UnifiedEvent[];
  sourceRevision: number;
  account: string;
  cutoff: string;
  statementBalanceMinor: number;
  includedTransactionIds: readonly string[];
  completeHistoryAttested: boolean;
}>;
export type ReconciliationPreview = Readonly<{
  sourceRevision: number; account: string; cutoff: string;
  includedEventIds: readonly string[]; excludedEventIds: readonly string[];
  calculatedBalanceMinor: number; statementBalanceMinor: number; discrepancyMinor: number;
  reconcilable: boolean; unresolvedUncategorizedIds: readonly string[];
}>;
const dateOk=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(`${v}T00:00:00Z`))&&new Date(`${v}T00:00:00Z`).toISOString().slice(0,10)===v;
export function previewReconciliation(input: ReconciliationInput): ReconciliationPreview {
  if (!input || typeof input.account!=='string'||!input.account.trim()) throw Error('card account required');
  if (!dateOk(input.cutoff)) throw Error('invalid statement cutoff');
  if (!Number.isSafeInteger(input.sourceRevision)||input.sourceRevision<0) throw Error('invalid source revision');
  if (!Number.isSafeInteger(input.statementBalanceMinor)) throw Error('statement balance must be signed safe integer minor units');

  if (input.completeHistoryAttested!==true) throw Error('complete history attestation required; opening card liability is otherwise unavailable');
  if(input.events.some(e=>e.effectiveDate<=input.cutoff&&(e.type==='purchase-correct'||e.type==='purchase-void'))) throw Error('purchase correction or void in reconciliation history is unsupported');
  const candidates=input.events.filter((e): e is Extract<UnifiedEvent,{type:'card-purchase'|'card-payment'|'card-refund'}>=>e.effectiveDate<=input.cutoff&&((e.type==='card-purchase'&&e.account===input.account)||(e.type==='card-payment'&&e.account===input.account)||(e.type==='card-refund'&&e.account===input.account)));
  const ids=new Set(input.includedTransactionIds);
  if(ids.size!==input.includedTransactionIds.length) throw Error('duplicate reviewed transaction ID');
  for(const id of ids)if(!candidates.some(e=>e.id===id))throw Error(`reviewed transaction is not an eligible account event at cutoff: ${id}`);
  let balance=0;
  const included=candidates.filter(e=>ids.has(e.id));
  for(const e of included){balance+=e.type==='card-purchase'?-e.amount:e.amount;if(!Number.isSafeInteger(balance))throw Error('balance exceeds safe integer range');}
  const discrepancy=balance-input.statementBalanceMinor;
  return {sourceRevision:input.sourceRevision,account:input.account,cutoff:input.cutoff,includedEventIds:included.map(e=>e.id),excludedEventIds:candidates.filter(e=>!ids.has(e.id)).map(e=>e.id),calculatedBalanceMinor:balance,statementBalanceMinor:input.statementBalanceMinor,discrepancyMinor:discrepancy,reconcilable:discrepancy===0,unresolvedUncategorizedIds:included.filter((e):e is Extract<UnifiedEvent,{type:'card-purchase'}>=>e.type==='card-purchase'&&e.category===null).map(e=>e.id)};
}
