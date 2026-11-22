import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const root = process.cwd();
const scratch = process.env.TMPDIR ?? '/var/lib/hermes/.hermes/cache/scratch';
const temp = await mkdtemp(join(scratch, 'accounts-design-'));
const artifacts = join(root, 'artifacts', 'accounts-design-qa-synthetic');
await mkdir(artifacts, { recursive: true });
const apiPort = await freePort();
const webPort = await freePort();
const env = { ...process.env, API_TOKEN: `qa-synthetic-${crypto.randomUUID()}`, BUDGET_DB_PATH: join(temp, 'accounts.sqlite'), PORT: String(apiPort), BUDGET_API_PORT: String(apiPort), BUDGET_KEYLESS_PREVIEW: 'true' };
let api, caddy, browser;
const children = [];
const browserErrors = [];
let dropped = false;
try {
  if (!process.env.CHROMIUM_PATH || !process.env.CADDY_PATH) throw new Error('Set CHROMIUM_PATH and CADDY_PATH to Nix-provided executables.');
  const caddyfile = join(temp, 'Caddyfile');
  await writeFile(caddyfile, `{
  admin off
  auto_https off
}
http://127.0.0.1:${webPort} {
  bind 127.0.0.1
  root * ${join(root, 'dist-web')}
  @api path /api/* /health*
  @favicon path /favicon.ico
  respond @favicon 204
  reverse_proxy @api 127.0.0.1:${apiPort} {
    header_up Authorization "Bearer {$API_TOKEN}"
  }
  file_server
}
`);
  api = spawn('node', ['dist/server-start.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(api);
  await waitFor(`http://127.0.0.1:${apiPort}/health`, api);
  caddy = spawn(process.env.CADDY_PATH, ['run', '--config', caddyfile, '--adapter', 'caddyfile'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(caddy);
  await waitFor(`http://127.0.0.1:${webPort}/`, caddy);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => browserErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !(dropped && message.text().includes('504 (Gateway Timeout)'))) browserErrors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${webPort}/`, { waitUntil: 'domcontentloaded', timeout: 15000 });
  try { await page.getByRole('button', { name: 'Accounts', exact: true }).waitFor({ state: 'visible', timeout: 15000 }); } catch (error) { console.error(JSON.stringify({ body: await page.locator('body').innerText(), errors: browserErrors, url: page.url() })); throw error; }
  await page.getByRole('button', { name: 'Accounts', exact: true }).click();
  await page.getByRole('heading', { name: 'Accounts', exact: true }).waitFor();
  await assertNoOverflow(page, 'desktop overview');
  await page.screenshot({ path: join(artifacts, 'accounts-overview-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoOverflow(page, 'phone overview');
  await page.screenshot({ path: join(artifacts, 'accounts-overview-phone.png'), fullPage: true });

  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  await page.getByRole('heading', { name: 'Add account' }).waitFor();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: join(artifacts, 'account-create-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoOverflow(page, 'phone create');
  await page.screenshot({ path: join(artifacts, 'account-create-phone.png'), fullPage: true });

  await page.getByLabel('Account name').fill('QA zero checking');
  await page.getByLabel('Opening balance').fill('1,2');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('alert').filter({ hasText: 'digits' }).waitFor();
  await assertNoOverflow(page, 'phone validation');
  await page.screenshot({ path: join(artifacts, 'account-validation-phone.png'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: join(artifacts, 'account-validation-desktop.png'), fullPage: true });
  await page.getByLabel('Opening balance').fill('0.00');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('heading', { name: 'QA zero checking' }).waitFor();
  await assertNoOverflow(page, 'desktop detail zero');
  await page.screenshot({ path: join(artifacts, 'account-detail-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoOverflow(page, 'phone detail zero');
  await page.screenshot({ path: join(artifacts, 'account-detail-phone.png'), fullPage: true });
  assert.match(await page.locator('.account-balance').innerText(), /0\.00/);

  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  await page.getByLabel('Account name').fill('QA reserve savings');
  await page.getByLabel('Account type').selectOption('savings');
  await page.getByLabel('Opening balance').fill('1234.56');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('heading', { name: 'QA reserve savings' }).waitFor();
  assert.match(await page.locator('.account-balance').innerText(), /1234\.56/);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Accounts', exact: true }).click();
  await page.getByRole('button', { name: /QA zero checking.*0\.00/ }).waitFor();
  await page.getByRole('button', { name: /QA reserve savings.*1234\.56/ }).waitFor();

  await page.route('**/api/accounts', async route => {
    if (route.request().method() === 'POST' && !dropped) {
      dropped = true;
      await route.fetch();
      await route.fulfill({ status: 504, contentType: 'application/json', body: JSON.stringify({ error: 'QA simulated uncertain response' }) });
      return;
    }
    await route.continue();
  });
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  await page.getByLabel('Account name').fill('QA uncertain retry');
  await page.getByLabel('Opening balance').fill('7.89');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Retry same request' }).waitFor();
  await page.getByRole('button', { name: 'Retry same request' }).click();
  await page.getByRole('heading', { name: 'QA uncertain retry' }).waitFor();
  await page.unroute('**/api/accounts');
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Accounts', exact: true }).click();
  await page.getByRole('button', { name: /QA uncertain retry.*7\.89/ }).waitFor();
  const rows = await page.locator('.account-list:not(.closed-list) .account-row').count();
  assert.equal(rows, 3, 'uncertain retry must not create a duplicate account');
  await assertNoOverflow(page, 'populated desktop overview');
  await page.screenshot({ path: join(artifacts, 'accounts-populated-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoOverflow(page, 'populated phone overview');
  await page.screenshot({ path: join(artifacts, 'accounts-populated-phone.png'), fullPage: true });
  assert.deepEqual(browserErrors, [], `browser errors: ${browserErrors.join(' | ')}`);
  console.log('PASS: real Caddy + temporary SQLite + Nix Chromium; keyless zero/nonzero create, reload, decimal validation, and same-request retry without duplicate.');
  console.log(`Screenshots: ${artifacts}`);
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
  for (let i = 0; i < 120; i++) {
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
async function assertNoOverflow(page, name) {
  const sizes = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  assert.ok(sizes.scroll <= sizes.width, `${name} overflows horizontally: ${JSON.stringify(sizes)}`);
}
