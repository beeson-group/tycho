import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage, frames, press, render, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-caret-rest.html';
const BARE = '<ul><li>aa</li><li></li></ul>';
const SOURCE = readFileSync(DECK, 'utf8').replaceAll(BARE, BARE.replace('</ul>', '<!-- k2 --></ul>'));
const COMMENTS = `addEventListener('DOMContentLoaded', () => {
  for (const list of document.querySelectorAll('#comment ul, #comment-quote ul')) list.append(document.createComment(' k2 '));
})`;
const TABLE = '<table><tbody><tr><td>t</td></tr></tbody></table>';
const R = String.raw;

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const slideOf = (text, id) => {
  const from = text.indexOf(`<section id="${id}">`);
  return text.slice(from, text.indexOf('</section>', from)).split('</h2>')[1].replace(/>\s+</g, '><').replace(/<br>|&nbsp;/g, '').trim();
};

const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)').then(() => frames(page));

async function open(t, id, item) {
  const page = await editorPage(browser, { deck: DECK, text: SOURCE, client: COMMENTS, query: 'edit&still&edit-platform=other', page: { width: 1200, height: 760 } });
  t.after(() => page.close().catch(() => {}));
  await page.evaluate(`(() => {
    const slide = document.getElementById('${id}');
    Reveal.slide([...document.querySelectorAll('.reveal .slides > section')].indexOf(slide));
    const li = slide.querySelectorAll(':is(section, blockquote) > :is(ul, ol) > li')[${item}];
    li.closest('[contenteditable="true"]').focus({ preventScroll: true });
    getSelection().collapse(li.firstChild instanceof Text ? li.firstChild : li, 0);
    return true;
  })()`);
  await frames(page);
  return page;
}

for (const [name, id, item, key, inQuote, outside = inQuote] of [
  ['an item joined to an empty nested item', 'nested-empty', 1, 'Backspace', '<ul><li>aa<ul><li>n1</li><li>|bb</li></ul></li></ul>'],
  ['an item joined to a table', 'table', 1, 'Backspace', `<ul><li>aa${TABLE}|bb</li></ul>`],
  ['an item joined to code', 'code', 1, 'Backspace', '<ul><li>aa<pre>code</pre>|bb</li></ul>'],
  ['an item joined to a paragraph', 'paragraph', 1, 'Backspace', '<ul><li><p>aa</p>|bb</li></ul>'],
  ['two displayed formulas joined', 'displayed', 1, 'Backspace', R`<ul><li>aa \[a\]|\[b\] bb</li></ul>`],
  ['an empty item removed', 'empty', 1, 'Backspace', '<ul><li>aa|</li><li>cc</li></ul>'],
  ['an item with a formula joined', 'formula', 1, 'Backspace', R`<ul><li>aa|\(x\) bb</li></ul>`],
  ['a first item with a numbered list in it', 'own-list', 0, 'Backspace', '<p>|low</p><ol id="n" start="4" class="fragment" data-fragment-index="1"><li>one</li></ol><ul><li>next</li></ul>'],
  ['a first item with a list directly in a list', 'deep', 0, 'Backspace', '<p>|low</p><ul><li>one</li><ul><li>deep</li></ul><li>next</li></ul>'],
  ['a first item with words behind its list', 'behind', 0, 'Backspace', '<p>|aa</p><ul><li>n1</li></ul><p>tt</p><ul><li>bb</li></ul>'],
  ['the first item of a reversed list', 'reversed', 0, 'Backspace', '<p>|aa</p><ol reversed start="9"><li>bb</li><li>cc</li></ol>'],
  ['an empty last item before a comment', 'comment', 1, 'Enter', '<ul><li>aa</li></ul><p>|</p><!-- k2 -->', '<ul><li>aa</li><!-- k2 --></ul><p>|</p>'],
])
  for (const quote of [false, true])
    test(`${name}${quote ? ', in a quote' : ''}`, { timeout: 60_000 }, async (t) => {
      const want = quote ? inQuote : outside;
      const at = quote ? `${id}-quote` : id;
      const whole = (text) => {
        const own = text.replace('id="n"', `id="n-${quote ? 'quote' : 'plain'}"`);
        return quote ? `<blockquote>${own}</blockquote>` : own;
      };
      const page = await open(t, at, item);
      const saved = async () => slideOf(await render(page), at);
      await press(page, key);
      await frames(page);
      assert.equal(await saved(), whole(want.replace('|', '')));
      await typeKeys(page, 'w');
      await frames(page);
      assert.equal(await saved(), whole(want.replace('|', 'w')));
      await undo(page);
      await undo(page);
      assert.equal(await render(page), SOURCE);
      await redo(page);
      await typeKeys(page, 'v');
      await frames(page);
      assert.equal(await saved(), whole(want.replace('|', 'v')));
    });
