import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startDeviceServer } from '../../server/device-server.ts';

export const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');

const ends = new WeakMap();

export function atEnd(t, end) {
  if (!ends.has(t)) {
    ends.set(t, []);
    t.after(async () => {
      for (const last of ends.get(t).reverse()) await last();
    });
  }
  ends.get(t).push(end);
}

export function folder(t, name = 'tycho-device-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), name)));
  atEnd(t, () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

export function ask(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      const parts = [];
      res.on('data', (part) => parts.push(part));
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let data = null;
        try {
          data = JSON.parse(text);
        } catch {}
        done({ status: res.statusCode, headers: res.headers, text, data });
      });
    });
    req.on('error', fail);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

export function releases(t) {
  const asked = [];
  const themes = new Map();
  t.mock.method(globalThis, 'fetch', async (url, { signal } = {}) => {
    asked.push(String(url));
    signal?.throwIfAborted();
    const theme = themes.get(String(url));
    return theme ? new Response(theme) : new Response('Not Found', { status: 404 });
  });
  const release = (version, files, sent = (archive) => archive) => {
    const dir = folder(t, 'tycho-release-');
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    const address = `https://github.com/beeson-group/tycho/releases/download/talk-v${version}/tycho-talk-theme-${version}.tar.gz`;
    const names = new Set(Object.keys(files).map((name) => name.split('/')[0]));
    themes.set(address, sent(execFileSync('tar', ['-czf', '-', ...names], { cwd: dir })));
    return address;
  };
  return { asked, release };
}

export async function boot(t, dataDir = folder(t)) {
  const started = await startDeviceServer({ dataDir, repoRoot: REPO_ROOT, userName: 'Ann', log: () => {} });
  let open = true;
  const close = async () => {
    if (open) await started.running.close();
    open = false;
  };
  atEnd(t, close);
  const { origin, key, session, ports, running } = started;
  const as = { host: new URL(origin).host, 'x-tycho-app': key, cookie: `slides_session=${session}` };
  const send = (method) => (path, body) =>
    ask(ports.home, path, { method, body, headers: { ...as, origin, 'x-slides-app': '1', 'content-type': 'application/json' } });
  const app = { get: (path) => ask(ports.home, path, { headers: as }), post: send('POST'), patch: send('PATCH'), remove: send('DELETE') };
  const talks = async () => (await app.get('/api/projects')).data.projects;
  const create = async (title) => {
    const res = await app.post('/api/projects', { title });
    assert.equal(res.status, 201, res.text);
    return (await talks()).find((p) => p.id === res.data.project.id);
  };
  return { ...started, dataDir, app, talks, create, close, as, running };
}

export function talkIn(parent, name, meta) {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'index.html'),
    '<!doctype html><html><head><title>From the page</title></head><body><div class="reveal"><div class="slides"><section><h2>One</h2></section></div></div></body></html>\n',
  );
  if (meta) writeFileSync(join(dir, 'project.json'), `${JSON.stringify(meta)}\n`);
  return dir;
}
