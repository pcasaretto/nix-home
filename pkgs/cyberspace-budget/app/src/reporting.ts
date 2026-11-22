import { projectUnified, type UnifiedEvent } from './unified-ledger.js';

export type ReportQuery = Readonly<{ startDate: string; endDate: string; category?: string; account?: string; groupBy: 'category' | 'month' }>;
const date = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0,10) === value;
export function validateReportQuery(value: unknown): ReportQuery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid report query');
  const q=value as Record<string,unknown>;
  const start=q.startDate,end=q.endDate;
  if(typeof start!=='string'||typeof end!=='string'||!date(start)||!date(end)||start>end || Object.keys(q).some(k=>!['startDate','endDate','category','account','groupBy'].includes(k)) || Date.parse(`${end}T00:00:00Z`)-Date.parse(`${start}T00:00:00Z`)>366*86400000 || !['category','month'].includes(String(q.groupBy)) || (q.category!==undefined&&(typeof q.category!=='string'||!q.category)) || (q.account!==undefined&&(typeof q.account!=='string'||!q.account))) throw Error('invalid report query');
  return q as unknown as ReportQuery;
}
const add=(a:number,b:number)=>{const n=a+b;if(!Number.isSafeInteger(n))throw Error('amount exceeds safe integer range');return n;};
export function buildReport(events: readonly UnifiedEvent[], revision: number, rawQuery: unknown) {
  const query=validateReportQuery(rawQuery), cutoff=query.endDate;
  projectUnified(events,cutoff);
  const active=events.filter(e=>e.effectiveDate<=cutoff), originals=new Map(active.filter((e):e is Extract<UnifiedEvent,{type:'cash-spend'|'card-purchase'}>=>e.type==='cash-spend'||e.type==='card-purchase').map(e=>[e.id,e]));
  const voided=new Set(active.filter((e):e is Extract<UnifiedEvent,{type:'purchase-void'}>=>e.type==='purchase-void').map(e=>e.targetId));
  const corrected=new Map(active.filter((e):e is Extract<UnifiedEvent,{type:'purchase-correct'}>=>e.type==='purchase-correct').map(e=>[e.targetId,e.amount]));

  const categories=new Map<string,string|null>(); for(const p of originals.values())categories.set(p.id,p.category); for(const e of active)if(e.type==='categorize')categories.set(e.targetId,e.category);
  const rows:{id:string;date:string;type:'cash-spend'|'card-purchase'|'card-refund'|'income';account:string;category:string|null;amount:number;group:string;purchaseId?:string}[]=[];
  for(const e of active){if(e.effectiveDate<query.startDate||e.effectiveDate>query.endDate)continue;
    if(e.type==='cash-spend'||e.type==='card-purchase'){if(voided.has(e.id))continue;const category=categories.get(e.id)??null,account=e.account;if(query.category&&category!==query.category||query.account&&account!==query.account)continue;const group=query.groupBy==='month'?e.effectiveDate.slice(0,7):category??'Uncategorized';rows.push({id:e.id,date:e.effectiveDate,type:e.type,account,category,amount:corrected.get(e.id)??e.amount,group});}
    if(e.type==='card-refund'){const purchase=originals.get(e.purchaseId);if(!purchase||purchase.type!=='card-purchase')continue;const category=categories.get(e.purchaseId)??null;if(query.category&&category!==query.category||query.account&&e.account!==query.account)continue;const group=query.groupBy==='month'?e.effectiveDate.slice(0,7):category??'Uncategorized';rows.push({id:e.id,date:e.effectiveDate,type:'card-refund',account:e.account,category,amount:-e.amount,group,purchaseId:e.purchaseId});}
    if(e.type==='income'&&(!query.account||e.account===query.account)){const group=query.groupBy==='month'?e.effectiveDate.slice(0,7):'Income';rows.push({id:e.id,date:e.effectiveDate,type:'income',account:e.account,category:null,amount:e.amount,group});}
  }
  if(rows.length>500)throw Error('report exceeds 500 transactions; narrow the date range or filters');
  const expenses=rows.filter(r=>r.type!=='income'),income=rows.filter(r=>r.type==='income');
  const total=(xs:typeof rows)=>xs.reduce((n,r)=>add(n,r.amount),0), grouped=new Map<string,{amount:number;transactionIds:string[]}>();
  for(const r of expenses){const g=grouped.get(r.group)??{amount:0,transactionIds:[]};g.amount=add(g.amount,r.amount);g.transactionIds.push(r.id);grouped.set(r.group,g);}
  return {sourceRevision:revision,filters:query,incompleteHistoryCaveat:'Results reflect only recorded ledger history; unrecorded or missing history is not inferred.',expenseMinor:total(expenses),incomeMinor:total(income),groups:[...grouped].map(([key,v])=>({key,...v})),transactions:rows};
}