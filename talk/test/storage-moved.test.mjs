import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { front } from './helpers/apply.mjs';
import { C, clean, converge, sessionUrl, talk, TALK } from './helpers/client.mjs';
import { tab } from './helpers/offline.mjs';
import { PAGE_KEY } from './helpers/page-key.mjs';
import { post } from './helpers/session.mjs';

const DECK = 'test/pages/editor-layouts.html';
const PATH = 'media/moved.png';
const OLD_BYTES = 7;
const NEW_BYTES = 11;

let browser;
let server;
before(async () => {
  browser = await launch({ offline: false });
  server = await serve('.');
});
after(async () => {
  await browser?.close();
  server?.close();
});

const js = JSON.stringify;
const href = () => `${server.origin}/${DECK}`;

const CLEAR = `(async () => {
  localStorage.clear();
  await new Promise((done) => { const r = indexedDB.deleteDatabase('beeson-media'); r.onsuccess = r.onerror = r.onblocked = () => done(); });
  const root = await navigator.storage.getDirectory();
  for await (const name of root.keys()) await root.removeEntry(name, { recursive: true });
  return true;
})()`;

const putMedia = (rows) => `new Promise((done, fail) => {
  const r = indexedDB.open('beeson-media', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: ['deck', 'path'] });
  r.onerror = () => fail(r.error);
  r.onsuccess = () => {
    const t = r.result.transaction('files', 'readwrite');
    for (const [deck, size] of ${js(rows)}) t.objectStore('files').put({ deck: deck === 'new' ? ${PAGE_KEY} : deck, path: ${js(PATH)}, blob: new Blob([new Uint8Array(size)], { type: 'image/png' }) });
    t.oncomplete = () => (r.result.close(), done(true));
    t.onerror = () => fail(t.error);
  };
})`;

const MEDIA = `new Promise((done) => {
  const r = indexedDB.open('beeson-media');
  r.onsuccess = () => {
    const q = r.result.transaction('files').objectStore('files').getAll();
    q.onsuccess = () => {
      r.result.close();
      done(q.result.map((row) => ({ deck: row.deck === ${PAGE_KEY} ? 'new' : row.deck, path: row.path, size: row.blob.size })));
    };
  };
})`;

const LABELS = `[...document.querySelectorAll('.beeson-edit-top button.tb')].filter((b) => b.getClientRects().length).map((b) => { const l = b.querySelector('.label'); return !!l && getComputedStyle(l).display !== 'none'; })`;
const KEYS = `Object.keys(localStorage).filter((k) => k.startsWith('beeson-draft:') || k.startsWith('beeson-edit-toolbar:')).map((k) => k.endsWith(${PAGE_KEY}) ? k.slice(0, k.indexOf(':') + 1) + 'new' : k).sort()`;
const NEW_DRAFT = `JSON.parse(localStorage.getItem('beeson-draft:' + ${PAGE_KEY})).text`;

