import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { entries } from '../../test/helpers/zip.mjs';
import { outsideLayout } from '../../src/layout.mjs';
import { dropped, made, moved, renamed, treeOf } from '../web/src/tree.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

async function boot(t, extra = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-tree-'));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0, ...extra });
  const running = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return running;
}

async function call(base, path, { method = 'GET', cookie, body, raw } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(method === 'GET' ? {} : { origin: base, 'x-slides-app': '1' }),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  let data = null;
  try {
    data = JSON.parse(bytes.toString('utf8'));
  } catch {}
  return { status: res.status, data, bytes, headers: res.headers, setCookie: res.headers.getSetCookie() };
}

async function signIn(base, login) {
  const res = await call(base, '/api/auth/dev-login', { method: 'POST', body: { login, name: login, isOrgMember: true } });
  return res.setCookie.find((c) => c.startsWith('slides_session=')).split(';')[0];
}

test('the File Tree makes, moves, renames, deletes, and zips folders only below the five folders, and a viewer only lists and downloads', async (t) => {
  const running = await boot(t);
  const base = running.url;
  const owner = await signIn(base, 'owner');
  const viewer = await signIn(base, 'viewer');
  const project = (await call(base, '/api/projects', { method: 'POST', cookie: owner, body: { title: 'Tree' } })).data.project;
  const api = `/api/projects/${project.id}`;
  await call(base, `${api}/shares`, { method: 'POST', cookie: owner, body: { login: 'viewer', role: 'viewer' } });
  await call(base, `${api}/invite/respond`, { method: 'POST', cookie: viewer, body: { action: 'accept' } });
  const dir = running.pool.projectDir(project.id);
  const png = Buffer.from([137, 80, 78, 71, 1, 2, 3]);

  assert.equal((await call(base, `${api}/files/figures/orbit.png`, { method: 'PUT', cookie: owner, raw: png })).status, 200);
  assert.equal((await call(base, `${api}/folders`, { method: 'POST', cookie: owner, body: { path: 'figures/logos' } })).status, 201);
  assert.ok(existsSync(join(dir, 'figures', 'logos')));
  const listed = await call(base, `${api}/files`, { cookie: viewer });
  assert.ok(listed.data.folders.includes('figures/logos'), listed.data.folders);

  for (const [path, error] of [
    ['figures', 'figures/ is fixed'],
    ['src/demos', 'src/demos/ is fixed'],
    ['media', outsideLayout('media')],
    ['media/a', outsideLayout('media/a')],
    ['src/demos/a', 'A demo is one file in src/demos/'],
  ]) {
    const made = await call(base, `${api}/folders`, { method: 'POST', cookie: owner, body: { path } });
    assert.deepEqual([made.status, made.data.error], [400, error], path);
  }
  assert.equal((await call(base, `${api}/folders`, { method: 'POST', cookie: owner, body: { path: 'figures/logos' } })).status, 409);
  assert.equal((await call(base, `${api}/folders`, { method: 'POST', cookie: owner, body: { path: 'figures/orbit.png' } })).status, 409);
  assert.equal((await call(base, `${api}/folders`, { method: 'POST', cookie: viewer, body: { path: 'figures/other' } })).status, 403);

  assert.equal(
    (await call(base, `${api}/files-rename`, { method: 'POST', cookie: owner, body: { from: 'figures/orbit.png', to: 'figures/logos/orbit.png' } })).status,
    200,
  );
  const outside = await call(base, `${api}/files-rename`, { method: 'POST', cookie: owner, body: { from: 'figures/logos/orbit.png', to: 'media/orbit.png' } });
  assert.deepEqual([outside.status, outside.data.error], [400, outsideLayout('media/orbit.png')]);

  const zip = await call(base, `${api}/zip/figures`, { cookie: viewer });
  assert.equal(zip.status, 200);
  assert.equal(zip.headers.get('content-type'), 'application/zip');
  assert.equal(zip.headers.get('content-disposition'), 'attachment; filename="figures.zip"');
  assert.deepEqual(
    entries(zip.bytes).map((e) => e.name),
    ['figures/logos/orbit.png'],
  );
  assert.equal((await call(base, `${api}/zip/videos`, { cookie: viewer })).status, 404);
  assert.equal((await call(base, `${api}/zip/figures%2F..%2F..`, { cookie: viewer })).status, 400);

  for (const [from, to, status] of [
    ['figures', 'src/figures', 400],
    ['figures/logos', 'figures', 400],
    ['figures/logos', 'src/demos/logos', 400],
    ['figures/logos', 'figures/logos/inner', 400],
    ['figures/logos', 'media/logos', 400],
    ['figures/missing', 'figures/found', 404],
  ]) {
    assert.equal((await call(base, `${api}/folders-rename`, { method: 'POST', cookie: owner, body: { from, to } })).status, status, `${from} to ${to}`);
  }
  assert.equal((await call(base, `${api}/folders-rename`, { method: 'POST', cookie: viewer, body: { from: 'figures/logos', to: 'src/logos' } })).status, 403);
  assert.equal(
    (await call(base, `${api}/folders-rename`, { method: 'POST', cookie: owner, body: { from: 'figures/logos', to: 'src/figures/logos' } })).status,
    200,
  );
  assert.deepEqual(readFileSync(join(dir, 'src', 'figures', 'logos', 'orbit.png')), png);
  assert.equal(existsSync(join(dir, 'figures', 'logos')), false);
  assert.equal((await call(base, `${api}/folders`, { method: 'POST', cookie: owner, body: { path: 'data/runs' } })).status, 201);
  assert.equal((await call(base, `${api}/folders-rename`, { method: 'POST', cookie: owner, body: { from: 'src/figures', to: 'data/runs' } })).status, 409);

  assert.equal((await call(base, `${api}/folders/src`, { method: 'DELETE', cookie: owner })).status, 400);
  assert.equal((await call(base, `${api}/folders/src/figures`, { method: 'DELETE', cookie: viewer })).status, 403);
  assert.equal((await call(base, `${api}/folders/src/figures`, { method: 'DELETE', cookie: owner })).status, 200);
  assert.equal(existsSync(join(dir, 'src', 'figures')), false);
  assert.ok(existsSync(join(dir, 'src')));
});

