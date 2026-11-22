import { describe, expect, it } from 'vitest';
// @ts-ignore Node 22+ built-ins.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore Node 22+ built-ins.
import { tmpdir } from 'node:os';
// @ts-ignore Node 22+ built-ins.
import { join } from 'node:path';
// @ts-ignore Node 22+ built-in.
import { DatabaseSync } from 'node:sqlite';
import { createApiServer } from '../src/server.js';

describe('paid card-credit reconciliation HTTP API', () => {
  it('approves signed credit evidence immutably and rejects tampering without writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paid-credit-reconciliation-'));
    const dbPath = join(dir, 'ledger.sqlite');
    const headers = { Authorization: 'Bearer credit-test', 'Content-Type': 'application/json' };
    let api = createApiServer({ dbPath, token: 'credit-test' });
    const start = async () => {
      await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(api.address() as any).port}`;
    };
    let base = await start();
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const get = (path: string) => fetch(`${base}${path}`, { headers });
    const snapshot = () => {
      const db = new DatabaseSync(dbPath);
      try {
        return {
          events: (db.prepare('SELECT COUNT(*) AS n FROM events').get() as any).n,
          receipts: (db.prepare('SELECT COUNT(*) AS n FROM operation_receipts').get() as any).n,
          revision: (db.prepare('SELECT COALESCE(MAX(revision), 0) AS n FROM events').get() as any).n,
        };
      } finally { db.close(); }
    };
    const events = [
      { id: 'opening', type: 'cash-opening', effectiveDate: '2026-04-01', recordedAt: '2026-04-01T12:00:00Z', account: 'checking', amount: 10000 },
      { id: 'allocation', type: 'allocation', effectiveDate: '2026-04-01', recordedAt: '2026-04-01T12:01:00Z', category: 'food', delta: 3000 },
      { id: 'purchase', type: 'card-purchase', effectiveDate: '2026-04-02', recordedAt: '2026-04-02T12:00:00Z', account: 'visa', category: 'food', amount: 3000 },
      { id: 'payment', type: 'card-payment', effectiveDate: '2026-04-03', recordedAt: '2026-04-03T12:00:00Z', account: 'visa', sourceAccount: 'checking', amount: 3000 },
      { id: 'refund', type: 'card-refund', effectiveDate: '2026-04-04', recordedAt: '2026-04-04T12:00:00Z', account: 'visa', purchaseId: 'purchase', amount: 1000 },
    ];
    try {
      const append = await post('/api/unified/events', { operationId: 'paid-credit-ledger', expectedRevision: 0, events });
      expect(append.status).toBe(201);
      expect(await (await get('/api/unified/projection?asOfDate=2026-04-04')).json()).toMatchObject({
        totalBankCash: 7000, cardCredits: { visa: 1000 }, liabilities: { visa: -1000 },
        cardReserves: { visa: 0 }, envelopes: { food: 1000 }, readyToAssign: 7000,
      });

      const request = { account: 'visa', cutoff: '2026-04-04', statementBalanceMinor: 1000, includedTransactionIds: ['purchase', 'payment', 'refund'], completeHistory: true };
      const previewResponse = await post('/api/unified/reconciliation/preview', request);
      expect(previewResponse.status).toBe(200);
      const preview = await previewResponse.json();
      expect(preview).toMatchObject({ sourceRevision: 5, calculatedBalanceMinor: 1000, statementBalanceMinor: 1000, discrepancyMinor: 0, reconcilable: true, includedEventIds: ['purchase', 'payment', 'refund'], excludedEventIds: [] });
      const approve = { ...request, operationId: 'approve-credit-statement', sourceRevision: 5, preview };
      const beforeApproval = snapshot();
      const approval = await post('/api/unified/reconciliation/approve', approve);
      expect(approval.status).toBe(201);
      const receipt = await approval.json();
      expect(receipt).toMatchObject({ operationId: 'approve-credit-statement', eventCount: 0 });
      expect(snapshot()).toEqual({ ...beforeApproval, receipts: beforeApproval.receipts + 1 });
      const afterApproval = snapshot();
      const listing = await (await get('/api/unified/reconciliation')).json();
      expect(listing.records).toHaveLength(1);
      expect(listing.records[0]).toMatchObject({ status: 'snapshot-bound', receipt, evidence: { kind: 'card-reconciliation', request, preview, sourceRevision: 5 } });
      expect(await (await get('/api/unified/projection?asOfDate=2026-04-04')).json()).toMatchObject({ totalBankCash: 7000, cardCredits: { visa: 1000 }, liabilities: { visa: -1000 }, cardReserves: { visa: 0 }, envelopes: { food: 1000 }, readyToAssign: 7000 });

      await new Promise<void>(resolve => api.close(() => resolve()));
      api = createApiServer({ dbPath, token: 'credit-test' });
      base = await start();
      expect(await (await post('/api/unified/reconciliation/approve', approve)).json()).toEqual(receipt);
      expect(snapshot()).toEqual(afterApproval);
      expect((await (await get('/api/unified/reconciliation')).json()).records).toHaveLength(1);

      const stable = snapshot();
      const mismatch = await post('/api/unified/reconciliation/approve', { ...approve, operationId: 'mismatch', statementBalanceMinor: 999 });
      expect(mismatch.status).toBeGreaterThanOrEqual(400);
      const forged = await post('/api/unified/reconciliation/approve', { ...approve, operationId: 'forged', preview: { ...preview, includedEventIds: ['purchase'], excludedEventIds: ['payment', 'refund'] } });
      expect(forged.status).toBeGreaterThanOrEqual(400);
      const stale = await post('/api/unified/reconciliation/approve', { ...approve, operationId: 'stale', sourceRevision: 4 });
      expect(stale.status).toBeGreaterThanOrEqual(400);
      const unknown = await post('/api/unified/reconciliation/preview', { ...request, includedTransactionIds: ['purchase', 'payment', 'missing'] });
      expect(unknown.status).toBeGreaterThanOrEqual(400);
      expect(snapshot()).toEqual(stable);
    } finally {
      await new Promise<void>(resolve => api.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
