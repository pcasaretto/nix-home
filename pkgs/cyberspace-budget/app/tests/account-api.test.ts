import { afterEach, describe, expect, it } from 'vitest';
import { createApiServer } from '../src/server.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const servers: Array<{ close: () => Promise<void>; dir: string }> = [];
async function api() {
  const dir = mkdtempSync(join(tmpdir(), 'budget-accounts-'));
  let server = createApiServer({ dbPath: join(dir, 'db.sqlite'), token: 'synthetic-test-token' });
  let base='';
  const start=async()=>{await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;};
  await start();
  const request = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(base + path, { method, headers: { Authorization: 'Bearer synthetic-test-token', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as any };
  };
  const stop=()=>new Promise<void>(resolve=>server.close(()=>resolve()));
  servers.push({ dir, close: stop });
  return { request, restart: async()=>{await stop();server=createApiServer({dbPath:join(dir,'db.sqlite'),token:'synthetic-test-token'});await start();}, close: async () => { await servers.pop()!.close(); rmSync(dir, { recursive: true, force: true }); } };
}
afterEach(async () => { while (servers.length) { const s = servers.pop()!; await s.close(); rmSync(s.dir, { recursive: true, force: true }); } });

describe('authenticated account API', () => {
  it('imports a baseline through HTTP, exposes accounts, accepts native writes, and preserves projection through restart', async () => {
    const a=await api();
    const baseline={id:'baseline-1',type:'imported-baseline',effectiveDate:'2026-11-15',recordedAt:'2026-11-15T12:00:00Z',sourceHash:'b'.repeat(64),accounts:[{id:'bank',name:'Main',type:'checking',balance:10000},{id:'savings',name:'Savings',type:'savings',balance:1000},{id:'card',name:'Visa',type:'card',balance:2500},{id:'track',name:'Brokerage',type:'tracking',balance:50000}],categories:[{id:'food',available:2000}],cardPaymentReserves:{card:1000}};
    const append=(operationId:string,events:unknown[],expectedRevision:number)=>a.request('/api/unified/events','POST',{operationId,expectedRevision,events});
    expect((await append('baseline-import',[baseline],0)).status).toBe(201);
    expect((await append('baseline-import',[baseline],0)).status).toBe(201);
    expect((await a.request('/api/accounts')).body.accounts).toMatchObject([{id:'bank',name:'Main',type:'checking',balance:10000},{id:'savings',name:'Savings',type:'savings',balance:1000},{id:'card',name:'Visa',type:'card',balance:2500},{id:'track',name:'Brokerage',type:'tracking',balance:50000}]);
    expect((await a.request('/api/unified/projection?asOfDate=2026-11-14')).body).toMatchObject({bankBalances:{},envelopes:{},readyToAssign:0});
    const date='2026-11-15',recordedAt='2026-11-15T13:00:00Z';
    expect((await append('income-native',[{id:'income-n',type:'income',effectiveDate:date,recordedAt,account:'bank',amount:1000}],1)).status).toBe(201);
    expect((await append('allocate-native',[{id:'alloc-n',type:'allocation',effectiveDate:date,recordedAt,category:'food',delta:500}],2)).status).toBe(201);
    expect((await append('spend-native',[{id:'spend-n',type:'cash-spend',effectiveDate:date,recordedAt,account:'bank',category:'food',amount:250}],3)).status).toBe(201);
    expect((await append('transfer-native',[{id:'transfer-n',type:'cash-transfer',effectiveDate:date,recordedAt,fromAccount:'bank',toAccount:'savings',amount:100}],4)).status).toBe(201);
    expect((await append('card-purchase-native',[{id:'purchase-n',type:'card-purchase',effectiveDate:date,recordedAt,account:'card',category:'food',amount:500}],5)).status).toBe(201);
    expect((await append('card-payment-native',[{id:'payment-n',type:'card-payment',effectiveDate:date,recordedAt,account:'card',sourceAccount:'bank',amount:500}],6)).status).toBe(201);
    const before=(await a.request('/api/unified/projection')).body;
    expect((await a.request('/api/unified/events','POST',{operationId:'tracking-spend',expectedRevision:7,events:[{id:'track-spend',type:'cash-spend',effectiveDate:date,recordedAt,account:'track',category:'food',amount:1}]})).status).toBe(400);
    expect((await a.request('/api/unified/projection')).body).toEqual(before);
    expect(before).toMatchObject({bankBalances:{bank:10150,savings:1100},trackingBalances:{track:50000},liabilities:{card:2500},incomeTotal:1000,expenseTotal:750});
    await a.restart();
    expect((await a.request('/api/accounts')).body.accounts).toMatchObject([{id:'bank',balance:10150},{id:'savings',balance:1100},{id:'card',balance:2500},{id:'track',balance:50000}]);
    expect((await a.request('/api/unified/projection')).body).toEqual(before);
    expect((await append('second-baseline',[{...baseline,id:'baseline-2'}],7)).status).toBe(400);
    await a.close();
  });
  it('creates checking atomically with opening and income; exact retry does not duplicate money', async () => {
    const a = await api();
    const create = { operationId: 'open-checking', expectedRevision: 0, id: 'acct-checking', name: 'Daily', type: 'checking', openingDate: '2026-01-01', openingBalance: 1200 };
    expect((await a.request('/api/accounts', 'POST', create)).status).toBe(201);
    expect((await a.request('/api/accounts', 'POST', create)).status).toBe(201);
    expect((await a.request('/api/accounts')).body.accounts).toMatchObject([{ id: 'acct-checking', name: 'Daily', type: 'checking', balance: 1200 }]);
    expect((await a.request('/api/unified/projection')).body).toMatchObject({ bankBalances: { 'acct-checking': 1200 }, incomeTotal: 0 });
    await a.restart();
    expect((await a.request('/api/accounts', 'POST', create)).status).toBe(201);
    expect((await a.request('/api/accounts')).body.accounts[0].balance).toBe(1200);
    expect((await a.request('/api/accounts','POST',{...create,openingBalance:1201})).status).toBe(409);
    const income = { operationId: 'income-1', expectedRevision: 1, events: [{ id: 'inc-1', type: 'income', effectiveDate: '2026-01-02', recordedAt: '2026-01-02T12:00:00Z', account: 'acct-checking', amount: 300 }] };
    expect((await a.request('/api/unified/events', 'POST', income)).status).toBe(201);
    expect((await a.request('/api/accounts')).body.accounts[0].balance).toBe(1500);
    const savings={operationId:'open-savings',expectedRevision:2,id:'acct-savings',name:'Reserve',type:'savings',openingDate:'2026-01-01',openingBalance:700};
    expect((await a.request('/api/accounts','POST',savings)).status).toBe(201);
    expect((await a.request('/api/accounts')).body.accounts).toMatchObject([{id:'acct-checking',balance:1500},{id:'acct-savings',balance:700}]);
    const rename={operationId:'rename-savings',expectedRevision:3,id:'acct-savings',action:'rename',name:'Emergency'};
    expect((await a.request('/api/accounts','POST',rename)).status).toBe(201);
    expect((await a.request('/api/accounts')).body.accounts[1]).toMatchObject({id:'acct-savings',name:'Emergency',balance:700});
    expect((await a.request('/api/accounts','POST',{operationId:'close-funded',expectedRevision:4,id:'acct-savings',action:'close'})).status).toBe(400);
    expect((await a.request('/api/accounts','POST',{operationId:'open-empty',expectedRevision:4,id:'acct-empty',name:'Empty',type:'cash',openingDate:'2026-01-01',openingBalance:0})).status).toBe(201);
    expect((await a.request('/api/accounts','POST',{operationId:'close-empty',expectedRevision:5,id:'acct-empty',action:'close'})).status).toBe(201);
    expect((await a.request('/api/unified/events','POST',{operationId:'closed-income',expectedRevision:6,events:[{id:'closed-income-event',type:'income',effectiveDate:'2026-01-03',recordedAt:'2026-01-03T00:00:00Z',account:'acct-empty',amount:1}]})).status).toBe(400);
    await a.close();
  });
  it('persists a signed negative checking opening through authenticated HTTP and restart', async () => {
    const a=await api();const create={operationId:'negative-opening',expectedRevision:0,id:'overdrawn',name:'Overdrawn',type:'checking',openingDate:'2026-01-01',openingBalance:-1234};
    const response=await a.request('/api/accounts','POST',create);expect(response.status).toBe(201);expect(response.body.eventCount).toBe(1);
    expect((await a.request('/api/accounts')).body.accounts).toMatchObject([{id:'overdrawn',balance:-1234}]);
    expect((await a.request('/api/unified/projection')).body.bankBalances).toEqual({overdrawn:-1234});
    await a.restart();expect((await a.request('/api/accounts')).body.accounts).toMatchObject([{id:'overdrawn',balance:-1234}]);expect((await a.request('/api/unified/projection')).body.bankBalances).toEqual({overdrawn:-1234});await a.close();
  });
  it('registers legacy IDs without money, rejects duplicate openings, and safely closes zero balance only', async () => {
    const a = await api();
    const legacy = { operationId: 'legacy-register', expectedRevision: 1, id: 'legacy-visa', name: 'Old card', type: 'checking', action: 'register' };
    await a.request('/api/unified/events', 'POST', { operationId: 'legacy-opening', expectedRevision: 0, events: [{ id: 'old-open', type: 'cash-opening', effectiveDate: '2026-01-01', recordedAt: '2026-01-01T00:00:00Z', account: 'legacy-visa', amount: 50 }] });
    const registered = await a.request('/api/accounts', 'POST', legacy);
    expect(registered.status, JSON.stringify(registered.body)).toBe(201);
    expect((await a.request('/api/accounts')).body.accounts).toMatchObject([{ id: 'legacy-visa', balance: 50, name: 'Old card' }]);
    expect((await a.request('/api/accounts','POST',{operationId:'double-open',expectedRevision:2,id:'legacy-visa',name:'Again',type:'checking',openingDate:'2026-01-01',openingBalance:50})).status).toBe(400);
    expect((await a.request('/api/accounts')).body.revision).toBe(2);
    await a.close();
  });
  it('rejects invalid account types and wrong-kind money events without consuming revisions or receipts', async () => {
    const a=await api();
    const invalid={operationId:'type-op',expectedRevision:0,id:'new-account',name:'Invalid',type:'investment',openingDate:'2026-01-01',openingBalance:100};
    expect((await a.request('/api/accounts','POST',invalid)).status).toBe(400);
    expect((await a.request('/api/accounts')).body.revision).toBe(0);
    const valid={...invalid,type:'checking'};
    expect((await a.request('/api/accounts','POST',valid)).status).toBe(201);
    const wrongKind={operationId:'wrong-kind',expectedRevision:1,events:[{id:'wrong-purchase',type:'card-purchase',effectiveDate:'2026-01-02',recordedAt:'2026-01-02T00:00:00Z',account:'new-account',category:null,amount:20}]};
    expect((await a.request('/api/unified/events','POST',wrongKind)).status).toBe(400);
    expect((await a.request('/api/accounts')).body.revision).toBe(1);
    expect((await a.request('/api/unified/projection')).body.bankBalances).toEqual({'new-account':100});
    await a.close();
  });
});
