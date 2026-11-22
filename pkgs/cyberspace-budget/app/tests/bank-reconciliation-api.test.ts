import { afterEach, describe, expect, it } from 'vitest';
// @ts-ignore Node 22+ built-ins.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore Node 22+ built-ins.
import { tmpdir } from 'node:os';
// @ts-ignore Node 22+ built-ins.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { createApiServer } from '../src/server.js';

const running: Array<{ server: ReturnType<typeof createApiServer>; dir: string }> = [];
afterEach(async () => { for (const x of running.splice(0)) { await new Promise<void>(resolve => x.server.close(() => resolve())); rmSync(x.dir, { recursive: true, force: true }); } });

describe('bank reconciliation HTTP API', () => {
  it('approves reviewed cash evidence, persists snapshot evidence, and rejects unsafe approvals without writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bank-reconciliation-'));
    const dbPath = join(dir, 'ledger.sqlite');
    const server = createApiServer({ dbPath, token: 'bank-test' }); running.push({ server, dir });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const headers = { Authorization: 'Bearer bank-test', 'Content-Type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
    const get = (path: string) => fetch(base + path, { headers });
    const snapshot = () => { const db = new DatabaseSync(dbPath); try { return { events: (db.prepare('SELECT COUNT(*) n FROM events').get() as any).n, receipts: (db.prepare('SELECT COUNT(*) n FROM operation_receipts').get() as any).n }; } finally { db.close(); } };
    for (const [id, name, type, openingBalance] of [['checking','Checking','checking',100000], ['savings','Savings','savings',50000], ['card','Card','card',0]] as const) {
      const r = await post('/api/accounts', { operationId: `create-${id}`, expectedRevision: id === 'checking' ? 0 : id === 'savings' ? 1 : 2, id, name, type, openingDate: '2026-05-01', openingBalance });
      expect(r.status, JSON.stringify(await r.clone().json())).toBe(201);
    }
    const events = [
      { id: 'income', type: 'income', effectiveDate: '2026-05-02', recordedAt: '2026-05-02T00:00:00Z', account: 'checking', amount: 20000 },
      { id: 'allocate', type: 'allocation', effectiveDate: '2026-05-02', recordedAt: '2026-05-02T00:01:00Z', category: 'food', delta: 10000 },
      { id: 'food-spend', type: 'cash-spend', effectiveDate: '2026-05-03', recordedAt: '2026-05-03T00:00:00Z', account: 'checking', category: 'food', amount: 5000 },
      { id: 'transfer', type: 'cash-transfer', effectiveDate: '2026-05-04', recordedAt: '2026-05-04T00:00:00Z', fromAccount: 'checking', toAccount: 'savings', amount: 15000 },
      { id: 'card-purchase', type: 'card-purchase', effectiveDate: '2026-05-05', recordedAt: '2026-05-05T00:00:00Z', account: 'card', category: 'food', amount: 3000 },
      { id: 'card-payment', type: 'card-payment', effectiveDate: '2026-05-06', recordedAt: '2026-05-06T00:00:00Z', account: 'card', sourceAccount: 'checking', amount: 3000 },
      { id: 'later-withdrawal', type: 'cash-spend', effectiveDate: '2026-05-07', recordedAt: '2026-05-07T00:00:00Z', account: 'checking', category: 'food', amount: 2000 },
    ];
    const append = await post('/api/unified/events', { operationId: 'bank-ledger', expectedRevision: 3, events });
    expect(append.status, JSON.stringify(await append.clone().json())).toBe(201);
    const request = { accountType: 'checking', accountName: 'Checking', cutoff: '2026-05-07', statedClosingBalance: 97000, reviewedIds: ['create-checking:0', 'income', 'food-spend', 'transfer', 'card-payment'], completeHistory: true };
    const previewResponse = await post('/api/accounts/checking/reconciliation/preview', request);
    expect(previewResponse.status).toBe(200);
    const preview = await previewResponse.json() as any;
    // Independent fixture arithmetic: 100000 + 20000 - 5000 - 15000 - 3000 = 97000.
    expect(preview).toMatchObject({ openingBalance: 100000, anchorEventId: 'create-checking:0', calculatedStatementBalance: 97000, statedClosingBalance: 97000, discrepancy: 0, workingBalance: 95000, excludedIds: ['later-withdrawal'] });
    expect(preview.reviewedIds).toHaveLength(5);
    const approval = { ...request, operationId: 'bank-approval', sourceRevision: preview.sourceRevision, preview };
    const before = snapshot();
    const approved = await post('/api/accounts/checking/reconciliation/approve', approval);
    expect(approved.status).toBe(201);
    const receipt = await approved.json();
    const after = snapshot();
    expect(after).toEqual({ events: before.events, receipts: before.receipts + 1 });
    expect((await (await get('/api/accounts/reconciliations')).json() as any).records).toMatchObject([{ status: 'snapshot-bound', receipt, evidence: { kind: 'bank-reconciliation', request, preview, sourceRevision: preview.sourceRevision } }]);
    expect((await (await get('/api/unified/projection?asOfDate=2026-05-07')).json() as any).bankBalances).toMatchObject({ checking: 95000, savings: 65000 });
    await new Promise<void>(resolve => server.close(() => resolve()));
    const restarted = createApiServer({ dbPath, token: 'bank-test' }); running[0].server = restarted;
    await new Promise<void>(resolve => restarted.listen(0, '127.0.0.1', resolve));
    const retryBase = `http://127.0.0.1:${(restarted.address() as { port: number }).port}`;
    const retry = await fetch(`${retryBase}/api/accounts/checking/reconciliation/approve`, { method: 'POST', headers, body: JSON.stringify(approval) });
    expect(retry.status).toBe(201); expect(await retry.json()).toEqual(receipt); expect(snapshot()).toEqual(after);
    const rejectedBefore = snapshot();
    const fail = async (body: unknown) => { const r = await fetch(`${retryBase}/api/accounts/checking/reconciliation/approve`, { method: 'POST', headers, body: JSON.stringify(body) }); expect(r.status).toBeGreaterThanOrEqual(400); };
    await fail({ ...approval, operationId: 'bad-mismatch', statedClosingBalance: 96999 });
    await fail({ ...approval, operationId: 'bad-forged', preview: { ...preview, discrepancy: 1 } });
    await fail({ ...approval, operationId: 'bad-stale', sourceRevision: preview.sourceRevision - 1 });
    await fail({ ...approval, operationId: 'bad-unknown', reviewedIds: [...request.reviewedIds, 'unknown'] });
    await fail({ ...approval, operationId: 'bad-duplicate', reviewedIds: [...request.reviewedIds, 'income'] });
    await fail({ ...approval, operationId: 'bad-no-anchor', reviewedIds: ['income', 'food-spend', 'transfer', 'card-payment'] });
    await fail({ ...approval, operationId: 'bad-empty', statedClosingBalance: 0, reviewedIds: [] });
    expect((await fetch(`${retryBase}/api/accounts/checking/reconciliation/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) })).status).toBe(401);
    expect((await fetch(`${retryBase}/api/accounts/checking/reconciliation/preview`, { method: 'POST', headers: { ...headers, Origin: 'https://attacker.invalid' }, body: JSON.stringify(request) })).status).toBe(403);
    expect((await fetch(`${retryBase}/api/accounts/checking/reconciliation/preview`, { method: 'POST', headers: { Authorization: 'Bearer bank-test', 'Content-Type': 'text/plain' }, body: JSON.stringify(request) })).status).toBe(415);
    expect((await fetch(`${retryBase}/api/accounts/checking/reconciliation/preview`, { method: 'POST', headers, body: '{' })).status).toBe(400);
    await fail({ ...approval, operationId: 'bad-array-ids', reviewedIds: [12] });
    expect(snapshot()).toEqual(rejectedBefore);
  });
});
