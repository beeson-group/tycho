import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { launch as launchDriver } from '../scripts/webdriver.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { caretAtEnd, front } from './helpers/apply.mjs';
import { C, clean, converge, ONLINE, open, sessionUrl, show, STATE, talk, TALK, TEXT } from './helpers/client.mjs';
import { click, press as key, type } from './helpers/editor.mjs';
import { ACTION, CONFLICTS, copied, crash, downloads, dropFiles, edit, el, goOffline, goOnline, press, released, ROWS, rows, SHOWN, tab } from './helpers/offline.mjs';
import { post, raw, until } from './helpers/session.mjs';
import { PAGE_KEY, pageKey, sealed } from './helpers/page-key.mjs';

const SECRET = 'the secret of the group for this test';
const IMAGE = resolve('figures/figure-light.png');
const REFUSED = [/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_SOCKET_NOT_CONNECTED/, /status of 502/, /status of 410/, /status of 404 .*\/\.session\/events\?/];

async function select(page, expression, from, to) {
  const ok = await page.evaluate(`(() => {
    const host = ${expression};
    host.focus();
    const r = document.createRange();
    r.setStart(host.firstChild, ${from});
    r.setEnd(host.firstChild, ${to});
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    return document.activeElement === host;
  })()`);
  assert.ok(ok, `the text of ${expression} is selected`);
}

test('the save state names the slides of the edits that wait, and the dialog of the end names those that did not reach the host', { timeout: 120_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, idleMs: 3000, pullMs: 1000, guestMs: 5000 });
  t.after(() => relay.close());
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { args: ['--relay', relay.url], env: { TYCHO_TALK_RELAY_SECRET: SECRET, TYCHO_TALK_POLL_HOLD_MS: '1000' } });
  const { port, key } = server.edit;
  await until(async () => (await fetch(`${relay.url}/${key}/index.html`)).status === 200, 'the edit command to register with the relay');
  const host = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const guest = await tab(browser, `${relay.url}/${key}/index.html?edit&session`, { name: 'Ben' });
  await converge(server, [host, guest]);

  await guest.evaluate('window.__blockOps = true');
  await edit(guest, 1, 'p', ' by Ben');
  await guest.waitFor(`${STATE} === 'Offline. Changes on slide 2 are kept in this browser' && ${ACTION} === 'Try now'`);
  await edit(guest, 0, 'p', ' too');
  await guest.waitFor(`${STATE} === 'Offline. Changes on slides 1 and 2 are kept in this browser'`);

  assert.equal((await raw(port, 'DELETE', `/${key}/.session/share`)).status, 200);
  await front(guest);
  await guest.waitFor(`document.querySelector('dialog.beeson-edit-dialog[open] h3')?.textContent === 'Ann ended the session'`);
  assert.equal(await guest.evaluate(`document.querySelector('dialog.beeson-edit-dialog[open] p').textContent`), "Your changes up to now are in Ann's deck. Your changes on slides 1 and 2 did not reach Ann.");
  assert.equal(server.read(), TALK);
  clean(host);
  clean(guest, REFUSED);
});

test('an edit made offline in a page that is closed reaches index.html at the next join, with its version in the log', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url);
  const ben = await open(browser, url, { name: 'Ben' });
  await converge(server, [a, ben]);

  await goOffline(a);
  await edit(a, 0, 'p', ' offline');
  const id = await copied(a, '<p>First slide offline</p>');
  await edit(ben, 1, 'p', ' by Ben');
  await until(() => server.read().includes('Second slide by Ben'), 'the edit of Ben to reach the file');
  await a.close();
  await released(ben, id);

  const again = await tab(browser, url);
  const text = await converge(server, [again, ben]);
  assert.equal(text, TALK.replace('<p>First slide</p>', '<p>First slide offline</p>').replace('<p>Second slide</p>', '<p>Second slide by Ben</p>'));
  await again.waitFor(`${STATE} === 'Sent your changes on slide 1 from before the page was closed'`);
  await again.waitFor(`(${ROWS}).then((r) => r.length === 0)`);
  assert.equal(await again.evaluate(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`), false);
  clean(again);
  clean(ben);
});

test('an edit made offline in a page that is closed reaches index.html after a restart of the edit command, i.e. a new log', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const { port } = server.edit;
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url);
  const probe = await browser.newPage({ width: 640, height: 480 });
  await probe.goto(`${server.edit.url}index.html`);
  await converge(server, [a]);

  server.edit.child.kill('SIGKILL');
  await server.edit.exited;
  await a.waitFor(`${C}.connection === 'offline'`);
  await edit(a, 1, 'li', ' and Gamma');
  const id = await copied(a, '<li>Alpha and Gamma</li>');
  await a.waitFor(`${STATE} === 'Offline. Changes on slide 2 are kept in this browser'`);
  await a.close();
  await released(probe, id);
  await server.start(['--port', String(port)]);

  const again = await tab(browser, url);
  const text = await converge(server, [again]);
  assert.equal(text, TALK.replace('<li>Alpha</li>', '<li>Alpha and Gamma</li>'));
  await again.waitFor(`${STATE} === 'Sent your changes on slide 2 from before the page was closed'`);
  assert.deepEqual(await rows(again), []);
  clean(again, REFUSED);
});

test('two tabs of one browser keep their copies apart, and a new page takes over only the copy of a tab that is gone', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url);
  const b = await tab(browser, url);
  await converge(server, [a, b]);

  await goOffline(a);
  await goOffline(b);
  await edit(a, 0, 'p', ' in tab A');
  await edit(b, 1, 'p', ' in tab B');
  const idA = await copied(a, 'First slide in tab A');
  const idB = await copied(b, 'Second slide in tab B');
  const kept = await rows(a);
  assert.equal(kept.length, 2);
  assert.ok(!kept.find((r) => r.id === idA).mine.includes('in tab B'), 'the copy of tab A holds the edit of tab B');
  assert.ok(!kept.find((r) => r.id === idB).mine.includes('in tab A'), 'the copy of tab B holds the edit of tab A');

  const c = await tab(browser, url);
  assert.equal(await converge(server, [c]), TALK);
  assert.deepEqual((await rows(c)).map((r) => r.id).sort(), [idA, idB].sort());

  await a.close();
  await released(c, idA);
  const d = await tab(browser, url);
  assert.equal(await converge(server, [c, d]), TALK.replace('<p>First slide</p>', '<p>First slide in tab A</p>'));
  await d.waitFor(`(${ROWS}).then((r) => r.length === 1 && r[0].id === ${JSON.stringify(idB)})`);

  await goOnline(b);
  const text = await converge(server, [b, c, d]);
  assert.equal(text, TALK.replace('<p>First slide</p>', '<p>First slide in tab A</p>').replace('<p>Second slide</p>', '<p>Second slide in tab B</p>'));
  assert.equal(await b.evaluate(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`), false);
  assert.deepEqual(await rows(d), []);
  for (const page of [b, c, d]) clean(page);
});

