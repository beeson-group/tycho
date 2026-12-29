import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage, frames, press, render, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-own-attributes.html';
const SOURCE = readFileSync(DECK, 'utf8');

const JOINS = [
  ['an item', 'items', 'li', '<li id="c" class="small">after</li>'],
  ['a paragraph', 'texts', 'p', '<p id="p3" title="Moon">after</p>'],
  ['an item with a step', 'steps', 'li', '<li class="fragment" data-fragment-index="5">after</li>'],
  ['a paragraph with a color', 'colors', 'p', '<p style="color: blue">after</p>'],
];

const MOVES = [
  ['the first item is removed', 'items', `host.querySelector('li').remove()`, '<li id="a">low</li>', ''],
  ['the first link is removed', 'links', `host.querySelector('a').remove()`, '<a id="x" href="#/1">one</a>', ''],
  [
    'the last item is moved to the start',
    'items',
    `host.querySelector('ul').prepend(host.querySelector('li:last-child'))`,
    '<li id="a">low</li><li id="b">next</li><li id="c" class="small">after</li>',
    '<li id="c" class="small">after</li><li id="a">low</li><li id="b">next</li>',
  ],
  ['a paragraph is added at the start', 'texts', `host.prepend(Object.assign(document.createElement('p'), { textContent: 'new' }))`, '<p id="p1">', '<p>new</p><p id="p1">'],
  ['a list is written anew without its first item', 'items', `host.innerHTML = host.innerHTML.replace('<li id="a">low</li>', '')`, '<li id="a">low</li>', ''],
  ['paragraphs are written anew behind a new one', 'colors', `host.innerHTML = '<p>new</p>' + host.innerHTML`, '<p style="color: red">', '<p>new</p><p style="color: red">'],
];

describe('each element keeps its own attributes', { concurrency: false }, () => {
  let browser;
  before(async () => {
    browser = await launch();
  });
  after(() => browser?.close());

  async function open(t) {
    const page = await editorPage(browser, { deck: DECK, text: SOURCE, query: 'edit&still&edit-platform=other', page: { width: 1200, height: 760 } });
    t.after(() => page.close().catch(() => {}));
    return page;
  }

  for (const [what, quote, tag, last] of JOINS) {
    for (const [key, child, end] of [
      ['Delete', 1, true],
      ['Backspace', 2, false],
    ]) {
      test(`${key} joins ${what} in a quote, and the last one stays as it is`, { timeout: 60_000 }, async (t) => {
        const page = await open(t);
        await page.evaluate(`(() => {
          const el = document.querySelector('.reveal section.present blockquote.${quote} ${tag}:nth-child(${child})');
          el.closest('[contenteditable="true"]').focus({ preventScroll: true });
          getSelection().collapse(el.firstChild, ${end} ? el.firstChild.length : 0);
          return true;
        })()`);
        await frames(page);
        await press(page, key);
        await frames(page);
        const saved = await render(page);
        assert.notEqual(saved, SOURCE);
        assert.equal(saved.split(last).length, 2, saved);
        assert.deepEqual(saved.match(/ id="\w+"/g).filter((id, i, all) => all.indexOf(id) !== i), []);
        await undo(page);
        assert.equal(await render(page), SOURCE);
      });
    }
  }

  for (const [what, quote, act, from, to] of MOVES) {
    test(`${what}, and the others keep theirs`, { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      await page.evaluate(`(() => {
        const host = document.querySelector('.reveal section.present blockquote.${quote}');
        ${act};
        return true;
      })()`);
      assert.ok(SOURCE.includes(from));
      assert.equal(await render(page), SOURCE.replace(from, to));
    });
  }
});
