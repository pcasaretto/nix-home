// Durable standalone agent-job event store. It records workflow state only; it never executes budget operations.
// @ts-ignore Node 22+ built-in; this project intentionally has no @types/node dependency.
import { DatabaseSync } from 'node:sqlite';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type AgentJobStatus = 'queued' | 'started' | 'needs-input' | 'answered' | 'proposal-ready' | 'approved' | 'completed' | 'failed' | 'canceled';
export interface AgentJobCommand {
  commandId: string;
  expectedRevision: number;
  jobId: string;
  type: AgentJobStatus;
  payload: Record<string, unknown>;
}
export interface AgentJobEvent {
  sequence: number;
  commandId: string;
  jobId: string;
  revision: number;
  type: AgentJobStatus;
  payload: Record<string, Json>;
}
export interface AgentJobState {
  jobId: string;
  revision: number;
  status: AgentJobStatus;
  conversationId: string;
  questionId: string | null;
  answerId: string | null;
  proposalId: string | null;
  sourceLedgerRevision: number;
  approval: { proposalId: string; proposalDigest: string; proposalRevision: number } | null;
}

const transitions: Record<AgentJobStatus, readonly AgentJobStatus[]> = {
  queued: ['started', 'failed', 'canceled'], started: ['needs-input', 'proposal-ready', 'completed', 'failed', 'canceled'],
  'needs-input': ['answered', 'failed', 'canceled'], answered: ['started', 'failed', 'canceled'],
  'proposal-ready': ['approved', 'failed', 'canceled'], approved: ['completed', 'failed', 'canceled'],
  completed: [], failed: [], canceled: [],
};
function canonical(value: unknown, seen = new Set<object>()): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== 'object') throw Error('payload must contain JSON-safe data');
  if (seen.has(value)) throw Error('payload must not be cyclic');
  seen.add(value);
  let result: string;
  if (Array.isArray(value)) result = `[${value.map(item => canonical(item, seen)).join(',')}]`;
  else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw Error('payload must contain plain JSON objects');
    const obj = value as Record<string, unknown>;
    result = `{${Object.keys(obj).sort().map(key => `${JSON.stringify(key)}:${canonical(obj[key], seen)}`).join(',')}}`;
  }
  seen.delete(value); return result;
}
function validateNoCredentials(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (/(?:api.?key|access.?token|provider.?key|authorization|secret)/i.test(key)) throw Error('provider credentials and tokens must not be persisted');
    validateNoCredentials(child);
  }
}
function requiredString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) throw Error(`${name} must be a non-empty identifier`);
}

