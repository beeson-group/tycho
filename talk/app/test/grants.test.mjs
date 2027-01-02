import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { figureScript } from '../../scripts/figures.mjs';
import { loadConfig } from '../server/config.ts';
import { CopyGrants, GRANT_PATHS, USER_GRANTS } from '../server/grants.ts';
import { startAppServer } from '../server/http.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const DAY = 24 * 60 * 60 * 1000;
const IMAGE = Buffer.from('an image of project A');

async function boot(t, grants) {
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-grants-'));
  const config = loadConfig(
    {},
    {
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      dataDir,
      devAuth: true,
      secureCookies: false,
      idleEvictMs: 0,
      deckPort: 0,
      deckOrigin: 'http://*.decks.test',
    },
  );
  const running = await startAppServer(config, { log: () => {}, grants });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { running, dataDir };
}

async function call(base, path, { method = 'GET', cookie, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    headers: { ...(cookie ? { cookie } : {}), ...(method === 'GET' ? {} : { origin: base, 'x-slides-app': '1', 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data, setCookie: res.headers.getSetCookie?.() ?? [] };
}

function hostReq(port, host, path, { method = 'GET', cookie, origin, body } = {}) {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const headers = { host, ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) };
  if (payload) Object.assign(headers, { 'content-type': 'application/json', 'content-length': String(payload.length) });
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, setCookie: res.headers['set-cookie'] ?? [], bytes: Buffer.concat(chunks) }));
    });
    req.on('error', fail);
    req.end(payload);
  });
}

const labelOf = (projectId) => createHash('sha256').update(projectId).digest('hex').slice(0, 32);
const hostOf = (project) => `${labelOf(project.id)}.decks.test`;

async function person(running, login) {
  const res = await call(running.url, '/api/auth/dev-login', { method: 'POST', body: { login, name: login, isOrgMember: true } });
  return { cookie: res.setCookie.find((c) => c.startsWith('slides_session=')).split(';')[0], id: res.data.user.id };
}

async function project(running, owner, title) {
  return (await call(running.url, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title } })).data.project;
}

async function deckCookie(running, who, p) {
  const { launchUrl } = (await call(running.url, `/api/projects/${p.id}/ticket`, { method: 'POST', cookie: who.cookie })).data;
  const url = new URL(launchUrl);
  const landed = await hostReq(running.deckPort, hostOf(p), url.pathname + url.search);
  assert.equal(landed.status, 302);
  return landed.setCookie[0].split(';')[0];
}

const grantOf = (running, p, cookie, body) =>
  hostReq(running.deckPort, hostOf(p), `/p/${p.id}/.copy`, { method: 'POST', cookie, origin: `http://${hostOf(p)}`, body });
const read = (running, p, cookie, grant, path) => hostReq(running.deckPort, hostOf(p), `/p/${p.id}/.copy/${grant}/${encodeURIComponent(path)}`, { cookie });
const number = () => createHash('sha256').update(String(Math.random())).digest('hex').slice(0, 32);

test('a copy grant gives the files of the copied slides to the same person in another project, and to nobody else', async (t) => {
  let now = Date.now();
  const { running, dataDir } = await boot(t, new CopyGrants(() => now));
  const claudio = await person(running, 'claudio');
  const jannik = await person(running, 'jannik');
  const a = await project(running, claudio, 'Alpha');
  const b = await project(running, claudio, 'Beta');
  const j = await project(running, jannik, 'Gamma');
  mkdirSync(join(dataDir, 'projects', a.id, 'media'), { recursive: true });
  writeFileSync(join(dataDir, 'projects', a.id, 'media', 'orbit 1.png'), IMAGE);
  writeFileSync(join(dataDir, 'projects', a.id, 'media', 'other.png'), IMAGE);
  writeFileSync(join(dataDir, 'secret.txt'), 'a file outside the projects');
  const [cookieA, cookieB, cookieJ] = [await deckCookie(running, claudio, a), await deckCookie(running, claudio, b), await deckCookie(running, jannik, j)];

  const grant = number();
  const path = 'media/orbit%201.png';
  assert.equal((await grantOf(running, a, cookieA, { grant, paths: [path, 'media/none.png', '../../secret.txt', '.session/state.json'] })).status, 204);

  const got = await read(running, b, cookieB, grant, path);
  assert.equal(got.status, 200);
  assert.deepEqual(got.bytes, IMAGE);
  assert.equal(got.headers['cache-control'], 'no-store');
  assert.equal(got.headers['content-type'], 'image/png');

  const refused = [
    ['another person', read(running, j, cookieJ, grant, path)],
    ['a path outside the grant', read(running, b, cookieB, grant, 'media/other.png')],
    ['a path of the grant that is not a file', read(running, b, cookieB, grant, 'media/none.png')],
    ['a path that leaves the project', read(running, b, cookieB, grant, '../../secret.txt')],
    ['a path into a hidden folder', read(running, b, cookieB, grant, '.session/state.json')],
    ['an unknown number', read(running, b, cookieB, number(), path)],
    ['a number that is not one', read(running, b, cookieB, 'x', path)],
  ];
  for (const [what, answer] of refused) {
    const r = await answer;
    assert.equal(r.status, 404, what);
    assert.deepEqual(JSON.parse(r.bytes.toString()), { error: 'not found' }, what);
  }
  assert.equal((await hostReq(running.deckPort, hostOf(b), `/p/${b.id}/.copy/${grant}/${encodeURIComponent(path)}`)).status, 401);
  assert.equal((await grantOf(running, a, undefined, { grant: number(), paths: [path] })).status, 401);

  const forged = await hostReq(running.deckPort, hostOf(a), `/p/${a.id}/.copy`, {
    method: 'POST',
    cookie: cookieA,
    origin: `http://${hostOf(b)}`,
    body: { grant: number(), paths: [path] },
  });
  assert.equal(forged.status, 403);
  const taken = await grantOf(running, j, cookieJ, { grant, paths: ['index.html'] });
  assert.equal(taken.status, 404);
  assert.equal((await read(running, b, cookieB, grant, path)).status, 200);
  for (const body of [
    { grant: 'short', paths: [path] },
    { grant: number(), paths: 'media/x.png' },
    { grant: number(), paths: [7] },
    { grant: number(), paths: Array.from({ length: GRANT_PATHS + 1 }, (_, i) => `m/${i}.png`) },
  ]) {
    assert.equal((await grantOf(running, a, cookieA, body)).status, 404, JSON.stringify(body).slice(0, 80));
  }

  now += DAY - 1000;
  assert.equal((await read(running, b, cookieB, grant, path)).status, 200);
  now += 2000;
  assert.equal((await read(running, b, cookieB, grant, path)).status, 404);
});

