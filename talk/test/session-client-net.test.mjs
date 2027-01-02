import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { caretAtEnd, front } from './helpers/apply.mjs';
import { C, clean, converge, loads, ONLINE, open, sessionUrl, show, SIGTERM_TELLS_THE_PAGES, STATE, talk, TALK, TEXT } from './helpers/client.mjs';
import { ANSWERS, NET } from './helpers/net.mjs';
import { ROWS } from './helpers/offline.mjs';
import { PAGE_KEY } from './helpers/page-key.mjs';
import { click, press, type, typeKeys } from './helpers/editor.mjs';
import { until } from './helpers/session.mjs';

const el = (slide, selector) => `document.querySelectorAll('.reveal .slides > section')[${slide}].querySelector(${JSON.stringify(selector)})`;
const INERT = `document.querySelector('.reveal .slides').inert`;
const DIALOG = `document.querySelector('dialog.beeson-edit-dialog[open]')`;
const REFUSED = [/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_SOCKET_NOT_CONNECTED/, /status of 502/, /status of 404 .*\/\.session\/events\?/];
const OFFLINE = `__net.clear() && __net.rule('/.session/', 'cut') && __net.cut('/.session/') && __net.drop('/.session/')`;
const paragraph = (text) => /<h2>One<\/h2>\n  <p>([^<]*)<\/p>/.exec(text)?.[1];
const COPIES = `new Promise((done) => {
  const r = indexedDB.open('beeson-session', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('copies', { keyPath: 'id' }).createIndex('key', 'key');
  r.onsuccess = () => {
    const get = r.result.transaction('copies').objectStore('copies').index('key').getAll(${PAGE_KEY});
    get.onsuccess = () => done(get.result.length);
  };
})`;

async function waiting(t, edit = ' slow', script = '') {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: `${NET}\n${script}` });
  await converge(server, [page]);
  await page.evaluate(`__net.rule('/.session/op', 'hold')`);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await type(page, edit);
  await page.waitFor(`__net.held.length === 1`);
  writeFileSync(server.file, server.read().replace('<title>A session</title>', '<title>A session, renamed</title>'));
  await page.waitFor(`${INERT} && ${STATE} === 'Saving…'`);
  return { browser, server, page };
}

test('letters typed while a page waits to load again after a change of the head reach index.html', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  await converge(server, [page]);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await page.evaluate(`(() => {
    const p = ${el(0, 'p')};
    let n = 0;
    window.__typing = setInterval(() => document.execCommand('insertText', false, 'abcdefghijklmnopqrstuvwxyz'[n++ % 26]), 20);
    addEventListener('pagehide', () => sessionStorage.setItem('__shown', p.textContent));
    return true;
  })()`);
  await page.waitFor(`${el(0, 'p')}.textContent.length > 'First slide'.length + 10`);
  writeFileSync(server.file, server.read().replace('<title>A session</title>', '<title>A session, renamed</title>'));
  await until(async () => (await loads(page).catch(() => 0)) > 1, 'the page to load again');
  await page.waitFor(`document.readyState === 'complete' && ${ONLINE}`);
  const shown = await page.evaluate(`sessionStorage.getItem('__shown')`);
  assert.ok(shown.length > 'First slide'.length + 10, shown);
  await until(() => paragraph(server.read()) === shown, 'index.html to hold the letters shown at the unload', 10_000).catch((e) => {
    throw new Error(`${e.message}: ${paragraph(server.read())} where the page showed ${shown}`);
  });
  assert.equal(await page.evaluate(`${el(0, 'p')}.textContent`), shown);
  assert.equal(await page.evaluate(COPIES), 0);
  assert.equal(await page.evaluate(STATE), 'Saved');
  clean(page);
});

const SLOW_DELETE = `if (!sessionStorage.getItem('__slow')) {
  sessionStorage.setItem('__slow', '1');
  const d = IDBObjectStore.prototype.delete;
  IDBObjectStore.prototype.delete = function (k) {
    const end = Date.now() + 300;
    const spin = () => (Date.now() < end ? (this.count().onsuccess = spin) : d.call(this, k));
    spin();
  };
}`;

test('a page that must load again while offline reconnects first, and loads again once its edit is acknowledged', { timeout: 120_000 }, async (t) => {
  const { server, page } = await waiting(t, ' slow', SLOW_DELETE);
  await page.evaluate(OFFLINE);
  await page.waitFor(`/^Offline/.test(${STATE}) && ${C}.retryAt - Date.now() > 3000`, 20_000);
  assert.equal(await loads(page), 1);
  assert.equal(await page.evaluate(INERT), true);
  assert.equal(await page.evaluate(`${C}.acked()`), false);
  await page.evaluate(`__net.clear()`);
  await front(page);
  await click(page, '.beeson-session-action').catch((e) => {
    if (!/Inspected target navigated or closed/.test(e.message)) throw e;
  });
  await until(async () => (await loads(page).catch(() => 0)) > 1, 'the page to load again');
  await page.waitFor(`document.readyState === 'complete' && ${ONLINE}`);
  const text = await converge(server, [page]);
  assert.equal(text, TALK.replace('<p>First slide</p>', '<p>First slide slow</p>').replace('<title>A session</title>', '<title>A session, renamed</title>'));
  assert.equal(await page.evaluate(COPIES), 0);
  assert.equal(await loads(page), 2);
  clean(page, REFUSED);
});

