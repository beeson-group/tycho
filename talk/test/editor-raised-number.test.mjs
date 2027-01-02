import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, safariSkip, serve } from '../scripts/webdriver.mjs';
import { editorPage, frames, press, render, typeKeys, undo } from './helpers/editor.mjs';
import { firefoxSkip } from './helpers/firefox.mjs';

const DECK = 'test/pages/editor-raised-number.html';
const SOURCE = readFileSync(DECK, 'utf8');
const SKIP = {
  chrome: false,
  firefox: firefoxSkip(),
  safari: safariSkip(),
};
const CODES = { Backspace: '\ue003', Enter: '\ue007' };
const DESKTOP = { width: 1600, height: 1000 };

const texts = { word: 'Orion', middle: 'Mass in kg', code: 'Run <code>cost</code> now', old: 'Deep Space 1<sup>1</sup>', text: 'The 19<sup>th</sup>', sub: 'Water is H<sub>2</sub>', list: 'It costs $5', nested: 'About 10', notes: 'Say Orion' };
const deckWith = (edited) => Object.entries(edited).reduce((deck, [id, content]) => {
  const at = deck.indexOf('>', deck.indexOf(`id="${id}"`)) + 1;
  assert.ok(deck.startsWith(texts[id], at), `the text ${id} is not in the deck`);
  return deck.slice(0, at) + content + deck.slice(at + texts[id].length);
}, SOURCE);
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

  });
}

