// @ts-ignore Node 22+ built-in; this project intentionally has no @types/node dependency.
import { DatabaseSync } from 'node:sqlite';
// @ts-ignore Node 22+ built-in.
import { randomUUID } from 'node:crypto';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type InputEvent = Record<string, unknown>;
export interface AppendRequest { operationId: string; expectedRevision: number; events: InputEvent[]; stream?: 'card' | 'cash' | 'unified' | 'category-metadata' | 'account-metadata' }
export interface AppendRequestWithEvidence extends AppendRequest { evidence?: unknown }
export interface OperationReceipt { operationId: string; firstRevision: number; lastRevision: number; eventCount: number }
export interface StoredOperation { receipt: OperationReceipt; evidence: unknown }

function canonical(value: unknown, seen = new Set<object>()): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== 'object') throw new Error('event must contain JSON-safe data');
  if (seen.has(value)) throw new Error('event must not be cyclic');
  seen.add(value);
  let result: string;
  if (Array.isArray(value)) result = `[${value.map(v => canonical(v, seen)).join(',')}]`;
  else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new Error('event must contain plain JSON objects');
    const obj = value as Record<string, unknown>;
    result = `{${Object.keys(obj).sort().map(k => `${JSON.stringify(k)}:${canonical(obj[k], seen)}`).join(',')}}`;
  }
  seen.delete(value); return result;
}
function validateIdentifier(v: unknown, name: string): asserts v is string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${name} must be a non-empty identifier`);
}
function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object') { Object.freeze(v); for (const x of Object.values(v as object)) deepFreeze(x); }
  return v;
}

export class SQLiteEventRepository {
  #db: DatabaseSync;
  #closed = false;
  #databaseId: string;
  constructor(path: string) {
    this.#db = new DatabaseSync(path, { timeout: 3000 });
    this.#db.exec(`PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS events (revision INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, operation_id TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS operation_receipts (operation_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, receipt TEXT NOT NULL, evidence TEXT);
      CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS receipts_no_update BEFORE UPDATE ON operation_receipts BEGIN SELECT RAISE(ABORT, 'receipts are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS receipts_no_delete BEFORE DELETE ON operation_receipts BEGIN SELECT RAISE(ABORT, 'receipts are immutable'); END;`);
    const columns = this.#db.prepare('PRAGMA table_info(events)').all() as { name: string }[];
    if (!columns.some(column => column.name === 'stream')) this.#db.exec("ALTER TABLE events ADD COLUMN stream TEXT NOT NULL DEFAULT 'card'");
    const receiptColumns=this.#db.prepare('PRAGMA table_info(operation_receipts)').all() as {name:string}[];
    if(!receiptColumns.some(column=>column.name==='evidence'))this.#db.exec('ALTER TABLE operation_receipts ADD COLUMN evidence TEXT');
    this.#db.exec('CREATE INDEX IF NOT EXISTS events_stream_revision ON events(stream, revision)');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.exec('CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
      const identity = this.#db.prepare("SELECT value FROM metadata WHERE key='database_id'").get() as {value:string}|undefined;
      if (!identity) this.#db.prepare('INSERT INTO metadata(key,value) VALUES(?,?)').run('database_id', randomUUID());
      this.#db.exec("CREATE TRIGGER IF NOT EXISTS metadata_no_update BEFORE UPDATE ON metadata BEGIN SELECT RAISE(ABORT, 'metadata is immutable'); END; CREATE TRIGGER IF NOT EXISTS metadata_no_delete BEFORE DELETE ON metadata BEGIN SELECT RAISE(ABORT, 'metadata is immutable'); END;");
      this.#databaseId = (this.#db.prepare("SELECT value FROM metadata WHERE key='database_id'").get() as {value:string}).value;
      this.#db.exec('COMMIT');
    } catch (error) { try { this.#db.exec('ROLLBACK'); } catch {} throw error; }
  }
  get databaseId(): string { return this.#databaseId; }
  readUnifiedSync(after: number, span: number, limit: number) {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(span) || span < 1 || !Number.isSafeInteger(limit) || limit < 1) throw new Error('invalid sync cursor');
    const scannedThrough = Math.min(this.revision, after + span);
    const rows = this.#db.prepare('SELECT payload FROM events WHERE stream=? AND revision>? AND revision<=? ORDER BY revision LIMIT ?').all('unified', after, scannedThrough, limit) as {payload:string}[];
    const events = rows.map(row => JSON.parse(row.payload) as Record<string, Json>);
    const reachedLimit = rows.length === limit && Number(events[events.length - 1].revision) < scannedThrough;
    const cursor = reachedLimit ? Number(events[events.length - 1].revision) : scannedThrough;
    return { dbId: this.#databaseId, databaseId: this.#databaseId, events, scannedThrough: cursor, hasMore: cursor < this.revision };
  }
  append(request: AppendRequestWithEvidence): OperationReceipt {
    if (this.#closed) throw new Error('repository is closed');
    validateIdentifier(request?.operationId, 'operationId');
    if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0) throw new Error('expectedRevision must be a non-negative safe integer');
    if (!Array.isArray(request.events) || (request.events.length === 0 && request.evidence === undefined)) throw new Error('events must be a non-empty batch unless immutable evidence is supplied');
    const prepared = request.events.map(raw => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('event must be an object');
      const source = raw as Record<string, unknown>; validateIdentifier(source.id, 'event id');
      if (source.stream !== undefined && source.stream !== (request.stream ?? 'card')) throw new Error('event stream does not match batch stream');
      if (source.operationId !== request.operationId) throw new Error('event operationId must match batch operationId');
      const clone = JSON.parse(canonical({...source, stream: request.stream ?? 'card'})) as Record<string, Json>;
      return clone;
    });
    const ids = new Set<string>();
    for (const e of prepared) { const id = e.id as string; if (ids.has(id)) throw new Error('duplicate event ID'); ids.add(id); }
    const fingerprint = canonical({ expectedRevision: request.expectedRevision, events: prepared, evidence: request.evidence ?? null });
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.#db.prepare('SELECT fingerprint, receipt FROM operation_receipts WHERE operation_id = ?').get(request.operationId) as { fingerprint: string; receipt: string } | undefined;
      if (old) {
        if (old.fingerprint !== fingerprint) throw new Error('operation ID reused with different payload');
        this.#db.exec('COMMIT'); return JSON.parse(old.receipt) as OperationReceipt;
      }
      const row = this.#db.prepare('SELECT COALESCE(MAX(revision), 0) AS revision FROM events').get() as { revision: number };
      if (row.revision !== request.expectedRevision) throw new Error(`revision conflict: expected ${request.expectedRevision}, actual ${row.revision}`);
      const firstRevision = prepared.length ? row.revision + 1 : row.revision, lastRevision = row.revision + prepared.length;
      if (!Number.isSafeInteger(lastRevision)) throw new Error('revision exceeds safe integer range');
      const receipt = { operationId: request.operationId, firstRevision, lastRevision, eventCount: prepared.length };
      const insert = this.#db.prepare('INSERT INTO events(revision,event_id,operation_id,payload,stream) VALUES(?,?,?,?,?)');
      prepared.forEach((e, i) => { e.revision = firstRevision + i; insert.run(firstRevision + i, e.id as string, request.operationId, JSON.stringify(e), request.stream ?? 'card'); });
      this.#db.prepare('INSERT INTO operation_receipts(operation_id,fingerprint,receipt,evidence) VALUES(?,?,?,?)').run(request.operationId, fingerprint, JSON.stringify(receipt), request.evidence === undefined ? null : canonical(request.evidence));
      this.#db.exec('COMMIT'); return receipt;
    } catch (error) { try { this.#db.exec('ROLLBACK'); } catch {} throw error; }
  }
  readOperation(operationId: string): StoredOperation | undefined {
    if (this.#closed) throw new Error('repository is closed');
    const row=this.#db.prepare('SELECT receipt,evidence FROM operation_receipts WHERE operation_id=?').get(operationId) as {receipt:string;evidence:string|null}|undefined;
    return row ? {receipt:JSON.parse(row.receipt) as OperationReceipt,evidence:row.evidence===null?null:JSON.parse(row.evidence)} : undefined;
  }
  findOperationByEvidence(key: string, value: unknown): StoredOperation | undefined {
    if (this.#closed) throw new Error('repository is closed');
    const rows=this.#db.prepare('SELECT receipt,evidence FROM operation_receipts WHERE evidence IS NOT NULL ORDER BY rowid').all() as {receipt:string;evidence:string}[];
    for(const row of rows){const evidence=JSON.parse(row.evidence);if(evidence?.[key]===value)return {receipt:JSON.parse(row.receipt),evidence};}
    return undefined;
  }
  readOperationsWithEvidence(kind: string): StoredOperation[] {
    if (this.#closed) throw new Error('repository is closed');
    const rows=this.#db.prepare('SELECT receipt,evidence FROM operation_receipts WHERE evidence IS NOT NULL ORDER BY rowid').all() as {receipt:string;evidence:string}[];
    return rows.map(row=>({receipt:JSON.parse(row.receipt) as OperationReceipt,evidence:JSON.parse(row.evidence)})).filter(x=>(x.evidence as any)?.kind===kind);
  }
  readEvents(): readonly Readonly<Record<string, Json>>[] {
    if (this.#closed) throw new Error('repository is closed');
    const rows = this.#db.prepare('SELECT payload FROM events ORDER BY revision').all() as { payload: string }[];
    return deepFreeze(rows.map(row => JSON.parse(row.payload) as Record<string, Json>));
  }
  readStream(stream: 'card' | 'cash' | 'unified' | 'category-metadata' | 'account-metadata'): readonly Readonly<Record<string, Json>>[] {
    if (this.#closed) throw new Error('repository is closed');
    const rows = this.#db.prepare('SELECT payload FROM events WHERE stream = ? ORDER BY revision').all(stream) as { payload: string }[];
    return deepFreeze(rows.map(row => JSON.parse(row.payload) as Record<string, Json>));
  }
  get revision(): number {
    const row = this.#db.prepare('SELECT COALESCE(MAX(revision), 0) AS revision FROM events').get() as {revision:number};
    return row.revision;
  }
  close(): void { if (!this.#closed) { this.#db.close(); this.#closed = true; } }
}
