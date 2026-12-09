export type EditPath = '/api/unified/events' | '/api/accounts' | '/api/category-metadata/events';
export type PendingEdit = {
  path: EditPath;
  body: Record<string, any> & { operationId: string; expectedRevision: number };
  state: 'pending' | 'confirmed' | 'blocked';
  endRevision?: number;
  message?: string;
};
export type EditSession = {
  enqueue(path: EditPath, body: PendingEdit['body']): Promise<void>;
  subscribe(fn: (edits: PendingEdit[]) => void): () => void;
  retry(): void;
  discardBlocked(): Promise<void>;
  close(): void;
};

const DB_NAME = 'cyberspace-budget-edit-outbox';
const DB_VERSION = 1;
const EDITS = 'edits';
const STATES = 'states';
const CHANNEL_NAME = 'cyberspace-budget-edit-outbox';
const MAX_MESSAGE = 180;
const MAX_RETRY_MS = 30_000;

type StoredEdit = {
  databaseId: string;
  sequence: number;
  operationId: string;
  path: EditPath;
  bodyJson: string;
  eventCount: number;
  state: 'pending' | 'blocked';
  attempts: number;
  message?: string;
  definiteReject?: boolean;
  status?: number;
};
type StoredState = { databaseId: string; nextSequence: number; serverRevision: number };
type ConfirmedEdit = { sequence: number; edit: PendingEdit };
type Receipt = { operationId: string; firstRevision: number; lastRevision: number; eventCount: number };
type ChannelMessage =
  | { databaseId: string; type: 'changed' }
  | { databaseId: string; type: 'confirmed'; sequence: number; edit: PendingEdit };

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
  });
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try { req = factory.open(DB_NAME, DB_VERSION); }
    catch (error) { reject(error); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(EDITS)) {
        const edits = db.createObjectStore(EDITS, { keyPath: ['databaseId', 'sequence'] });
        edits.createIndex('databaseId', 'databaseId');
      }
      if (!db.objectStoreNames.contains(STATES)) db.createObjectStore(STATES, { keyPath: 'databaseId' });
    };
    req.onerror = () => reject(req.error ?? new Error('Unable to open edit storage.'));
    req.onblocked = () => reject(new Error('Edit storage upgrade is blocked by another connection.'));
    req.onsuccess = () => resolve(req.result);
  });
}

function copyRecord<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function sorted(rows: StoredEdit[]): StoredEdit[] {
  return rows.sort((a, b) => a.sequence - b.sequence);
}

function friendlyMessage(status: number): string {
  if (status === 401) return 'Authentication was rejected (401). Check access, then retry.';
  if (status === 409) return 'The server rejected this revision (409). Refresh and review before retrying.';
  if (status === 412) return 'The server database identity changed (412). This edit was not sent to another database.';
  return `The server rejected this edit (${status}). Review it before retrying or discarding.`;
}

function transientMessage(status?: number): string {
  return status ? `Temporary server error (${status}); retrying the same edit.` : 'Network unavailable; retrying the same edit.';
}

function isDefiniteRejection(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 425 && status !== 429 && status !== 499;
}

function eventCount(path: EditPath, body: Record<string, any>): number {
  if (path === '/api/accounts') return 1;
  if (!Array.isArray(body.events) || body.events.length < 1) throw new Error('An edit must contain at least one event.');
  return body.events.length;
}

function isPath(value: unknown): value is EditPath {
  return value === '/api/unified/events' || value === '/api/accounts' || value === '/api/category-metadata/events';
}

function validateReceipt(value: unknown, record: StoredEdit, body: PendingEdit['body']): Receipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The server returned an invalid receipt.');
  const receipt = value as Partial<Receipt>;
  const firstRevision = body.expectedRevision + 1;
  const lastRevision = firstRevision + record.eventCount - 1;
  if (receipt.operationId !== record.operationId || receipt.firstRevision !== firstRevision || receipt.lastRevision !== lastRevision || receipt.eventCount !== record.eventCount) {
    throw new Error('The server receipt did not match the queued edit.');
  }
  return receipt as Receipt;
}

