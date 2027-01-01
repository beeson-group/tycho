import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, serve } from '../scripts/webdriver.mjs';
import { editorPage, frames, press, render, state, type, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-raised-number.html';
const SOURCE = readFileSync(DECK, 'utf8');
const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
const SKIP = {
  chrome: false,
  firefox: !geckodriver && 'geckodriver is not installed',
  safari: (process.platform !== 'darwin' || !existsSync('/usr/bin/safaridriver')) && 'Safari runs on macOS only',
};
const CODES = { Backspace: '\ue003', Enter: '\ue007' };
const DESKTOP = { width: 1600, height: 1000 };
const PHONE = { width: 390, height: 844, mobile: true };

const texts = { word: 'Orion', middle: 'Mass in kg', code: 'Run <code>cost</code> now', old: 'Deep Space 1<sup>1</sup>', text: 'The 19<sup>th</sup>', sub: 'Water is H<sub>2</sub>', list: 'It costs $5', nested: 'About 10', notes: 'Say Orion' };
const deckWith = (edited) => Object.entries(edited).reduce((deck, [id, content]) => {
  const at = deck.indexOf('>', deck.indexOf(`id="${id}"`)) + 1;
  assert.ok(deck.startsWith(texts[id], at), `the text ${id} is not in the deck`);
  return deck.slice(0, at) + content + deck.slice(at + texts[id].length);
}, SOURCE);
const SUPS = `[...document.querySelectorAll('.reveal section.present sup')].filter((s) => !s.closest('mjx-container')).length`;
const caretInSup = '!!(getSelection().focusNode.parentElement.closest("sup") ?? getSelection().focusNode.closest?.("sup"))';

async function opened(t, browser, { name = 'chrome', site = null, size = DESKTOP } = {}) {
  const deck = site ? `${site.origin}/${DECK}` : DECK;
  const page = await editorPage(browser, { deck, text: SOURCE, query: 'edit&still&edit-platform=other', page: size });
  t.after(async () => {
    if (name === 'chrome') return page.close().catch(() => {});
    await page.goto(deckUrl(deck, 'still'));
    await page.evaluate('(localStorage.clear(), true)');
  });
  const send = (values) => browser.session('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions: values.flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]) }] });
  const edited = {};
  return {
    page,
    keys: (text) => (name === 'chrome' ? typeKeys(page, text) : send([...text])),
    press: (key) => (name === 'chrome' ? press(page, key) : send([CODES[key]])),
    async caret(id, offset = null, selector = '') {
      await page.evaluate(`(() => {
        const el = document.querySelector('.reveal section.present #${id}${selector}');
        el.closest('[contenteditable="true"]').focus({ preventScroll: true });
        const node = [...el.childNodes].findLast((n) => n.textContent.trim() && !n.matches?.('ul'));
        const text = node instanceof Text ? node : node.firstChild;
        getSelection().collapse(text, ${offset ?? 'text.data.trimEnd().length'});
        return true;
      })()`);
      await frames(page);
    },
    async reads(id, content, what) {
      edited[id] = content;
      const want = deckWith(edited);
      await page.waitFor(`window.BeesonEditor.render() === ${JSON.stringify(want)}`, 5000).catch(() => {});
      assert.equal(await render(page), want, what ?? `the text ${id}`);
    },
  };
}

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
    const open = (t) => opened(t, browser, { name, site });

    test('the digits typed after ^ are one raised number, and the first character that is not a digit is normal text', async (t) => {
      const { page, keys, caret, reads } = await open(t);
      await caret('word');
      await keys('^');
      await reads('word', 'Orion^', '^ alone stays');
      await keys('1');
      await reads('word', 'Orion<sup>1</sup>', '^ leaves at the first digit');
      await keys('2');
      await reads('word', 'Orion<sup>12</sup>', 'the next digit is in the same sup');
      await keys(' ');
      await frames(page);
      assert.equal(await page.evaluate(caretInSup), false, 'the caret is in the sup after a space');
      await keys('flies 3');
      await reads('word', 'Orion<sup>12</sup> flies 3');
      assert.equal(await page.evaluate(`document.querySelector('.reveal section.present #word sup').nextSibling.data`), ' flies 3', 'the space after the number is not a plain space');
      assert.deepEqual(page.errors, []);
    });

    test('a letter, a sign, and a quote typed directly after a raised number are outside of it, and the quote is curly', async (t) => {
      const { page, keys, caret, reads } = await open(t);
      await caret('word');
      await keys('^2a');
      await reads('word', 'Orion<sup>2</sup>a');
      assert.equal(await page.evaluate(caretInSup), false);
      await keys(' x^3, "y^4"');
      await reads('word', 'Orion<sup>2</sup>a x<sup>3</sup>, “y<sup>4</sup>”');
      await keys('^5^6');
      await reads('word', 'Orion<sup>2</sup>a x<sup>3</sup>, “y<sup>4</sup>”<sup>5</sup><sup>6</sup>');
    });

    test('a number raised in the middle of a text leaves the text after it as it is', async (t) => {
      const { keys, caret, reads } = await open(t);
      await caret('middle', 4);
      await keys('^12');
      await reads('middle', 'Mass<sup>12</sup> in kg');
      await keys(',');
      await reads('middle', 'Mass<sup>12</sup>, in kg');
      await caret('middle', 2);
      await keys('^3x');
      await reads('middle', 'Mass<sup>12</sup>, <sup>3</sup>xin kg');
    });

    test('^ before a letter, a space, and nothing stays as typed', async (t) => {
      const { keys, caret, reads } = await open(t);
      await caret('word');
      await keys('^a1 ^ 2 ^-3 ^');
      await reads('word', 'Orion^a1 ^ 2 ^-3 ^');
    });

    test('one undo gives back ^ and the digit, which then stay as typed', async (t) => {
      const { page, keys, caret, reads } = await open(t);
      await caret('word');
      await keys('^1');
      await reads('word', 'Orion<sup>1</sup>');
      await undo(page);
      await reads('word', 'Orion^1');
      await page.evaluate('window.BeesonEditor.redo()');
      await reads('word', 'Orion<sup>1</sup>');
      await undo(page);
      await keys('2 x');
      await reads('word', 'Orion^12 x');
      await caret('middle');
      await keys('^1 to');
      await reads('middle', 'Mass in kg<sup>1</sup> to');
      await undo(page);
      await reads('middle', 'Mass in kg<sup>1</sup>');
      await undo(page);
      await reads('middle', 'Mass in kg^1');
    });

    test('Backspace after a raised number removes its last digit, and the typing after its only digit is normal text', async (t) => {
      const { page, keys, press, caret, reads } = await open(t);
      await caret('word');
      await keys('^12');
      await press('Backspace');
      await reads('word', 'Orion<sup>1</sup>');
      await keys('3');
      await reads('word', 'Orion<sup>13</sup>');
      await press('Backspace');
      await press('Backspace');
      await reads('word', 'Orion');
      assert.equal(await page.evaluate(SUPS), 2, 'an empty sup is left');
      await keys('a');
      await reads('word', 'Oriona');
    });

    test('a number that the deck has is extended by a digit and left by a letter, and a raised word is edited as before', async (t) => {
      const { keys, press, caret, reads } = await open(t);
      await caret('old');
      await keys('2 probe');
      await reads('old', 'Deep Space 1<sup>12</sup> probe');
      await caret('sub');
      await keys('O');
      await reads('sub', 'Water is H<sub>2</sub>O');
      await caret('text');
      await press('Backspace');
      await keys('x^2');
      await reads('text', 'The 19<sup>tx^2</sup>');
    });

    test('a digit after ^ is not raised in a formula, also in one that starts with a digit, and the formula is typeset', async (t) => {
      const { page, keys, caret, reads } = await open(t);
      await caret('word');
      await keys(' $10^3$');
      await reads('word', String.raw`Orion \(10^3\)`);
      await keys(' of $5 and $2^{10}$');
      await reads('word', String.raw`Orion \(10^3\) of $5 and \(2^{10}\)`);
      assert.equal(await page.evaluate(SUPS), 2);
      await caret('middle');
      await keys(String.raw` \(x^2\) m^2`);
      await reads('middle', String.raw`Mass in kg \(x^2\) m<sup>2</sup>`);
      assert.deepEqual(page.errors, []);
    });
  });
}

