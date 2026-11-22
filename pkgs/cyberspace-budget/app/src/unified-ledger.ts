export type UnifiedEvent =
  | Readonly<{ id: string; type: 'account-created'; effectiveDate: string; recordedAt: string; account: string; name: string; accountType: 'checking' | 'savings' | 'cash' | 'card'; openingBalance: number }>
  | Readonly<{ id: string; type: 'account-registered'; effectiveDate: string; recordedAt: string; account: string; name: string; accountType: 'checking' | 'savings' | 'cash' | 'card' }>
  | Readonly<{ id: string; type: 'account-renamed'; effectiveDate: string; recordedAt: string; account: string; name: string }>
  | Readonly<{ id: string; type: 'account-closed'; effectiveDate: string; recordedAt: string; account: string }>
  | Readonly<{ id: string; type: 'cash-opening'; effectiveDate: string; recordedAt: string; account: string; amount: number }>
  | Readonly<{ id: string; type: 'income'; effectiveDate: string; recordedAt: string; account: string; amount: number; payee?: string }>
  | Readonly<{ id: string; type: 'allocation'; effectiveDate: string; recordedAt: string; category: string; delta: number }>
  | Readonly<{ id: string; type: 'cash-spend'; effectiveDate: string; recordedAt: string; account: string; category: string; amount: number; payee?: string }>
  | Readonly<{ id: string; type: 'cash-transfer'; effectiveDate: string; recordedAt: string; fromAccount: string; toAccount: string; amount: number }>
  | Readonly<{ id: string; type: 'card-purchase'; effectiveDate: string; recordedAt: string; account: string; category: string | null; amount: number; payee?: string }>
  | Readonly<{ id: string; type: 'card-refund'; effectiveDate: string; recordedAt: string; account: string; purchaseId: string; amount: number }>
  | Readonly<{ id: string; type: 'card-payment'; effectiveDate: string; recordedAt: string; account: string; sourceAccount: string; amount: number }>
  | Readonly<{ id: string; type: 'reserve-allocation'; effectiveDate: string; recordedAt: string; account: string; purchaseId: string; sourceAccount: string; amount: number }>
  | Readonly<{ id: string; type: 'categorize'; effectiveDate: string; recordedAt: string; targetId: string; category: string }>
  | Readonly<{ id: string; type: 'purchase-correct'; effectiveDate: string; recordedAt: string; targetId: string; amount: number }>
  | Readonly<{ id: string; type: 'purchase-void'; effectiveDate: string; recordedAt: string; targetId: string }>
  | Readonly<{ id: string; type: 'imported-baseline'; effectiveDate: string; recordedAt: string; sourceHash: string; accounts: readonly { id: string; type: 'checking' | 'savings' | 'cash' | 'card' | 'tracking'; balance: number; name?: string; closed?: boolean }[]; categories: readonly { id: string; available: number }[]; cardPaymentReserves: Readonly<Record<string, number>> }>;

export interface UnifiedProjection {
  bankBalances: Record<string, number>; trackingBalances?: Record<string, number>; totalBankCash: number; envelopes: Record<string, number>;
  cardReserves: Record<string, number>; liabilities: Record<string, number>; cardCredits: Record<string, number>; totalBudgetAssets: number; readyToAssign: number;
  incomeTotal: number; expenseTotal: number; uncategorized: string[]; sourceEventIds: string[];
  budgetMonth?: { month: string; categories: Record<string, { assigned: number | null; activity: number | null }>; defaultKnown: boolean };
}

/** Negative balances do not back new positive commitments. */
export function fundingHeadroom(p: UnifiedProjection): bigint {
  const committed = (balances: Record<string, number>) =>
    Object.values(balances).reduce((sum, value) => sum + BigInt(Math.max(0, value)), 0n);
  return BigInt(p.totalBudgetAssets) - committed(p.envelopes) - committed(p.cardReserves);
}

const validDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const safe = (n: number): number => { if (!Number.isSafeInteger(n)) throw Error('amount exceeds safe integer range'); return n; };
const add = (a: number, b: number): number => safe(a + b);
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
const validPayee = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0 && v.length <= 500 && !/[\u0000-\u001f\u007f]/.test(v);

