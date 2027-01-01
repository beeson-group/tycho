import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { compileFigure } from '../scripts/figures.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { workerPolicy } from '../src/edit/policy.ts';
import { ENGINE_WORKER } from '../src/layout.mjs';
import { caretAtEnd, showSlide } from './helpers/apply.mjs';
import { C, clean, ONLINE, open, sessionUrl } from './helpers/client.mjs';
import { BROWSERS, pageIn } from './helpers/engines.mjs';
import { managed } from './helpers/managed.mjs';
import { guestKey, post, raw, startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';
import { INDEX, withEngine, written } from './helpers/tex.mjs';

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

const BOX = { width: 604, height: 396 };
const DECK = `<!doctype html>
<html>
<head>
<link rel="icon" href="brand/favicon-32x32.png" sizes="32x32" type="image/png">
<link rel="stylesheet" href="theme/vendor/reveal/reset.css">
<link rel="stylesheet" href="theme/vendor/reveal/reveal.css">
<link rel="stylesheet" href="theme/beeson.css">
</head>
<body>
<div class="reveal"><div class="slides">
<section>
  <h2>One</h2>
  <p>First slide</p>
  <div class="figure-box tikz" data-figure="cr3bp" style="width: ${BOX.width}px; height: ${BOX.height}px"></div>
</section>
<section>
  <h2>Two</h2>
</section>
</div></div>
<script src="theme/vendor/reveal/reveal.js"></script>
<script src="theme/beeson.js"></script>
<script>Beeson.start();</script>
</body>
</html>
`;
const SOURCE = readFileSync('tikz/cr3bp.tex', 'utf8');
const SMALL = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n';
const ofEngine = (path) => path.endsWith(ENGINE_WORKER) || path.startsWith('/engine/');
const withoutTex = process.env.TYCHO_TALK_TEXBIN;
before(() => (process.env.TYCHO_TALK_TEXBIN = resolve('test/tex')));
after(() => (withoutTex === undefined ? delete process.env.TYCHO_TALK_TEXBIN : (process.env.TYCHO_TALK_TEXBIN = withoutTex)));

async function local(t, { bin = {} } = {}) {
  const { root, talk, config } = talkFolder(t, DECK);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(talk, dir), { recursive: true });
  withEngine(talk);
  for (const dir of [join(talk, 'tikz'), join(root, 'bin')]) mkdirSync(dir);
  for (const [name, text] of Object.entries(bin)) {
    writeFileSync(join(root, 'bin', name), text);
    chmodSync(join(root, 'bin', name), 0o755);
  }
  cpSync(resolve('preamble.tex'), join(talk, 'preamble.tex'));
  writeFileSync(join(talk, 'tikz', 'cr3bp.tex'), SOURCE);
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config, TYCHO_TALK_TEXBIN: join(root, 'bin') } });
  t.after(() => stopEdit(edit));
  return { talk, edit, output: join(talk, 'tikz', 'cr3bp.js') };
}

for (const [name, skip] of BROWSERS) {
  test(`in ${name}, a figure is compiled in the editor and written to the talk on a computer without LaTeX`, { timeout: 180_000, skip }, async (t) => {
    const { edit, output } = await local(t);
    const { page } = await pageIn(t, name);
    await page.goto(`${edit.url}theme/beeson.css`);
    await page.evaluate(`(localStorage.setItem('beeson-session-name', 'Ann'), true)`);
    await page.goto(sessionUrl(edit));
    await page.waitFor(ONLINE, 60_000);
    await until(() => existsSync(output), `cr3bp.js to be written in ${name}`, 120_000);
    await page.waitFor(`!${C}.figures.compiling && !!document.querySelector('.reveal .slides .tikz > svg')`, 60_000);
    const [figure, native] = [written(output), written('tikz/cr3bp.js')];
    for (const key of ['hash', 'width', 'height', 'scale', 'parts', 'inputs']) assert.deepEqual(figure[key], native[key], key);
    assert.deepEqual(await page.evaluate(`({ errors: ${C}.figures.errors, compiler: ${C}.figures.compiler })`), { errors: {}, compiler: 'found' });
  });
}