test('a session that ends while a page waits to load again shows its dialog, with the edit in the copy', { timeout: 120_000, skip: process.platform === 'win32' && 'signals' }, async (t) => {
  const { server, page } = await waiting(t);
  server.edit.child.kill('SIGTERM');
  await server.edit.exited;
  server.edit = null;
  await page.waitFor(`${DIALOG}?.querySelector('h3').textContent === 'The session has ended'`);
  assert.deepEqual(await page.evaluate(`({ text: ${DIALOG}.querySelector('p').textContent, inert: ${INERT}, loads: Number(sessionStorage.getItem('__loads')) })`), {
    text: 'Your changes up to now are in index.html. Your changes on slide 1 were not saved to index.html.',
    inert: false,
    loads: 1,
  });
  await page.evaluate(`(${C}.shell.download = (text) => (window.__copy = text), true)`);
  await page.evaluate(`[...${DIALOG}.querySelectorAll('.row button')].find((b) => b.textContent === 'Download a copy').click()`);
  const copy = await page.evaluate('window.__copy');
  assert.ok(copy.includes('<p>First slide slow</p>') && copy.includes('<title>A session, renamed</title>'), copy);
  clean(page, REFUSED);
});

const VERSION = 'index.html?edit&session';
const NOT_RUNNING = "The host's edit command is not running";
const button = (label) => `[...${DIALOG}.querySelectorAll('.row button')].find((b) => b.textContent === ${JSON.stringify(label)})`;

test('a page whose fetch of its version fails or is answered 502 says that the host is not running, and joins once an answer comes', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const relayed = `__net.rule(${JSON.stringify(VERSION)}, 'answer', { status: 502, body: 'no edit command is registered for this session', type: 'text/plain' })`;
  const page = await open(browser, sessionUrl(server.edit), { script: `${NET}\n${relayed};`, ready: false });
  await page.waitFor(`${DIALOG}?.querySelector('h3').textContent === ${JSON.stringify(NOT_RUNNING)}`);
  assert.deepEqual(await page.evaluate(`({ text: ${DIALOG}.querySelector('p').textContent, buttons: [...${DIALOG}.querySelectorAll('.row button')].map((b) => b.textContent) })`), {
    text: 'This link works again once the host starts it.',
    buttons: ['Try now'],
  });
  await page.waitFor(`__net.count(${JSON.stringify(VERSION)}) === 2`);
  assert.deepEqual(await page.evaluate(`({ client: window.BeesonSession.client(), dialog: ${DIALOG}?.querySelector('h3').textContent })`), { client: null, dialog: NOT_RUNNING });
  await page.evaluate(`__net.clear() && __net.rule(${JSON.stringify(VERSION)}, 'cut', { times: 1 }) && (${button('Try now')}.click(), true)`);
  await page.waitFor(`__net.count(${JSON.stringify(VERSION)}) === 3`);
  assert.equal(await page.evaluate(`${DIALOG}?.querySelector('h3').textContent`), NOT_RUNNING);
  await page.evaluate(`${button('Try now')}.click()`);
  await page.waitFor(ONLINE);
  assert.equal(await page.evaluate(`!!${DIALOG}`), false);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await type(page, ' joined');
  assert.equal(await converge(server, [page]), TALK.replace('<p>First slide</p>', '<p>First slide joined</p>'));
  clean(page, [/status of 502/, /Failed to fetch/]);
});


