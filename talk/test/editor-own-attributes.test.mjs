import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage, frames, press, render, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-own-attributes.html';
const SOURCE = readFileSync(DECK, 'utf8');

const R = String.raw;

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
      'text around a link with only a formula selected',
      '#formula',
      'pha',
      ' ps',
      R`alpha <a id="fo" title="Moon" class="ref" href="https://a.org/">\(x^2\)</a> psi`,
      R`al<a id="fo" title="Moon" class="ref" href="https://a.org/x">pha \(x^2\) ps</a>i`,
    ],
    [
      'text around a link with only an image selected',
      '#image',
      'pha',
      ' ps',
      R`alpha <a id="im" title="Moon" class="ref" href="https://a.org/"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="i"></a> psi`,
      R`al<a id="im" title="Moon" class="ref" href="https://a.org/x">pha <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="i"> ps</a>i`,
    ],
    [
      'text around a link that is a step with only a drawing selected',
      '#vector',
      'pha',
      ' ps',
      R`alpha <a id="ve" title="Moon" class="fragment" data-fragment-index="4" href="https://a.org/"><svg width="9" height="9"></svg></a> psi`,
      R`al<a id="ve" title="Moon" class="fragment" data-fragment-index="4" href="https://a.org/x">pha <svg width="9" height="9"></svg> ps</a>i`,
    ],
    [
      'a whole step in it and more text selected',
      '#later',
      'beta',
      ' psi',
      'https://a.org/"><span class="fragment" data-fragment-index="4">beta gamma delta</span></a> psi',
      'https://a.org/x"><span class="fragment" data-fragment-index="4">beta gamma delta</span> psi</a>',
    ],
    [
      'the end of a step in it and more text selected',
      '#later',
      'gamma',
      ' psi',
      'https://a.org/"><span class="fragment" data-fragment-index="4">beta gamma delta</span></a> psi',
      'https://a.org/"><span class="fragment" data-fragment-index="4">beta </span></a><a title="Moon" target="_blank" href="https://a.org/x"><span class="fragment" data-fragment-index="4">gamma delta</span> psi</a>',
    ],
    [
      'the text before it and the start of a step in it selected',
      '#later',
      'alpha',
      'beta',
      'alpha <a id="la" title="Moon" target="_blank" href="https://a.org/"><span class="fragment" data-fragment-index="4">beta gamma',
      '<a title="Moon" target="_blank" href="https://a.org/x">alpha <span class="fragment" data-fragment-index="4">beta</span></a><a id="la" title="Moon" target="_blank" href="https://a.org/"><span class="fragment" data-fragment-index="4"> gamma',
    ],
    [
      'text around a link with only a video selected',
      '#film',
      'pha',
      ' ps',
      'alpha <a id="fi" title="Moon" class="ref" href="https://a.org/"><video src="zz.mp4" width="40"></video></a> psi',
      'al<a id="fi" title="Moon" class="ref" href="https://a.org/x">pha <video src="zz.mp4" width="40"></video> ps</a>i',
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
      const host = document.querySelector('.reveal ' + ${JSON.stringify(selector)});
      window.Reveal.slide([...document.querySelectorAll('.reveal .slides > section')].indexOf(host.closest('section')));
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

  test('a link with only a formula keeps its attributes when it is edited twice', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await page.evaluate(`(() => {
      window.Reveal.slide(3);
      const a = document.querySelector('.reveal #fo');
      a.closest('[contenteditable="true"]').focus({ preventScroll: true });
      getSelection().setBaseAndExtent(a, 0, a, a.childNodes.length);
      return true;
    })()`);
    await frames(page);
    const [once, twice] = ['x', 'y'].map((end) => SOURCE.replace(/(id="fo"[^>]*a\.org\/)/, `$1${end}`));
    await run(page, 'text.link', { href: 'https://a.org/x' });
    assert.equal(await render(page), once);
    await run(page, 'text.link', { href: 'https://a.org/y' });
    assert.equal(await render(page), twice);
    await undo(page);
    assert.equal(await render(page), once);
    await undo(page);
    assert.equal(await render(page), SOURCE);
    await page.evaluate('window.BeesonEditor.redo()');
    await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), twice);
  });

  test('a link removed and added again leaves the text behind it as it was', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await mark(page, '#lone', 'beta', null);
    await run(page, 'text.removeLink');
    await mark(page, '#lone', 'beta 5', 'beta 5');
    await run(page, 'text.link', { href: 'https://a.org/' });
    assert.ok((await render(page)).includes('alpha <a href="https://a.org/">beta 5</a>&nbsp;km gamma 6&nbsp;km</p>'), (await render(page)).split('id="lone"')[1].slice(0, 200));
  });

  for (const kind of ['video', 'audio', 'canvas', 'iframe']) {
    for (const place of ['first', 'last']) {
      for (const [what, command, arg, open_, close] of [
        ['bold', 'text.bold', undefined, '<strong>', '</strong>'],
        ['a link', 'text.link', { href: 'https://a.org/x' }, '<a href="https://a.org/x">', '</a>'],
      ]) {
        test(`${what} on a whole quote keeps the ${kind} alone in its ${place} paragraph`, { timeout: 60_000 }, async (t) => {
          const page = await open(t);
          await page.evaluate(`(() => {
            const host = document.querySelector('.reveal #${kind}-${place}');
            window.Reveal.slide([...document.querySelectorAll('.reveal .slides > section')].indexOf(host.closest('section')));
            host.closest('[contenteditable="true"]').focus({ preventScroll: true });
            getSelection().selectAllChildren(host);
            return true;
          })()`);
          await frames(page);
          await run(page, command, arg);
          const want = SOURCE.replace(new RegExp(`(?<=<blockquote id="${kind}-${place}">).*(?=</blockquote>)`), (inner) => inner.replaceAll('<p>', `<p>${open_}`).replaceAll('</p>', `${close}</p>`));
          assert.equal(await render(page), want);
          await undo(page);
          assert.equal(await render(page), SOURCE);
          await page.evaluate('window.BeesonEditor.redo()');
          assert.equal(await render(page), want);
        });
      }
    }
  }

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

  for (const [what, first, last, from, to] of [
    ['a whole step and more text', 'beta', ' psi', '<span class="fragment" data-fragment-index="4">beta gamma</span> psi', '<span class="fragment" data-fragment-index="4"></span><strong><span class="fragment" data-fragment-index="4">beta gamma</span> psi</strong>'],
    [
      'the end of a step and more text',
      'gamma',
      ' psi',
      'beta gamma</span> psi',
      'beta </span><strong><span class="fragment" data-fragment-index="4">gamma</span> psi</strong>',
    ],
  ]) {
    test(`${what} set in bold, and the step keeps its number`, { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      const at = SOURCE.indexOf(from, SOURCE.indexOf(' id="cut"'));
      const want = SOURCE.slice(0, at) + to + SOURCE.slice(at + from.length);
      await mark(page, '#cut', first, last);
      await run(page, 'text.bold');
      assert.equal(await render(page), want);
      await undo(page);
      assert.equal(await render(page), SOURCE);
      await page.evaluate('window.BeesonEditor.redo()');
      assert.equal(await render(page), want);
    });
  }

  test('a word set in bold leaves the wide spaces of the text as they were', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await mark(page, '#wide', 'beta', 'beta');
    await run(page, 'text.bold');
    const want = SOURCE.replace('<p id="wide">alpha beta', '<p id="wide">alpha <strong>beta</strong>');
    assert.equal(await render(page), want);
    await undo(page);
    assert.equal(await render(page), SOURCE);
    await page.evaluate('window.BeesonEditor.redo()');
    assert.equal(await render(page), want);
  });

  test('a new text with a word of 200000 characters is saved within a second', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    const took = await page.evaluate(`(async () => {
      const host = document.querySelector('.reveal #wide');
      host.append(document.createElement('em'), 'x'.repeat(200000) + ' y\\u00a0z');
      const from = performance.now();
      await window.BeesonEditor.render();
      return performance.now() - from;
    })()`);
    assert.ok(took < 1000, `${took} ms`);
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
