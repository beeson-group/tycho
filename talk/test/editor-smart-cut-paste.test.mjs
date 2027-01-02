import assert from 'node:assert/strict';
import { readFileSync,  } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { click, frames, press, render, saveAndReopen, state } from './helpers/editor.mjs';

describe('a word pasted with the spaces of PowerPoint', () => {
  const DECK = 'test-deck.html';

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
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  let saves = 0;

  async function load(t, platform, deck, n) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const textElementOf = (selector, needle) => `[...document.querySelectorAll(${js(selector)})].find((el) => el.getBoundingClientRect().width && el.textContent.includes(${js(needle)}))`;

  async function caretAt(page, selector, at) {
    const needle = at.replace('|', '');
    const k = at.indexOf('|');
    const point = await page.evaluate(`(() => { const r = ${textElementOf(selector, needle)}.getBoundingClientRect(); return { x: r.left + 4, y: r.top + r.height / 2 }; })()`);
    await click(page, point);
    await frames(page);
    await page.evaluate(`(() => {
    const el = ${textElementOf(selector, needle)};
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(${js(needle)});
      if (i < 0) continue;
      el.closest('[contenteditable="true"]')?.focus();
      getSelection().collapse(n, i + ${k});
      return;
    }
    throw new Error('the text ${needle} is not in the block');
  })()`);
  }

  async function paste(page, text) {
    await page.send('Page.bringToFront');
    await page.send('Browser.grantPermissions', { origin: server.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await page.evaluate(`navigator.clipboard.writeText(${js(text)}).then(() => { window.__left = null; window.addEventListener('beforeinput', (ev) => { if (ev.inputType === 'insertFromPaste') window.__left = !ev.defaultPrevented; }); return true; })`);
    await press(page, 'F20', { command: 'paste' });
    await page.waitFor('window.__left !== null');
    assert.equal(await page.evaluate('window.__left'), false, 'the editor left the paste to the browser');
    await frames(page);
  }

  async function roundTrip(page, probe, save = true) {
    const edited = await render(page);
    const line = edited.split('\n').find((l) => l.includes(probe)) ?? '';
    assert.equal((await state(page, 'edit.undo')).label, probe === 'attention' ? 'Undo Paste' : 'Undo Typing', 'the paste is not one entry');
    await undo(page);
    assert.equal(await render(page), page.source, 'the undo does not give the file back byte for byte');
    await redo(page);
    assert.equal(await render(page), edited, 'the redo does not write the paste again');
    if (save) assert.equal((await saveAndReopen(page, `r24-1-${++saves}.html`)).text, edited);
    else await undo(page);
    assert.deepEqual(page.errors, []);
    return line;
  }

  const P = '.reveal section.present > p';
  const CODE = '.reveal section.present pre code';

  const CASES = [
    ['a word behind a full stop and before a space', 2, P, 'steps.| Direct', 'break ', 'then break it up into steps. break Direct'],
    ['a word at the end of the text', 2, P, 'attention.|', 'break ', 'the viewer\'s attention. break</p>'],
    ['a word behind a letter and before a full stop', 2, P, 'steps|.', 'break ', 'into steps break. Direct'],
    ['a word at the start of the text', 2, P, '|Design the', 'break ', '<p>break Design the complete'],
    ['a word without a space after it', 2, P, 'steps.| Direct', 'break', 'into steps.break Direct'],
    ['several words with a space after them', 2, P, 'steps.| Direct', 'break it ', 'into steps.break it  Direct'],
    ['a part of a word pasted into a word', 2, P, 'Des|ign the', 'ak ', '<p>Desak ign the'],
    ['a part of a word without a space pasted into a word', 2, P, 'Des|ign the', 'ak', '<p>Desakign the'],
    ['a word pasted into code', 5, CODE, 'def| halo', 'break ', 'defbreak  halo_family'],
  ];

  test('a paste of a word sets the spaces around it', async (t) => {
    const page = await load(t, 'other', DECK, 2);
    for (const [i, [name, n, selector, at, clip, expected]] of CASES.entries()) {
      await t.test(`a paste of ${js(clip)} as ${name} gives ${js(expected)}`, async () => {
        await page.evaluate(`Reveal.slide(${n})`);
        await frames(page);
        await caretAt(page, selector, at);
        await paste(page, clip);
        const line = await roundTrip(page, selector === CODE ? 'halo_family' : 'attention', i === CASES.length - 1);
        assert.ok(line.includes(expected), `the paste saved ${js(line.trim())}`);
      });
    }
  });


});

