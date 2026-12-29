import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage, frames, press, render, type, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-saved-text.html';
const note = (name) => `<${'!'}-- ${name} -->`;
const SOURCE = readFileSync(DECK, 'utf8').replace('one two three four', `one ${note('a')} two ${note('b')} three ${note('c')} four`);
const KM = '5\u00a0km';

const SPACES = [
  ['a number with its unit set in bold', '#number', KM, KM, 'text.bold', '5&nbsp;km', '<strong>5&nbsp;km</strong>'],
  ['a number without its unit set in bold', '#half', '5', '5', 'text.bold', '5&nbsp;km', '<strong>5</strong>&nbsp;km'],
  ['a number with the words around it set in bold', '#around', 'pha', 'gam', 'text.bold', 'alpha 5&nbsp;km gamma', 'al<strong>pha 5&nbsp;km gam</strong>ma'],
  ['a number in a quote set in bold', '#quoted', KM, KM, 'text.bold', '5&nbsp;km', '<strong>5&nbsp;km</strong>'],
  ['a word before it no longer in bold', '#unbold', 'one', 'one', 'text.bold', '<strong>one</strong>', 'one'],
  ['a bold word before it deleted', '#gone', 'one', 'one ', 'Delete', '<strong>one</strong> beta', 'beta'],
  ['a word directly before it deleted', '#next', 'next', 'next ', 'Delete', '<em>next</em> 5', '5'],
  ['a word behind a formula deleted', '#formula', 'next', 'next ', 'Delete', '<em>next</em> 5', '5'],
  ['a word before a plain space deleted', '#first', 'one', 'one ', 'Delete', '<strong>one</strong> beta', 'beta'],
];

