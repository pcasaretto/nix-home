export type AppendRequest = { operationId: string; expectedRevision: number; events: unknown[]; stream?: 'card' | 'cash' | 'unified'; evidence?: unknown };
export type Operation = { operationId: string; request: AppendRequest };
export type ServerEvent = { stream: string; revision: number; data: unknown };
export type SyncCheckpoint = { id: string; stream: string; revision: number };
export type OfflineStoreOptions = { indexedDB?: IDBFactory; name?: string };
const stores = { events: 'events', operations: 'operations', receipts: 'receipts', checkpoints: 'checkpoints', identities: 'identities' } as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function request<T>(r: IDBRequest<T>): Promise<T> { return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed')); }); }
function transactionDone(tx: IDBTransaction): Promise<void> { return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted')); tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed')); }); }
export class OfflineStore {
 private constructor(private db: IDBDatabase) {}
 static open(options: OfflineStoreOptions = {}): Promise<OfflineStore> {
  const factory = options.indexedDB ?? globalThis.indexedDB;
  if (!factory) return Promise.reject(new Error('IndexedDB is unavailable in this environment.'));
  return new Promise((resolve, reject) => {
   let settled = false; let req: IDBOpenDBRequest;
   try { req = factory.open(options.name ?? 'cyberspace-budget-offline', 2); } catch (e) { reject(e); return; }
   req.onupgradeneeded = () => { const db = req.result; if(!db.objectStoreNames.contains(stores.events))db.createObjectStore(stores.events, { keyPath: ['stream','revision'] }); if(!db.objectStoreNames.contains(stores.operations))db.createObjectStore(stores.operations, { keyPath: 'operationId' }); if(!db.objectStoreNames.contains(stores.receipts))db.createObjectStore(stores.receipts, { keyPath: 'operationId' }); if(!db.objectStoreNames.contains(stores.checkpoints))db.createObjectStore(stores.checkpoints, { keyPath: 'id' }); if(!db.objectStoreNames.contains(stores.identities))db.createObjectStore(stores.identities,{keyPath:'namespace'}); };
   req.onerror = () => { if (!settled) { settled = true; reject(req.error ?? new Error('Unable to open IndexedDB.')); } };
   req.onblocked = () => { if (!settled) { settled = true; reject(new Error('IndexedDB upgrade blocked by another open connection.')); } };
   req.onsuccess = () => { if (settled) { req.result.close(); return; } settled = true; resolve(new OfflineStore(req.result)); };
  });
 }
 close() { this.db.close(); }
 private async addOnly(storeName: string, value: any, key: IDBValidKey): Promise<void> {
  const tx = this.db.transaction(storeName, 'readwrite'); const done = transactionDone(tx); const store = tx.objectStore(storeName);
  try { const existing = await request(store.get(key)); if (existing !== undefined) { if (!same(existing, value)) throw new Error(`Conflicting reuse of immutable ID/key in ${storeName}.`); tx.abort(); await done.catch(()=>{}); return; } await request(store.add(value)); await done; }
  catch(e) { try { tx.abort(); } catch {} await done.catch(()=>{}); throw e; }
 }
 async enqueue(operation: Operation): Promise<void> {
  const snapshot = JSON.parse(JSON.stringify(operation)) as Operation;
  const tx = this.db.transaction(stores.operations, 'readwrite'); const done = transactionDone(tx); const store=tx.objectStore(stores.operations);
  try { const prev=await request(store.get(operation.operationId)); if(prev!==undefined){if(!same(prev,snapshot))throw new Error('Conflicting reuse of operationId with different payload.');tx.abort();await done.catch(()=>{});return;} await request(store.add(snapshot)); await done; } catch(e){try{tx.abort()}catch{} await done.catch(()=>{});throw e;}
 }
 async acknowledge(operationId: string, receipt: unknown): Promise<void> { await this.addOnly(stores.receipts,{operationId,receipt},operationId); }
 async applyServerEvent(input: {event: ServerEvent; checkpoint: SyncCheckpoint}): Promise<void> {
  const {event,checkpoint}=input; if(checkpoint.stream!==event.stream || checkpoint.revision!==event.revision) throw new Error('Checkpoint must identify the applied event revision.');
  const tx=this.db.transaction([stores.events,stores.checkpoints],'readwrite'); const done=transactionDone(tx); const es=tx.objectStore(stores.events), cs=tx.objectStore(stores.checkpoints); const key=[event.stream,event.revision];
  try { const old=await request(es.get(key)); if(old!==undefined && !same(old,event)) throw new Error('Conflicting server event at authoritative stream/revision.'); const oldCp=await request(cs.get(checkpoint.id)); if(oldCp!==undefined&&!same(oldCp,checkpoint))throw new Error('Conflicting checkpoint ID.'); if(old===undefined) await request(es.add(event)); if(oldCp===undefined) await request(cs.add(checkpoint)); await done; } catch(e){try{tx.abort()}catch{} await done.catch(()=>{});throw e;}
 }
 async applyVerifiedPage(input:{namespace:string;databaseId:string;events:ServerEvent[];checkpoint:SyncCheckpoint}):Promise<void>{
  const {namespace,databaseId,events,checkpoint}=input;const tx=this.db.transaction([stores.identities,stores.events,stores.checkpoints],'readwrite'),done=transactionDone(tx),ids=tx.objectStore(stores.identities),es=tx.objectStore(stores.events),cs=tx.objectStore(stores.checkpoints);
  try{const oldId=await request(ids.get(namespace));if(oldId!==undefined&&oldId.databaseId!==databaseId)throw new Error('Server database identity changed; refusing to mix data.');if(oldId===undefined)await request(ids.add({namespace,databaseId}));for(const event of events){const key=[event.stream,event.revision],old=await request(es.get(key));if(old!==undefined&&!same(old,event))throw new Error('Conflicting server event at authoritative stream/revision.');if(old===undefined)await request(es.add(event));}const oldCp=await request(cs.get(checkpoint.id));if(oldCp!==undefined&&!same(oldCp,checkpoint))throw new Error('Conflicting checkpoint ID.');if(oldCp===undefined)await request(cs.add(checkpoint));await done;}catch(e){try{tx.abort()}catch{}await done.catch(()=>{});throw e;}
 }
 async pinDatabaseIdentity(namespace:string,databaseId:string):Promise<void>{const tx=this.db.transaction(stores.identities,'readwrite'),done=transactionDone(tx),store=tx.objectStore(stores.identities);try{const old=await request(store.get(namespace));if(old!==undefined&&old.databaseId!==databaseId)throw new Error('Server database identity changed; refusing to mix data.');if(old===undefined)await request(store.add({namespace,databaseId}));await done;}catch(e){try{tx.abort()}catch{}await done.catch(()=>{});throw e;}}
 async pending(): Promise<Operation[]> { const tx=this.db.transaction([stores.operations,stores.receipts],'readonly'); const done=transactionDone(tx); const [ops,receipts]=await Promise.all([request(tx.objectStore(stores.operations).getAll()),request(tx.objectStore(stores.receipts).getAll())]); await done; const terminal=new Set(receipts.map((r:any)=>r.operationId)); return ops.filter((o:any)=>!terminal.has(o.operationId)); }
 async allOperations(): Promise<Operation[]> { return this.readAll(stores.operations); }
 async receipts(): Promise<any[]> { return this.readAll(stores.receipts); }
 async events(stream: string): Promise<ServerEvent[]> { return this.readAll(stores.events).then((xs:any[])=>xs.filter(x=>x.stream===stream).sort((a,b)=>a.revision-b.revision)); }
 async checkpoints(): Promise<SyncCheckpoint[]> { return this.readAll(stores.checkpoints); }
 private async readAll(name:string):Promise<any[]> { const tx=this.db.transaction(name,'readonly'); const done=transactionDone(tx); const result=await request(tx.objectStore(name).getAll()); await done; return result; }
}