test('a page without IndexedDB edits offline, says that its changes cannot be kept, and sends them once online', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const script = `IDBFactory.prototype.open = function () { throw new DOMException('The operation is insecure.', 'SecurityError'); };`;
  const page = await tab(browser, sessionUrl(server.edit), { script });
  await converge(server, [page]);
  await goOffline(page);
  await edit(page, 0, 'p', ' kept in memory');
  await page.waitFor(`${STATE} === 'Offline. Keep this page open, since your changes cannot be kept in this browser'`);
  assert.equal(await page.evaluate(ACTION), 'Try now');
  await goOnline(page);
  assert.equal(await converge(server, [page]), TALK.replace('<p>First slide</p>', '<p>First slide kept in memory</p>'));
  assert.equal(await page.evaluate(STATE), 'Saved to index.html');
  clean(page);
});

test('a page whose first open of IndexedDB answers after the wait for it keeps its edits in a copy at a later write', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const script = `{
    const open = IDBFactory.prototype.open;
    let first = true;
    IDBFactory.prototype.open = function (name, ...rest) {
      const r = open.call(this, name, ...rest);
      if (name !== 'beeson-session' || !first) return r;
      first = false;
      let fn = null;
      Object.defineProperty(r, 'onsuccess', { get: () => fn, set: (f) => (fn = f), configurable: true });
      r.addEventListener('success', (e) => setTimeout(() => fn?.call(r, e), 3500));
      return r;
    };
  }`;
  const page = await tab(browser, sessionUrl(server.edit), { script });
  await converge(server, [page]);
  await goOffline(page);
  await edit(page, 0, 'p', ' late');
  await copied(page, ' late');
  await page.waitFor(`${STATE} === 'Offline. Changes on slide 1 are kept in this browser'`);
  await goOnline(page);
  assert.equal(await converge(server, [page]), TALK.replace('<p>First slide</p>', '<p>First slide late</p>'));
  clean(page);
});

async function conflicted(t, browser) {
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const ann = await tab(browser, url);
  const ben = await open(browser, url, { name: 'Ben' });
  await converge(server, [ann, ben]);
  await goOffline(ann);
  await show(ann, 'One');
  await select(ann, el(0, 'p'), 0, 5);
  await type(ann, 'Opening');
  await edit(ann, 1, 'li', ' by Ann');
  await show(ben, 'One');
  await select(ben, el(0, 'p'), 0, 5);
  await type(ben, 'Initial');
  await edit(ben, 1, 'p', ' by Ben');
  await until(() => server.read().includes('Second slide by Ben'), 'the edits of Ben to reach the file');
  await ann.waitFor(`Date.now() - window.__offAt > 5500`, 15_000);
  await goOnline(ann);
  await front(ann);
  await ann.waitFor(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`);
  assert.deepEqual(await ann.evaluate(CONFLICTS), {
    title: 'Others changed texts that you edited offline',
    items: ['Slide 1: “Opening slide”'],
    buttons: ['Download my version', 'Keep theirs', 'Keep mine'],
  });
  await key(ann, 'Escape');
  assert.ok(await ann.evaluate(`!!document.querySelector('dialog.beeson-session-conflicts[open]') && ${TEXT}.includes('<p>Opening slide</p>')`));
  return { server, ann, ben };
}

const BOTH = TALK.replace('<p>Second slide</p>', '<p>Second slide by Ben</p>').replace('<li>Alpha</li>', '<li>Alpha by Ann</li>');

test('the dialog of the conflicts at a reconnect keeps either version, and every edit that does not conflict', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());

  await t.test('Keep mine sends the version of Ann', async (t) => {
    const { server, ann, ben } = await conflicted(t, browser);
    await press(ann, 'Keep mine');
    assert.equal(await converge(server, [ann, ben]), BOTH.replace('<p>First slide</p>', '<p>Opening slide</p>'));
    clean(ann);
    clean(ben);
    await ann.close();
    await ben.close();
  });

  await t.test('Keep theirs keeps the version of Ben', async (t) => {
    const { server, ann, ben } = await conflicted(t, browser);
    await press(ann, 'Keep theirs');
    assert.equal(await converge(server, [ann, ben]), BOTH.replace('<p>First slide</p>', '<p>Initial slide</p>'));
    clean(ann);
    clean(ben);
    await ann.close();
    await ben.close();
  });

  await t.test('Download my version downloads the deck of Ann and keeps the dialog open', async (t) => {
    const { server, ann, ben } = await conflicted(t, browser);
    const before = await ann.evaluate(TEXT);
    await press(ann, 'Download my version');
    const [file] = await downloads(ann);
    assert.equal(file.name, 'index.html');
    assert.equal(file.text, before);
    assert.ok(file.text.includes('<p>Opening slide</p>') && file.text.includes('<li>Alpha by Ann</li>'));
    assert.ok(await ann.evaluate(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`));
    await press(ann, 'Keep theirs');
    assert.equal(await converge(server, [ann, ben]), BOTH.replace('<p>First slide</p>', '<p>Initial slide</p>'));
    clean(ann);
    clean(ben);
    await ann.close();
    await ben.close();
  });
});

