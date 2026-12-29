import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, serve } from '../scripts/webdriver.mjs';
import { editorPage, frames, press, render, state, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-formula-join.html';
const SOURCE = readFileSync(DECK, 'utf8');
const NOTES = 'aside.notes p';
const QUOTE = 'blockquote p';

const CODES = { Backspace: '\ue003', Shift: '\ue008', ArrowLeft: '\ue012', Delete: '\ue017' };
const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
const SKIP = {
  chrome: false,
  firefox: !geckodriver && 'geckodriver is not installed',
  safari: (process.platform !== 'darwin' || !existsSync('/usr/bin/safaridriver')) && 'Safari runs on macOS only',
};

function sendKeys(browser, names) {
  const values = names.split('+').map((key) => CODES[key] ?? key);
  const actions = [...values.map((value) => ({ type: 'keyDown', value })), ...values.toReversed().map((value) => ({ type: 'keyUp', value }))];
  return browser.session('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions }] });
}

async function caret(page, selector, k, end = false) {
  await page.evaluate(`(() => {
    const p = document.querySelectorAll('.reveal section.present ${selector}')[${k}];
    p.closest('[contenteditable="true"]').focus({ preventScroll: true });
    getSelection().selectAllChildren(p);
    getSelection().${end ? 'collapseToEnd' : 'collapseToStart'}();
    if (${end === 'formula'}) getSelection().collapse(p, [...p.childNodes].findIndex((n) => n.matches?.('mjx-container')) + 1);
    return true;
  })()`);
  await frames(page);
}

const tex = (html) => html.match(/\\\(.*?\\\)|\\\[.*?\\\]/gs);

const JOINS = [
  ['Backspace at the start of a paragraph of the notes', NOTES, 1, false, ['Backspace'], ['</p><p>Angle', 'Angle']],
  ['Backspace at the start of a paragraph behind one that ends with a formula', NOTES, 3, false, ['Backspace'], ['</p><p>End', 'End']],
  ['Backspace twice at the start of a paragraph that starts with a formula', NOTES, 5, false, ['Backspace', 'Backspace'], [String.raw`h</p><p>\(r\)`, String.raw`\(r\)`]],
  ['Backspace in an empty paragraph', QUOTE, 3, false, ['Backspace'], ['<p><br></p>', '']],
  ['Backspace at the start of a paragraph behind a line break', NOTES, 7, false, ['Backspace'], ['<br> </p><p>Next', 'Next']],
  ['Delete at the end of a paragraph of the notes', NOTES, 0, true, ['Delete'], ['</p><p>Angle', 'Angle']],
  ['Backspace at the start of a paragraph of a quote', QUOTE, 1, false, ['Backspace'], ['</p>\n    <p>Mass', 'Mass']],
  ['Delete at the end of a paragraph of a quote', QUOTE, 0, true, ['Delete'], ['</p>\n    <p>Mass', 'Mass']],
  ['Backspace of a selection over two paragraphs', NOTES, 1, false, ['Shift+ArrowLeft', 'Backspace']],
  ['a letter typed over a selection of two paragraphs', NOTES, 1, false, ['Shift+ArrowLeft', 'w']],
];

const NEIGHBORS = [
  ['a heading', '#heading', 'h3', 'Head</h3>\n    <p>Angle', 'Head|Angle', String.raw`\(a\) grows</p>`, String.raw`\(a\) grows</h3>`],
  ['loose text', '#loose', null, 'Loose text\n    <p>Angle', 'Loose text|Angle', String.raw`\(b\) grows</p>`, String.raw`\(b\) grows`],
  ['a formula in loose text', '#loose-formula', null, String.raw`Loose \(c\)<p>Angle</p>`, String.raw`Loose \(c\)|Angle`],
  ['an image', '#image', null, 'alt=""><p>Angle', 'alt="">|Angle', String.raw`\(d\) grows</p>`, String.raw`\(d\) grows`],
  ['the last item of a list', '#list', 'li li', 'Two</li></ul></li></ul><p>Angle', 'Two|Angle', String.raw`\(e\) grows</p>`, String.raw`\(e\) grows</li></ul></li></ul>`],
];
const EDGES = [
  ...NEIGHBORS.map(([what, quote, , from, to, ...rest]) => [`Backspace at the start of a paragraph behind ${what}`, `${quote} p`, false, 'Backspace', from, to, ...rest]),
  ...NEIGHBORS.filter(([, , end]) => end).map(([what, quote, end, from, to, ...rest]) => [`Delete at the end of ${what} before a paragraph`, `${quote} ${end}`, true, 'Delete', from, to, ...rest]),
  ['Delete between the last formula of a paragraph and a line break', '#break p', 'formula', 'Delete', String.raw`\(f\)<br></p><p>Next`, String.raw`\(f\)|Next`],
];

const once = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `${from} is once in the deck`);
  return text.replace(from, () => to);
};