test('the tree lists the five folders and the folders of src always, hides what is written from a source, and sorts folders before files', () => {
  const files = [
    'index.html',
    'tex.js',
    'preamble.tex',
    'figures/b.png',
    'figures/a/x.png',
    'tikz/cr3bp.tex',
    'tikz/cr3bp.js',
    'theme/beeson.js',
    'media/old.png',
    'references.bib',
  ].map((path) => ({ path, size: 1 }));
  const tree = treeOf(files, ['figures/empty', 'figures/a', 'theme', 'media', 'check']);
  const shape = (nodes) => nodes.map((n) => (n.folder ? [n.name, n.fixed, shape(n.children)] : n.name));
  assert.deepEqual(shape(tree), [
    ['figures', true, [['a', false, ['x.png']], ['empty', false, []], 'b.png']],
    ['videos', true, []],
    ['tikz', true, ['cr3bp.tex']],
    ['data', true, []],
    [
      'src',
      true,
      [
        ['demos', true, []],
        ['backdrops', true, []],
        ['tycho', true, []],
        ['vendor', true, []],
      ],
    ],
    ['media', false, ['old.png']],
    'index.html',
    'preamble.tex',
    'references.bib',
  ]);
});

test('a drop, a move, and a rename in the tree name the path they make or why they are refused', () => {
  assert.deepEqual(dropped('halo.png', null), { path: 'figures/halo.png' });
  assert.deepEqual(dropped('halo.py', 'src/figures'), { path: 'src/figures/halo.py' });
  assert.deepEqual(dropped('preamble.tex', null), { path: 'preamble.tex' });
  assert.deepEqual(dropped('notes.zip', null), { error: 'Choose a folder for notes.zip' });
  assert.deepEqual(dropped('a.js', 'media'), { error: outsideLayout('media/a.js') });
  assert.deepEqual(moved('figures/a.png', 'figures/logos', false), { path: 'figures/logos/a.png' });
  assert.deepEqual(moved('figures/logos', 'src', true), { path: 'src/logos' });
  assert.deepEqual(moved('figures/logos', 'figures/logos/dark', true), { error: 'figures/logos cannot be moved into itself' });
  assert.deepEqual(moved('figures/logos', 'src/demos', true), { error: 'A demo is one file in src/demos/' });
  assert.deepEqual(moved('figures/a.png', 'figures', false), { path: 'figures/a.png' });
  assert.deepEqual(renamed('figures/a.png', 'b.png', false), { path: 'figures/b.png' });
  assert.deepEqual(renamed('figures/logos', 'brand', true), { path: 'figures/brand' });
  assert.deepEqual(renamed('figures/a.png', 'x/b.png', false), { error: 'A name has no /' });
  assert.deepEqual(renamed('figures/a.png', ' ', false), { error: 'Type a name' });
  assert.deepEqual(renamed('figures', 'pics', true), { error: 'figures/ is fixed' });
  assert.deepEqual(made('figures', 'logos', true), { path: 'figures/logos' });
  assert.deepEqual(made('src/demos', 'orbit', true), { error: 'A demo is one file in src/demos/' });
  assert.deepEqual(made('src/demos', 'orbit.js', false), { path: 'src/demos/orbit.js' });
  assert.deepEqual(made('', 'pics', true), { error: outsideLayout('pics') });
  assert.deepEqual(made('', 'halo.py', false), { path: 'src/halo.py' });
  assert.deepEqual(made('', 'notes.zip', false), { error: 'Choose a folder for notes.zip' });
});

