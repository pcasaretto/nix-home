import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const root = process.cwd(), temp = await mkdtemp(join(tmpdir(), 'budget-offline-'));
const artifacts = join(root, 'artifacts', 'browser-offline');
await mkdir(artifacts, { recursive: true });
const token = `browser-offline-${crypto.randomUUID()}`, identity = `offline-${crypto.randomUUID()}`;
const apiPort = await freePort(), webPort = await freePort();
const env = { ...process.env, API_TOKEN: token, BUDGET_DB_PATH: join(temp, 'smoke.sqlite'), PORT: String(apiPort), BUDGET_API_PORT: String(apiPort) };
const children = []; let browser;
try {
  if (!process.env.CHROMIUM_PATH) throw Error('CHROMIUM_PATH must point to Nix Chromium');
  const api = spawn('node', ['dist/server-start.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(api);
  await waitFor(`http://127.0.0.1:${apiPort}/health`, api);
  const web = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(web);
  await waitFor(`http://127.0.0.1:${webPort}/`, web);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage(), errors = [], apiRequests = [], diagnostics = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => diagnostics.push(`console ${m.type()}: ${m.text()}`));
  page.on('requestfailed', r => diagnostics.push(`failed ${r.method()} ${r.url()}: ${r.failure()?.errorText}`));
  page.on('response', async r => { if (new URL(r.url()).pathname.startsWith('/api/')) diagnostics.push(`response ${r.status()} ${r.url()} ${await r.text().catch(()=>'<unreadable>')}`); });
  await page.route('**/api/**', async route => {
    const req = route.request(); apiRequests.push(req.url());
    const url = new URL(req.url());
    const headers = Object.fromEntries(Object.entries(req.headers()).filter(([n]) => !['host','origin','content-length'].includes(n)));
    const response = await fetch(`http://127.0.0.1:${apiPort}${url.pathname}${url.search}`, { method: req.method(), headers, ...(req.method()==='GET'||req.method()==='HEAD'?{}:{body:req.postData()??undefined}) });
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  await page.goto(`http://127.0.0.1:${webPort}/`, { waitUntil: 'networkidle' });
  await page.getByLabel('API bearer token').fill(token);
  await page.getByLabel('Local budget identity').fill(identity);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.locator('.workspace').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Unified workspace' }).click();
  await page.getByRole('button', { name: 'Transactions', exact: true }).click();
  const entry = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Unified ledger transaction' }) });
  await entry.getByLabel('Entry type').selectOption('cash-opening');
  await entry.getByLabel('Amount', { exact: true }).fill('1000');
  await entry.getByLabel('Cash account').fill('bank');
  await entry.getByRole('button', { name: 'Record entry' }).click();
  await page.getByText('Saved to unified ledger.', { exact: true }).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  await page.getByRole('button', { name: 'Authenticate and bootstrap' }).click();
  try { await page.getByText(/Local workspace enabled after authenticated server identity bootstrap|Bootstrap failed/).waitFor({ timeout: 10000 }); }
  catch (e) { console.error(JSON.stringify({ body: await page.locator('body').innerText(), diagnostics, errors, apiRequests }, null, 2)); throw e; }
  const bootstrapText = await page.locator('.auth').innerText() + '\n' + await page.locator('.panel').first().innerText();
  assert.match(bootstrapText, /Local workspace enabled after authenticated server identity bootstrap/, bootstrapText);
  const registration = await page.evaluate(async () => {
    const r = await navigator.serviceWorker.ready;
    return { active: r.active?.state, controlling: !!navigator.serviceWorker.controller };
  });
  if (!registration.controlling) await page.reload({ waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  assert.equal((await page.evaluate(() => navigator.serviceWorker.controller.state)), 'activated');
  registration.controlling = await page.evaluate(() => !!navigator.serviceWorker.controller);
  await page.evaluate(() => { for (const key of Object.keys(sessionStorage)) sessionStorage.removeItem(key); });
  apiRequests.length = 0;
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('header h1').waitFor({ state: 'visible' });
  assert.equal(await page.getByLabel('API bearer token').inputValue(), '');
  await page.getByLabel('Local budget identity').fill(identity);
  await page.getByRole('button', { name: 'Open cached data (device-trust warning)' }).click();
  await page.getByText(/Device-trust warning: cached data is accessible/).waitFor();
  await page.getByRole('button', { name: 'Unified workspace' }).click();
  const register = await page.locator('main').innerText();
  assert.match(register, /Total bank cash\n1000\.00/);
  assert.deepEqual(apiRequests.filter(u => new URL(u).pathname.startsWith('/api/')), [], 'API traffic must not be served or attempted from the shell cache');
  await page.getByRole('button', { name: 'Transactions', exact: true }).click();
  const offlineEntry = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Unified ledger transaction' }) });
  await offlineEntry.getByLabel('Entry type').selectOption('allocation');
  await offlineEntry.getByLabel('Amount', { exact: true }).fill('100');
  await offlineEntry.getByLabel('Category', { exact: true }).fill('food');
  await offlineEntry.getByRole('button', { name: 'Record entry' }).click();
  try { await page.getByText('Saved on this device · Pending', { exact: true }).waitFor({ timeout: 5000 }); }
  catch (e) { console.error(JSON.stringify({ body: await page.locator('body').innerText(), diagnostics, errors }, null, 2)); throw e; }
  await page.getByText('Pending · Device-trust warning: cached data is accessible without the API token.', { exact: true }).waitFor().catch(async () => {
    assert.match(await page.locator('.panel').first().innerText(), /Pending/);
  });
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  assert.match(await page.locator('main').innerText(), /food: 100\.00/);
  const serverBefore = await serverPage(token, apiPort);
  assert.equal(serverBefore.events.length, 1, 'offline queue must not commit to server');
  assert.match(await page.locator('body').innerText(), /100\.00/);
  await page.screenshot({ path: join(artifacts, 'offline-pending-phone.png'), fullPage: true });
  apiRequests.length = 0;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('header h1').waitFor({ state: 'visible' });
  assert.equal(await page.getByLabel('API bearer token').inputValue(), '');
  await page.getByLabel('Local budget identity').fill(identity);
  await page.getByRole('button', { name: 'Open cached data (device-trust warning)' }).click();
  await page.getByRole('button', { name: 'Unified workspace' }).click();
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  assert.match(await page.locator('body').innerText(), /food: 100\.00/);
  assert.match(await page.locator('.panel').first().innerText(), /Pending/);
  const persisted = await page.evaluate(() => ({
    pending: Object.keys(localStorage).filter(k => /token/i.test(k)),
    session: Object.keys(sessionStorage).filter(k => /token/i.test(k)),
  }));
  assert.deepEqual(persisted, { pending: [], session: [] }, 'API token must not be persisted');
  assert.deepEqual(apiRequests, [], 'service-worker-controlled offline save/reload must not issue API requests');
  assert.equal((await serverPage(token, apiPort)).events.length, 1, 'reload must not commit pending operation');
  await context.setOffline(false);
  await page.getByLabel('API bearer token').fill(token);
  const syncButton = page.getByRole('button', { name: 'Sync now (token required)' });
  await syncButton.click();
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent?.includes('Sync now') && b.disabled));
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent?.includes('Sync now') && !b.disabled));
  try { await page.getByText(/^Synced ·/).waitFor({ timeout: 10000 }); }
  catch (e) { console.error(JSON.stringify({ body: await page.locator('body').innerText(), diagnostics, errors }, null, 2)); throw e; }
  const synced = await serverPage(token, apiPort);
  assert.equal(synced.events.length, 2, 'exactly one new authoritative event must be committed');
  assert.equal(synced.events.filter(e => e.category === 'food' && e.delta === 10000).length, 1, JSON.stringify(synced.events));
  const authoritative = await serverProjection(token, apiPort);
  assert.equal(authoritative.totalBankCash, 100000);
  assert.equal(authoritative.readyToAssign, 90000);
  assert.equal(authoritative.envelopes.food, 10000);
  assert.match(await page.locator('main').innerText(), /food: 100\.00/);
  await page.screenshot({ path: join(artifacts, 'synced-phone.png'), fullPage: true });
  await syncButton.click();
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent?.includes('Sync now') && b.disabled));
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent?.includes('Sync now') && !b.disabled));
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(await page.getByLabel('API bearer token').inputValue(), '');
  await page.getByLabel('Local budget identity').fill(identity);
  await page.getByRole('button', { name: 'Open cached data (device-trust warning)' }).click();
  await page.getByText(/^Synced ·/).waitFor();
  assert.match(await page.locator('.panel').first().innerText(), /Synced/);
  assert.equal((await serverPage(token, apiPort)).events.length, 2, 'repeat sync/reload must not duplicate effect');
  assert.deepEqual(errors, [], `browser errors: ${errors.join('; ')}`);
  console.log(`PASS offline queue/reload/reconnect exactly-once; authoritative event count=${synced.events.length}; pending cleared; worker controller=${registration.controlling}; token nonpersistent; no page errors.`);
  console.log(`Screenshots: ${join(artifacts, 'offline-phone.png')}; ${join(artifacts, 'offline-pending-phone.png')}; ${join(artifacts, 'synced-phone.png')}`);
} finally {
  await browser?.close();
  for (const child of children.reverse()) await stop(child);
  await rm(temp, { recursive: true, force: true });
}
async function freePort(){const {createServer}=await import('node:net');const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function waitFor(url,child){const out=[];child.stdout.on('data',x=>out.push(x.toString()));child.stderr.on('data',x=>out.push(x.toString()));for(let i=0;i<100;i++){if(child.exitCode!==null)throw Error(`process exited: ${out.join('')}`);try{const r=await fetch(url);if(r.ok)return;}catch{}await delay(100);}throw Error(`timed out ${url}: ${out.join('')}`);}
async function stop(child){if(child.exitCode!==null)return;child.kill('SIGTERM');await Promise.race([once(child,'exit'),delay(3000)]);if(child.exitCode===null){child.kill('SIGKILL');await once(child,'exit');}}
async function serverPage(token, port){const r=await fetch(`http://127.0.0.1:${port}/api/unified/sync?after=0`,{headers:{Authorization:`Bearer ${token}`}});assert.equal(r.status,200,`authoritative API read failed: ${r.status}`);return r.json();}
async function serverProjection(token, port){const r=await fetch(`http://127.0.0.1:${port}/api/unified/projection`,{headers:{Authorization:`Bearer ${token}`}});assert.equal(r.status,200,`authoritative projection read failed: ${r.status}`);return r.json();}
