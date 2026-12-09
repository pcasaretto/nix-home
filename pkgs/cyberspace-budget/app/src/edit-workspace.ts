import {openEditSession, type EditSession, type PendingEdit} from './edit-outbox';

/** A component can subscribe before authentication; a save can never bypass the outbox. */
export function createEditWorkspace() {
  let active: EditSession | undefined, opening: Promise<void> | undefined;
  let database: string | null = null, credential = '', generation = 0;
  let snapshot: PendingEdit[] = [], reason = 'Connect to your budget before saving edits.';
  const listeners = new Set<(entries: PendingEdit[]) => void>();
  function publish(entries: PendingEdit[]) {
    snapshot = entries;
    for (const listener of listeners) listener(entries);
  }
  function close() {
    ++generation;
    active?.close(); active = undefined; opening = undefined;
    database = null; credential = ''; publish([]);
  }
  function ready(): EditSession { if (!active) throw Error(reason); return active; }
  async function bind(databaseId: string | null, token: string) {
    if (databaseId && database === databaseId && credential === token && (active || opening)) return opening;
    close();
    reason = 'Cannot verify this budget’s identity. Refresh before saving edits.';
    if (!databaseId) return;
    database = databaseId; credential = token; const epoch = generation;
    opening = openEditSession({databaseId, token}).then(session => {
      if (epoch !== generation) { session.close(); return; }
      active = session; session.subscribe(entries => { if (epoch === generation) publish(entries); });
    }).catch(() => { if (epoch === generation) reason = 'This browser could not open local storage. Allow storage and refresh before saving edits.'; })
      .finally(() => { if (epoch === generation) opening = undefined; });
    return opening;
  }
  const session: EditSession = {
    enqueue: async (path,body) => ready().enqueue(path,body),
    subscribe(listener) { listeners.add(listener); listener(snapshot); return () => { listeners.delete(listener); }; },
    retry() { ready().retry(); },
    discardBlocked: async () => ready().discardBlocked(),
    close
  };
  return {bind,session};
}