test('a page asks before it unloads only while this browser cannot keep an edit that is not acknowledged, and otherwise keeps no listener, which would keep it out of the back-forward cache of Firefox', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const listenersOf = async (p) => (await p.send('Runtime.evaluate', { expression: `getEventListeners(window).beforeunload?.length ?? 0`, includeCommandLineAPI: true, returnByValue: true })).result.value;
  const asksOf = (p) => p.evaluate(`(() => { const ev = new Event('beforeunload', { cancelable: true }); dispatchEvent(ev); return ev.defaultPrevented; })()`);

  const keeping = await open(browser, sessionUrl(server.edit), { name: 'Ben', script: NET });
  await converge(server, [keeping]);
  const before = await listenersOf(keeping);
  await keeping.evaluate(`__net.rule('/.session/op', 'hold')`);
  await show(keeping, 'Two');
  await caretAtEnd(keeping, el(1, 'p'));
  await type(keeping, ' kept');
  await keeping.waitFor(`__net.held.length === 1`);
  await keeping.waitFor(`(${ROWS}).then((rows) => rows.some((r) => r.mine.includes('<p>Second slide kept</p>')))`);
  assert.deepEqual({ asks: await asksOf(keeping), listeners: await listenersOf(keeping) }, { asks: false, listeners: before });
  await keeping.evaluate(`__net.clear() && __net.release('/.session/op')`);
  await converge(server, [keeping]);
  await keeping.close();

  const page = await open(browser, sessionUrl(server.edit), { script: `${NET}\nIDBFactory.prototype.open = function () { throw new DOMException('The operation is insecure.', 'SecurityError'); };` });
  await converge(server, [page]);
  const listeners = () => listenersOf(page);
  const asks = () => asksOf(page);
  const idle = await listeners();
  assert.equal(await asks(), false);
  await page.evaluate(`__net.rule('/.session/op', 'hold')`);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await type(page, ' held');
  await page.waitFor(`__net.held.length === 1`);
  assert.deepEqual({ asks: await asks(), listeners: await listeners() }, { asks: true, listeners: idle + 1 });
  await page.evaluate(`__net.clear() && __net.release('/.session/op')`);
  await converge(server, [page]);
  assert.deepEqual({ asks: await asks(), listeners: await listeners() }, { asks: false, listeners: idle });
  await page.evaluate(OFFLINE);
  await type(page, ' offline');
  await page.waitFor(`/^Offline/.test(${STATE})`);
  assert.equal(await asks(), true);
  await page.evaluate(`__net.clear() && __net.rule('/.session/op', 'hold') && (${C}.tryNow(), true)`);
  await page.waitFor(`__net.held.length === 1`);
  assert.equal(await asks(), true);
  if (SIGTERM_TELLS_THE_PAGES) {
    server.edit.child.kill('SIGTERM');
    await server.edit.exited;
    server.edit = null;
    await page.waitFor(`${C}.connection === 'ended'`);
    assert.equal(await listeners(), idle);
  }
  clean(page, REFUSED);
});

const ASKED = (part) => `(${ROWS}).then((rows) => ({ asking: ${C}.asking, copied: rows.some((r) => r.mine.includes(${JSON.stringify(part)})) }))`;

async function reload(page) {
  let accepted = false;
  const accept = setInterval(() => page.send('Page.handleJavaScriptDialog', { accept: true }).then(() => (accepted = true), () => {}), 100);
  accept.unref();
  const count = await loads(page);
  await page.evaluate('location.reload()').catch(() => {});
  await until(async () => (await loads(page).catch(() => 0)) > count, 'the page to load again', 30_000);
  clearInterval(accept);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await page.waitFor(ONLINE);
  return accepted;
}

test('a page asks before it unloads until the copy in this browser contains its newest edit, which a reload right after the edit thus does not lose without a prompt', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: NET });
  await converge(server, [page]);
  await page.evaluate(`__net.rule('/.session/op', 'hold')`);
  await show(page, 'Two');
  await caretAtEnd(page, el(1, 'p'));
  await press(page, 'Enter');
  await typeKeys(page, 'Inserted');
  await page.waitFor(`__net.held.length > 0 && ${TEXT}.includes('Inserted')`);
  const before = await page.evaluate(ASKED('Inserted'));
  assert.ok(before.asking || before.copied, `the page asks while its copy does not hold the edit: ${JSON.stringify(before)}`);
  const accepted = await reload(page);
  const kept = accepted || (await until(() => server.read().includes('Inserted') || null, 'the edit to reach index.html', 10_000).catch(() => false));
  assert.ok(kept,`the edit is in index.html after the reload, or the page asked before it left: ${JSON.stringify(before)}`);
});

test('a page whose copy contains its edit does not ask before a reload, and its edit reaches index.html', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: NET });
  await converge(server, [page]);
  await page.evaluate(`__net.rule('/.session/op', 'hold')`);
  await show(page, 'Two');
  await caretAtEnd(page, el(1, 'p'));
  await press(page, 'Enter');
  await typeKeys(page, 'Inserted');
  await page.waitFor(`(${ASKED('Inserted')}).then((x) => x.copied && !x.asking)`, 10_000);
  assert.equal(await reload(page), false, 'the page did not ask');
  await until(() => server.read().includes('Inserted') || null, 'the edit to reach index.html', 10_000);
});

const LACKS = (part) => `(${ROWS}).then((rows) => rows.length > 0 && !rows.some((r) => r.mine.includes(${JSON.stringify(part)})))`;

const REDO = process.platform === 'darwin' ? 'Mod+Shift+Z' : 'Mod+Y';
const AT_REDO = `(${C}.on('settled', () => ${C}.snapshot().mine.includes(' Zed') && setTimeout(() => (window.__asking ??= ${C}.asking))), true)`;

const SLOW_OPEN = `{
  const opened = IDBFactory.prototype.open;
  let first = true;
  IDBFactory.prototype.open = function (name, ...rest) {
    const r = opened.call(this, name, ...rest);
    if (name !== 'beeson-session' || !first) return r;
    first = false;
    let onsuccess = null;
    Object.defineProperty(r, 'onsuccess', { configurable: true, get: () => onsuccess, set: (fn) => (onsuccess = fn) });
    r.addEventListener('success', (e) => window.setTimeout(() => onsuccess?.call(r, e), 4000));
    return r;
  };
}`;

