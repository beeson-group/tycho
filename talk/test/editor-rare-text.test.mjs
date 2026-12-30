import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, serve } from '../scripts/webdriver.mjs';
import { editorPage, frames, press, render, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-rare-text.html';
const SOURCE = readFileSync(DECK, 'utf8').replace('<li>one</li><li>two</li>', '<li>one</li><!-- note --><li>two</li>');
const CODES = { Backspace: '\ue003', Enter: '\ue007', End: '\ue010', Home: '\ue011', Delete: '\ue017' };
const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
const SKIP = {
  chrome: false,
  firefox: !geckodriver && 'geckodriver is not installed',
  safari: !process.env.SAFARI && 'Safari opens a window, hence it is tested only with SAFARI=1',
};

const CASES = [
  ['End behind a formula before a nested list', 'end-item', "[at('li').firstChild, 2]", ['End'], String.raw`<ul><li>low \(a\)|<ul><li>sub</li></ul></li></ul>`],
  ['End behind a formula before a paragraph', 'end-loose', '[quote.firstChild, 2]', ['End'], String.raw`loose \(a\)|<p>text</p>`],
  ['a second End behind a formula', 'end-item', "[at('li').firstChild, 2]", ['End', 'End'], String.raw`<ul><li>low \(a\)|<ul><li>sub</li></ul></li></ul>`],
  ['End and Delete before a nested item with a formula', 'end-formula', "[at('li').firstChild, 2]", ['End', 'Delete'], String.raw`<ul><li>low \(a\)|\(b\)</li></ul>`],
  ['Home in a line that starts with a formula', 'home-line', "[at('p').lastChild, 2]", ['Home'], String.raw`<p>one<br>|\(a\) two</p>`],
  ['a redo of a removed bullet before a formula', 'redo', "[at('li'), 0]", ['Backspace', 'edit.undo', 'edit.redo'], String.raw`<p>|\(x\)</p><ul><li>n1</li><li>bb</li></ul>`],
  ['Backspace in a heading behind a bold formula', 'bold-heading', "[at('h3').firstChild, 0]", ['Backspace'], String.raw`<p>aa <strong>\(x\)|</strong>head</p>`],
  ['Backspace in a heading behind bold words', 'words', "[at('h3').firstChild, 0]", ['Backspace'], '<p>aa <strong>bb|</strong>head</p>'],
  ['Delete before the only formula of a heading', 'only-formula', "[at('h3'), 0]", ['Delete'], String.raw`<p>\(x\) beta psi</p><h3>|<br></h3>`],
  ['Backspace behind the only formula of an item', 'only-item', "[at('li:last-child'), 1]", ['Backspace'], '<ul><li>aa</li><li>|</li></ul>'],
  ['Delete before an item with a nested list', 'item-list', "[at('p'), 1]", ['Delete'], String.raw`<p>\(a\)|\(b\)</p><ul><li>\(c\)</li></ul>`],
  ['Delete before an item with a nested list of another kind', 'other-list', "[at('p').firstChild, 3]", ['Delete'], '<p>low|two</p><ol><li>sub</li></ol><ul><li>last</li></ul>'],
  ['Delete before loose text and a heading', 'loose-tail', "[at('p'), 1]", ['Delete'], String.raw`loose \(a\)<p>\(b\)|tail \(c\)</p><h3>\(d\) h</h3>`],
  ['Backspace in loose text behind a paragraph', 'loose-words', '[quote.childNodes[1], 0]', ['Backspace'], '<p>low|tail</p>more'],
  ['Backspace in an item behind text and a nested list', 'behind-list', "[quote.querySelectorAll('li')[2].firstChild, 0]", ['Backspace'], '<ul><li>aa<ul><li>n1</li></ul>tt|bb</li></ul>'],
  ['Backspace in an item behind a nested list', 'own-end', "[quote.querySelectorAll('li')[2].firstChild, 0]", ['Backspace'], '<ul><li>aa<ul><li>n1|bb</li></ul></li></ul>'],
  ['Enter in an empty item of a list that counts down', 'reversed', "[quote.querySelectorAll('li')[1], 0]", ['Enter'], '<ol reversed start="9"><li>aa</li></ol><p>|<br></p><ol reversed start="8"><li>cc</li></ol>'],
  ['Enter in an empty item of a list that counts down to 1', 'count-down', "[quote.querySelectorAll('li')[1], 0]", ['Enter'], '<ol reversed><li>aa</li></ol><p>|<br></p><ol reversed><li>cc</li></ol>'],
  ['Backspace on a selection to an item with a nested list of another kind', 'last-paragraph', "[quote.querySelectorAll('p')[1].firstChild, 2], ...[at('ul').children[1], 1]", ['Backspace'], String.raw`<ul><li><p>aa \(b\)</p><p>cc|\(f\)</p><ol><li>gg</li></ol></li></ul>`],
  ['Delete behind the last paragraph of an item', 'second-line', "[quote.querySelectorAll('p')[1], 3]", ['Delete'], String.raw`<ol><li><p>aa</p><p>bb<br>\(x\)|cc</p><ul><li>dd</li></ul></li></ol>`],
  ['Backspace on a selection that ends behind a line break', 'behind-break', "[at('strong').firstChild, 2], ...[at('p'), 4]", ['Backspace'], String.raw`<p><strong>aa|</strong>\(c\)</p><p>dd</p>`],
  ['a letter over a selection that ends behind a line break', 'item-break', "[at('li'), 2], ...[at('li'), 4]", ['q'], String.raw`<ul><li>\(a\) q|\(c\)</li></ul>`],
  ['a letter over all lines of an item with a formula', 'whole-item', "[at('strong').firstChild, 0], ...[at('li:last-child'), 5]", ['q'], '<ol><li>aa</li><li>q|</li></ol>'],
  ['bold in code behind a line break', 'broken', '[quote.firstChild, 0], ...[quote.firstChild, 5]', ['text.bold'], '\n<strong>alpha</strong> beta'],
  ['Enter at the start of code', 'plain', '[quote.firstChild, 0]', ['Enter'], '\n\n|alpha beta'],
  ['Backspace in an item with code that starts with an empty line', 'blank', '[quote.children[1].firstChild, 0]', ['Backspace'], '<li>first|code<pre>\n\none</pre></li>'],
  ['Backspace in an item with a no-break space beside a new digit', 'unit', '[quote.children[1].firstChild, 4], ...[quote.children[1].firstChild, 5]', ['7', 'start', 'Backspace'], '<li>one|two 7&nbsp;km far</li>', 'Firefox itself replaces a no-break space beside a typed letter'],
  ['Backspace in an item behind a comment', 'note', '[quote.children[1].firstChild, 0]', ['Backspace'], '<li>one|<!-- note -->two</li>'],
];

const saved = (id, content) => SOURCE.replace(new RegExp(`(<(\\w+) id="${id}">)[^]*?(</\\2>\\n)`), (_all, open, _tag, close) => open + content + close);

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
    const deck = () => (site ? `${site.origin}/${DECK}` : DECK);

    async function open(t) {
      const page = await editorPage(browser, { deck: deck(), text: SOURCE, query: 'edit&still&edit-platform=other', page: { width: 1600, height: 1000 } });
      await page.evaluate("(document.querySelector('.reveal #note').lastChild.before(new Comment(' note ')), true)");
      t.after(async () => {
        if (name === 'chrome') return page.close().catch(() => {});
        await page.goto(deckUrl(deck(), 'still'));
        await page.evaluate('(localStorage.clear(), true)');
      });
      return page;
    }

    async function key(page, k) {
      if (k === 'start') await page.evaluate("(() => { const s = getSelection(); s.collapse(s.anchorNode, 0); return true; })()");
      else if (k.includes('.')) await page.evaluate(`Promise.resolve(window.BeesonEditor.exec('${k}')).then(() => true)`);
      else if (name === 'chrome') await (k in CODES ? press(page, k) : typeKeys(page, k));
      else {
        const value = CODES[k] ?? k;
        await browser.session('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }] });
      }
      await frames(page);
      await frames(page);
    }

    for (const [what, id, place, keys, want, chromeOnly] of CASES) {
      test(`${what}: a letter is saved at the caret, and an undo restores the deck`, { timeout: 60_000, skip: name === 'firefox' && chromeOnly }, async (t) => {
        const page = await open(t);
        await page.evaluate(`(() => {
          const quote = document.querySelector('.reveal #${id}');
          const at = (selector) => quote.querySelector(selector);
          window.Reveal.slide([...document.querySelectorAll('.reveal .slides > section')].indexOf(quote.closest('section')));
          const [start, k, end = start, m = k] = [...${place}];
          (start.parentElement.closest('[contenteditable="true"]')).focus({ preventScroll: true });
          getSelection().setBaseAndExtent(start, k, end, m);
          return true;
        })()`);
        await frames(page);
        for (const k of keys) await key(page, k);
        assert.equal(await render(page), saved(id, want.replaceAll('|', '')));
        if (want.includes('|')) {
          await key(page, 'w');
          assert.equal(await render(page), saved(id, want.replace(/\|(<br>)?/, 'w')), 'the letter typed at the caret');
        }
        while ((await page.evaluate('window.BeesonEditor.status()')).undo) await undo(page);
        assert.equal(await render(page), SOURCE);
      });
    }
  });
}