describe('a text is saved as it is on the page', { concurrency: false }, () => {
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

  const changed = (selector, from, to) => {
    const at = SOURCE.indexOf(from, SOURCE.indexOf(`id="${selector.slice(1)}"`));
    assert.ok(at > 0);
    return SOURCE.slice(0, at) + to + SOURCE.slice(at + from.length);
  };
  const run = (page, code) => page.evaluate(`(async () => (await (${code}), true))()`);
  const select = (page, selector, code) =>
    page.evaluate(`(() => {
      const host = document.querySelector('.reveal ${selector}');
      window.Reveal.slide([...document.querySelectorAll('.reveal .slides > section')].indexOf(host.closest('section')));
      host.closest('[contenteditable="true"]').focus({ preventScroll: true });
      (${code})(host, getSelection());
      return true;
    })()`);

  for (const [what, selector, first, last, act, from, to] of SPACES) {
    test(`the space of 5 km stays with ${what}`, { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      await select(
        page,
        selector,
        `(host, selection) => {
          const at = (text) => {
            const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
            for (let before = '', whole = host.textContent; walker.nextNode(); before += walker.currentNode.data) {
              const k = whole.indexOf(text) - before.length;
              if (k >= 0 && k < walker.currentNode.length) return [walker.currentNode, k, before.length];
            }
          };
          const [start, i, before] = at(${JSON.stringify(first)});
          let [end, k] = [start, i + ${JSON.stringify(last)}.length];
          if (${JSON.stringify(first !== last)}) [end, k] = [at(${JSON.stringify(last)})?.[0] ?? start, (at(${JSON.stringify(last)})?.[1] ?? 0) + ${JSON.stringify(last)}.length];
          while (k > end.length) {
            k -= end.length;
            const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
            walker.currentNode = end;
            end = walker.nextNode();
          }
          selection.setBaseAndExtent(start, i, end, k);
        }`,
      );
      await frames(page);
      if (act === 'Delete') await press(page, act);
      else await run(page, `window.BeesonEditor.exec('${act}')`);
      await frames(page);
      const want = changed(selector, from, to);
      assert.equal(await render(page), want);
      await undo(page);
      assert.equal(await render(page), SOURCE);
      await run(page, 'window.BeesonEditor.redo()');
      assert.equal(await render(page), want);
    });
  }

  for (const [what, selector, child] of [
    ['a picture', '#pictures', 'svg'],
    ['a picture in an element', '#nested', 'em'],
  ]) {
    test(`${what} removed before another one, and the other one is saved`, { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      const first = SOURCE.slice(SOURCE.indexOf(`id="${selector.slice(1)}"`)).match(new RegExp(`<${child}[^>]*>.*?</${child}>`))[0];
      const want = changed(selector, `${first} and`, ' and');
      await select(page, selector, `(host, selection) => selection.setBaseAndExtent(host, 1, host, 2)`);
      await frames(page);
      await press(page, 'Delete');
      await frames(page);
      const flat = (text) => text.replace(/(?<=low)(?: |&nbsp;)+(?=and)/g, ' ');
      assert.equal(flat(await render(page)), flat(want));
      await undo(page);
      assert.equal(await render(page), SOURCE);
      await run(page, 'window.BeesonEditor.redo()');
      assert.equal(flat(await render(page)), flat(want));
    });
  }

  test('Enter in a step without a number gives a step without a number', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await select(page, '#steps li', `(host, selection) => selection.collapse(host.firstChild, 4)`);
    await frames(page);
    await press(page, 'Enter');
    await frames(page);
    const want = changed('#steps', 'one two</li>', 'one </li><li class="fragment">two</li>');
    for (let round = 0; round < 2; round++) {
      assert.equal(await render(page), want);
      await run(page, 'window.Reveal.sync()');
    }
    await undo(page);
    await run(page, 'window.Reveal.sync()');
    assert.equal(await render(page), SOURCE);
    await run(page, 'window.BeesonEditor.redo()');
    await run(page, 'window.Reveal.sync()');
    assert.equal(await render(page), want);
  });

  for (const [what, edit] of [
    ['changed', (html) => html.replace('aria-label="Old" target="_blank" data-kind="old"', 'aria-label="New" target="_top" data-kind="new"')],
    ['removed', (html) => html.replace(' data-kind="old"', '')],
  ]) {
    test(`attributes that are ${what} are saved`, { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      await run(
        page,
        `(async () => {
          const host = document.querySelector('.reveal #names');
          await window.BeesonEditor.doc.setContent(host, (${edit})(host.innerHTML));
        })()`,
      );
      assert.notEqual(edit(SOURCE), SOURCE);
      assert.equal(await render(page), edit(SOURCE));
      await undo(page);
      assert.equal(await render(page), SOURCE);
    });
  }

  for (const [what, selector, change] of [
    ['the theme and the swipe of a scene', '#viewer td', '() => {}'],
    ['a details element that is closed', '#details li', "(host) => host.querySelector('details').removeAttribute('open')"],
    [
      'every attribute that the page writes for itself',
      '#written',
      "(host) => { const el = host.querySelector('em'); for (const { name } of [...el.attributes]) if (name !== 'data-autoslide') el.setAttribute(name, ''); el.setAttribute('data-autoslide-held', el.dataset.autoslide); el.removeAttribute('data-autoslide'); }",
    ],
  ]) {
    test(`${what} is not saved after a letter and an undo`, { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      await select(page, selector, `(host, selection) => { (${change})(host); selection.collapse(host.lastChild, host.lastChild.length); }`);
      await frames(page);
      await type(page, 'x');
      await frames(page);
      assert.equal(await render(page), changed(selector.split(' ')[0], ' omega<', ' omegax<'));
      await undo(page);
      assert.equal(await render(page), SOURCE);
    });
  }

  const at = (first, last = first) => `(host, selection) => {
    const point = (text) => {
      const k = text.indexOf('|'), word = text.replace('|', '');
      for (const w = document.createTreeWalker(host, NodeFilter.SHOW_TEXT); w.nextNode(); ) {
        const i = w.currentNode.parentElement.closest('mjx-container') ? -1 : w.currentNode.data.indexOf(word);
        if (i >= 0) return [w.currentNode, i + k];
      }
    };
    selection.setBaseAndExtent(...point(${JSON.stringify(first)}), ...point(${JSON.stringify(last)}));
  }`;
  const saved = (selector, ...edits) => edits.reduce((text, [from, to]) => {
    const i = text.indexOf(from, text.indexOf(`id="${selector.slice(1)}"`));
    assert.ok(i > 0, from);
    return text.slice(0, i) + to + text.slice(i + from.length);
  }, SOURCE);

  for (const [what, selector, points, act, ...edits] of [
    ['a comment stays in its place when a word is set in bold', '#comments', ['|two', 'two|'], 'text.bold', ['two', '<strong>two</strong>']],
    ['the space of a joined item is kept', '#item', ['|5'], 'Backspace', ['aa</li><li>5', 'aa5']],
    ['the space of a joined paragraph is kept', '#joined', ['|7'], 'Backspace'],
    ['the space of a longer bold text is kept', '#longer', ['|beta', 'km|'], 'text.bold', ['beta</strong> five&nbsp;km', 'beta five&nbsp;km</strong>']],
  ]) {
    test(what, { timeout: 60_000 }, async (t) => {
      const page = await open(t);
      await select(page, selector, at(...points));
      await frames(page);
      if (act === 'Backspace') await press(page, act);
      else await run(page, `window.BeesonEditor.exec('${act}')`);
      await frames(page);
      const want = edits.length ? saved(selector, ...edits) : SOURCE.replace('delta</p>\n  <p id="joined">7', 'delta7');
      assert.equal(await render(page), want);
      await undo(page);
      assert.equal(await render(page), SOURCE);
    });
  }

  test('a formula keeps its own delimiters after Enter in another item', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    for (const [point, act] of [['tw|o', 'q'], ['thre|e', 'q'], ['o|ne', 'Enter']]) {
      await select(page, '#formulas', at(point));
      await frames(page);
      if (act === 'Enter') await press(page, act);
      else await type(page, act);
      await frames(page);
    }
    assert.equal(await render(page), saved('#formulas', ['one</li><li>two', 'o</li><li>ne</li><li>twqo'], ['three', 'threqe']));
  });

  test('an empty first line of code is kept after a letter and an undo', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await select(page, '#lines', at('co|de'));
    await frames(page);
    await type(page, 'q');
    await frames(page);
    assert.equal(await render(page), saved('#lines', ['code', 'coqde']));
    await undo(page);
    assert.equal(await page.evaluate("document.querySelector('.reveal #lines pre').textContent"), '\ncode');
    assert.equal(await render(page), SOURCE);
  });

  for (const [selector, attrs] of [['#neighbors', ' target="two" data-autoslide="200"'], ['#delays', ' data-autoslide="200"']]) test(`an element keeps ${attrs.trim()} when the one before it is deleted`, { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    for (const [points, act] of [[['lo|w'], 'x'], [], [['seco|nd'], 'z'], [['|first', 'first|'], 'Delete']]) {
      if (!points) await undo(page);
      else {
        await select(page, selector, at(...points));
        await frames(page);
        if (act === 'Delete') await press(page, act);
        else await type(page, act);
      }
      await frames(page);
    }
    assert.match(await render(page), new RegExp(`id="${selector.slice(1)}">low(?: |&nbsp;)+mid <em${attrs}>secoznd</em> after</p>`));
  });

  test('a paragraph without an end tag gets one when it becomes a heading', { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await select(page, '#open', at('one| two'));
    await frames(page);
    await run(page, "window.BeesonEditor.exec('text.style.subheading')");
    await frames(page);
    assert.equal(await render(page), SOURCE.replace('<p id="open">one two\n  ', '<h3 id="open">one two\n  </h3>'));
    await undo(page);
    assert.equal(await render(page), SOURCE);
  });
});
