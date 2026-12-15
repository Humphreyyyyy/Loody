/* Loody Offline Instant-Launch Service Worker (v1.5.7-fix)
 * Fixes iOS WebKit Standalone PWA blank-screen hang on cold reopen:
 * 1. Never caches raw/redirected fetch() Response (rebuilds clean 200 UTF-8 Response).
 * 2. Never touches or clones the Response stream returned to event.respondWith().
 * 3. Rejects install if HTML fetch fails (prevents activating an empty broken cache).
 * 4. Enforces 4.5s network timeout on cache-miss so cold launch can never hang forever.
 */
'use strict';

const CACHE_NAME = 'loody-shell-v1.5.7-fix';
const SHELL_KEY = new URL('./index.html', self.registration.scope).href;

function buildCleanHtmlResponse(htmlText) {
  return new Response(htmlText, {
    status: 200,
    statusText: 'OK',
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache'
    }
  });
}

async function fetchValidHtmlText(cacheMode, timeoutMs) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = (ctrl && timeoutMs > 0) ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(new Request(SHELL_KEY, {
      cache: cacheMode || 'no-cache',
      redirect: 'follow',
      signal: ctrl ? ctrl.signal : undefined
    }));
    if (!res || !res.ok) return null;
    const text = await res.text();
    if (!text || text.length < 2000 || !text.includes('</html>')) return null;
    return text;
  } catch (e) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const htmlText = await fetchValidHtmlText('reload', 12000);
    if (!htmlText) {
      throw new Error('Loody shell precache failed');
    }
    const cache = await caches.open(CACHE_NAME);
    await cache.put(SHELL_KEY, buildCleanHtmlResponse(htmlText));
    await self.skipWaiting();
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

async function revalidateShellInBackground() {
  try {
    const netText = await fetchValidHtmlText('no-cache', 8000);
    if (!netText) return;
    const cache = await caches.open(CACHE_NAME);
    const prevRes = await cache.match(SHELL_KEY);
    const oldText = prevRes ? await prevRes.text() : '';
    if (oldText === netText) return;

    await cache.put(SHELL_KEY, buildCleanHtmlResponse(netText));
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    clients.forEach((client) => {
      try {
        client.postMessage({ type: 'LOODY_HTML_UPDATED' });
      } catch (e) {}
    });
  } catch (e) {
    // Offline or unreachable: keep current cached shell silently
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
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
    if (cached && !cached.redirected) {
      // Never touch or clone `cached` after returning it; background task reads cache independently
      event.waitUntil(revalidateShellInBackground());
      return cached;
    }

    const netText = await fetchValidHtmlText('no-cache', 4500);
    if (netText) {
      const cleanRes = buildCleanHtmlResponse(netText);
      event.waitUntil(cache.put(SHELL_KEY, buildCleanHtmlResponse(netText)));
      return cleanRes;
    }

    return new Response(
      '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:-apple-system,sans-serif;padding:28px;background:#04111B;color:#E6F7FC;line-height:1.6;"><h3>网络暂时连接超时</h3><p style="opacity:.8;font-size:14px;">当前尚未写入离线缓存且服务器暂不可达，点下方按钮重试（你的本机打卡数据安全无损）。</p><button onclick="location.reload()" style="margin-top:10px;padding:9px 16px;border:none;border-radius:10px;background:#7BE5FA;color:#041421;font-weight:700;font-size:14px;">重新加载</button></body>',
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  })());
});