test('a copy grant is refused once its maker can no longer read the source project', async (t) => {
  const { running, dataDir } = await boot(t, new CopyGrants());
  const claudio = await person(running, 'claudio');
  const jannik = await person(running, 'jannik');
  const a = await project(running, claudio, 'Alpha');
  const j = await project(running, jannik, 'Gamma');
  mkdirSync(join(dataDir, 'projects', a.id, 'media'), { recursive: true });
  writeFileSync(join(dataDir, 'projects', a.id, 'media', 'orbit.png'), IMAGE);
  await call(running.url, `/api/projects/${a.id}/shares`, { method: 'POST', cookie: claudio.cookie, body: { login: 'jannik', role: 'viewer' } });
  await call(running.url, `/api/projects/${a.id}/invite/respond`, { method: 'POST', cookie: jannik.cookie, body: { action: 'accept' } });
  const [cookieA, cookieJ] = [await deckCookie(running, jannik, a), await deckCookie(running, jannik, j)];
  const grant = number();
  assert.equal((await grantOf(running, a, cookieA, { grant, paths: ['media/orbit.png'] })).status, 204);
  assert.equal((await read(running, j, cookieJ, grant, 'media/orbit.png')).status, 200);
  assert.equal((await call(running.url, `/api/projects/${a.id}/shares/${jannik.id}`, { method: 'DELETE', cookie: claudio.cookie })).status, 200);
  assert.equal((await read(running, j, cookieJ, grant, 'media/orbit.png')).status, 404);
});

test('the grants of one person are bounded, and the oldest is dropped first', () => {
  const grants = new CopyGrants();
  const made = Array.from({ length: USER_GRANTS + 1 }, () => number());
  for (const g of made) assert.equal(grants.add(g, 'u', 'p', ['media/a.png']), true);
  assert.equal(grants.find(made[0], 'u', 'media/a.png'), null);
  assert.equal(grants.find(made[1], 'u', 'media/a.png'), 'p');
  assert.equal(grants.find(made.at(-1), 'u', 'media/a.png'), 'p');
  assert.equal(grants.find(made.at(-1), 'v', 'media/a.png'), null);
});

test('a copy grant of a figure also gives the files that the figure reads, and no other file of its project', async (t) => {
  const { running, dataDir } = await boot(t);
  const claudio = await person(running, 'claudio');
  const a = await project(running, claudio, 'Alpha');
  const b = await project(running, claudio, 'Beta');
  const dir = join(dataDir, 'projects', a.id);
  const files = {
    'tikz/plot.tex': '\\addplot table {data/plot.csv}; \\addplot table {../secret.csv}; \\addplot table {index.html};',
    'tikz/plot.js': figureScript('plot', { hash: 'abc', inputs: ['tikz/arrows.tex', 'project.json', 'tikz/other.js'], dark: '<svg/>', light: '<svg/>' }),
    'tikz/arrows.tex': '% arrows',
    'tikz/other.tex': '% other',
    'tikz/other.js': '% other',
    'data/plot.csv': '0,1',
    'data/other.csv': '0,2',
    'preamble.tex': '% preamble',
  };
  for (const folder of ['tikz', 'data']) mkdirSync(join(dir, folder), { recursive: true });
  for (const [rel, text] of Object.entries(files)) writeFileSync(join(dir, rel), text);
  const [cookieA, cookieB] = [await deckCookie(running, claudio, a), await deckCookie(running, claudio, b)];
  const grant = number();
  assert.equal((await grantOf(running, a, cookieA, { grant, paths: ['tikz/plot.tex', 'tikz/plot.js'] })).status, 204);
  for (const rel of ['tikz/plot.tex', 'tikz/plot.js', 'tikz/arrows.tex', 'data/plot.csv', 'preamble.tex']) {
    const got = await read(running, b, cookieB, grant, rel);
    assert.equal(got.status, 200, rel);
    assert.equal(got.bytes.toString(), files[rel], rel);
  }
  for (const rel of ['tikz/other.tex', 'tikz/other.js', 'data/other.csv', 'index.html', 'project.json', '../secret.csv', 'references.bib']) assert.equal((await read(running, b, cookieB, grant, rel)).status, 404, rel);
});
