import {describe,expect,it} from 'vitest';
// @ts-ignore
import {mkdtempSync,rmSync} from 'node:fs';
// @ts-ignore
import {tmpdir} from 'node:os';
// @ts-ignore
import {join} from 'node:path';
// @ts-ignore
import {DatabaseSync} from 'node:sqlite';
import {createApiServer} from '../src/server.js';

describe('payee HTTP API',()=>{
 it('preserves payees through real unified writes, replay, restart, and projection',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'payees-api-')),dbPath=join(dir,'ledger.sqlite'),token='payee-test-token',headers={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  let api=createApiServer({dbPath,token}),base='';
  const start=async()=>{await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${(api.address() as any).port}`;};
  const stop=()=>new Promise<void>(r=>api.close(()=>r()));
  const post=(body:unknown)=>fetch(base+'/api/unified/events',{method:'POST',headers,body:JSON.stringify(body)});
  const seed={operationId:'baseline',expectedRevision:0,events:[{id:'base',type:'imported-baseline',effectiveDate:'2026-01-01',recordedAt:'2026-01-01T00:00:00Z',sourceHash:'a'.repeat(64),accounts:[{id:'checking',type:'checking',balance:100000},{id:'visa',type:'card',balance:0}],categories:[{id:'food',available:10000}],cardPaymentReserves:{visa:0}}]};
  const original={operationId:'transactions',expectedRevision:1,events:[
   {id:'old-income',type:'income',effectiveDate:'2026-01-02',recordedAt:'2026-01-02T00:00:00Z',account:'checking',amount:100},
   {id:'income',type:'income',effectiveDate:'2026-01-03',recordedAt:'2026-01-03T00:00:00Z',account:'checking',amount:200,payee:'  North Café  '},
   {id:'spend',type:'cash-spend',effectiveDate:'2026-01-04',recordedAt:'2026-01-04T00:00:00Z',account:'checking',category:'food',amount:300,payee:'Market_100%'},
   {id:'purchase',type:'card-purchase',effectiveDate:'2026-01-05',recordedAt:'2026-01-05T00:00:00Z',account:'visa',category:'food',amount:400,payee:'Quoted "Shop"'}
  ]};
  const snapshot=()=>{const db=new DatabaseSync(dbPath,{readOnly:true});try{return {events:db.prepare('select count(*) n from events').get()!.n,receipts:db.prepare('select count(*) n from operation_receipts').get()!.n};}finally{db.close();}};
  try{
   await start();expect((await post(seed)).status).toBe(201);
   const accepted=await post(original);expect(accepted.status).toBe(201);const receipt=await accepted.json();expect(receipt.eventCount).toBe(4);
   const page=await(await fetch(base+'/api/unified/events?after=0',{headers})).json();expect(page.events.find((e:any)=>e.id==='income').payee).toBe('  North Café  ');expect(page.events.find((e:any)=>e.id==='spend').payee).toBe('Market_100%');expect(page.events.find((e:any)=>e.id==='purchase').payee).toBe('Quoted "Shop"');
   expect((await(await fetch(base+'/api/payees?q='+encodeURIComponent('North café'),{headers})).json()).payees).toEqual(['North Café']);
   const projection=await(await fetch(base+'/api/unified/projection',{headers})).json();expect(projection.incomeTotal).toBe(300);expect(projection.expenseTotal).toBe(700);
   const before=snapshot();await stop();api=createApiServer({dbPath,token});await start();
   expect(await(await post(original)).json()).toEqual(receipt);expect(snapshot()).toEqual(before);
   const changed={...original,events:original.events.map((e:any)=>e.id==='spend'?{...e,payee:'Changed Market'}:e)};expect((await post(changed)).status).toBe(409);expect(snapshot()).toEqual(before);
   const replayed=await(await fetch(base+'/api/unified/events?after=0',{headers})).json();expect(replayed.events.find((e:any)=>e.id==='old-income')).not.toHaveProperty('payee');expect(await(await fetch(base+'/api/unified/projection',{headers})).json()).toEqual(projection);
  }finally{await stop();rmSync(dir,{recursive:true,force:true});}
 });

 it('serves authenticated bounded native and immutable Register suggestions with Unicode folding and literal search',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'payees-query-')),dbPath=join(dir,'ledger.sqlite'),token='query-token',headers={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};let api=createApiServer({dbPath,token}),base='';
  const start=async()=>{await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${(api.address() as any).port}`;};const stop=()=>new Promise<void>(r=>api.close(()=>r()));
  const get=(path='/api/payees')=>fetch(base+path,{headers});const post=(path:string,body:unknown)=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)});
  try{
   await start();expect((await fetch(base+'/api/payees')).status).toBe(401);
   const baseline={operationId:'base',expectedRevision:0,events:[{id:'base-event',type:'imported-baseline',effectiveDate:'2026-01-01',recordedAt:'2026-01-01T00:00:00Z',sourceHash:'b'.repeat(64),accounts:[{id:'checking',type:'checking',balance:100000}],categories:[{id:'food',available:1000}],cardPaymentReserves:{}}]};expect((await post('/api/unified/events',baseline)).status).toBe(201);
   const names=['Alpha','ALPHA','Beta','Cafe','CAFÉ','100% Market','under_score','a"b',...Array.from({length:100},(_,i)=>`Early ${String(i).padStart(3,'0')}`),'Needle After 100','   ','bad\nname','x'.repeat(501),42,null,{bad:true},['notapayee']];
   const rows=names.map((payee,i)=>({sourceOrdinal:i,rawColumns:[payee],normalized:{payee}}));
   expect((await post('/api/import-history',{sourceHash:'b'.repeat(64),kind:'Register',account:'checking',rows})).status).toBe(201);
   const unauthorized=await fetch(base+'/api/payees?q=Alpha');expect(unauthorized.status).toBe(401);
   const defaults=await(await get()).json();expect(defaults.payees).toContain('Alpha');expect(defaults.payees).not.toContain('ALPHA');expect(defaults.payees).not.toContain('   ');expect(defaults.payees).not.toContain('bad\nname');expect(defaults.payees).not.toContain('x'.repeat(501));
   expect((await(await get('/api/payees?q=bad')).json()).payees).toEqual([]);
   expect((await(await get('/api/payees?q=notapayee')).json()).payees).toEqual([]);
   expect((await get('/api/payees?limit=100')).status).toBe(200);for(const query of ['limit=0','limit=101','limit=-1','limit=nope','limit=1.2','q='+encodeURIComponent('x'.repeat(501)),'q=%00'])expect((await get('/api/payees?'+query)).status).toBe(400);
   expect((await(await get('/api/payees?limit=1')).json()).payees).toHaveLength(1);
   expect((await(await get('/api/payees?q='+encodeURIComponent('100%'))).json()).payees).toEqual(['100% Market']);
   expect((await(await get('/api/payees?q='+encodeURIComponent('under_'))).json()).payees).toEqual(['under_score']);
   expect((await(await get('/api/payees?q='+encodeURIComponent('a"b'))).json()).payees).toEqual(['a"b']);
   expect((await(await get('/api/payees?q=café')).json()).payees).toContain('CAFÉ');
   expect((await(await get('/api/payees?q='+encodeURIComponent('Needle After 100'))).json()).payees).toEqual(['Needle After 100']);
   const rawDb=new DatabaseSync(`${dbPath}.import-history.sqlite`,{readOnly:true});try{const rows=rawDb.prepare("select normalized from import_history where kind='Register'").all() as {normalized:string}[];expect(rows.some(row=>row.normalized.includes('Needle After 100'))).toBe(true);}finally{rawDb.close();}
  }finally{await stop();rmSync(dir,{recursive:true,force:true});}
 });
});
