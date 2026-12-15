/* Loody Offline Instant-Launch Service Worker (v1.5.7)
 * Place this file alongside index.html in your GitHub Pages repository root.
 * Strategy: Cache-First instant boot (<50ms from flash) + silent background HTML revalidation.
 */
'use strict';

const CACHE_NAME = 'loody-shell-v1.5.7';
const SHELL_KEY = './index.html';

function isValidHtmlResponse(res) {
  if (!res || !res.ok || res.type === 'opaque') return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return ct.includes('text/html') || ct === '';
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const req = new Request(SHELL_KEY, { cache: 'reload' });
      const res = await fetch(req);
      if (isValidHtmlResponse(res)) {
        await cache.put(SHELL_KEY, res.clone());
      }
    } catch (e) {
      // Allow install to finish gracefully if network hiccups
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith('loody-shell-') && k !== CACHE_NAME)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const data = event && event.data;
  if (data && data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function revalidateShellInBackground(cache, cachedRes) {
  try {
    const netRes = await fetch(new Request(SHELL_KEY, { cache: 'no-cache' }));
    if (!isValidHtmlResponse(netRes)) return;
    const netClone = netRes.clone();
    const netText = await netRes.text();
    if (!netText.includes('</html>')) return;

    let changed = true;
    if (cachedRes) {
      const oldText = await cachedRes.clone().text();
      if (oldText === netText) changed = false;
    }

    if (changed) {
      await cache.put(SHELL_KEY, netClone);
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      clients.forEach((client) => {
        try {
          client.postMessage({ type: 'LOODY_HTML_UPDATED' });
        } catch (e) {}
      });
    }
  } catch (e) {
    // Offline or GitHub Pages unreachable: keep cached shell silently
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept cross-origin APIs (GitHub Gist, Open-Meteo, etc.)
  if (url.origin !== self.location.origin) return;
  // Never intercept cache-busted manual checks or sw.js itself
  if (url.pathname.endsWith('/sw.js') || url.searchParams.has('_chk') || url.searchParams.has('_r')) return;

  const scopePath = new URL(self.registration.scope).pathname;
  const isShellNav =
    req.mode === 'navigate' ||
    url.pathname === scopePath ||
    url.pathname === scopePath + 'index.html';

  if (!isShellNav) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(SHELL_KEY);
    if (cached) {
      event.waitUntil(revalidateShellInBackground(cache, cached));
      return cached;
    }
    try {
      const netRes = await fetch(req);
      if (isValidHtmlResponse(netRes)) {
        const clone = netRes.clone();
        event.waitUntil(cache.put(SHELL_KEY, clone));
      }
      return netRes;
    } catch (e) {
      return new Response(
        '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:-apple-system,sans-serif;padding:28px;background:#04111B;color:#E6F7FC;"><h3>Loody 尚未完成首次离线缓存</h3><p style="opacity:.78;font-size:14px;">请先在有网环境下打开一次页面，之后即使断网也能秒开。</p></body>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }
  })());
});
