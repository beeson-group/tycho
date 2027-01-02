import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { editorPage, press } from './helpers/editor.mjs';
import { E } from './helpers/apply.mjs';
import { CLIENT, HELD_SAVER, NO_TABS, TIMERS, draftText, fileMenu, keepOldDraft, release, typeGo } from './helpers/session-mode.mjs';

const SESSION = 'edit&still&session';
const status = (page) => page.evaluate(`${E}.status()`);
const enabled = (page, id) => page.evaluate(`${E}.state(${JSON.stringify(id)}).enabled`);
const exec = (page, id) => {
  const run = page.evaluate(`${E}.exec(${JSON.stringify(id)}).then(() => true)`);
  run.catch(() => {});
  return run;
};
const askShown = `!!document.querySelector('dialog.beeson-edit-dialog.ask[open]')`;

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

test('22: a page opened with edit and session neither offers nor keeps a draft', async () => {
  const earlier = await editorPage(browser, { page: { drafts: true }, clear: true });
  const old = await keepOldDraft(earlier);
  await earlier.close();
  const page = await editorPage(browser, { client: CLIENT, query: SESSION, page: { drafts: true } });
  try {
    let s = await status(page);
    assert.equal(s.recover, false, 'the dialog of the draft is open');
    await page.evaluate(TIMERS);
    await typeGo(page);
    await page.evaluate('window.__timers.run(), true');
    assert.equal(await page.evaluate(draftText), old, 'the draft of the earlier visit was replaced');
    s = await status(page);
    assert.equal(s.recover, false);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('22: begin() cancels a pending draft and closes the dialog of a draft', async () => {
  const page = await editorPage(browser, { page: { drafts: true }, clear: true });
  try {
    await page.evaluate(TIMERS);
    await typeGo(page);
    await page.waitFor('window.__timers.pending() > 0');
    await page.evaluate(`${E}.session.begin(), true`);
    await page.evaluate('window.__timers.run(), true');
    assert.equal(await page.evaluate(draftText), null, 'a draft was kept after begin()');
    assert.equal((await status(page)).draft, false);
  } finally {
    await page.close();
  }
  const earlier = await editorPage(browser, { page: { drafts: true }, clear: true });
  await keepOldDraft(earlier);
  await earlier.close();
  const late = await editorPage(browser, { page: { drafts: true } });
  try {
    assert.equal((await status(late)).recover, true, 'the draft is offered without a session');
    await late.evaluate(`${E}.session.begin(), true`);
    assert.equal((await status(late)).recover, false, 'the dialog of the draft is still open after begin()');
  } finally {
    await late.close();
  }
});

async function served(t) {
  const dir = mkdtempSync(join(tmpdir(), 'beeson-mode-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of readdirSync('.')) if (name !== 'index.html' && name !== 'node_modules' && name !== '.git') symlinkSync(resolve(name), join(dir, name));
  const file = join(dir, 'index.html');
  writeFileSync(file, readFileSync('test-deck.html', 'utf8'));
  const server = await serve(dir);
  t.after(() => server.close());
  const open = async (query) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCHED });
    if (/(^|&)session(&|$)/.test(query)) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: CLIENT });
    await page.goto(`${server.origin}/index.html?${query}`);
    await page.waitFor(deckSettled);
    await page.waitFor(`window.BeesonEditor && window.BeesonEditor.ready.then(() => window.BeesonEditor.status().texts > 0)`);
    await page.evaluate('window.__before = true');
    return page;
  };
  const edit = (from, to) => {
    const text = readFileSync(file, 'utf8');
    assert.equal(text.split(from).length, 2, `${from} is not once in index.html`);
    writeFileSync(file, text.replace(from, to));
  };
  return { open, edit };
}

const WATCHED = `{
  Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
  window.__ticks = 0;
  const every = window.setInterval.bind(window);
  window.setInterval = (fn, ms, ...args) => every(typeof fn === 'function' && ms === 1000 ? (...a) => (window.__ticks++, fn(...a)) : fn, ms, ...args);
}`;

const kept = (page) => page.evaluate('window.__before === true').catch(() => false);

test('23: a page opened with edit and session does not follow its file', async (t) => {
  const { open, edit } = await served(t);
  const page = await open(SESSION);
  const n = await page.evaluate('window.__ticks');
  edit('Thank you', 'Thanks to everyone');
  await page.waitFor(`window.__before !== true || window.__ticks >= ${n + 4}`);
  assert.equal(await kept(page), true, 'the page of the session was loaded again');
  const s = await status(page);
  assert.doesNotMatch(s.message, /The file was changed/);
  assert.deepEqual(s.changed, []);
});