for (const name of Object.keys(SKIP)) {
  describe(`in ${name}`, { skip: SKIP[name], concurrency: false }, () => {
    let browser;
    let site;
    before(async () => {
      browser = await (name === 'chrome' ? launch() : launchDriver(name));
      site = name === 'safari' ? await serve('.') : null;
    });
    after(async () => {
      await browser?.close();
      site?.close();
    });
    const type = (page, letter) => (name === 'chrome' ? typeKeys(page, letter) : sendKeys(browser, letter));

    async function open(t, path) {
      const deck = site ? `${site.origin}/${path}` : path;
      const page = await editorPage(browser, { deck, text: readFileSync(path, 'utf8'), query: 'edit&still&edit-platform=other', page: { width: 1600, height: 1000 } });
      t.after(async () => {
        if (name === 'chrome') return page.close().catch(() => {});
        await page.goto(deckUrl(deck, 'still'));
        await page.evaluate('(localStorage.clear(), true)');
      });
      return page;
    }

    for (const [what, selector, k, end, keys, change] of JOINS) {
      test(`${what} keeps the formulas, and an undo restores the paragraphs`, { timeout: 60_000 }, async (t) => {
        const page = await open(t, DECK);
        if (!(await state(page, 'view.notes')).checked) await page.evaluate(`Promise.resolve(window.BeesonEditor.exec('view.notes')).then(() => true)`);
        await caret(page, selector, k, end);
        for (const key of keys) await (name === 'chrome' ? press(page, key) : sendKeys(browser, key));
        await frames(page);
        const joined = await render(page);
        assert.equal(joined.split('<p>').length, SOURCE.split('<p>').length - 1, `the paragraphs are not joined: ${joined}`);
        assert.deepEqual(tex(joined), tex(SOURCE));
        assert.ok(!joined.includes('mjx-'), joined);
        if (change) assert.equal(joined, SOURCE.replace(...change));
        while ((await page.evaluate('window.BeesonEditor.status()')).undo) await undo(page);
        assert.equal(await render(page), SOURCE);
      });
    }

    for (const [what, selector, end, key, from, to, tail = '', newTail = ''] of EDGES) {
      test(`${what} joins the two and keeps the formula, and an undo restores the deck`, { timeout: 60_000 }, async (t) => {
        const page = await open(t, DECK);
        const joined = (letter) => {
          const text = once(SOURCE, from, to.replace('|', letter));
          return tail ? once(text, tail, newTail) : text;
        };
        await caret(page, selector, 0, end);
        await (name === 'chrome' ? press(page, key) : sendKeys(browser, key));
        await frames(page);
        assert.equal(await render(page), joined(''));
        await type(page, 'w');
        await frames(page);
        assert.equal(await render(page), joined('w'), 'the letter typed after the join');
        while ((await page.evaluate('window.BeesonEditor.status()')).undo) await undo(page);
        assert.equal(await render(page), SOURCE);
      });
    }

    test('a letter typed between a formula and a nested list is behind the formula', { timeout: 60_000 }, async (t) => {
      const page = await open(t, DECK);
      await caret(page, '#nested li', 0, 'formula');
      await type(page, 'w');
      await frames(page);
      assert.equal(await render(page), once(SOURCE, String.raw`\(g\)`, String.raw`\(g\)w`));
      while ((await page.evaluate('window.BeesonEditor.status()')).undo) await undo(page);
      assert.equal(await render(page), SOURCE);
    });

    test('an mjx-container of the file is saved as it is written', { timeout: 60_000 }, async (t) => {
      const page = await open(t, 'test/pages/editor-written-container.html');
      assert.equal(await render(page), page.source);
      await caret(page, 'p', 0);
      await type(page, 'w');
      await frames(page);
      assert.equal(await render(page), page.source.replace('Mass', 'wMass'));
    });
  });
}