test('a picture dropped by one page is uploaded into figures/ before the operation that names it, and the other page shows it', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const ann = await tab(browser, url);
  const ben = await open(browser, url, { name: 'Ben' });
  await converge(server, [ann, ben]);
  const bytes = readFileSync(IMAGE);

  const UNIQUE = /src="(figures\/figure-light-[0-9a-z]{4}\.png)"/g;
  let first;

  await t.test('the picture is in figures/ and on the page of Ben', async () => {
    await show(ann, 'One');
    await dropFiles(ann, [IMAGE]);
    const text = await converge(server, [ann, ben]);
    first = [...text.matchAll(UNIQUE)].map((m) => m[1]);
    assert.equal(first.length, 1);
    assert.ok(readFileSync(join(server.talk, first[0])).equals(bytes));
    await front(ben);
    await show(ben, 'One');
    await ben.waitFor(SHOWN(first[0]));
  });

  await t.test('a second drop of the same file is named apart from the first', async () => {
    await show(ann, 'Two');
    await dropFiles(ann, [IMAGE]);
    const text = await converge(server, [ann, ben]);
    const second = [...text.matchAll(UNIQUE)].map((m) => m[1]).filter((path) => path !== first[0]);
    assert.equal(second.length, 1);
    assert.ok(readFileSync(join(server.talk, second[0])).equals(bytes));
    await front(ben);
    await show(ben, 'Two');
    await ben.waitFor(SHOWN(second[0]));
  });

  await t.test('a failed upload keeps the operation, and Try again sends it', async () => {
    const before = server.read();
    await front(ann);
    await ann.evaluate('window.__failMedia = true');
    await show(ann, 'One');
    await dropFiles(ann, [IMAGE]);
    await ann.waitFor(`/^Could not send figures\\/figure-light-[0-9a-z]{4}\\.png\\. Try again$/.test(${STATE})`);
    assert.equal(await ann.evaluate(ACTION), 'Try again');
    assert.equal(server.read(), before);
    await ann.evaluate('window.__failMedia = false');
    await click(ann, '.beeson-session-action');
    const text = await converge(server, [ann, ben]);
    assert.equal(text.match(/<img /g)?.length, 3);
    assert.equal(await ann.evaluate(STATE), 'Saved to index.html');
  });

  await t.test('a picture over the limit is refused at the drop, with the limit in the message', async () => {
    const big = join(server.root, 'big.png');
    writeFileSync(big, '');
    truncateSync(big, 17 * 1024 * 1024);
    const before = await ann.evaluate(TEXT);
    await front(ann);
    await dropFiles(ann, [big]);
    await ann.waitFor(`/^big\\.png is larger than 16 MB/.test(${C}.app.note?.text ?? '')`);
    assert.equal(await ann.evaluate(TEXT), before);
    assert.equal(await converge(server, [ann, ben]), before);
  });

  clean(ann);
  clean(ben);
});

async function probeOf(browser, server) {
  const probe = await browser.newPage({ width: 640, height: 480 });
  await probe.goto(`${server.edit.url}index.html`);
  return probe;
}

test('the save state says that an edit made offline is kept only once a copy contains it, and a crash of the page then keeps it', { timeout: 420_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url);
  const probe = await probeOf(browser, server);
  await converge(server, [a]);
  await goOffline(a);
  await edit(a, 0, 'p', ' before a crash');
  await a.waitFor(`${STATE} === 'Offline. Changes on slide 1 are kept in this browser'`);
  const kept = await rows(a);
  assert.equal(kept.length, 1, 'a copy is in IndexedDB once the save state says that the changes are kept');
  assert.ok(kept[0].mine.includes('<p>First slide before a crash</p>'));
  crash(a);
  const again = await tab(browser, url);
  await until(() => server.read().includes('before a crash'), 'the next page to take over the copy of the crashed page', 300_000);
  assert.equal(await converge(server, [again]), TALK.replace('<p>First slide</p>', '<p>First slide before a crash</p>'));
  clean(again);
  clean(probe);
});

const HOLD_LOCK = (id) => `(navigator.locks.request('beeson-session-copy:${id}', () => new Promise((free) => (window.__free = free))), true)`;

test('a page that starts while the copy of a crashed page is still in use is usable at once, and takes the copy over once its lock is free', { timeout: 420_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url);
  const probe = await probeOf(browser, server);
  await converge(server, [a]);
  const token = await a.evaluate(`${C}.token`);
  await goOffline(a);
  await edit(a, 0, 'p', ' before a crash');
  const id = await copied(a, '<p>First slide before a crash</p>');
  await probe.evaluate(HOLD_LOCK(id));
  crash(a);
  await probe.waitFor('!!window.__free', 300_000);
  const b = await tab(browser, url);
  await edit(b, 1, 'p', ' while the copy is in use');
  const waited = TALK.replace('<p>Second slide</p>', '<p>Second slide while the copy is in use</p>');
  assert.equal(await converge(server, [b]), waited);
  assert.ok((await rows(b)).some((r) => r.id === id), 'the copy of the crashed page is taken over while its lock is held');
  await probe.evaluate('(window.__free(), true)');
  await until(() => server.read().includes('before a crash'), 'the page to take over the copy');
  assert.equal(await converge(server, [b]), waited.replace('<p>First slide</p>', '<p>First slide before a crash</p>'));
  await b.waitFor(`${STATE} === 'Sent your changes on slide 1 from before the page was closed'`);
  await b.waitFor(`(${ROWS}).then((r) => r.length === 0)`);
  const late = await (await post(server.edit.port, `${server.edit.base}.session/op`, { token, seq: 9, base: 'x', patches: [{ start: 0, end: 0, text: '<!-- late -->' }] })).json();
  assert.equal(late.reason, 'unknown', 'the token of the crashed page is retired');
  clean(b);
  clean(probe);
});

