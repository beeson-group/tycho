import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage, frames, render, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-selected-blocks.html';
const SOURCE = readFileSync(DECK, 'utf8');
const COMMANDS = [
  ['bold', 'text.bold', '<strong>', '</strong>'],
  ['a color', 'text.tone.accent', '<span class="tone-accent">', '</span>'],
];

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const exec = (page, id) => page.evaluate(`(window.BeesonEditor.exec('${id}'), true)`).then(() => frames(page));

async function open(t, id, from, to) {
  const page = await editorPage(browser, { deck: DECK, text: SOURCE, query: 'edit&still&edit-platform=other', page: { width: 1200, height: 760 } });
  t.after(() => page.close().catch(() => {}));
  await page.evaluate(`(() => {
    const host = document.querySelector('.reveal #${id}');
    const slides = [...document.querySelectorAll('.reveal .slides > section')];
    const at = slides.indexOf(host.closest('section'));
    for (const i of [at, 0, at]) Reveal.slide(i);
    host.focus({ preventScroll: true });
    const point = (at) => {
      if (Array.isArray(at)) return [at[0] ? host.querySelector(at[0]) : host, at[1]];
      const word = at.replace('|', '');
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      while (!walker.nextNode().data.includes(word));
      return [walker.currentNode, walker.currentNode.data.indexOf(word) + at.indexOf('|')];
    };
    getSelection().setBaseAndExtent(...point(${JSON.stringify(from)}), ...point(${JSON.stringify(to)}));
    return true;
  })()`);
  await frames(page);
  return page;
}

async function changes(page, command, want) {
  await exec(page, command);
  assert.equal(await render(page), want);
  await undo(page);
  assert.equal(await render(page), SOURCE);
  await page.evaluate('window.BeesonEditor.redo()');
  assert.equal(await render(page), want);
}

const STEP = '<span class="fragment" id="s2" data-fragment-index="3">';
const REST = '<span class="fragment" data-fragment-index="3">';

for (const [name, id, from, to, before_, after_] of [
  ['the last item of a nested list before words', 'nested', '|two', '|three', 'two', '{two}'],
  ['the last item of a nested list before a formula', 'formula', '|two', ['li', 2], 'two', '{two}'],
  ['the first item of a nested list, from the end of the item around it', 'into', 'one|', 'two|', 'two', '{two}'],
  ['an item with only a formula and a part of the next item', 'only', ['li', 0], 'one|', '<li>\\(a\\)</li><li>one', '<li>{\\(a\\)}</li><li>{one}'],
  ['words, a formula, and an image, each alone in a paragraph', 'alone', ['', 0], ['', 3], '<p>one</p><p>\\[a\\]</p><p><img src="../../brand/favicon-32x32.png" alt="x"></p>', '<p>{one}</p><p>{\\[a\\]}</p><p>{<img src="../../brand/favicon-32x32.png" alt="x">}</p>'],
  ['words and the citation behind them', 'cite', '|one', 'two|', 'one <cite>two</cite>', '{one <cite>two</cite>}'],
  ['words behind a citation, from its end', 'behind', 'two|', 'three|', ' three', '{ three}'],
  ['words before a citation, to its start', 'behind', '|one', '|two', 'one ', '{one }'],
  ['a marked word and the words behind it', 'mark', '|one', 'two|', '<mark>one</mark> two', '{<mark>one</mark> two}'],
  ['two paragraphs with a step at each edge', 'steps', '|one', 'four|', '<p><span class="fragment" id="s1" data-fragment-index="3">one</span> two</p><p>three <span class="fragment">four</span></p>', '<p>{<span class="fragment" id="s1" data-fragment-index="3">one</span> two}</p><p>{three <span class="fragment">four</span>}</p>'],
  ['a step and the words behind it', 'split', '|two', 'four|', `${STEP}two three</span> four`, `{${STEP}two three</span> four}`],
  ['a step and the words before it', 'split', '|one', 'three|', `one ${STEP}two three</span>`, `{one ${STEP}two three</span>}`],
  ['the second part of a step and the words behind it', 'split', '|three', 'four|', `${STEP}two three</span> four`, `${STEP}two </span>{${REST}three</span> four}`],
  ['the first part of a step and the words before it', 'split', '|one', 'two|', `one ${STEP}two three</span>`, `{one ${REST}two</span>}${STEP} three</span>`],
  ['words and a video that was displayed', 'film', ['', 0], ['', 2], '<p>one</p><p><video src="zz.mp4" width="40"></video></p>', '<p>{one}</p><p>{<video src="zz.mp4" width="40"></video>}</p>'],
])
  for (const [what, command, start, end] of COMMANDS)
    test(`${what} on ${name}`, { timeout: 60_000 }, async (t) => {
      const page = await open(t, id, from, to);
      const line = SOURCE.split('\n').find((l) => l.includes(`<blockquote id="${id}">`));
      assert.ok(line.includes(before_));
      const want = line.replace(before_, () => after_.replaceAll('{', start).replaceAll('}', end));
      await changes(page, command, SOURCE.replace(line, () => want));
    });
