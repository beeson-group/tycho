import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { compileFigure } from '../scripts/figures.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { workerPolicy } from '../src/edit/policy.ts';
import { ENGINE_WORKER } from '../src/layout.mjs';
import { caretAtEnd, showSlide } from './helpers/apply.mjs';
import { C, clean, IPAD, open, PHONE, sessionUrl } from './helpers/client.mjs';
import { FAKE, INDEX, withFake, workerFiles } from './helpers/fake-engine.mjs';
import { ask, BOX, DECK, local, ofEngine, PREVIEWS, SMALL, SOURCE } from './helpers/figure-session.mjs';
import { managed } from './helpers/managed.mjs';
import { guestKey, post, raw, startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';
import { written } from './helpers/tex.mjs';

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

const withoutTex = process.env.TYCHO_TALK_TEXBIN;
before(() => (process.env.TYCHO_TALK_TEXBIN = resolve('test/tex')));
after(() => (withoutTex === undefined ? delete process.env.TYCHO_TALK_TEXBIN : (process.env.TYCHO_TALK_TEXBIN = withoutTex)));

const limitOf = (limit, short) => `{
  const later = window.setTimeout;
  let heard = false;
  window.setTimeout = (run, ms, ...rest) => later(run, heard && ms === ${limit} ? ${short} : ms, ...rest);
  const Own = window.Worker;
  window.Worker = class extends Own {
    constructor(...of) {
      super(...of);
      this.addEventListener('message', () => {
        heard = true;
        later(() => (heard = false));
      });
    }
  };
}`;

const WORKERS = `{
  window.__workers = [];
  window.__sent = [];
  const Own = window.Worker;
  window.Worker = class extends Own {
    constructor(...of) {
      super(...of);
      window.__workers.push('started');
      this.addEventListener('message', () => (window.__heard = performance.now()));
    }
    postMessage(message) {
      window.__sent.push(message);
      super.postMessage(message);
    }
    terminate() {
      window.__workers.push('ended');
      window.__kept = performance.now() - window.__heard;
      super.terminate();
    }
  };
}`;

test('the worker is started for the first figure, kept for the next one, and ended 5 min after the last one', { timeout: 120_000 }, async (t) => {
  const server = await managed(t, DECK.replace('<h2>Two</h2>', '<h2>Two</h2>\n  <div class="figure-box tikz" data-figure="line"></div>'), FAKE);
  const root = resolve(server.file, '..');
  mkdirSync(join(root, 'tikz'));
  for (const name of ['cr3bp', 'line']) writeFileSync(join(root, 'tikz', `${name}.tex`), SMALL);
  const page = await open(browser, server.edit, { script: WORKERS + limitOf(300_000, 3000) });
  t.after(() => page.close());
  const compiled = (name) => until(() => existsSync(join(root, 'tikz', `${name}.js`)), `${name}.js to be written`, 60_000);
  for (const name of ['cr3bp', 'line']) await compiled(name);
  await page.waitFor(`!${C}.figures.compiling`);
  await new Promise((done) => setTimeout(done, 1000));
  rmSync(join(root, 'tikz', 'line.js'));
  await compiled('line');
  assert.deepEqual(await page.evaluate('window.__workers'), ['started'], 'three figures are compiled by one worker');
  await page.waitFor(`window.__workers.at(-1) === 'ended'`, 20_000);
  const kept = await page.evaluate('window.__kept');
  assert.ok(kept > 2900 && kept < 8000, `the worker was ended ${kept} ms after its last message`);
  rmSync(join(root, 'tikz', 'line.js'));
  await compiled('line');
  assert.deepEqual(await page.evaluate('window.__workers'), ['started', 'ended', 'started']);
  assert.equal(await page.evaluate(`${C}.compiles`), true);
});

test('a newer source typed while the engine is downloaded does not start the download again', { timeout: 120_000 }, async (t) => {
  let release;
  const held = new Promise((done) => (release = done));
  const server = await managed(t, DECK, { ...FAKE, before: (path) => path.startsWith('/engine/') && held });
  t.after(release);
  const root = resolve(server.file, '..');
  mkdirSync(join(root, 'tikz'));
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SOURCE);
  cpSync(resolve('preamble.tex'), join(root, 'preamble.tex'));
  cpSync(resolve('tikz/cr3bp.js'), join(root, 'tikz', 'cr3bp.js'));
  const page = await open(browser, server.edit, { script: WORKERS });
  t.after(() => page.close());
  await page.waitFor(`${C}.figures?.compiler === 'found' && ${C}.figures.uncompiled === 0`);
  const preview = (source) => page.evaluate(`(window.__previews ??= []).push(${C}.transport.post('figures/preview', { token: ${C}.token, name: 'cr3bp', source: ${JSON.stringify(source)}, box: ${JSON.stringify(BOX)} }))`);
  await preview(SMALL);
  await until(() => server.asked.some((path) => path.startsWith('/engine/')), 'the engine to be requested');
  await preview(SMALL.replace('(1,1)', '(2,1)'));
  assert.deepEqual(await page.evaluate('window.__previews[0]'), { superseded: true });
  await page.waitFor(`window.__sent.filter((message) => 'job' in message).length === 2`);
  release();
  assert.ok((await page.evaluate('window.__previews[1]')).figure.hash);
  assert.deepEqual(await page.evaluate('window.__workers'), ['started']);
  assert.equal(server.asked.filter((path) => path === `/engine/${INDEX}`).length, 1);
  clean(page);
});

