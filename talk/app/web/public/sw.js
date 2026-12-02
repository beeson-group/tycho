const PREFIX = 'beeson-slides-';
const VERSION = 'v2';
const SHELL_CACHE = `${PREFIX}shell-${VERSION}`;
const USER_PREFIX = `${PREFIX}user-`;
const MAX_PROJECTS = 4;
const SAVED_KEY = '/__beeson-saved-projects';
const SHELL_URLS = ['/', '/index.html', '/manifest.webmanifest', '/api/config'];

const userCacheName = (key) => `${USER_PREFIX}${key}-${VERSION}`;
const noStore = (res) => /no-store/i.test(res.headers.get('Cache-Control') || '');
const storable = (res) => res.ok && res.type === 'basic' && !noStore(res);
const projectPrefix = (id) => `/p/${encodeURIComponent(id)}/`;
const generations = new Map();
const generation = (id) => generations.get(id) || 0;
const bump = (id) => generations.set(id, generation(id) + 1);

async function putUnlessStale(cache, req, res, id, mark) {
  if (generation(id) !== mark) return false;
  await cache.put(req, res);
  if (generation(id) === mark) return true;
  await cache.delete(req);
  return false;
}

function projectOf(pathname) {
  const m = /^\/p\/([^/]+)\//.exec(pathname) || /^\/api\/projects\/([^/]+)$/.exec(pathname);
  return m ? decodeURIComponent(m[1]) : null;
}

function excluded(pathname) {
  return (
    pathname.startsWith('/s/') ||
    pathname.includes('/.session/') ||
    pathname.endsWith('/.auth') ||
    pathname.startsWith('/api/auth/') ||
    pathname.startsWith('/api/admin/')
  );
}

function publicShell(pathname) {
  return pathname === '/' || pathname === '/index.html' || pathname === '/manifest.webmanifest' || pathname === '/api/config' || pathname.startsWith('/assets/') || pathname.startsWith('/brand/');
}

async function userCache() {
  const names = await caches.keys();
  const name = names.find((n) => n.startsWith(USER_PREFIX) && n.endsWith(`-${VERSION}`));
  return name ? caches.open(name) : null;
}

async function deleteUserCaches(except) {
  const names = await caches.keys();
  await Promise.all(names.filter((n) => n.startsWith(USER_PREFIX) && n !== except).map((n) => caches.delete(n)));
}