export class AgentJobStore {
  #db: DatabaseSync;
  #closed = false;
  constructor(path: string) {
    this.#db = new DatabaseSync(path, { timeout: 3000 });
    this.#db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS agent_job_events (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, command_id TEXT NOT NULL UNIQUE, job_id TEXT NOT NULL,
        revision INTEGER NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, fingerprint TEXT NOT NULL,
        UNIQUE(job_id, revision));
      CREATE TABLE IF NOT EXISTS agent_job_commands (
        command_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, sequence INTEGER NOT NULL UNIQUE,
        FOREIGN KEY(sequence) REFERENCES agent_job_events(sequence));
      CREATE TRIGGER IF NOT EXISTS agent_job_events_no_update BEFORE UPDATE ON agent_job_events BEGIN SELECT RAISE(ABORT,'agent job events are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS agent_job_events_no_delete BEFORE DELETE ON agent_job_events BEGIN SELECT RAISE(ABORT,'agent job events are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS agent_job_commands_no_update BEFORE UPDATE ON agent_job_commands BEGIN SELECT RAISE(ABORT,'agent job commands are immutable'); END;
      CREATE TRIGGER IF NOT EXISTS agent_job_commands_no_delete BEFORE DELETE ON agent_job_commands BEGIN SELECT RAISE(ABORT,'agent job commands are immutable'); END;
      CREATE INDEX IF NOT EXISTS agent_job_events_job_sequence ON agent_job_events(job_id, sequence);`);
  }
  append(command: AgentJobCommand): AgentJobEvent {
    this.#assertOpen();
    requiredString(command?.commandId, 'commandId'); requiredString(command?.jobId, 'jobId');
    if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0) throw Error('expectedRevision must be a non-negative safe integer');
    if (!Object.hasOwn(transitions, command.type)) throw Error('unknown job transition');
    if (!command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload)) throw Error('payload must be an object');
    validateNoCredentials(command.payload);
    const payload = JSON.parse(canonical(command.payload)) as Record<string, Json>;
    const fingerprint = canonical({ ...command, payload });
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.#db.prepare('SELECT e.sequence,e.command_id,e.job_id,e.revision,e.type,e.payload,c.fingerprint FROM agent_job_commands c JOIN agent_job_events e USING(sequence) WHERE c.command_id=?').get(command.commandId) as any;
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw Error('command ID reused with different payload');
        this.#db.exec('COMMIT'); return this.#event(prior);
      }
      const events = this.#db.prepare('SELECT sequence,command_id,job_id,revision,type,payload FROM agent_job_events WHERE job_id=? ORDER BY revision').all(command.jobId) as any[];
      const state = this.#reduce(events);
      const revision = state?.revision ?? 0;
      if (command.expectedRevision !== revision) throw Error(`revision conflict: expected ${command.expectedRevision}, actual ${revision}`);
      if (!state && command.type !== 'queued') throw Error('first job event must be queued');
      if (state && !transitions[state.status].includes(command.type)) throw Error(`illegal transition: ${state.status} -> ${command.type}`);
      if (command.type === 'queued') this.#validateQueued(payload);
      if (command.type === 'needs-input') requiredString(payload.questionId, 'questionId');
      if (command.type === 'answered') requiredString(payload.answerId, 'answerId');
      if (command.type === 'proposal-ready') {
        requiredString(payload.proposalId, 'proposalId'); requiredString(payload.proposalDigest, 'proposalDigest');
        if (!Number.isSafeInteger(payload.proposalRevision) || payload.proposalRevision !== state?.sourceLedgerRevision) throw Error('proposal revision must match source ledger revision');
      }
      if (command.type === 'approved') {
        const bound = state?.proposalId === payload.proposalId && state.approval === null &&
          state.sourceLedgerRevision === payload.proposalRevision && typeof payload.proposalDigest === 'string' &&
          this.#proposalBinding(events) === canonical({ proposalId: payload.proposalId, proposalDigest: payload.proposalDigest, proposalRevision: payload.proposalRevision });
        if (!bound) throw Error('approval binding does not match the current proposal digest and revision');
      }
      const insert = this.#db.prepare('INSERT INTO agent_job_events(command_id,job_id,revision,type,payload,fingerprint) VALUES(?,?,?,?,?,?)');
      const result = insert.run(command.commandId, command.jobId, revision + 1, command.type, JSON.stringify(payload), fingerprint);
      const sequence = Number(result.lastInsertRowid);
      this.#db.prepare('INSERT INTO agent_job_commands(command_id,fingerprint,sequence) VALUES(?,?,?)').run(command.commandId, fingerprint, sequence);
      this.#db.exec('COMMIT');
      return { sequence, commandId: command.commandId, jobId: command.jobId, revision: revision + 1, type: command.type, payload };
    } catch (error) { try { this.#db.exec('ROLLBACK'); } catch {} throw error; }
  }
  get(jobId: string): AgentJobState | undefined {
    this.#assertOpen(); requiredString(jobId, 'jobId');
    const events = this.#db.prepare('SELECT sequence,command_id,job_id,revision,type,payload FROM agent_job_events WHERE job_id=? ORDER BY revision').all(jobId) as any[];
    return this.#reduce(events);
  }
  events(jobId: string): readonly AgentJobEvent[] {
    this.#assertOpen(); requiredString(jobId, 'jobId');
    return Object.freeze((this.#db.prepare('SELECT sequence,command_id,job_id,revision,type,payload FROM agent_job_events WHERE job_id=? ORDER BY revision').all(jobId) as any[]).map(row => Object.freeze(this.#event(row))));
  }
  list(): AgentJobState[] {
    this.#assertOpen();
    const rows = this.#db.prepare('SELECT job_id FROM agent_job_events GROUP BY job_id ORDER BY MIN(sequence)').all() as any[];
    return rows.map(row => this.get(row.job_id)!).filter(Boolean);
  }
  command(commandId: string): AgentJobEvent | undefined {
    this.#assertOpen();
    const row = this.#db.prepare('SELECT e.sequence,e.command_id,e.job_id,e.revision,e.type,e.payload FROM agent_job_commands c JOIN agent_job_events e USING(sequence) WHERE c.command_id=?').get(commandId) as any;
    return row ? this.#event(row) : undefined;
  }
  close(): void { if (!this.#closed) { this.#db.close(); this.#closed = true; } }
  #assertOpen(): void { if (this.#closed) throw Error('agent job store is closed'); }
  #event(row: any): AgentJobEvent { return { sequence: Number(row.sequence), commandId: row.command_id, jobId: row.job_id, revision: Number(row.revision), type: row.type, payload: JSON.parse(row.payload) }; }
  #validateQueued(payload: Record<string, Json>): void {
    requiredString(payload.conversationId, 'conversationId'); requiredString(payload.questionId, 'questionId');
    if (payload.answerId !== null || payload.proposalId !== null || !Number.isSafeInteger(payload.sourceLedgerRevision) || Number(payload.sourceLedgerRevision) < 0) throw Error('queued job requires empty answer/proposal references and a source ledger revision');
  }
  #proposalBinding(events: any[]): string {
    const row = [...events].reverse().find(event => event.type === 'proposal-ready');
    if (!row) return '';
    const payload = JSON.parse(row.payload);
    return canonical({ proposalId: payload.proposalId, proposalDigest: payload.proposalDigest, proposalRevision: payload.proposalRevision });
  }
  #reduce(events: any[]): AgentJobState | undefined {
    if (!events.length) return undefined;
    let state: AgentJobState | undefined;
    for (const raw of events) {
      const event = this.#event(raw); const p = event.payload;
      if (!state) {
        if (event.type !== 'queued') throw Error('corrupt job stream: first event is not queued');
        this.#validateQueued(p);
        state = { jobId: event.jobId, revision: event.revision, status: 'queued', conversationId: p.conversationId as string, questionId: p.questionId as string, answerId: null, proposalId: null, sourceLedgerRevision: p.sourceLedgerRevision as number, approval: null };
        continue;
      }
      if (event.revision !== state.revision + 1 || !transitions[state.status].includes(event.type)) throw Error('corrupt job stream: invalid revision or transition');
      if (event.type === 'needs-input') state.questionId = p.questionId as string;
      if (event.type === 'answered') state.answerId = p.answerId as string;
      if (event.type === 'proposal-ready') state.proposalId = p.proposalId as string;
      if (event.type === 'approved') state.approval = { proposalId: p.proposalId as string, proposalDigest: p.proposalDigest as string, proposalRevision: p.proposalRevision as number };
      state.status = event.type; state.revision = event.revision;
    }
    return state;
  }
}
