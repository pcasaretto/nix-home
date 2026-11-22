import { describe, expect, it } from 'vitest';
// @ts-ignore Node built-ins are available at runtime; project has no @types/node.
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-ignore Node built-ins are available at runtime; project has no @types/node.
import { tmpdir } from 'node:os';
// @ts-ignore Node built-ins are available at runtime; project has no @types/node.
import { join } from 'node:path';
// @ts-ignore Node 22+ built-in; project has no @types/node.
import { DatabaseSync } from 'node:sqlite';
import { SQLiteEventRepository } from '../src/event-repository.js';

function fixture(run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'budget-events-'));
  try { run(join(dir, 'events.sqlite')); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const event = (id = 'e1', extra: Record<string, unknown> = {}) => ({
  id, operationId: 'op1', type: 'assign', effectiveDate: '2026-01-01', recordedAt: '2026-01-01T00:00:00Z', revision: 0,
  data: { categoryId: 'food', amount: 100 }, ...extra,
});

describe('SQLiteEventRepository', () => {
  it('appends a batch and reads immutable detached events', () => fixture(path => {
    const repo = new SQLiteEventRepository(path);
    const receipt = repo.append({ operationId: 'op1', expectedRevision: 0, events: [event()] });
    expect(receipt).toEqual({ operationId: 'op1', firstRevision: 1, lastRevision: 1, eventCount: 1 });
    const read = repo.readEvents(); expect(read[0].revision).toBe(1);
    expect(Object.isFrozen(read)).toBe(true); expect(Object.isFrozen(read[0])).toBe(true);
    expect(() => { (read[0] as any).id = 'changed'; }).toThrow(); repo.close();
  }));
  it('persists across close and reopen', () => fixture(path => {
    let repo = new SQLiteEventRepository(path); repo.append({ operationId: 'op1', expectedRevision: 0, events: [event()] }); repo.close();
    repo = new SQLiteEventRepository(path); expect(repo.readEvents()).toHaveLength(1); repo.close();
  }));
  it('returns the original receipt for an identical retry after restart', () => fixture(path => {
    let repo = new SQLiteEventRepository(path); const receipt = repo.append({ operationId: 'op1', expectedRevision: 0, events: [event()] }); repo.close();
    repo = new SQLiteEventRepository(path); expect(repo.append({ operationId: 'op1', expectedRevision: 0, events: [event()] })).toEqual(receipt); repo.close();
  }));
  it('rejects operation ID reuse with changed payload', () => fixture(path => {
    const repo = new SQLiteEventRepository(path); repo.append({ operationId: 'op1', expectedRevision: 0, events: [event()] });
    expect(() => repo.append({ operationId: 'op1', expectedRevision: 0, events: [event('e1', { data: { categoryId: 'rent', amount: 100 } })] })).toThrow(); repo.close();
  }));
  it('rejects stale revisions under serialized writes', () => fixture(path => {
    const repo = new SQLiteEventRepository(path); repo.append({ operationId: 'op1', expectedRevision: 0, events: [event()] });
    expect(() => repo.append({ operationId: 'op2', expectedRevision: 0, events: [event('e2', { operationId: 'op2' })] })).toThrow(/revision conflict/); repo.close();
  }));
  it('rolls back all events and receipt when a batch is invalid', () => fixture(path => {
    const repo = new SQLiteEventRepository(path);
    expect(() => repo.append({ operationId: 'op1', expectedRevision: 0, events: [event(), event('e1')] })).toThrow();
    expect(repo.readEvents()).toEqual([]);
    expect(() => repo.append({ operationId: 'op1', expectedRevision: 0, events: [event()] })).not.toThrow(); repo.close();
  }));
  it('rejects SQL UPDATE and DELETE on every application table', () => fixture(path => {
    const repo = new SQLiteEventRepository(path); repo.append({ operationId: 'op1', expectedRevision: 0, events: [event()] });
    const db = new DatabaseSync(path);
    expect(() => db.exec('UPDATE events SET id = id')).toThrow();
    expect(() => db.exec('DELETE FROM events')).toThrow();
    expect(() => db.exec('UPDATE operation_receipts SET operation_id = operation_id')).toThrow();
    expect(() => db.exec('DELETE FROM operation_receipts')).toThrow(); db.close(); repo.close();
  }));
  it('serializes two connections competing for one revision', () => fixture(path => {
    const a = new SQLiteEventRepository(path), b = new SQLiteEventRepository(path);
    a.append({ operationId: 'op1', expectedRevision: 0, events: [event()] });
    expect(() => b.append({ operationId: 'op2', expectedRevision: 0, events: [event('e2', { operationId: 'op2' })] })).toThrow(/revision conflict/);
    expect(a.readEvents()).toHaveLength(1); a.close(); b.close();
  }));
  it('assigns a persistent database identity and rejects metadata mutation', () => fixture(path => {
    const repo = new SQLiteEventRepository(path); const first = repo.databaseId; expect(first).toMatch(/^[0-9a-f-]{36}$/); repo.close();
    const reopened = new SQLiteEventRepository(path); expect(reopened.databaseId).toBe(first);
    const db = new DatabaseSync(path);
    expect(() => db.exec("UPDATE metadata SET value='forged' WHERE key='database_id'")).toThrow();
    expect(() => db.exec("DELETE FROM metadata WHERE key='database_id'")).toThrow();
    db.close(); reopened.close();
  }));
  it('adds identity metadata to an existing database without rewriting event rows', () => fixture(path => {
    const legacy=new DatabaseSync(path);legacy.exec("CREATE TABLE events(revision INTEGER PRIMARY KEY,event_id TEXT NOT NULL UNIQUE,operation_id TEXT NOT NULL,payload TEXT NOT NULL); INSERT INTO events VALUES(7,'old-event','old-op','{\"id\":\"old-event\"}'); CREATE TABLE operation_receipts(operation_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,receipt TEXT NOT NULL);");legacy.close();
    const migrated=new SQLiteEventRepository(path);expect(migrated.readEvents()).toEqual([{id:'old-event'}]);expect(migrated.databaseId).toMatch(/^[0-9a-f-]{36}$/);const verify=new DatabaseSync(path);expect((verify.prepare('SELECT payload FROM events WHERE revision=7').get() as any).payload).toBe('{"id":"old-event"}');verify.close();migrated.close();
  }));
  it('rolls back failed identity initialization without disturbing existing data', () => fixture(path => {
    const seed=new DatabaseSync(path);seed.exec("CREATE TABLE events(revision INTEGER PRIMARY KEY,event_id TEXT NOT NULL UNIQUE,operation_id TEXT NOT NULL,payload TEXT NOT NULL,stream TEXT NOT NULL DEFAULT 'card'); CREATE TABLE operation_receipts(operation_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,receipt TEXT NOT NULL,evidence TEXT); CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TRIGGER reject_identity BEFORE INSERT ON metadata BEGIN SELECT RAISE(ABORT,'blocked'); END; INSERT INTO events VALUES(1,'keep','keep','{}','card');");seed.close();
    expect(()=>new SQLiteEventRepository(path)).toThrow(/blocked/);const check=new DatabaseSync(path);expect((check.prepare('SELECT count(*) n FROM metadata').get() as any).n).toBe(0);expect((check.prepare('SELECT event_id FROM events').get() as any).event_id).toBe('keep');check.exec('DROP TRIGGER reject_identity');check.close();
    const recovered=new SQLiteEventRepository(path);expect(recovered.readEvents()[0].id).toBeUndefined();expect(recovered.databaseId).toMatch(/^[0-9a-f-]{36}$/);recovered.close();
  }));
});