describe('in Chrome alone', () => {
  let browser;
  before(async () => {
    browser = await launch();
  });
  after(() => browser?.close());

  test('a digit is not raised while a dollar sign before it in the same text is open', async (t) => {
    const { keys, caret, reads } = await opened(t, browser);
    await caret('word');
    await keys(' $5 m^2');
    await reads('word', 'Orion $5 m^2');
    await caret('list');
    await keys(' m^3');
    await reads('list', 'It costs $5 m^3');
    await caret('nested');
    await keys(' m^3');
    await reads('nested', 'About 10 m<sup>3</sup>');
  });

  test('a digit is raised after a dollar sign that a space closes, and stays as typed after $5$ before a comma', async (t) => {
    const { keys, caret, reads } = await opened(t, browser);
    await caret('word');
    await keys(' $5 and $10$ for m^2');
    await reads('word', 'Orion $5 and $10$ for m<sup>2</sup>');
    await caret('middle');
    await keys(' $5$, m^2');
    await reads('middle', 'Mass in kg $5$, m^2');
  });

  test('a digit after ^ is not raised in code and in the notes, and is raised with TeX Formulas off', async (t) => {
    const { page, keys, caret, reads } = await opened(t, browser);
    await page.evaluate(`Promise.resolve(window.BeesonEditor.exec('text.smart.tex')).then(() => true)`);
    try {
      await caret('word');
      await keys('^1');
      await reads('word', 'Orion<sup>1</sup>');
      await caret('code', 4, ' code');
      await keys('^1');
      await reads('code', 'Run <code>cost^1</code> now');
      await page.evaluate(`Promise.resolve(window.BeesonEditor.exec('view.notes')).then(() => true)`);
      await caret('notes');
      await keys('^1');
      await reads('notes', 'Say Orion^1');
    } finally {
      await page.evaluate('(localStorage.clear(), true)');
    }
  });

  test('Bold switched on after a raised number is the format of the next words, which are normal text', async (t) => {
    const { page, keys, caret, reads } = await opened(t, browser);
    await caret('word');
    await keys('^2');
    await press(page, 'Ctrl+B');
    assert.equal((await state(page, 'text.bold')).checked, true);
    await keys('ab');
    await reads('word', 'Orion<sup>2</sup><strong>ab</strong>');
  });

  test('Enter after a raised number starts a paragraph of normal text', async (t) => {
    const { page, keys, caret } = await opened(t, browser);
    await caret('word');
    await keys('^2');
    await press(page, 'Enter');
    await page.waitFor(`document.querySelectorAll('.reveal section.present > p').length === 7`);
    await keys('ab');
    await page.waitFor(`/Orion<sup>2<\\/sup><\\/p>\\n  <p[^>]*>ab<\\/p>/.test(window.BeesonEditor.render())`);
  });

  test('the number of a new text box is raised from its first character', async (t) => {
    const { page, keys } = await opened(t, browser);
    await page.evaluate(`Promise.resolve(window.BeesonEditor.exec('insert.text')).then(() => true)`);
    await page.waitFor(`document.activeElement?.matches('.beeson-pending')`);
    await keys('^');
    await page.waitFor(`document.activeElement?.textContent === '^' && !document.activeElement.matches('.beeson-pending')`);
    await keys('1');
    await page.waitFor(`document.activeElement?.innerHTML === '<sup>1</sup>'`);
    await keys('2 NASA');
    await page.waitFor(`/>\\s*<sup>12<\\/sup> NASA\\s*</.test(window.BeesonEditor.render())`);
  });

  for (const [screen, size] of [['a phone of 390 px', PHONE], ['a desktop', DESKTOP]]) {
    const compose = async (page, ...steps) => {
      for (const text of steps) await page.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await type(page, steps.at(-1));
      await frames(page);
    };

    test(`characters inserted by a screen keyboard are raised as typed ones on ${screen}`, async (t) => {
      const { page, caret, reads } = await opened(t, browser, { size });
      await caret('word');
      for (const c of '^12') await type(page, c);
      await reads('word', 'Orion<sup>12</sup>');
      for (const c of ' km ^3.') await type(page, c);
      await reads('word', 'Orion<sup>12</sup> km <sup>3</sup>.');
    });

    test(`digits and words that a screen keyboard composes are raised and left once they are set on ${screen}`, async (t) => {
      const { page, caret, reads } = await opened(t, browser, { size });
      await caret('word');
      await type(page, '^');
      await compose(page, '1', '12');
      await reads('word', 'Orion<sup>12</sup>');
      await compose(page, '3');
      await reads('word', 'Orion<sup>123</sup>');
      await compose(page, 'a', 'an', 'and');
      await reads('word', 'Orion<sup>123</sup>and');
      assert.equal(await page.evaluate(caretInSup), false);
      await type(page, ' ');
      await compose(page, '4', '4t', '4th');
      await reads('word', 'Orion<sup>123</sup>and 4th');
      await caret('middle', 4);
      for (const c of '^5 ') await type(page, c);
      await compose(page, 'a', 'and');
      await reads('middle', 'Mass<sup>5</sup> and in kg');
      assert.equal(await page.evaluate(`document.querySelector('.reveal section.present #middle sup').nextSibling.data`), ' and in kg', 'the space after the number is not a plain space');
      assert.deepEqual(page.errors, []);
    });

    test(`^ of a dead key that is set together with its digit is raised on ${screen}`, async (t) => {
      const { page, caret, reads } = await opened(t, browser, { size });
      await caret('word');
      await compose(page, '^', '^1');
      await reads('word', 'Orion<sup>1</sup>');
      await undo(page);
      await reads('word', 'Orion^1');
      await compose(page, '2');
      await reads('word', 'Orion^12');
      await caret('middle', 4);
      await compose(page, '^', '^3a');
      await reads('middle', 'Mass<sup>3</sup>a in kg');
    });

    test(`digits composed in a formula are not raised on ${screen}`, async (t) => {
      const { page, caret, reads } = await opened(t, browser, { size });
      await caret('word');
      for (const c of ' $10^') await type(page, c);
      await compose(page, '3');
      await type(page, '$');
      await reads('word', String.raw`Orion \(10^3\)`);
    });
  }
});
