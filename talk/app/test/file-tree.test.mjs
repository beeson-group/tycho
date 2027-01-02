import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { entries } from '../../test/helpers/zip.mjs';
import { outsideLayout, writtenRefusal } from '../../src/layout.mjs';
import { dropped, droppedFolder, kindOf, made, moved, renamed } from '../../src/files/tree.ts';

const FILES_ICON = `document.querySelector('.beeson-edit-bottom .dock.left')`;
const SHOW_FILES = `(${FILES_ICON}.getAttribute('aria-expanded') === 'true' || ${FILES_ICON}.click())`;
const COVERED = `[...new Set([...document.querySelectorAll('.beeson-edit-bottom > :not(.dock.left)')].map((e) => e.inert))]`;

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
  assert.equal(zip.headers.get('content-disposition'), "attachment; filename*=UTF-8''figures.zip");
  assert.deepEqual(
    entries(zip.bytes).map((e) => e.name),
    ['figures/logos/orbit.png'],
  );
  const empty = await call(base, `${api}/zip/videos`, { cookie: viewer });
  assert.deepEqual([empty.status, entries(empty.bytes).length], [200, 0]);
  assert.equal((await call(base, `${api}/zip/data/missing`, { cookie: viewer })).status, 404);
  for (const [name, sent] of [["l'été", 'l%27%C3%A9t%C3%A9'], ['famille λ', 'famille%20%CE%BB']]) {
    assert.equal((await call(base, `${api}/folders`, { method: 'POST', cookie: owner, body: { path: `data/${name}` } })).status, 201);
    const named = await call(base, `${api}/zip/data/${encodeURIComponent(name)}`, { cookie: viewer });
    assert.deepEqual([named.status, named.headers.get('content-disposition')], [200, `attachment; filename*=UTF-8''${sent}.zip`]);
  }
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

test('a drop, a move, and a rename in the tree name the path they make or why they are refused', () => {
  assert.deepEqual(dropped('halo.png', null), { path: 'figures/halo.png' });
  assert.deepEqual(dropped('halo.py', 'src/figures'), { path: 'src/figures/halo.py' });
  assert.deepEqual(dropped('preamble.tex', null), { path: 'preamble.tex' });
  assert.deepEqual(dropped('notes.zip', null), { error: 'Choose a folder for notes.zip' });
  assert.deepEqual(dropped('a.js', 'media'), { error: outsideLayout('media/a.js') });
  assert.deepEqual(dropped('orbit.js', 'tikz'), { error: writtenRefusal('tikz/orbit.js') });
  assert.deepEqual(droppedFolder('runs', 'data'), { path: 'data/runs' });
  assert.deepEqual(droppedFolder('figures', 'src'), { path: 'src/figures' });
  assert.deepEqual(droppedFolder('runs', null), { error: 'Choose a folder for runs' });
  assert.deepEqual(droppedFolder('runs', 'src/demos'), { error: 'A demo is one file in src/demos/' });
  assert.deepEqual(droppedFolder('runs', 'media'), { error: outsideLayout('media/runs') });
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

test('a file opens by its kind, and index.html is the deck', () => {
  const kinds = {
    'index.html': 'deck',
    'preamble.tex': 'text',
    'references.bib': 'text',
    'src/demos/orbit.html': 'text',
    'src/run.py': 'text',
    'src/a.mjs': 'text',
    'src/a.ts': 'text',
    'data/t.tsv': 'text',
    'data/t.CSV': 'text',
    'figures/a.svg': 'image',
    'figures/a.PNG': 'image',
    'videos/clip.mp4': 'video',
    'videos/clip.mov': 'video',
    'figures/plot.pdf': 'pdf',
    'data/blob.bin': 'other',
  };
  for (const [path, kind] of Object.entries(kinds)) assert.equal(kindOf(path), kind, path);
});

test('a file is served in ranges for a video, and a script is read as text', async (t) => {
  const running = await boot(t);
  const base = running.url;
  const owner = await signIn(base, 'owner');
  const project = (await call(base, '/api/projects', { method: 'POST', cookie: owner, body: { title: 'Ranges' } })).data.project;
  const api = `/api/projects/${project.id}`;
  const clip = Buffer.from('0123456789');
  assert.equal((await call(base, `${api}/files/videos/clip.mp4`, { method: 'PUT', cookie: owner, raw: clip })).status, 200);
  const whole = await call(base, `${api}/files/videos/clip.mp4?raw=1`, { cookie: owner });
  assert.deepEqual([whole.status, whole.headers.get('accept-ranges'), whole.bytes.toString()], [200, 'bytes', '0123456789']);
  const part = await fetch(`${base}${api}/files/videos/clip.mp4?raw=1`, { headers: { cookie: owner, range: 'bytes=2-5' } });
  assert.deepEqual(
    [part.status, part.headers.get('content-range'), part.headers.get('content-type'), Buffer.from(await part.arrayBuffer()).toString()],
    [206, 'bytes 2-5/10', 'video/mp4', '2345'],
  );
  const bad = await fetch(`${base}${api}/files/videos/clip.mp4?raw=1`, { headers: { cookie: owner, range: 'bytes=20-' } });
  assert.deepEqual([bad.status, bad.headers.get('content-range')], [416, 'bytes */10']);
  await bad.arrayBuffer();
  for (const path of ['src/run.py', 'src/a.ts', 'src/a.mjs', 'src/a.js', 'data/t.tsv']) {
    assert.equal((await call(base, `${api}/files/${path}`, { method: 'PUT', cookie: owner, raw: Buffer.from('x = 1\n') })).status, 200, path);
    const read = await call(base, `${api}/files/${path}`, { cookie: owner });
    assert.deepEqual([read.data.isText, read.data.text], [true, 'x = 1\n'], path);
  }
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

const SLIDE = `(() => { const r = document.querySelector('.reveal .slides').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map((v) => Math.round(v - 0.25)).join(' '); })()`;
const SWITCH = (label) => `[...document.querySelectorAll('.beeson-session-switch button')].find((b) => b.textContent === '${label}')`;
const ROW = (path) => `document.querySelector('.beeson-file-tree .row[data-path="${path}"]')`;
const SHOT = '/private/tmp/claude-501/ui-evidence/577';

async function openTalk(page, running, deck, title) {
  await page.goto(`${running.url}/`);
  const id = await page.evaluate(
    `fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ title: '${title}' }) }).then((r) => r.json()).then((d) => d.project.id)`,
  );
  await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  const inDeck = await deckFrame(page, deck);
  await until(
    () => inDeck(`!!document.querySelector('.beeson-edit-bottom .dock.left:not(.waiting)') && !!document.querySelector('.reveal .slides section')`),
    'the switch of the Navigator to appear',
  );
  return { id, inDeck };
}

const MODE = process.env.TREE_MODE ?? 'light';
const scheme = (p) => p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: MODE }] });
const VIEW = (sel = '') => `document.querySelector('.file-view ${sel}')`;
const LOADED = (name) => `performance.getEntriesByType('resource').some((e) => /\\/assets\\/${name}-[^/]*\\.js$/.test(e.name))`;
const BOX = (sel) => `(() => { const r = ${sel}.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })()`;
const DOT = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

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