for (const how of ['with a copy', 'after its changes were sent']) {
  test(`a page that starts while another tab keeps a copy does what a new page would do when this tab is closed ${how}`, { timeout: 300_000 }, async (t) => {
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const server = await talk(t);
    const url = sessionUrl(server.edit);
    const a = await tab(browser, url);
    await converge(server, [a]);
    await goOffline(a);
    await edit(a, 0, 'p', ' in tab A');
    const id = await copied(a, '<p>First slide in tab A</p>');
    const b = await tab(browser, url);
    await converge(server, [b]);
    assert.ok((await rows(b)).some((r) => r.id === id), 'the copy of a tab that is open is taken over');
    if (how !== 'with a copy') {
      await goOnline(a);
      await converge(server, [a, b]);
      await b.waitFor(`(${ROWS}).then((r) => !r.some((x) => x.id === ${JSON.stringify(id)}))`);
    }
    await a.close();
    const text = TALK.replace('<p>First slide</p>', '<p>First slide in tab A</p>');
    await until(() => server.read().includes('in tab A'), 'the page to take over the copy of the closed tab');
    await b.waitFor(`(${ROWS}).then((r) => r.length === 0)`);
    await new Promise((done) => setTimeout(done, 1000));
    assert.equal(await converge(server, [b]), text);
    assert.equal(await b.evaluate(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`), false);
    clean(b);
  });
}

test('an edit typed after a load that takes over a copy, before hello is answered, is kept with the copy and reaches index.html', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url, { script: `if (sessionStorage.getItem('__offline')) window.__offline = true;` });
  await converge(server, [a]);
  await a.evaluate(`sessionStorage.setItem('__offline', '1')`);
  await goOffline(a);
  await edit(a, 0, 'p', ' TOKH1');
  await copied(a, 'TOKH1');
  await a.evaluate('window.__old = true');
  await a.send('Page.reload');
  await a.waitFor(`!window.__old && window.BeesonSession?.client?.()?.connection === 'offline'`);
  await edit(a, 1, 'p', ' TOKH2');
  await a.waitFor(`(${ROWS}).then((rows) => rows.length === 1 && rows[0].mine.includes('<p>First slide TOKH1</p>') && rows[0].mine.includes('<p>Second slide TOKH2</p>'))`);
  await a.waitFor(`${STATE} === 'Offline. Changes on slides 1 and 2 are kept in this browser'`);
  await a.evaluate(`sessionStorage.removeItem('__offline')`);
  await goOnline(a);
  assert.equal(await converge(server, [a]), TALK.replace('<p>First slide</p>', '<p>First slide TOKH1</p>').replace('<p>Second slide</p>', '<p>Second slide TOKH2</p>'));
  clean(a);
});

test('a word typed after a load that takes over a copy, before hello is answered, at the end of the paragraph that the copy ends with a word keeps both words', { timeout: 240_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url, { script: `if (sessionStorage.getItem('__offline')) window.__offline = true;` });
  await converge(server, [a]);
  await a.evaluate(`sessionStorage.setItem('__offline', '1')`);
  await goOffline(a);
  await edit(a, 0, 'p', ' TOKH1');
  await copied(a, 'TOKH1');
  await a.evaluate('window.__old = true');
  await a.send('Page.reload');
  await a.waitFor(`!window.__old && window.BeesonSession?.client?.()?.connection === 'offline'`);
  await edit(a, 0, 'p', ' TOKH2');
  await a.waitFor(`(${ROWS}).then((rows) => rows.length === 1 && rows[0].mine.includes('<p>First slide TOKH1 TOKH2</p>'))`);
  await a.evaluate(`sessionStorage.removeItem('__offline')`);
  await goOnline(a);
  assert.equal(await converge(server, [a]), TALK.replace('<p>First slide</p>', '<p>First slide TOKH1 TOKH2</p>'));
  clean(a);
});

test('the copies of two closed tabs that changed the same text are both sent, the second after the first with the dialog of the conflicts', { timeout: 240_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url);
  const b = await tab(browser, url);
  const probe = await probeOf(browser, server);
  await converge(server, [a, b]);
  await goOffline(a);
  await goOffline(b);
  await show(a, 'One');
  await select(a, el(0, 'p'), 0, 5);
  await type(a, 'TOKTA');
  await edit(a, 1, 'li', ' by A');
  await show(b, 'One');
  await select(b, el(0, 'p'), 0, 5);
  await type(b, 'TOKTB');
  await edit(b, 1, 'p', ' by B');
  const idA = await copied(a, '<li>Alpha by A</li>');
  const idB = await copied(b, '<p>Second slide by B</p>');
  await a.close();
  await released(probe, idA);
  await b.close();
  await released(probe, idB);

  const c = await tab(browser, url);
  const first = await until(() => (server.read().includes('<p>TOKTA slide</p>') ? 'TOKTA' : server.read().includes('<p>TOKTB slide</p>') ? 'TOKTB' : null), 'the copy of one tab to reach the file');
  const second = first === 'TOKTA' ? 'TOKTB' : 'TOKTA';
  await front(c);
  await c.waitFor(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`);
  assert.deepEqual((await c.evaluate(CONFLICTS)).items, [`Slide 1: “${second} slide”`]);
  await press(c, 'Keep mine');
  const text = await converge(server, [c]);
  assert.equal(text, TALK.replace('<p>First slide</p>', `<p>${second} slide</p>`).replace('<li>Alpha</li>', '<li>Alpha by A</li>').replace('<p>Second slide</p>', '<p>Second slide by B</p>'));
  await c.waitFor(`${STATE} === 'Sent your changes on slides 1 and 2 from before the page was closed'`);
  await c.waitFor(`(${ROWS}).then((r) => r.length === 0)`);
  clean(c);
});

for (const older of ['key', 'move']) {
  test(`a slide moved in one closed tab and typed in by the other is in the deck once, moved, with the key, without a dialog, when the ${older} is sent first`, { timeout: 300_000 }, async (t) => {
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const server = await talk(t);
    writeFileSync(server.file, server.read().replace('</ul>\n</section>\n', '</ul>\n</section>\n\n<section>\n  <h2>Three</h2>\n  <p>Third slide</p>\n</section>\n'));
    await until(() => server.read().includes('Third slide'), 'the third slide');
    const url = sessionUrl(server.edit);
    const a = await tab(browser, url);
    const b = await tab(browser, url);
    const probe = await probeOf(browser, server);
    await converge(server, [a, b]);
    await goOffline(a);
    await goOffline(b);
    const key = async () => {
      await edit(a, 0, 'p', ' by A');
      return [a, await copied(a, 'First slide by A')];
    };
    const move = async () => {
      await front(b);
      assert.ok(await b.evaluate(`${C}.app.commands.run('slide.moveTo', { slides: [document.querySelectorAll('.reveal .slides > section')[0]], gap: 3 }).then(() => true)`));
      await b.waitFor(`(${ROWS}).then((rows) => rows.some((r) => r.mine.indexOf('<h2>One') > r.mine.indexOf('<h2>Three')))`, 15_000);
      return [b, (await rows(b)).find((r) => r.mine.indexOf('<h2>One') > r.mine.indexOf('<h2>Three')).id];
    };
    for (const step of older === 'key' ? [key, move] : [move, key]) {
      const [page, id] = await step();
      await page.close();
      await released(probe, id);
    }

    const c = await tab(browser, url);
    await until(() => (older === 'key' ? server.read().includes('First slide by A') : server.read().indexOf('<h2>One') > server.read().indexOf('<h2>Three')), 'the older copy to reach the file');
    await front(c);
    await until(() => server.read().includes('First slide by A') && server.read().indexOf('<h2>One') > server.read().indexOf('<h2>Three'), 'the move and the key in the file', 40_000);
    const text = await converge(server, [c], 'the page and index.html to agree', 40_000);
    const s = text.slice(text.indexOf('<div class="slides">'));
    const count = (part) => s.split(part).length - 1;
    assert.deepEqual({ one: count('<h2>One'), key: count('First slide by A'), slides: count('<section') }, { one: 1, key: 1, slides: 3 });
    assert.ok(s.indexOf('<h2>One') > s.indexOf('<h2>Three'), 'the slide is moved');
    assert.equal(await c.evaluate(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`), false, 'no dialog of conflicts');
    clean(c);
  });
}

const ALL = `new Promise((done) => {
  const r = indexedDB.open('beeson-session', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('copies', { keyPath: 'id' }).createIndex('key', 'key');
  r.onsuccess = () => {
    const q = r.result.transaction('copies').objectStore('copies').getAll();
    q.onsuccess = () => {
      r.result.close();
      done(q.result.map((x) => ({ id: x.id, key: x.key })));
    };
  };
})`;

const plant = (page, row) =>
  page.evaluate(`(async () => ({ ...${row} }))().then((row) => new Promise((done, fail) => {
    const r = indexedDB.open('beeson-session', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('copies', { keyPath: 'id' }).createIndex('key', 'key');
    r.onerror = () => fail(r.error);
    r.onsuccess = () => {
      const t = r.result.transaction('copies', 'readwrite');
      t.objectStore('copies').put({ key: ${PAGE_KEY}, files: [], ...row });
      t.oncomplete = () => (r.result.close(), done(true));
      t.onerror = () => fail(t.error);
    };
  }))`);

test('the next page retires the tokens of the closed pages of the copies that it takes over at its join and merges after it, leaves a copy of a page closed after its join, and merges such a copy of an older client', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const call = async (route, body) => (await post(server.edit.port, `${server.edit.base}.session/${route}`, body)).json();
  const [a, b, d] = [await call('hello', { name: 'Xa' }), await call('hello', { name: 'Xb' }), await call('hello', { name: 'Xd' })];
  const probe = await probeOf(browser, server);
  const now = Date.now();
  const row = (id, from, to, beat, token) => `{ ...${JSON.stringify({ id, base: TALK, v: a.v, mine: TALK.replace(from, to), beat, made: beat })}, sealed: await ${sealed(JSON.stringify([token]))} }`;
  await plant(probe, row('a', 'First slide', 'TOKTA slide', now - 2, a.token));
  await plant(probe, row('b', 'First slide', 'TOKTB slide', now - 1, b.token));
  const c = await tab(browser, sessionUrl(server.edit), { script: 'window.__blockOps = true' });
  await plant(probe, row('d', '<li>Beta</li>', '<li>Beta by D</li>', now, d.token));
  await plant(probe, JSON.stringify({ id: 'e', base: TALK, v: a.v, mine: TALK.replace('<li>Alpha</li>', '<li>Alpha by E</li>'), beat: now, made: now }));
  await plant(probe, JSON.stringify({ id: 'f', base: TALK, v: a.v, mine: TALK.replace('<h2>Two</h2>', '<h2>Two by F</h2>'), beat: now, made: now, sealed: '' }));
  await plant(probe, JSON.stringify({ id: 'g', base: TALK, v: a.v, mine: TALK.replace('<p>Second slide</p>', '<p>Second slide by G</p>'), beat: now, made: now, sealed: btoa('x'.repeat(40)) }));
  await c.evaluate(`(window.__blockOps = false, ${C}.tryNow(), true)`);
  await front(c);
  await c.waitFor(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`);
  await press(c, 'Keep mine');
  const text = await converge(server, [c]);
  assert.ok(text.includes('<p>TOKTB slide</p>') && !text.includes('by D'), 'the copy of the page closed after the join is left for the next join');
  assert.ok(!text.includes('by F') && !text.includes('by G'), 'a copy whose tokens are not sealed yet, or whose seal cannot be opened, is left as well');
  assert.ok(text.includes('<li>Alpha by E</li>'), 'the copy of the older client is merged');
  await probe.waitFor(`(${ROWS}).then((r) => r.map((x) => x.id).sort().join() === 'd,f,g')`);
  const late = async (page) => (await call('op', { token: page.token, seq: 1, base: page.v, patches: [{ start: 0, end: 0, text: '<!-- late -->' }] })).reason ?? 'ok';
  assert.deepEqual([await late(a), await late(b)], ['unknown', 'unknown']);
  clean(c);
});

const EARLIER = `(() => {
  const d = document.querySelector('dialog.beeson-session-earlier[open]');
  return d && { title: d.querySelector('h3').textContent, text: d.querySelector('p').textContent, buttons: [...d.querySelectorAll('.row button')].map((b) => b.textContent) };
})()`;
const pressEarlier = (page, label) => page.evaluate(`[...document.querySelectorAll('dialog.beeson-session-earlier[open] .row button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
const DAY = 86_400_000;

test('a copy of an earlier session is added to a deck that changed since only when the person says so, and a copy older than 30 days is deleted', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const probe = await probeOf(browser, server);
  const base = TALK.replace('<p>First slide</p>', '<p>Earlier first slide</p>');
  const mine = base.replace('<li>Beta</li>', '<li>Beta TOKOLD</li>');
  const row = (id, beat, extra = '') => `{ id: ${JSON.stringify(id)}, base: ${JSON.stringify(base)}, v: 'earlier.3', mine: ${JSON.stringify(mine)}, beat: ${beat}${extra} }`;
  const picture = `, files: [{ path: 'media/earlier.png', blob: new Blob(['png'], { type: 'image/png' }) }]`;

  await t.test('Download my version keeps the dialog open, and Add my changes adds them', async () => {
    const beat = Date.now() - 2 * DAY;
    await plant(probe, row('earlier-add', beat));
    const page = await tab(browser, url, { wait: false });
    await page.waitFor(`!!document.querySelector('dialog.beeson-session-earlier[open]')`);
    const day = await page.evaluate(`new Date(${beat}).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })`);
    assert.deepEqual(await page.evaluate(EARLIER), {
      title: 'Changes from an earlier session',
      text: `This browser kept your changes on slide 2 from ${day}, which were not sent. The deck was modified since then.`,
      buttons: ['Download my version', 'Discard them', 'Add my changes'],
    });
    await pressEarlier(page, 'Download my version');
    const [file] = await downloads(page);
    assert.equal(file.text, mine);
    assert.ok(await page.evaluate(`!!document.querySelector('dialog.beeson-session-earlier[open]')`));
    await pressEarlier(page, 'Add my changes');
    assert.equal(await converge(server, [page]), TALK.replace('<li>Beta</li>', '<li>Beta TOKOLD</li>'));
    await page.waitFor(`(${ROWS}).then((r) => r.length === 0)`);
    clean(page);
    await page.close();
  });

  await t.test('Discard them deletes the copy with its pictures', async () => {
    const before = server.read();
    await plant(probe, row('earlier-discard', Date.now() - 2 * DAY, picture));
    const page = await tab(browser, url, { wait: false });
    await page.waitFor(`!!document.querySelector('dialog.beeson-session-earlier[open]')`);
    await pressEarlier(page, 'Discard them');
    await page.waitFor(ONLINE);
    assert.equal(await converge(server, [page]), before);
    assert.deepEqual(await rows(page), []);
    assert.equal(await page.evaluate(`${C}.shell.media.get('media/earlier.png')`), null);
    clean(page);
    await page.close();
  });

  await t.test('a copy older than 30 days is deleted at a join without a dialog, also one of another address of the origin', async () => {
    const before = server.read();
    await plant(probe, row('earlier-old', Date.now() - 31 * DAY, picture));
    await plant(probe, `{ ...${row('elsewhere-old', Date.now() - 31 * DAY)}, key: ${pageKey("'/another/index.html'")} }`);
    await plant(probe, `{ ...${row('elsewhere-new', Date.now() - 2 * DAY)}, key: ${pageKey("'/another/index.html'")} }`);
    const page = await tab(browser, url);
    assert.equal(await converge(server, [page]), before);
    assert.equal(await page.evaluate(`!!document.querySelector('dialog.beeson-session-earlier[open]')`), false);
    assert.deepEqual(await page.evaluate(ALL), [{ id: 'elsewhere-new', key: await probe.evaluate(pageKey("'/another/index.html'")) }]);
    assert.equal(await page.evaluate(`${C}.shell.media.get('media/earlier.png')`), null);
    clean(page);
    await page.close();
  });
});

test('the dialog of the conflicts at a join that takes over a copy downloads the version of the person', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url);
  const ben = await open(browser, url, { name: 'Ben' });
  await converge(server, [a, ben]);
  await goOffline(a);
  await show(a, 'One');
  await select(a, el(0, 'p'), 0, 5);
  await type(a, 'TOKA');
  const id = await copied(a, '<p>TOKA slide</p>');
  await a.close();
  await released(ben, id);
  await show(ben, 'One');
  await select(ben, el(0, 'p'), 0, 5);
  await type(ben, 'TOKB');
  await until(() => server.read().includes('<p>TOKB slide</p>'), 'the edit of Ben to reach the file');

  const again = await tab(browser, url, { wait: false });
  await front(again);
  await again.waitFor(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`);
  assert.deepEqual((await again.evaluate(CONFLICTS)).items, ['Slide 1: “TOKA slide”']);
  await press(again, 'Download my version');
  const [file] = await downloads(again);
  assert.ok(file.text.includes('<p>TOKA slide</p>'), 'the download holds the version of the person');
  assert.ok(await again.evaluate(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`));
  await press(again, 'Keep theirs');
  assert.equal(await converge(server, [again, ben]), TALK.replace('<p>First slide</p>', '<p>TOKB slide</p>'));
  clean(again);
  clean(ben);
});

test('the dialog of the conflicts names a slide that the person removed offline by its text before the removal', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const ann = await tab(browser, url);
  const ben = await open(browser, url, { name: 'Ben' });
  await converge(server, [ann, ben]);
  await goOffline(ann);
  await show(ann, 'One');
  await ann.evaluate(`(${C}.app.selection.clear(), ${C}.app.commands.run('slide.delete'), true)`);
  await ann.waitFor(`document.querySelectorAll('.reveal .slides > section').length === 1`);
  await show(ann, 'Two');
  await caretAtEnd(ann, el(0, 'p'));
  await type(ann, ' by Ann');
  await edit(ben, 0, 'p', ' by Ben');
  await until(() => server.read().includes('<p>First slide by Ben</p>'), 'the edit of Ben to reach the file');
  await ann.waitFor(`Date.now() - window.__offAt > 5500`, 15_000);
  await goOnline(ann);
  await front(ann);
  await ann.waitFor(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`);
  assert.deepEqual((await ann.evaluate(CONFLICTS)).items, ['Slide 1 (removed by you): “One First slide”']);
  await press(ann, 'Keep theirs');
  assert.equal(await converge(server, [ann, ben]), TALK.replace('<p>First slide</p>', '<p>First slide by Ben</p>').replace('<p>Second slide</p>', '<p>Second slide by Ann</p>'));
  clean(ann);
  clean(ben);
});

test('a dialog of the conflicts that the browser closes keeps the version of the person, and later edits are sent', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const { server, ann, ben } = await conflicted(t, browser);
  await ann.evaluate(`(document.querySelector('dialog.beeson-session-conflicts[open]').close(), true)`);
  assert.equal(await converge(server, [ann, ben]), BOTH.replace('<p>First slide</p>', '<p>Opening slide</p>'));
  await edit(ann, 1, 'li', ' later');
  assert.equal(await converge(server, [ann, ben]), BOTH.replace('<p>First slide</p>', '<p>Opening slide</p>').replace('<li>Alpha by Ann</li>', '<li>Alpha by Ann later</li>'));
  clean(ann);
  clean(ben);
});

test('the slide of each text of the dialog of the conflicts is found with one parse of the deck', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit));
  await page.evaluate(`(window.__deck = ${JSON.stringify(readFileSync(resolve('test-deck.html'), 'utf8'))}, true)`);
  const measure = () =>
    page.evaluate(`(() => {
      const at = (text, i) => ${C}.shell.slidesAt(text, [{ start: 1000 * i, end: 1000 * i + 10, text: '' }]);
      at(window.__deck + ' ', 0);
      let t = performance.now();
      at(window.__deck, 0);
      const first = performance.now() - t;
      t = performance.now();
      for (let i = 1; i <= 8; i++) at(window.__deck, i);
      return { first, again: (performance.now() - t) / 8 };
    })()`);
  let m = await measure();
  for (let i = 0; i < 2 && !(m.again < m.first / 4); i++) m = await measure();
  assert.ok(m.again < m.first / 4, `a call on the same text takes ${m.again} ms, against ${m.first} ms for the parse`);
  clean(page);
});

