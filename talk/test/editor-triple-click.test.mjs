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
  ['an item that ends with italic words', 'seventy', KEYS.bold, ['seventy <em>eighty</em>', bold('seventy <em>eighty</em>')]],
  ['an item that is one step', 'hundred', KEYS.bold, ['<span class="fragment" data-fragment-index="0">hundred</span>', '<span class="fragment" data-fragment-index="0"><strong>hundred</strong></span>']],
  ['a paragraph that starts with a citation', 'delta', KEYS.bold, ['<cite>gamma</cite> delta', bold('<cite>gamma</cite> delta')]],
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
    const page = await open(t, { eight: 1, ten: 1, twelve: 1, seventy: 4, hundred: 4, delta: 3 }[word]);
    await clickText(page, await pointOn(page, word));
    await click(page, await pointOn(page, word), { count: 3 });
    await changes(page, change, [[`>${from}<`, `>${to}<`]]);
  });

for (const [name, slide, first, last, whole = first] of [
  ['two whole items', 0, 'one', 'two'],
  ['two whole items, one of which ends with a formula,', 1, 'ten', 'eleven', 'ten \\(a\\)'],
])
  test(`${name} are bold, and no item is added`, async (t) => {
    const page = await open(t, slide);
    await clickText(page, await pointOn(page, first));
    const [from, to] = [await pointOn(page, first), await pointOn(page, last)];
    await drag(page, { x: from.x - from.width / 2, y: from.y }, { dx: (from.width + to.width) / 2 + 9, dy: to.y - from.y });
    await changes(page, KEYS.bold, [[`>${whole}`, `>${bold(whole)}`], [`>${last}<`, `>${bold(last)}<`]]);
  });

const words = (...all) => all.map((word) => [word, bold(word)]);
const A = '<a href="https://a.org">';
const IMAGE = '<img src="../../brand/favicon-32x32.png" alt="x">';

for (const [name, word, change, edits, slide = 2] of [
  ['a nested list before a formula', 'fifteen', KEYS.bold, words('fourteen', 'fifteen', 'sixteen', '\\(b\\)')],
  ['a nested list before words', 'seventeen', KEYS.bold, words('seventeen', 'eighteen', 'nineteen')],
  ['a step at the start', 'thirty', KEYS.bold, [['<span class="fragment" data-fragment-index="0">twenty</span> thirty', bold('<span class="fragment" data-fragment-index="0">twenty</span> thirty')]]],
  ['a formula in a paragraph of its own', 'forty', link, [['<p>forty</p><p>\\[c\\]</p>', `<p>${A}forty</a></p><p>${A}\\[c\\]</a></p>`]]],
  ['a citation at the end', 'alpha', KEYS.bold, [['alpha <cite>beta</cite>', bold('alpha <cite>beta</cite>')]], 3],
  ['a step at the end', 'epsilon', KEYS.bold, [['epsilon <span class="fragment" data-fragment-index="0">zeta</span>', bold('epsilon <span class="fragment" data-fragment-index="0">zeta</span>')]], 3],
  ['words, a list, and a formula', 'eta', KEYS.bold, [['>eta', `>${bold('eta')}`], ['theta', bold('theta')], ['\\(e\\)', bold('\\(e\\)')]], 3],
  ['an image at the end', 'fifty', link, [[`fifty ${IMAGE}`, `${A}fifty ${IMAGE}</a>`]]],
])
  test(`Select All in a quote with ${name} keeps every item and step`, async (t) => {
    const page = await open(t, slide);
    await clickText(page, await pointOn(page, word));
    await press(page, 'Mod+a');
    await changes(page, change, edits);
  });

test('a formula that is all of an item is bold when it is selected from the start of the next item', async (t) => {
  const page = await open(t, 4);
  await clickText(page, await pointOn(page, 'sixty'));
  await press(page, 'Home');
  for (let k = 0; k < 2; k++) await press(page, 'Shift+ArrowLeft');
  await changes(page, KEYS.bold, [['\\(d\\)', bold('\\(d\\)')]]);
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