test('nothing of the engine is requested by a shown deck or by an editor until a figure has to be compiled', { timeout: 120_000 }, async (t) => {
  const server = await managed(t, DECK);
  const root = resolve(server.file, '..');
  mkdirSync(join(root, 'tikz'));
  cpSync(resolve('preamble.tex'), join(root, 'preamble.tex'));
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SOURCE);
  cpSync(resolve('tikz/cr3bp.js'), join(root, 'tikz', 'cr3bp.js'));
  const asked = () => server.asked.filter(ofEngine);
  const show = async () => {
    const page = await browser.newPage({ width: 1280, height: 800 });
    await page.goto(server.show);
    await page.waitFor(`!!document.querySelector('.reveal .slides .tikz > svg')`);
    return page;
  };
  const shown = await show();
  const page = await open(browser, server.edit);
  t.after(() => Promise.all([shown.close(), page.close()]));
  await page.waitFor(`!!${C}.figures && ${C}.figures.compiler === 'found' && ${C}.figures.uncompiled === 0`);
  assert.deepEqual(asked(), [], 'before a figure is changed');
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL);
  await until(() => written(join(root, 'tikz', 'cr3bp.js')).hash !== written('tikz/cr3bp.js').hash, 'the changed figure to be compiled', 60_000);
  const loaded = asked();
  const names = loaded.map((path) => path.split('/').at(-1).replace(/\.[0-9a-f]{16}/, ''));
  for (const file of ['tex-worker.mjs', 'index.gz', 'tex.mjs', 'tex.wasm.gz', 'dvisvgm.mjs', 'dvisvgm.wasm.gz', 'tex.gz']) assert.equal(names.filter((name) => name === file).length, 1, `${file} is requested once`);
  for (const file of ['rare.gz', 'libertine.gz']) assert.ok(!names.includes(file), `${file} is not needed by the figure`);
  const again = await show();
  t.after(() => again.close());
  assert.deepEqual(asked(), loaded, 'a show of the changed deck');
  clean(page);
});

test('WebAssembly is allowed in the worker of the engine and not on a page', async (t) => {
  const { edit } = await local(t);
  const policy = async (path) => (await raw(edit.port, 'GET', `${edit.base}${path}`)).headers['content-security-policy'] ?? '';
  const own = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'";
  assert.equal(await policy(ENGINE_WORKER), own);
  assert.equal(workerPolicy(null), own);
  assert.equal(workerPolicy('https://app.example.org/engine/index.gz'), own.replaceAll("'self'", "'self' https://app.example.org"));
  for (const path of ['index.html', 'index.html?edit&session', 'theme/beeson.js']) assert.doesNotMatch(await policy(path), /wasm/, path);
});

