import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { launch } from '../../scripts/chrome.mjs';
import { open } from '../../test/helpers/client.mjs';
import { DIR, copySlide, pasteSlides, pasted, render, withOrigin } from '../../test/helpers/cross-deck.mjs';
import { answer, compiled, DRAWING, figureTag, filesIn, plotOf, put, shown, slideWith } from '../../test/helpers/copied-figures.mjs';
import { until } from '../../test/helpers/session.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const IMAGE = readFileSync(join(ROOT, DIR, 'a', 'figs', 'orbit.png'));
const FOLDER = 'dialog.beeson-edit-dialog.deck-folder';
const TITLE = 'A slide with an image of project A';

async function call(base, path, { method = 'GET', cookie, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...(method === 'GET' ? {} : { origin: base, 'x-slides-app': '1', 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { data: await res.json(), setCookie: res.headers.getSetCookie() };
}

async function proxyTo(undo, port) {
  const proxy = createServer((req, res) => {
    const url = new URL(req.url);
    const up = request({ host: '127.0.0.1', port, path: url.pathname + url.search, method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  await new Promise((done) => proxy.listen(0, '127.0.0.1', done));
  undo.push(() => new Promise((done) => (proxy.closeAllConnections(), proxy.close(done))));
  return `http://127.0.0.1:${proxy.address().port}`;
}

async function deck(browser, running, cookie, project) {
  const { launchUrl } = (await call(running.url, `/api/projects/${project.id}/ticket`, { method: 'POST', cookie })).data;
  return open(browser, `${launchUrl}&edit&session`);
}

const figuresOf = (dataDir, project) => {
  const dir = join(dataDir, 'projects', project.id, 'figures');
  return existsSync(dir) ? readdirSync(dir).filter((f) => readFileSync(join(dir, f)).equals(IMAGE)) : [];
};

async function app(t) {
  const undo = [];
  t.after(async () => {
    for (const step of undo.reverse()) await step();
  });
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-grant-'));
  undo.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0, deckPort: 0, deckOrigin: 'http://*.decks.test' });
  const running = await startAppServer(config, { log: () => {} });
  undo.push(() => running.close());
  const login = await call(running.url, '/api/auth/dev-login', { method: 'POST', body: { login: 'claudio', name: 'Claudio', isOrgMember: true } });
  const cookie = login.setCookie.find((c) => c.startsWith('slides_session=')).split(';')[0];
  const project = async (title) => (await call(running.url, '/api/projects', { method: 'POST', cookie, body: { title } })).data.project;
  const [a, b] = [await project('Alpha'), await project('Beta')];
  const browser = await launch({ offline: false, proxy: await proxyTo(undo, running.deckPort) });
  undo.push(() => browser.close());
  return { running, cookie, a, b, browser, dirOf: (p) => join(dataDir, 'projects', p.id) };
}

test('a slide with a figure of one project brings its figure and its data into another through a copy grant, and never shows the figure of this project once the other cannot be read', { timeout: 240_000 }, async (t) => {
  const { running, cookie, a, b, browser, dirOf } = await app(t);
  const [from, into] = [dirOf(a), dirOf(b)];
  put(from, { 'data/figure.csv': 'x,y\n0,1\n', 'tikz/figure.tex': plotOf('data/figure.csv') });
  compiled(from, 'figure', 'plot-a', ['data/figure.csv']);
  put(into, { 'data/figure.csv': 'x,y\n5,5\n', 'tikz/figure.tex': DRAWING });
  compiled(into, 'figure', 'figure-b');
  const slides = (dir, text) => writeFileSync(join(dir, 'index.html'), readFileSync(join(dir, 'index.html'), 'utf8').replace(/<section[\s>]/, (at) => `${text}\n\n${at}`));
  slides(from, slideWith(TITLE, figureTag('figure')));
  slides(into, slideWith('A slide of project B', figureTag('figure')));
  const own = ['tikz/figure.tex', 'data/figure.csv'].map((rel) => [rel, readFileSync(join(into, rel), 'utf8')]);

  const pageA = await deck(browser, running, cookie, a);
  const text = await copySlide(pageA, TITLE);
  await pageA.waitFor(`performance.getEntriesByType('resource').some((e) => e.name.endsWith('/p/${a.id}/.copy') && e.responseStatus === 204)`, 30_000);
  await pageA.close();
  const page = await deck(browser, running, cookie, b);
  await pasteSlides(page, 'A slide of project B', text);
  await pasted(page, 60_000);
  assert.equal(await page.evaluate(`!!document.querySelector('${FOLDER}')`), false);
  await page.waitFor(`${shown(TITLE)}[0] === 'figure-2 plot-a-dark'`, 20_000);
  assert.deepEqual(await page.evaluate(shown('A slide of project B')), ['figure figure-b-dark']);
  for (const [rel, text] of own) assert.equal(readFileSync(join(into, rel), 'utf8'), text, rel);
  assert.equal(readFileSync(join(into, 'data/figure-2.csv'), 'utf8'), 'x,y\n0,1\n');
  const files = filesIn(into, 'tikz', 'data');

  await call(running.url, `/api/projects/${a.id}`, { method: 'DELETE', cookie });
  await pasteSlides(page, 'A slide of project B', text);
  await answer(page, 'Paste Without Files');
  await pasted(page, 60_000);
  assert.deepEqual(await page.evaluate(shown(TITLE)), ['figure-3 figure figure-3 is not compiled: run npm run tex', 'figure-2 plot-a-dark']);
  assert.deepEqual(filesIn(into, 'tikz', 'data'), files);
});

test(
  'a slide copied in one project of the web app and pasted in another brings its image through a copy grant, without a folder picker',
  { timeout: 240_000 },
  async (t) => {
    const undo = [];
    t.after(async () => {
      for (const step of undo.reverse()) await step();
    });
    const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-grant-'));
    undo.push(() => rmSync(dataDir, { recursive: true, force: true }));
    const config = loadConfig(
      {},
      {
        port: 0,
        host: '127.0.0.1',
        repoRoot: ROOT,
        dataDir,
        devAuth: true,
        secureCookies: false,
        idleEvictMs: 0,
        deckPort: 0,
        deckOrigin: 'http://*.decks.test',
      },
    );
    const running = await startAppServer(config, { log: () => {} });
    undo.push(() => running.close());
    const login = await call(running.url, '/api/auth/dev-login', { method: 'POST', body: { login: 'claudio', name: 'Claudio', isOrgMember: true } });
    const cookie = login.setCookie.find((c) => c.startsWith('slides_session=')).split(';')[0];
    const a = (await call(running.url, '/api/projects', { method: 'POST', cookie, body: { title: 'Alpha' } })).data.project;
    const b = (await call(running.url, '/api/projects', { method: 'POST', cookie, body: { title: 'Beta' } })).data.project;
    const folderA = join(dataDir, 'projects', a.id);
    writeFileSync(join(folderA, 'figures', 'orbit.png'), IMAGE);
    const deckA = readFileSync(join(folderA, 'index.html'), 'utf8');
    writeFileSync(join(folderA, 'index.html'), deckA.replace('<h2>First slide</h2>', `<h2>${TITLE}</h2>\n  <img src="figures/orbit.png" alt="An orbit">`));

    const browser = await launch({ offline: false, proxy: await proxyTo(undo, running.deckPort) });
    undo.push(() => browser.close());
    const pageA = await deck(browser, running, cookie, a);
    const text = await copySlide(pageA, TITLE);
    const grant = JSON.parse(text.match(/<!--beeson-origin (.*?)-->/s)[1]).grant;
    assert.match(grant, /^[0-9a-f]{32}$/);
    await pageA.waitFor(`performance.getEntriesByType('resource').some((e) => e.name.endsWith('/p/${a.id}/.copy') && e.responseStatus === 204)`, 30_000);
    const pageB = await deck(browser, running, cookie, b);
    await pageA.close();
    await pasteSlides(pageB, 'First slide', text);
    await pasted(pageB, 60_000);
    assert.equal(await pageB.evaluate(`!!document.querySelector('${FOLDER}')`), false);
    assert.match(await render(pageB), /<img src="figures\/orbit\.png" alt="An orbit">/);
    await until(() => figuresOf(dataDir, b).length > 0, 'the image to reach the folder of project B', 60_000);
    assert.deepEqual(figuresOf(dataDir, b), ['orbit.png']);

    await pasteSlides(
      pageB,
      'First slide',
      withOrigin(text, (o) => ({ ...o, grant: undefined })),
    );
    await pageB.waitFor(`!!document.querySelector('${FOLDER}[open]')`, 30_000);
    await pageB.evaluate(`[...document.querySelectorAll('${FOLDER} button')].find((x) => x.textContent === 'Paste Without Files').click()`);
    await pasted(pageB);
    assert.deepEqual(figuresOf(dataDir, b), ['orbit.png']);
  },
);