test('23: begin() clears the changes of the file from the state line, and end() follows the file again', async (t) => {
  const { open, edit } = await served(t);
  const page = await open('edit&still');
  await typeGo(page);
  edit('Thank you', 'Thanks to everyone');
  await page.waitFor(`${E}.status().message.includes('The file was changed')`);
  await page.evaluate(`(${E}.session.begin(), ${E}.session.setStatus('Saved'), true)`);
  assert.doesNotMatch((await status(page)).message, /The file was changed/);
  const session = await open(SESSION);
  await session.evaluate(`${E}.session.end(), true`);
  edit('Thanks to everyone', 'Thank you all');
  await session.waitFor(`${E}.status().message.includes('The file was changed')`);
  assert.equal(await kept(session), true, 'the page was loaded again over its edits');
});

test('24: a session hides the Autosave switch and its sentence until end()', async () => {
  const page = await editorPage(browser, { clear: true });
  try {
    if (!(await status(page)).supported) return;
    await page.evaluate(`${E}.toggleAutosave(), true`);
    await typeGo(page);
    assert.match((await status(page)).message, /autosave starts after the first save/);
    const autosave = `document.querySelector('button.autosave')`;
    const shown = () => page.evaluate(`${autosave}.getClientRects().length > 0`);
    assert.equal(await shown(), true);
    await page.evaluate(`(${E}.session.begin(), ${E}.session.setStatus('Saved'), true)`);
    assert.match((await status(page)).message, /^Saved/);
    assert.doesNotMatch((await status(page)).message, /autosave/);
    assert.equal(await shown(), false, 'the Autosave switch is shown in a session');
    await page.evaluate(`${E}.session.end(), true`);
    assert.equal(await shown(), true, 'the Autosave switch is hidden after end()');
    assert.match((await status(page)).message, /autosave starts after the first save/);
  } finally {
    await page.close();
  }
});

