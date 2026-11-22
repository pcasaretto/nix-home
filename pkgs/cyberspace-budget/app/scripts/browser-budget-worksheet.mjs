import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const originArg = process.argv[2] ?? process.env.BUDGET_TEST_ORIGIN;
assert(originArg, 'Usage: node scripts/browser-budget-worksheet.mjs <loopback-origin> (or set BUDGET_TEST_ORIGIN)');
const originUrl = new URL(originArg);
assert(['localhost', '127.0.0.1', '[::1]'].includes(originUrl.hostname), 'BUDGET_TEST_ORIGIN must use localhost, 127.0.0.1, or [::1]');
assert(['http:', 'https:'].includes(originUrl.protocol) && !originUrl.username && !originUrl.password, 'Origin must be an HTTP(S) loopback origin without credentials');
assert(originUrl.pathname === '/' && !originUrl.search && !originUrl.hash, 'Pass an origin only, without a path, query, or fragment');
const origin = originUrl.origin;
const chromiumPath = process.env.CHROMIUM_PATH;
assert(chromiumPath, 'Set CHROMIUM_PATH to the Chromium executable');
const screenshotDir = resolve(process.env.BUDGET_TEST_SCREENSHOT_DIR ?? `${homedir()}/.cache/cyberspace-budget-tests/budget-worksheet`);
const insideRepo = relative(repoRoot, screenshotDir);
assert(insideRepo === '..' || insideRepo.startsWith(`..${sep}`) || resolve(repoRoot, insideRepo) === repoRoot, 'BUDGET_TEST_SCREENSHOT_DIR must be outside the repository');
await mkdir(screenshotDir, { recursive: true, mode: 0o700 });

