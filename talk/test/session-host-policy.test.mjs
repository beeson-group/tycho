import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { hostPolicy, runsInSession } from '../theme/edit.mjs';
import { open, sessionUrl, talk, TALK } from './helpers/client.mjs';
import { guestKey } from './helpers/session.mjs';

const SECRET = 'the secret of the group for this test';

const MODE = `
try {
  const t = new URLSearchParams(location.search).get('theme') || localStorage.getItem('beeson-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch (e) {}
`;

test('only the start of the theme and its choice of the mode run as inline scripts of a session', () => {
  for (const text of ['Beeson.start({});', ' Beeson.start() ', "Beeson.start({ controls: false, width: 1280, plugins: ['a', \"b\"], nested: { on: true, off: null } });", MODE]) {
    assert.equal(runsInSession(text), true, text);
  }
  const refused = [
    'Beeson.start({}); fetch(".session/share")',
    'Beeson.start({ a: alert(1) })',
    'Beeson.start({ a: b })',
    'Beeson.start({ [x]: 1 })',
    'Beeson.start({ a: `x` })',
    'Beeson.start({ get a() { return 1 } })',
    'Beeson.start(window.name)',
    'Beeson.start({}), alert(1)',
    'window.x = 1',
    `${MODE}alert(1)`,
  ];
  for (const text of refused) assert.equal(runsInSession(text), false, text);
});

test('the choice of the mode runs in a session with comments in front of it', () => {
  const line = '// the mode before the first paint, so that a light deck is not shown dark for a moment';
  const open = `/${'*'}`;
  const block = (text) => `${open} ${text} *${'/'}`;
  for (const text of [`\n${line}${MODE}`, `${block('the mode')}\n  ${line}${MODE}`, `${block('a')} ${block('b')}${MODE}`]) assert.equal(runsInSession(text), true, text);
  const refused = [`${line}\nalert(1)${MODE}`, `${open} open${MODE}`, `${MODE}// after\nalert(1)`, `${block('a')} alert(1) ${block('b')}${MODE}`, `// a\u2028alert(1)\n${MODE}`, `// a\ralert(1)\n${MODE}`];
  for (const text of refused) assert.equal(runsInSession(text), false, text);
  assert.equal(runsInSession(`${`${block('a')} `.repeat(100_000)}${MODE}`), true);
  assert.equal(runsInSession(`${'//'.repeat(200_000)}`), false);
});

test('the inline scripts that a session runs are read in linear time', () => {
  const began = performance.now();
  assert.equal(runsInSession(`Beeson.start(${' '.repeat(400_000)}x`), false);
  assert.equal(runsInSession(`Beeson.start({})${' '.repeat(400_000)}x`), false);
  assert.equal(runsInSession(`Beeson.start({ a: ${'['.repeat(200_000)}${']'.repeat(200_000)} })`), true);
  hostPolicy(`<script${' x'.repeat(200_000)}>Beeson.start({});</script>${'<script '.repeat(100_000)}`);
  assert.ok(performance.now() - began < 5000, `the scripts took ${Math.round(performance.now() - began)} ms`);
});

test('the policy of the page of the host names the hash of each inline script that it runs, and of no other', () => {
  const none = hostPolicy();
  assert.match(none, /^script-src 'self' 'sha256-[A-Za-z0-9+/=]+'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'$/);
  const policy = hostPolicy(`<script>Beeson.start({});</script><script>alert(1)</script><script type="application/json">Beeson.start({});</script><script src="a.js">Beeson.start({ a: 1 });</script>`);
  assert.equal(policy.match(/'sha256-[^']+'/g).length, 2);
  assert.equal(hostPolicy('<script>alert(1)</script><p onclick="x()">'), none);
});

const PLANTED = TALK.replace(
  '<section>\n  <h2>One</h2>',
  `<section>
  <h2 onclick="window.__handler = 1">One</h2>
  <img src="media/none.png" onerror="window.__handler = 2">
  <a id="planted-link" href="javascript:window.__handler = 3">link</a>
  <script>window.__inline = 1;</script>
  <script src="media/planted.json"></script>
  <iframe id="planted-frame" srcdoc="<script>parent.__framed = 1</script>"></iframe>`,
);

test('a script that a guest writes into the deck does not run in the page of the host or of a guest, and the deck and the editor start', async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const server = await talk(t, { deck: PLANTED, args: ['--relay', relay.url], env: { TYCHO_TALK_RELAY_SECRET: SECRET } });
  mkdirSync(join(server.talk, 'media'), { recursive: true });
  writeFileSync(join(server.talk, 'media', 'planted.json'), 'window.__file = 1;');
  writeFileSync(join(server.talk, 'media', 'drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__svg = 1;</script><rect width="10" height="10"/></svg>');
  const head = await fetch(sessionUrl(server.edit), { redirect: 'manual' });
  assert.match(head.headers.get('content-security-policy') ?? '', /^script-src 'self'/);
  const file = await fetch(`${server.edit.url}media/drawing.svg`);
  assert.equal(file.headers.get('content-security-policy'), hostPolicy());
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  for (const [who, base] of [['host', server.edit.url], ['guest', `${relay.url}/${await guestKey(server.edit)}/`]]) {
    const page = await open(browser, sessionUrl({ url: base }), { name: who });
    await page.evaluate(`(document.querySelector('h2').click(), document.getElementById('planted-link').click(), true)`);
    await new Promise((done) => setTimeout(done, 500));
    assert.deepEqual(await page.evaluate(`[window.__handler, window.__inline, window.__file, window.__framed, typeof Reveal.isReady, !!window.BeesonEditor]`), [null, null, null, null, 'function', true], who);
    const drawing = await browser.newPage({ width: 400, height: 300 });
    await drawing.goto(`${base}media/drawing.svg`);
    assert.equal(await drawing.evaluate(`window.__svg === undefined && document.documentElement.localName === 'svg'`), true, who);
  }
});

test('a page of another site can open the deck of the host, and can neither load its files nor start an export', async (t) => {
  const server = await talk(t);
  writeFileSync(join(server.talk, 'tex.js'), 'window.__tex = 1;');
  const url = `${server.edit.url}index.html`;
  const other = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><a href="${url}">deck</a>`));
  await new Promise((done) => other.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => (other.closeAllConnections(), other.close(done))));
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 800, height: 600 });
  await page.goto(`http://127.0.0.1:${other.address().port}/`);
  const loaded = await page.evaluate(`new Promise((done) => {
    const script = document.createElement('script');
    script.onload = () => done('loaded');
    script.onerror = () => done('refused');
    script.src = ${JSON.stringify(`${server.edit.url}tex.js`)};
    document.head.append(script);
  })`);
  assert.deepEqual([loaded, await page.evaluate('window.__tex ?? null')], ['refused', null]);
  await page.evaluate(`fetch(${JSON.stringify(`${server.edit.url}.session/pptx?mode=dark`)}, { method: 'POST', mode: 'no-cors' }).then(() => true, () => true)`);
  assert.equal((await fetch(`${server.edit.url}.session/pptx`)).status, 404, 'no export has started');
  await page.evaluate(`(document.querySelector('a').click(), true)`);
  await page.waitFor(`location.href.startsWith(${JSON.stringify(server.edit.url)}) && !!document.querySelector('.reveal.ready')`, 20_000);
});