test('a file opens in place of the deck, a .tex is edited and saved, a viewer only reads it, and the slide stays in place', { timeout: 240_000 }, async (t) => {
  const running = await boot(t, { deckPort: 0 });
  const deck = new URL(running.deckOrigin).origin;
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const shots = process.env.TREE_SHOTS === '1';
  const page = await browser.newPage({ width: 1280, height: 800 });
  await scheme(page);
  await page.goto(`${running.url}/`);
  const login = (p, name) =>
    p.evaluate(
      `fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: '${name}', name: '${name}', isOrgMember: true }) })`,
    );
  await login(page, 'owner');
  const { id, inDeck } = await openTalk(page, running, deck, 'Open');
  const dir = running.pool.projectDir(id);
  const put = (path, base64, headers = '{}') =>
    page.evaluate(
      `fetch('/api/projects/${id}/files/${path}', { method: 'PUT', headers: { 'x-slides-app': '1', ...${headers} }, body: Uint8Array.from(atob('${base64}'), (c) => c.charCodeAt(0)) }).then((r) => r.status)`,
    );
  const b64 = (text) => Buffer.from(text).toString('base64');
  for (const [path, body] of [
    ['figures/dot.png', DOT],
    ['figures/plot.pdf', readFileSync(join(REPO_ROOT, 'test', 'pages', 'figure.pdf')).toString('base64')],
    ['videos/clip.mp4', b64('0123')],
    ['data/blob.bin', b64('abc')],
    ['preamble.tex', b64('% Sets\n\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\vb}[1]{\\boldsymbol{#1}}\n\\DeclareMathOperator{\\tr}{tr}\n')],
  ])
    assert.equal(await put(path, body), 200, path);
  await until(async () => (await inDeck(SLIDE)) !== '0 0 0 0', 'the slide to be laid out');
  const before = await inDeck(SLIDE);
  assert.equal(await page.evaluate(LOADED('codemirror')), false);

  await inDeck(`${FILES_ICON}.click()`);
  await page.waitFor(`!!${ROW('preamble.tex')}`, 10_000);
  const beside = await inDeck(SLIDE);
  assert.equal(await page.evaluate(LOADED('codemirror')), false);
  await page.evaluate(`${ROW('preamble.tex')}.click()`);
  await page.waitFor(`!!${VIEW('.cm-editor .cm-lineNumbers')}`, 20_000);
  assert.equal(await page.evaluate(`getComputedStyle(${VIEW('.cm-content')}).fontSize`), '13px');
  assert.equal(await page.evaluate(LOADED('codemirror')), true);
  assert.equal(await page.evaluate(`!!document.querySelector('.beeson-file-tree')`), true);
  assert.deepEqual(await inDeck(COVERED), [true]);
  const tree = await page.evaluate(BOX(`document.querySelector('.beeson-file-tree')`));
  const view = await page.evaluate(BOX(VIEW()));
  assert.ok(view[0] >= tree[0] + tree[2] && view[0] <= tree[0] + tree[2] + 2, `${view} beside ${tree}`);
  assert.ok(view[2] > 600 && view[3] >= tree[3], `${view}`);
  await page.evaluate(`${ROW('preamble.tex')}.querySelector('.more').click()`);
  await page.waitFor(`!!document.querySelector('.menu')`, 5000);
  assert.equal(
    await page.evaluate(
      `(() => { const r = document.querySelector('.menu [role=menuitem]').getBoundingClientRect(); return !!document.elementFromPoint(r.right - 4, r.top + r.height / 2)?.closest('.menu'); })()`,
    ),
    true,
  );
  await page.evaluate(`document.querySelector('.menu [role=menuitem]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.waitFor(`!document.querySelector('.menu')`, 5000);

  await page.evaluate(`${VIEW('.cm-content')}.focus()`);
  await page.send('Input.insertText', { text: '%% wp2\n' });
  await page.waitFor(`${VIEW('.cm-content')}.textContent.includes('%% wp2')`, 5000);
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 2 });
  await until(() => readFileSync(join(dir, 'preamble.tex'), 'utf8').startsWith('%% wp2\n'), 'Ctrl+S to save preamble.tex');
  await page.waitFor(`${VIEW('.note')}?.textContent === 'Saved preamble.tex'`, 5000);
  assert.equal(await page.evaluate(`${VIEW('button.save')}.disabled`), true);
  if (shots) await page.screenshot().then((png) => writeFileSync(join(SHOT, `wp2-desktop-text-${MODE}.png`), png));

  assert.equal(await put('preamble.tex', b64('changed elsewhere\n')), 200);
  await page.evaluate(`${VIEW('.cm-content')}.focus()`);
  await page.send('Input.insertText', { text: 'x' });
  await page.evaluate(`${VIEW('button.save')}.click()`);
  await page.waitFor(`${VIEW('.note.error')}?.textContent.startsWith('File edited by someone else')`, 10_000);
  assert.equal(readFileSync(join(dir, 'preamble.tex'), 'utf8'), 'changed elsewhere\n');

  await page.evaluate(`${ROW('figures')}.click()`);
  await page.waitFor(`!!${ROW('figures/dot.png')}`, 5000);
  await page.evaluate(`${ROW('figures/dot.png')}.click()`);
  await page.waitFor(`${VIEW('img')}?.naturalWidth === 1`, 10_000);
  await page.evaluate(`${ROW('figures/plot.pdf')}.click()`);
  await page.waitFor(`${VIEW('canvas')}?.width > 0`, 20_000);
  if (shots) await page.screenshot().then((png) => writeFileSync(join(SHOT, `wp2-desktop-pdf-${MODE}.png`), png));
  await page.evaluate(`${ROW('videos')}.click()`);
  await page.waitFor(`!!${ROW('videos/clip.mp4')}`, 5000);
  await page.evaluate(`${ROW('videos/clip.mp4')}.click()`);
  await page.waitFor(`${VIEW('video')}?.controls === true && ${VIEW('video')}.src.endsWith('videos/clip.mp4?raw=1')`, 10_000);
  await page.evaluate(`${ROW('data')}.click()`);
  await page.waitFor(`!!${ROW('data/blob.bin')}`, 5000);
  await page.evaluate(`${ROW('data/blob.bin')}.click()`);
  await page.waitFor(`${VIEW('a[download]')}?.textContent === 'Download'`, 10_000);
  assert.match(await page.evaluate(`${VIEW()}.textContent`), /blob\.bin.*3 B/);
  if (shots) await page.screenshot().then((png) => writeFileSync(join(SHOT, `wp2-desktop-other-${MODE}.png`), png));

  await page.evaluate(`${ROW('preamble.tex')}.click()`);
  await page.waitFor(`${VIEW('.cm-content')}?.textContent.includes('%% wp2x')`, 10_000);
  assert.equal(await page.evaluate(`${VIEW('button.save')}.disabled`), false);

  await page.evaluate(`${ROW('index.html')}.click()`);
  await page.waitFor(`!${VIEW()}`, 10_000);
  assert.equal(await page.evaluate(`!!document.querySelector('.beeson-file-tree')`), true);
  assert.deepEqual(await inDeck(COVERED), [false]);
  assert.equal(await inDeck(SLIDE), beside);
  await inDeck(`${FILES_ICON}.click()`);
  await page.waitFor(`!document.querySelector('.beeson-file-tree')`, 10_000);
  assert.equal(await inDeck(SLIDE), before);

  const phone = await browser.newPage({ width: 390, height: 844, mobile: true });
  await scheme(phone);
  await phone.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  const onPhone = await deckFrame(phone, deck);
  await until(() => onPhone(`!!document.querySelector('.beeson-edit-bottom .dock.left:not(.waiting)')`), 'the editor on a phone');
  await onPhone(`${FILES_ICON}.click()`);
  await phone.waitFor(`!!${ROW('references.bib')}`, 10_000);
  await phone.evaluate(`${ROW('references.bib')}.click()`);
  await phone.waitFor(`!!${VIEW('.cm-editor')}`, 20_000);
  assert.equal(await phone.evaluate(`getComputedStyle(${VIEW('.cm-content')}).fontSize`), '16px');
  assert.deepEqual(await phone.evaluate(BOX(VIEW())), [0, 0, 390, 844]);
  if (shots) await phone.screenshot().then((png) => writeFileSync(join(SHOT, `wp2-phone-text-${MODE}.png`), png));
  await phone.evaluate(`${VIEW('header button.back')}.click()`);
  await phone.waitFor(`!${VIEW()} && !!document.querySelector('.beeson-file-tree.sheet')`, 5000);

  await login(page, 'viewer');
  await login(page, 'owner');
  await page.evaluate(
    `fetch('/api/projects/${id}/shares', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: 'viewer', role: 'viewer' }) })`,
  );
  await login(page, 'viewer');
  await page.evaluate(
    `fetch('/api/projects/${id}/invite/respond', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ action: 'accept' }) })`,
  );
  const answered = page.next('Page.javascriptDialogOpening', 20_000).then(() => page.send('Page.handleJavaScriptDialog', { accept: true }));
  await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  await answered;
  const asViewer = await deckFrame(page, deck);
  await until(() => asViewer(`!!document.querySelector('.beeson-edit-bottom .dock.left:not(.waiting)')`), 'the switch for a viewer');
  await asViewer(SHOW_FILES);
  await page.waitFor(`!!${ROW('preamble.tex')}`, 10_000);
  await page.evaluate(`${ROW('preamble.tex')}.click()`);
  await page.waitFor(`!!${VIEW('.cm-content')}`, 20_000);
  assert.equal(await page.evaluate(`${VIEW('.cm-content')}.contentEditable`), 'false');
  assert.equal(await page.evaluate(`!!${VIEW('button.save')}`), false);
});

const svg = (fill) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240"><rect width="400" height="240" fill="${fill}"/></svg>`).toString('base64');
const MOD = process.platform === 'darwin' ? 4 : 2;
const ON_SLIDE = (sel) => `document.querySelectorAll('.reveal .slides > section.present ${sel}').length`;
const FROM = (name, path) => `:is([${name}="${path}"], [${name}^="${path}?slides-v="])`;
const BOX_IMG = `img${FROM('src', 'figures/box.svg')}`;
const OTHER_IMG = `img${FROM('src', 'figures/other.svg')}`;
const MENU = `[...document.querySelectorAll('.menu [role=menuitem]')].map((b) => b.textContent)`;
const PICK = (label) => `[...document.querySelectorAll('.menu [role=menuitem]')].find((b) => b.textContent === '${label}').click()`;

