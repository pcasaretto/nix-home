import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createApiServer } from '../dist/server.js';
import { chromium } from 'playwright-core';

const root = process.cwd();
const priorDir = process.env.PRIOR_WEB_DIR;
if (!priorDir) throw Error('PRIOR_WEB_DIR must point to the prior installed app-shell web directory');
const prior = resolve(priorDir), candidate = join(root, 'dist-web');
async function entryAsset(dir) {
  const index = await readFile(join(dir, 'index.html'), 'utf8');
  const asset = index.match(/<script\b[^>]*\bsrc="([^"]+)"/)?.[1];
  assert.ok(asset, `missing production entry script in ${dir}`);
  return asset;
}
const before = await entryAsset(prior), after = await entryAsset(candidate);
assert.notEqual(before, after, 'Supply two real shell builds with different entry bundles');
if (!process.env.CHROMIUM_PATH) throw Error('CHROMIUM_PATH must point to Nix Chromium');
const temp = await mkdtemp(join(tmpdir(), 'budget-upgrade-'));
const token = `qa-${crypto.randomUUID()}`, identity = `upgrade-${crypto.randomUUID()}`;
const api = createApiServer({token, dbPath: join(temp, 'qa.sqlite')});
let browser, web, shellDir = prior;
const mime = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.webmanifest':'application/manifest+json', '.png':'image/png', '.svg':'image/svg+xml', '.ico':'image/x-icon', '.woff2':'font/woff2' };
try {
  api.listen(0, '127.0.0.1'); await once(api, 'listening');
  const apiPort = api.address().port;
  web = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        const upstream = request({ hostname: '127.0.0.1', port: apiPort, path: req.url, method: req.method, headers: req.headers }, response => {
          res.writeHead(response.statusCode, response.headers); response.pipe(res);
        });
        upstream.on('error', error => res.destroy(error));
        req.pipe(upstream); return;
      }
      const pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const file = resolve(shellDir, `.${pathname}`);
      if (!file.startsWith(`${shellDir}${sep}`)) throw Error('invalid shell path');
      const bytes = await readFile(file);
      res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream', 'content-length': bytes.length, 'cache-control': pathname === '/sw.js' ? 'no-cache' : 'public, max-age=0' }); res.end(bytes);
    } catch { res.writeHead(404); res.end('Not found'); }
  });
  web.listen(0, '127.0.0.1'); await once(web, 'listening');
  const origin = `http://127.0.0.1:${web.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox','--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let page = await context.newPage(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await assertShell(page, before);
  await page.getByLabel('Access key').fill(token); await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Local budget identity').fill(identity);
  await page.getByRole('button', { name: 'Authenticate and bootstrap' }).click();
  await page.getByText(/Local workspace enabled after authenticated server identity bootstrap/).waitFor();
  await page.getByRole('button', { name: 'Open advanced transactions' }).click();
  await page.getByLabel('Entry type').selectOption('allocation');
  await page.getByLabel('Amount', { exact: true }).fill('100');
  await page.getByLabel('Category', { exact: true }).fill('offline-upgrade-qa');
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Record entry', exact: true }).click();
  await page.getByText('Saved on this device · Pending', {exact:true}).waitFor();
  assert.equal((await serverPage(token, apiPort)).events.length, 0, 'queued transaction must remain local');
  await context.setOffline(false);
  shellDir = candidate;
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    await registration.update();
    if (!registration.waiting) {
      const worker = registration.installing;
      if (!worker) throw Error('No replacement worker installed');
      await new Promise((resolve, reject) => worker.addEventListener('statechange', () => {
        if (worker.state === 'installed') resolve();
        if (worker.state === 'redundant') reject(Error('Replacement shell installation failed'));
      }));
    }
  });
  await assertShell(page, before);
  await page.close();
  page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await assertShell(page, after);
  await page.getByLabel('Access key').fill(token); await page.getByRole('button', { name: 'Unlock' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Local budget identity').fill(identity);
  await page.getByRole('button', { name: 'Open cached data (device-trust warning)' }).click();
  await page.getByText(/^Pending · Device-trust warning/).waitFor();
  const sync = page.getByRole('button', { name: 'Sync now (token required)' });
  await syncAndWait(sync, page);
  await syncAndWait(sync, page);
  const events = (await serverPage(token, apiPort)).events;
  assert.equal(events.length, 1, 'two sync attempts must append exactly one transaction');
  assert.equal(events.filter(event => event.category === 'offline-upgrade-qa' && event.delta === 10000).length, 1, JSON.stringify(events));
  assert.deepEqual(errors, [], `browser errors: ${errors.join('; ')}`);
  console.log(`PASS prior-shell pending transaction survived app-shell update and synced exactly once; active worker changed; events=${events.length}`);
} finally {
  await browser?.close();
  for (const server of [web, api]) if (server?.listening) await new Promise(resolve => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
async function assertShell(page, expectedEntry) {
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  assert.equal(await page.locator('script[type=module][src]').getAttribute('src'), expectedEntry);
}
async function serverPage(token,port){const response=await fetch(`http://127.0.0.1:${port}/api/unified/sync?after=0`,{headers:{Authorization:`Bearer ${token}`}});assert.equal(response.status,200,`authoritative API read failed: ${response.status}`);return response.json();}
async function syncAndWait(button, page) {
  await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/unified/sync' && new URL(r.url()).searchParams.get('after') === '1' && r.ok()),
    button.click(),
  ]);
  await page.getByText(/^Synced ·/).waitFor();
  await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent.includes('Sync now')).disabled);
}