const groups = [
  { id: 'daily', name: 'Everyday spending', order: 0 },
  { id: 'future', name: 'Future plans', order: 1 },
];
const categories = [
  { id: 'food', name: 'Synthetic groceries', groupId: 'daily', order: 0, archived: false, resolved: true },
  { id: 'home', name: 'Synthetic exceptionally long household costs', groupId: 'daily', order: 1, archived: false, resolved: true },
  { id: 'travel', name: 'Synthetic travel fund', groupId: 'future', order: 0, archived: false, resolved: true },
  { id: 'other', name: 'Other', groupId: null, order: 2, archived: false, resolved: true },
];
const accounts = [
  { id: 'fixture-checking', name: 'Fixture Checking', type: 'checking', closed: false, balance: 247575 },
  { id: 'fixture-savings', name: 'Fixture Savings', type: 'savings', closed: false, balance: 810000 },
];
const events = [
  { id: 'fixture-opening-checking', type: 'account-created', effectiveDate: '2026-11-01', recordedAt: '2026-11-01T00:00:00Z', account: 'fixture-checking', name: 'Fixture Checking', accountType: 'checking', openingBalance: 250000, revision: 1 },
  { id: 'fixture-opening-savings', type: 'account-created', effectiveDate: '2026-11-01', recordedAt: '2026-11-01T00:00:00Z', account: 'fixture-savings', name: 'Fixture Savings', accountType: 'savings', openingBalance: 810000, revision: 2 },
  { id: 'fixture-spend', type: 'cash-spend', effectiveDate: '2026-11-17', recordedAt: '2026-11-17T12:00:00Z', account: 'fixture-checking', category: 'food', amount: 2425, payee: 'Synthetic market', revision: 3 },
];
const metadata = { revision: 0, groups, categories };
const readyProjection = {
  bankBalances: { 'fixture-checking': 247575, 'fixture-savings': 810000 },
  totalBankCash: 1057575,
  envelopes: { food: -425, home: 120000, travel: 50000 },
  budgetMonth: {
    month: '2026-11',
    defaultKnown: false,
    categories: {
      food: { assigned: -1250, activity: 2425 },
      home: { assigned: 80000, activity: -2500 },
      travel: { assigned: 35000, activity: 12345 },
      other: { assigned: 0, activity: null },
    },
  },
  cardReserves: {}, liabilities: {}, cardCredits: {}, totalBudgetAssets: 1057575,
  readyToAssign: 888000, incomeTotal: 0, expenseTotal: 2425, uncategorized: [], sourceEventIds: events.map(event => event.id),
};
const shortfallProjection = {
  ...readyProjection,
  envelopes: { food: -425, home: 800000, travel: 327575 },
  totalBudgetAssets: 1057575,
  readyToAssign: -70000,
};
const json = data => ({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
const noHistory = { rows: [], nextCursor: 0, hasMore: false };
const denied = { status: 405, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic fixture is read-only' }) };
const apiFixture = (path, shortfall) => {
  if (path === '/api/ui-bootstrap') return json({ mode: 'network' });
  if (path === '/api/unified/events') return json({ events, cursor: events.length });
  if (path === '/api/unified/projection') return json(shortfall ? shortfallProjection : readyProjection);
  if (path === '/api/category-metadata') return json(metadata);
  if (path === '/api/accounts') return json({ revision: events.length, accounts });
  if (path === '/api/accounts/reconciliations' || path === '/api/unified/reconciliation') return json({ records: [] });
  if (path.startsWith('/api/import-history')) return json(noHistory);
  return json({});
};

const browser = await chromium.launch({ executablePath: chromiumPath, headless: true, args: ['--no-sandbox'] });
const results = [];
const failures = [];
let writes = 0;
try {
  for (const [name, width, height] of [['desktop-1440', 1440, 900], ['desktop-1024', 1024, 900], ['tablet-768', 768, 900], ['phone-390', 390, 844], ['phone-320', 320, 740]]) {
    const shortfall = name === 'desktop-1024';
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
    await context.route('**/*', async route => {
      const requestUrl = new URL(route.request().url());
      if (requestUrl.origin !== origin) return route.abort();
      if (!requestUrl.pathname.startsWith('/api/')) return route.continue();
      if (route.request().method() !== 'GET') {
        writes++;
        return route.fulfill(denied);
      }
      return route.fulfill(apiFixture(requestUrl.pathname, shortfall));
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await nav.waitFor();
    const destinations = ['Budget', 'Activity', 'Accounts', 'Reports'];
    for (const label of destinations) await nav.getByRole('button', { name: label, exact: true }).waitFor();
    const navBox = await nav.boundingBox();
    assert(navBox && navBox.width > 0 && navBox.height > 0, `${name}: navigation must be visible`);
    const shellGeometry = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Main navigation"]').getBoundingClientRect();
      const header = document.querySelector('.shell>header').getBoundingClientRect();
      const title = document.querySelector('.shell>header h1').getBoundingClientRect();
      const list = document.querySelector('.category-list').getBoundingClientRect();
      const search = document.querySelector('#category-search').getBoundingClientRect();
      return { navRight: nav.right, headerLeft: header.left, titleLeft: title.left, listLeft: list.left, searchLeft: search.left };
    });
    if (width > 700) for (const key of ['headerLeft', 'titleLeft', 'listLeft', 'searchLeft']) {
      assert(shellGeometry[key] >= shellGeometry.navRight - 1, `${name}: ${key} ${shellGeometry[key]} overlaps navigation right edge ${shellGeometry.navRight}`);
    }
    if (width >= 901) {
      for (const expectedName of ['Synthetic groceries', 'Synthetic exceptionally long household costs', 'Synthetic travel fund']) {
        const categoryName = page.locator('.category-row').filter({ hasText: expectedName }).locator('.category-name');
        assert.equal((await categoryName.innerText()).trim(), expectedName, `${name}: full category label must render`);
      }
    }
    if (width > 700) {
      const accountLabels = await nav.locator('.rail-accounts button span').evaluateAll(labels => labels.map(label => ({
        text: label.textContent,
        width: label.clientWidth,
        scrollWidth: label.scrollWidth,
      })));
      assert(accountLabels.length > 0 && accountLabels.every(label => label.scrollWidth <= label.width), `${name}: account shortcut labels truncate (${JSON.stringify(accountLabels)})`);
    }
    if (width <= 600) {
      const searchToggle = page.getByRole('button', { name: 'Search categories', exact: true });
      const search = page.locator('#category-search');
      assert.equal(await searchToggle.count(), 1, `${name}: phone search action should have one accessible control`);
      assert.equal(await search.count(), 1, `${name}: phone search input should have one DOM control`);
      assert(await searchToggle.isVisible(), `${name}: phone search action should be visible before opening search`);
      assert(!(await search.isVisible()), `${name}: phone search input should be hidden before opening search`);
      await searchToggle.click();
      assert(await search.isVisible(), `${name}: phone search input should appear after opening search`);
      assert(!(await searchToggle.isVisible()), `${name}: phone search action should hide after opening search`);
      const searchControl = page.locator('.search-control');
      const filterControl = page.locator('.filter-control');
      const searchControlBox = await searchControl.boundingBox();
      const filterControlBox = await filterControl.boundingBox();
      const searchBox = await search.boundingBox();
      assert(searchControlBox && filterControlBox && searchBox, `${name}: open search controls should be measurable`);
      assert(searchControlBox.width >= width - 48 && searchBox.width >= width - 64, `${name}: open search must occupy its own full-width row`);
      assert(filterControlBox.y >= searchControlBox.y + searchControlBox.height - 1, `${name}: filters must be on a separate row below open search`);
      await search.fill('synthetic');
      const clearSearch = page.getByRole('button', { name: 'Clear category search', exact: true });
      assert(await clearSearch.isVisible(), `${name}: open search must expose an accessible clear action`);
      await page.screenshot({ path: resolve(screenshotDir, `synthetic-budget-${name}-search-open.png`), fullPage: false });
      const clearBox = await clearSearch.boundingBox();
      const closeBox = await page.getByRole('button', { name: 'Close category search', exact: true }).boundingBox();
      assert(clearBox && closeBox && (clearBox.x + clearBox.width <= closeBox.x || closeBox.x + closeBox.width <= clearBox.x), `${name}: search close and clear actions must not collide`);
      await clearSearch.click();
      await page.getByRole('button', { name: 'Close category search', exact: true }).click();
      assert(!(await search.isVisible()), `${name}: search should close cleanly`);
      assert.equal(await page.getByRole('combobox', { name: 'Monthly column', exact: true }).count(), 1, `${name}: phone worksheet needs one accessible native monthly-column select`);
      assert.equal(await page.getByRole('combobox', { name: 'Monthly column', exact: true }).evaluate(element => element instanceof HTMLSelectElement), true, `${name}: monthly-column control must be a native select`);
    }

    const accessibleSearchControls = await page.locator('#category-search').count() + await page.locator('.search-toggle').count();
    assert.equal(accessibleSearchControls, 2, `${name}: search should expose exactly one input and one action`);
    const fundingStrip = page.locator('.budget-summary');
    await fundingStrip.waitFor();
    const fundingHeadroom = fundingStrip.locator('.ready-summary strong');
    assert.equal(await fundingHeadroom.locator('b').count(), 1, `${name}: funding headroom amount should render inside the status`);
    assert((await fundingHeadroom.innerText()).includes(shortfall ? 'Funding shortfall' : 'Ready to assign'), `${name}: expected current funding status`);
    assert.equal((await fundingHeadroom.locator('b').innerText()).trim(), shortfall ? '-700.00' : '8,875.75', `${name}: current funding amount`);
    assert.equal(await fundingStrip.getByRole('button', { name: 'Assign money', exact: true }).count(), 1, `${name}: funding strip should expose Assign money`);
    const currentBudgetSummary = page.getByRole('region', { name: 'Current budget summary', exact: true });
    await currentBudgetSummary.waitFor();
    const contextSummary = page.locator('.context-summary');
    const list = page.locator('.category-list');
    await list.waitFor();
    const summaryGeometry = await contextSummary.boundingBox();
    const listGeometry = await list.boundingBox();
    const fundingGeometry = await fundingStrip.boundingBox();
    assert(summaryGeometry && listGeometry && fundingGeometry, `${name}: funding strip, context summary, and worksheet must be measurable`);
    if (width >= 1000) {
      assert(await contextSummary.isVisible(), `${name}: context summary should be visible at wide widths`);
      const verticalOverlap = summaryGeometry.y < listGeometry.y + listGeometry.height && listGeometry.y < summaryGeometry.y + summaryGeometry.height;
      const horizontalSeparation = summaryGeometry.x + summaryGeometry.width <= listGeometry.x || listGeometry.x + listGeometry.width <= summaryGeometry.x;
      assert(verticalOverlap && horizontalSeparation, `${name}: context summary should sit beside the category list at wide widths`);
    }
    assert(fundingGeometry.y + fundingGeometry.height <= listGeometry.y + 1, `${name}: funding strip should precede the worksheet`);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({ path: resolve(screenshotDir, `synthetic-budget-${name}.png`), fullPage: false });
    const monthLabels = list.getByText(width <= 600 ? 'Nov 2026' : 'November 2026', { exact: true });
    assert.equal(await Promise.all((await monthLabels.all()).map(label => label.isVisible())).then(visible => visible.filter(Boolean).length), 1, `${name}: worksheet should show the correct single visible budget-month label`);
    const expectedRows = [
      { name: 'Synthetic groceries', assigned: '-12.50', activity: '24.25', available: '-4.25' },
      { name: 'Synthetic exceptionally long household costs', assigned: '800.00', activity: '-25.00', available: shortfall ? '8,000.00' : '1,200.00' },
      { name: 'Synthetic travel fund', assigned: '350.00', activity: '123.45', available: shortfall ? '3,275.75' : '500.00' },
      { name: 'Other', assigned: '0.00', activity: '—', available: '0.00' },
    ];
    if (width <= 600) {
      const monthlyColumn = page.getByRole('combobox', { name: 'Monthly column', exact: true });
      assert.equal(await monthlyColumn.count(), 1, `${name}: phone worksheet needs one accessible native monthly-column select`);
      assert.equal(await monthlyColumn.evaluate(element => element instanceof HTMLSelectElement), true, `${name}: monthly-column control must be a native select`);
      assert.deepEqual(await monthlyColumn.locator('option').allTextContents(), ['Assigned', 'Activity'], `${name}: monthly-column choices`);
      assert.equal(await monthlyColumn.inputValue(), 'assigned', `${name}: Assigned is the default monthly column`);
      for (const label of ['Assigned', 'Activity']) {
        await monthlyColumn.selectOption(label.toLowerCase());
        for (const expected of expectedRows) {
          const row = list.locator('.category-row').filter({ has: page.getByText(expected.name, { exact: true }) });
          const selectedValue = label === 'Assigned' ? expected.assigned : expected.activity;
          const selectedMetric = label === 'Assigned' ? row.locator('.assigned-value') : row.locator('.activity-value');
          assert(await selectedMetric.getByText(selectedValue, { exact: true }).isVisible(), `${name}: ${expected.name} ${label} amount ${selectedValue}`);
          assert(await row.locator('.available-value').getByText(expected.available, { exact: true }).isVisible(), `${name}: ${expected.name} Available remains visible in ${label} mode`);
          assert.equal(await row.locator('.assigned-value').evaluate(element => element.classList.contains('mobile-hidden')), label === 'Activity', `${name}: Assigned metric visibility class`);
          assert.equal(await row.locator('.activity-value').evaluate(element => element.classList.contains('mobile-hidden')), label === 'Assigned', `${name}: Activity metric visibility class`);
          assert.equal(await row.getByLabel(`Assigned for November 2026: ${expected.assigned}`).count(), 1, `${name}: Assigned amount label`);
          assert.equal(await row.getByLabel(`Activity for November 2026: ${expected.activity}`).count(), 1, `${name}: Activity amount label`);
          for (const heading of ['Assigned', 'Activity', 'Available now']) {
            assert.equal(await row.getByText(heading, { exact: true }).count(), 0, `${name}: category rows must not repeat ${heading} headers`);
          }
        }
        const expectedDailyTotal = label === 'Assigned' ? '787.50' : '-0.75';
        assert(await list.getByText(expectedDailyTotal, { exact: true }).isVisible(), `${name}: daily group total should follow ${label}`);
        assert.equal(await list.getByText('Other', { exact: true }).count(), 2, `${name}: Other group and category should both render`);
      }
      await monthlyColumn.selectOption('assigned');
    } else {
      assert.equal(await page.getByRole('combobox', { name: 'Monthly column', exact: true }).count(), 0, `${name}: desktop must not show the monthly-column select`);
    }
    for (const expected of expectedRows) {
      const row = list.locator('.category-row').filter({ has: page.getByText(expected.name, { exact: true }) });
      assert.equal(await row.count(), 1, `${name}: expected a single row for ${expected.name}`);
    if (width <= 600) {
      const numericLayout = await list.locator('.category-row .metric:not(.mobile-hidden) strong').evaluateAll(elements => elements.map(element => {
        const style = getComputedStyle(element);
        return { scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, scrollHeight: element.scrollHeight, lineHeight: parseFloat(style.lineHeight) };
      }));
      assert(numericLayout.every(value => value.scrollWidth <= value.clientWidth && value.scrollHeight <= value.lineHeight + 1), `${name}: normal financial amounts must remain single-line`);
    }
      assert(await row.isVisible(), `${name}: ${expected.name} row should be visible`);
      assert(await row.locator('.assigned-value').getByText(expected.assigned, { exact: true }).isVisible(), `${name}: ${expected.name} should visibly contain Assigned ${expected.assigned}`);
      assert(await row.locator('.available-value').getByText(expected.available, { exact: true }).isVisible(), `${name}: ${expected.name} should visibly contain Available ${expected.available}`);
      if (width > 600) assert(await row.locator('.activity-value').getByText(expected.activity, { exact: true }).isVisible(), `${name}: ${expected.name} should visibly contain Activity ${expected.activity}`);
    }
    if (width === 390) {
      const ordinaryRow = list.locator('.category-row').filter({ has: page.getByText('Synthetic groceries', { exact: true }) });
      const ordinaryBox = await ordinaryRow.boundingBox();
      assert(ordinaryBox && ordinaryBox.height >= 44 && ordinaryBox.height <= 52, `${name}: ordinary category row height must be 44–52px`);
      const longRow = list.locator('.category-row').filter({ has: page.getByText('Synthetic exceptionally long household costs', { exact: true }) });
      const nameBox = await longRow.getByText('Synthetic exceptionally long household costs', { exact: true }).boundingBox();
      const balanceText = shortfall ? '8,000.00' : '1,200.00';
      const balanceBox = await longRow.getByText(balanceText, { exact: true }).boundingBox();
      assert(nameBox && balanceBox, `${name}: long category label and large available balance must be measurable`);
      assert(nameBox.x + nameBox.width <= balanceBox.x || balanceBox.x + balanceBox.width <= nameBox.x || nameBox.y + nameBox.height <= balanceBox.y || balanceBox.y + balanceBox.height <= nameBox.y, `${name}: category label and available balance overlap`);
    }
    const geometry = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      viewportWidth: innerWidth,
      pageHeight: document.documentElement.scrollHeight,
    }));
    assert(geometry.scrollWidth <= geometry.clientWidth, `${name}: whole Budget screen horizontal overflow ${geometry.scrollWidth}px > ${geometry.clientWidth}px`);

    if (name === 'desktop-1440' || name === 'phone-390') {
      await page.getByRole('heading', { name: 'Categories', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Add transaction' }).click();
      const transaction = page.locator('.transaction-sheet');
      await transaction.waitFor();
      assert.equal(await transaction.getAttribute('role'), 'dialog', `${name}: transaction sheet is the dialog`);
      const save = transaction.getByRole('button', { name: 'Save transaction', exact: true });
      const saveBox = await save.boundingBox();
      const sheetBox = await transaction.boundingBox();
      assert(saveBox && sheetBox && saveBox.width < sheetBox.width / 2, `${name}: Save should remain compact in the transaction header`);
      assert.equal((await save.innerText()).trim(), 'Save', `${name}: transaction header action should display compact Save text`);
      await transaction.getByRole('button', { name: 'Close transaction entry', exact: true }).click();
      await transaction.waitFor({ state: 'detached' });
      await page.screenshot({ path: resolve(screenshotDir, `synthetic-budget-${name}.png`), fullPage: false });
      const search = page.getByRole('searchbox', { name: 'Search categories' });
      if (!(await search.isVisible())) {
        await page.getByRole('button', { name: 'Search categories', exact: true }).click();
      }
      await search.waitFor();
      await search.fill('synthetic');
      assert.equal(await list.locator('.category-row').count(), categories.length - 1, `${name}: category search should show matching categories`);
      const overspentFilter = list.getByRole('button', { name: 'Overspent (1)', exact: true });
      await overspentFilter.waitFor();
      assert.equal(await overspentFilter.count(), 1, `${name}: counted Overspent filter should appear once`);
      await overspentFilter.click();
      assert.equal(await list.locator('.category-row').count(), 1, `${name}: overspent filter should preserve the search query`);
      assert(await list.locator('[aria-label="Full group available 1,195.75"]').isVisible(), `${name}: full group subtotal should include hidden positive categories`);
      assert.equal(await list.locator('[aria-label="Full group assigned 787.50"]').count(), 1, `${name}: filtered group Assigned total should include hidden categories`);
      assert.equal(await list.locator('[aria-label="Full group activity -0.75"]').count(), 1, `${name}: filtered group Activity total should include hidden categories`);
      await list.getByRole('button', { name: 'All', exact: true }).click();
      assert.equal(await list.locator('.category-row').count(), categories.length - 1, `${name}: All should preserve the search query`);
      const clearSearch = page.getByRole('button', { name: 'Clear category search', exact: true });
      await clearSearch.focus();
      await clearSearch.press('Enter');
      assert.equal(await list.locator('.category-row').count(), categories.length, `${name}: clearing search should restore every category`);
      await list.locator('.category-row').filter({ hasText: 'Synthetic exceptionally long household costs' }).click();
      const fundingEditor = page.getByRole('form', { name: 'Adjust funding for Synthetic exceptionally long household costs' });
      await fundingEditor.waitFor();
      await fundingEditor.getByRole('button', { name: 'Cancel', exact: true }).click();
      await fundingEditor.waitFor({ state: 'detached' });
      assert.equal(writes, 0, `${name}: cancelling row funding edits must not write`);

      await fundingStrip.getByRole('button', { name: 'Assign money', exact: true }).click();
      await page.getByRole('heading', { name: 'Assign money', exact: true }).waitFor();
      assert.equal(writes, 0, `${name}: opening Assign money must not write`);
    }

    if (name === 'desktop-1440') {
      const railPosition = await nav.evaluate(element => getComputedStyle(element).position);
      assert(railPosition === 'fixed' || railPosition === 'sticky', 'desktop: navigation rail should persist while scrolling');
      await page.getByRole('button', { name: 'Accounts', exact: true }).click();
      await page.locator('main').getByText('Fixture Checking', { exact: true }).waitFor();
      const shortcut = nav.getByRole('button', { name: 'Open Fixture Checking · 2475.75', exact: true });
      assert.equal(await shortcut.count(), 1, 'desktop: fixture account shortcut should be present in the navigation rail');
      await shortcut.click();
      await page.getByRole('heading', { name: 'Fixture Checking', exact: true }).waitFor();
      const accountBalance = page.locator('.account-balance');
      await accountBalance.getByText('Working balance', { exact: true }).waitFor();
      await accountBalance.getByText('2475.75', { exact: true }).waitFor();
    }

    const navGeometry = await nav.boundingBox();
    assert(navGeometry && navGeometry.width > 0 && navGeometry.height > 0, `${name}: navigation geometry should be measurable`);
    assert.deepEqual(errors, [], `${name}: browser page errors`);
    results.push({ viewport: name, ...geometry, navigation: { width: Math.round(navGeometry.width), height: Math.round(navGeometry.height) }, pageErrors: errors.length });
    await context.close();
  }
  assert.equal(writes, 0, 'fixture journey must not issue any API writes');
  console.log(JSON.stringify({ fixture: 'synthetic-only; API GETs routed to in-memory fixtures; writes blocked', origin, screenshotDir, results }, null, 2));
  if (failures.length) {
    for (const failure of failures) console.error(`FAIL: ${failure}`);
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}