export function projectUnified(events: readonly UnifiedEvent[], asOfDate?: string): UnifiedProjection {
  if (asOfDate !== undefined && !validDate(asOfDate)) throw Error('invalid as-of date');
  const ids = new Set<string>();
  for (const e of events) {
    if (!e || !id(e.id) || !validDate(e.effectiveDate) || typeof e.recordedAt !== 'string' || !Number.isFinite(Date.parse(e.recordedAt))) throw Error('invalid event metadata');
    if (ids.has(e.id)) throw Error('duplicate event ID'); ids.add(e.id);
    const exact = (keys: string[]) => { if (Object.keys(e).sort().join(',') !== ['id','type','effectiveDate','recordedAt',...keys].sort().join(',')) throw Error('invalid event payload'); };
    switch (e.type) {
      case 'account-created': exact(['account','name','accountType','openingBalance']); if (!id(e.account)||!id(e.name)||!['checking','savings','cash','card'].includes(e.accountType)||!Number.isSafeInteger(e.openingBalance)||(e.accountType==='card'&&e.openingBalance<0)) throw Error('invalid account creation'); break;
      case 'account-registered': exact(['account','name','accountType']); if(!id(e.account)||!id(e.name)||!['checking','savings','cash','card'].includes(e.accountType))throw Error('invalid account registration'); break;
      case 'account-renamed': exact(['account','name']); if(!id(e.account)||!id(e.name))throw Error('invalid account rename'); break;
      case 'account-closed': exact(['account']); if(!id(e.account))throw Error('invalid account closure'); break;
      case 'cash-opening': exact(['account','amount']); if (!id(e.account) || !Number.isSafeInteger(e.amount)) throw Error('invalid opening'); break;
      case 'income': exact(['account','amount',...(Object.hasOwn(e,'payee')?['payee']:[])]); if (!id(e.account) || !positive(e.amount) || (Object.hasOwn(e,'payee')&&!validPayee(e.payee))) throw Error('invalid income'); break;
      case 'allocation': exact(['category','delta']); if (!id(e.category) || !Number.isSafeInteger(e.delta)) throw Error('invalid allocation'); break;
      case 'cash-spend': exact(['account','category','amount',...(Object.hasOwn(e,'payee')?['payee']:[])]); if (!id(e.account) || !id(e.category) || !positive(e.amount) || (Object.hasOwn(e,'payee')&&!validPayee(e.payee))) throw Error('invalid spend'); break;
      case 'cash-transfer': exact(['fromAccount','toAccount','amount']); if (!id(e.fromAccount) || !id(e.toAccount) || e.fromAccount === e.toAccount || !positive(e.amount)) throw Error('invalid transfer'); break;
      case 'card-purchase': exact(['account','category','amount',...(Object.hasOwn(e,'payee')?['payee']:[])]); if (!id(e.account) || !(e.category === null || id(e.category)) || !positive(e.amount) || (Object.hasOwn(e,'payee')&&!validPayee(e.payee))) throw Error('invalid purchase'); break;
      case 'card-refund': exact(['account','purchaseId','amount']); if (!id(e.account) || !id(e.purchaseId) || !positive(e.amount)) throw Error('invalid card refund'); break;
      case 'card-payment': exact(['account','sourceAccount','amount']); if (!id(e.account) || !id(e.sourceAccount) || !positive(e.amount)) throw Error('invalid card event'); break;
      case 'reserve-allocation': exact(['account','purchaseId','sourceAccount','amount']); if (!id(e.account) || !id(e.purchaseId) || !id(e.sourceAccount) || !positive(e.amount)) throw Error('invalid reserve allocation'); break;
      case 'categorize': exact(['targetId','category']); if (!id(e.targetId) || !id(e.category)) throw Error('invalid categorization'); break;
      case 'purchase-correct': exact(['targetId','amount']); if (!id(e.targetId) || !positive(e.amount)) throw Error('invalid purchase correction'); break;
      case 'purchase-void': exact(['targetId']); if (!id(e.targetId)) throw Error('invalid void target'); break;
      case 'imported-baseline': {
        if (!Object.keys(e).every(k=>['id','type','effectiveDate','recordedAt','sourceHash','accounts','categories','cardPaymentReserves'].includes(k))) throw Error('invalid event payload');
        if(!/^[a-f0-9]{64}$/.test(e.sourceHash)||!Array.isArray(e.accounts)||!Array.isArray(e.categories)||!e.cardPaymentReserves||typeof e.cardPaymentReserves!=='object')throw Error('invalid imported baseline');
        const accountIds=new Set<string>(); for(const a of e.accounts){if(!a||!id(a.id)||!a.id.trim()||accountIds.has(a.id)||!['checking','savings','cash','card','tracking'].includes(a.type)||!Number.isSafeInteger(a.balance)|| (a.name!==undefined&&(!id(a.name)||!a.name.trim())) || (a.closed!==undefined&&typeof a.closed!=='boolean'))throw Error('invalid imported baseline account');accountIds.add(a.id);}
        const categoryIds=new Set<string>();for(const c of e.categories){if(!c||!id(c.id)||!c.id.trim()||categoryIds.has(c.id)||!Number.isSafeInteger(c.available))throw Error('invalid imported baseline category');categoryIds.add(c.id);}
        if(Object.values(e.cardPaymentReserves).some((amount:any)=>!Number.isSafeInteger(amount)||amount<0))throw Error('invalid imported baseline reserve');
        for(const [account,amount] of Object.entries(e.cardPaymentReserves))if(!accountIds.has(account)||e.accounts.find(a=>a.id===account)?.type!=='card'||!Number.isSafeInteger(amount)||amount<0)throw Error('invalid imported baseline reserve');
        break;
      }
      default: throw Error('unsupported event type');
    }
  }
  const bankBalances: Record<string, number> = {}, trackingBalances: Record<string, number> = {}, envelopes: Record<string, number> = {}, cardReserves: Record<string, number> = {}, liabilities: Record<string, number> = {};
  const purchases = new Map<string, { account: string; category: string | null; amount: number; reserved: number }>();
  const uncategorized: string[] = []; let incomeTotal = 0, expenseTotal = 0;
  const active = events.map((event, index) => ({ event, index })).filter(x => asOfDate === undefined || x.event.effectiveDate <= asOfDate).sort((a,b) => a.event.effectiveDate.localeCompare(b.event.effectiveDate) || a.index-b.index).map(x => x.event);
  const baselines=active.filter((e):e is Extract<UnifiedEvent,{type:'imported-baseline'}>=>e.type==='imported-baseline');
  if(baselines.length>1)throw Error('only one imported baseline is supported');
  const baseline=baselines[0];
  if(baseline){for(const e of events)if(e.id!==baseline.id&&e.effectiveDate<baseline.effectiveDate)throw Error('native writes before imported baseline are unsupported');for(const e of events)if(e.type==='imported-baseline'&&e.id!==baseline.id)throw Error('only one imported baseline is supported');for(const a of baseline.accounts){if(a.type==='tracking')trackingBalances[a.id]=a.balance;else if(a.type==='card')liabilities[a.id]=a.balance;else bankBalances[a.id]=a.balance;}for(const c of baseline.categories)envelopes[c.id]=c.available;for(const [a,v] of Object.entries(baseline.cardPaymentReserves))cardReserves[a]=v;}
  const originalPurchases = new Map(events.filter((e): e is Extract<UnifiedEvent,{type:'card-purchase'}> => e.type === 'card-purchase' || e.type === 'cash-spend').map(e => [e.id,e]));
  const refundsByPurchase = new Map<string, number>();
  for (const e of active) if (e.type === 'card-refund') {
    const purchase=originalPurchases.get(e.purchaseId);
    if (!purchase || purchase.type!=='card-purchase' || purchase.account!==e.account || purchase.effectiveDate>e.effectiveDate) throw Error('refund must reference an earlier purchase on the same card');

    const correction=active.find((candidate): candidate is Extract<UnifiedEvent,{type:'purchase-correct'}>=>candidate.type==='purchase-correct'&&candidate.targetId===e.purchaseId);
    const refunded=add(refundsByPurchase.get(e.purchaseId)??0,e.amount), netPurchase=correction?.amount??purchase.amount;
    if (refunded>netPurchase) throw Error('refund exceeds net purchase amount');
    refundsByPurchase.set(e.purchaseId,refunded);
  }
  const actions = new Map<string, UnifiedEvent>();
  for (const e of events) if (e.type === 'categorize' || e.type === 'purchase-correct' || e.type === 'purchase-void') {
    const target = originalPurchases.get(e.targetId);
    if (!target || (e.type === 'categorize' && target.type !== 'card-purchase')) throw Error('correction target must be a purchase');
    if (actions.has(e.targetId)) throw Error('purchase already corrected');
    actions.set(e.targetId,e);
  }
  for (const e of active) if (e.type === 'card-payment') for (const [targetId, action] of actions) {
    const p = originalPurchases.get(targetId);
    if (action.type === 'purchase-void' && p?.type === 'card-purchase' && p.account === e.account) throw Error('paid purchase void requires unsupported refund/credit semantics');
    if (p?.type === 'card-purchase' && p.account === e.account && action.type === 'purchase-correct' && action.effectiveDate >= e.effectiveDate) throw Error('paid purchase correction requires unsupported refund/credit semantics');
  }
  const activeActions = new Map<string, UnifiedEvent>();
  for (const e of active) if (e.type === 'categorize' || e.type === 'purchase-correct' || e.type === 'purchase-void') {
    if (activeActions.has(e.targetId)) throw Error('purchase already corrected');
    activeActions.set(e.targetId, e);
  }
  const voided = new Set([...activeActions].filter(([,e]) => e.type === 'purchase-void').map(([targetId]) => targetId));
  for (const targetId of voided) {
    const target = originalPurchases.get(targetId);
    if (!target) throw Error('void target must be a purchase');
    if (target.type === 'card-purchase' && active.some(e => e.type === 'card-payment' && e.account === target.account)) throw Error('paid purchase void requires unsupported refund/credit semantics');
    if (target.type === 'card-purchase') { liabilities[target.account] = 0; cardReserves[target.account] = 0; }
  }
  const corrections = new Map([...activeActions].filter(([,e]) => e.type === 'purchase-correct').map(([targetId,e]) => [targetId,(e as Extract<UnifiedEvent,{type:'purchase-correct'}>).amount]));
  const replay = active.filter(e => !voided.has(e.id) && !(e.type === 'reserve-allocation' && voided.has(e.purchaseId)) && !(e.type === 'categorize' && voided.has(e.targetId)) && e.type !== 'purchase-correct').map(e => {
    if (e.type === 'cash-spend' || e.type === 'card-purchase') { const corrected = corrections.get(e.id); return corrected === undefined ? e : { ...e, amount: corrected }; }
    return e;
  });
  const known = (account: string) => { if (!Object.hasOwn(bankBalances, account)) throw Error(`unknown cash account: ${account}`); return bankBalances[account]; };
  for (const e of replay) switch (e.type) {
    case 'imported-baseline': break;
    case 'account-created': bankBalances[e.account]=add(bankBalances[e.account]??0,e.openingBalance); break;
    case 'account-registered': case 'account-renamed': case 'account-closed': break;
    case 'cash-opening': bankBalances[e.account] = add(bankBalances[e.account] ?? 0,e.amount); break;
    case 'income': bankBalances[e.account] = add(bankBalances[e.account] ?? 0,e.amount); incomeTotal = add(incomeTotal,e.amount); break;
    case 'allocation': { const prev=envelopes[e.category]??0; envelopes[e.category]=add(prev,e.delta); break; }
    case 'cash-spend': { const b=known(e.account), env=envelopes[e.category]??0; bankBalances[e.account]=add(b,-e.amount); envelopes[e.category]=add(env,-e.amount); expenseTotal=add(expenseTotal,e.amount); break; }
    case 'cash-transfer': { const b=known(e.fromAccount), to=known(e.toAccount); bankBalances[e.fromAccount]=add(b,-e.amount); bankBalances[e.toAccount]=add(to,e.amount); break; }
    case 'card-purchase': { const old=liabilities[e.account]??0, creditUsed=Math.min(Math.max(0,-old),e.amount), newDebt=e.amount-creditUsed, newLiability=add(old,e.amount); liabilities[e.account]=newLiability; expenseTotal=add(expenseTotal,e.amount); const p={account:e.account,category:e.category,amount:e.amount,reserved:0}; purchases.set(e.id,p); if(e.category===null) uncategorized.push(e.id); else { const env=envelopes[e.category]??0, consumed=Math.max(0,Math.min(env,e.amount)), fundedCredit=Math.min(consumed,creditUsed), reserve=Math.min(Math.max(0,consumed-fundedCredit),Math.max(0,newDebt)); envelopes[e.category]=add(env,-consumed); cardReserves[e.account]=add(cardReserves[e.account]??0,reserve); p.reserved=reserve; } break; }
    case 'card-refund': { const p=purchases.get(e.purchaseId); if(!p||p.account!==e.account||e.amount>p.amount)throw Error('refund exceeds net purchase amount'); const liability=liabilities[e.account]??0, release=Math.min(e.amount,Math.max(0,liability),Math.max(0,cardReserves[e.account]??0)), newLiability=add(liability,-e.amount), creditIncrease=add(Math.max(0,-newLiability),-Math.max(0,-liability)); let left=release; for(const funded of purchases.values()) if(funded.account===e.account&&left>0){const taken=Math.min(left,funded.reserved); funded.reserved=add(funded.reserved,-taken); left=add(left,-taken);} p.amount=add(p.amount,-e.amount); liabilities[e.account]=newLiability; cardReserves[e.account]=add(cardReserves[e.account]??0,-release); if(p.category!==null)envelopes[p.category]=add(envelopes[p.category]??0,add(release,Math.max(0,creditIncrease))); expenseTotal=add(expenseTotal,-e.amount); break; }
    case 'reserve-allocation': { const p=purchases.get(e.purchaseId); if(!p || p.account!==e.account || e.amount>add(p.amount,-p.reserved)) throw Error('unknown purchase or excess reserve allocation'); known(e.sourceAccount); p.reserved=add(p.reserved,e.amount); cardReserves[e.account]=add(cardReserves[e.account]??0,e.amount); break; }
    case 'categorize': { const p=purchases.get(e.targetId); if(!p || p.category!==null) throw Error('categorize target must be an uncategorized active purchase'); p.category=e.category; const i=uncategorized.indexOf(e.targetId); if(i>=0) uncategorized.splice(i,1); break; }
    case 'purchase-correct': break;
    case 'purchase-void': break;
    case 'card-payment': { const liability=liabilities[e.account]??0, reserve=cardReserves[e.account]??0; const b=known(e.sourceAccount); bankBalances[e.sourceAccount]=add(b,-e.amount); liabilities[e.account]=add(liability,-e.amount); const consumed=Math.min(e.amount,Math.max(0,liability,reserve)); cardReserves[e.account]=add(reserve,-consumed); let left=consumed; for(const p of purchases.values()) if(p.account===e.account&&left>0){const paid=Math.min(left,p.reserved);p.reserved=add(p.reserved,-paid);left=add(left,-paid);} break; }
  }
  const totalBankCash=Object.values(bankBalances).reduce(add,0), allocated=Object.values(envelopes).reduce(add,0), reserved=Object.values(cardReserves).reduce(add,0);
  const cardCredits=Object.fromEntries(Object.entries(liabilities).filter(([,v])=>v<0).map(([k,v])=>[k,-v]));
  const totalBudgetAssets=add(totalBankCash,Object.values(cardCredits).reduce(add,0));
  return {bankBalances,trackingBalances,totalBankCash,envelopes,cardReserves,liabilities,cardCredits,totalBudgetAssets,readyToAssign:add(add(totalBudgetAssets,-allocated),-reserved),incomeTotal,expenseTotal,uncategorized,sourceEventIds:active.map(e=>e.id)};
}
