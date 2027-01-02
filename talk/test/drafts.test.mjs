import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { byteExact, clickText, editorPage, frames, press, state } from './helpers/editor.mjs';

const DECK = 'test/pages/drafts.html';
const FINISHED = '<section>\n      <h2>A finished slide</h2>';
const LAST = '<section>\n      <h2>The last slide</h2>';

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

async function open(t, { platform = 'mac', theme = 'dark', page } = {}) {
  const p = await editorPage(browser, { deck: DECK, query: `edit&still&theme=${theme}&edit-platform=${platform}`, page });
  t.after(() => p.close());
  return p;
}

const js = (v) => JSON.stringify(v);
const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${arg}`})`);
const chipsIn = (rows) => `[...document.querySelectorAll('${rows}')].map((r) => !!r.querySelector('.beeson-draft-chip')?.getClientRects().length)`;

async function showNavigator(page) {
  await page.evaluate(`document.documentElement.classList.contains('beeson-nav') || window.BeesonEditor.exec('view.navigator')`);
  await page.waitFor(`document.querySelectorAll('.beeson-edit-nav .row').length === 4`);
}

async function row(page, n, modifiers = '') {
  const at = await page.evaluate(`(() => {
    const r = document.querySelectorAll('.beeson-edit-nav .row')[${n}];
    r.scrollIntoView({ block: 'nearest' });
    const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  })()`);
  await clickText(page, at, { modifiers });
  await frames(page);
}

for (const platform of ['mac', 'other']) {
  test(`Set as Draft, and its key on a Mac, write data-draft on every selected slide as one change of the history, and show its state (${platform})`, { timeout: 120000 }, async (t) => {
    const page = await open(t, { platform });
    await showNavigator(page);
    await row(page, 0);
    await exec(page, 'slide.selectAll');
    assert.equal((await state(page, 'slide.draft')).checked, false);
    await exec(page, 'slide.draft');
    await byteExact(page, [[FINISHED, FINISHED.replace('<section>', '<section data-draft>')], [LAST, LAST.replace('<section>', '<section data-draft>')]]);
    assert.deepEqual(await state(page, 'slide.draft'), { id: 'slide.draft', label: 'Set as Draft', enabled: true, checked: true });
    await page.waitFor(`${js([true, true, false, true])}.join() === ${chipsIn('.beeson-edit-nav .row')}.join()`);
    assert.equal((await state(page, 'edit.undo')).label, 'Undo Set as Draft');
    await page.evaluate('window.BeesonEditor.undo()');
    await byteExact(page);
    await row(page, 1);
    if (platform === 'mac') await press(page, 'Mod+Alt+Shift+D');
    else await exec(page, 'slide.draft');
    await page.waitFor(`!document.querySelectorAll('.reveal .slides > section')[1].hasAttribute('data-draft')`);
    assert.equal((await state(page, 'slide.draft')).checked, false);
    assert.doesNotMatch(await page.evaluate('window.BeesonEditor.render()'), /<section data-draft>\n {6}<h2>A {3}draft/);
    assert.deepEqual(page.errors, []);
  });
}

