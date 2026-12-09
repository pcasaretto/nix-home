import type {Account,AccountsResponse} from './accounts-client';
import type {PendingEdit} from './edit-outbox';
import type {UnifiedEvent} from './unified-ledger';

/** Read the exact event accepted by the unified write endpoint, including its durable ID. */
export function pendingAccountEvent(edit:PendingEdit):UnifiedEvent|null {
 const events=edit.body.events;
 if(Array.isArray(events)&&events.length){const event=events[0] as UnifiedEvent;return {...event,id:`${edit.body.operationId}:0`};}
 const b=edit.body as Record<string,any>, common={id:`${b.operationId}:0`,effectiveDate:b.effectiveDate,recordedAt:b.recordedAt};
 if(b.action==='create'||b.type==='account-created')return {...common,type:'account-created',account:b.account??b.id,name:b.name,accountType:b.accountType??b.type,openingBalance:b.openingBalance} as UnifiedEvent;
 if(b.action==='register'||b.type==='account-registered')return {...common,type:'account-registered',account:b.account??b.id,name:b.name,accountType:b.accountType??b.type} as UnifiedEvent;
 if(b.action==='rename'||b.type==='account-renamed')return {...common,type:'account-renamed',account:b.account??b.id,name:b.name} as UnifiedEvent;
 if(b.action==='close'||b.type==='account-closed')return {...common,type:'account-closed',account:b.account??b.id} as UnifiedEvent;
 return null;
}

/** Overlay edits newer than the confirmed account snapshot without advancing its revision. */
export function overlayAccountRows(data:AccountsResponse,edits:PendingEdit[]):AccountsResponse {
 const accounts=data.accounts.map(a=>({...a}));
 const account=(id:string)=>accounts.find(a=>a.id===id);
 const applicable=edits.filter(e=>e.state!=='blocked'&&!(e.state==='confirmed'&&e.endRevision!==undefined&&e.endRevision<=data.revision));
 for(const edit of applicable){const e=pendingAccountEvent(edit);if(!e)continue;
  if(e.type==='account-created'||e.type==='account-registered'){
   if(!account(e.account))accounts.push({id:e.account,name:e.name,type:e.accountType,closed:false,balance:e.type==='account-created'?e.openingBalance:0});
  }else if(e.type==='account-renamed'){const a=account(e.account);if(a)a.name=e.name;}
  else if(e.type==='account-closed'){const a=account(e.account);if(a)a.closed=true;}
  else if(e.type==='cash-opening'||e.type==='income'){const a=account(e.account);if(a)a.balance+=e.type==='cash-opening'?e.amount:e.amount;}
  else if(e.type==='cash-spend'){const a=account(e.account);if(a)a.balance-=e.amount;}
  else if(e.type==='cash-transfer'){const from=account(e.fromAccount),to=account(e.toAccount);if(from)from.balance-=e.amount;if(to)to.balance+=e.amount;}
  else if(e.type==='card-purchase'){const a=account(e.account);if(a)a.balance+=e.amount;}
  else if(e.type==='card-refund'){const a=account(e.account);if(a)a.balance-=e.amount;}
  else if(e.type==='card-payment'){const a=account(e.account),source=account(e.sourceAccount);if(a)a.balance-=e.amount;if(source)source.balance-=e.amount;}
 }
 return {revision:data.revision,accounts};
}