const ENDLESS = 'endless';
for (const [source, what, workers] of [
  ['slow', 'after a pass that ends within 3 s is compiled by the same worker', 1],
  [ENDLESS, 'after a pass that does not end is compiled by a new worker', 2],
]) {
  test(`a newer preview ${what}`, { timeout: 60_000 }, async (t) => {
    const server = await managed(t, DECK, FAKE);
    const root = resolve(server.file, '..');
    mkdirSync(join(root, 'tikz'));
    writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SOURCE);
    cpSync(resolve('preamble.tex'), join(root, 'preamble.tex'));
    cpSync(resolve('tikz/cr3bp.js'), join(root, 'tikz', 'cr3bp.js'));
    const page = await open(browser, server.edit, { script: PREVIEWS });
    t.after(() => page.close());
    await page.waitFor(`${C}.figures?.compiler === 'found' && ${C}.figures.uncompiled === 0`);
    await page.evaluate(ask(source, 0));
    await page.waitFor(`window.__told.at(-1) === 'pass'`);
    await page.evaluate(ask(SMALL, 1));
    await page.waitFor('!!window.__answers[1]', 20_000);
    assert.deepEqual(await page.evaluate(`({ compiled: !!window.__answers[1].figure?.hash, superseded: window.__answers[0]?.superseded, compiles: ${C}.compiles, workers: window.__workers })`), { compiled: true, superseded: true, compiles: true, workers });
  });
}

test('a worker that starts a canceled pass after the newer preview was sent to it is ended as well', { timeout: 60_000 }, async (t) => {
  const answer = { errors: [{ file: null, line: null, message: 'compiled by the new worker' }], inputs: [] };
  const late = `let stuck = false;
onmessage = ({ data }) => {
  if (stuck || !data.job) return;
  if (data.job.source !== '${ENDLESS}') return postMessage({ id: data.id, answer: ${JSON.stringify(answer)} });
  stuck = true;
  postMessage({ id: data.id, wait: 'load' });
  setTimeout(() => postMessage({ id: data.id, wait: 'pass' }), 2000);
};`;
  const server = await managed(t, DECK, { engine: INDEX, files: workerFiles(late) });
  const root = resolve(server.file, '..');
  mkdirSync(join(root, 'tikz'));
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SOURCE);
  cpSync(resolve('preamble.tex'), join(root, 'preamble.tex'));
  cpSync(resolve('tikz/cr3bp.js'), join(root, 'tikz', 'cr3bp.js'));
  const page = await open(browser, server.edit, { script: PREVIEWS });
  t.after(() => page.close());
  await page.waitFor(`${C}.figures?.compiler === 'found' && ${C}.figures.uncompiled === 0`);
  await page.evaluate(ask(ENDLESS, 0));
  await page.waitFor(`window.__told.at(-1) === 'load'`, 10_000);
  await page.evaluate(ask(SMALL, 1));
  await page.waitFor('!!window.__answers[1]', 20_000);
  assert.deepEqual(await page.evaluate(`({ errors: window.__answers[1].errors, compiles: ${C}.compiles, workers: window.__workers })`), { errors: answer.errors, compiles: true, workers: 2 });
});

