import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [{
    name: 'offline-scanner',
    apply: 'build',
    async generateBundle(_options, bundle) {
      const assets = ['./', './sample-shelf.png', ...Object.keys(bundle).map(name => `./${name}`)];
      const version = createHash('sha256').update(assets.join('\n'))
        .update(await readFile(new URL(import.meta.url)))
        .update(await readFile(new URL('./index.html', import.meta.url)))
        .update(await readFile(new URL('./pnpm-lock.yaml', import.meta.url)))
        .update(await readFile(new URL('./public/sample-shelf.png', import.meta.url)))
        .digest('hex').slice(0, 16);
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: `const cacheName = 'shelf-price-checker-' + ${JSON.stringify(version)};
const assets = ${JSON.stringify(assets)};
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets)));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('shelf-price-checker-') && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    if (request.mode === 'navigate') {
      return await cache.match(new URL('./', self.registration.scope).href, { ignoreVary: true }) || fetch(request);
    }
    const cached = await cache.match(request.url, { ignoreVary: true });
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && request.url.startsWith(new URL('./ocr/', self.registration.scope).href)) {
      await cache.put(request, response.clone());
    }
    return response;
  })());
});`,
      });
    },
  }],
});