const FILES = `new Promise((done) => {
  const r = indexedDB.open('beeson-session', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('copies', { keyPath: 'id' }).createIndex('key', 'key');
  r.onsuccess = () => {
    const q = r.result.transaction('copies').objectStore('copies').getAll();
    q.onsuccess = () => {
      r.result.close();
      done(q.result.filter((x) => x.key === ${PAGE_KEY}).flatMap((x) => (x.files ?? []).map((f) => f.path)));
    };
  };
})`;

test('a picture dropped offline is kept with the copy, and the next join uploads it into figures/', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url);
  const probe = await probeOf(browser, server);
  await converge(server, [a]);
  await goOffline(a);
  await show(a, 'One');
  await dropFiles(a, [IMAGE]);
  await a.waitFor(`(${FILES}).then((paths) => paths.includes('figures/figure-light.png'))`);
  const [{ id }] = await rows(a);
  await a.close();
  await released(probe, id);
  const again = await tab(browser, url);
  const text = await converge(server, [again]);
  assert.match(text, /src="figures\/figure-light\.png"/);
  assert.ok(readFileSync(join(server.talk, 'figures/figure-light.png')).equals(readFileSync(IMAGE)));
  clean(again);
});

test('a guest offline while the host ends the session is shown the end once online, with the slides of the edits that did not reach the host', { timeout: 120_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { args: ['--relay', relay.url], env: { TYCHO_TALK_RELAY_SECRET: SECRET } });
  const { port, key } = server.edit;
  await until(async () => (await fetch(`${relay.url}/${key}/index.html`)).status === 200, 'the edit command to register with the relay');
  const host = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const guest = await tab(browser, `${relay.url}/${key}/index.html?edit&session`, { name: 'Lea' });
  await converge(server, [host, guest]);

  await goOffline(guest);
  await guest.waitFor(`${C}.connection === 'offline'`);
  await edit(guest, 0, 'h2', ' offline');
  await guest.waitFor(`${STATE} === 'Offline. Changes on slide 1 are kept in this browser'`);
  assert.equal((await raw(port, 'DELETE', `/${key}/.session/share`)).status, 200);
  await goOnline(guest);
  await front(guest);
  await guest.waitFor(`document.querySelector('dialog.beeson-edit-dialog[open] h3')?.textContent === 'Ann ended the session'`);
  assert.equal(await guest.evaluate(`document.querySelector('dialog.beeson-edit-dialog[open] p').textContent`), "Your changes up to now are in Ann's deck. Your changes on slide 1 did not reach Ann.");
  assert.equal(await guest.evaluate(`${C}.connection`), 'ended');
  assert.equal(await host.evaluate(`${C}.connection`), 'online');
  assert.equal(server.read(), TALK);
  clean(host);
  clean(guest, REFUSED);
});

