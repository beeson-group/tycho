const PREFIX = 'tycho-talk-';
const FORMER_PREFIX = 'beeson-slides-';
const SHELL_CACHE = `${PREFIX}shell-v3`;
const SHELL_URLS = ['/index.html', '/manifest.webmanifest', '/api/config', '/brand/favicon-192x192.png'];

const noStore = (res) => /no-store/i.test(res.headers.get('Cache-Control') || '');
const storable = (res) => res.ok && res.type === 'basic' && !noStore(res);

function publicShell(pathname) {
  return pathname === '/' || pathname === '/index.html' || pathname === '/manifest.webmanifest';
}

function networkOnly(pathname) {
  return pathname.startsWith('/api/') || pathname.startsWith('/landing/') || pathname.startsWith('/p/') || pathname.startsWith('/s/');
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => Promise.all(SHELL_URLS.map((u) => fetch(u, { cache: 'no-store' }).then((res) => (storable(res) ? cache.put(u, res) : undefined)).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => (k.startsWith(PREFIX) || k.startsWith(FORMER_PREFIX)) && k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(event) {
  const req = event.request;
  try {
    const res = await fetch(req);
    const cache = await caches.open(SHELL_CACHE);
    const copy = res.clone();
    event.waitUntil((storable(copy) ? cache.put(req, copy) : cache.delete(req)).catch(() => {}));
    return res;
  } catch (e) {
    const hit = await (await caches.open(SHELL_CACHE)).match(req);
    if (hit) return hit;
    throw e;
  }
}

async function cacheFirst(event) {
  const req = event.request;
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (storable(res)) event.waitUntil(cache.put(req, res.clone()).catch(() => {}));
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('Range')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  if (path.startsWith('/assets/') || path.startsWith('/brand/')) {
    event.respondWith(cacheFirst(event));
    return;
  }
  if (path === '/api/config' || path === '/manifest.webmanifest') {
    event.respondWith(networkFirst(event));
    return;
  }
  if (networkOnly(path)) return;
  if (req.mode === 'navigate' || publicShell(path)) {
    event.respondWith(
      fetch(req).then(
        (res) => {
          if (req.mode === 'navigate' && storable(res) && (res.headers.get('Content-Type') || '').startsWith('text/html')) {
            const copy = res.clone();
            event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy)).catch(() => {}));
          }
          return res;
        },
        async () => {
          const cache = await caches.open(SHELL_CACHE);
          return (await cache.match(req)) || (await cache.match('/index.html')) || Response.error();
        },
      ),
    );
  }
});