async function undone(t) {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: `${NET}\n${SLOW_OPEN}` });
  await converge(server, [page]);
  await page.evaluate(OFFLINE);
  await page.waitFor(`/^Offline/.test(${STATE})`);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await type(page, ' Zed');
  await page.waitFor(`(${ASKED(' Zed')}).then((x) => x.copied && !x.asking)`);
  await press(page, 'Mod+Z');
  await page.waitFor(`!${TEXT}.includes('Zed')`);
  await page.waitFor(LACKS(' Zed'));
  return page;
}

test('a page asks before it unloads after a Redo that follows an offline Undo, until its copy contains the Redo', { timeout: 240_000 }, async (t) => {
  const page = await undone(t);
  await page.evaluate(AT_REDO);
  await press(page, REDO);
  await page.waitFor('window.__asking !== undefined');
  assert.equal(await page.evaluate('window.__asking'), true, 'the page asks once it read the Redo');
});

test('an edit of another person does not stop a page from asking before it unloads while its copy lacks the newest edit of the page', { timeout: 240_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: NET });
  await converge(server, [page]);
  await page.evaluate(`__net.rule('/.session/op', 'hold')`);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await type(page, ' Mine');
  await page.waitFor(`(${ASKED(' Mine')}).then((x) => x.copied && !x.asking)`);
  await page.evaluate(`(() => {
    const fetched = window.fetch;
    const released = new Promise((done) => (window.__again = () => (done(), true)));
    window.fetch = function (input, init) {
      const answer = fetched.call(this, input, init);
      if (!String(input instanceof Request ? input.url : input).includes('/.session/events')) return answer;
      return answer.then(async (r) => {
        if (!(await r.clone().text()).includes('Again')) return r;
        window.__held = true;
        await released;
        return r;
      });
    };
    return true;
  })()`);
  writeFileSync(server.file, server.read().replace('<p>Second slide</p>', '<p>Second slide Remote</p>'));
  await page.waitFor(`${TEXT}.includes('Remote')`);
  await page.waitFor(`(${ASKED('Remote')}).then((x) => x.copied)`);
  writeFileSync(server.file, server.read().replace('<p>Second slide Remote</p>', '<p>Second slide Remote Again</p>'));
  await page.waitFor('window.__held === true');
  await page.evaluate(`IDBObjectStore.prototype.put = function () { throw new DOMException('The quota was exceeded.', 'QuotaExceededError'); }; true`);
  await type(page, ' More');
  await page.evaluate(`(${C}.on('settled', () => ${C}.snapshot().mine.includes('Again') && setTimeout(() => (window.__asking ??= ${C}.asking))), window.__again())`);
  await page.waitFor(`window.__asking !== undefined && ${TEXT}.includes('Again')`);
  assert.deepEqual(await page.evaluate(`(${ASKED(' More')}).then((x) => ({ ...x, asking: window.__asking }))`), { asking: true, copied: false });
});

const TOLD = `window.__told = new Promise((done) => { const off = ${C}.port.onChange(() => { off(); done({ asking: ${C}.asking, hellos: __net.count('/.session/hello') }); }); }); true`;

test('a page asks before it unloads for an edit typed while IndexedDB does not answer, also once its copy cannot be kept', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const silent = `{
    const query = LockManager.prototype.query;
    LockManager.prototype.query = function () { return new Promise((done) => window.setTimeout(done, 2000)).then(() => query.call(this)); };
    const opened = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, ...rest) { return name === 'beeson-session' ? {} : opened.call(this, name, ...rest); };
    const later = window.setTimeout;
    window.setTimeout = function (fn, ...rest) {
      if (!String(fn).includes('IndexedDB did not answer')) return later.call(this, fn, ...rest);
      window.__openWait = () => (fn(), true);
      return 0;
    };
  }`;
  const page = await open(browser, sessionUrl(server.edit), { script: `${NET}\n__net.rule('/.session/', 'cut');\n${silent}`, wait: false });
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await page.evaluate(TOLD);
  await type(page, ' Early');
  assert.deepEqual(await page.evaluate('window.__told'), { asking: true, hellos: 0 });
  await page.waitFor(`typeof window.__openWait === 'function'`);
  await page.evaluate('window.__openWait()');
  await page.waitFor(`/cannot be kept/.test(${STATE}) && ${C}.connection === 'offline'`);
  assert.equal(await page.evaluate(`${C}.asking`), true, 'the page asks while its copy cannot be kept');
});

