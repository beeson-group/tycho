import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { openProject } from '../theme/edit.mjs';
import { clean, open, TALK } from './helpers/client.mjs';
import { copySlide, pasteSlides, pasted } from './helpers/cross-deck.mjs';
import { until } from './helpers/session.mjs';

const VIEWER = readFileSync('index.html', 'utf8').match(/<tycho-viewer[^]*?<\/tycho-viewer>/)[0];
const TYCHO = '<script src="theme/vendor/tycho/tycho.js"></script>\n</head>';
const DECK = TALK.replace('</head>', TYCHO).replace('  <p>Second slide</p>', () => `  ${VIEWER}`);
const EMPTY = TALK.replace('</head>', TYCHO);
const DISPLAYED = `[...document.querySelectorAll('tycho-viewer')].every((v) => v.state && v.shadowRoot.querySelector('canvas'))`;
const EMBEDDED = `document.querySelectorAll('script[data-tycho]').length`;

async function project(t, deck) {
  const root = mkdtempSync(join(tmpdir(), 'slides-embedded-page-'));
  const file = join(root, 'index.html');
  writeFileSync(file, deck);
  const session = openProject({ root, managed: true, overlays: { theme: resolve('theme'), brand: resolve('brand') } });
  const asked = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const at = req.url.indexOf('?');
    const path = at < 0 ? req.url : req.url.slice(0, at);
    if (path.includes('/@file/')) asked.push(path);
    const role = path.startsWith('/s/') ? 'show' : 'owner';
    const caller = { userId: role, name: 'Ann', role, direct: true };
    const request = { method: req.method, path, query: at < 0 ? '' : req.url.slice(at + 1), headers: req.headers, body: Buffer.concat(chunks), direct: true };
    const { status, headers, body } = await session.handle(request, path.replace(/^\/[ps]\/1\//, ''), caller);
    res.writeHead(status, headers);
    res.end(body === undefined ? undefined : typeof body === 'object' && !Buffer.isBuffer(body) ? readFileSync(body.file).subarray(body.start, body.end + 1) : body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await session.close();
    rmSync(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { file, asked, edit: `${base}/p/1/index.html?edit&session`, show: `${base}/s/1/index.html` };
}

test('a scene of the web app is displayed from its files, a copy of it is whole in another talk, and a later visit sends no file', { timeout: 180_000 }, async (t) => {
  const [a, b] = [await project(t, DECK), await project(t, EMPTY)];
  const browser = await launch({ offline: false });
  t.after(() => browser.close());

  const pageA = await open(browser, a.edit);
  assert.equal(await pageA.evaluate(EMBEDDED), 0);
  await pageA.waitFor(DISPLAYED, 30_000);
  assert.equal(new Set(a.asked).size, 2);
  const copy = await copySlide(pageA, 'Two');
  assert.ok(copy.includes(VIEWER), 'the copy has the whole scene');
  clean(pageA);

  const pageB = await open(browser, b.edit);
  await pasteSlides(pageB, 'One', copy);
  await pasted(pageB, 60_000);
  await until(() => readFileSync(b.file, 'utf8').includes(VIEWER), 'the whole scene in index.html of the other talk');
  await pageB.waitFor(`document.querySelector('tycho-viewer') && ${DISPLAYED}`, 30_000);
  await pageA.close();
  const asked = a.asked.length;
  const later = await open(browser, a.edit);
  await later.waitFor(DISPLAYED, 30_000);
  assert.equal(a.asked.length, asked, 'the files are kept by the browser');
  clean(later);
  assert.equal(readFileSync(a.file, 'utf8'), DECK);
});

test('a scene behind a show link is displayed on a phone from its files', { timeout: 120_000 }, async (t) => {
  const a = await project(t, DECK);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 390, height: 844, mobile: true });
  await page.goto(`${a.show}#/1`);
  await page.waitFor(`document.querySelector('tycho-viewer') && ${DISPLAYED}`, 30_000);
  assert.equal(await page.evaluate(EMBEDDED), 0);
  assert.equal(new Set(a.asked).size, 2);
  clean(page);
});
