export type RegisterHistoryRow={cursor:number;account:string|null;normalized:{date:string;accountId:string;accountName:string;payee:string;memo:string;cleared:string;categoryId:string|null;categoryName:string;groupName:string;inflowMinor:number;outflowMinor:number}};
export type HistoryPage={rows:RegisterHistoryRow[];total:number;hasMore:boolean;nextCursor:number|null};
export type PlanHistoryRow={cursor:number;normalized:{month:string;categoryId:string;categoryName:string;groupName:string;assignedMinor:number;activityMinor:number;availableMinor:number}};
export async function loadPlanHistory(token:string,month:string,cursor=0,limit=100):Promise<{rows:PlanHistoryRow[];total:number;hasMore:boolean;nextCursor:number|null}>{
 const query=new URLSearchParams({kind:'Plan',month,cursor:String(cursor),limit:String(limit)});
 const response=await fetch(`/api/import-history?${query}`,{headers:{Authorization:'Bearer '+token},cache:'no-store'});
 if(!response.ok)throw Error(`Could not load imported plan history (${response.status}).`);
 const body=await response.json();
 if(!body||!Array.isArray(body.rows)||!Number.isSafeInteger(body.total)||typeof body.hasMore!=='boolean'||!(body.nextCursor===null||Number.isSafeInteger(body.nextCursor)))throw Error('Imported plan response was invalid.');
 for(const row of body.rows)if(!row||!Number.isSafeInteger(row.cursor)||!row.normalized||row.normalized.month!==month||!Number.isSafeInteger(row.normalized.assignedMinor)||!Number.isSafeInteger(row.normalized.activityMinor)||!Number.isSafeInteger(row.normalized.availableMinor))throw Error('Imported plan row was invalid.');
 return body;
}
export async function loadRegisterHistory(token:string,account?:string,cursor=0,limit=100):Promise<HistoryPage>{
 const query=new URLSearchParams({kind:'Register',cursor:String(cursor),limit:String(limit)});if(account)query.set('account',account);
 const response=await fetch(`/api/import-history?${query}`,{headers:{Authorization:`Bearer ${token}`},cache:'no-store'});
 if(!response.ok)throw Error(`Could not load imported history (${response.status}).`);
 const body=await response.json();
 if(!body||!Array.isArray(body.rows)||!Number.isSafeInteger(body.total)||typeof body.hasMore!=='boolean'||!(body.nextCursor===null||Number.isSafeInteger(body.nextCursor)))throw Error('Imported history response was invalid.');
 for(const row of body.rows)if(!row||!Number.isSafeInteger(row.cursor)||!row.normalized||typeof row.normalized.date!=='string'||typeof row.normalized.accountId!=='string'||typeof row.normalized.accountName!=='string'||!Number.isSafeInteger(row.normalized.inflowMinor)||!Number.isSafeInteger(row.normalized.outflowMinor))throw Error('Imported history row was invalid.');
 return body as HistoryPage;
}