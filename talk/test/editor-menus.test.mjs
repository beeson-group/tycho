import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch, printView } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, openBarMenu, openMainMenu, press, render, saveAndReopen, state, type, typeKeys } from './helpers/editor.mjs';

describe('Paste and Match Style and Open Recent', () => {
  const LAYOUTS = 'test/pages/editor-layouts.html';
  const PLATFORMS = ['mac', 'other'];
  const TEXT = 2;
  const P = '.reveal section.present > p:not(.small)';
  const PARAGRAPH = '<p>A paragraph with <strong>bold</strong>, <em>italic</em>, <code>code</code>, and \\(x^2\\) inline.</p>';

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

  const js = (v) => JSON.stringify(v);
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);
  const status = (page) => page.evaluate('window.BeesonEditor.status()');
  const frames = (page) => page.evaluate('new Promise((d) => document.hidden ? setTimeout(() => d(true), 50) : requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');
  const wait = (page, ms) => page.evaluate(`new Promise((d) => setTimeout(() => d(true), ${ms}))`);
  const storedRecents = (page) => page.evaluate(`new Promise((done) => {
  const ask = indexedDB.open('beeson-editor', 1);
  ask.onsuccess = () => {
    const db = ask.result;
    const get = db.transaction('recent').objectStore('recent').get('decks');
    get.onsuccess = () => { db.close(); done((get.result ?? []).map((r) => r.name)); };
  };
})`);
  async function written(page, names) {
    for (let i = 0; i < 100 && JSON.stringify(await storedRecents(page)) !== JSON.stringify(names); i++) await wait(page, 50);
    assert.deepEqual(await storedRecents(page), names);
  }
  const ready = 'window.BeesonEditor && window.BeesonEditor.ready.then(() => true)';

  async function load(t, platform, { deck = LAYOUTS, n = TEXT, open = true, drafts = false } = {}) {
    const page = await browser.newPage({ width: 1600, height: 1000, drafts });
    t.after(() => page.close().catch(() => {}));
    page.url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.goto(page.url);
    await page.waitFor(deckSettled);
    await page.waitFor(ready);
    page.source = readFileSync(deck, 'utf8');
    if (open) assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`)).problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  let saves = 0;
  async function roundTrip(page, edits) {
    await byteExact(page, edits);
    const edited = await render(page);
    await page.evaluate('window.BeesonEditor.undo()');
    await byteExact(page);
    await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, `r7-2-${++saves}.html`);
    assert.equal(text, edited);
    page.source = text;
  }

  const menuLabels = (page, bar, submenu) => page.evaluate(`(() => {
  const E = window.BeesonEditor;
  return window.BeesonEditorShell.menuItems(${js(bar)}${submenu ? `, ${js(submenu)}` : ''}).map((i) => i.rule ? '|' : i.command ? E.state(i.command).label : '{' + i.label + '}');
})()`);

  const rows = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu:not(.main)')].map((m) => [...m.querySelectorAll('.item')].map((i) => ({
  label: i.querySelector('.label')?.textContent ?? '',
  keys: i.querySelector('.keys')?.textContent ?? '',
  dimmed: i.getAttribute('aria-disabled') === 'true',
  submenu: i.getAttribute('aria-haspopup') === 'menu',
})))`);

  const itemAt = (page, label) => page.evaluate(`(() => {
  const item = [...document.querySelectorAll('.beeson-edit-menu:not(.main) .item')].filter((i) => i.querySelector('.label')?.textContent === ${js(label)}).at(-1);
  if (!item) return null;
  const r = item.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`);

  async function openBar(page, bar) {
    await openBarMenu(page, bar);
    await page.waitFor(`!!document.querySelector('.beeson-edit-menu:not(.main) .item')`, 3000);
  }

  async function choose(page, bar, ...path) {
    await openBar(page, bar);
    for (const [i, label] of path.entries()) {
      const at = await itemAt(page, label);
      assert.ok(at, `${label} is not in the open menu of ${bar}`);
      if (i < path.length - 1) {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
        await page.waitFor(`document.querySelectorAll('.beeson-edit-menu:not(.main)').length > ${i + 1}`);
      } else await clickText(page, at);
    }
    await frames(page);
  }

  async function cardButton(page, name, label) {
    const at = await page.evaluate(`(() => {
    const b = [...document.querySelectorAll('dialog.beeson-edit-dialog.${name}:not([hidden]) button')].find((b) => b.textContent === ${js(label)});
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
    assert.ok(at, `the card ${name} does not have a button ${label}`);
    await clickText(page, at);
    await frames(page);
  }

  const card = (page, name) => page.evaluate(`(() => {
  const c = document.querySelector('dialog.beeson-edit-dialog.${name}');
  return c && !c.hidden ? { title: c.querySelector('h3').textContent, text: c.querySelector('p')?.textContent ?? '', buttons: [...c.querySelectorAll('button')].map((b) => b.textContent) } : null;
})()`);

  async function caretInParagraph(page) {
    await clickText(page, await page.evaluate(`(() => {
    const p = document.querySelector(${js(P)});
    const r = document.createRange();
    r.setStart(p.lastChild, p.lastChild.length - 1);
    r.setEnd(p.lastChild, p.lastChild.length);
    const box = r.getBoundingClientRect();
    return { x: box.right - 1, y: box.top + box.height / 2 };
  })()`));
    await frames(page);
    assert.equal(await page.evaluate(`(() => { const s = getSelection(); const p = document.querySelector(${js(P)}); return s.isCollapsed && s.anchorNode === p.lastChild && s.anchorOffset === p.lastChild.length; })()`), true, 'the caret is not at the end of the paragraph');
  }

  const paragraph = (page) => page.evaluate(`document.querySelector(${js(P)}).textContent`);

  const clipboard = (page, text) => page.evaluate(`(() => {
  window.__clip = ${js(text)};
  navigator.clipboard.readText = async () => window.__clip;
  navigator.clipboard.writeText = async (t) => { window.__clip = t; };
  navigator.clipboard.read = async () => [];
})()`);

  for (const platform of PLATFORMS) {
    const mac = platform === 'mac';

    test(`Paste and Match Style follows Paste in the Edit menu, with ${mac ? '⌥⇧⌘V' : 'no key'}, and pastes plain words (${platform})`, async (t) => {
      const page = await load(t, platform);
      const edit = await menuLabels(page, 'Edit');
      assert.deepEqual(edit.slice(edit.indexOf('Cut'), edit.indexOf('Cut') + 5), ['Cut', 'Copy', 'Paste', 'Paste and Match Style', 'Delete']);
      await clipboard(page, ' and plain words');
      await caretInParagraph(page);
      await openBar(page, 'Edit');
      const row = (await rows(page))[0].find((r) => r.label === 'Paste and Match Style');
      assert.deepEqual(row, { label: 'Paste and Match Style', keys: mac ? '⌥⇧⌘V' : '', dimmed: false, submenu: false });
      await click(page, await itemAt(page, 'Paste and Match Style'));
      await frames(page);
      assert.equal(await paragraph(page), 'A paragraph with bold, italic, code, and  inline. and plain words');
      await roundTrip(page, [[PARAGRAPH, PARAGRAPH.replace('inline.</p>', 'inline. and plain words</p>')]]);
      assert.deepEqual(await page.evaluate('window.BeesonEditorShell.keyClashes()'), []);
      assert.deepEqual(await page.evaluate('window.BeesonEditorShell.keyClashes(true)'), []);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`File > Revert to Saved asks first, then shows the file again on the same slide without the draft (${platform})`, async (t) => {
      const page = await load(t, platform, { open: false, drafts: true });
      await exec(page, 'file.recent.clear');
      assert.deepEqual((await page.evaluate(`window.BeesonEditor.status()`)).problems, []);
      assert.equal(await render(page), page.source);
      assert.equal((await state(page, 'file.revert')).enabled, false);
      const file = await menuLabels(page, 'File');
      assert.deepEqual(file.slice(0, file.indexOf('Revert to Saved') + 1), ['Open…', 'Open Recent', '|', 'Save', 'Save As…', 'Autosave', 'Revert to Saved']);
      await caretInParagraph(page);
      await type(page, ' typed');
      await page.waitFor('window.BeesonEditor.status().draft', 5000);
      assert.equal((await state(page, 'file.revert')).enabled, true);

      await choose(page, 'File', 'Revert to Saved');
      assert.deepEqual(await card(page, 'revert'), {
        title: 'Do you want to revert to the most recently saved version?',
        text: 'Your current changes will be lost.',
        buttons: ['Revert', 'Cancel'],
      });
      assert.equal(await page.evaluate('document.activeElement.textContent'), 'Cancel');
      await cardButton(page, 'revert', 'Cancel');
      assert.equal(await card(page, 'revert'), null);
      await choose(page, 'File', 'Revert to Saved');
      await press(page, 'Escape');
      await frames(page);
      assert.equal(await card(page, 'revert'), null);
      assert.ok((await paragraph(page)).endsWith(' typed'));
      assert.equal((await status(page)).dirty, true);

      await page.evaluate('window.__before = true');
      await choose(page, 'File', 'Revert to Saved');
      await cardButton(page, 'revert', 'Revert').catch((error) => {
        if (!/Inspected target navigated or closed/.test(error.message)) throw error;
      });
      await page.waitFor(`!window.__before && document.readyState === 'complete'`);
      await page.waitFor(deckSettled);
      await page.waitFor(ready);
      await page.waitFor(`window.BeesonEditor.status().state === 'loaded'`);
      const after = await status(page);
      assert.deepEqual({ dirty: after.dirty, draft: after.draft, recover: after.recover, undo: after.undo }, { dirty: false, draft: false, recover: false, undo: false });
      assert.equal(await page.evaluate('Reveal.getIndices().h'), TEXT);
      assert.equal(await paragraph(page), 'A paragraph with bold, italic, code, and  inline.');
      assert.equal(await render(page), page.source);
      assert.equal(await card(page, 'recover'), null);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`File > Open Recent lists the decks opened here by name, opens one without the picker, and ends with Clear Menu (${platform})`, async (t) => {
      const page = await load(t, platform);
      await exec(page, 'file.recent.clear');
      await openBar(page, 'File');
      assert.deepEqual((await rows(page))[0].slice(0, 2), [
        { label: 'Open…', keys: mac ? '⌘O' : 'Ctrl+O', dimmed: false, submenu: false },
        { label: 'Open Recent', keys: '', dimmed: true, submenu: false },
      ]);
      await press(page, 'Escape');
      const a = `recent-a-${platform}.html`;
      const b = `recent-b-${platform}.html`;
      await page.evaluate(`(async () => {
      const root = await navigator.storage.getDirectory();
      for (const name of [${js(a)}, ${js(b)}]) {
        const w = await (await root.getFileHandle(name, { create: true })).createWritable();
        await w.write(${js(page.source)});
        await w.close();
      }
      window.__picked = 0;
      window.showOpenFilePicker = async () => { window.__picked++; return [await root.getFileHandle(${js(a)})]; };
      window.showSaveFilePicker = async () => { window.__picked++; return root.getFileHandle(${js(b)}); };
    })()`);
      await choose(page, 'File', 'Open…');
      await page.waitFor('window.__picked === 1');
      await page.waitFor(`window.BeesonEditorShell.menuItems('File', 'Open Recent').length === 3`);
      await choose(page, 'File', 'Save As…');
      await page.waitFor(`window.__picked === 2 && window.BeesonEditorShell.menuItems('File', 'Open Recent').length === 4`);
      assert.deepEqual(await menuLabels(page, 'File', 'Open Recent'), [b, a, '|', 'Clear Menu']);
      const file = await menuLabels(page, 'File');
      assert.deepEqual(file.slice(0, 3), ['Open…', '{Open Recent}', '|']);

      await caretInParagraph(page);
      await type(page, '!');
      await choose(page, 'File', 'Open Recent', a);
      assert.deepEqual((await card(page, 'ask')).buttons, ['Save and open…', 'Open without saving', 'Cancel']);
      await cardButton(page, 'ask', 'Open without saving');
      await page.waitFor(`window.BeesonEditorShell.menuItems('File', 'Open Recent')[0]?.command === 'file.recent.1' && window.BeesonEditor.state('file.recent.1').label === ${js(a)}`);
      assert.equal(await page.evaluate('window.__picked'), 2);
      assert.equal((await status(page)).dirty, false);
      assert.equal(await render(page), page.source);
      await caretInParagraph(page);
      await type(page, '!');
      await press(page, 'Mod+S');
      await page.waitFor('!window.BeesonEditor.status().dirty');
      const saved = await page.evaluate(`(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle(${js(a)})).getFile()).text())()`);
      assert.equal(saved, page.source.replace(PARAGRAPH, PARAGRAPH.replace('inline.</p>', 'inline.!</p>')));
      assert.equal(await page.evaluate('window.__picked'), 2);

      await written(page, [a, b]);
      await page.goto(page.url);
      await page.waitFor(ready);
      await page.waitFor(`window.BeesonEditorShell.menuItems('File', 'Open Recent').length === 4`);
      assert.deepEqual(await menuLabels(page, 'File', 'Open Recent'), [a, b, '|', 'Clear Menu']);
      await page.evaluate('window.showOpenFilePicker = undefined');
      assert.deepEqual((await menuLabels(page, 'File')).slice(0, 2), ['Open…', 'Open Recent']);
      assert.equal((await state(page, 'file.recent.none')).enabled, false);
      await page.goto(page.url);
      await page.waitFor(ready);
      await page.waitFor(`window.BeesonEditorShell.menuItems('File', 'Open Recent').length === 4`);

      await choose(page, 'File', 'Open Recent', 'Clear Menu');
      assert.deepEqual((await menuLabels(page, 'File')).slice(0, 2), ['Open…', 'Open Recent']);
      await written(page, []);
      await page.goto(page.url);
      await page.waitFor(ready);
      await wait(page, 300);
      assert.deepEqual((await menuLabels(page, 'File')).slice(0, 2), ['Open…', 'Open Recent']);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`File > Export To > PDF… prompts for Mode and prints the print view of the saved deck with a page per step (${platform})`, async (t) => {
      const page = await load(t, platform);
      assert.deepEqual((await menuLabels(page, 'File')).slice(-4), ['|', '{Export To}', '|', 'Print…']);
      assert.deepEqual(await menuLabels(page, 'File', 'Export To'), ['PDF…', 'Editable HTML…', 'PowerPoint…']);
      await page.evaluate(`(() => {
      const real = window.open;
      window.__printed = 0;
      window.open = (...a) => {
        window.__url = a[0];
        const win = real.apply(window, a);
        if (!win) return win;
        window.__view = win;
        const native = (f) => typeof f === 'function' && Function.prototype.toString.call(f).includes('[native code]');
        return new Proxy(win, { get: (w, k) => k === 'print' ? () => { window.__printed++; } : native(w[k]) ? w[k].bind(w) : w[k] });
      };
    })()`);
      await choose(page, 'File', 'Export To', 'PDF…');
      await page.waitFor(`!!document.querySelector('dialog.beeson-edit-dialog.export-pdf[open]')`);
      assert.equal(await page.evaluate(`document.querySelector('dialog.beeson-edit-dialog.export-pdf .beeson-export-mode [aria-checked="true"]')?.dataset.mode`), 'dark');
      await clickText(page, await page.evaluate(`(() => { const r = document.querySelector('dialog.beeson-edit-dialog.export-pdf [data-mode="light"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
      await cardButton(page, 'export-pdf', 'Export');
      await page.waitFor('window.__printed === 1', 60000);
      const url = new URL(await page.evaluate('window.__url'));
      assert.equal(url.pathname, `/${LAYOUTS}`);
      assert.deepEqual([...url.searchParams.keys()].sort(), ['edit-platform', 'print-pdf', 'still', 'theme']);
      assert.equal(url.searchParams.get('theme'), 'light');
      assert.equal(await page.evaluate('window.__view.document.documentElement.dataset.theme'), 'light');
      const pages = await page.evaluate(`window.__view.document.querySelectorAll('.pdf-page').length`);
      assert.match((await status(page)).message, /^The print view of editor-layouts\.html is open in a new tab, with one page per step/);
      await page.evaluate('window.__view.close()');
      const print = await browser.newPage();
      t.after(() => print.close().catch(() => {}));
      await printView(print, `${server.origin}/${LAYOUTS}?print-pdf&still&theme=light`);
      assert.equal(pages, await print.evaluate(`document.querySelectorAll('.pdf-page').length`));
      const slides = await page.evaluate('Reveal.getTotalSlides()');
      assert.ok(pages > slides, `${pages} pages for the ${slides} slides of the deck`);
      await page.send('Page.bringToFront');

      await choose(page, 'File', 'Export To', 'PDF…');
      await page.waitFor(`!!document.querySelector('dialog.beeson-edit-dialog.export-pdf[open]')`);
      await cardButton(page, 'export-pdf', 'Cancel');
      await page.waitFor(`!document.querySelector('dialog.beeson-edit-dialog.export-pdf[open]')`);
      assert.equal(await page.evaluate('window.__printed'), 1);

      const step = '<p class="small fragment" data-fragment-index="3">A small paragraph.</p>';
      const edited = step.replace('paragraph.</p>', 'paragraph!</p>');
      await clickText(page, await page.evaluate(`(() => {
      const p = document.querySelector('.reveal section.present > p.small');
      const r = document.createRange();
      r.setStart(p.firstChild, p.firstChild.length - 1);
      r.setEnd(p.firstChild, p.firstChild.length);
      const box = r.getBoundingClientRect();
      return { x: box.right - 1, y: box.top + box.height / 2 };
    })()`));
      await press(page, 'Backspace');
      await type(page, '!');
      await byteExact(page, [[step, edited]]);
      await choose(page, 'File', 'Export To', 'PDF…');
      assert.deepEqual(await card(page, 'ask'), {
        title: 'The deck has unsaved changes',
        text: 'The PDF is printed from the file. Save the edits into it first, export the saved file without them, or go on editing.',
        buttons: ['Save and export', 'Export the saved file', 'Cancel'],
      });
      await cardButton(page, 'ask', 'Export the saved file');
      await page.waitFor(`!!document.querySelector('dialog.beeson-edit-dialog.export-pdf[open]')`);
      await cardButton(page, 'export-pdf', 'Export');
      await page.waitFor('window.__printed === 2', 60000);
      assert.equal(new URL(await page.evaluate('window.__url')).searchParams.get('theme'), 'dark');
      assert.deepEqual(await page.evaluate(`[...new Set([...window.__view.document.querySelectorAll('p.small')].map((p) => p.textContent))]`), ['A small paragraph.']);
      await page.evaluate('window.__view.close()');
      await page.send('Page.bringToFront');
      assert.equal((await status(page)).dirty, true);
      await roundTrip(page, [[step, edited]]);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`File > Export To > Editable HTML… writes a copy of the deck with its edits in the chosen mode, and the deck keeps its file (${platform})`, async (t) => {
      const page = await load(t, platform);
      const darkName = `export-${platform}-dark.html`;
      const lightName = `export-${platform}-light.html`;
      await page.evaluate(`(async () => {
      const root = await navigator.storage.getDirectory();
      window.__target = ${js(darkName)};
      window.showSaveFilePicker = async (o) => { window.__suggested = o.suggestedName; return root.getFileHandle(window.__target, { create: true }); };
    })()`);
      await caretInParagraph(page);
      await type(page, '!');
      await choose(page, 'File', 'Export To', 'Editable HTML…');
      await page.waitFor(`!!document.querySelector('dialog.beeson-edit-dialog.export-html[open]')`);
      assert.equal(await page.evaluate(`document.querySelector('dialog.beeson-edit-dialog.export-html .beeson-export-mode [aria-checked="true"]')?.dataset.mode`), 'dark');
      await cardButton(page, 'export-html', 'Export');
      await page.waitFor(`(async () => { try { return (await (await (await navigator.storage.getDirectory()).getFileHandle(${js(darkName)})).getFile()).size > 0; } catch { return false; } })()`);
      const edited = page.source.replace(PARAGRAPH, PARAGRAPH.replace('inline.</p>', 'inline.!</p>'));
      const copy = await page.evaluate(`(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle(${js(darkName)})).getFile()).text())()`);
      assert.equal(copy, edited);
      assert.equal(await page.evaluate('window.__suggested'), 'editor-layouts.html');

      await page.evaluate(`window.__target = ${js(lightName)}`);
      await choose(page, 'File', 'Export To', 'Editable HTML…');
      await page.waitFor(`!!document.querySelector('dialog.beeson-edit-dialog.export-html[open]')`);
      await clickText(page, await page.evaluate(`(() => { const r = document.querySelector('dialog.beeson-edit-dialog.export-html [data-mode="light"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
      await cardButton(page, 'export-html', 'Export');
      await page.waitFor(`(async () => { try { return (await (await (await navigator.storage.getDirectory()).getFileHandle(${js(lightName)})).getFile()).size > 0; } catch { return false; } })()`);
      const lightCopy = await page.evaluate(`(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle(${js(lightName)})).getFile()).text())()`);
      assert.equal(lightCopy, edited.replace('data-theme="dark"', 'data-theme="light"'));
      assert.equal((await status(page)).dirty, true);
      assert.equal(readFileSync(LAYOUTS, 'utf8'), page.source);
      await roundTrip(page, [[PARAGRAPH, PARAGRAPH.replace('inline.</p>', 'inline.!</p>')]]);
      assert.deepEqual(page.errors, []);
    });
  }
});

describe('Save as Picture… and Spelling', () => {
  const LAYOUTS = 'test/pages/editor-layouts.html';
  const PLATFORMS = ['mac', 'other'];
  const TEXT = 2;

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

  const js = (v) => JSON.stringify(v);
  const frames = (page) => page.evaluate('new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))');
  const ready = 'window.BeesonEditor && window.BeesonEditor.ready.then(() => true)';
  const menus = (page) => page.evaluate(`document.querySelectorAll('.beeson-edit-menu').length`);

  const RECORD = `window.__context = []; addEventListener('contextmenu', (e) => setTimeout(() => window.__context.push(e.defaultPrevented)), true);`;

  async function load(t, platform, { deck = LAYOUTS, n = TEXT, record = false, page: reuse } = {}) {
    const page = reuse ?? (await browser.newPage({ width: 1600, height: 1000 }));
    if (!reuse) t.after(() => page.close().catch(() => {}));
    if (record) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: RECORD });
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor(ready);
    if (!reuse && (await page.evaluate(`localStorage.getItem('beeson-spelling') !== null`))) {
      await page.evaluate(`localStorage.removeItem('beeson-spelling')`);
      return load(t, platform, { deck, n, page });
    }
    page.source = readFileSync(deck, 'utf8');
    assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`)).problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const rows = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu:not(.main)')].map((m) => [...m.querySelectorAll('.item')].map((i) => ({
  label: i.querySelector('.label')?.firstChild?.textContent ?? '',
  path: i.querySelector('.label .path')?.textContent ?? '',
  keys: i.querySelector('.keys')?.textContent ?? '',
  dimmed: i.getAttribute('aria-disabled') === 'true',
  submenu: i.getAttribute('aria-haspopup') === 'menu',
  hi: i.classList.contains('hi'),
})))`);
  const mainRows = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu.main')].map((m) => [...m.querySelectorAll('.item')].map((i) => ({
  label: i.querySelector('.label')?.firstChild?.textContent ?? '',
  path: i.querySelector('.label .path')?.textContent ?? '',
  keys: i.querySelector('.keys')?.textContent ?? '',
  dimmed: i.getAttribute('aria-disabled') === 'true',
  submenu: i.getAttribute('aria-haspopup') === 'menu',
  hi: i.classList.contains('hi'),
})))`);
  const labels = (list) => list.map((r) => r.label);

  async function openBar(page, bar) {
    await openBarMenu(page, bar);
    await page.waitFor(`!!document.querySelector('.beeson-edit-menu:not(.main) .item')`, 3000);
  }

  async function search(page, text) {
    await openMainMenu(page);
    await typeKeys(page, text);
  }

  for (const platform of PLATFORMS) {
    const mac = platform === 'mac';

    if (platform === 'other') test(`the search field of the Help menu lists the commands with their path and keys, Return runs one, and Esc closes the menu (${platform})`, async (t) => {
      const page = await load(t, platform);
      await openMainMenu(page);
      assert.equal(await page.evaluate(`document.activeElement.matches('.search input')`), false);
      assert.deepEqual(labels((await mainRows(page))[0]), ['File', 'Edit', 'Insert', 'Slide', 'Format', 'Arrange', 'View', 'Play', 'Help']);

      await press(page, 'g');
      assert.equal(await page.evaluate(`document.activeElement.value`), 'g');
      await press(page, 'Backspace');
      assert.equal(await page.evaluate(`document.activeElement.value`), '');

      await type(page, 'save as');
      let found = (await mainRows(page))[0];
      const saveAs = found.find((r) => r.label === 'Save As…');
      assert.ok(saveAs, 'Save As… is not found');
      assert.equal(saveAs.path, 'File');
      assert.equal(saveAs.keys, mac ? '⇧⌘S' : 'Ctrl+Shift+S');
      assert.ok(found[0].hi);

      await search(page, 'match style');
      found = (await mainRows(page))[0];
      const match = found.find((r) => r.label === 'Paste and Match Style');
      assert.equal(match?.path, 'Edit');
      assert.equal(match.keys, mac ? '⌥⇧⌘V' : '');

      await search(page, 'zzzq');
      assert.equal(await page.evaluate(`document.querySelector('.beeson-edit-menu .results .note')?.textContent`), 'The search does not match any menu item');

      await search(page, 'spelling');
      found = (await mainRows(page))[0];
      assert.equal(found[0].label, 'Check Spelling While Typing');
      assert.equal(found[0].path, 'Edit');
      assert.ok(found[0].hi);
      await press(page, 'ArrowDown');
      assert.ok(!(await mainRows(page))[0][0].hi);
      await press(page, 'ArrowUp');
      assert.ok((await mainRows(page))[0][0].hi);
      assert.equal(await page.evaluate(`document.activeElement.getAttribute('aria-activedescendant') === document.querySelector('.beeson-edit-menu .item.hi').id`), true);
      await press(page, 'Enter');
      await frames(page);
      assert.equal(await menus(page), 0);
      assert.equal((await state(page, 'edit.spelling')).checked, false);
      await search(page, 'spelling');
      await press(page, 'Enter');
      assert.equal((await state(page, 'edit.spelling')).checked, true);

      await openMainMenu(page);
      await press(page, 'k');
      await type(page, 'eyboard');
      await press(page, 'Enter');
      await page.waitFor(`!!document.querySelector('dialog.beeson-edit-keys[open]')`, 3000);
      await press(page, 'Escape');
      await frames(page);

      await openMainMenu(page);
      await press(page, 'g');
      await type(page, 'rid');
      await press(page, 'Escape');
      await frames(page);
      assert.equal(await menus(page), 0);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });
  }
});