test('a guest offline while the host stops the edit command is shown the end once online', { timeout: 120_000, skip: process.platform === 'win32' && 'signals' }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t, { args: ['--relay', relay.url], env: { TYCHO_TALK_RELAY_SECRET: SECRET } });
  const { key } = server.edit;
  await until(async () => (await fetch(`${relay.url}/${key}/index.html`)).status === 200, 'the edit command to register with the relay');
  const host = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  const guest = await tab(browser, `${relay.url}/${key}/index.html?edit&session`, { name: 'Lea' });
  await converge(server, [host, guest]);

  await goOffline(guest);
  await guest.waitFor(`${C}.connection === 'offline'`);
  server.edit.child.kill('SIGTERM');
  await server.edit.exited;
  server.edit = null;
  await goOnline(guest);
  await front(guest);
  await guest.waitFor(`${C}.connection === 'ended' || ${C}.connection === 'no-host'`, 20_000);
  assert.equal(await guest.evaluate(`document.querySelector('dialog.beeson-edit-dialog[open] h3')?.textContent ?? ${STATE}`), 'Ann ended the session');
  assert.equal(await guest.evaluate(`document.querySelector('dialog.beeson-edit-dialog[open] p').textContent`), "Your changes up to now are in Ann's deck.");
  clean(host, REFUSED);
  clean(guest, REFUSED);
});

