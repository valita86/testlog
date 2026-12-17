/* Service worker: lets TestLog open and generate reports offline.
   - App files: served from the cached copy and refreshed in the background
     (changes you publish show up on the next launch, with no edits needed here).
   - CDN libraries and font: pinned versions, so they are cached once. */
'use strict';

const CACHE = 'testlog-v1';
const APP_FILES = ['./', 'index.html', 'styles.css', 'i18n.js', 'reports.js', 'app.js', 'manifest.json',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];
// Keep these URLs identical to LIBS in reports.js and the font in styles.css.
const CDN_FILES = [
  'https://cdn.jsdelivr.net/npm/jspdf@3.0.3/dist/jspdf.umd.min.js',
  'https://cdn.jsdelivr.net/npm/jspdf-autotable@5.0.2/dist/jspdf.plugin.autotable.min.js',
  'https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js',
  'https://cdn.jsdelivr.net/npm/@fontsource-variable/inter@5.2.5/files/inter-latin-wght-normal.woff2'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(APP_FILES.map(url => new Request(url, { cache: 'no-cache' })));
    // If the CDN fails now, the app still installs and these files are cached on first use.
    await Promise.allSettled(CDN_FILES.map(url => cache.add(new Request(url, { mode: 'cors' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('testlog-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (CDN_FILES.includes(url.href)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(url.href);
      if (hit) return hit;
      const fresh = await fetch(request);
      if (fresh.ok && fresh.type === 'cors') await cache.put(url.href, fresh.clone());
      return fresh;
    })());
    return;
  }

  if (url.origin !== location.origin || !url.href.startsWith(self.registration.scope)) return;
  const key = request.mode === 'navigate' ? new URL('index.html', self.registration.scope).href : url.origin + url.pathname;
  const refresh = (async () => {
    const fresh = await fetch(key, { cache: 'no-cache' });
    if (fresh.ok) await (await caches.open(CACHE)).put(key, fresh.clone());
    return fresh;
  })();
  event.waitUntil(refresh.catch(() => {}));
  event.respondWith(caches.open(CACHE).then(cache => cache.match(key)).then(hit => hit || refresh));
});
