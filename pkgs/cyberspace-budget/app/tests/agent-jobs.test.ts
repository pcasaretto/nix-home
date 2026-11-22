import { describe, expect, it } from 'vitest';
// @ts-ignore Node built-ins are available at runtime; project has no @types/node.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore Node built-ins are available at runtime; project has no @types/node.
import { tmpdir } from 'node:os';
// @ts-ignore Node built-ins are available at runtime; project has no @types/node.
import { join } from 'node:path';
// @ts-ignore Node 22+ built-in; project has no @types/node.
import { DatabaseSync } from 'node:sqlite';
import { AgentJobStore, type AgentJobCommand } from '../src/agent-jobs.js';

function fixture(run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'budget-agent-jobs-'));
  try { run(join(dir, 'jobs.sqlite')); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const create: AgentJobCommand = {
  commandId: 'cmd-create', expectedRevision: 0, jobId: 'job-1', type: 'queued',
  payload: { conversationId: 'conversation-1', questionId: 'question-1', answerId: null, proposalId: null, sourceLedgerRevision: 12 },
};
const transition = (type: AgentJobCommand['type'], commandId: string, expectedRevision: number, payload: Record<string, unknown> = {}): AgentJobCommand => ({ commandId, expectedRevision, jobId: 'job-1', type, payload });

describe('durable append-only agent job state', () => {
  it('supports listing durable job state', () => fixture(path => {
    const store = new AgentJobStore(path); store.append(create);
    expect(store.list()).toMatchObject([{jobId:'job-1',status:'queued'}]); store.close();
  }));
  it('reconstructs a job and its immutable event stream after SQLite reopen', () => fixture(path => {
    let store = new AgentJobStore(path); store.append(create);
    store.append(transition('started', 'cmd-start', 1)); store.close();
    store = new AgentJobStore(path);
    expect(store.get('job-1')).toMatchObject({ status: 'started', revision: 2, conversationId: 'conversation-1', questionId: 'question-1', sourceLedgerRevision: 12 });
    expect(store.events('job-1')).toHaveLength(2); store.close();
  }));
  it('makes exact duplicate command retries idempotent but rejects changed payload', () => fixture(path => {
    const store = new AgentJobStore(path); const first = store.append(create);
    expect(store.append(create)).toEqual(first);
    expect(() => store.append({ ...create, payload: { ...create.payload, questionId: 'changed' } })).toThrow(/command ID reused/);
    expect(store.events('job-1')).toHaveLength(1); store.close();
  }));
  it('rejects a stale job revision without writing an event or command receipt', () => fixture(path => {
    const store = new AgentJobStore(path); store.append(create);
    expect(() => store.append(transition('started', 'stale', 0))).toThrow(/revision conflict/);
    expect(store.events('job-1')).toHaveLength(1); expect(store.command('stale')).toBeUndefined(); store.close();
  }));
  it('rejects illegal transitions without changing the stream', () => fixture(path => {
    const store = new AgentJobStore(path); store.append(create);
    expect(() => store.append(transition('completed', 'illegal', 1))).toThrow(/illegal transition/);
    expect(store.events('job-1')).toHaveLength(1); store.close();
  }));
  it('binds approval to the exact proposal digest and source revision', () => fixture(path => {
    const store = new AgentJobStore(path); store.append(create);
    store.append(transition('started', 'cmd-start', 1));
    store.append(transition('proposal-ready', 'cmd-proposal', 2, { proposalId: 'proposal-1', proposalDigest: 'sha256:abc', proposalRevision: 12 }));
    expect(() => store.append(transition('approved', 'stale-approval', 3, { proposalId: 'proposal-1', proposalDigest: 'sha256:abc', proposalRevision: 11 }))).toThrow(/approval binding/);
    expect(store.get('job-1')?.status).toBe('proposal-ready');
    store.append(transition('approved', 'approval', 3, { proposalId: 'proposal-1', proposalDigest: 'sha256:abc', proposalRevision: 12 }));
    expect(store.get('job-1')?.approval).toEqual({ proposalId: 'proposal-1', proposalDigest: 'sha256:abc', proposalRevision: 12 });
    store.close();
  }));
  it('rejects cancellation after completion without claiming rollback', () => fixture(path => {
    const store = new AgentJobStore(path); store.append(create); store.append(transition('started', 's', 1));
    store.append(transition('proposal-ready', 'p', 2, { proposalId: 'proposal-1', proposalDigest: 'sha256:abc', proposalRevision: 12 }));
    store.append(transition('approved', 'a', 3, { proposalId: 'proposal-1', proposalDigest: 'sha256:abc', proposalRevision: 12 }));
    store.append(transition('completed', 'd', 4));
    expect(() => store.append(transition('canceled', 'c', 5))).toThrow(/illegal transition/);
    expect(store.get('job-1')?.status).toBe('completed'); expect(store.events('job-1')).toHaveLength(5); store.close();
  }));
  it('does not persist provider credentials and treats recovered started work as state only', () => fixture(path => {
    let store = new AgentJobStore(path); store.append(create); store.append(transition('started', 's', 1)); store.close();
    store = new AgentJobStore(path);
    expect(store.get('job-1')?.status).toBe('started');
    expect(() => store.append(transition('needs-input', 'credential', 2, { questionId: 'q', apiKey: 'never-store' }))).toThrow(/credentials and tokens/);
    expect(store.events('job-1')).toHaveLength(2); store.close();
  }));
  it('protects job events and command receipts against SQL update and delete', () => fixture(path => {
    const store = new AgentJobStore(path); store.append(create); const db = new DatabaseSync(path);
    for (const table of ['agent_job_events', 'agent_job_commands']) {
      expect(() => db.exec(`UPDATE ${table} SET payload=payload`)).toThrow();
      expect(() => db.exec(`DELETE FROM ${table}`)).toThrow();
    }
    db.close(); store.close();
  }));
});