test('a page asks before it unloads once its copy is deleted under it and cannot be written again, until its edit is acknowledged', { timeout: 240_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: NET });
  await converge(server, [page]);
  await page.evaluate(OFFLINE);
  await page.waitFor(`/^Offline/.test(${STATE})`);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await type(page, ' Zed');
  await page.waitFor(`(${ASKED(' Zed')}).then((x) => x.copied && !x.asking)`);
  await page.send('Storage.clearDataForOrigin', { origin: await page.evaluate('location.origin'), storageTypes: 'indexeddb' });
  await page.evaluate(`IDBObjectStore.prototype.put = function () { throw new DOMException('The quota was exceeded.', 'QuotaExceededError'); }; true`);
  await page.waitFor(`/cannot be kept/.test(${STATE})`, 30_000);
  assert.deepEqual(await page.evaluate(ASKED(' Zed')), { asking: true, copied: false });
  await page.evaluate(`__net.clear() && (${C}.tryNow(), true)`);
  await page.waitFor(`${C}.acked() && !${C}.asking`);
  await until(() => paragraph(server.read()) === 'First slide Zed' || null, 'the edit in index.html', 15_000);
});

test('the operations of the answer that ends the session are taken before its dialog, which then contains every acknowledged edit', { timeout: 120_000, skip: process.platform === 'win32' && 'signals' }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben', script: NET });
  await converge(server, [ann, ben]);
  await ben.evaluate(`__net.rule('/.session/events', 'hold')`);
  await show(ann, 'Two');
  await caretAtEnd(ann, el(1, 'p'));
  await type(ann, ' first');
  await ben.waitFor(`__net.held.length === 1`);
  await show(ben, 'One');
  await caretAtEnd(ben, el(0, 'p'));
  await type(ben, ' last');
  await until(() => server.read().includes('<p>First slide last</p>'), 'the edit of Ben to reach index.html');
  await ben.waitFor(`!${C}.sending`);
  await front(ann);
  await type(ann, ' by Ann');
  await until(() => server.read().includes('<p>Second slide first by Ann</p>'), 'the edit of Ann to reach index.html');
  server.edit.child.kill('SIGTERM');
  await ann.waitFor(`${C}.connection === 'ended'`);
  await ben.evaluate(`__net.clear() && __net.release('/.session/events')`);
  await front(ben);
  await ben.waitFor(`${DIALOG}?.querySelector('h3').textContent === 'The session has ended'`);
    assert.equal(await server.edit.exited, 0);
  server.edit = null;
  assert.equal(await ben.evaluate(`${DIALOG}.querySelector('p').textContent`), 'Your changes up to now are in index.html.');
  await ben.evaluate(`(${C}.shell.download = (text) => (window.__copy = text), true)`);
  await ben.evaluate(`${button('Download a copy')}.click()`);
  const copy = await ben.evaluate('window.__copy');
  assert.ok(copy.includes('<p>First slide last</p>') && copy.includes('<p>Second slide first by Ann</p>'), copy);
  clean(ann, REFUSED);
  clean(ben, REFUSED);
});

test('two pages resync after a restart of the edit command, one with an operation in flight and one that typed during the outage', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const { port } = server.edit;
  const a = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const b = await open(browser, sessionUrl(server.edit), { name: 'Ben', script: NET });
  await converge(server, [a, b]);
  await b.evaluate(`__net.rule('/.session/op', 'hold')`);
  await show(b, 'One');
  await caretAtEnd(b, el(0, 'p'));
  await type(b, ' held');
  await b.waitFor(`__net.held.length === 1`);
  server.edit.child.kill('SIGKILL');
  await server.edit.exited;
  await a.waitFor(`/^Offline/.test(${STATE})`);
  await show(a, 'Two');
  await caretAtEnd(a, el(1, 'p'));
  await type(a, ' by Ann');
  await a.waitFor(`${TEXT}.includes('<p>Second slide by Ann</p>')`);
  await server.start(['--port', String(port)]);
  await b.evaluate(`__net.clear() && __net.release('/.session/op')`);
  for (const page of [a, b]) await page.evaluate(`(${C}.tryNow(), true)`);
  const text = await converge(server, [a, b], 'the pages and index.html to agree after the restart', 40_000);
  assert.equal(text, TALK.replace('<p>First slide</p>', '<p>First slide held</p>').replace('<p>Second slide</p>', '<p>Second slide by Ann</p>'));
  for (const page of [a, b]) assert.deepEqual(await page.evaluate(`[${el(0, 'p')}.textContent, ${el(1, 'p')}.textContent]`), ['First slide held', 'Second slide by Ann']);
  const restarted = [...REFUSED, /status of 404 .*\/\.session\/presence/, /status of 400 .*\/\.session\/hello/];
  clean(a, restarted);
  clean(b, restarted);
});

