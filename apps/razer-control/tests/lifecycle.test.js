import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionRetirer } from '../src/lifecycle.js';

test('session retirement keeps reconnect blocked until asynchronous close finishes', async () => {
  let resolveClose;
  const events = [];
  const session = { disconnect: () => new Promise(resolve => { resolveClose = resolve; }) };
  let current = session;
  let busy = false;
  const retire = createSessionRetirer({
    getSession: () => current,
    clearSession: () => { current = null; },
    invalidate: () => events.push('invalidate'),
    setBusy: value => { busy = value; events.push(`busy:${value}`); },
    refresh: () => events.push(`refresh:${busy}`),
  });

  const first = retire();
  assert.equal(current, null);
  assert.equal(busy, true);
  assert.equal(events.join(','), 'invalidate,busy:true,refresh:true');
  assert.equal(retire(), first);
  resolveClose();
  await first;
  assert.equal(busy, false);
  assert.equal(events.at(-1), 'refresh:false');
});
