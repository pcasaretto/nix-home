import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const root = process.cwd(), temp = await mkdtemp(join(process.env.TMPDIR??tmpdir(), 'budget-bank-'));
const artifacts = join(root, 'artifacts', 'bank-browser-acceptance');
await mkdir(artifacts, { recursive: true });
const token = `bank-browser-${crypto.randomUUID()}`;
const apiPort = await freePort(), webPort = await freePort();
const env = { ...process.env, API_TOKEN: token, BUDGET_DB_PATH: join(temp, 'bank.sqlite'), PORT: String(apiPort), BUDGET_API_PORT: String(apiPort) };
const children = []; let browser; const errors = [], traffic = [];
try {
  if (!process.env.CHROMIUM_PATH) throw Error('CHROMIUM_PATH must point to the Nix Chromium executable');
  const api = spawn('node', ['dist/server-start.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(api);
  await waitFor(`http://127.0.0.1:${apiPort}/health`, api);
  const web = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(web);
  await waitFor(`http://127.0.0.1:${webPort}/`, web);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('**/api/**', async route => {
    const req = route.request(), url = new URL(req.url());
    traffic.push({ method: req.method(), path: url.pathname, post: req.postData() });
    const headers = Object.fromEntries(Object.entries(req.headers()).filter(([n]) => !['host','origin','content-length'].includes(n)));
    const response = await fetch(`http://127.0.0.1:${apiPort}${url.pathname}${url.search}`, { method: req.method(), headers, ...(req.method()==='GET'||req.method()==='HEAD'?{}:{body:req.postData()??undefined}) });
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  await page.goto(`http://127.0.0.1:${webPort}/`, { waitUntil: 'networkidle' });
  const screenshot=async name=>{await page.evaluate(()=>window.scrollTo(0,0));await page.waitForTimeout(80);await assertNoHorizontalScroll(page);await page.screenshot({path:join(artifacts,name),fullPage:false});};
  await screenshot('locked-desktop.png');
  await page.setViewportSize({width:390,height:844});await screenshot('locked-phone.png');
  await page.setViewportSize({width:1440,height:1000});
  await page.getByLabel('Access key').fill(token);await page.getByRole('button',{name:'Unlock'}).click();
  await page.getByRole('button',{name:'Add bank account'}).waitFor({state:'visible'});
  await screenshot('welcome-desktop.png');await page.setViewportSize({width:390,height:844});await screenshot('welcome-phone.png');await page.setViewportSize({width:1440,height:1000});
  await page.getByRole('button',{name:'Add bank account'}).click();
  await page.locator('header h1').waitFor();
  await page.locator('.section-title').getByRole('button',{name:'Add bank account'}).click();
  await screenshot('add-account-desktop.png');await page.setViewportSize({width:390,height:844});await screenshot('add-account-phone.png');await page.setViewportSize({width:1440,height:1000});
  async function create(type, name, balance) {
    const accountForm=page.locator('details').filter({hasText:'Add account details'});
    if(!await accountForm.evaluate(el=>el.open))await page.locator('.section-title').getByRole('button',{name:'Add bank account'}).click();
    await page.getByLabel('Account type').selectOption(type);
    await page.getByLabel('Account name').fill(name);
    await page.getByLabel('Opening date').fill('2026-01-01');
    await page.getByLabel('Opening balance',{exact:true}).fill(balance);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('status').filter({ hasText: 'Account created.' }).waitFor();
    const response = await apiGet('/api/accounts');
    const account = response.accounts.find(a => a.name === name && a.type === type);
    assert.ok(account, `GET accounts must return newly created ${name}`);
    assert.equal(account.balance, type === 'checking' ? 100000 : 50000);
    return account;
  }
  const daily = await create('checking', 'Daily Bank', '1000.00');
  const reserve = await create('savings', 'Reserve', '500.00');
  await page.getByText('Transfer between accounts',{exact:true}).click();
  await page.getByLabel('Transfer date').fill('2026-01-15');
  await page.getByLabel('Transfer source').selectOption(daily.id);
  await page.getByLabel('Transfer destination').selectOption(reserve.id);
  await page.getByLabel('Transfer amount').fill('150.00');
  await page.getByRole('button', { name: 'Record cash transfer' }).click();
  await page.getByRole('status').filter({ hasText: 'Linked transfer recorded.' }).waitFor();
  let accounts = await apiGet('/api/accounts');
  assert.equal(accounts.accounts.find(a=>a.id===daily.id).balance, 85000);
  assert.equal(accounts.accounts.find(a=>a.id===reserve.id).balance, 65000);
  let projection = await apiGet('/api/unified/projection');
  assert.equal(projection.totalBankCash,150000); assert.equal(projection.incomeTotal,0); assert.equal(projection.expenseTotal,0);
  const events = (await apiGet('/api/unified/sync?after=0')).events;
  const opening = events.find(e=>e.type==='account-created'&&e.account===daily.id);
  const transfer = events.find(e=>e.type==='cash-transfer'&&e.fromAccount===daily.id);
  assert.ok(opening && transfer, 'resolve opening and transfer IDs from the actual API event list');
  await page.getByLabel('Register account').selectOption(daily.id);
  await page.getByText('Reconcile account',{exact:true}).click();
  const register = page.locator('ol');
  await register.getByText(/Opening balance · 1000\.00/).waitFor();
  await register.getByText(/Transfer to Reserve · -150\.00/).waitFor();
  await page.getByLabel('Statement cutoff').fill('2026-01-31');
  await page.getByLabel('Statement closing balance').fill('850.00');
  await page.getByLabel('I reviewed the complete history').check();
  await checkEvent(opening.id);
  await checkEvent(transfer.id);
  const wrongReview = events.filter(e => e.effectiveDate <= '2026-01-31' && (e.type==='account-created'&&e.account===daily.id || e.type==='cash-transfer'&&(e.fromAccount===daily.id||e.toAccount===daily.id)));
  for (const e of wrongReview) if (![opening.id,transfer.id].includes(e.id)) await checkEvent(e.id, false);
  await page.getByRole('button', { name: 'Preview reconciliation' }).click();
  await page.getByText(/Difference: 0\.00/).waitFor();
  await page.getByLabel('Confirm reconciliation approval').check();
  await page.getByRole('button', { name: 'Approve reconciliation' }).click();
  await page.getByText(/receipt/i).waitFor();
  let evidence = await apiGet('/api/accounts/reconciliations');
  assert.equal(evidence.records.length,1);
  assert.equal(evidence.records[0].evidence.preview.discrepancy,0);
  const receiptId = evidence.records[0].receipt.operationId;
  await page.getByText('Reconcile account',{exact:true}).click();await page.getByText('Transfer between accounts',{exact:true}).click();
  await screenshot('populated-accounts-desktop.png');await page.setViewportSize({width:390,height:844});await screenshot('populated-accounts-phone.png');await page.setViewportSize({width:1440,height:1000});
  await page.reload({waitUntil:'networkidle'});
  await page.getByLabel('Access key').fill(token);await page.getByRole('button',{name:'Unlock'}).click();
  await page.getByRole('button',{name:'Accounts',exact:true}).click();
  await page.locator('strong').getByText('Daily Bank',{exact:true}).waitFor();
  assert.match(await page.locator('body').innerText(),/850\.00/);
  evidence=await apiGet('/api/accounts/reconciliations'); assert.equal(evidence.records.length,1);assert.equal(evidence.records[0].receipt.operationId,receiptId);
  await page.getByLabel('Register account').selectOption(daily.id);await page.getByText('Reconcile account',{exact:true}).click();
  await page.getByLabel('Statement cutoff').fill('2026-01-31'); await page.getByLabel('Statement closing balance').fill('849.00'); await page.getByLabel('I reviewed the complete history').check();
  await checkEvent(opening.id);await checkEvent(transfer.id);
  await page.getByRole('button',{name:'Preview reconciliation'}).click();
  await page.getByText(/Difference: 1\.00/).waitFor();
  await page.getByText('Statement balance does not match the reviewed history.',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Approve reconciliation'}).isDisabled(),true);
  assert.equal((await apiGet('/api/accounts/reconciliations')).records.length,1);
  await page.getByRole('button',{name:'Budget',exact:true}).click();await screenshot('populated-budget-desktop.png');await page.setViewportSize({width:390,height:844});await screenshot('populated-budget-phone.png');
  assert.deepEqual(errors,[],`browser errors: ${errors.join('; ')}`);
  console.log('PASS real Chromium bank journey: first-run, checking/savings creation, transfer, reconciliation approval, reload persistence, mismatch approval blocked.');
  console.log(`Screenshots: ${['locked','welcome','add-account','populated-accounts','populated-budget'].flatMap(name=>[`${name}-desktop.png`,`${name}-phone.png`]).map(name=>join(artifacts,name)).join('; ')}`);
  async function checkEvent(id, checked=true) {
    const event=events.find(e=>e.id===id);assert.ok(event,`event ${id} must be present in the synthetic API response`);
    const label=event.type==='account-created'?'Opening balance':event.type==='cash-transfer'?`Transfer ${event.fromAccount===daily.id?'to':'from'} ${event.fromAccount===daily.id?reserve.name:daily.name}`:event.type;
    const minor=event.type==='account-created'?event.openingBalance:event.type==='cash-transfer'?(event.fromAccount===daily.id?-event.amount:event.amount):event.amount;
    const amount=`${minor<0?'-':''}${Math.floor(Math.abs(minor)/100)}.${String(Math.abs(minor)%100).padStart(2,'0')}`;
    const box=page.locator('label').filter({hasText:event.effectiveDate}).filter({hasText:label}).filter({hasText:amount}).getByRole('checkbox');
    await box.waitFor({state:'visible'});if(await box.isChecked()!==checked)await box.setChecked(checked);
  }
  async function apiGet(path) { const r=await fetch(`http://127.0.0.1:${apiPort}${path}`,{headers:{Authorization:`Bearer ${token}`}});assert.equal(r.status,200,`GET ${path} failed (${r.status})`);return r.json(); }
} catch(e) {
  if (browser) { const p=browser.contexts()[0]?.pages()[0]; if(p) console.error(JSON.stringify({url:p.url(),body:(await p.locator('body').innerText().catch(()=>'' )).slice(0,12000),errors,traffic},null,2)); }
  throw e;
} finally { await browser?.close(); for(const child of children.reverse()) await stop(child); await rm(temp,{recursive:true,force:true}); }
async function assertNoHorizontalScroll(page){const report=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,inner:window.innerWidth,offenders:Array.from(document.querySelectorAll('body *')).map(el=>{const r=el.getBoundingClientRect();return {tag:el.tagName,cls:typeof el.className==='string'?el.className:'',left:Math.round(r.left),right:Math.round(r.right),width:Math.round(r.width),text:(el.textContent??'').trim().slice(0,90)}}).filter(x=>x.right>window.innerWidth+1).slice(0,12)}));assert.ok(report.scroll<=report.inner,`horizontal overflow: ${JSON.stringify(report)}`);}
async function freePort(){const {createServer}=await import('node:net');const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function waitFor(url,child){const out=[];child.stdout.on('data',x=>out.push(x.toString()));child.stderr.on('data',x=>out.push(x.toString()));for(let i=0;i<100;i++){if(child.exitCode!==null)throw Error(`process exited: ${out.join('')}`);try{if((await fetch(url)).ok)return;}catch{}await delay(100);}throw Error(`timed out ${url}: ${out.join('')}`);}
async function stop(child){if(child.exitCode!==null)return;child.kill('SIGTERM');await Promise.race([once(child,'exit'),delay(3000)]);if(child.exitCode===null){child.kill('SIGKILL');await once(child,'exit');}}
