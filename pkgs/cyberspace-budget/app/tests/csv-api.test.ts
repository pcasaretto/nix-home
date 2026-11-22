import {describe,it,expect} from 'vitest';
// @ts-ignore
import {mkdtempSync,rmSync} from 'node:fs';
// @ts-ignore
import {tmpdir} from 'node:os';
// @ts-ignore
import {join} from 'node:path';
import {createApiServer} from '../src/server.js';

describe('CSV unified import API',()=>{it('previews, applies atomically, persists exact retry, and blocks duplicate source',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'csv-api-')),dbPath=join(dir,'db.sqlite'),auth={Authorization:'Bearer secret','Content-Type':'application/json'};let api=createApiServer({dbPath,token:'secret'});
 const start=async()=>{await new Promise<void>(r=>api.listen(0,'127.0.0.1',r));return `http://127.0.0.1:${(api.address() as any).port}`};let base=await start();
 const payload={csv:'Date,Description,Amount\n2026-03-01,Coffee,4.25\n2026-03-02,Coffee,4.25\n',sourceFilename:'untrusted.csv',account:'visa-likely',category:'food',mapping:{date:'Date',description:'Description',amount:'Amount',dateFormat:'YYYY-MM-DD',sign:'positive-expense'},expectedRevision:0};
 const post=(path:string,b:any,headers:any=auth)=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(b)});
 try{expect((await post('/api/unified/import/csv/preview',payload,{...auth,Authorization:'Bearer nope'})).status).toBe(401);
 const p=await post('/api/unified/import/csv/preview',payload);expect(p.status).toBe(200);const preview=await p.json();expect(preview.label).toBe('not-reconciled');expect(preview.rows).toHaveLength(2);
 const apply={...payload,operationId:'csv-import-1',preview};const r=await post('/api/unified/import/csv/apply',apply);expect(r.status).toBe(201);const receipt=await r.json();expect(receipt.eventCount).toBe(2);
 await expect((await post('/api/unified/import/csv/apply',apply)).json()).resolves.toEqual(receipt);
 expect((await fetch(base+'/api/unified/events',{headers:auth}).then(r=>r.json())).events).toHaveLength(2);
 await new Promise<void>(r=>api.close(()=>r()));api=createApiServer({dbPath,token:'secret'});base=await start();expect(await (await post('/api/unified/import/csv/apply',apply)).json()).toEqual(receipt);
 const again={...apply,operationId:'csv-import-2',expectedRevision:2,preview:{...preview,sourceRevision:2}};expect((await post('/api/unified/import/csv/apply',again)).status).toBe(409);
 expect((await post('/api/unified/import/csv/preview',{...payload,expectedRevision:0},{...auth,Origin:'https://evil.invalid'})).status).toBe(403);
 }finally{await new Promise<void>(r=>api.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});});