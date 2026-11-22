import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createApiServer } from '../dist/server.js';
const pw = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE ?? resolve('node_modules/playwright-core/index.mjs')).href), engine = process.env.BROWSER_ENGINE ?? 'chromium';
assert(['chromium', 'webkit'].includes(engine), 'BROWSER_ENGINE must be chromium or webkit');
const scratch = process.env.TMPDIR || join(homedir(), '.cache', 'cyberspace-budget-tests');
await mkdir(scratch, { recursive: true });
const webRoot = process.env.BUDGET_WEB_ROOT ?? resolve('dist-web'), dir = await mkdtemp(join(scratch, 'entry-motion-')), token = crypto.randomUUID(), api = createApiServer({ dbPath: join(dir, 'ledger.sqlite'), token, keylessPreview: true });
let browser, web, writes = 0;
const artifacts = resolve(process.env.ENTRY_STABILITY_ARTIFACTS ?? 'docs/screenshots/entry-stability');
const screenshots = [];
await mkdir(artifacts, { recursive: true });
async function capture(page, label) { await page.evaluate(() => { let badge = document.createElement('div'); badge.id = 'entry-synthetic-label'; badge.textContent = 'SYNTHETIC TEST DATA'; badge.style = 'position:fixed;z-index:99999;top:0;left:0;right:0;background:#8b1d1d;color:white;font:600 11px system-ui;text-align:center'; document.body.append(badge); }); const name = `${engine}-${process.env.SIMULATE_VISUAL_VIEWPORT === '1' ? 'viewport' : 'layout'}-${label}.png`; await page.screenshot({ path: join(artifacts, name) }); screenshots.push(name); await page.evaluate(() => document.getElementById('entry-synthetic-label')?.remove()); }
async function listen(s) { await new Promise(r => s.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${s.address().port}`; }
try {
    const apiOrigin = await listen(api), headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, hash = 'd'.repeat(64);
    async function post(path, body) { const r = await fetch(apiOrigin + path, { method: 'POST', headers, body: JSON.stringify(body) }); assert.equal(r.status, 201, await r.text()); }
    await post('/api/unified/events', { operationId: 'synthetic-baseline', expectedRevision: 0, events: [{ id: 'synthetic-base', type: 'imported-baseline', effectiveDate: '2026-01-01', recordedAt: '2026-01-01T00:00:00Z', sourceHash: hash, accounts: [{ id: 'bank', name: 'Synthetic bank', type: 'checking', balance: 100000 }], categories: [{ id: 'food', available: 10000 }], cardPaymentReserves: {} }] });
    const metadata = await (await fetch(apiOrigin + '/api/category-metadata', { headers })).json();
    await post('/api/category-metadata/events', { operationId: 'synthetic-categories', expectedRevision: metadata.revision, events: [{ id: 'synthetic-category-food', type: 'category-created', categoryId: 'food', name: 'Food', groupId: null, order: 0 }] });
    await post('/api/import-history', { sourceHash: hash, kind: 'Register', account: 'bank', rows: Array.from({ length: 40 }, (_, i) => ({ sourceOrdinal: i, rawColumns: [], normalized: { date: '2026-01-02', accountId: 'bank', accountName: 'Synthetic bank', payee: i === 0 ? 'Unique synthetic shop' : `Synthetic historical payee ${i}`, memo: '', categoryId: 'food', categoryName: 'Food', inflowMinor: 0, outflowMinor: 0 } })) });
    web = createServer(async (req, res) => { try {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname.startsWith('/api/')) {
            if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
                writes++;
                res.writeHead(405).end();
                return;
            }
            if (url.pathname === '/api/payees')
                await delay(160);
            const r = await fetch(apiOrigin + url.pathname + url.search, { headers: { Authorization: 'Bearer ' + token } });
            res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' }).end(Buffer.from(await r.arrayBuffer()));
            return;
        }
        let file = resolve(webRoot, '.' + decodeURIComponent(url.pathname));
        assert(file.startsWith(resolve(webRoot) + '/') || file === resolve(webRoot));
        try {
            if ((await stat(file)).isDirectory())
                file = join(file, 'index.html');
        }
        catch {
            file = join(webRoot, 'index.html');
        }
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };
        res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(await readFile(file));
    }
    catch {
        res.writeHead(500).end('Synthetic fixture failed');
    } });
    const origin = await listen(web);
    browser = await pw[engine].launch({ executablePath: engine === 'webkit' ? process.env.WEBKIT_PATH : process.env.CHROMIUM_PATH, headless: true, ...(engine === 'chromium' ? { args: ['--no-sandbox'] } : {}) });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    if (process.env.SIMULATE_VISUAL_VIEWPORT === '1')
        await page.addInitScript(() => { const metrics = new EventTarget(); Object.assign(metrics, { height: 844, width: 390, offsetTop: 0, offsetLeft: 0, scale: 1 }); Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => metrics }); window.__setEntryViewport = (height, offsetTop) => { Object.assign(metrics, { height, offsetTop }); metrics.dispatchEvent(new Event('resize')); metrics.dispatchEvent(new Event('scroll')); }; });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin, { waitUntil: 'networkidle' });
    await page.evaluate(() => { const spacer = document.createElement('div'); spacer.style.height = '2000px'; spacer.dataset.syntheticStability = 'true'; document.body.append(spacer); window.scrollTo(0, 180); });
    const originalScroll = await page.evaluate(() => scrollY);
    await page.locator('.transaction-fab').click();
    await page.getByRole('button', { name: 'Choose payee', exact: true }).click();
    await page.getByRole('button', { name: 'Unique synthetic shop', exact: true }).waitFor();
    assert(await page.getByRole('button', { name: 'Unique synthetic shop', exact: true }).evaluate(e => { const s=getComputedStyle(e); return s.color !== s.backgroundColor; }), 'Payee text must contrast with its row background');
    await capture(page, 'many');
    await page.evaluate(() => { window.__entryMotion = []; window.__entrySampling = true; function sample() { if (!window.__entrySampling)
        return; const input = document.querySelector('input[aria-label="Find or add a payee"]'), header = document.querySelector('.payee-picker header'); if (input && header)
        window.__entryMotion.push({ inputY: input.getBoundingClientRect().y, headerY: header.getBoundingClientRect().y, focused: document.activeElement === input }); requestAnimationFrame(sample); } requestAnimationFrame(sample); });
    await page.getByLabel('Find or add a payee').pressSequentially('Unique', { delay: 45 });
    await delay(650);
    await page.getByLabel('Find or add a payee').fill('NoSuchSyntheticPayee');
    await delay(650);
    await capture(page, 'empty');
    await page.route('**/api/payees*', route => route.abort('failed'));
    await page.getByLabel('Find or add a payee').fill('Network failure');
    await page.getByRole('alert').waitFor();
    await delay(100);
    await capture(page, 'error');
    const frames = await page.evaluate(() => { window.__entrySampling = false; return window.__entryMotion; });
    assert(frames.length > 5);
    const spread = key => Math.max(...frames.map(x => x[key])) - Math.min(...frames.map(x => x[key]));
    const result = { engine, frames: frames.length, inputDriftPx: spread('inputY'), headerDriftPx: spread('headerY'), focusRetained: frames.every(x => x.focused), pageErrors: errors.length, financialWrites: writes };
    console.log(JSON.stringify({ phase: 'motion', ...result }));
    assert.deepEqual(errors, []);
    assert.equal(writes, 0);
    assert(result.inputDriftPx <= 1 && result.headerDriftPx <= 1, 'Search/header moved while only query/results changed');
    assert(result.focusRetained, 'Search lost focus while typing');
    assert.equal(await page.evaluate(() => document.body.style.position), 'fixed', 'Background page must remain locked throughout picker steps');
    if (process.env.SIMULATE_VISUAL_VIEWPORT === '1') {
        await page.evaluate(() => window.__setEntryViewport(480, 20));
        await page.waitForFunction(() => document.querySelector('.transaction-scrim').style.getPropertyValue('--entry-visual-height') === '480px');
        const bounds = await page.locator('.transaction-scrim').boundingBox(), input = await page.getByLabel('Find or add a payee').boundingBox();
        assert.equal(await page.evaluate(() => innerHeight), 844, 'Layout viewport must not shrink in the visual viewport simulation');
        assert(bounds && bounds.y >= 19 && bounds.y + bounds.height <= 501);
        assert(input && input.y >= 19 && input.y + input.height <= 501);
        const add = await page.getByRole('dialog', { name: 'Payee picker' }).getByRole('button', { name: /^(Add|Use) / }).boundingBox();
        assert(add && add.y >= 19 && add.y + add.height <= 501, 'New-payee action must remain above simulated keyboard');
        await capture(page, 'keyboard-error');
        await page.keyboard.press('Escape');
        const saveButton = page.getByRole('button', { name: 'Save transaction', exact: true });
        const save = await saveButton.boundingBox(), sheet = await page.locator('.transaction-sheet').boundingBox();
        assert(save && sheet && save.width < sheet.width / 2, 'Save must be a compact header action, not a full-width footer');
        assert.equal(await saveButton.innerText(), 'Save', 'Compact Save must show its short visible label');
        assert(save.y >= 19 && save.y + save.height <= 501, 'Save must remain visible above the simulated keyboard');
        await capture(page, 'keyboard-entry');
        const entryBody = page.locator('.transaction-body');
        await entryBody.evaluate(e => e.scrollTop = 120);
        const entryScroll = await entryBody.evaluate(e => e.scrollTop);
        assert(entryScroll > 0, 'Short entry fixture must actually scroll');
        const scrolledSave = await saveButton.boundingBox();
        assert(scrolledSave && scrolledSave.y >= 19 && scrolledSave.y + scrolledSave.height <= 501, 'Save must remain visible after scrolling the short sheet');
        await entryBody.evaluate(e => e.scrollTop = e.scrollHeight);
        const invalidAmount = page.getByLabel('Amount');
        assert(await invalidAmount.evaluate((input, scroller) => {
            const field = input.getBoundingClientRect(), visible = scroller.getBoundingClientRect();
            return field.bottom <= visible.top || field.top >= visible.bottom;
        }, await entryBody.elementHandle()), 'Invalid amount must start outside the visible transaction body');
        await saveButton.click();
        await page.getByText('Enter an amount greater than zero.', { exact: true }).waitFor();
        const invalidBounds = await invalidAmount.boundingBox(), bodyBounds = await entryBody.boundingBox();
        assert(invalidBounds && bodyBounds && invalidBounds.x >= bodyBounds.x && invalidBounds.y >= bodyBounds.y && invalidBounds.x + invalidBounds.width <= bodyBounds.x + bodyBounds.width && invalidBounds.y + invalidBounds.height <= bodyBounds.y + bodyBounds.height, 'Saving must reveal the invalid field inside the transaction body');
        assert(await invalidAmount.evaluate(e => e === document.activeElement), 'Invalid amount must receive focus');
        const focusedSave = await saveButton.boundingBox();
        assert(focusedSave && focusedSave.width >= 44 && focusedSave.height >= 44, 'Save target must remain at least 44-by-44 after validation');
        await entryBody.evaluate((e, top) => e.scrollTop = top, entryScroll);
        await page.getByRole('button', { name: 'Choose payee', exact: true }).click();
        await page.getByLabel('Find or add a payee').waitFor();
        assert.equal(await page.getByRole('dialog').count(), 1);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.transaction-body').evaluate(e => e.scrollTop), entryScroll, 'Back from payee must preserve the form scroll position');
        const categoryTrigger = page.getByRole('button', { name: 'Choose category', exact: true });
        await categoryTrigger.scrollIntoViewIfNeeded();
        const categoryEntryScroll = await page.locator('.transaction-body').evaluate(e => e.scrollTop);
        await categoryTrigger.click();
        await page.getByRole('dialog', { name: 'Category picker' }).getByLabel('Search categories').fill('No matching category');
        const categoryPicker = page.getByRole('dialog', { name: 'Category picker' });
        await categoryPicker.getByText('No categories found.', { exact: true }).waitFor();
        await categoryPicker.getByRole('button', { name: 'Clear search', exact: true }).click();
        await categoryPicker.getByRole('option', { name: 'Food', exact: true }).waitFor();
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.transaction-body').evaluate(e => e.scrollTop), categoryEntryScroll, 'Back from category must preserve the form scroll position');
        await page.evaluate(() => window.__setEntryViewport(844, 0));
        await page.waitForFunction(() => document.querySelector('.transaction-scrim').style.getPropertyValue('--entry-visual-height') === '844px');
        result.simulatedVisualViewport = { layoutHeight: 844, visibleHeight: 480, offsetTop: 20, searchAndActionsInside: true };
    }
    else
        await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Close transaction entry', exact: true }).click();
    await page.locator('.transaction-scrim').waitFor({ state: 'hidden' });
    await page.waitForFunction(y => Math.abs(scrollY - y) <= 1, originalScroll);
    assert.notEqual(await page.evaluate(() => document.body.style.position), 'fixed');
    assert.deepEqual(errors, []);
    assert.equal(writes, 0);
    result.backgroundScrollRestored = true;
    if (process.env.SIMULATE_VISUAL_VIEWPORT === '1') result.pickerBackPreservesEntryScroll = true;
    result.screenshots = screenshots;
    console.log(JSON.stringify({ phase: 'complete', ...result }));
}
finally {
    await browser?.close();
    if (web) {
        web.closeAllConnections?.();
        await new Promise(r => web.close(r));
    }
    await new Promise(r => api.close(r));
    await rm(dir, { recursive: true, force: true });
}
