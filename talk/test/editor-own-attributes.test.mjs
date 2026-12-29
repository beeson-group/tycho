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
  [
    'a link and its text are changed',
    'links',
    `await window.BeesonEditor.doc.setContent(host.firstElementChild, host.firstElementChild.innerHTML.replace('id="y" href="#/2">two', 'id="new" href="#/2">twos'))`,
    '<a id="y" href="#/2">two',
    '<a id="new" href="#/2">twos',
  ],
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
      await page.evaluate(`(async () => {
        const host = document.querySelector('.reveal section.present blockquote.${quote}');
        ${act};
        return true;
      })()`);
      assert.ok(SOURCE.includes(from));
      assert.equal(await render(page), SOURCE.replace(from, to));
    });
  }

  test('a text that is written anew with the same content is saved as it was', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    for (let round = 0; round < 3; round++) {
      await page.evaluate(`(async () => {
        const slide = document.querySelectorAll('.reveal .slides > section')[1];
        for (const el of slide.querySelectorAll(':scope > p, :scope > blockquote')) {
          await window.BeesonEditor.doc.setContent(el, ${JSON.stringify(SOURCE)}.split('<section>')[2].split('</section>')[0].split('\\n').filter((l) => l.startsWith('  <'))[[...slide.children].indexOf(el)].trim().replace(/^<[^>]*>|<\\/[^>]*>$/g, ''));
        }
        window.Reveal.sync();
        return true;
      })()`);
      assert.equal(await render(page), SOURCE);
    }
  });

  test('steps without a number stay without one after Undo and Redo', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await page.evaluate(`(() => {
      const el = document.querySelectorAll('.reveal .slides > section')[1].querySelector('p');
      window.Reveal.slide(1);
      el.closest('[contenteditable="true"]').focus({ preventScroll: true });
      getSelection().collapse(el.firstChild, 3);
      return true;
    })()`);
    const typed = SOURCE.replace('<p>low <span class="fragment">', '<p>lowq <span class="fragment">');
    for (let round = 0; round < 2; round++) {
      await press(page, 'q');
      await frames(page);
      assert.equal(await render(page), typed);
      await undo(page);
      assert.equal(await render(page), SOURCE);
      await page.evaluate('(window.Reveal.sync(), window.BeesonEditor.redo())');
      assert.equal(await render(page), typed);
      await undo(page);
      await page.evaluate('(window.Reveal.sync(), true)');
      assert.equal(await render(page), SOURCE);
    }
  });

  for (const [what, selector, node, act, from, to] of [
    ['a paragraph is split', '#split', 2, (page) => press(page, 'Enter'), ' mid <span class="fragment">two', '</p>\n  <p>mid <span class="fragment">two'],
    [
      'a bullet is removed',
      '#bullets li:last-child',
      0,
      (page) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec('text.list.none')).then(() => true)`),
      '<li>five <span class="fragment">six</span></li></ul>',
      '</ul>\n  <p>five <span class="fragment">six</span></p>',
    ],
  ]) {
    for (const edited of [false, true]) {
      test(`${what}${edited ? ' after Undo' : ''}, and its steps stay without a number`, { timeout: 60_000 }, async (t) => {
        const page = await open(t);
        const put = (s, n) =>
          page.evaluate(`(() => {
            window.Reveal.slide(2);
            const el = document.querySelectorAll('.reveal .slides > section')[2].querySelector(${JSON.stringify(s)});
            el.closest('[contenteditable="true"]').focus({ preventScroll: true });
            getSelection().collapse(el.childNodes[n], 1);
            return true;
          })()`.replace('[n]', `[${n}]`));
        if (edited) {
          await put(selector, 0);
          await press(page, 'q');
          await frames(page);
          await undo(page);
          await page.evaluate('(window.Reveal.sync(), true)');
        }
        await put(selector, node);
        await act(page);
        await frames(page);
        const flat = (html) => html.replace(/\s+(?=<\/?p>)/g, '');
        const want = SOURCE.replace(from, to);
        assert.equal(flat(await render(page)), flat(want));
        await put('p', 0);
        await press(page, 'q');
        await frames(page);
        assert.equal(flat(await render(page)), flat(want.replace('zero', 'zqero')));
      });
    }
  }
});