async function savedProjects(cache) {
  const hit = await cache.match(SAVED_KEY);
  if (!hit) return [];
  try {
    const list = await hit.json();
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

async function writeSaved(cache, list) {
  await cache.put(SAVED_KEY, new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json' } }));
}

async function deleteProjectEntries(cache, id) {
  bump(id);
  const prefix = projectPrefix(id);
  const meta = `/api/projects/${encodeURIComponent(id)}`;
  const requests = await cache.keys();
  await Promise.all(
    requests
      .filter((r) => {
        const path = new URL(r.url).pathname;
        return path === meta || path.startsWith(prefix);
      })
      .map((r) => cache.delete(r)),
  );
}

async function touchProject(cache, id) {
  const list = [id, ...(await savedProjects(cache)).filter((x) => x !== id)];
  const kept = list.slice(0, MAX_PROJECTS);
  for (const old of list.slice(MAX_PROJECTS)) await deleteProjectEntries(cache, old);
  await writeSaved(cache, kept);
}

async function forgetProject(cache, id) {
  await deleteProjectEntries(cache, id);
  await writeSaved(cache, (await savedProjects(cache)).filter((x) => x !== id));
}

async function prefetch(id, urls) {
  const cache = await userCache();
  if (!cache) return { ok: false, count: 0, error: 'Sign in again to save projects for offline use.' };
  const prefix = projectPrefix(id);
  const wanted = [];
  for (const raw of urls) {
    if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//')) continue;
    const url = new URL(raw, self.location.origin);
    if (url.origin !== self.location.origin || !url.pathname.startsWith(prefix) || excluded(url.pathname)) continue;
    wanted.push(url.pathname + url.search);
  }
  if (!wanted.length) return { ok: false, count: 0, error: 'Nothing of this project can be saved for offline use.' };
  await touchProject(cache, id);
  const mark = generation(id);
  let count = 0;
  let failed = 0;
  for (const path of wanted) {
    try {
      const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
      if (res.status === 401 || res.status === 403) {
        await forgetProject(cache, id);
        return { ok: false, count: 0, error: 'The server refused this project, so its offline copy was removed.' };
      }
      if (storable(res)) {
        if (await putUnlessStale(cache, path, res, id, mark)) count++;
        else failed++;
      } else if (res.status === 404 && path.startsWith(`${prefix}theme/`)) continue;
      else if (!res.ok || !noStore(res)) failed++;
    } catch {
      failed++;
    }
  }
  return failed ? { ok: false, count, error: `${failed} of ${wanted.length} files could not be saved.` } : { ok: true, count };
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
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(PREFIX) && k !== SHELL_CACHE && !(k.startsWith(USER_PREFIX) && k.endsWith(`-${VERSION}`)))
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function handleMessage(data) {
  if (data.type === 'SET_USER' && typeof data.key === 'string' && /^[\w-]{8,128}$/.test(data.key)) {
    const name = userCacheName(data.key);
    await deleteUserCaches(name);
    await caches.open(name);
    return { ok: true };
  }
  if (data.type === 'CLEAR_USER_CACHES') {
    await deleteUserCaches(null);
    return { ok: true };
  }
  if (data.type === 'PREFETCH_PROJECT' && typeof data.projectId === 'string' && Array.isArray(data.urls)) {
    return prefetch(data.projectId, data.urls);
  }
  if ((data.type === 'EVICT_PROJECT' || data.type === 'CLEAR_PROJECT') && typeof data.projectId === 'string') {
    bump(data.projectId);
    const cache = await userCache();
    if (cache) {
      if (data.type === 'EVICT_PROJECT') await forgetProject(cache, data.projectId);
      else await deleteProjectEntries(cache, data.projectId);
    }
    return { ok: true };
  }
  return { ok: false, error: 'unknown message' };
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object' || event.origin !== self.location.origin) return;
  const port = event.ports && event.ports[0];
  event.waitUntil(
    handleMessage(data)
      .catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))
      .then((answer) => port && port.postMessage(answer)),
  );
});

async function networkFirst(event, cacheFor) {
  const req = event.request;
  const path = new URL(req.url).pathname;
  const project = projectOf(path);
  const mark = generation(project);
  try {
    const res = await fetch(req);
    const denied = res.status === 401 || res.status === 403;
    const gone = project !== null && (denied || (res.status === 404 && path.startsWith('/api/')));
    if (gone) bump(project);
    const cache = await cacheFor();
    if (cache) {
      const copy = res.clone();
      const write = storable(copy)
        ? putUnlessStale(cache, req, copy, project, mark)
        : gone
          ? forgetProject(cache, project)
          : denied || res.status === 404 || noStore(copy)
            ? cache.delete(req)
            : Promise.resolve();
      event.waitUntil(write.catch(() => {}));
    }
    return res;
  } catch (e) {
    const cache = await cacheFor();
    const hit = cache && (await cache.match(req));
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

async function savedCache(id) {
  const cache = await userCache();
  if (!cache || !(await savedProjects(cache)).includes(id)) return null;
  return cache;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || excluded(url.pathname)) return;
  const path = url.pathname;
  if (path.startsWith('/assets/') || path.startsWith('/brand/')) {
    event.respondWith(cacheFirst(event));
    return;
  }
  if (path === '/api/config' || path === '/manifest.webmanifest') {
    event.respondWith(networkFirst(event, () => caches.open(SHELL_CACHE)));
    return;
  }
  if (path === '/api/projects' || /^\/api\/projects\/[^/]+$/.test(path)) {
    event.respondWith(networkFirst(event, userCache));
    return;
  }
  if (path.startsWith('/api/')) return;
  const project = projectOf(path);
  if (project !== null) {
    event.respondWith(networkFirst(event, () => savedCache(project)));
    return;
  }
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
