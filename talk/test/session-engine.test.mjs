import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { workerPolicy } from '../src/edit/policy.ts';
import { ENGINE_WORKER } from '../src/layout.mjs';
import { caretAtEnd, showSlide } from './helpers/apply.mjs';
import { C, clean, IPAD, open, PHONE, sessionUrl } from './helpers/client.mjs';
import { FAKE, withFake } from './helpers/fake-engine.mjs';
import { BOX, DECK, local, SMALL, SOURCE } from './helpers/figure-session.mjs';
import { managed } from './helpers/managed.mjs';
import { guestKey, post, raw, until } from './helpers/session.mjs';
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

const HANDHELD = {
  'of a phone': { width: 390, height: 844, mobile: true, script: PHONE },
  'of a tablet with a trackpad': { script: IPAD },
};

const UNLOADED = `onmessage = ({ data }) => 'job' in data && postMessage({ id: data.id, unable: 'not downloaded' });`;
const NO_ANSWER = `onmessage = ({ data }) => 'job' in data && (postMessage({ id: data.id, wait: 'load' }), postMessage({ unanswered: 1 }));`;
const WITHOUT_FONT = `onmessage = ({ data }) => 'job' in data && postMessage({ id: data.id, answer: { errors: [{ file: null, line: null, message: 'The font eurmo10 is not available. Use another font.' }], inputs: [], incomplete: true } });`;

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

