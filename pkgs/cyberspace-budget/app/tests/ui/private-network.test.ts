// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {fireEvent,render,screen} from '@testing-library/svelte';
import App from '../../src/App.svelte';

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

const projection = { bankBalances: {}, totalBankCash: 0, envelopes: {}, cardReserves: {}, liabilities: {}, cardCredits: {}, totalBudgetAssets: 0, readyToAssign: 0, incomeTotal: 0, expenseTotal: 0, uncategorized: [], sourceEventIds: [] };
function networkApi(fetchImpl: ReturnType<typeof vi.fn> = vi.fn()) {
  vi.stubGlobal('fetch', fetchImpl);
  return fetchImpl;
}

describe('private-network bootstrap UI', () => {
  it('auto-opens without asking for a browser token and reports the active mode', async () => {
    networkApi(vi.fn().mockImplementation((url: string) => {
      if (url === '/api/ui-bootstrap') return Promise.resolve(new Response(JSON.stringify({ mode: 'network' }), { status: 200 }));
      if (url === '/api/unified/events?after=0') return Promise.resolve(new Response(JSON.stringify({ events: [], cursor: 0 }), { status: 200 }));
      if (url === '/api/unified/projection') return Promise.resolve(new Response(JSON.stringify(projection), { status: 200 }));
      if (url === '/api/accounts') return Promise.resolve(new Response(JSON.stringify({ revision: 0, accounts: [] }), { status: 200 }));
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    }));
    render(App);
    expect(await screen.findByRole('navigation', { name: 'Main navigation' })).toBeTruthy();
    expect(screen.queryByLabelText('Access key')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await screen.findByText(/approved private network can view and edit this budget/i)).toBeTruthy();
  });

  it('keeps the key hidden while bootstrap is pending and retry performs a new bootstrap', async () => {
    let resolveFirst!: (response: Response) => void;
    let bootstrapCalls = 0;
    const fetch = networkApi(vi.fn((url: string) => {
      if (url !== '/api/ui-bootstrap') return Promise.resolve(new Response('{}', { status: 200 }));
      if (bootstrapCalls++ > 0) return Promise.resolve(new Response(JSON.stringify({ mode: 'token' }), { status: 200 }));
      return new Promise<Response>(resolve => { resolveFirst = resolve; });
    }));
    render(App);
    expect(screen.getByRole('heading', { name: /opening your budget/i })).toBeTruthy();
    expect(screen.queryByLabelText('Access key')).toBeNull();
    resolveFirst(new Response(JSON.stringify({ mode: 'invalid' }), { status: 200 }));
    expect(await screen.findByText(/Connection mode unavailable/i)).toBeTruthy();
    expect(await screen.findByLabelText('Access key')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Retry connection' }));
    expect(screen.getByRole('heading', { name: /opening your budget/i })).toBeTruthy();
    expect(screen.queryByLabelText('Access key')).toBeNull();
    await vi.waitFor(() => expect(fetch.mock.calls.filter(call => call[0] === '/api/ui-bootstrap')).toHaveLength(2));
    expect(await screen.findByLabelText('Access key')).toBeTruthy();
    expect(screen.queryByText(/Connection mode unavailable/i)).toBeNull();
  });
});