test('a file of the tree goes onto the slide from its menu or by a drag, as one undo step, and a viewer cannot place it', { timeout: 300_000 }, async (t) => {
  const running = await boot(t, { deckPort: 0 });
  const deck = new URL(running.deckOrigin).origin;
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const shots = process.env.TREE_SHOTS === '1';
  const page = await browser.newPage({ width: 1280, height: 800 });
  await scheme(page);
  await page.goto(`${running.url}/`);
  const login = (p, name) =>
    p.evaluate(
      `fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: '${name}', name: '${name}', isOrgMember: true }) })`,
    );
  await login(page, 'owner');
  const { id, inDeck } = await openTalk(page, running, deck, 'Place');
  const dir = running.pool.projectDir(id);
  const put = (path, base64) =>
    page.evaluate(
      `fetch('/api/projects/${id}/files/${path}', { method: 'PUT', headers: { 'x-slides-app': '1' }, body: Uint8Array.from(atob('${base64}'), (c) => c.charCodeAt(0)) }).then((r) => r.status)`,
    );
  const b64 = (text) => Buffer.from(text).toString('base64');
  for (const [path, body] of [
    ['figures/box.svg', svg('#3a7')],
    ['figures/other.svg', svg('#a37')],
    ['figures/orbit-dark.svg', svg('#222')],
    ['figures/orbit-light.svg', svg('#eee')],
    ['figures/plot.pdf', readFileSync(join(REPO_ROOT, 'test', 'pages', 'figure.pdf')).toString('base64')],
    ['videos/clip.mp4', readFileSync(join(REPO_ROOT, 'test', 'pages', 'clip-a.mp4')).toString('base64')],
    ['videos/clip.png', readFileSync(join(REPO_ROOT, 'test', 'pages', 'clip-a.png')).toString('base64')],
    ['tikz/ring.tex', b64('\\begin{tikzpicture}\n\\draw (0,0) circle (1);\n\\end{tikzpicture}\n')],
    ['src/backdrops/trace.js', readFileSync(join(REPO_ROOT, 'test', 'pages', 'trace-trajectories.js')).toString('base64')],
    [
      'src/tycho/halo.html',
      b64('<!doctype html><title>Halo</title><tycho-viewer theme="dark" class="figure-box" style="width: 640px; height: 360px"></tycho-viewer>'),
    ],
    ['src/tycho/empty.html', b64('<!doctype html><title>Empty</title><p>No scene</p>')],
    ['data/t.csv', b64('a,b\n')],
  ])
    assert.equal(await put(path, body), 200, path);
  await until(async () => (await inDeck(SLIDE)) !== '0 0 0 0', 'the slide to be laid out');
  const frameAt = await page.evaluate(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.x, y: r.y }; })()`);
  const second = await inDeck(
    `(() => { const r = document.querySelectorAll('.beeson-edit-nav .row')[1].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  const click = async (at) => {
    await pointer(page, 'mouseMoved', at);
    await pointer(page, 'mousePressed', at);
    await pointer(page, 'mouseReleased', at);
  };
  await click({ x: frameAt.x + second.x, y: frameAt.y + second.y });
  await until(() => inDeck(`document.querySelector('.reveal .slides > section.present h2')?.textContent === 'First slide'`), 'the second slide');
  const undo = async () => {
    await page.evaluate(`document.querySelector('iframe').contentWindow.focus()`);
    for (const type of ['keyDown', 'keyUp'])
      await page.send('Input.dispatchKeyEvent', { type, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: MOD });
  };

  await inDeck(`${FILES_ICON}.click()`);
  await page.waitFor(`!!${ROW('figures')}`, 10_000);
  for (const folder of ['figures', 'videos', 'tikz', 'data', 'src', 'src/backdrops', 'src/tycho']) {
    await page.evaluate(`${ROW(folder)}.click()`);
    await page.waitFor(`${ROW(folder)}.getAttribute('aria-expanded') === 'true'`, 5000);
  }
  await inDeck(`${FILES_ICON}.click()`);
  await page.waitFor(`!document.querySelector('.beeson-file-tree')`, 5000);
  await inDeck(`${FILES_ICON}.click()`);
  await page.waitFor(`${ROW('src/tycho')}?.getAttribute('aria-expanded') === 'true'`, 5000);
  const before = await inDeck(SLIDE);
  const menuOf = async (path) => {
    await page.waitFor(`!!${ROW(path)}`, 10_000);
    await page.evaluate(`${ROW(path)}.querySelector('.more').click()`);
    await page.waitFor(`!!document.querySelector('.menu')`, 5000);
    return page.evaluate(MENU);
  };
  const place = async (path) => {
    assert.equal((await menuOf(path))[0], 'Insert on Slide', path);
    await page.evaluate(PICK('Insert on Slide'));
  };
  assert.ok(!(await menuOf('data/t.csv')).includes('Insert on Slide'));
  await page.evaluate(`document.querySelector('.menu [role=menuitem]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await page.waitFor(`!document.querySelector('.menu')`, 5000);

  for (const [path, sel, count] of [
    ['figures/box.svg', BOX_IMG, 1],
    ['figures/orbit-dark.svg', `:is(img.for-dark${FROM('src', 'figures/orbit-dark.svg')} + img.for-light${FROM('src', 'figures/orbit-light.svg')})`, 1],
    ['videos/clip.mp4', `video${FROM('src', 'videos/clip.mp4')}${FROM('poster', 'videos/clip.png')}`, 1],
    ['tikz/ring.tex', '.tikz[data-figure="ring"]', 1],
    ['src/backdrops/trace.js', '.backdrop[data-trajectories="src/backdrops/trace.js"]', 1],
    ['src/tycho/halo.html', 'tycho-viewer.figure-box', 1],
  ]) {
    assert.equal(await inDeck(ON_SLIDE(sel)), 0, path);
    await place(path);
    await until(async () => (await inDeck(ON_SLIDE(sel))) === count, `Insert on Slide of ${path}`);
    assert.equal(await inDeck(SLIDE), before, path);
    if (shots && path === 'figures/box.svg') await page.screenshot().then((png) => writeFileSync(join(SHOT, `wp4-placed-${MODE}.png`), png));
    await undo();
    await until(async () => (await inDeck(ON_SLIDE(sel))) === 0, `one undo of ${path}`);
  }

  await place('figures/plot.pdf');
  const PDF = 'img[data-pdf="figures/plot.pdf"]';
  await until(async () => (await inDeck(ON_SLIDE(`${PDF}.for-dark`))) === 1 && (await inDeck(ON_SLIDE(`${PDF}.for-light`))) === 1, 'the PDF in both modes');
  assert.equal(await inDeck(SLIDE), before);
  await until(() => existsSync(join(dir, 'figures', 'plot-dark.png')) && existsSync(join(dir, 'figures', 'plot-light.png')), 'the renders of the PDF');
  await undo();
  await until(async () => (await inDeck(ON_SLIDE(PDF))) === 0, 'one undo of the PDF');

  await place('src/tycho/empty.html');
  await page.waitFor(`document.querySelector('.beeson-file-tree .note.error')?.textContent === 'src/tycho/empty.html does not contain a tycho-viewer'`, 10_000);
  await page.evaluate(`document.querySelector('.beeson-file-tree .note.error').click()`);

  await page.evaluate(`${ROW('figures/box.svg')}.click()`);
  await page.waitFor(`!!${VIEW('img')}`, 10_000);
  await place('figures/box.svg');
  await page.waitFor(`!${VIEW()}`, 10_000);
  await until(async () => (await inDeck(ON_SLIDE(BOX_IMG))) === 1, 'Insert on Slide with a file open');
  assert.deepEqual(await inDeck(COVERED), [false]);
  assert.equal(await inDeck(SLIDE), before);
  await undo();
  await until(async () => (await inDeck(ON_SLIDE('img'))) === 0, 'one undo');

  const slideBox = await inDeck(
    `(() => { const r = document.querySelector('.reveal .slides > section.present').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
  );
  const spot = { x: slideBox.x + slideBox.width * 0.4, y: slideBox.y + slideBox.height * 0.55 };
  const drag = async (path, to, hint) => {
    const from = await centerOf(page, ROW(path));
    await pointer(page, 'mouseMoved', from);
    await pointer(page, 'mousePressed', from);
    for (let i = 1; i <= 8; i++) await pointer(page, 'mouseMoved', { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 });
    await until(() => inDeck(`document.querySelector('.beeson-drop:not([hidden]) span')?.textContent === '${hint}'`), `the hint ${hint}`, 10_000);
    assert.equal(await page.evaluate(`!!document.querySelector('.frame-cover')`), true);
    if (shots) await page.screenshot().then((png) => writeFileSync(join(SHOT, `wp4-drag-${hint.split(' ')[0].toLowerCase()}-desktop-${MODE}.png`), png));
    await pointer(page, 'mouseReleased', to);
    await page.waitFor(`!document.querySelector('.frame-cover')`, 5000);
    await until(() => inDeck(`!document.querySelector('.beeson-drop:not([hidden])')`), 'the hint to go', 5000);
  };
  await drag('figures/box.svg', { x: frameAt.x + spot.x, y: frameAt.y + spot.y }, 'Add Image');
  await until(async () => (await inDeck(ON_SLIDE(BOX_IMG))) === 1, 'a drag onto the slide');
  const center = await inDeck(
    `(() => { const r = document.querySelector('.reveal .slides > section.present ${BOX_IMG}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  assert.ok(Math.abs(center.x - spot.x) < 3 && Math.abs(center.y - spot.y) < 3, `${JSON.stringify(center)} at ${JSON.stringify(spot)}`);
  assert.equal(await inDeck(SLIDE), before);
  await drag('figures/other.svg', { x: frameAt.x + center.x, y: frameAt.y + center.y }, 'Replace Image');
  await until(
    async () => (await inDeck(ON_SLIDE(OTHER_IMG))) === 1 && (await inDeck(ON_SLIDE(BOX_IMG))) === 0,
    'a drag onto an image',
  );
  await undo();
  await until(async () => (await inDeck(ON_SLIDE(BOX_IMG))) === 1, 'one undo of the replace');
  const outside = await page.evaluate(
    `(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.right - 4, y: r.bottom - 4 }; })()`,
  );
  const from = await centerOf(page, ROW('figures/other.svg'));
  await pointer(page, 'mousePressed', from);
  for (let i = 1; i <= 8; i++) await pointer(page, 'mouseMoved', { x: from.x + ((outside.x - from.x) * i) / 8, y: from.y + ((outside.y - from.y) * i) / 8 });
  await pointer(page, 'mouseReleased', outside);
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal(await inDeck(ON_SLIDE('img')), 1);

  const phone = await browser.newPage({ width: 390, height: 844, mobile: true });
  await scheme(phone);
  await phone.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  const onPhone = await deckFrame(phone, deck);
  await until(
    () => onPhone(`!!document.querySelector('.beeson-edit-bottom .dock.left:not(.waiting)') && !!document.querySelector('.reveal .slides section')`),
    'the editor on a phone',
  );
  const small = await onPhone(SLIDE);
  const shown = await onPhone(ON_SLIDE(OTHER_IMG));
  await onPhone(`${FILES_ICON}.click()`);
  await phone.waitFor(`!!${ROW('figures')}`, 10_000);
  await phone.evaluate(`${ROW('figures')}.click()`);
  await phone.waitFor(`!!${ROW('figures/other.svg')}`, 5000);
  await phone.evaluate(`${ROW('figures/other.svg')}.querySelector('.more').click()`);
  await phone.waitFor(`!!document.querySelector('.menu')`, 5000);
  assert.equal((await phone.evaluate(MENU))[0], 'Insert on Slide');
  if (shots) await phone.screenshot().then((png) => writeFileSync(join(SHOT, `wp4-menu-phone-${MODE}.png`), png));
  await phone.evaluate(PICK('Insert on Slide'));
  await phone.waitFor(`!document.querySelector('.beeson-file-tree')`, 10_000);
  await until(async () => (await onPhone(ON_SLIDE(OTHER_IMG))) === shown + 1, 'Insert on Slide on a phone');
  assert.equal(await onPhone(SLIDE), small);
  await phone.close?.();

  if (shots) {
    await page.evaluate(`${ROW('figures/box.svg')}.querySelector('.more').click()`);
    await page.waitFor(`!!document.querySelector('.menu')`, 5000);
    await page.screenshot().then((png) => writeFileSync(join(SHOT, `wp4-menu-desktop-${MODE}.png`), png));
    await page.evaluate(`document.querySelector('.menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  }

  await login(page, 'viewer');
  await login(page, 'owner');
  await page.evaluate(
    `fetch('/api/projects/${id}/shares', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: 'viewer', role: 'viewer' }) })`,
  );
  await login(page, 'viewer');
  await page.evaluate(
    `fetch('/api/projects/${id}/invite/respond', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ action: 'accept' }) })`,
  );
  await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  const asViewer = await deckFrame(page, deck);
  await until(() => asViewer(`!!document.querySelector('.beeson-edit-bottom .dock.left:not(.waiting)')`), 'the switch for a viewer');
  await asViewer(SHOW_FILES);
  await page.waitFor(`!!${ROW('figures')}`, 10_000);
  await page.evaluate(`${ROW('figures')}.click()`);
  await page.waitFor(`!!${ROW('figures/box.svg')}`, 5000);
  assert.deepEqual(await menuOf('figures/box.svg'), ['Download']);
});

test('an uploaded file replaces a file of the talk only after the question, at 1440 and 390 px', { timeout: 120_000 }, async (t) => {
  const running = await boot(t, { deckPort: 0 });
  const deck = new URL(running.deckOrigin).origin;
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const desk = mkdtempSync(join(tmpdir(), 'tycho-talk-desk-'));
  t.after(() => rmSync(desk, { recursive: true, force: true }));
  for (const name of ['orbits.csv', 'second.csv', 'third.csv', 'late.csv']) writeFileSync(join(desk, name), 'new');
  const page = await browser.newPage({ width: 1440, height: 900 });
  await page.goto(`${running.url}/`);
  await page.evaluate(
    `fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: 'owner', name: 'owner', isOrgMember: true }) })`,
  );
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844, mobile: true }]) {
    await page.send('Emulation.setDeviceMetricsOverride', { deviceScaleFactor: 1, mobile: false, ...size });
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: !!size.mobile });
    const { id, inDeck } = await openTalk(page, running, deck, `Replace at ${size.width}`);
    const text = (name) => readFileSync(join(running.pool.projectDir(id), 'data', name), 'utf8');
    const put = (name) => page.evaluate(`fetch('/api/projects/${id}/files/data/${name}', { method: 'PUT', headers: { 'x-slides-app': '1' }, body: 'old' }).then((r) => r.status)`);
    for (const name of ['orbits.csv', 'second.csv']) assert.equal(await put(name), 200);
    await inDeck(`${FILES_ICON}.click()`);
    await page.waitFor(`!!${ROW('data')}`, 10_000);
    await page.evaluate(`${ROW('data')}.click()`);
    await page.waitFor(`!!${ROW('data/second.csv')}`, 10_000);
    const files = (names) => names.map((name) => join(desk, name));
    const send = async (...names) => {
      if (size.mobile) {
        const { result } = await page.send('Runtime.evaluate', { expression: `document.querySelector('.beeson-file-tree input[type=file]')` });
        return page.send('DOM.setFileInputFiles', { files: files(names), objectId: result.objectId });
      }
      const at = await centerOf(page, ROW('data'));
      for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, ...at, data: { items: [], files: files(names), dragOperationsMask: 1 } });
    };
    const press = async (key, keyCode, letters) => {
      for (const type of [letters ? 'keyDown' : 'rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: keyCode, ...(letters && type === 'keyDown' ? { text: letters } : {}) });
    };
    const ASKED = `(() => { const d = document.querySelector('.dialog'); return d && [d.querySelector('h3').textContent, ...[...d.querySelectorAll('button')].map((b) => b.textContent), document.activeElement.textContent].join(' | '); })()`;
    const asked = (name, what) => {
      const question = `Replace "${name}"? | Cancel | Replace | Cancel`;
      return page.waitFor(`${ASKED} === ${JSON.stringify(question)}`, 5000).catch(async () => assert.equal(await page.evaluate(ASKED), question, `${what} at ${size.width} px`));
    };
    const several = async (what) => {
      const all = 'Replace 2 files? | Cancel | Replace | Cancel';
      await page.waitFor(`${ASKED} === ${JSON.stringify(all)}`, 5000).catch(async () => assert.equal(await page.evaluate(ASKED), all, `${what} at ${size.width} px`));
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.dialog li')].map((e) => e.textContent)`), ['orbits.csv', 'second.csv'], what);
    };
    const closed = () => page.waitFor(`!document.querySelector('.dialog')`, 5000);
    const click = async (label, count = 1) => {
      const button = `[...document.querySelectorAll('.dialog button')].find((b) => b.textContent === '${label}')`;
      const at = await centerOf(page, button);
      assert.ok(await page.evaluate(`document.elementFromPoint(${at.x}, ${at.y}) === ${button}`), `${label} is covered at ${size.width} px`);
      for (let n = 0; n < count; n++) for (const type of ['mousePressed', 'mouseReleased']) await pointer(page, type, at);
    };
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    const parts = `[...document.querySelectorAll('header, iframe, .beeson-file-tree, .beeson-file-tree .tools button, .beeson-file-tree .row')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(' '); })`;
    const NOTE = `document.querySelector('.beeson-file-tree .note')?.textContent`;
    const before = await page.evaluate(parts);

    await send('orbits.csv');
    await asked('orbits.csv', 'one file');
    assert.deepEqual(await page.evaluate(parts), before, 'the other parts while the question is asked');
    await press('Enter', 13, '\r');
    await closed();
    await send('orbits.csv');
    await asked('orbits.csv', 'after Return');
    await wait(600);
    await press('Tab', 9);
    await page.waitFor(`document.activeElement.textContent === 'Replace'`, 5000);
    await press('Enter', 13, '\r');
    await closed();
    await send('orbits.csv');
    await asked('orbits.csv', 'after Return on Replace');
    await press('Escape', 27);
    await closed();
    assert.equal(await page.evaluate(NOTE), undefined, 'nothing is uploaded');
    assert.deepEqual(await page.evaluate(parts), before);
    assert.equal(text('orbits.csv'), 'old');

    await send('orbits.csv', 'second.csv', 'third.csv');
    await several('several files');
    await wait(600);
    await click('Cancel');
    await closed();
    await page.waitFor(`${NOTE} === 'Uploaded data/third.csv' && !!${ROW('data/third.csv')}`, 10_000);
    assert.deepEqual(['orbits.csv', 'second.csv', 'third.csv'].map(text), ['old', 'old', 'new']);
    await send('orbits.csv', 'second.csv');
    await several('the same files again');
    await click('Replace', 2);
    await several('after a double click on Replace');
    assert.equal(text('orbits.csv'), 'old', 'a file is written before the answer');
    await wait(600);
    await click('Replace');
    await closed();
    await page.waitFor(`${NOTE} === 'Uploaded 2 files'`, 10_000);
    assert.deepEqual(['orbits.csv', 'second.csv'].map(text), ['new', 'new']);

    writeFileSync(join(running.pool.projectDir(id), 'data', 'late.csv'), 'old');
    await send('late.csv');
    await page.waitFor(`document.querySelector('.beeson-file-tree .note.error')?.textContent.startsWith('data/late.csv ') && !!${ROW('data/late.csv')}`, 10_000);
    assert.equal(text('late.csv'), 'old');
    assert.deepEqual(page.errors.filter((e) => !/status of (401|409)/.test(e)), []);
  }
});

