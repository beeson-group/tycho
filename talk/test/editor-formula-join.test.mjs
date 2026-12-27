import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage, frames, press, render, state, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-formula-join.html';
const SOURCE = readFileSync(DECK, 'utf8');
const NOTES = 'aside.notes p';
const QUOTE = 'blockquote p';

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

async function open(t) {
  const page = await editorPage(browser, { deck: DECK, query: 'edit&still&edit-platform=other', page: { width: 1600, height: 1000 } });
  t.after(() => page.close().catch(() => {}));
  if (!(await state(page, 'view.notes')).checked) await page.evaluate(`Promise.resolve(window.BeesonEditor.exec('view.notes')).then(() => true)`);
  return page;
}

async function caret(page, selector, k, end = false) {
  await page.evaluate(`(() => {
    const p = document.querySelectorAll('.reveal section.present ${selector}')[${k}];
    p.closest('[contenteditable="true"]').focus({ preventScroll: true });
    getSelection().selectAllChildren(p);
    getSelection().${end ? 'collapseToEnd' : 'collapseToStart'}();
    return true;
  })()`);
  await frames(page);
}

const tex = (html) => html.match(/\\\(.*?\\\)|\\\[.*?\\\]/gs);

for (const [what, selector, k, end, keys, { typed = '', cut } = {}] of [
  ['Backspace at the start of a paragraph of the notes', NOTES, 1, false, ['Backspace'], { cut: '</p><p>Angle' }],
  ['Backspace at the start of a paragraph behind one that ends with a formula', NOTES, 3, false, ['Backspace'], { cut: '</p><p>End' }],
  ['Delete at the end of a paragraph of the notes', NOTES, 0, true, ['Delete'], { cut: '</p><p>Angle' }],
  ['Backspace at the start of a paragraph of a quote', QUOTE, 1, false, ['Backspace'], { cut: '</p>\n    <p>Mass' }],
  ['Delete at the end of a paragraph of a quote', QUOTE, 0, true, ['Delete'], { cut: '</p>\n    <p>Mass' }],
  ['Backspace of a selection over two paragraphs', NOTES, 1, false, ['Shift+ArrowLeft', 'Backspace']],
  ['a letter typed over a selection of two paragraphs', NOTES, 1, false, ['Shift+ArrowLeft'], { typed: 'w' }],
]) {
  test(`${what} keeps the formulas, and an undo restores the paragraphs`, { timeout: 60_000 }, async (t) => {
    const page = await open(t);
    await caret(page, selector, k, end);
    for (const key of keys) await press(page, key);
    await typeKeys(page, typed);
    await frames(page);
    const joined = await render(page);
    assert.equal(joined.split('<p>').length, SOURCE.split('<p>').length - 1, `the paragraphs are not joined: ${joined}`);
    assert.deepEqual(tex(joined), tex(SOURCE));
    assert.ok(!joined.includes('mjx-'), joined);
    if (cut) assert.equal(joined, SOURCE.replace(cut, cut.split('<p>')[1]));
    while ((await page.evaluate('window.BeesonEditor.status()')).undo) await undo(page);
    assert.equal(await render(page), SOURCE);
  });
}