test('a reconnect while an operation is unanswered waits for its answer, and a hello with the whole text does not type the edit twice', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: NET });
  await converge(server, [page]);
  await page.evaluate(`__net.rule('/.session/op', 'hold')`);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await type(page, ' held');
  await page.waitFor(`__net.held.length === 1`);
  await page.evaluate(`__net.rule('/.session/hello', 'edit', { edit: ({ v, ...rest }) => rest, times: 1 }) && __net.rule('/.session/events', 'cut') && __net.drop('/.session/events')`);
  await page.waitFor(`/^Offline/.test(${STATE}) && ${C}.retryAt !== null`);
  const HELLOS = `[__net.count('/.session/hello'), __net.count('/.session/hello', 'POST', 200)]`;
  const [sent, answered] = await page.evaluate(HELLOS);
  await page.evaluate(`${C}.tryNow(), new Promise((done) => setTimeout(done))`);
  assert.equal((await page.evaluate(HELLOS))[0], sent, 'a hello is sent while the operation is unanswered');
  await page.evaluate(`__net.release('/.session/op')`);
  await page.waitFor(`__net.count('/.session/hello', 'POST', 200) > ${answered}`);
  await page.evaluate(`__net.clear()`);
  assert.equal(await converge(server, [page]), TALK.replace('<p>First slide</p>', '<p>First slide held</p>'));
  assert.equal(await page.evaluate(el(0, 'p') + '.textContent'), 'First slide held');
  clean(page, REFUSED);
});

test('the answer of a poll that the edit command gave before its restart is dropped once the page said hello again', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const { port } = server.edit;
  const a = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const b = await open(browser, sessionUrl(server.edit), { name: 'Ben', script: NET });
  await converge(server, [a, b]);
  await b.evaluate(`__net.rule('/.session/events', 'late', { times: 1 })`);
  await show(a, 'Two');
  await caretAtEnd(a, el(1, 'p'));
  await type(a, ' by Ann');
  await type(a, ' again');
  await b.waitFor(`__net.held.length === 1`);
  await converge(server, [a]);
  const [hellos, presences] = await b.evaluate(`['/.session/hello', '/.session/presence'].map((part) => __net.count(part, 'POST', 200))`);
  server.edit.child.kill('SIGKILL');
  await server.edit.exited;
  await server.start(['--port', String(port)]);
  await show(b, 'One');
  await caretAtEnd(b, el(0, 'p'));
  await b.waitFor(`__net.count('/.session/hello', 'POST', 200) === ${hellos + 1} && __net.count('/.session/presence', 'POST', 200) > ${presences} && ${ONLINE} && !${C}.joining`, 20_000);
  assert.equal(await b.evaluate(`${TEXT}.includes('<p>Second slide by Ann again</p>')`), true);
  await b.evaluate(`__net.release('/.session/events')`);
  await a.evaluate(`(${C}.tryNow(), true)`);
  await a.waitFor(ONLINE, 20_000);
  await type(a, ' now');
  await b.waitFor(`${TEXT}.includes('<p>Second slide by Ann again now</p>')`, 20_000);
  assert.equal(await b.evaluate(`__net.count('/.session/hello', 'POST', 200)`), hellos + 1);
  assert.equal(await converge(server, [a, b]), TALK.replace('<p>Second slide</p>', '<p>Second slide by Ann again now</p>'));
  const restarted = [...REFUSED, /status of 404 .*\/\.session\/presence/, /status of 400 .*\/\.session\/hello/];
  clean(a, restarted);
  clean(b, restarted);
});

const SAVED = `window.__saved = false, window.BeesonEditor.save().then(() => (window.__saved = true)), true`;

test('Save and Saving… wait for the answer and the broadcast of every operation, also of an edit undone while it is in flight', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: NET });
  await converge(server, [page]);
  await page.evaluate(`__net.rule('/.session/op', 'hold')`);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await type(page, ' saved');
  await page.waitFor(`__net.held.length === 1 && ${STATE} === 'Saving…'`);
  await page.evaluate(SAVED);
  await page.waitFor(`__net.count('/.session/presence', 'POST', 200) > 0`);
  assert.equal(await page.evaluate(`window.__saved`), false);
  await page.evaluate(`__net.release('/.session/op')`);
  await page.waitFor(`window.__saved && ${STATE} === 'Saved'`);
  const saved = TALK.replace('<p>First slide</p>', '<p>First slide saved</p>');
  assert.equal(await converge(server, [page]), saved);
  await type(page, ' undone');
  await page.waitFor(`__net.held.length === 1`);
  for (let i = 0; i < ' undone'.length; i++) await press(page, 'Backspace');
  await page.waitFor(`${TEXT}.includes('<p>First slide saved</p>')`);
  await page.evaluate(SAVED);
  await page.evaluate(`__net.release('/.session/op')`);
  await page.waitFor(`__net.held.length === 1 && __net.count('/.session/op') === 3 && ${STATE} === 'Saving…'`);
  assert.equal(await page.evaluate(`window.__saved`), false);
  await page.evaluate(`__net.clear() && __net.release('/.session/op')`);
  await page.waitFor(`window.__saved`);
  assert.equal(await converge(server, [page]), saved);
  clean(page);
});

test('an operation answered 503 is sent again at the reconnect, and reaches index.html without blocking the page', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: NET });
  await converge(server, [page]);
  await page.evaluate(`__net.rule('/.session/op', 'answer', { status: 503, body: '{"error":"the edit command is stopping"}', times: 2 })`);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await type(page, ' again');
  for (const n of [1, 2]) {
    await page.waitFor(`__net.count('/.session/op') >= ${n} && (${C}.retryAt !== null || ${C}.blocked)`);
    assert.equal(await page.evaluate(`${C}.blocked`), false);
    await page.evaluate(`(${C}.tryNow(), true)`);
  }
  assert.equal(await converge(server, [page]), TALK.replace('<p>First slide</p>', '<p>First slide again</p>'));
  assert.equal(await page.evaluate(`${C}.blocked`), false);
  clean(page);
});