async function plant(entries) {
  const page = await browser.newPage({ drafts: true });
  await page.goto(`${server.origin}/theme/beeson.css`);
  await page.evaluate(CLEAR);
  await page.goto(`${server.origin}/${DECK}`);
  await page.waitFor(deckSettled);
  const pathname = new URL(href()).pathname;
  await page.evaluate(`(() => {
    const entries = ${js(entries)};
    const name = (k) => k.replace('<href>', ${js(href())}).replace('<pathname>', ${js(pathname)}).replace('<new>', ${PAGE_KEY});
    for (const [k, v] of Object.entries(entries.local)) localStorage.setItem(name(k), v);
    return true;
  })()`);
  await page.evaluate(putMedia(entries.media.map(([deck, size]) => [deck === 'old' ? href() : deck, size])));
  await page.goto(`${server.origin}/${DECK}?edit&still&edit-platform=other`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(DECK, 'utf8');
  await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
  return page;
}

const draftOf = (source, words) =>
  js({
    at: Date.now() - 60_000,
    text: source.replace('</h2>', `</h2><p>${words} <img src="${PATH}" alt=""></p>`),
  });

test(
  'a page moves its draft, the layout of its toolbar, and its unsaved media from the earlier names to the new ones, uses them, and deletes the earlier names',
  { timeout: 120_000 },
  async (t) => {
    const source = readFileSync(DECK, 'utf8');
    const page = await plant({
      local: {
        'beeson-draft:<href>': draftOf(source, 'A moved draft'),
        'beeson-edit-toolbar:<pathname>': js({ items: null, show: 'icon' }),
      },
      media: [['old', OLD_BYTES]],
    });
    t.after(() => page.close());
    await page.waitFor(`!!document.querySelector('dialog.recover[open]')`);
    assert.deepEqual(await page.evaluate(KEYS), ['beeson-draft:new', 'beeson-edit-toolbar:new']);
    assert.match(await page.evaluate(NEW_DRAFT), /A moved draft/);
    assert.ok(
      (await page.evaluate(LABELS)).every((shown) => !shown),
      'a label is shown though the moved layout is Icon Only',
    );
    assert.deepEqual(await page.evaluate(MEDIA), [{ deck: 'new', path: PATH, size: OLD_BYTES }]);
    await page.evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('moved', { create: true });
    const deck = await dir.getFileHandle('deck.html', { create: true });
    window.showSaveFilePicker = async () => deck;
    window.showDirectoryPicker = async () => dir;
    window.__restoring = true;
    window.BeesonEditor.restoreDraft();
    return true;
  })()`);
    const reloaded = () => page.evaluate(`!window.__restoring && document.readyState === 'complete' && !!window.BeesonEditor`).catch(() => false);
    for (let i = 0; !(await reloaded()); i++) {
      assert.ok(i < 600, 'the page was not loaded again after the restore');
      await new Promise((done) => setTimeout(done, 50));
    }
    const written = await page.evaluate(`(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('moved');
    const media = await dir.getDirectoryHandle('media');
    return { deck: (await (await (await dir.getFileHandle('deck.html')).getFile()).text()).includes('A moved draft'), size: (await (await media.getFileHandle('moved.png')).getFile()).size };
  })()`);
    assert.deepEqual(written, { deck: true, size: OLD_BYTES });
    assert.deepEqual(page.errors, []);
  },
);

test(
  'a page keeps the draft, the layout of the toolbar, and the unsaved media stored under the new names, and deletes those under the earlier names',
  { timeout: 120_000 },
  async (t) => {
    const source = readFileSync(DECK, 'utf8');
    const page = await plant({
      local: {
        'beeson-draft:<href>': draftOf(source, 'An earlier draft'),
        'beeson-draft:<new>': draftOf(source, 'A newer draft'),
        'beeson-edit-toolbar:<pathname>': js({ items: null, show: 'icon' }),
        'beeson-edit-toolbar:<new>': js({ items: null, show: 'text' }),
      },
      media: [
        ['old', OLD_BYTES],
        ['new', NEW_BYTES],
      ],
    });
    t.after(() => page.close());
    await page.waitFor(`!!document.querySelector('dialog.recover[open]')`);
    assert.deepEqual(await page.evaluate(KEYS), ['beeson-draft:new', 'beeson-edit-toolbar:new']);
    assert.match(await page.evaluate(NEW_DRAFT), /A newer draft/);
    assert.equal(await page.evaluate(`JSON.parse(localStorage.getItem('beeson-edit-toolbar:' + ${PAGE_KEY})).show`), 'text');
    assert.ok(
      (await page.evaluate(LABELS)).every((shown) => shown),
      'a label is hidden though the layout under the new name is Text Only',
    );
    assert.deepEqual(await page.evaluate(MEDIA), [{ deck: 'new', path: PATH, size: NEW_BYTES }]);
    assert.deepEqual(page.errors, []);
  },
);

const ALL = `new Promise((done) => {
  const r = indexedDB.open('beeson-session', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('copies', { keyPath: 'id' }).createIndex('key', 'key');
  r.onsuccess = () => {
    const q = r.result.transaction('copies').objectStore('copies').getAll();
    q.onsuccess = () => {
      r.result.close();
      done(q.result.map((x) => ({ id: x.id, key: x.key === ${PAGE_KEY} ? 'new' : x.key, mine: x.mine, sealed: typeof x.sealed, tokens: 'tokens' in x })));
    };
  };
})`;

test(
  'a page of a session moves a kept copy and a stashed copy from the earlier name to the new one, seals their tokens, takes them over, and deletes the earlier name',
  { timeout: 180_000 },
  async (t) => {
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const server = await talk(t);
    const call = async (route, body) => (await post(server.edit.port, `${server.edit.base}.session/${route}`, body)).json();
    const [a, b] = [await call('hello', { name: 'Xa' }), await call('hello', { name: 'Xb' })];
    const probe = await browser.newPage({ width: 640, height: 480 });
    await probe.goto(`${server.edit.url}index.html`);
    const now = Date.now();
    const kept = TALK.replace('<p>First slide</p>', '<p>First slide moved</p>');
    const stashed = TALK.replace('<li>Alpha</li>', '<li>Alpha stashed</li>');
    await probe.evaluate(`new Promise((done, fail) => {
    const old = location.origin + location.pathname;
    localStorage.setItem('beeson-session-stash:stashed', JSON.stringify({ id: 'stashed', key: old, base: ${js(TALK)}, v: ${js(a.v)}, beat: ${now - 1}, made: ${now - 1}, tokens: [${js(b.token)}], from: 0, to: ${TALK.length}, text: ${js(stashed)} }));
    const r = indexedDB.open('beeson-session', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('copies', { keyPath: 'id' }).createIndex('key', 'key');
    r.onerror = () => fail(r.error);
    r.onsuccess = () => {
      const t = r.result.transaction('copies', 'readwrite');
      t.objectStore('copies').put({ id: 'kept', key: old, base: ${js(TALK)}, v: ${js(a.v)}, mine: ${js(kept)}, files: [], beat: ${now - 2}, made: ${now - 2}, tokens: [${js(a.token)}] });
      t.oncomplete = () => (r.result.close(), done(true));
      t.onerror = () => fail(t.error);
    };
  })`);
    const page = await tab(browser, sessionUrl(server.edit), {
      script: 'window.__blockOps = true',
    });
    await page.waitFor(`(${ALL}).then((rows) => rows.length === 1)`);
    const [row] = await page.evaluate(ALL);
    assert.equal(row.key, 'new');
    assert.equal(row.tokens, false);
    assert.equal(row.sealed, 'string');
    assert.ok(row.mine.includes('<p>First slide moved</p>') && row.mine.includes('<li>Alpha stashed</li>'), 'the copy of the page holds both moved copies');
    assert.deepEqual(await page.evaluate(`Object.keys(localStorage).filter((k) => k.startsWith('beeson-session-stash:'))`), []);
    await page.evaluate(`(window.__blockOps = false, ${C}.tryNow(), true)`);
    await front(page);
    assert.equal(await converge(server, [page]), kept.replace('<li>Alpha</li>', '<li>Alpha stashed</li>'));
    const late = async (from) =>
      (
        await call('op', {
          token: from.token,
          seq: 1,
          base: from.v,
          patches: [{ start: 0, end: 0, text: '<!-- late -->' }],
        })
      ).reason ?? 'ok';
    assert.deepEqual([await late(a), await late(b)], ['unknown', 'unknown']);
    await page.waitFor(`(${ALL}).then((rows) => rows.length === 0)`);
    clean(page);
  },
);