test('WebAssembly is allowed in the worker of the engine and not on a page', async (t) => {
  const { edit } = await local(t, { install: withFake });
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
    const server = await managed(t, DECK, { ...FAKE, before: (path) => path.startsWith('/engine/') && held });
    t.after(release);
    const root = resolve(server.file, '..');
    mkdirSync(join(root, 'tikz'));
    writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SOURCE);
    cpSync(resolve('preamble.tex'), join(root, 'preamble.tex'));
    cpSync(resolve('tikz/cr3bp.js'), join(root, 'tikz', 'cr3bp.js'));
    const page = await open(browser, server.edit, { width, height });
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
const SILENT = '{ const later = window.setTimeout; window.setTimeout = (run, ms, ...rest) => later(run, ms === 120_000 ? 300 : ms, ...rest); }';
const HANDHELD = {
  'of a phone': { width: 390, height: 844, mobile: true, script: PHONE },
  'of a tablet with a trackpad': { script: IPAD },
};
const BROKEN = {
  ...HANDHELD,
  'without WebAssembly': { script: 'delete window.WebAssembly;' },
  'without DecompressionStream': { script: 'delete window.DecompressionStream;' },
  'without a worker': { script: `window.Worker = class { constructor() { throw new DOMException('no', 'SecurityError'); } };` },
};
for (const [what, options] of Object.entries(BROKEN)) {
  test(`on a page ${what}, the state of the figures is the same as without the engine, and nothing is said`, { timeout: 60_000 }, async (t) => {
    const server = await managed(t, DECK, { engine: INDEX });
    const root = resolve(server.file, '..');
    mkdirSync(join(root, 'tikz'));
    writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SOURCE);
    const page = await open(browser, server.edit, options);
    t.after(() => page.close());
    await page.waitFor(`${C}.compiles === false && ${C}.figures?.compiler === 'missing' && ${C}.figures.uncompiled === 1`, 30_000);
    assert.deepEqual(await page.evaluate(`({ errors: ${C}.figures.errors, job: ${C}.figures.job ?? null, said: ${SAID} })`), { errors: {}, job: null, said: '' });
    assert.ok(!existsSync(join(root, 'tikz', 'cr3bp.js')));
    if (HANDHELD[what]) assert.deepEqual(server.asked.filter(ofEngine), []);
  });
}