test('a page that does not read as its text after an apply loads again, and sends nothing of the deck it read', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const a = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const b = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  await converge(server, [a, b]);
  await b.evaluate(`(${el(1, 'p')}.firstChild.data = 'Broken', true)`);
  await show(a, 'One');
  await caretAtEnd(a, el(0, 'p'));
  await type(a, ' by Ann');
  await until(async () => (await loads(b).catch(() => 0)) === 2, 'page b to load again');
  await b.waitFor(`document.readyState === 'complete' && ${ONLINE}`);
  const text = await converge(server, [a, b]);
  assert.equal(text, TALK.replace('<p>First slide</p>', '<p>First slide by Ann</p>'));
  assert.deepEqual(await b.evaluate(`[${el(0, 'p')}.textContent, ${el(1, 'p')}.textContent]`), ['First slide by Ann', 'Second slide']);
  assert.equal(await loads(b), 2);
  clean(a);
  clean(b);
});

test('the answer of a poll that arrives after Leave Session is not taken', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben', script: `${NET}\n${ANSWERS}` });
  await converge(server, [ann, ben]);
  await ben.evaluate(`__net.rule('/.session/events', 'late')`);
  await show(ann, 'Two');
  await caretAtEnd(ann, el(1, 'p'));
  await type(ann, ' first');
  await until(() => server.read().includes('<p>Second slide first</p>'), 'the edit of Ann to reach index.html');
  await type(ann, ' second');
  await ben.waitFor(`__net.held.length === 1`);
  await ben.evaluate(`(() => {
    const client = ${C};
    client.leave();
    window.__events = [];
    for (const name of ['people', 'presence', 'known', 'ops']) client.on(name, () => window.__events.push(name));
    window.__before = window.__answers;
    return __net.release('/.session/events');
  })()`);
  await ben.waitFor(`window.__answers > window.__before`);
  assert.deepEqual(await ben.evaluate(`window.__events`), [], 'the client took an answer after Leave Session');
  clean(ann);
  clean(ben);
});

test('an edit of this page that a live merge drops to keep the tags in order is set aside, and the person is told so', { timeout: 180_000 }, async (t) => {
  const list = (items) => `  <ul>\n${items.map((i) => `    <li>${i}</li>\n`).join('')}  </ul>\n`;
  const deck = TALK.replace(/<section>[\s\S]*<\/section>\n/, `<section>\n  <h2>One</h2>\n  <p>Same words 11</p>\n</section>\n<section>\n  <h2>Intro 2</h2>\n${list(['Method 22'])}</section>\n<section>\n  <h2>Method 3</h2>\n${list([''])}  <p>Intro 31</p>\n</section>\n`);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { deck });
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann', script: NET });
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  await converge(server, [ann, ben]);
  await ann.evaluate(`(() => {
    window.__toasts = [];
    new MutationObserver((rs) => { for (const r of rs) for (const n of r.addedNodes) if (n.localName === 'span' && r.target.matches?.('.beeson-session-toast')) window.__toasts.push(n.textContent); }).observe(document.body, { childList: true, subtree: true });
    return __net.rule('/.session/op', 'hold');
  })()`);
  const move = (page, slide) => page.evaluate(`(async () => { await ${C}.app.doc.move(${el(slide, 'ul')}, ${el(0, 'p')}.parentElement, null); return true; })()`);
  await move(ann, 1);
  await ann.waitFor(`__net.held.length === 1`);
  await move(ann, 2);
  await show(ann, 'Intro 2');
  await caretAtEnd(ann, el(1, 'h2'));
  await type(ann, 'x');
  await ann.waitFor(`/Intro 2x[\\s\\S]*<h2>Method 3<\\/h2>\\n  <p>/.test(${TEXT})`);
  await move(ben, 1);
  await until(() => !/<h2>Intro 2<\/h2>\n  <ul>/.test(server.read()) || null, 'the move of Ben in index.html');
  const moved = server.read();
  await ann.evaluate(`__net.clear() && __net.release('/.session/op')`);
  await ann.waitFor(`window.__toasts.length > 0`);
  assert.deepEqual(await ann.evaluate('window.__toasts'), ['Your edit clashed with an edit of another person, and was dropped. It is kept under Set aside in History.']);
  assert.equal(await converge(server, [ann, ben]), moved);
  clean(ann);
  clean(ben);
});