test('the end of the session closes the dialog of the conflicts, keeps the version of the person, and names the slides that did not reach the host', { timeout: 120_000, skip: process.platform === 'win32' && 'signals' }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const { server, ann, ben } = await conflicted(t, browser);
  server.edit.child.kill('SIGTERM');
  await server.edit.exited;
  server.edit = null;
  await ann.waitFor(`${C}.connection === 'ended'`);
  await ann.waitFor(`!document.querySelector('dialog.beeson-session-conflicts')`);
  assert.equal(await ann.evaluate(`document.querySelector('dialog.beeson-edit-dialog[open] p').textContent`), 'Your changes up to now are in index.html. Your changes on slides 1 and 2 were not saved to index.html.');
  assert.equal(await ann.evaluate(`${el(0, 'p')}.textContent`), 'Opening slide');
  clean(ann);
  clean(ben);
});

test('an operation that fails while the poll of its page is answered does not open the dialog of the conflicts, and a text that another person changes meanwhile is merged', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const ann = await tab(browser, url);
  const ben = await open(browser, url, { name: 'Ben' });
  await converge(server, [ann, ben]);
  await ann.evaluate(`(${C}.on('state', () => (window.__offAt = ${C}.connection === 'offline' ? (window.__offAt ?? Date.now()) : null)), true)`);
  await ann.evaluate('window.__blockOps = true');
  await show(ann, 'One');
  await select(ann, el(0, 'p'), 0, 5);
  await type(ann, 'Opening');
  await ann.waitFor(`${C}.connection === 'offline' && Date.now() - window.__offAt > 5500`, 20_000);
  await show(ben, 'One');
  await select(ben, el(0, 'p'), 0, 5);
  await type(ben, 'Initial');
  await front(ann);
  await ann.waitFor(`${C}.base.text.includes('<p>Initial slide</p>') || !!document.querySelector('dialog.beeson-session-conflicts[open]')`, 20_000);
  assert.equal(await ann.evaluate(`!!document.querySelector('dialog.beeson-session-conflicts[open]')`), false);
  await ann.evaluate(`(window.__blockOps = false, ${C}.tryNow(), true)`);
  assert.equal(await converge(server, [ann, ben]), TALK.replace('<p>First slide</p>', '<p>Opening slide</p>'));
  clean(ann);
  clean(ben);
});