test('10 and 12: Present, Export, and Print in a session wait for the saver and keep the edits', async () => {
  const page = await editorPage(browser, { client: CLIENT, query: `${SESSION}&v=abc.1` });
  try {
    await page.evaluate(HELD_SAVER);
    await page.evaluate(NO_TABS);
    await typeGo(page);
    const pdf = exec(page, 'file.export.pdf');
    await page.waitFor('window.__saves === 1');
    assert.equal(await page.evaluate(askShown), false, 'file.export.pdf asks about unsaved changes');
    assert.equal(await page.evaluate(`!!document.querySelector('dialog.beeson-edit-dialog.export-pdf[open]')`), false);
    assert.equal(await page.evaluate('window.__opened.length'), 0, 'file.export.pdf goes on before the save');
    await release(page);
    await page.waitFor(`!!document.querySelector('dialog.beeson-edit-dialog.export-pdf[open]')`);
    assert.equal(await page.evaluate('window.__opened.length'), 0);
    await page.evaluate(`document.querySelector('dialog.beeson-edit-dialog.export-pdf [value="export"]').click(), true`);
    await pdf;
    const pdfOpened = await page.evaluate('window.__opened.at(-1)');
    assert.match(pdfOpened, /print-pdf/, 'file.export.pdf does not open the print view');
    assert.match(pdfOpened, /[?&]theme=dark(&|$)/, 'file.export.pdf does not pass the mode');
    assert.doesNotMatch(pdfOpened, /[?&](v|session|edit)(=|&|$)/, 'file.export.pdf opens the print view of an old version');

    const print = exec(page, 'file.print');
    await page.waitFor('window.__saves === 2');
    assert.equal(await page.evaluate(askShown), false, 'file.print asks about unsaved changes');
    assert.equal(await page.evaluate('window.__opened.length'), 1, 'file.print goes on before the save');
    await release(page);
    await print;
    const printOpened = await page.evaluate('window.__opened.at(-1)');
    assert.match(printOpened, /print-pdf/, 'file.print does not open the print view');
    assert.match(printOpened, /[?&]theme=dark(&|$)/, 'file.print does not pass the mode');
    assert.doesNotMatch(printOpened, /[?&](v|session|edit)(=|&|$)/, 'file.print opens the print view of an old version');
    const pptx = exec(page, 'file.export.pptx');
    await page.waitFor('window.__saves === 3');
    assert.equal(await page.evaluate(`!!document.querySelector('dialog.beeson-edit-dialog.pptx[open]')`), false);
    await release(page);
    await page.waitFor(`!!document.querySelector('dialog.beeson-edit-dialog.pptx[open]')`);
    await page.evaluate(`document.querySelector('dialog.beeson-edit-dialog.pptx .row button[value="close"]').click(), true`);
    await pptx;
    const present = exec(page, 'file.present');
    await page.waitFor('window.__saves === 4');
    assert.equal(await page.evaluate(askShown), false, 'Present asks about unsaved changes');
    await release(page);
    await present;
    const src = await page.evaluate(`document.querySelector('.beeson-edit-show iframe')?.src ?? null`);
    assert.ok(src, 'the show is not played');
    assert.doesNotMatch(src, /[?&](v|session|edit)(=|&|$)/, 'the show plays an old version');
    await page.evaluate(`document.querySelector('.beeson-edit-show').remove(), true`);
    const s = await status(page);
    assert.ok((await page.evaluate(`${E}.render()`)).includes(' Go.'), 'the edit was undone');
    assert.equal(s.undo, true, 'the history was cleared');
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('10: Open, Open Recent, Save As, Revert to Saved, and Autosave are left out of the File menu in a session, and the keys of Open and Save As do nothing (#329)', async () => {
  const page = await editorPage(browser, { client: CLIENT, query: SESSION });
  try {
    await typeGo(page);
    for (const id of ['file.open', 'file.saveAs', 'file.revert', 'file.recent.none', 'file.autosave']) assert.equal(await enabled(page, id), false, `${id} is enabled in a session`);
    const items = await fileMenu(page);
    for (const id of ['file.open', 'file.saveAs', 'file.revert', 'file.autosave', 'file.recent.none']) assert.equal(items[id], undefined, `the File menu shows ${id} in a session`);
    assert.ok(!Object.values(items).some((i) => i.label.startsWith('Open Recent')), 'the File menu shows an item that cannot be used');
    await exec(page, 'file.open');
    assert.equal(await page.evaluate(askShown), false);
    await page.evaluate(`(window.__held = [], window.addEventListener('keydown', (ev) => { if (/^[os]$/i.test(ev.key)) setTimeout(() => window.__held.push(ev.defaultPrevented)); }, true), true)`);
    await press(page, 'Mod+o');
    await press(page, 'Mod+Shift+s');
    await page.waitFor('window.__held.length === 2');
    assert.deepEqual(await page.evaluate('window.__held'), [true, true], 'the keys of Open and Save As reach the browser in a session');
    await exec(page, 'help.keys');
    const listed = await page.evaluate(`[...document.querySelectorAll('dialog.beeson-edit-keys[open] .row > span')].map((s) => s.textContent)`);
    assert.ok(listed.includes('Save'), listed.join(', '));
    assert.deepEqual(listed.filter((label) => ['Open…', 'Save As…'].includes(label)), [], 'Keyboard Shortcuts lists a key that does nothing in a session');
    await press(page, 'Escape');
    assert.ok((await page.evaluate(`${E}.render()`)).includes(' Go.'));
    assert.equal((await status(page)).undo, true);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('after end(), the editor saves, keeps drafts, and asks about unsaved changes again', async () => {
  const page = await editorPage(browser, { client: CLIENT, query: SESSION, page: { drafts: true }, clear: true });
  try {
    await page.evaluate(HELD_SAVER);
    await page.evaluate(TIMERS);
    await typeGo(page);
    await page.evaluate('window.__timers.run(), true');
    assert.equal(await page.evaluate(draftText), null, 'a draft was kept in the session');
    await page.evaluate(`${E}.session.end(), true`);
    let s = await status(page);
    assert.equal(s.dirty, true, 'the deck does not count as changed after end()');
    for (const id of ['file.open', 'file.saveAs', 'file.revert', 'file.autosave']) assert.equal(await enabled(page, id), s.supported || id !== 'file.autosave', `${id} after end()`);
    const menu = await fileMenu(page);
    for (const id of ['file.open', 'file.saveAs', 'file.revert', 'file.autosave']) assert.ok(menu[id], `the File menu leaves out ${id} after end()`);
    await page.evaluate('window.__timers.run(), true');
    assert.ok((await page.evaluate(draftText))?.includes(' Go.'), 'a draft is not kept after end()');
    void exec(page, 'file.export.pdf');
    await page.waitFor(askShown);
    await page.evaluate(`document.querySelector('dialog.beeson-edit-dialog.ask [value="cancel"], dialog.beeson-edit-dialog.ask button:last-child').click(), true`);
    await page.waitFor(`!(${askShown})`);
    if (s.supported) {
      await page.evaluate(`window.showSaveFilePicker = async () => ({
        name: 'mode-saved.html',
        getFile: async () => ({ lastModified: 0, text: async () => window.__written ?? '' }),
        createWritable: async () => ({ write: async (t) => { window.__written = t; }, close: async () => {} }),
        isSameEntry: async () => false,
      })`);
      await page.evaluate(`${E}.save()`);
      s = await status(page);
      assert.equal(s.dirty, false, 'Save does not write the file after end()');
      assert.equal(await page.evaluate('window.__saves'), 0, 'Save after end() calls the saver of the session');
      assert.ok((await page.evaluate('window.__written ?? ""')).includes(' Go.'));
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('begin() is idempotent, and end() without begin() does nothing', async () => {
  const page = await editorPage(browser, { client: CLIENT, query: SESSION });
  try {
    await page.evaluate(`${E}.session.begin(), true`);
    assert.equal(await enabled(page, 'file.open'), false);
    await page.evaluate(`${E}.session.end(), true`);
    assert.equal(await enabled(page, 'file.open'), true, 'begin() twice needs two ends');
  } finally {
    await page.close();
  }
  const plain = await editorPage(browser);
  try {
    const before = await status(plain);
    await plain.evaluate(`${E}.session.end(), true`);
    assert.deepEqual(await status(plain), before);
    assert.equal(await enabled(plain, 'file.open'), true);
    await plain.evaluate(`(${E}.session.begin(), ${E}.session.begin(), true)`);
    assert.equal(await enabled(plain, 'file.open'), false);
    await plain.evaluate(`${E}.session.end(), true`);
    assert.equal(await enabled(plain, 'file.open'), true);
    assert.deepEqual(plain.errors, []);
  } finally {
    await plain.close();
  }
});

test('the message over the bottom edge shows why a command of a session failed, until the next edit', async () => {
  const page = await editorPage(browser, { client: CLIENT, query: SESSION });
  try {
    await page.evaluate(`(${E}.session.setStatus('Saved'), ${E}.session.onSave(() => ((window.__saves = (window.__saves ?? 0) + 1), Promise.reject(new Error('The session has ended')))), true)`);
    await typeGo(page);
    await press(page, 'Mod+Enter');
    await page.waitFor('window.__saves === 1');
    await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
    assert.match((await status(page)).message, /^Saved\. The session has ended(\.|$)/, 'the state line does not show the failure');
    assert.match(await page.evaluate(`document.querySelector('.beeson-edit-note:not([hidden]) span')?.textContent ?? ''`), /^The session has ended(\.|$)/);
    assert.doesNotMatch(await page.evaluate(`document.querySelector('.beeson-edit-titlebar .state').textContent`), /The session has ended/);
    await typeGo(page);
    await page.waitFor(`!${E}.status().message.includes('The session has ended')`, 5000);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});

test('Present and an export in a session give up with the reason when the edits are not sent in time', async () => {
  const page = await editorPage(browser, { client: CLIENT, query: SESSION });
  try {
    await page.evaluate(TIMERS);
    await page.evaluate(HELD_SAVER);
    await page.evaluate(NO_TABS);
    await page.evaluate(`(${E}.session.setStatus('Offline'), true)`);
    await typeGo(page);
    await press(page, 'Mod+Enter');
    await page.waitFor('window.__saves === 1');
    assert.equal(await page.evaluate(`!!document.querySelector('.beeson-edit-show')`), true, 'the show does not take the screen while the click still counts');
    await page.evaluate('window.__timers.run(), true');
    await page.waitFor(`!document.querySelector('.beeson-edit-show')`, 3000);
    assert.match((await status(page)).message, /^Offline\. Your last changes are not sent yet\. Try again once they are saved(\.|$)/);
    const pdf = exec(page, 'file.export.pdf');
    await page.waitFor('window.__saves === 2');
    await page.evaluate('window.__timers.run(), true');
    await assert.rejects(pdf, /not sent yet/);
    assert.equal(await page.evaluate('window.__opened.length'), 0, 'the print view is opened without the edits');
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});
