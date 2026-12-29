import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckUrl, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, serve } from '../scripts/webdriver.mjs';
import { editorPage, frames, press, render, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-list-blocks.html';
const SOURCE = readFileSync(DECK, 'utf8');
const geckodriver = !!process.env.GECKOWEBDRIVER || !spawnSync('geckodriver', ['--version']).error;
const KEYS = {
  Backspace: '\ue003',
  Enter: '\ue007',
  'Shift+Tab': '\ue008+\ue004',
};
const R = String.raw;

const CASES = [
  ['code', 'code', 'first<pre>code</pre> tail', '<p>first</p>\n  <pre>code</pre>\n  <p>tail</p>'],
  ['two paragraphs', 'texts', '<p>first</p><p>second</p>', '<p>first</p>\n  <p>second</p>'],
  ['a box', 'boxed', 'first<div class="box">box</div>', '<p>first</p>\n  <div class="box">box</div>'],
  ['a table', 'cells', 'first<table><tbody><tr><td>cell</td></tr></tbody></table>', '<p>first</p>\n  <table><tbody><tr><td>cell</td></tr></tbody></table>'],
  ['a display formula', 'shown', R`first \[B\] <strong>bold</strong>`, R`<p>first \[B\] <strong>bold</strong></p>`],
  ['a text behind a nested list', 'nested', 'first<ul><li>in</li></ul>tail', '<p>first</p>\n  <ul><li>in</li></ul>\n  <p>tail</p>'],
  [
    'a step with code',
    'steps',
    'first<pre class="code">code</pre>tail',
    '<div class="fragment small" data-fragment-index="2" id="a"><p>first</p><pre class="code">code</pre><p>tail</p></div>',
  ],
  [
    'a step without a number and a table',
    'unnumbered',
    'first<table><tbody><tr><td>cell</td></tr></tbody></table>',
    '<div class="fragment" data-id="x"><p>first</p><table><tbody><tr><td>cell</td></tr></tbody></table></div>',
  ],
  ['a step in it', 'inner', '<div class="fragment fade-out">box</div>', '<p>first</p>\n  <div class="fragment fade-out">box</div>'],
  [
    'numbered code',
    'lines',
    'data-line-numbers="1|2">a\nb</code>',
    '<p>first</p>\n  <pre class="code"><code class="language-js" data-line-numbers="1|2">a\nb</code></pre>',
  ],
  ['code after a blank line', 'blank', '<pre>\n\ncode</pre>', '<p>first</p>\n  <pre>\n\ncode</pre>'],
];

const SKIP = {
  chrome: false,
  firefox: !geckodriver && 'geckodriver is not installed',
  safari: (process.platform !== 'darwin' || !existsSync('/usr/bin/safaridriver')) && 'Safari runs on macOS only',
};

for (const name of Object.keys(SKIP)) {
  describe(`in ${name}, in a list`, { skip: SKIP[name], concurrency: false }, () => {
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

    for (const [what, list, item, to] of CASES) {
      for (const [how, act] of [
        ['Backspace at the start of', (page) => key(page, 'Backspace')],
        ['removing the bullet of', (page) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec('text.list.none')).then(() => true)`)],
      ]) {
        if (list === 'nested' && !how.startsWith('Backspace')) continue;
        test(`${how} a first item with ${what} keeps the whole item`, { timeout: 60_000 }, async (t) => {
          const deck = site ? `${site.origin}/${DECK}` : DECK;
          const page = await editorPage(browser, { deck, text: SOURCE, query: 'edit&still&edit-platform=other', page: { width: 1200, height: 760 } });
          t.after(async () => {
            if (name === 'chrome') return page.close().catch(() => {});
            await page.goto(deckUrl(deck, 'still'));
            await page.evaluate('(localStorage.clear(), true)');
          });
          await page.evaluate(`(() => {
            const li = document.querySelector('.reveal section.present ul.${list} > li');
            li.closest('[contenteditable="true"]').focus({ preventScroll: true });
            getSelection().collapse(li, 0);
            return true;
          })()`);
          await frames(page);
          await act(page);
          await frames(page);
          const start = SOURCE.indexOf(`<ul class="${list}">`);
          const end = SOURCE.indexOf('</ul>\n', start) + 5;
          const saved = await render(page);
          assert.ok(saved.startsWith(SOURCE.slice(0, start)) && saved.endsWith(SOURCE.slice(end)), saved);
          const flat = (html) => html.replace(/>\s+</g, '><');
          assert.equal(flat(saved.slice(start, saved.length - SOURCE.slice(end).length)), flat(`${to}\n  <ul class="${list}"><li>next</li></ul>`));
          assert.ok(SOURCE.includes(item));
          await undo(page);
          assert.equal(await render(page), SOURCE);
        });
      }
    }
  });
}
