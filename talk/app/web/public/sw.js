const SHELL_CACHE = 'beeson-slides-shell-v1';
const PROJECT_CACHE = 'beeson-slides-projects-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(['/', '/index.html', '/manifest.webmanifest'])).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE && k !== PROJECT_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'CACHE_PROJECT' && Array.isArray(data.urls)) {
    event.waitUntil(
      caches.open(PROJECT_CACHE).then(async (cache) => {
        for (const url of data.urls) {
          try {
            const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
            if (res.ok) await cache.put(url, res.clone());
          } catch {}
        }
      }),
    );
  } else if (data.type === 'EVICT_PROJECT' && typeof data.prefix === 'string') {
    event.waitUntil(
      caches.open(PROJECT_CACHE).then(async (cache) => {
        const requests = await cache.keys();
        await Promise.all(requests.filter((r) => new URL(r.url).pathname.startsWith(data.prefix)).map((r) => cache.delete(r)));
      }),
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/.session/')) return;
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/projects' || url.pathname === '/api/auth/me') {
      event.respondWith(
        fetch(req)
          .then((res) => {
            if (res.ok) {
              const copy = res.clone();
              void caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => caches.match(req)),
      );
    }
    return;
  }
  if (url.pathname.startsWith('/p/')) {
    const isAsset = /\/(?:theme|brand)\//.test(url.pathname);
    event.respondWith(
      isAsset
        ? caches.match(req).then(
            (cached) =>
              cached ||
              fetch(req).then((res) => {
                if (res.ok) {
                  const copy = res.clone();
                  void caches.open(PROJECT_CACHE).then((c) => c.put(req, copy));
                }
                return res;
              }),
          )
        : fetch(req)
            .then((res) => {
              if (res.ok) {
                const copy = res.clone();
                void caches.open(PROJECT_CACHE).then((c) => c.put(req, copy));
              }
              return res;
            })
            .catch(() => caches.match(req)),
    );
    return;
  }
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          void caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('/index.html'))),
  );
});
