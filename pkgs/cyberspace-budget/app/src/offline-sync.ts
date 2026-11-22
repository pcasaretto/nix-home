import { OfflineStore, type AppendRequest, type ServerEvent, type SyncCheckpoint } from './offline-store';
export type RemoteEvent=ServerEvent & {operationId?:string};
export type SyncPage={databaseId:string;dbId?:string;events:RemoteEvent[];scannedThrough:number;hasMore:boolean;cursor?:number};
export type SyncTransport={bootstrap():Promise<SyncPage>;pull(after:number):Promise<SyncPage>;push(payload:Readonly<AppendRequest>):Promise<{receipt:unknown;events:RemoteEvent[];cursor:number;databaseId?:string}>};
export type SyncOptions={store:OfflineStore;transport:SyncTransport;origin:string;identity:string;newId?:()=>string};
export function createHttpSyncTransport(origin:string,token:string,fetcher:typeof fetch=fetch):SyncTransport {
 const base=new URL(origin).origin;
 function normalizePage(raw:any):SyncPage {
  if(!raw||!Array.isArray(raw.events))throw Error('Invalid authoritative sync page.');
  const events=raw.events.map((event:any):RemoteEvent=>{
   if(!event||typeof event!=='object'||Array.isArray(event)||event.stream!=='unified'||!Number.isSafeInteger(event.revision)||event.revision<1)throw Error('Invalid authoritative unified event.');
   if(Object.hasOwn(event,'data'))return event as RemoteEvent;
   const {operationId:_operationId,revision:_revision,stream:_stream,...data}=event;
   if(typeof data.id!=='string'||typeof data.type!=='string')throw Error('Invalid authoritative unified event payload.');
   return {stream:'unified',revision:event.revision,data};
  });
  return {...raw,events};
 }
 async function get(path:string){const response=await fetcher(`${base}${path}`,{headers:{Authorization:'Bearer '+token}});if(!response.ok)throw Object.assign(Error(`sync HTTP ${response.status}`),{status:response.status});return normalizePage(await response.json());}
 return {bootstrap:()=>get('/api/unified/sync?after=0'),pull:(after:number)=>get(`/api/unified/sync?after=${after}`),push:async(payload)=>{const response=await fetcher(`${base}/api/unified/events`,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(payload)});if(!response.ok)throw Object.assign(Error(`sync HTTP ${response.status}`),{status:response.status});const receipt=await response.json();const page=await get(`/api/unified/sync?after=${Number((receipt as any).firstRevision??0)-1}&span=1000`);return {receipt,events:page.events,cursor:page.scannedThrough,databaseId:page.databaseId};}};
}
export function offlineNamespace(origin:string,identity:string){if(!origin||!identity)throw Error('origin and budget identity are required');return `cyberspace-budget:${new URL(origin).origin}:${identity}`;}
export function createOfflineSync(options:SyncOptions){
 const namespace=offlineNamespace(options.origin,options.identity), newId=options.newId??(()=>crypto.randomUUID());let running:Promise<void>|undefined;let blocked=false;let knownDatabase:string|undefined;
 const checkpointId=`${namespace}:unified`;
 async function checkpoint(){return (await options.store.checkpoints()).filter(x=>x.id===checkpointId||x.id.startsWith(`${checkpointId}:`)).reduce((n,x)=>Math.max(n,x.revision),0);}
 async function apply(page:SyncPage,after:number){const cursor=page.scannedThrough,dbId=page.dbId??page.databaseId;if(!dbId||page.databaseId&&page.databaseId!==dbId||typeof page.hasMore!=='boolean'||!Number.isSafeInteger(cursor)||cursor<after||page.events.some(e=>!Number.isSafeInteger(e.revision)||e.revision<=after||e.revision>cursor||e.stream!=='unified'))throw Error('Invalid authoritative sync cursor or event page.');await options.store.applyVerifiedPage({namespace,databaseId:dbId,events:page.events,checkpoint:{id:`${checkpointId}:${cursor}`,stream:'unified',revision:cursor}});knownDatabase=dbId;}
 async function syncOnce(){if(blocked)throw Object.assign(Error('Sync is blocked after a conflict; review and explicitly resolve it.'),{status:409});let cp=await checkpoint();const bootstrap=await options.transport.bootstrap();await apply(bootstrap,0);cp=await checkpoint();
  for(const op of await options.store.pending()){
   const frozen=Object.freeze(structuredClone(op.request));
   try{const ack=await options.transport.push(frozen);if(ack.databaseId&&knownDatabase!==ack.databaseId)throw Error('Server database identity changed; refusing to mix data.');await options.store.acknowledge(op.operationId,ack.receipt);if(ack.events.length)await options.store.applyVerifiedPage({namespace,databaseId:knownDatabase!,events:ack.events,checkpoint:{id:`${checkpointId}:${ack.cursor}`,stream:'unified',revision:ack.cursor}});cp=await checkpoint();}
   catch(e:any){if(e?.status===409)blocked=true;throw e;}
  }
  let page=await options.transport.pull(cp);do{await apply(page,cp);cp=page.scannedThrough;if(page.hasMore)page=await options.transport.pull(cp);else break;}while(true);
 }
 async function bootstrapOnly(){let cp=await checkpoint();const first=await options.transport.bootstrap();await apply(first,0);cp=await checkpoint();let page=await options.transport.pull(cp);while(true){await apply(page,cp);cp=page.scannedThrough;if(!page.hasMore)break;page=await options.transport.pull(cp);}}
 return {namespace,enqueue:async(payload:unknown)=>{const operationId=newId();const request:AppendRequest={operationId,expectedRevision:await checkpoint(),events:[structuredClone(payload)],stream:'unified'};await options.store.enqueue({operationId,request});},bootstrapOnly,sync:()=>{if(!running)running=syncOnce().finally(()=>{running=undefined;});return running;},pending:()=>options.store.pending()};
}
