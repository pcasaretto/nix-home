import { projectUnified, type UnifiedEvent } from './unified-ledger';
import { OfflineStore } from './offline-store';
import { createHttpSyncTransport, createOfflineSync, type SyncTransport } from './offline-sync';
export { offlineNamespace } from './offline-sync';

type RegisterOptions={store:OfflineStore;transport:SyncTransport;origin:string;identity:string;newId?:()=>string};
const activeLocks=new Set<string>();
export function createOfflineRegister(options:RegisterOptions){
 const sync=createOfflineSync(options);let localEnabled=false;let syncing:Promise<void>|undefined;
 function assertLocalEnabled(){if(!localEnabled)throw Error('Open cached data or complete authenticated server bootstrap before enabling local workspace.');}
 async function snapshot(){assertLocalEnabled();return cachedSnapshot();}
 async function cachedSnapshot(){localEnabled=true;const confirmed=await options.store.events('unified');const pending=await sync.pending();const events=[...confirmed.map(e=>e.data as UnifiedEvent),...pending.flatMap(o=>o.request.events as UnifiedEvent[])];return {cached:true,pending,projection:projectUnified(events)};}
 async function bootstrap(){await sync.bootstrapOnly();localEnabled=true;return snapshot();}
 async function save(event:UnifiedEvent){assertLocalEnabled();if(event.type!=='card-purchase'&&event.type!=='allocation')throw Error('Offline entry supports only simple purchases and allocations.');const current=await sync.pending();if(current.length)throw Error('Only one pending operation is supported; sync or resolve it before saving another.');projectUnified([...(await options.store.events('unified')).map(e=>e.data as UnifiedEvent),event]);await sync.enqueue(event);return snapshot();}
 async function runSync(){assertLocalEnabled();if(syncing)return syncing;const namespace=sync.namespace;syncing=(async()=>{const locks=(globalThis.navigator as any)?.locks;if(locks?.request){await locks.request(`budget-sync:${namespace}`,{mode:'exclusive'},()=>sync.sync());return;}if(activeLocks.has(namespace))throw Error('Sync is already active in this tab. Use one tab for this budget workspace.');activeLocks.add(namespace);try{await sync.sync();}finally{activeLocks.delete(namespace);}})().finally(()=>{syncing=undefined;});return syncing;}
 return {bootstrap,snapshot,cachedSnapshot,save,sync:runSync,pending:sync.pending};
}
export function createBrowserRegister(options:{store:OfflineStore;origin:string;identity:string;token:string}){return createOfflineRegister({...options,transport:createHttpSyncTransport(options.origin,options.token)});}
