import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const root = 'dist-web';
const worker = await readFile(join(root, 'sw.js'), 'utf8');
const html = await readFile(join(root, 'index.html'));
const manifest = JSON.parse(await readFile(join(root, 'manifest.webmanifest'), 'utf8'));
const match = worker.match(/const SHELL = (\[[^;]+\]);/);
assert.ok(match, 'worker contains a concrete shell URL list');
const urls = JSON.parse(match[1]);
assert.ok(urls.includes('/') && urls.includes('/manifest.webmanifest'));
assert.ok(urls.every(url => !url.includes('__') && !url.startsWith('/api')));
assert.match(worker, /const VERSION = '[a-f0-9]{20}'/, 'cache version is build-unique');
assert.match(worker, /const CACHE = `budget-shell:\$\{VERSION\}`/);
assert.match(worker, /INDEX_SHA256 = '[a-f0-9]{64}'/, 'worker pins the built HTML hash');
assert.equal(worker.includes('__SHELL_'), false);
assert.equal(worker.includes('__INDEX_'), false);
assert.doesNotMatch(worker, /skipWaiting|clients\.claim|caches\.delete/);
assert.match(worker, /url\.pathname\.startsWith\('\/api\/'\).*return/);
assert.ok(!/cache\.put\([^,]+,\s*response\)/.test(worker) || worker.includes('if (!await cache.match(url))'), 'shell entries are written only when absent');
for (const icon of ['budget-192.png', 'budget-512.png', 'apple-touch-icon.png']) {
  const bytes = await readFile(join(root, 'icons', icon));
  assert.deepEqual(bytes.subarray(0, 8), Buffer.from([137,80,78,71,13,10,26,10]), `${icon} is a PNG`);
  assert.ok(urls.includes(`/icons/${icon}`), `${icon} is precached`);
}
for (const icon of manifest.icons) assert.ok(urls.includes(icon.src));
assert.ok(html.includes('/icons/apple-touch-icon.png'));
const assets = await readdir(join(root, 'assets'));
for (const asset of assets) assert.ok(urls.includes(`/assets/${asset}`), `${asset} is precached`);
const digest = createHash('sha256').update(html).digest('hex');
assert.ok(worker.includes(digest), 'worker hash matches exact built index.html');
console.log(`PWA build verified: ${urls.length} concrete URLs, ${assets.length} fingerprinted assets, manifest/icons, HTML hash, API bypass, no destructive lifecycle/cache cleanup.`);