class DurableEditSession implements EditSession {
  #databaseId: string;
  #token: string;
  #db: IDBDatabase;
  #subscribers = new Set<(edits: PendingEdit[]) => void>();
  #confirmed = new Map<string, ConfirmedEdit>();
  #channel?: BroadcastChannel;
  #retryTimer?: ReturnType<typeof setTimeout>;
  #running?: Promise<void>;
  #rerun = false;
  #closed = false;
  #generation = 0;
  #attemptController?: AbortController;
  #localOverrides = new Map<string, PendingEdit>();
  #onlineHandler = () => { this.#clearRetry(); this.#drain(); };
  #channelHandler = (event: MessageEvent<ChannelMessage>) => { void this.#onChannel(event.data); };

  constructor(databaseId: string, token: string, db: IDBDatabase) {
    this.#databaseId = databaseId;
    this.#token = token;
    this.#db = db;
  }

  async initialize(): Promise<void> {
    await this.#refresh();
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.#channel = new BroadcastChannel(CHANNEL_NAME);
        this.#channel.addEventListener('message', this.#channelHandler);
      } catch { this.#channel = undefined; }
    }
    if (typeof window !== 'undefined') window.addEventListener('online', this.#onlineHandler);
    this.#drain();
  }

  async enqueue(path: EditPath, input: PendingEdit['body']): Promise<void> {
    if (this.#closed) throw new Error('Edit session is closed.');
    if (!isPath(path)) throw new Error('Unsupported edit path.');
    if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.operationId !== 'string' || !input.operationId || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
      throw new Error('An edit requires an operation ID and non-negative server revision.');
    }
    const snapshot = copyRecord(input);
    const count = eventCount(path, snapshot);
    const baseRevision = snapshot.expectedRevision;
    const tx = this.#db.transaction([EDITS, STATES], 'readwrite');
    const done = transactionDone(tx);
    try {
      const store = tx.objectStore(EDITS);
      const stateStore = tx.objectStore(STATES);
      const [rows, oldState] = await Promise.all([
        request(store.index('databaseId').getAll(this.#databaseId)) as Promise<StoredEdit[]>,
        request(stateStore.get(this.#databaseId)) as Promise<StoredState | undefined>,
      ]);
      const queue = sorted(rows);
      const blocked = queue.find(row => row.state === 'blocked');
      if (blocked) throw new Error('A rejected edit must be retried or discarded before queuing more edits.');
      const duplicate = queue.find(row => row.operationId === snapshot.operationId);
      if (duplicate) {
        const queuedBody = JSON.parse(duplicate.bodyJson) as PendingEdit['body'];
        const candidate = { ...snapshot, expectedRevision: queuedBody.expectedRevision };
        if (duplicate.path !== path || duplicate.bodyJson !== JSON.stringify(candidate)) throw new Error('Conflicting reuse of operation ID with a different edit.');
        tx.abort();
        await done.catch(() => {});
        return;
      }
      let cursor = Math.max(baseRevision, oldState?.serverRevision ?? 0);
      for (const row of queue) {
        const previousBody = JSON.parse(row.bodyJson) as PendingEdit['body'];
        cursor = Math.max(cursor, previousBody.expectedRevision) + row.eventCount;
      }
      if (!Number.isSafeInteger(cursor) || cursor + count > Number.MAX_SAFE_INTEGER) throw new Error('Edit revision exceeds the safe integer range.');
      snapshot.expectedRevision = cursor;
      const bodyJson = JSON.stringify(snapshot);
      if (typeof bodyJson !== 'string') throw new Error('Edit could not be serialized.');
      const sequence = oldState?.nextSequence ?? 1;
      const record: StoredEdit = { databaseId: this.#databaseId, sequence, operationId: snapshot.operationId, path, bodyJson, eventCount: count, state: 'pending', attempts: 0 };
      await request(store.add(record));
      await request(stateStore.put({ databaseId: this.#databaseId, nextSequence: sequence + 1, serverRevision: oldState?.serverRevision ?? 0 } satisfies StoredState));
      await done;
      this.#announce({ databaseId: this.#databaseId, type: 'changed' });
      await this.#refresh();
      this.#drain();
    } catch (error) {
      try { tx.abort(); } catch { /* already completed or aborted */ }
      await done.catch(() => {});
      throw error;
    }
  }

  subscribe(fn: (edits: PendingEdit[]) => void): () => void {
    this.#subscribers.add(fn);
    fn(this.#snapshot());
    return () => this.#subscribers.delete(fn);
  }

  retry(): void {
    if (this.#closed) return;
    this.#clearRetry();
    void this.#retryBlocked().then(() => this.#drain()).catch(() => this.#scheduleRetry(1));
  }

  async discardBlocked(): Promise<void> {
    if (this.#closed) throw new Error('Edit session is closed.');
    if (this.#attemptController) throw new Error('An edit request is still in flight; it cannot be discarded safely.');
    const tx = this.#db.transaction([EDITS], 'readwrite');
    const done = transactionDone(tx);
    try {
      const store = tx.objectStore(EDITS);
      const rows = sorted(await request(store.index('databaseId').getAll(this.#databaseId)) as StoredEdit[]);
      if (!rows.length || rows[0].state !== 'blocked' || !rows[0].definiteReject) throw new Error('There is no definitively rejected edit to discard.');
      for (const row of rows) await request(store.delete([this.#databaseId, row.sequence]));
      await done;
      for (const row of rows) this.#localOverrides.delete(row.operationId);
      this.#announce({ databaseId: this.#databaseId, type: 'changed' });
      await this.#refresh();
    } catch (error) {
      try { tx.abort(); } catch { /* already completed or aborted */ }
      await done.catch(() => {});
      throw error;
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#clearRetry();
    this.#attemptController?.abort();
    this.#attemptController = undefined;
    if (typeof window !== 'undefined') window.removeEventListener('online', this.#onlineHandler);
    this.#channel?.removeEventListener('message', this.#channelHandler);
    this.#channel?.close();
    this.#channel = undefined;
    this.#subscribers.clear();
    this.#token = '';
    this.#db.close();
  }

  async #retryBlocked(): Promise<void> {
    const tx = this.#db.transaction([EDITS], 'readwrite');
    const done = transactionDone(tx);
    try {
      const store = tx.objectStore(EDITS);
      const rows = sorted(await request(store.index('databaseId').getAll(this.#databaseId)) as StoredEdit[]);
      const head = rows[0];
      if (head?.state === 'blocked' && head.definiteReject) {
        await request(store.put({ ...head, state: 'pending', message: undefined, definiteReject: undefined, status: undefined } satisfies StoredEdit));
      }
      await done;
      if (head?.state === 'blocked' && head.definiteReject) {
        this.#localOverrides.delete(head.operationId);
        this.#announce({ databaseId: this.#databaseId, type: 'changed' });
        await this.#refresh();
      }
    } catch (error) {
      try { tx.abort(); } catch { /* already completed or aborted */ }
      await done.catch(() => {});
      throw error;
    }
  }

  #drain(): void {
    if (this.#closed) return;
    if (this.#running) { this.#rerun = true; return; }
    this.#running = this.#drainLoop().finally(() => {
      this.#running = undefined;
      const shouldRerun = this.#rerun && !this.#retryTimer && !this.#closed;
      this.#rerun = false;
      if (shouldRerun) this.#drain();
    });
  }

  async #drainLoop(): Promise<void> {
    while (!this.#closed) {
      let head: StoredEdit | undefined;
      try { head = sorted(await this.#readRows())[0]; }
      catch { this.#scheduleRetry(1); return; }
      if (!head || head.state === 'blocked') return;
      let body: PendingEdit['body'];
      try { body = JSON.parse(head.bodyJson) as PendingEdit['body']; }
      catch { await this.#blockCorrupt(head); return; }
      const controller = new AbortController();
      this.#attemptController = controller;
      try {
        const response = await fetch(head.path, {
          method: 'POST',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${this.#token}`,
            'Content-Type': 'application/json',
            'X-Budget-Database': this.#databaseId,
          },
          body: head.bodyJson,
        });
        if (!response.ok) {
          if (isDefiniteRejection(response.status)) {
            const message = friendlyMessage(response.status);
            await this.#markBlocked(head, response.status, message);
            return;
          }
          await this.#markTransient(head, response.status, transientMessage(response.status));
          return;
        }
        if (response.headers.get('X-Budget-Database') !== this.#databaseId) throw new Error('The server database identity did not match the edit session.');
        const receipt = validateReceipt(await response.json(), head, body);
        const endRevision = receipt.lastRevision;
        if (this.#closed) return;
        await this.#acknowledge(head, endRevision);
        const edit: PendingEdit = { path: head.path, body, state: 'confirmed', endRevision };
        this.#confirmed.set(head.operationId, { sequence: head.sequence, edit });
        this.#localOverrides.delete(head.operationId);
        this.#announce({ databaseId: this.#databaseId, type: 'confirmed', sequence: head.sequence, edit: copyRecord(edit) });
        await this.#refresh();
      } catch (error) {
        if (this.#closed) return;
        if (error && typeof error === 'object' && 'status' in error && typeof (error as { status?: unknown }).status === 'number') {
          const status = (error as { status: number }).status;
          if (isDefiniteRejection(status)) {
            await this.#markBlocked(head, status, friendlyMessage(status));
            return;
          }
          await this.#markTransient(head, status, transientMessage(status));
        } else {
          await this.#markTransient(head, undefined, transientMessage());
        }
        return;
      } finally {
        if (this.#attemptController === controller) this.#attemptController = undefined;
      }
    }
  }

  async #readRows(): Promise<StoredEdit[]> {
    const tx = this.#db.transaction(EDITS, 'readonly');
    const done = transactionDone(tx);
    try {
      const rows = await request(tx.objectStore(EDITS).index('databaseId').getAll(this.#databaseId)) as StoredEdit[];
      await done;
      return rows;
    } catch (error) {
      await done.catch(() => {});
      throw error;
    }
  }

  async #markBlocked(head: StoredEdit, status: number, message: string): Promise<void> {
    const blocked: PendingEdit = { path: head.path, body: JSON.parse(head.bodyJson), state: 'blocked', message };
    this.#localOverrides.set(head.operationId, blocked);
    try {
      const tx = this.#db.transaction(EDITS, 'readwrite');
      const done = transactionDone(tx);
      const store = tx.objectStore(EDITS);
      const current = await request(store.get([this.#databaseId, head.sequence])) as StoredEdit | undefined;
      if (current && current.operationId === head.operationId) {
        await request(store.put({ ...current, state: 'blocked', definiteReject: true, status, message } satisfies StoredEdit));
      }
      await done;
    } catch { /* The in-memory block prevents this session from resending if storage is unavailable. */ }
    await this.#refresh();
    this.#announce({ databaseId: this.#databaseId, type: 'changed' });
  }

  async #blockCorrupt(head: StoredEdit): Promise<void> {
    const message = 'Stored edit data is unreadable; it was not sent.';
    this.#localOverrides.set(head.operationId, { path: head.path, body: { operationId: head.operationId, expectedRevision: 0 }, state: 'blocked', message });
    try {
      const tx = this.#db.transaction(EDITS, 'readwrite');
      const done = transactionDone(tx);
      const store = tx.objectStore(EDITS);
      const current = await request(store.get([this.#databaseId, head.sequence])) as StoredEdit | undefined;
      if (current) await request(store.put({ ...current, state: 'blocked', definiteReject: false, message } satisfies StoredEdit));
      await done;
    } catch { /* Keep the visible in-memory warning. */ }
    await this.#refresh();
  }

  async #markTransient(head: StoredEdit, status: number | undefined, message: string): Promise<void> {
    const attempts = head.attempts + 1;
    this.#localOverrides.set(head.operationId, { path: head.path, body: JSON.parse(head.bodyJson), state: 'pending', message });
    try {
      const tx = this.#db.transaction(EDITS, 'readwrite');
      const done = transactionDone(tx);
      const store = tx.objectStore(EDITS);
      const current = await request(store.get([this.#databaseId, head.sequence])) as StoredEdit | undefined;
      if (current && current.operationId === head.operationId) await request(store.put({ ...current, attempts, message, status } satisfies StoredEdit));
      await done;
    } catch { /* Keep the request and retry state in memory if storage cannot record the notice. */ }
    await this.#refresh();
    this.#scheduleRetry(attempts);
  }

  async #acknowledge(head: StoredEdit, endRevision: number): Promise<void> {
    const tx = this.#db.transaction([EDITS, STATES], 'readwrite');
    const done = transactionDone(tx);
    try {
      const edits = tx.objectStore(EDITS);
      const states = tx.objectStore(STATES);
      const current = await request(edits.get([this.#databaseId, head.sequence])) as StoredEdit | undefined;
      const oldState = await request(states.get(this.#databaseId)) as StoredState | undefined;
      if (current && current.operationId === head.operationId) await request(edits.delete([this.#databaseId, head.sequence]));
      await request(states.put({ databaseId: this.#databaseId, nextSequence: oldState?.nextSequence ?? head.sequence + 1, serverRevision: Math.max(oldState?.serverRevision ?? 0, endRevision) } satisfies StoredState));
      await done;
    } catch (error) {
      try { tx.abort(); } catch { /* already completed or aborted */ }
      await done.catch(() => {});
      throw error;
    }
  }

  async #refresh(): Promise<void> {
    if (this.#closed) return;
    const generation = ++this.#generation;
    try {
      const rows = sorted(await this.#readRows());
      if (this.#closed || generation !== this.#generation) return;
      const edits = rows.map(row => {
        const override = this.#localOverrides.get(row.operationId);
        if (override) return copyRecord(override);
        if (!isPath(row.path)) throw new Error('Stored edit path is invalid.');
        const body = JSON.parse(row.bodyJson) as PendingEdit['body'];
        return { path: row.path, body, state: row.state, ...(row.message ? { message: bounded(row.message) } : {}) } satisfies PendingEdit;
      });
      const combined = [
        ...rows.map((row, index) => ({ sequence: row.sequence, edit: edits[index] })),
        ...this.#confirmed.values(),
      ].sort((a, b) => a.sequence - b.sequence).map(row => copyRecord(row.edit));
      this.#publish(combined);
    } catch { /* A failed read never clears the last known durable/pending view. */ }
  }

  #snapshot(): PendingEdit[] {
    return [...this.#currentEdits()].map(edit => copyRecord(edit));
  }

  #currentEdits(): PendingEdit[] {
    const latest = new Map<string, ConfirmedEdit>();
    for (const [operationId, confirmed] of this.#confirmed) latest.set(operationId, confirmed);
    // Subscribers are updated from durable snapshots; this cache holds only acknowledged edits.
    const confirmed = [...latest.values()].sort((a, b) => a.sequence - b.sequence).map(value => value.edit);
    return [...this.#lastDurable, ...confirmed].sort((a, b) => a.sequence - b.sequence).map(value => value.edit);
  }

  #lastDurable: { sequence: number; edit: PendingEdit }[] = [];

  #publish(edits: PendingEdit[]): void {
    const rows = edits.map((edit, index) => ({ sequence: index, edit: copyRecord(edit) }));
    const confirmed = new Map(this.#confirmed);
    this.#lastDurable = rows.filter(row => row.edit.state !== 'confirmed');
    // Preserve sequence-aware output for the next immediate subscribe callback.
    for (const value of confirmed.values()) {
      const at = rows.find(row => row.edit.body.operationId === value.edit.body.operationId);
      if (at) value.sequence = at.sequence;
    }
    const snapshot = this.#snapshot();
    for (const subscriber of this.#subscribers) {
      try { subscriber(copyRecord(snapshot)); } catch { /* Subscriber failures do not stop queue processing. */ }
    }
  }

  async #onChannel(message: ChannelMessage): Promise<void> {
    if (this.#closed || !message || message.databaseId !== this.#databaseId) return;
    if (message.type === 'confirmed' && message.edit?.state === 'confirmed' && typeof message.edit.body?.operationId === 'string' && Number.isSafeInteger(message.edit.endRevision)) {
      this.#confirmed.set(message.edit.body.operationId, { sequence: message.sequence, edit: copyRecord(message.edit) });
    }
    await this.#refresh();
    this.#drain();
  }

  #announce(message: ChannelMessage): void {
    try { this.#channel?.postMessage(message); } catch { /* Broadcast is advisory; IndexedDB is authoritative. */ }
  }

  #scheduleRetry(attempts: number): void {
    if (this.#closed || this.#retryTimer) return;
    const delay = Math.min(1000 * 2 ** Math.min(Math.max(0, attempts - 1), 5), MAX_RETRY_MS);
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      this.#drain();
    }, delay);
    (this.#retryTimer as unknown as { unref?: () => void }).unref?.();
  }

  #clearRetry(): void {
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
  }
}

function bounded(message: string): string {
  return message.replace(/[\r\n\t]+/g, ' ').slice(0, MAX_MESSAGE);
}

export async function openEditSession({ databaseId, token }: { databaseId: string; token: string }): Promise<EditSession> {
  if (typeof databaseId !== 'string' || !databaseId.trim()) throw new Error('A server database ID is required for edits.');
  if (typeof token !== 'string' || !token) throw new Error('An access token is required for edits.');
  const factory = globalThis.indexedDB;
  if (!factory) throw new Error('IndexedDB is unavailable; edits were not queued.');
  const db = await openDatabase(factory);
  const session = new DurableEditSession(databaseId, token, db);
  try {
    await session.initialize();
    return session;
  } catch (error) {
    session.close();
    throw error;
  }
}
