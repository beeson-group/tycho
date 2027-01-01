import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../../scripts/chrome.mjs';
import { loadConfig } from '../../server/config.ts';
import { startAppServer } from '../../server/http.ts';
import { C, open } from '../../../test/helpers/client.mjs';
import { until } from '../../../test/helpers/session.mjs';
import { written } from '../../../test/helpers/tex.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');
const HOME = 'http://app.decks.test';
const SMALL = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n';
const HASHED = /^\/engine\/(?:fonts\/)?[\w.-]+\.[0-9a-f]{16}\.(?:gz|mjs)$/;

async function started(t, titles, worker = null) {
  const undo = [];
  t.after(async () => {
    for (const step of undo.reverse()) await step();
  });
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-figures-test-'));
  undo.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const texbin = process.env.TYCHO_TALK_TEXBIN;
  process.env.TYCHO_TALK_TEXBIN = dataDir;
  undo.push(() => (texbin === undefined ? delete process.env.TYCHO_TALK_TEXBIN : (process.env.TYCHO_TALK_TEXBIN = texbin)));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0, publicUrl: HOME, deckPort: 0, deckOrigin: 'http://*-deck.decks.test' });
  const running = await startAppServer(config, { log: () => {} });
  undo.push(() => running.close());

  const asked = [];
  const proxy = createServer((req, res) => {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/engine/') || url.pathname.endsWith('/tex-worker.mjs') || url.pathname.endsWith('/figures/job')) asked.push(url);
    if (worker && url.pathname.endsWith('/tex-worker.mjs')) return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(worker);
    const up = request({ host: '127.0.0.1', port: url.origin === HOME ? running.port : running.deckPort, path: url.pathname + url.search, method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  await new Promise((done) => proxy.listen(0, '127.0.0.1', done));
  undo.push(() => new Promise((done) => (proxy.closeAllConnections(), proxy.close(done))));
  const browser = await launch({ offline: false, proxy: `http://127.0.0.1:${proxy.address().port}` });
  undo.push(() => browser.close());

  const call = async (path, { body, cookie = '' } = {}) => fetch(running.url + path, { method: body ? 'POST' : 'GET', headers: { origin: HOME, 'x-slides-app': '1', 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) });
  const signed = await call('/api/auth/dev-login', { body: { login: 'alice', name: 'Alice', isOrgMember: true } });
  const cookie = signed.headers.getSetCookie().find((c) => c.startsWith('slides_session=')).split(';')[0];
  const talks = [];
  for (const title of titles) talks.push((await (await call('/api/projects', { cookie, body: { title, template: 'demo' } })).json()).project);

  const edited = async ({ id }) => {
    const { launchUrl } = await (await call(`/api/projects/${id}/ticket`, { cookie, body: {} })).json();
    const page = await open(browser, `${launchUrl}&edit&session`);
    await page.waitFor(`${C}.figures?.compiler === 'found' && ${C}.figures.uncompiled === 0`, 30_000);
    return page;
  };
  return { running, asked, browser, call, cookie, talks, edited };
}

test('the engine is loaded by the first editor in which a figure is compiled, from one address, and the editor of a second talk reads it from the cache of the browser', { timeout: 120_000 }, async (t) => {
  const { running, asked, browser, call, cookie, talks, edited } = await started(t, ['One', 'Two']);
  const home = await browser.newPage({ width: 1280, height: 800 });
  await home.send('Network.setCookie', { name: 'slides_session', value: cookie.split('=')[1], url: HOME });
  await home.goto(HOME);
  await home.waitFor(`document.querySelectorAll('.tile').length === 2`);
  const compiled = async (page, { id }) => {
    const folder = join(running.pool.projectDir(id), 'tikz');
    const { hash } = written(join(folder, 'cr3bp.js'));
    writeFileSync(join(folder, 'cr3bp.tex'), SMALL);
    await until(() => written(join(folder, 'cr3bp.js')).hash !== hash, 'the figure to be compiled', 60_000);
    assert.deepEqual(await page.evaluate(`({ errors: ${C}.figures.errors, compiles: ${C}.compiles })`), { errors: {}, compiles: true });
  };

  const pages = [await edited(talks[0]), await edited(talks[1])];
  assert.notEqual(...(await Promise.all(pages.map((page) => page.evaluate('location.origin')))));
  assert.deepEqual(asked, [], 'on the home page and in editors without a figure to compile');
  await compiled(pages[0], talks[0]);
  const loaded = asked.filter((url) => url.pathname.startsWith('/engine/'));
  assert.ok(loaded.length > 5);
  assert.equal(new Set(loaded.map(String)).size, loaded.length, 'each file is requested once');
  assert.deepEqual(loaded.filter(({ origin, pathname }) => origin !== HOME || !HASHED.test(pathname)), []);
  asked.length = 0;
  await compiled(pages[1], talks[1]);
  assert.deepEqual(asked.map(({ pathname }) => pathname.split('/').at(-1)), ['job', 'tex-worker.mjs'], 'the requests of the second talk');

  const answer = await call(loaded[0].pathname);
  assert.deepEqual([answer.headers.get('cache-control'), answer.headers.get('access-control-allow-origin')], ['public, max-age=31536000, immutable, no-transform', '*']);
  const bytes = async (method) => {
    const response = await fetch(running.url + loaded[0].pathname, { method });
    return [response.status, (await response.arrayBuffer()).byteLength > 100];
  };
  assert.deepEqual(await bytes('GET'), [200, true]);
  assert.deepEqual(await bytes('HEAD'), [200, false]);
  assert.deepEqual(await bytes('OPTIONS'), [405, false]);
  for (const path of ['../LICENSE', '..%2f..%2fpackage.json', '.%2e/package.json', 'none.gz', '']) assert.equal((await call(`/engine/${path}`)).headers.get('access-control-allow-origin'), null, path);
  const { files } = await (await call(`/api/projects/${talks[0].id}/theme`, { cookie })).json();
  assert.ok(files.includes('theme/tex-worker.mjs'));
  assert.deepEqual(files.filter((path) => /tikz-wasm|\.(?:gz|wasm)$/.test(path)), [], 'the theme that is downloaded into a talk folder');
});

for (const [what, answer, message] of [
  ['larger than 16 MB', `'x'.repeat(17 * 1024 * 1024)`, 'tikz/cr3bp.js would be larger than 16 MB'],
  ['refused with 413', `'é'.repeat(9 * 1024 * 1024)`, 'latex failed without an error in its log'],
]) {
  test(`an answer that is ${what} is given once, the figure ends with a message, and the file of before is kept`, { timeout: 120_000 }, async (t) => {
    const { running, asked, talks, edited } = await started(t, ['One'], `onmessage = ({ data }) => 'job' in data && postMessage({ id: data.id, answer: { light: ${answer} } });`);
    const page = await edited(talks[0]);
    const folder = join(running.pool.projectDir(talks[0].id), 'tikz');
    const before = readFileSync(join(folder, 'cr3bp.js'), 'utf8');
    writeFileSync(join(folder, 'cr3bp.tex'), SMALL);
    await page.waitFor(`!!${C}.figures.errors.cr3bp`, 30_000);
    await new Promise((done) => setTimeout(done, 1000));
    assert.deepEqual(await page.evaluate(`({ errors: ${C}.figures.errors.cr3bp, compiling: ${C}.figures.compiling })`), { errors: [{ file: 'tikz/cr3bp.tex', line: null, message }], compiling: null });
    assert.equal(asked.filter(({ pathname }) => pathname.endsWith('/figures/job')).length, 1);
    assert.equal(readFileSync(join(folder, 'cr3bp.js'), 'utf8'), before);
  });
}