test('a word typed offline right before the page is closed reaches index.html at the next join', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const url = sessionUrl(server.edit);
  const a = await tab(browser, url);
  const probe = await probeOf(browser, server);
  await converge(server, [a]);
  await goOffline(a);
  await edit(a, 0, 'p', ' one');
  const id = await copied(a, '<p>First slide one</p>');
  await type(a, ' two');
  await a.waitFor(`${TEXT}.includes('<p>First slide one two</p>')`);
  await a.close();
  await released(probe, id);
  const again = await tab(browser, url);
  assert.equal(await converge(server, [again]), TALK.replace('<p>First slide</p>', '<p>First slide one two</p>'));
  clean(again);
});

const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
for (const [name, skip] of [
  ['safari', process.platform !== 'darwin' && 'Safari runs on a Mac only'],
  ['firefox', !geckodriver && 'geckodriver is not installed'],
]) {
  for (const left of ['closed', 'left for another address in the same tab']) {
    test(`a word typed offline in ${name} right before the page is ${left} reaches index.html at the next join`, { timeout: 180_000, skip }, async (t) => {
      const driver = await launchDriver(name);
      t.after(() => driver.close());
      const server = await talk(t);
      const url = sessionUrl(server.edit);
      const page = driver.newPage();
      await page.goto(`${server.edit.url}theme/beeson.css`);
      await page.evaluate(`(localStorage.setItem('beeson-session-name', 'Ann'), true)`);
      const first = await driver.session('GET', '/window');
      const { handle } = await driver.session('POST', '/window/new', { type: 'tab' });
      await driver.session('POST', '/window', { handle });
      await page.goto(url);
      await page.waitFor(ONLINE, 60_000);
      await page.evaluate(`(() => {
        const fetched = window.fetch;
        window.fetch = function (input, init) {
          const url = input instanceof Request ? input.url : String(input);
          return url.includes('/.session/') ? Promise.reject(new TypeError('Failed to fetch')) : fetched.call(this, input, init);
        };
        ${C}.tryNow();
        return true;
      })()`);
      const keys = (text) => driver.session('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions: [...text].flatMap((c) => [{ type: 'keyDown', value: c }, { type: 'keyUp', value: c }]) }] });
      assert.equal(await page.evaluate(`(() => {
        const p = ${el(0, 'p')};
        p.focus();
        const r = document.createRange();
        r.selectNodeContents(p);
        r.collapse(false);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
        return document.activeElement === p;
      })()`), true);
      await keys(' one');
      await page.waitFor(`${STATE} === 'Offline. Changes on slide 1 are kept in this browser'`, 30_000);
      await keys(' two');
      await page.waitFor(`${TEXT}.includes('<p>First slide one two</p>')`);
      if (left === 'closed') {
        await driver.session('DELETE', '/window');
        await driver.session('POST', '/window', { handle: first });
      } else {
        await page.close();
      }
      await page.goto(url);
      await page.waitFor(`${ONLINE} && ${C}.acked() && ${TEXT}.includes('<p>First slide one')`, 60_000);
      await until(() => server.read().includes('<p>First slide one'), 'the copy to reach index.html');
      assert.equal(server.read(), TALK.replace('<p>First slide</p>', '<p>First slide one two</p>'));
    });
  }
}
