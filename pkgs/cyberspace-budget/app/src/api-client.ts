import type { BudgetEvent, Projection } from './domain';
export type EventPage = { events: BudgetEvent[]; cursor: number };
export async function loadEvents(token: string): Promise<EventPage> {
  const response = await fetch('/api/events?after=0', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  if (!response.ok) throw new Error(response.status === 401 ? 'Authentication failed. Check the token.' : `Server unavailable (${response.status}).`);
  return response.json() as Promise<EventPage>;
}
export async function loadProjection(token: string, month: string): Promise<Projection> {
  const response = await fetch(`/api/projection?month=${encodeURIComponent(month)}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  if (!response.ok) throw new Error(response.status === 401 ? 'Authentication failed. Check the token.' : `Server unavailable (${response.status}).`);
  return response.json() as Promise<Projection>;
}
export async function appendEvent(token: string, event: BudgetEvent, expectedRevision: number): Promise<void> {
  const response = await fetch('/api/events', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ operationId: event.operationId, expectedRevision, events: [{ ...event, revision: 0 }] }) });
  if (!response.ok) {
    let message = `Save rejected (${response.status}).`;
    try { const body = await response.json() as { error?: string }; if (body.error) message = body.error; } catch { /* keep status */ }
    if (response.status === 409) throw new Error(`Conflict: ${message} Reload current data before retrying.`);
    if (response.status === 400) throw new Error(`Validation error: ${message}`);
    throw new Error(message);
  }
}
