import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { byteExact, click, clickText, drag, editorPage, frames, press, type, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-triple-click.html';
const bold = (words) => `<strong>${words}</strong>`;

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const pointOn = (page, word) => page.evaluate(`(() => {
  const walker = document.createTreeWalker(document.querySelector('section.present'), NodeFilter.SHOW_TEXT);
  while (walker.nextNode().data.trim() !== ${JSON.stringify(word)});
  const range = document.createRange();
  range.selectNodeContents(walker.currentNode);
  const { left, width, top, height } = range.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2, width };
})()`);

const KEYS = { bold: (page) => press(page, 'Mod+b'), italic: (page) => press(page, 'Mod+i') };
const exec = (id) => (page) => page.evaluate(`void window.BeesonEditor.exec('${id}')`);
const link = async (page) => {
  await exec('text.link')(page);
  await frames(page);
  await type(page, 'https://a.org');
  await press(page, 'Enter');
};

const CASES = [
  ['an item of a list in a quote', 'two', KEYS.bold, ['two', bold('two')]],
  ['the first item of a list in a quote', 'one', KEYS.italic, ['one', '<em>one</em>']],
  ['the last item of a list in a quote', 'three', KEYS.bold, ['three', bold('three')]],
  ['a paragraph of a quote', 'four', KEYS.bold, ['four', bold('four')]],
  ['the last paragraph of a quote', 'five', KEYS.bold, ['five', bold('five')]],
  ['a paragraph of the slide', 'six', KEYS.bold, ['six', bold('six')]],
  ['an item with a list in it', 'eight', KEYS.bold, ['eight', bold('eight')]],
  ['an item that ends with a formula', 'ten', KEYS.bold, ['ten \\(a\\)', bold('ten \\(a\\)')]],
  ['words before a list in a quote', 'twelve', KEYS.bold, ['twelve', bold('twelve')]],
  ['an item, with a color', 'two', exec('text.tone.accent'), ['two', '<span class="tone-accent">two</span>']],
  ['an item, with a link', 'two', link, ['two', '<a href="https://a.org">two</a>']],
];

const redo = (page) => page.evaluate('window.BeesonEditor.redo()');

async function changes(page, change, edits) {
  await change(page);
  await frames(page);
  await byteExact(page, edits);
  await undo(page);
  await byteExact(page);
  await redo(page);
  await byteExact(page, edits);
  assert.deepEqual(page.errors, []);
}

async function open(t, slide = 0) {
  const page = await editorPage(browser, { deck: DECK, page: { width: 1600, height: 1000 } });
  t.after(() => page.close().catch(() => {}));
  await page.evaluate(`Reveal.slide(${slide})`);
  await frames(page);
  return page;
}

for (const [name, word, change, [from, to]] of CASES)
  test(`three clicks select ${name}, and only its words are changed`, async (t) => {
    const page = await open(t, ['eight', 'ten', 'twelve'].includes(word) ? 1 : 0);
    await clickText(page, await pointOn(page, word));
    await click(page, await pointOn(page, word), { count: 3 });
    await changes(page, change, [[`>${from}<`, `>${to}<`]]);
  });

for (const [name, slide, first, last, whole] of [
  ['two whole items', 0, 'one', 'two', 'one'],
  ['two whole items, one of which ends with a formula,', 1, 'ten', 'eleven', 'ten \\(a\\)'],
])
  test(`${name} are bold, and no item is added`, async (t) => {
    const page = await open(t, slide);
    await clickText(page, await pointOn(page, first));
    const [from, to] = [await pointOn(page, first), await pointOn(page, last)];
    await drag(page, { x: from.x - from.width / 2, y: from.y }, { dx: (from.width + to.width) / 2 + 9, dy: to.y - from.y });
    await changes(page, KEYS.bold, [[`>${whole}<`, `>${bold(whole)}<`], [`>${last}<`, `>${bold(last)}<`]]);
  });

test('bold is taken off after three clicks on a bold item', async (t) => {
  const page = await open(t);
  await clickText(page, await pointOn(page, 'two'));
  await click(page, await pointOn(page, 'two'), { count: 3 });
  await KEYS.bold(page);
  await click(page, await pointOn(page, 'two'), { count: 3 });
  await KEYS.bold(page);
  await byteExact(page);
});
