import type { BudgetEvent } from './domain.js';
export interface BudgetProposalInput { events: readonly BudgetEvent[]; targetMonth: string; completeMonths: readonly string[]; excludedCategoryIds: readonly string[]; sourceRevision: number; fundingAvailabilityMinor: number | null; }
export interface ProposalRow { categoryId: string; averageMinor: number; beforeMinor: number; afterMinor: number; deltaMinor: number; excluded: boolean; }
export interface BudgetProposal { targetMonth: string; sourceRevision: number; rows: ProposalRow[]; fundingStatus: 'funding-unverified'|'sufficient'|'insufficient'; fundingRequirementMinor: number; shortfallMinor: number; applyAllowed: false; policy: 'average net spending; replace target-month assignment'; revalidate(currentRevision:number):boolean; }
const monthPattern=/^\d{4}-(0[1-9]|1[0-2])$/;
function safe(n:number):number { if(!Number.isSafeInteger(n)) throw Error('money must be a safe integer'); return n; }
export function proposeBudget(input:BudgetProposalInput):BudgetProposal {
 const {events,targetMonth,completeMonths,excludedCategoryIds,sourceRevision,fundingAvailabilityMinor}=input;
 if(!monthPattern.test(targetMonth)||!Number.isSafeInteger(sourceRevision)||sourceRevision<0) throw Error('invalid target month or revision');
 if(completeMonths.length!==3||new Set(completeMonths).size!==3||completeMonths.some(m=>!monthPattern.test(m)||m>=targetMonth)||[...completeMonths].sort().some((m,i,a)=>i>0&&((Number(a[i].slice(0,4))*12+Number(a[i].slice(5))-Number(a[i-1].slice(0,4))*12-Number(a[i-1].slice(5)))!==1))) throw Error('history must contain exactly three consecutive completed months');
 if(fundingAvailabilityMinor!==null&&(safe(fundingAvailabilityMinor)<0)) throw Error('funding availability must be non-negative integer');
 const excluded=new Set(excludedCategoryIds); const active=events.filter(e=>e.effectiveDate.slice(0,7)<=targetMonth); const ids=new Set(active.map(e=>e.id));
 const voided=new Set(active.filter((e):e is Extract<BudgetEvent,{type:'void'}>=>e.type==='void').map(e=>e.data.targetId));
 const categoryById=new Map<string,string|null>(); for(const e of active){if(e.type==='card-purchase') categoryById.set(e.id,e.data.categoryId); else if(e.type==='categorize'&&ids.has(e.data.targetId)) categoryById.set(e.data.targetId,e.data.categoryId);}
 const spent=new Map<string,number>(); for(const e of active) if(e.type==='card-purchase'&&!voided.has(e.id)){const cat=categoryById.get(e.id); if(cat) {const m=e.effectiveDate.slice(0,7), k=`${m}:${cat}`; spent.set(k,safe((spent.get(k)??0)+e.data.amount));}}
 const assignments=new Map<string,number>(); for(const e of active) if(e.type==='assign'){if(e.effectiveDate.slice(0,7)===targetMonth) assignments.set(e.data.categoryId,safe((assignments.get(e.data.categoryId)??0)+e.data.amount));}
 const categories=new Set([...spent.keys()].map(k=>k.slice(8))); for(const e of active) if(e.type==='assign') categories.add(e.data.categoryId); for(const cat of assignments.keys()) categories.add(cat); for(const cat of excluded) categories.add(cat);
 const rows=[...categories].sort().map(categoryId=>{const isExcluded=excluded.has(categoryId); const samples=completeMonths.map(m=>spent.get(`${m}:${categoryId}`)??0); const averageMinor=Math.floor((samples.reduce((a,b)=>a+b,0)+1)/3); const beforeMinor=assignments.get(categoryId)??0; const afterMinor=isExcluded?beforeMinor:averageMinor; return {categoryId,averageMinor,beforeMinor,afterMinor,deltaMinor:afterMinor-beforeMinor,excluded:isExcluded};});
 const fundingRequirementMinor=rows.reduce((n,r)=>safe(n+r.deltaMinor),0); const shortfallMinor=fundingAvailabilityMinor===null?0:Math.max(0,fundingRequirementMinor-fundingAvailabilityMinor); const fundingStatus=fundingAvailabilityMinor===null?'funding-unverified':shortfallMinor?'insufficient':'sufficient';
 return Object.freeze({targetMonth,sourceRevision,rows,fundingStatus,fundingRequirementMinor,shortfallMinor,applyAllowed:false as const,policy:'average net spending; replace target-month assignment' as const,revalidate:(currentRevision:number)=>currentRevision===sourceRevision});
}