async function deckFrame(page, origin) {
  return async (expression) => {
    const { frameTree } = await page.send('Page.getFrameTree', {});
    const frame = (frameTree.childFrames ?? []).map((child) => child.frame).find((f) => f.securityOrigin === origin);
    if (!frame) return undefined;
    const { executionContextId } = await page.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'tree-test' });
    return (await page.send('Runtime.evaluate', { contextId: executionContextId, expression, returnByValue: true })).result.value;
  };
}

async function until(probe, what, ms = 60_000) {
  const end = Date.now() + ms;
  while (!(await probe())) {
    assert.ok(Date.now() < end, what);
    await new Promise((done) => setTimeout(done, 100));
  }
}

const SLIDE = `(() => { const r = document.querySelector('.reveal .slides').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(' '); })()`;
const SWITCH = (label) => `[...document.querySelectorAll('.beeson-session-switch button')].find((b) => b.textContent === '${label}')`;
const NAMES = `[...document.querySelectorAll('.file-tree .row .name')].map((n) => n.textContent)`;
const ROW = (path) => `document.querySelector('.file-tree .row[data-path="${path}"]')`;
const SHOT = '/private/tmp/claude-501/ui-evidence/577';

async function openTalk(page, running, deck, title) {
  await page.goto(`${running.url}/`);
  const id = await page.evaluate(
    `fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ title: '${title}' }) }).then((r) => r.json()).then((d) => d.project.id)`,
  );
  await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  const inDeck = await deckFrame(page, deck);
  await until(
    () => inDeck(`!!document.querySelector('.beeson-session-switch:not([hidden])') && !!document.querySelector('.reveal .slides section')`),
    'the switch of the Navigator to appear',
  );
  return { id, inDeck };
}

const pointer = (page, type, { x, y }) =>
  page.send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: type === 'mouseMoved' ? 'none' : 'left',
    buttons: type === 'mouseReleased' ? 0 : type === 'mousePressed' ? 1 : undefined,
    clickCount: type === 'mouseMoved' ? 0 : 1,
  });
