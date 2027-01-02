import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { E, caretAtEnd, showSlide } from './apply.mjs';
import { press } from './editor.mjs';
import { PAGE_KEY } from './page-key.mjs';

const deckText = readFileSync('test-deck.html', 'utf8');

export const TIMERS = `(() => {
  const set = window.setTimeout.bind(window);
  const clear = window.clearTimeout.bind(window);
  const due = new Map();
  window.setTimeout = (fn, ms, ...args) => {
    if (!(ms >= 900) || typeof fn !== 'function') return set(fn, ms, ...args);
    const id = set(() => {
      due.delete(id);
      fn(...args);
    }, ms);
    due.set(id, () => fn(...args));
    return id;
  };
  window.clearTimeout = (id) => {
    due.delete(id);
    clear(id);
  };
  window.__timers = {
    pending: () => due.size,
    run: () => {
      for (const [id, fn] of [...due]) {
        due.delete(id);
        clear(id);
        fn();
      }
    },
  };
  return true;
})()`;

export const CLIENT = `window.BeesonSession = {
  start: async ({ app, port }) => {
    port.begin();
    try {
      if (location.protocol === 'file:') throw new Error('a file cannot be fetched');
      const response = await fetch(location.href.split('#')[0], { cache: 'no-store' });
      if (!response.ok) throw new Error(String(response.status));
      const text = await response.text();
      app.files.open(text);
      app.follow.read(text);
    } catch {
      app.state = 'waiting';
      app.report();
    }
    return true;
  },
};`;

export async function typeGo(page) {
  await showSlide(page, 'Show your steps');
  await caretAtEnd(page, `Reveal.getCurrentSlide().querySelector('p')`);
  await page.evaluate(`document.execCommand('insertText', false, ' Go.')`);
  await page.waitFor(`${E}.render().includes(' Go.')`);
}

export const HELD_SAVER = `(() => {
  window.__saves = 0;
  window.__release = [];
  ${E}.session.onSave(() => {
    window.__saves++;
    return new Promise((done) => window.__release.push(done));
  });
  return true;
})()`;
export const release = (page) => page.evaluate('(window.__release.splice(0).forEach((done) => done()), true)');

export const NO_TABS = `(() => {
  window.__opened = [];
  window.open = (url) => (window.__opened.push(String(url)), null);
  return true;
})()`;

const draftStore = (mode, call) => `new Promise((done, fail) => {
  const open = indexedDB.open('beeson-editor', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('recent');
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const t = open.result.transaction('recent', '${mode}');
    const ask = t.objectStore('recent').${call};
    t.oncomplete = () => (open.result.close(), done(ask.result));
    t.onabort = () => fail(t.error);
  };
})`;

export async function keepOldDraft(page, text = deckText.replace('Thank you', 'Thanks from a draft')) {
  assert.notEqual(text, deckText);
  await page.evaluate(draftStore('readwrite', `put({ at: Date.now(), text: new Blob([${JSON.stringify(text)}]) }, 'beeson-draft:' + ${PAGE_KEY})`));
  return text;
}

export const draftText = `${draftStore('readonly', `get('beeson-draft:' + ${PAGE_KEY})`)}.then((draft) => draft?.text.text() ?? null)`;

export async function fileMenu(page) {
  const items = await page.evaluate(`(() => {
    const title = [...document.querySelectorAll('.beeson-edit-menubar [role="menuitem"]')].find((b) => b.textContent === 'File');
    if (!title) return null;
    title.click();
    const out = {};
    for (const i of document.querySelectorAll('.beeson-edit-menu .item')) {
      const label = i.querySelector('.label');
      const row = i.getBoundingClientRect();
      const text = label.getBoundingClientRect();
      const middle = text.top + parseFloat(getComputedStyle(label).lineHeight) / 2;
      const parts = [i.querySelector('.keys'), i.querySelector('.check svg'), i.querySelector('.arrow svg')].filter((e) => e?.textContent || e?.tagName === 'svg');
      const off = Math.max(0, ...parts.map((e) => { const r = e.getBoundingClientRect(); return Math.abs(r.top + r.height / 2 - middle); }));
      out[i.dataset.command ?? label.firstChild?.textContent ?? ''] = { label: label.textContent, disabled: i.getAttribute('aria-disabled') === 'true', scroll: label.scrollWidth, client: label.clientWidth, room: Math.min(text.top - row.top, row.bottom - text.bottom), off };
    }
    return out;
  })()`);
  assert.ok(items, 'the menu bar has a File menu');
  await press(page, 'Escape');
  await page.waitFor(`!document.querySelector('.beeson-edit-menu')`);
  return items;
}
