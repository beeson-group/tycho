import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver } from '../scripts/webdriver.mjs';
import { editorPage, frames, press, render, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-rare-joins.html';
const SOURCE = readFileSync(DECK, 'utf8');
const CODES = { Backspace: '\ue003', Delete: '\ue017' };
const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
const SKIP = { chrome: false, firefox: !geckodriver && 'geckodriver is not installed' };

const JOINS = [
  ['a selection from a formula to the text of an item', '#j0', "[at('p'), 2]", "[at('li:last-child').firstChild, 0]", 'Backspace', String.raw`<p>Low \(f\)|Next \(b\)</p>`],
  ['a selection from a formula to the first item of a list', '#j1', "[at('p'), 2]", "[at('li').firstChild, 0]", 'Backspace', String.raw`<p>Low \(f\)|Next \(b\)</p><ul><li>More</li></ul>`],
  ['a selection from a formula over an empty line to the middle of a word', '#j2', "[at('p'), 2]", "[at('p:last-child').firstChild, 1]", 'Backspace', String.raw`<p>One \(a\)|ext</p>`],
  ['a selection over a paragraph with a formula', '#j3', "[at('p'), 2]", "[at('p:last-child').firstChild, 1]", 'Backspace', String.raw`<p>One \(a\)|ext \(b\) z</p>`],
  ['a selection from the space behind a formula', '#j4', "[at('p'), 2]", "[at('p:last-child').firstChild, 0]", 'Backspace', String.raw`<p>Low \(f\)|Next</p>`],
  ['a selection between two items with paragraphs', '#j5', "[at('p'), 2]", "[at('li:last-child p').firstChild, 0]", 'Backspace', String.raw`<ul><li><p>Low \(f\)|Next</p></li></ul>`],
  ['a selection from a paragraph of one space to a heading', '#j6', "[at('p').firstChild, 0]", "[at('h3').firstChild, 0]", 'Backspace', String.raw`<h3>|Next \(b\)</h3>`],
  ['a selection from a formula to loose text', '#j7', "[at('p'), 2]", '[quote.childNodes[1], 1]', 'Backspace', String.raw`<p>Low \(f\)|ail \(g\)</p>`],
  ['a selection from loose text to loose text', '#j8', '[quote, 2]', '[quote.childNodes[3], 1]', 'Backspace', String.raw`Loose \(a\)|ail \(g\)`],
  ['a selection of a whole bold formula', '#j9', "[at('strong'), 0]", "[at('li:last-child').firstChild, 1]", 'Backspace', String.raw`<ul><li>One |ext \(b\)</li></ul>`],
  ['the end of an item before a formula', '#j10', "[at('li'), 2]", null, 'Delete', String.raw`<ul><li>low \(A\)|\(B\) z</li></ul>`],
  ['a line break at the end of an item', '#j11', "[at('li'), 2]", null, 'Delete', String.raw`<ul><li>low \(A\)|\(B\) z</li></ul>`],
  ['a line break before a nested list', '#j12', "[at('li'), 2]", null, 'Delete', String.raw`<ul><li>low \(A\)|\(B\) x<ul><li>y</li></ul></li></ul>`],
  ['the end of code before a paragraph', '#j13', "[at('pre').firstChild, 4]", null, 'Delete', String.raw`<pre>code|Angle \(e\)</pre>`],
  ['an empty code block behind loose text', '#j14', "[at('pre'), 0]", null, 'Backspace', String.raw`Loose \(c\)|`],
  ['the start of code behind loose text', '#j15', "[at('pre').firstChild, 0]", null, 'Backspace', String.raw`Loose \(c\)|code`],
  ['the start of code of two lines', '#j16', "[at('pre').firstChild, 0]", null, 'Backspace', String.raw`<p>Low \(c\)|one</p><pre>two</pre>`],
];

const joined = (quote, content) => {
  const start = SOURCE.indexOf(`<blockquote id="${quote.slice(1)}">`) + `<blockquote id="${quote.slice(1)}">`.length;
  return SOURCE.slice(0, start) + content + SOURCE.slice(SOURCE.indexOf('</blockquote>', start));
};

for (const name of Object.keys(SKIP)) {
  describe(`in ${name}`, { skip: SKIP[name], concurrency: false }, () => {
    let browser;
    before(async () => {
      browser = await (name === 'chrome' ? launch() : launchDriver(name));
    });
    after(() => browser?.close());

    async function open(t) {
      const page = await editorPage(browser, { deck: DECK, text: SOURCE, query: 'edit&still&edit-platform=other', page: { width: 1600, height: 1000 } });
      t.after(async () => {
        if (name === 'chrome') return page.close().catch(() => {});
        await page.goto(deckUrl(DECK, 'still'));
        await page.evaluate('(localStorage.clear(), true)');
      });
      return page;
    }

    async function key(page, k) {
      if (name === 'chrome') await (k in CODES ? press(page, k) : typeKeys(page, k));
      else {
        const value = CODES[k] ?? k;
        await browser.session('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }] });
      }
      await frames(page);
    }

    async function select(page, quote, start, end) {
      await page.evaluate(`(() => {
        const quote = document.querySelector('.reveal ${quote}');
        const at = (selector) => quote.querySelector(selector);
        quote.closest('[contenteditable="true"]').focus({ preventScroll: true });
        getSelection().setBaseAndExtent(...${start}, ...${end ?? start});
        return true;
      })()`);
      await frames(page);
    }

    async function restored(page) {
      while ((await page.evaluate('window.BeesonEditor.status()')).undo) await undo(page);
      assert.equal(await render(page), SOURCE);
    }

    for (const [what, quote, start, end, press, want] of JOINS) {
      test(`${press} at ${what} keeps the formulas in their order, and an undo restores the deck`, { timeout: 60_000 }, async (t) => {
        const page = await open(t);
        await select(page, quote, start, end);
        await key(page, press);
        assert.equal(await render(page), joined(quote, want.replace('|', '')));
        await key(page, 'w');
        assert.equal(await render(page), joined(quote, want.replace('|', 'w')), 'the letter typed after the join');
        await restored(page);
        if (!end) return;
        await select(page, quote, start, end);
        await key(page, 'w');
        assert.equal(await render(page), joined(quote, want.replace('|', 'w')), 'a letter typed over the selection');
        await restored(page);
      });
    }

    for (const [what, quote, start, want] of [
      ['a line break and a formula', '#line', "[at('p'), 2]", String.raw`<p>low<br>|\(B\) next</p>`],
      ['a formula and a nested list', '#nested', "[at('li'), 1]", String.raw`<ul><li>\(g\)|<ul><li>Sub</li></ul></li></ul>`],
    ]) {
      test(`a letter typed between ${what} is saved there`, { timeout: 60_000 }, async (t) => {
        const page = await open(t);
        await select(page, quote, start);
        await key(page, 'w');
        assert.equal(await render(page), joined(quote, want.replace('|', 'w')));
        await restored(page);
      });

      test(`a letter composed between ${what} is saved there`, { timeout: 60_000, skip: name !== 'chrome' && 'a composition is sent in Chrome only' }, async (t) => {
        const page = await open(t);
        await select(page, quote, start);
        await page.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
        await page.send('Input.insertText', { text: 'é' });
        await frames(page);
        assert.equal(await render(page), joined(quote, want.replace('|', 'é')));
        await key(page, 'w');
        assert.equal(await render(page), joined(quote, want.replace('|', 'éw')));
        await restored(page);
      });
    }
  });
}
