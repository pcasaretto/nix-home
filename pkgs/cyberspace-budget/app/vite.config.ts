import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const apiTarget = `http://127.0.0.1:${process.env.BUDGET_API_PORT ?? '3000'}`;

function pwaBuild(): Plugin {
  return {
    name: 'budget-pwa-build',
    apply: 'build',
    async closeBundle() {
      const root = join(process.cwd(), 'dist-web');
      const assets = await readdir(join(root, 'assets'));
      const staticUrls = ['/', '/manifest.webmanifest', '/icons/budget-192.png', '/icons/budget-512.png', '/icons/apple-touch-icon.png', ...assets.map(name => `/assets/${name}`)].sort();
      const index = await readFile(join(root, 'index.html'));
      const content = Buffer.concat([index, ...await Promise.all(staticUrls.slice(1).map(url => readFile(join(root, url.slice(1)))))]);
      const template = await readFile(join(process.cwd(), 'pwa-worker.js'), 'utf8');
      const version = createHash('sha256').update(content).update(template).digest('hex').slice(0, 20);
      const worker = template.replaceAll('__SHELL_VERSION__', version).replaceAll('__SHELL_URLS__', JSON.stringify(staticUrls)).replaceAll('__INDEX_SHA256__', createHash('sha256').update(index).digest('hex'));
      if (worker.includes('__SHELL_')) throw new Error('PWA worker template placeholders were not replaced');
      await writeFile(join(root, 'sw.js'), worker);
    }
  };
}

export default defineConfig({ plugins: [svelte(), pwaBuild()], server: { proxy: { '/api': apiTarget, '/health': apiTarget } }, build: { outDir: 'dist-web', emptyOutDir: true } });
