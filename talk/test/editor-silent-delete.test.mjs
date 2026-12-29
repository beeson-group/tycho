import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { editorPage, frames, press, render, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-silent-delete.html';
const SOURCE = readFileSync(DECK, 'utf8');

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

async function open(t, id, select) {
  const page = await editorPage(browser, { deck: DECK, text: SOURCE, query: 'edit&still&edit-platform=other', page: { width: 1200, height: 760 } });
  t.after(() => page.close().catch(() => {}));
  await page.evaluate(`(() => {
    const host = document.getElementById('${id}');
    Reveal.slide([...document.querySelectorAll('.reveal .slides > section')].indexOf(host.closest('section')));
    host.focus({ preventScroll: true });
    const p = [...host.querySelectorAll('p')];
    getSelection().setBaseAndExtent(${select});
    return true;
  })()`);
  await frames(page);
  return page;
}

const status = (page) => page.evaluate('(({ dirty, undo }) => ({ dirty, undo }))(window.BeesonEditor.status())');

for (const [name, id, key, select] of [
  ['Delete at the end of a paragraph before loose text', 'heading', 'Delete', 'p[0], p[0].childNodes.length, p[0], p[0].childNodes.length'],
  ['Backspace at the start of loose text behind a paragraph', 'heading', 'Backspace', 'p[0].nextSibling, 0, p[0].nextSibling, 0'],
  ['Delete at the end of a paragraph before a list', 'list', 'Delete', 'p[0], p[0].childNodes.length, p[0], p[0].childNodes.length'],
  ['Backspace on a selection up to the paragraph of an inner quote', 'image', 'Backspace', 'p[0], 0, p[1], 0'],
])
  test(`${name} can be undone`, { timeout: 60_000 }, async (t) => {
    const page = await open(t, id, select);
    await press(page, key);
    await frames(page);
    const edited = await render(page);
    assert.notEqual(edited, SOURCE);
    assert.deepEqual(await status(page), { dirty: true, undo: true });
    await undo(page);
    assert.equal(await render(page), SOURCE);
    await page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
    assert.equal(await render(page), edited);
  });

test('Backspace on a selection up to the next list item leaves this item in its place', { timeout: 60_000 }, async (t) => {
  const page = await open(t, 'one', 'host.firstChild, 2, host.nextElementSibling, 1');
  await press(page, 'Backspace');
  await frames(page);
  assert.ok((await render(page)).includes('<li id="next">\\(b\\) two</li>'));
  await undo(page);
  assert.equal(await render(page), SOURCE);
});

test('Backspace where nothing can be deleted leaves the file without unsaved changes', { timeout: 60_000 }, async (t) => {
  const page = await open(t, 'heading', 'p[0].parentNode.firstChild, 0, p[0].parentNode.firstChild, 0');
  await press(page, 'Backspace');
  await frames(page);
  assert.equal(await render(page), SOURCE);
  assert.deepEqual(await status(page), { dirty: false, undo: false });
});

const END = 'p[0], p[0].childNodes.length, p[0], p[0].childNodes.length';
for (const [name, id, select, keys, steps] of [
  ['a letter, Home, Backspace, and Undo', 'break', 'p[0].firstChild, 0, p[0].firstChild, 0', ['w', 'Home', 'Backspace', 'Mod+z'], 0],
  ['Delete and Undo', 'list', END, ['Delete', 'Mod+z'], 0],
  ['Delete and Enter', 'heading', END, ['Delete', 'Enter'], 2],
  ['Backspace on a selection, Home, and Backspace', 'image', 'p[0], 0, p[1], 0', ['Backspace', 'Home', 'Backspace'], 1],
])
  test(`${name} without a pause between the keys can be undone`, { timeout: 60_000 }, async (t) => {
    const page = await open(t, id, select);
    await Promise.all(keys.map((key) => (key === 'w' ? typeKeys(page, key) : press(page, key))));
    await frames(page);
    for (let k = 0; k < steps; k++) {
      assert.notEqual(await render(page), SOURCE);
      await undo(page);
    }
    assert.equal(await render(page), SOURCE);
    assert.equal((await status(page)).undo, false);
  });