const UNLOADED = `onmessage = ({ data }) => 'job' in data && postMessage({ id: data.id, unable: 'not downloaded' });`;
const NO_ANSWER = `onmessage = ({ data }) => 'job' in data && (postMessage({ id: data.id, wait: 'load' }), postMessage({ unanswered: 1 }));`;
const WITHOUT_FONT = `onmessage = ({ data }) => 'job' in data && postMessage({ id: data.id, answer: { errors: [{ file: null, line: null, message: 'The font eurmo10 is not available. Use another font.' }], inputs: [], incomplete: true } });`;
const DROPPED = 'The figure was not compiled, since the connection was lost. Edit the figure to try again.';
const LOST = {
  'gets no answer in 120 s': { script: limitOf(120_000, 300), files: FAKE.files, wait: true, message: DROPPED },
  'is answered and not downloaded in 120 s': { script: limitOf(120_000, 300), files: workerFiles(`${NO_ANSWER}; { const own = onmessage; onmessage = (ev) => (own(ev), postMessage({ unanswered: 0 })); }`) },
  'is not downloaded': { files: workerFiles(UNLOADED) },
  'has a worker that says nothing in 120 s': { script: SILENT, files: workerFiles('onmessage = () => {};') },
  'has a worker that is not downloaded': { files: workerFiles('throw new Error();') },
};
for (const [what, { script = '', files, wait = false, message = 'latex is not found' }] of Object.entries(LOST)) {
  test(`a figure whose engine ${what} is given once and ends with a message, and it is compiled by the engine at its next change`, { timeout: 60_000 }, async (t) => {
    const served = { ...files };
    let lost = wait;
    const server = await managed(t, DECK, { engine: INDEX, files: served, before: (path) => lost && path.startsWith('/engine/') && new Promise(() => {}) });
    const root = resolve(server.file, '..');
    mkdirSync(join(root, 'tikz'));
    writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SOURCE);
    const page = await open(browser, server.edit, { script: `window.__later = window.setTimeout;${script}` });
    t.after(() => page.close());
    await page.waitFor(`!!${C}.figures?.errors.cr3bp`, 30_000);
    await new Promise((done) => setTimeout(done, 1500));
    assert.deepEqual(await page.evaluate(`({ errors: ${C}.figures.errors.cr3bp, compiling: ${C}.figures.compiling, compiles: ${C}.compiles, said: ${SAID} })`), { errors: [{ file: null, line: null, message }], compiling: null, compiles: true, said: '' });
    assert.equal(server.asked.filter((path) => path.endsWith('/figures/job')).length, 1);
    lost = false;
    Object.assign(served, FAKE.files);
    await page.evaluate('(window.setTimeout = window.__later, true)');
    writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL);
    await until(() => existsSync(join(root, 'tikz', 'cr3bp.js')), 'the changed figure to be compiled', 30_000);
  });
}

test('a figure that does not end is stopped after 30 s with a message, and it is compiled once it is corrected', { timeout: 60_000 }, async (t) => {
  const server = await managed(t, DECK, FAKE);
  const root = resolve(server.file, '..');
  mkdirSync(join(root, 'tikz'));
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), ENDLESS);
  const page = await open(browser, server.edit, { script: limitOf(30_000, 3000) });
  t.after(() => page.close());
  await page.waitFor(`!!${C}.figures?.errors.cr3bp`, 30_000);
  assert.deepEqual(await page.evaluate(`${C}.figures.errors.cr3bp`), [{ file: null, line: null, message: 'latex does not run: it did not end within 30 s' }]);
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL);
  await until(() => existsSync(join(root, 'tikz', 'cr3bp.js')), 'the corrected figure to be compiled', 30_000);
});

const REFUSED = {
  'is not valid': [`{ light: 'x' }`, 'latex failed without an error in its log'],
  'is refused with 413': [`{ light: 'é'.repeat(9 * 1024 * 1024) }`, 'latex failed without an error in its log'],
  'is larger than 16 MB': [`{ light: 'x'.repeat(17 * 1024 * 1024) }`, 'tikz/cr3bp.js would be larger than 16 MB'],
};
for (const [what, [answer, message]] of Object.entries(REFUSED)) {
  test(`without LaTeX, an answer that ${what} is given once, and the figure ends with a message`, { timeout: 60_000 }, async (t) => {
    const { edit, output } = await local(t, { install: (talk) => withFake(talk, `onmessage = ({ data }) => 'job' in data && postMessage({ id: data.id, answer: ${answer} });`) });
    const page = await open(browser, sessionUrl(edit), { script: `window.__jobs = 0; { const own = window.fetch; window.fetch = (at, ...rest) => (/figures\\/job$/.test(at) && window.__jobs++, own(at, ...rest)); }` });
    t.after(() => page.close());
    await page.waitFor(`!!${C}.figures?.errors.cr3bp`, 20_000);
    await new Promise((done) => setTimeout(done, 1000));
    assert.deepEqual(await page.evaluate(`({ jobs: window.__jobs, errors: ${C}.figures.errors.cr3bp, compiling: ${C}.figures.compiling, uncompiled: ${C}.figures.uncompiled })`), { jobs: 1, errors: [{ file: 'tikz/cr3bp.tex', line: null, message }], compiling: null, uncompiled: 1 });
    assert.ok(!existsSync(output));
  });
}

