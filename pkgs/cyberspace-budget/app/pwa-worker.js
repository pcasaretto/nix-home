// Vite substitutes the build-generated immutable shell URL list.
const VERSION = '__SHELL_VERSION__';
const SHELL = __SHELL_URLS__;
const INDEX_SHA256 = '__INDEX_SHA256__';
const CACHE = `budget-shell:${VERSION}`;
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  for (const url of SHELL) {
    if (!await cache.match(url)) {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Shell asset unavailable: ${url}`);
      if (url === '/') {
        const bytes = await response.clone().arrayBuffer();
        const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v => v.toString(16).padStart(2, '0')).join('');
        if (digest !== INDEX_SHA256) throw new Error('Shell HTML does not match this worker build');
      }
      await cache.put(url, response);
    }
  }
  if (self.registration.active) {
    const existingClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of existingClients) client.postMessage({ type: 'BUDGET_UPDATE_AVAILABLE' });
  }
})()));
self.addEventListener('message', event => {
  if (event.data?.type === 'BUDGET_PENDING_STATE') self.clients.matchAll().then(cs => cs.forEach(c => c.postMessage({type:'BUDGET_UPDATE_PENDING_STATE', pending:!!event.data.pending})));
});
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname === '/api' || url.pathname.startsWith('/api/') || /session|provider/i.test(url.pathname)) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(async response => {
      if (response.ok && url.pathname === '/') {
        const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer()))].map(v => v.toString(16).padStart(2, '0')).join('');
        if (digest === INDEX_SHA256) return response;
      }
      return (await caches.open(CACHE)).match('/') ?? response;
    }).catch(async () => (await caches.open(CACHE)).match('/')));
    return;
  }
  if (SHELL.includes(url.pathname)) event.respondWith((async () => (await caches.open(CACHE)).match(url.pathname) || fetch(request))());
});