test('a renamed file stays on its slide in each open editor and after a reload, and one Undo renames it back, also from the sheet on a phone, and an open script with unsaved edits is saved under the new name', { timeout: 120_000 }, async (t) => {
  const running = await boot(t, { deckPort: 0 });
  const deck = new URL(running.deckOrigin).origin;
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  await page.goto(`${running.url}/`);
  await page.evaluate(
    `fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: 'owner', name: 'owner', isOrgMember: true }) })`,
  );
  const { id, inDeck } = await openTalk(page, running, deck, 'Rename');
  await page.evaluate(
    `fetch('/api/projects/${id}/files/figures/box.svg', { method: 'PUT', headers: { 'x-slides-app': '1' }, body: atob('${svg('#3a7')}') }).then((r) => r.status)`,
  );
  const phone = await browser.newPage({ width: 390, height: 844, mobile: true });
  await phone.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  const onPhone = await deckFrame(phone, deck);
  await until(() => onPhone(`!!document.querySelector('.beeson-edit-bottom .dock.left:not(.waiting)') && !!document.querySelector('.reveal .slides section')`), 'the editor on a phone');
  const file = join(running.pool.projectDir(id), 'index.html');
  const named = (name) => readFileSync(file, 'utf8').includes(`src="figures/${name}.svg"`) && existsSync(join(file, '..', 'figures', `${name}.svg`));
  const shown = (name) => `[...document.querySelectorAll('.reveal .slides img[src^="figures/${name}.svg"]')].some((i) => i.complete && i.naturalWidth > 0)`;
  const seen = async (name) => {
    await until(() => named(name), `the deck to name ${name}.svg`, 10_000);
    for (const [p, frame] of [[phone, onPhone], [page, inDeck]]) {
      await p.send('Page.bringToFront');
      await until(() => frame(shown(name)), `each editor to show ${name}.svg`, 10_000);
    }
  };
  const key = async (p, name, modifiers = 0) => {
    const code = name === 'z' ? { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 } : { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' };
    for (const type of ['keyDown', 'keyUp']) await p.send('Input.dispatchKeyEvent', { type, ...code, modifiers });
  };
  const rename = async (p, frame, from, to) => {
    await p.send('Page.bringToFront');
    await frame(SHOW_FILES);
    await p.waitFor(`!!${ROW('figures')}`, 10_000);
    await p.evaluate(`${ROW(`figures/${from}.svg`)} || ${ROW('figures')}.click()`);
    await p.waitFor(`!!${ROW(`figures/${from}.svg`)}`, 5000);
    await p.evaluate(`${ROW(`figures/${from}.svg`)}.querySelector('.more').click()`);
    await p.waitFor(`!!document.querySelector('.menu')`, 5000);
    await p.evaluate(PICK('Rename'));
    await p.waitFor(`document.activeElement.matches('.name-field')`, 5000);
    await p.send('Input.insertText', { text: to });
    await key(p, 'Enter');
    await p.waitFor(`document.activeElement === ${ROW(`figures/${to}.svg`)}`, 10_000);
  };

  await inDeck(SHOW_FILES);
  await page.waitFor(`!!${ROW('figures')}`, 10_000);
  await page.evaluate(`${ROW('figures')}.click()`);
  await page.waitFor(`!!${ROW('figures/box.svg')}`, 5000);
  await page.evaluate(`${ROW('figures/box.svg')}.querySelector('.more').click()`);
  await page.waitFor(`!!document.querySelector('.menu')`, 5000);
  await page.evaluate(PICK('Insert on Slide'));
  await seen('box');

  await rename(page, inDeck, 'box', 'ring');
  await seen('ring');
  await key(page, 'z', MOD);
  await seen('box');
  await page.waitFor(`!!${ROW('figures/box.svg')} && !${ROW('figures/ring.svg')}`, 5000);
  await key(page, 'z', MOD | 8);
  await seen('ring');

  await rename(phone, onPhone, 'ring', 'halo');
  await seen('halo');
  await phone.send('Page.bringToFront');
  await key(phone, 'z', MOD);
  await seen('ring');
  const line = (part, name) => `${part} = 'figures/${name}.svg'\n`;
  const script = join(file, '..', 'src', 'plot.py');
  await page.evaluate(`fetch('/api/projects/${id}/files/src/plot.py', { method: 'PUT', headers: { 'x-slides-app': '1' }, body: ${JSON.stringify(line('a', 'ring'))} }).then((r) => r.status)`);
  await page.goto(`${running.url}/project/${encodeURIComponent(id)}`);
  await until(() => inDeck(shown('ring')), 'the image after a reload');

  await page.send('Page.bringToFront');
  await inDeck(SHOW_FILES);
  await page.waitFor(`!!${ROW('src')}`, 10_000);
  await page.evaluate(`${ROW('src')}.click()`);
  await page.waitFor(`!!${ROW('src/plot.py')}`, 5000);
  await page.evaluate(`${ROW('src/plot.py')}.click()`);
  await page.waitFor(`!!${VIEW('.cm-editor')}`, 20_000);
  await page.evaluate(`(() => { const later = window.setTimeout; window.setTimeout = (run, ms, ...given) => (ms === 1000 ? 0 : later(run, ms, ...given)); })()`);
  const type = async (text) => {
    await page.evaluate(`${VIEW('.cm-content')}.focus()`);
    await page.send('Input.insertText', { text });
    await page.waitFor(`!${VIEW('button.save')}.disabled`, 5000);
  };
  const saved = async (parts, name) => {
    await page.evaluate(`${VIEW('button.save')}.click()`);
    await page.waitFor(`${VIEW('button.save')}.disabled`, 10_000);
    assert.equal(await page.evaluate(`${VIEW('.note')}.textContent`), 'Saved src/plot.py');
    const text = readFileSync(script, 'utf8');
    assert.deepEqual(text.split('\n').sort(), ['', ...parts.map((part) => line(part, name).trim())]);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('.file-view .cm-line')].map((l) => l.textContent).join('\\n')`), text);
  };
  await type(line('b', 'ring'));
  await rename(page, inDeck, 'ring', 'oval');
  await saved(['a', 'b'], 'oval');
  await type(line('c', 'oval'));
  await page.evaluate(`${ROW('figures/oval.svg')}.focus()`);
  await key(page, 'z', MOD);
  await page.waitFor(`!!${ROW('figures/ring.svg')}`, 10_000);
  await saved(['a', 'b', 'c'], 'ring');
});