const centerOf = (page, sel) =>
  page.evaluate(`(() => { const r = ${sel}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);

test(
  'the File Tree takes the place of the Navigator without moving the slide, covers a phone as a sheet, moves a row by a drag, and offers a viewer only downloads',
  { timeout: 240_000 },
  async (t) => {
    const running = await boot(t, { deckPort: 0 });
    const deck = new URL(running.deckOrigin).origin;
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const shots = process.env.TREE_SHOTS === '1';
    const page = await browser.newPage({ width: 1280, height: 800 });
    const scheme = (p) => p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: process.env.TREE_MODE ?? 'light' }] });
    await scheme(page);
    await page.goto(`${running.url}/`);
    await page.evaluate(
      `fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: 'owner', name: 'owner', isOrgMember: true }) })`,
    );
    const { id, inDeck } = await openTalk(page, running, deck, 'Switch');
    await until(async () => (await inDeck(SLIDE)) !== '0 0 0 0', 'the slide to be laid out');
    const before = await inDeck(SLIDE);
    const HOME = `(() => { const b = document.querySelector('.beeson-session-back'); return [getComputedStyle(b.querySelector('.logo')).display, getComputedStyle(b.querySelector('.home')).display]; })()`;
    await until(() => inDeck(`!!document.querySelector('.beeson-session-back:not([hidden]) .logo')?.naturalWidth`), 'the logo of the back button');
    assert.deepEqual(await inDeck(HOME), ['block', 'none']);
    const backAt = await inDeck(
      `(() => { const r = document.querySelector('.beeson-session-back').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    const frameAt = await page.evaluate(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.x, y: r.y }; })()`);
    await pointer(page, 'mouseMoved', { x: frameAt.x + backAt.x, y: frameAt.y + backAt.y });
    await until(async () => JSON.stringify(await inDeck(HOME)) === JSON.stringify(['none', 'block']), 'the home icon on hover');
    if (shots)
      await page
        .screenshot({ x: 0, y: 0, width: 320, height: 80, scale: 2 })
        .then((png) => writeFileSync(join(SHOT, `home-${process.env.TREE_MODE ?? 'light'}.png`), png));
    await pointer(page, 'mouseMoved', { x: 640, y: 400 });

    await inDeck(`${SWITCH('Files')}.click()`);
    await page.waitFor(`!!document.querySelector('.file-tree .row')`, 10_000);
    assert.equal(await inDeck(SLIDE), before);
    assert.deepEqual((await page.evaluate(NAMES)).slice(0, 5), ['figures', 'videos', 'tikz', 'data', 'src']);
    const placed = await page.evaluate(
      `(() => { const f = document.querySelector('iframe').getBoundingClientRect(); const r = document.querySelector('.file-tree').getBoundingClientRect(); return [r.x - f.x, r.y - f.y, r.width, r.height].map(Math.round); })()`,
    );
    const column = await inDeck(
      `(() => { const n = document.querySelector('.beeson-edit-nav'); const r = n.getBoundingClientRect(); const s = document.querySelector('.beeson-session-switch').getBoundingClientRect(); return [r.x + n.clientLeft, s.bottom, n.clientWidth, r.bottom - s.bottom].map(Math.round); })()`,
    );
    assert.deepEqual(placed, column);
    if (shots) await page.screenshot().then((png) => writeFileSync(join(SHOT, `desktop-${process.env.TREE_MODE ?? 'light'}.png`), png));

    await inDeck(`${SWITCH('Slides')}.click()`);
    await page.waitFor(`!document.querySelector('.file-tree')`, 10_000);
    assert.equal(await inDeck(SLIDE), before);

    assert.equal(
      await page.evaluate(
        `fetch('/api/projects/${id}/files/figures/a.png', { method: 'PUT', headers: { 'x-slides-app': '1' }, body: new Uint8Array([137, 80, 78, 71]) }).then((r) => r.status)`,
      ),
      200,
    );
    assert.equal(
      await page.evaluate(
        `fetch('/api/projects/${id}/folders', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ path: 'figures/logos' }) }).then((r) => r.status)`,
      ),
      201,
    );
    await inDeck(`${SWITCH('Files')}.click()`);
    await page.waitFor(`!!${ROW('figures')}`, 10_000);
    await page.evaluate(`${ROW('figures')}.click()`);
    await page.waitFor(`!!${ROW('figures/a.png')} && !!${ROW('figures/logos')}`, 10_000);
    const from = await centerOf(page, ROW('figures/a.png'));
    const to = await centerOf(page, ROW('figures/logos'));
    await pointer(page, 'mouseMoved', from);
    await pointer(page, 'mousePressed', from);
    for (let i = 1; i <= 5; i++) await pointer(page, 'mouseMoved', { x: from.x + ((to.x - from.x) * i) / 5, y: from.y + ((to.y - from.y) * i) / 5 });
    await page.waitFor(`${ROW('figures/logos')}.classList.contains('over')`, 5000);
    await pointer(page, 'mouseReleased', to);
    await until(() => existsSync(join(running.pool.projectDir(id), 'figures', 'logos', 'a.png')), 'the drag to move figures/a.png into figures/logos');

    const desk = mkdtempSync(join(tmpdir(), 'tycho-talk-desk-'));
    t.after(() => rmSync(desk, { recursive: true, force: true }));
    for (const name of ['halo.png', 'run.py', 'notes.zip']) writeFileSync(join(desk, name), name);
    const dropFiles = async (names, at) => {
      const data = { items: [], files: names.map((n) => join(desk, n)), dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data });
    };
    const blank = await page.evaluate(
      `(() => { const r = document.querySelector('.file-tree .rows').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.bottom - 6 }; })()`,
    );
    await dropFiles(['notes.zip'], blank);
    await page.waitFor(`document.querySelector('.file-tree .note.error')?.textContent === 'Choose a folder for notes.zip'`, 5000);
    await dropFiles(['halo.png'], blank);
    await until(() => existsSync(join(running.pool.projectDir(id), 'figures', 'halo.png')), 'a file dropped on the tree to go to the folder of its type');
    await dropFiles(['halo.png', 'run.py'], await centerOf(page, ROW('src')));
    await until(() => ['halo.png', 'run.py'].every((n) => existsSync(join(running.pool.projectDir(id), 'src', n))), 'two files dropped on src to go into src');

    await page.evaluate(`${ROW('index.html')}.click()`);
    await page.waitFor(`!document.querySelector('.file-tree')`, 10_000);
    assert.equal(await inDeck(`${SWITCH('Slides')}.getAttribute('aria-pressed')`), 'true');
    assert.equal(await inDeck(SLIDE), before);

    const phone = await browser.newPage({ width: 390, height: 844, mobile: true });
    await scheme(phone);
    await phone.goto(`${running.url}/project/${encodeURIComponent(id)}`);
    const onPhone = await deckFrame(phone, deck);
    await until(
      () => onPhone(`!!document.querySelector('.reveal .slides section') && !!document.querySelector('.beeson-session-switch:not([hidden])')`),
      'the editor on a phone',
    );
    await until(async () => (await onPhone(SLIDE)) !== '0 0 0 0', 'the slide on a phone');
    const small = await onPhone(SLIDE);
    const navShown = await onPhone(`document.documentElement.classList.contains('beeson-nav')`);
    await onPhone(`${SWITCH('Files')}.click()`);
    await phone.waitFor(`!!document.querySelector('.file-tree.sheet .row')`, 10_000);
    assert.deepEqual(
      await phone.evaluate(`(() => { const r = document.querySelector('.file-tree').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`),
      [0, 0, 390, 844],
    );
    assert.equal(await onPhone(`document.documentElement.classList.contains('beeson-nav')`), navShown);
    assert.equal(await onPhone(SLIDE), small);
    if (shots) await phone.screenshot().then((png) => writeFileSync(join(SHOT, `phone-${process.env.TREE_MODE ?? 'light'}.png`), png));
    await phone.evaluate(`${ROW('figures')}.click()`);
    await phone.waitFor(`!!${ROW('figures/logos')}`, 5000);
    await phone.evaluate(`${ROW('figures/logos')}.click()`);
    await phone.waitFor(`!!${ROW('figures/logos/a.png')}`, 5000);
    const held = await centerOf(phone, ROW('figures/logos/a.png'));
    const onto = await centerOf(phone, ROW('data'));
    const touch = (type, at) => phone.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [{ x: at.x, y: at.y }] : [] });
    await touch('touchStart', held);
    await new Promise((done) => setTimeout(done, 700));
    for (let i = 1; i <= 5; i++) await touch('touchMove', { x: held.x + ((onto.x - held.x) * i) / 5, y: held.y + ((onto.y - held.y) * i) / 5 });
    await phone.waitFor(`${ROW('data')}.classList.contains('over')`, 5000);
    await touch('touchEnd');
    await until(() => existsSync(join(running.pool.projectDir(id), 'data', 'a.png')), 'a long press and a drag to move a.png into data');
    await phone.evaluate(`document.querySelector('.file-tree header button').click()`);
    await phone.waitFor(`!document.querySelector('.file-tree')`, 10_000);
    assert.equal(await onPhone(`${SWITCH('Slides')}.getAttribute('aria-pressed')`), 'true');

    const login = (name) =>
      page.evaluate(
        `fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: '${name}', name: '${name}', isOrgMember: true }) })`,
      );
    await login('viewer');
    await login('owner');
    await page.evaluate(
      `fetch('/api/projects/${id}/shares', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: 'viewer', role: 'viewer' }) })`,
    );
    await login('viewer');
    await page.evaluate(
      `fetch('/api/projects/${id}/invite/respond', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ action: 'accept' }) })`,
    );
    await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
    const asViewer = await deckFrame(page, deck);
    await until(() => asViewer(`!!document.querySelector('.beeson-session-switch:not([hidden])')`), 'the switch for a viewer');
    await asViewer(`${SWITCH('Files')}.click()`);
    await page.waitFor(`!!${ROW('figures')}`, 10_000);
    assert.equal(await page.evaluate(`!!document.querySelector('.file-tree .tools')`), false);
    await page.evaluate(`${ROW('figures')}.querySelector('.more').click()`);
    await page.waitFor(`!!document.querySelector('.menu')`, 5000);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.menu [role=menuitem]')].map((b) => b.textContent)`), ['Download as zip']);
  },
);
