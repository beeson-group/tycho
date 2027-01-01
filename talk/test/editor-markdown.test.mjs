import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { markdownSpan } from '../src/editor/text/substitute.ts';
import { render, undo } from './helpers/editor.mjs';

const LAYOUTS = 'test/pages/editor-layouts.html';
const PARAGRAPH = '<p>A paragraph with <strong>bold</strong>, <em>italic</em>, <code>code</code>, and \\(x^2\\) inline.</p>';

let browser;
before(async () => {
  browser = await launch();
});
after(async () => {
  await browser?.close();
});

const js = (v) => JSON.stringify(v);
const exec = (page, id) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)})).then(() => true)`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function load(t) {
  const page = await browser.newPage();
  t.after(() => page.close().catch(() => {}));
  await page.goto(new URL(`../${LAYOUTS}?edit&still`, import.meta.url).href);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(LAYOUTS, 'utf8');
  await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
  await page.evaluate('Reveal.slide(2)');
  await page.evaluate(`(() => {
    const p = document.querySelector('.reveal section.present > p');
    p.closest('[contenteditable="true"]').focus();
    const r = document.createRange();
    r.selectNodeContents(p);
    r.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  })()`);
  return page;
}

async function typeKeys(page, text) {
  const sent = [];
  for (const c of text) sent.push(page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c }), page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: c }));
  await Promise.all(sent);
  await sleep(100);
}

const appended = (html) => PARAGRAPH.replace('inline.</p>', `inline.${html}</p>`);

test('the span of each mark is found at its closing character, and a mark inside words is left', () => {
  assert.deepEqual(markdownSpan('a **bold**'), { start: 2, words: 'bold', tag: 'strong' });
  assert.deepEqual(markdownSpan('a __bold__'), { start: 2, words: 'bold', tag: 'strong' });
  assert.deepEqual(markdownSpan('a *it*'), { start: 2, words: 'it', tag: 'em' });
  assert.deepEqual(markdownSpan('_it_'), { start: 0, words: 'it', tag: 'em' });
  assert.deepEqual(markdownSpan('a `x = 1`'), { start: 2, words: 'x = 1', tag: 'code' });
  assert.deepEqual(markdownSpan('a ~~gone~~'), { start: 2, words: 'gone', tag: 's' });
  for (const text of ['a **bold*', 'snake_case_', 'a * x*', 'a **', 'a ``', '\\(a *b*']) assert.equal(markdownSpan(text), null, text);
});

test('a span typed at the end of a paragraph is written in its tag, and the typing after it is outside the tag', async (t) => {
  const page = await load(t);
  for (const [typed, html] of [[' **bold** x', ' <strong>bold</strong> x'], [' *it* y', ' <em>it</em> y'], [' _it_ z', ' <em>it</em> z'], [' `f(x)` w', ' <code>f(x)</code> w'], [' ~~old~~ v', ' <s>old</s> v'], [' __b__ u', ' <strong>b</strong> u']]) {
    const was = await render(page);
    await typeKeys(page, typed);
    assert.equal(await render(page), was.replace(/(inline\..*)<\/p>/, `$1${html}</p>`), typed);
  }
  assert.equal(await render(page), page.source.replace(PARAGRAPH, appended(' <strong>bold</strong> x <em>it</em> y <em>it</em> z <code>f(x)</code> w <s>old</s> v <strong>b</strong> u')));
});

test('a span typed in the middle of a paragraph ends at its closing mark, before a word, before a space, and at the start', async (t) => {
  const page = await load(t);
  const line = async () => (await render(page)).split('\n').find((l) => l.includes('<em>italic</em>')).trim();
  const caret = (offset) => page.evaluate(`(() => {
    const p = document.querySelector('.reveal section.present > p');
    p.closest('[contenteditable="true"]').focus();
    getSelection().collapse(p.firstChild, ${offset});
  })()`);
  const marks = [['**b**', '<strong>b</strong>'], ['__b__', '<strong>b</strong>'], ['*b*', '<em>b</em>'], ['_b_', '<em>b</em>'], ['`b`', '<code>b</code>'], ['~~b~~', '<s>b</s>']];
  const spots = [[2, '', ' c', (b) => `A ${b} cparagraph with`], [11, ' ', ' c', (b) => `A paragraph ${b} c with`], [0, '', ' c', (b) => `${b} cA paragraph with`], [2, '', ', c ', (b) => `A ${b}, c paragraph with`]];
  for (const [typed, html] of marks) {
    for (const [offset, before, after, want] of spots) {
      await caret(offset);
      await typeKeys(page, before + typed + after);
      assert.equal(await line(), PARAGRAPH.replace('A paragraph with', want(html)), `${before}${typed}${after} at ${offset}`);
      while ((await page.evaluate(`window.BeesonEditor.state('edit.undo')`)).enabled) await undo(page);
      assert.equal(await render(page), page.source);
    }
  }
});

test('two spans of the same mark typed one after the other are written as two elements', async (t) => {
  const page = await load(t);
  await typeKeys(page, ' **a****b**');
  assert.equal(await render(page), page.source.replace(PARAGRAPH, appended(' <strong>a</strong><strong>b</strong>')));
});

test('one undo gives back the marks as typed, and a second takes back the typing', async (t) => {
  const page = await load(t);
  await typeKeys(page, ' **bold**');
  assert.equal(await render(page), page.source.replace(PARAGRAPH, appended(' <strong>bold</strong>')));
  assert.equal(await page.evaluate(`window.BeesonEditor.state('edit.undo').label`), 'Undo Markdown');
  await undo(page);
  await sleep(100);
  assert.equal(await render(page), page.source.replace(PARAGRAPH, appended(' **bold**')));
  await undo(page);
  await sleep(100);
  assert.equal(await render(page), page.source);
});

test('the marks are left as typed inside inline code and with Markdown Formatting off', async (t) => {
  const page = await load(t);
  await page.evaluate(`(() => {
    const code = document.querySelector('.reveal section.present > p code');
    const r = document.createRange();
    r.setStart(code.firstChild, 2);
    r.collapse(true);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  })()`);
  await typeKeys(page, '*a*');
  assert.equal(await render(page), page.source.replace('<code>code</code>', '<code>co*a*de</code>'));
  await exec(page, 'text.smart.markdown');
  t.after(() => page.evaluate(`localStorage.removeItem('beeson-edit-smart-markdown')`).catch(() => {}));
  assert.equal(await page.evaluate(`window.BeesonEditor.state('text.smart.markdown').checked`), false);
  await page.evaluate(`(() => {
    const p = document.querySelector('.reveal section.present > p');
    const r = document.createRange();
    r.selectNodeContents(p);
    r.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  })()`);
  await typeKeys(page, ' *b*');
  assert.ok((await render(page)).includes('inline. *b*</p>'));
});
