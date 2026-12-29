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

  const LINKS = [
    ['the caret in a link', '#lone', 'beta', null, 'https://a.org/">beta 5&nbsp;km', 'https://a.org/x">beta 5&nbsp;km'],
    ['the caret in a link that is a step', '#stepped', 'beta', null, 'https://a.org/">beta 5&nbsp;km', 'https://a.org/x">beta 5&nbsp;km'],
    ['the caret in a link that is a step without a number', '#unnumbered', 'beta', null, 'https://a.org/">beta 5&nbsp;km', 'https://a.org/x">beta 5&nbsp;km'],
    ['a link and more text selected', '#pair', 'beta', ' and', 'https://a.org/">beta</a> and', 'https://a.org/x">beta and</a>'],
    [
      'two links selected',
      '#pair',
      'alpha',
      'gamma',
      'alpha <a id="one" title="Moon" href="https://a.org/">beta</a> and <a id="two" href="https://b.org/">gamma</a>',
      '<a id="one" title="Moon" href="https://a.org/x">alpha beta and gamma</a>',
    ],
    [
      'the end of a link and more text selected',
      '#pair',
      'ta',
      ' and',
      'https://a.org/">beta</a> and',
      'https://a.org/">be</a><a title="Moon" href="https://a.org/x">ta and</a>',
    ],
    [
      'the start of a link selected',
      '#pair',
      'be',
      'be',
      '<a id="one" title="Moon" href="https://a.org/">beta',
      '<a id="one" title="Moon" href="https://a.org/x">be</a><a title="Moon" href="https://a.org/">ta',
    ],
    [
      'two paragraphs selected',
      '#spread',
      'alpha',
      'gamma',
      '<p>alpha</p><p><a id="far" class="fragment" href="https://a.org/">beta</a> gamma',
      '<p><a href="https://a.org/x">alpha</a></p><p><a id="far" class="fragment" href="https://a.org/x">beta gamma</a>',
    ],
    [
      'two paragraphs with a link each selected',
      '#each',
      'alpha',
      'omega',
      '<p>alpha <a id="e1" title="Moon" class="ref" href="https://a.org/">beta</a> gamma</p><p>delta <a id="e2" title="Sun" target="_blank" href="https://b.org/">psi</a> omega</p>',
      '<p><a id="e1" title="Moon" class="ref" href="https://a.org/x">alpha beta gamma</a></p><p><a id="e2" title="Sun" target="_blank" href="https://a.org/x">delta psi omega</a></p>',
    ],
    [
      'the text before it and a colored text in it selected',
      '#shell',
      'alpha',
      'delta',
      'alpha <a id="in" href="https://a.org/"><span',
      '<a id="in" href="https://a.org/x">alpha <span',
    ],
    [
      'the text before a drawing in it selected',
      '#drawn',
      'alpha',
      'beta',
      'alpha <a id="dr" href="https://a.org/">beta<svg',
      '<a href="https://a.org/x">alpha beta</a><a id="dr" href="https://a.org/"><svg',
    ],
  ];

  async function mark(page, selector, first, last) {
    await page.evaluate(`(() => {
      window.Reveal.slide(3);
      const host = document.querySelector('.reveal ' + ${JSON.stringify(selector)});
      host.closest('[contenteditable="true"]').focus({ preventScroll: true });
      const at = (text) => {
        const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) if (walker.currentNode.data.includes(text)) return [walker.currentNode, walker.currentNode.data.indexOf(text)];
      };
      const [node, i] = at(${JSON.stringify(first)});
      const last = ${JSON.stringify(last)};
      if (last === null) getSelection().collapse(node, i + 2);
      else {
        const [end, k] = at(last);
        getSelection().setBaseAndExtent(node, i, end, k + last.length);
      }
      return true;
    })()`);
    await frames(page);
  }

  const run = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${JSON.stringify(id)}, ${JSON.stringify(arg)})).then(() => true)`);

  for (const [what, selector, first, last, from, to] of LINKS) {
    test(`a link edited with ${what} keeps its attributes`, { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      const at = SOURCE.indexOf(from, SOURCE.indexOf(` id="${selector.slice(1)}"`));
      const want = SOURCE.slice(0, at) + to + SOURCE.slice(at + from.length);
      await mark(page, selector, first, last);
      await run(page, 'text.link', { href: 'https://a.org/x' });
      assert.equal(await render(page), want);
      await undo(page);
      assert.equal(await render(page), SOURCE);
      await page.evaluate('window.BeesonEditor.redo()');
      assert.equal(await render(page), want);
      await undo(page);
      assert.equal(await render(page), SOURCE);
    });
  }

  test('a link removed and added again leaves the text behind it as it was', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await mark(page, '#lone', 'beta', null);
    await run(page, 'text.removeLink');
    await mark(page, '#lone', 'beta 5', 'beta 5');
    await run(page, 'text.link', { href: 'https://a.org/' });
    assert.ok((await render(page)).includes('alpha <a href="https://a.org/">beta 5</a>&nbsp;km gamma 6&nbsp;km</p>'), (await render(page)).split('id="lone"')[1].slice(0, 200));
  });

  test('a word set in bold leaves the text behind it as it was', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await mark(page, '#plain', 'beta', 'beta');
    await run(page, 'text.bold');
    const want = SOURCE.replace('<p id="plain">alpha beta', '<p id="plain">alpha <strong>beta</strong>');
    assert.equal(await render(page), want);
    await undo(page);
    assert.equal(await render(page), SOURCE);
    await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), want);
  });

  test('spaces typed behind a new link and at the end of a text are saved as plain spaces', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await mark(page, '#typed', 'delta', 'delta');
    await run(page, 'text.link', { href: 'https://a.org/x' });
    const linked = SOURCE.replace('5&nbsp;km delta</p>', '5&nbsp;km <a href="https://a.org/x">delta</a></p>');
    assert.equal(await render(page), linked);
    await page.evaluate(`(() => {
      const p = document.querySelector('.reveal #typed');
      getSelection().collapse(p, p.childNodes.length);
      return true;
    })()`);
    const saved = [];
    for (const key of [' ', 'o', ' ', 't']) {
      await press(page, key);
      await frames(page);
      saved.push(await render(page));
    }
    assert.deepEqual(saved.map((text) => text.split('id="typed">')[1].split('</p>')[0].split('&nbsp;').length), [2, 2, 2, 2], saved[3].split('id="typed">')[1].slice(0, 120));
    await undo(page);
    assert.equal(await render(page), linked);
    await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), saved[3]);
  });

  test('a space left at the start of a text is saved as a plain space', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await mark(page, '#led', 'zeta', 'zeta');
    await press(page, 'Backspace');
    await frames(page);
    const saved = await render(page);
    assert.match(saved.split('id="led">')[1], /^ alpha beta 5&nbsp;km</);
    await undo(page);
    assert.equal(await render(page), SOURCE);
    await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), saved);
  });
});
