export type Account={id:string;name:string;type:'checking'|'savings'|'cash'|'card'|'tracking';closed:boolean;balance:number;source?:'imported-baseline'};
export type AccountsResponse={revision:number;accounts:Account[]};
export type AccountCreate={id:string;name:string;type:Account['type'];openingDate:string;openingBalance:number;operationId:string};
export type BankPreviewRequest={accountType:'checking'|'savings'|'cash';accountName:string;cutoff:string;statedClosingBalance:number;reviewedIds:string[];completeHistory:boolean};
export type BankPreview={accountId:string;accountType:'checking'|'savings'|'cash';accountName:string;cutoff:string;openingBalance:number;anchorEventId:string;reviewedIds:string[];excludedIds:string[];workingBalance:number;calculatedStatementBalance:number;statedClosingBalance:number;discrepancy:number;sourceRevision:number;completeHistory:true;manualSelection:true;unresolvedUncategorizedIds:string[]};
const auth=(token:string)=>({Authorization:`Bearer ${token}`});
async function checked(r:Response){if(!r.ok){let message=`Server unavailable (${r.status}).`;try{message=(await r.json()).error??message;}catch{}if(r.status===401)throw Error('Authentication failed. Check the token.');if(r.status===409)throw Error(`Conflict: ${message}. Refresh and review before trying again.`);throw Error(message);}}
export async function loadAccounts(token:string):Promise<AccountsResponse>{const r=await fetch('/api/accounts',{headers:auth(token),cache:'no-store'});await checked(r);return r.json();}
async function mutate(token:string,body:Record<string,unknown>){const r=await fetch('/api/accounts',{method:'POST',headers:{...auth(token),'Content-Type':'application/json'},body:JSON.stringify(body)});await checked(r);return r.json();}
export const createAccount=(token:string,expectedRevision:number,input:AccountCreate)=>mutate(token,{...input,expectedRevision});
export const registerAccount=(token:string,expectedRevision:number,input:{id:string;name:string;type:Account['type'];operationId:string})=>mutate(token,{...input,expectedRevision,action:'register'});
export const renameAccount=(token:string,expectedRevision:number,id:string,name:string,operationId:string)=>mutate(token,{id,name,operationId,expectedRevision,action:'rename'});
export const closeAccount=(token:string,expectedRevision:number,id:string,operationId:string)=>mutate(token,{id,operationId,expectedRevision,action:'close'});
async function bankRequest(token:string,path:string,body?:Record<string,unknown>){const r=await fetch(path,{method:body?'POST':'GET',headers:{...auth(token),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{} )});await checked(r);return r.json();}
export const previewBankReconciliation=(token:string,id:string,request:BankPreviewRequest):Promise<BankPreview>=>bankRequest(token,`/api/accounts/${encodeURIComponent(id)}/reconciliation/preview`,request);
export const approveBankReconciliation=(token:string,id:string,request:BankPreviewRequest,preview:BankPreview,operationId:string)=>bankRequest(token,`/api/accounts/${encodeURIComponent(id)}/reconciliation/approve`,{...request,operationId,sourceRevision:preview.sourceRevision,preview});
export const loadBankReconciliations=(token:string)=>bankRequest(token,'/api/accounts/reconciliations');