const NO_SHELL = process.platform === 'win32' ? 'the fake latex is a shell script' : false;
for (const [what, { worker, ...options }] of Object.entries({ 'where the engine cannot run': { script: 'delete window.WebAssembly;' }, 'where the engine is not downloaded': { worker: UNLOADED }, 'where the connection is lost': { worker: NO_ANSWER, script: limitOf(120_000, 300) }, 'where the engine does not have a font': { worker: WITHOUT_FONT }, 'on a phone': HANDHELD['of a phone'] })) {
  test(`${what}, the figure is compiled with the LaTeX of the computer`, { timeout: 60_000, skip: NO_SHELL }, async (t) => {
    const tool = `#!/bin/sh\necho 'beeson-figure-source.tex:1: compiled on the computer' > "$(echo "$*" | sed 's/.*-output-directory=\\([^ ]*\\).*/\\1/')/beeson-figure.log"\nexit 1\n`;
    const { talk, edit, output } = await local(t, { install: (talk) => withFake(talk, worker), bin: { latex: tool, dvisvgm: tool } });
    const page = await open(browser, sessionUrl(edit), options);
    t.after(() => page.close());
    await page.waitFor(`!!${C}.figures?.errors.cr3bp`, 30_000);
    const first = await page.evaluate(`${C}.figures.compiled.cr3bp`);
    writeFileSync(join(talk, 'tikz', 'cr3bp.tex'), SMALL);
    await page.waitFor(`${C}.figures.compiled.cr3bp > ${first} && !${C}.figures.compiling`, 30_000);
    assert.equal(await page.evaluate(`${C}.figures.errors.cr3bp?.[0].message`), 'compiled on the computer');
    assert.ok(!existsSync(output));
  });
}

test('a figure is offered to the page of the host and not to a guest, and a page that only shows the deck is refused', { timeout: 60_000 }, async (t) => {
  const secret = 'the secret of the group for this test';
  const relay = await startRelay({ host: '127.0.0.1', secret });
  t.after(() => relay.close());
  const { edit } = await local(t, { install: withFake });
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
  const server = await managed(t, DECK, FAKE);
  for (const route of ['job', 'answer']) assert.equal((await fetch(new URL(`.session/figures/${route}`, server.show), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403, route);
});

test('no figure is offered to a viewer whose page says that it can compile, nor to an editor who has become a viewer', async (t) => {
  const { session } = await managed(t, DECK, FAKE);
  const call = async (role, method, route, { query = '', body = '' }) => {
    const request = { method, path: `/p/1/.session/${route}`, query, headers: { 'content-type': 'application/json' }, body: Buffer.from(body), direct: true };
    const answer = await session.handle(request, `.session/${route}`, { userId: 'ben', name: 'Ben', role, direct: true });
    assert.equal(answer.status, 200, `${route} of a person with the role ${role}`);
    return JSON.parse(answer.body);
  };
  const hello = (role) => call(role, 'POST', 'hello', { body: JSON.stringify({ name: 'Ben' }) });
  const polled = async (role, token) => {
    await call(role, 'GET', 'events', { query: `token=${token}&tex=1&since=&hold=0` });
    return (await hello('viewer')).figures.compiler;
  };
  assert.equal(await polled('viewer', (await hello('viewer')).token), 'missing');
  const { token } = await hello('editor');
  assert.equal(await polled('editor', token), 'found');
  assert.equal(await polled('viewer', token), 'missing');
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
