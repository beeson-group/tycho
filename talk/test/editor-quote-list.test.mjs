import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, serve } from '../scripts/webdriver.mjs';
import { editorPage, frames, press, render, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-quote-list.html';
const SOURCE = readFileSync(DECK, 'utf8');
const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
const KEYS = {
  Backspace: '\ue003',
  Enter: '\ue007',
  'Shift+Tab': '\ue008+\ue004',
};
const R = String.raw;

const CASES = [
  ['Backspace at the start of an item joins it to the item before it', '#low li:nth-child(2)', 'Backspace', '<li>low</li><li>next</li>', '<li>low|next</li>'],
  ['Backspace joins two items with formulas', '#maths li:nth-child(2)', 'Backspace', R`\(A\)</li><li>\(B\)`, R`\(A\)|\(B\)`],
  [
    'Backspace joins an item to the last nested item before it',
    '#deep ul > li:nth-child(2)',
    'Backspace',
    '<li>in</li></ul></li><li>next<ul><li>sub</li></ul></li>',
    '<li>in|next<ul><li>sub</li></ul></li></ul></li>',
  ],
  ['Backspace in an empty item removes it', '#empty li:nth-child(2)', 'Backspace', '<li>low</li><li><br></li><li>after', /<li>low\|(<br>)?<\/li><li>after/],
  ['Backspace at the start of the first item makes it a paragraph', '#first li:nth-child(1)', 'Backspace', '<ul><li>first</li><li>next', '<p>|first</p><ul><li>next'],
  ['Enter in an empty item ends the list there', '#empty li:nth-child(2)', 'Enter', '<li>low</li><li><br></li><li>after', /<li>low<\/li><\/ul><p>\|(<br>)?<\/p><ul><li>after/],
  [
    'Enter in an empty item of a numbered list keeps the numbers',
    '#count li:nth-child(2)',
    'Enter',
    '<li>low</li><li><br></li><li>after',
    /<li>low<\/li><\/ol><p>\|(<br>)?<\/p><ol start="2"><li>after/,
  ],
  ['Backspace keeps the ids and the steps of the other items', '#ids li:nth-child(2)', 'Backspace', 'low</li><li id="b" class="small">next', 'low|next'],
  [
    'Backspace gives the paragraph the class and the id of the item, and the list keeps its start',
    '#start li:nth-child(1)',
    'Backspace',
    '<ol id="n" start="7"><li id="d" class="small">low</li>',
    '<p id="d" class="small">|low</p><ol id="n" start="7">',
  ],
  ['Backspace keeps the step of a first item', '#step li:nth-child(1)', 'Backspace', '<ul><li class="fragment" id="f">low</li>', '<p class="fragment" id="f">|low</p><ul>'],
  ['Backspace keeps the code of a first item', '#code li:nth-child(1)', 'Backspace', '<ul><li>low<pre>code</pre>tail</li>', '<p>|low</p><pre>code</pre><p>tail</p><ul>'],
  ['Backspace changes nothing in a first item with an id and code', '#both li:nth-child(1)', 'Backspace', '<li id="g">low', '<li id="g">|low'],
  ['Backspace at the start of a first item keeps its nested list', '#sub li:nth-child(1)', 'Backspace', '<ul><li>low<ul><li>in</li></ul></li><li>next', '<p>|low</p><ul><li>in</li><li>next'],
  ['Backspace behind a list without an item of its own joins to its last item', '#loose ul > li:last-child:not(:first-child)', 'Backspace', '<li>in</li></ul><li>next</li>', '<li>in|next</li></ul>'],
  ['Shift+Tab at the first level changes nothing', '#low li:nth-child(2)', 'Shift+Tab', '<li>next', '<li>|next'],
];

const SKIP = {
  chrome: false,
  firefox: !geckodriver && 'geckodriver is not installed',
  safari: (process.platform !== 'darwin' || !existsSync('/usr/bin/safaridriver')) && 'Safari runs on macOS only',
};

for (const name of Object.keys(SKIP)) {
  describe(`in ${name}, in a list in a quote`, { skip: SKIP[name], concurrency: false }, () => {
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

    async function key(page, names) {
      if (name === 'chrome') await press(page, names);
      else {
        const values = (KEYS[names] ?? names).split('+');
        const actions = [...values.map((value) => ({ type: 'keyDown', value })), ...values.toReversed().map((value) => ({ type: 'keyUp', value }))];
        await browser.session('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions }] });
      }
      await frames(page);
    }

    for (const [what, selector, keys, from, to] of CASES) {
      test(what, { timeout: 60_000 }, async (t) => {
        const deck = site ? `${site.origin}/${DECK}` : DECK;
        const page = await editorPage(browser, { deck, text: SOURCE, query: 'edit&still&edit-platform=other', page: { width: 1200, height: 760 } });
        t.after(async () => {
          if (name === 'chrome') return page.close().catch(() => {});
          await page.goto(deckUrl(deck, 'still'));
          await page.evaluate('(localStorage.clear(), true)');
        });
        await page.evaluate(`(() => {
          const li = document.querySelector('.reveal section.present ${selector}');
          li.closest('[contenteditable="true"]').focus({ preventScroll: true });
          getSelection().collapse(li, 0);
          return true;
        })()`);
        await frames(page);
        const at = SOURCE.indexOf(from, SOURCE.indexOf(`<blockquote id="${selector.split(' ')[0].slice(1)}"`));
        const tail = SOURCE.slice(at + from.length);
        const matches = (text, letter) => {
          assert.ok(text.startsWith(SOURCE.slice(0, at)) && text.endsWith(tail), text.slice(at, at + 200));
          const changed = text.slice(at, text.length - tail.length);
          if (typeof to === 'string') assert.equal(changed, to.replaceAll('|', letter));
          else assert.match(changed, new RegExp(`^${to.source.replaceAll('\\|', letter)}$`));
        };
        await key(page, keys);
        matches(await render(page), '');
        await key(page, 'w');
        matches(await render(page), 'w');
        await undo(page);
        if (typeof to !== 'string' || to.replaceAll('|', '') !== from) await undo(page);
        assert.equal(await render(page), SOURCE);
      });
    }
  });
}
