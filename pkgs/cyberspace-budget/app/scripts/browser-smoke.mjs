import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const root = process.cwd();
const temp = await mkdtemp(join(tmpdir(), 'budget-browser-smoke-'));
const artifacts = join(root, 'artifacts', 'browser-smoke');
await mkdir(artifacts, { recursive: true });
const token = `browser-smoke-${crypto.randomUUID()}`;
const apiPort = await freePort();
const webPort = await freePort();
const env = { ...process.env, API_TOKEN: token, BUDGET_DB_PATH: join(temp, 'smoke.sqlite'), PORT: String(apiPort), BUDGET_API_PORT: String(apiPort) };
let api, web, browser;
const children = [];
try {
  if (!process.env.CHROMIUM_PATH) throw new Error('CHROMIUM_PATH must point to the Nix Chromium executable');
  api = spawn('node', ['dist/server-start.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(api);
  await waitFor(`http://127.0.0.1:${apiPort}/health`, api);
  web = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(web);
  await waitFor(`http://127.0.0.1:${webPort}/`, web);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  await page.route('**/api/**', async route => {
    const request = route.request();
    const headers = Object.fromEntries(Object.entries(request.headers()).filter(([name]) => !['host', 'origin', 'content-length'].includes(name)));
    const response = await fetch(`http://127.0.0.1:${apiPort}${new URL(request.url()).pathname}${new URL(request.url()).search}`, {
      method: request.method(), headers,
      ...(request.method() === 'GET' || request.method() === 'HEAD' ? {} : { body: request.postData() ?? undefined }),
    });
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  await page.goto(`http://127.0.0.1:${webPort}/`, { waitUntil: 'networkidle' });
  await assertVisible(page, 'API bearer token');
  await page.getByLabel('API bearer token').fill(token);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.locator('.workspace').waitFor({ state: 'visible', timeout: 10000 });
  console.log(`Workspace controls: ${JSON.stringify(await page.locator('.workspace').innerText())}`);
  await page.getByRole('button', { name: 'Unified workspace' }).click();
  await page.locator('main').waitFor({ state: 'visible', timeout: 10000 });
  const emptyRegister = await page.locator('main').innerText();
  console.log(`Unified empty register: ${JSON.stringify(emptyRegister)}`);
  assert.match(emptyRegister, /Total bank cash\n0\.00/);
  assert.match(emptyRegister, /Ready to Assign\n0\.00/);
  assert.match(emptyRegister, /No envelope balances\./);
  assert.match(emptyRegister, /No card reserves or liabilities\./);
  assert.match(emptyRegister, /0 open/);
  await page.getByRole('button', { name: 'Transactions', exact: true }).click();
  const entry = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Unified ledger transaction' }) });
  async function submitEntry(type, fields) {
    await entry.getByLabel('Entry type').selectOption(type);
    for (const [label, value] of Object.entries(fields)) await entry.getByLabel(label, { exact: true }).fill(value);
    await entry.getByRole('button', { name: 'Record entry' }).click();
    const alert = page.getByRole('alert');
    if (await alert.count()) throw new Error(`Entry ${type} rejected: ${await alert.first().innerText()}`);
  }
  await submitEntry('cash-opening', { Amount: '1000', 'Cash account': 'bank' });
  await submitEntry('allocation', { Amount: '300', Category: 'food' });
  await submitEntry('card-purchase', { Amount: '100', 'Cash account': 'card', Category: 'food' });
  await submitEntry('card-payment', { Amount: '100', 'Cash account': 'card', 'Source bank account': 'bank' });
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  const budget = await page.locator('main').innerText();
  console.log(`Funded register: ${JSON.stringify(budget)}`);
  assert.match(budget, /Total bank cash\n900\.00/);
  assert.match(budget, /food: 200\.00/);
  assert.match(budget, /Ready to Assign\n700\.00/);
  assert.match(budget, /card reserve: 0\.00 · liability: 0\.00/);
  await page.getByRole('button', { name: 'Transactions', exact: true }).click();
  await page.getByRole('button', { name: 'Reports', exact: true }).click();
  const report = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Deterministic report' }) });
  await report.getByLabel('Report start date').fill(new Date().toISOString().slice(0, 10));
  await report.getByLabel('Report end date').fill(new Date().toISOString().slice(0, 10));
  await report.getByRole('button', { name: 'Run report' }).click();
  await report.getByText(/Source revision/).waitFor({ state: 'visible', timeout: 10000 });
  const reportText = await report.innerText();
  console.log(`Funded report: ${JSON.stringify(reportText)}`);
  assert.match(reportText, /expense 100\.00/);
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  await page.screenshot({ path: join(artifacts, 'funded-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(artifacts, 'funded-phone.png'), fullPage: true });
  assert.deepEqual(errors, [], `browser console/runtime errors: ${errors.join('; ')}`);
  console.log('PASS: real Chromium login, funded ledger and expense report assertions, desktop/mobile screenshots, zero uncaught page errors.');
  console.log(`Screenshots: ${join(artifacts, 'funded-desktop.png')}; ${join(artifacts, 'funded-phone.png')}`);
} finally {
  await browser?.close();
  for (const child of children.reverse()) await stop(child);
  await rm(temp, { recursive: true, force: true });
}

async function freePort() {
  const { createServer } = await import('node:net');
  const server = createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
async function waitFor(url, child) {
  const output = [];
  child.stdout.on('data', chunk => output.push(chunk.toString())); child.stderr.on('data', chunk => output.push(chunk.toString()));
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`process exited while starting: ${output.join('')}`);
    try { const response = await fetch(url); if (response.ok) return; } catch {}
    await delay(100);
  }
  throw new Error(`timed out waiting for ${url}: ${output.join('')}`);
}
async function stop(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit'), delay(3000)]);
  if (child.exitCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
}
async function assertVisible(page, name) { await page.getByText(name, { exact: true }).first().waitFor({ state: 'visible', timeout: 10000 }); }