test('a formula is saved once when an edit of the same paragraph arrives while it is typeset', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const deck = TALK.replace('</head>', '<script src="theme/mathjax-config.js"></script>\n<script src="theme/vendor/mathjax/tex-svg.js"></script>\n</head>');
  const server = await talk(t, { deck });
  const [ann, ben] = await Promise.all(['Ann', 'Ben'].map((name) => open(browser, sessionUrl(server.edit), { name })));
  await converge(server, [ann, ben]);
  await show(ann, 'One');
  await ann.evaluate(`window.MathJax.startup.promise.then(() => {
    const doc = window.MathJax.startup.document;
    const typeset = doc.typeset;
    const gate = new Promise((open) => (window.__open = open));
    doc.typeset = function () {
      if (![...this.math].length) return typeset.call(this);
      doc.typeset = typeset;
      window.__held = true;
      throw Object.assign(new Error('MathJax retry'), { retry: gate });
    };
    return true;
  })`);
  await caretAtEnd(ann, el(0, 'p'));
  await typeKeys(ann, ' $x$');
  await ann.waitFor('window.__held');
  await caretAtEnd(ben, el(0, 'p'));
  await press(ben, 'Home');
  await type(ben, 'The ');
  await until(() => ann.evaluate(`${C}.base.text.includes('<p>The First slide')`), 'the edit of Ben to reach the page of Ann');
  await ann.evaluate('(window.__open(), true)');
  await ann.waitFor(`${el(0, 'p')}.querySelector('mjx-container') && ${el(0, 'p')}.textContent.startsWith('The First')`);
  await front(ann);
  await typeKeys(ann, 'w');
  await until(() => server.read().includes('w</p>'), 'the letter behind the formula to be saved');
  await converge(server, [ann, ben]);
  assert.equal(server.read(), deck.replace('First slide', () => String.raw`The First slide \(x\)w`));
  clean(ann);
  clean(ben);
});

test('an edit is not displayed as saved before it is confirmed, and is displayed as saved after it', { timeout: 60_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: NET });
  await converge(server, [page]);
  await show(page, 'One');
  await caretAtEnd(page, el(0, 'p'));
  await page.evaluate(`(() => {
    const p = ${el(0, 'p')};
    window.__early = [];
    const look = () => {
      if (window.__confirmed) return;
      if (p.textContent !== 'First slide') window.__early.push(${STATE});
      requestAnimationFrame(look);
    };
    look();
    return __net.rule('/.session/op', 'hold');
  })()`);
  await type(page, ' slow');
  await page.waitFor(`__net.held.length === 1 && window.__early.length > 3`);
  assert.deepEqual(await page.evaluate(`((window.__confirmed = true), [...new Set(window.__early)])`), ['Saving…']);
  await page.evaluate(`__net.clear() && __net.release()`);
  await page.waitFor(`${STATE} === 'Saved'`, 5000);
  await converge(server, [page]);
  clean(page);
});

const SUMS = `{
  const fetched = window.fetch;
  window.__order = [];
  window.fetch = async function (input, init) {
    const url = input instanceof Request ? input.url : String(input);
    const kind = url.split('/.session/')[1]?.split('?')[0];
    if (kind === 'hello' || kind === 'op') window.__order.push(kind);
    const r = await fetched.call(this, input, init);
    if (kind !== 'events' || !r.ok || !window.__change) return r;
    const answer = JSON.parse(await r.text());
    if (answer.ops?.length) window.__change(answer);
    return new Response(JSON.stringify(answer), { status: r.status, headers: r.headers });
  };
}`;
const LONG = TALK.replace('</body>', `<!-- ${'The orbit is long. '.repeat(160_000)} -->\n</body>`);

for (const [when, change] of [
  ['', ''],
  [', also when the operation arrives twice and a conflict is decided', `answer.ops.push(answer.ops[answer.ops.length - 1]); ${C}.hooks.side = () => Promise.resolve('ours');`],
]) test(`a page whose text has another sum than the text of the edit command reads the whole text again before it sends an edit${when}`, { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { deck: LONG });
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben', script: SUMS });
  await converge(server, [ann, ben]);
  await ben.evaluate(`(() => {
    window.__order.length = 0;
    window.__change = (answer) => {
      window.__change = null;
      answer.ops[answer.ops.length - 1].sum = '1-00000000';
      ${change}
      const stop = ${C}.on('ops', () => {
        stop?.();
        window.__order.push('wrong sum');
        ${C}.rewrite((text) => text.replace('<p>Second slide</p>', '<p>Second slide by Ben</p>'));
        const leave = () => {
          document.dispatchEvent(new Event('visibilitychange'));
          if (window.__order.length < 2) setTimeout(leave);
        };
        setTimeout(leave);
      });
    };
    return true;
  })()`);
  await show(ann, 'One');
  await caretAtEnd(ann, el(0, 'p'));
  await type(ann, ' by Ann');
  await ben.waitFor(`window.__order.includes('op')`);
  assert.deepEqual((await ben.evaluate('window.__order')).slice(0, 3), ['wrong sum', 'hello', 'op']);
  const text = await converge(server, [ann, ben]);
  assert.equal(text, LONG.replace('<p>First slide</p>', '<p>First slide by Ann</p>').replace('<p>Second slide</p>', '<p>Second slide by Ben</p>'));
  clean(ann);
  clean(ben);
});

