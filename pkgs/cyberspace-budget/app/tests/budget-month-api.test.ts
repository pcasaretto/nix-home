import { describe, expect, it } from 'vitest';
// @ts-ignore Node built-ins are available at runtime.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';

it('adds trusted cutover-month Plan movements only to the default projection response',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'budget-month-api-')),dbPath=join(dir,'ledger.sqlite'),token='secret',hash='a'.repeat(64);
  const api=createApiServer({dbPath,token});
  const {promise:ready,resolve:listenReady}=Promise.withResolvers<void>();
  api.listen(0,'127.0.0.1',listenReady);
  await ready;
  const base=`http://127.0.0.1:${(api.address() as any).port}`,headers={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  const now=new Date(),month=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`,date=`${month}-01`;
  try {
    const baseline={id:'baseline',type:'imported-baseline',effectiveDate:date,recordedAt:`${date}T00:00:00.000Z`,sourceHash:hash,accounts:[{id:'checking',type:'checking',balance:10000}],categories:[{id:'food',available:7000},{id:'missing',available:0}],cardPaymentReserves:{}};
    const seeded=await fetch(base+'/api/unified/events',{method:'POST',headers,body:JSON.stringify({operationId:'baseline-op',expectedRevision:0,events:[baseline]})});
    expect(seeded.status).toBe(201);
    const historyRows=[...Array.from({length:500},(_,sourceOrdinal)=>({sourceOrdinal,rawColumns:[`raw-${sourceOrdinal}`],normalized:{month,categoryId:`irrelevant-${sourceOrdinal}`,assignedMinor:1,activityMinor:0,availableMinor:1}})),{sourceOrdinal:500,rawColumns:['raw-food'],normalized:{month,categoryId:'food',categoryName:'Food',groupName:'Living',assignedMinor:1200,activityMinor:-300,availableMinor:7900}}];
    const history=await fetch(base+'/api/import-history',{method:'POST',headers,body:JSON.stringify({sourceHash:hash,kind:'Plan',account:null,rows:historyRows.slice(0,500)})});
    expect(history.status).toBe(201);
    const finalHistory=await fetch(base+'/api/import-history',{method:'POST',headers,body:JSON.stringify({sourceHash:hash,kind:'Plan',account:null,rows:historyRows.slice(500)})});
    expect(finalHistory.status).toBe(201);
    const projection=await fetch(base+'/api/unified/projection',{headers}).then(response=>response.json());
    expect(projection).toMatchObject({envelopes:{food:7000,missing:0},budgetMonth:{month,defaultKnown:false,categories:{food:{assigned:1200,activity:-300},missing:{assigned:null,activity:null}}}});
    const asOf=await fetch(`${base}/api/unified/projection?asOfDate=${now.toISOString().slice(0,10)}`,{headers}).then(response=>response.json());
    expect(asOf).not.toHaveProperty('budgetMonth');
    expect(asOf.envelopes).toEqual(projection.envelopes);
  } finally {
    const {promise:closed,resolve:closeReady}=Promise.withResolvers<void>();
    api.close(closeReady);
    await closed;
    rmSync(dir,{recursive:true,force:true});
  }
});
