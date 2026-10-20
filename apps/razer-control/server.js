// SPDX-License-Identifier: GPL-3.0-or-later
// Development-only static file server. Not a HID bridge; no device access here.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const routes = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ...['app', 'protocol', 'hid', 'lifecycle'].map(name => [`/src/${name}.js`, [`src/${name}.js`, 'text/javascript']]),
  ['/src/style.css', ['src/style.css', 'text/css']],
]);
export function createAppServer() {
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'hid=(self)');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405, { Allow: 'GET, HEAD' }); res.end('Method not allowed'); return;
    }
    const route = routes.get(req.url.split('?')[0]);
    if (!route) { res.writeHead(404); res.end('Not found'); return; }
    try {
      const body = await readFile(new URL(route[0], import.meta.url));
      res.writeHead(200, { 'Content-Type': `${route[1]}; charset=utf-8`, 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404); res.end('Not found');
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be 1–65535.');
  const server = createAppServer();
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`Essential Control: http://127.0.0.1:${port}`));
}