const PLACES = `[...document.querySelectorAll('.beeson-edit-titlebar, .beeson-edit-titlebar :is(.lead, .doc, .file, .right, button), .beeson-edit-menubar [role=menuitem], .beeson-edit-top, .beeson-edit-top button, .beeson-edit-nav, .beeson-edit-nav .row, .reveal:not(.beeson-peek), .beeson-edit-bottom, .beeson-edit-bottom button')].map((el) => {
  const { left, top, width, height } = el.getBoundingClientRect();
  return [[left, top, width, height].join(' '), [el.className, el.title, el.disabled === true].join(' ')];
})`;
const STATE = `document.querySelector('.beeson-edit-titlebar .doc .state').textContent`;
for (const [width, height] of [[1280, 800], [880, 700], [390, 844]]) {
  test(`at ${width} px, while the engine is downloaded, no part of the editor is moved or disabled, and a slide can be changed and edited`, { timeout: 120_000 }, async (t) => {
    let release;
    const held = new Promise((done) => (release = done));
    const server = await managed(t, DECK, { before: (path) => path.startsWith('/engine/') && held });
    t.after(release);
    const root = resolve(server.file, '..');
    mkdirSync(join(root, 'tikz'));
    writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SOURCE);
    cpSync(resolve('preamble.tex'), join(root, 'preamble.tex'));
    cpSync(resolve('tikz/cr3bp.js'), join(root, 'tikz', 'cr3bp.js'));
    const page = await open(browser, server.edit, { width, height, mobile: width < 600 });
    t.after(() => page.close());
    await page.waitFor(`${C}.figures?.compiler === 'found' && ${C}.figures.uncompiled === 0 && !!document.querySelector('.reveal .slides .tikz > svg')`);
    await showSlide(page, 'Two');
    await showSlide(page, 'One');
    const places = await page.evaluate(PLACES);
    assert.ok(places.length > 10, `${places.length} parts`);
    writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL);
    await until(() => server.asked.some((path) => path.startsWith('/engine/')), 'the engine to be requested');
    await page.waitFor(`${STATE} === 'Compiling cr3bp.tex'`);
    assert.deepEqual(await page.evaluate(PLACES), places, 'while the engine is downloaded');
    await showSlide(page, 'Two');
    await showSlide(page, 'One');
    if (width > 600) {
      await caretAtEnd(page, `Reveal.getCurrentSlide().querySelector('p')`);
      await page.evaluate(`document.execCommand('insertText', false, ' Go.')`);
      await until(() => server.read().includes('<p>First slide Go.</p>'), 'the typed words in index.html');
    }
    assert.equal(await page.evaluate(`${C}.figures.compiling`), 'cr3bp');
    release();
    await until(() => written(join(root, 'tikz', 'cr3bp.js')).hash !== written('tikz/cr3bp.js').hash, 'the figure to be compiled', 60_000);
    await page.waitFor(`/^Compiled cr3bp.tex/.test(${STATE})`);
    assert.deepEqual((await page.evaluate(PLACES)).map(([place]) => place), places.map(([place]) => place), 'after the compile');
    clean(page);
  });
}

const SAID = `[...document.querySelectorAll('.beeson-edit-note:not([hidden])')].map((note) => note.textContent).join()`;
const BROKEN = {
  'without WebAssembly': { script: 'delete window.WebAssembly;' },
  'without DecompressionStream': { script: 'delete window.DecompressionStream;' },
  'without a worker': { script: `window.Worker = class { constructor() { throw new DOMException('no', 'SecurityError'); } };` },
  'with a worker that does not start': { files: { [ENGINE_WORKER]: 'throw new Error();' } },
  'with an engine that is not downloaded whole': { files: { [INDEX.replace('vendor/mp-tikz-wasm', '/engine')]: 'x' } },
};
for (const [what, { script = '', files = {} }] of Object.entries(BROKEN)) {
  test(`on a page ${what}, the state of the figures is the same as without the engine, and nothing is said`, { timeout: 60_000 }, async (t) => {
    const versioned = Object.fromEntries(Object.entries(files).flatMap(([path, text]) => [path, `@a1b2c3d4e5f6/${path}`].map((at) => [at, text])));
    const server = await managed(t, DECK, { files: versioned });
    const root = resolve(server.file, '..');
    mkdirSync(join(root, 'tikz'));
    writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SOURCE);
    const page = await open(browser, server.edit, { script });
    t.after(() => page.close());
    await page.waitFor(`${C}.compiles === false && ${C}.figures?.compiler === 'missing' && ${C}.figures.uncompiled === 1`, 30_000);
    assert.deepEqual(await page.evaluate(`({ errors: ${C}.figures.errors, job: ${C}.figures.job ?? null, said: ${SAID} })`), { errors: {}, job: null, said: '' });
    assert.ok(!existsSync(join(root, 'tikz', 'cr3bp.js')));
  });
}

