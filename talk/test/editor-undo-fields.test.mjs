import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { center, click, clickText, press, render, state, type } from './helpers/editor.mjs';

describe('Edit > Undo with a typed value', () => {
  const DECK = 'test-deck.html';
  const PLATFORMS = ['mac', 'other'];
  const FIGURES = 4;
  const SLIDE = '.reveal .slides > section.present';
  const IMG = `${SLIDE} figure.figure-box img.for-dark`;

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
  const wait = (page) => page.evaluate('new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true)))))');
  const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg !== undefined ? `, ${js(arg)}` : ''})).then(() => true)`);
  const labels = async (page) => [(await state(page, 'edit.undo')).label, (await state(page, 'edit.redo')).label];
  const focused = (page) => page.evaluate(`(() => { const a = document.activeElement; return a ? a.localName + (a.id ? '#' + a.id : '') : null; })()`);
  const fieldValue = (page, id) => page.evaluate(`document.querySelector('#beeson-edit-num-${id}')?.value ?? null`);
  const rect = (page, expr) => page.evaluate(`(() => { const el = ${expr}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const findItem = `(l) => [...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.getClientRects().length && (i.querySelector('.label')?.firstChild?.textContent ?? '') === l)`;

  async function load(t, platform, { deck = DECK, slide = FIGURES } = {}) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.goto(`${server.origin}/theme/beeson.css`);
    await page.evaluate('localStorage.clear()');
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${slide})`);
    await wait(page);
    return page;
  }

  async function choose(page, bar, label) {
    await click(page, await rect(page, `[...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent.trim() === ${js(bar)})`));
    await wait(page);
    const at = await rect(page, `(${findItem})(${js(label)})`);
    assert.ok(at, `the ${bar} menu does not have ${label}`);
    await clickText(page, at);
    await wait(page);
  }

  async function moved(t, platform) {
    const page = await load(t, platform);
    await clickText(page, await center(page, IMG));
    await press(page, 'ArrowRight');
    await wait(page);
    const text = await render(page);
    assert.notEqual(text, page.source, 'the right arrow key did not move the figure');
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await wait(page);
    await exec(page, 'arrange.sizeAndPosition');
    await wait(page);
    return { page, text };
  }

  async function typeInto(page, id, value) {
    const sel = `#beeson-edit-num-${id}`;
    await clickText(page, await center(page, sel));
    await page.evaluate(`document.querySelector(${js(sel)}).select()`);
    await type(page, value);
    await wait(page);
  }

  const FIELDS = [['x', '300', 'Position'], ['width', '400', 'Size']];

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`Edit > Undo with a value typed into x and width enters the value and undoes it, and keeps the Move (${platform})`, async (t) => {
      const { page, text } = await moved(t, platform);
      for (const [id, value, entry] of FIELDS) {
        if ((await render(page)) !== text) await choose(page, 'Edit', 'Redo Move');
        assert.equal(await render(page), text);
        const shown = await fieldValue(page, id);
        await typeInto(page, id, value);
        await choose(page, 'Edit', 'Undo Move');
        assert.equal(await render(page), text, 'the file after Edit > Undo is not the moved one');
        assert.deepEqual(await labels(page), ['Undo Move', `Redo ${entry}`]);
        assert.equal(await focused(page), `input#beeson-edit-num-${id}`, 'the focus left the field');
        assert.equal(await fieldValue(page, id), shown, 'the field does not show the value of the moved figure');
        await press(page, 'Tab');
        await wait(page);
        assert.equal(await render(page), text, 'Tab wrote the typed value after the undo');
        assert.deepEqual(await labels(page), ['Undo Move', `Redo ${entry}`], 'Tab took the redo away');
        await choose(page, 'Edit', `Redo ${entry}`);
        assert.notEqual(await render(page), text, 'Edit > Redo did not give the typed value back');
        await choose(page, 'Edit', `Undo ${entry}`);
        await choose(page, 'Edit', 'Undo Move');
        assert.equal(await render(page), page.source);
      }
      assert.deepEqual(page.errors, []);
    });

  }
});

