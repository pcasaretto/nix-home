import test from 'node:test';
import assert from 'node:assert/strict';
const serverModule = await import('../server.js').catch(() => ({}));

test('local static server serves source with correct MIME and rejects non-static requests', async () => {
  assert.equal(typeof serverModule.createAppServer, 'function');
  const server = serverModule.createAppServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const js = await fetch(`${base}/src/protocol.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.match(await js.text(), /buildCommand/);
    assert.equal(js.headers.get('x-content-type-options'), 'nosniff');
    assert.match(js.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal((await fetch(`${base}/package.json`)).status, 404);
    assert.equal((await fetch(`${base}/src/protocol.js`, { method: 'POST' })).status, 405);
    const head = await fetch(`${base}/src/hid.js`, { method: 'HEAD' });
    assert.equal(head.status, 200); assert.equal(await head.text(), '');
    assert.equal((await fetch(`${base}/%2e%2e%2fpackage.json`)).status, 404);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