const NO_SHELL = process.platform === 'win32' ? 'the fake latex is a shell script' : false;
test('where the engine cannot run, the figure is compiled with the LaTeX of the computer', { timeout: 60_000, skip: NO_SHELL }, async (t) => {
  const tool = `#!/bin/sh\necho 'beeson-figure-source.tex:1: compiled on the computer' > "$(echo "$*" | sed 's/.*-output-directory=\\([^ ]*\\).*/\\1/')/beeson-figure.log"\nexit 1\n`;
  const { edit } = await local(t, { bin: { latex: tool, dvisvgm: tool } });
  const page = await open(browser, sessionUrl(edit), { script: 'delete window.WebAssembly;' });
  t.after(() => page.close());
  await page.waitFor(`!!${C}.figures?.errors.cr3bp`, 30_000);
  assert.equal(await page.evaluate(`${C}.figures.errors.cr3bp[0].message`), 'compiled on the computer');
});

test('a figure is offered to the page of the host and not to a guest, and a page that only shows the deck is refused', { timeout: 60_000 }, async (t) => {
  const secret = 'the secret of the group for this test';
  const relay = await startRelay({ host: '127.0.0.1', secret });
  t.after(() => relay.close());
  const { edit } = await local(t);
  const ann = (await post(edit.port, `${edit.base}.session/hello`, { name: 'Ann' })).json();
  assert.equal((await post(edit.port, `${edit.base}.session/share`, { token: ann.token, relay: relay.url, secret })).status, 200);
  const at = `${relay.url}/${await guestKey(edit)}/.session/`;
  const host = { post: (route, body) => post(edit.port, `${edit.base}.session/${route}`, body), events: () => raw(edit.port, 'GET', `${edit.base}.session/events?token=${ann.token}&since=&hold=0&tex=1`) };
  const send = (route, body) => fetch(at + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const ben = await (await send('hello', { name: 'Ben' })).json();
  let count = 0;
  const figures = async () => (await host.post('hello', { name: `Cy ${++count}` })).json().figures;
  await fetch(`${at}events?token=${ben.token}&since=&hold=0&tex=1`);
  assert.equal((await figures()).compiler, 'missing');
  await host.events();
  const { job } = await until(async () => ((found) => found.job && found)(await figures()), 'the figure to be offered');
  assert.equal(job.client, ann.client);
  assert.equal((await send('figures/job', { token: ben.token, id: job.id })).status, 404);
  assert.equal((await send('figures/answer', { token: ben.token, id: job.id, answer: null })).status, 409);
  const offered = (await host.post('figures/job', { token: ann.token, id: job.id })).json();
  assert.deepEqual([offered.name, offered.source, offered.box, offered.lock, Object.keys(offered.files)], ['cr3bp', SOURCE, BOX, null, ['tikz/cr3bp.tex', 'preamble.tex']]);
  assert.equal((await host.post('figures/answer', { token: ann.token, id: job.id, answer: { light: 'x' } })).status, 409);
  const server = await managed(t, DECK);
  for (const route of ['job', 'answer']) assert.equal((await fetch(new URL(`.session/figures/${route}`, server.show), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403, route);
});

test('a talk folder without the engine is edited as before, and no page is asked to compile', async (t) => {
  const { root, talk, config } = talkFolder(t, DECK);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(talk, 'tikz'));
  writeFileSync(join(talk, 'tikz', 'cr3bp.tex'), SOURCE);
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config, TYCHO_TALK_TEXBIN: root } });
  t.after(() => stopEdit(edit));
  const hello = async (name) => (await post(edit.port, `${edit.base}.session/hello`, { name })).json();
  await raw(edit.port, 'GET', `${edit.base}.session/events?token=${(await hello('Ann')).token}&since=&hold=0&tex=1`);
  const { figures } = await hello('Ben');
  assert.deepEqual([figures.compiler, figures.job, figures.uncompiled], ['missing', undefined, 1]);
  const out = await compileFigure({ dir: talk, name: 'cr3bp', box: BOX, tools: { latex: null, dvisvgm: null } });
  assert.deepEqual(out, { errors: [{ file: null, line: null, message: 'latex is not found' }] });
});
