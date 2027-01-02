import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, editorPage, frames, press, render, saveAndReopen, state, typeKeys, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-removed-table-commands.html';
const SOURCE = readFileSync(DECK, 'utf8');
const REMOVED = {
  'table.sortAscending': 'Sort Ascending',
  'table.sortDescending': 'Sort Descending',
  'table.ruleBelow': 'Rule Below',
  'table.numbersRight': 'Numbers at the Right',
  'table.autoAlign': 'Auto-Align',
  'table.distributeRows': 'Distribute Rows Evenly',
  'table.distributeColumns': 'Distribute Columns Evenly',
  'table.fitRow': 'Resize Row to Fit Content',
  'table.fitColumn': 'Resize Column to Fit Content',
};
const KEYS = { mac: 'Alt+Mod+U', other: 'Alt+Shift+U' };
const [PLAIN, RULED, NUMBERS, TALL] = SOURCE.split('<section').slice(1).keys();
const PANEL = '#beeson-edit-panel-format';
const BARS = '.beeson-table-bars';
const DESKTOP = { width: 1600, height: 1000 };

let browser;
let server;
before(async () => {
  browser = await launch({ offline: false });
  server = await serve('.');
});
after(async () => {
  await browser?.close();
  server?.close();
});

const js = (v) => JSON.stringify(v);
const cell = (row, column) => `.reveal section.present tr:nth-child(${row}) > :nth-child(${column})`;
const slideTo = async (page, n) => {
  await page.evaluate(`Reveal.slide(${n})`);
  await frames(page);
};

const editor = async (t, { platform = 'other', slide = PLAIN } = {}) => {
  const page = await editorPage(browser, { deck: `${server.origin}/${DECK}`, text: SOURCE, query: `edit&still&edit-platform=${platform}`, page: DESKTOP, clear: true });
  t.after(() => page.close().catch(() => {}));
  await slideTo(page, slide);
  return page;
};

const show = async (t, { slide }) => {
  const page = await browser.newPage(DESKTOP);
  t.after(() => page.close().catch(() => {}));
  await page.goto(deckUrl(DECK, 'still'));
  await page.waitFor(deckSettled);
  await slideTo(page, slide);
  return page;
};

const KINDS = [
  ['a rule below a row', RULED, 'ruled', 'th, td', (s) => s.borderBottomStyle, ['solid', 'solid', 'solid', 'solid', 'none', 'none']],
  ['numbers at the right', NUMBERS, 'numbers', 'th, td', (s) => s.textAlign, ['left', 'right', 'left', 'right', 'left', 'right']],
  ['fixed heights of rows', TALL, 'tall', 'tr', (s, el) => el.offsetHeight, [90, 140, 140]],
];

for (const [name, slide, id, parts, read, expected] of KINDS) {
  test(`a table with ${name} is displayed as before in the show and in the editor`, async (t) => {
    for (const open of [show, editor]) {
      const page = await open(t, { slide });
      assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#${id} :is(${parts})')].map((el) => (${read})(getComputedStyle(el), el))`), expected);
      assert.deepEqual(page.errors, []);
    }
  });

  test(`a table with ${name} is written back byte for byte after another text is edited and saved, and is selected, moved, and deleted`, async (t) => {
    const page = await editor(t, { slide });
    const edit = [`Text beside ${id}`, `Text beside ${id}s`];
    await clickText(page, '.reveal section.present > p');
    await press(page, 'End');
    await typeKeys(page, 's');
    await page.waitFor(`window.BeesonEditor.render().includes('${edit[1]}<')`);
    await saveAndReopen(page);
    await byteExact(page, [edit]);
    const [markup] = new RegExp(`  <table id="${id}"[^]*?</table>\n`).exec(SOURCE);
    await click(page, cell(2, 1));
    await frames(page);
    await click(page, `${BARS} .round[title="Select Table"]`);
    await frames(page);
    assert.deepEqual(await page.evaluate('window.BeesonEditor.selection().map((el) => el.id)'), [id]);
    await press(page, 'ArrowRight');
    await byteExact(page, [edit, [markup, markup.replace(/^([^>]*)>/, '$1 style="translate: 1px 0px">')]]);
    await undo(page);
    await byteExact(page, [edit]);
    await press(page, 'Backspace');
    await byteExact(page, [edit, [markup, '']]);
    assert.deepEqual(page.errors, []);
  });
}

test('the removed commands are not commands of the editor, and the menus, the Format column, and the bars of a table do not have them', async (t) => {
  const page = await editor(t);
  for (const id of Object.keys(REMOVED)) await assert.rejects(state(page, id), new RegExp(`there is no command ${id.replaceAll('.', '\\.')}`));
  const opened = async (at) => {
    await click(page, at, { button: 'right' });
    await page.waitFor(`!!document.querySelector('.beeson-edit-menu')`);
    const labels = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item .label')].map((l) => l.textContent)`);
    await press(page, 'Escape');
    await frames(page);
    return labels;
  };
  await click(page, cell(2, 2));
  await frames(page);
  const menus = {
    'Format > Table': await page.evaluate(`window.BeesonEditorShell.menuItems('Format', 'Table').filter((i) => i.command).map((i) => window.BeesonEditor.state(i.command).label)`),
    'the menu of a cell': await opened(cell(2, 2)),
    'the menu of a column': await opened(`${BARS} .cols [data-index="1"]`),
    'the menu of a row': await opened(`${BARS} .rows [data-index="1"]`),
  };
  for (const [name, labels] of Object.entries(menus)) {
    assert.ok(labels.some((l) => l.startsWith('Delete ')), `${name}: ${labels.join(' | ')}`);
    assert.deepEqual(labels.filter((l) => Object.values(REMOVED).includes(l)), [], name);
  }
  if (!(await state(page, 'shell.format')).checked) await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
  await page.waitFor(`document.querySelector('${PANEL} [data-command="table.header"]')?.getBoundingClientRect().height > 0`);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${PANEL} [data-command]')].map((e) => e.dataset.command).filter((id) => ${js(Object.keys(REMOVED))}.includes(id))`), []);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${BARS} [title^="Drag to"]')].map((e) => e.title).filter((s, i, all) => all.indexOf(s) === i).sort()`), ['Drag to extend or shorten the selection', 'Drag to resize the column', 'Drag to resize the table']);
  assert.deepEqual(page.errors, []);
});

for (const [platform, keys] of Object.entries(KEYS)) {
  test(`the key of Auto-Align does not change a table with numbers (${platform})`, async (t) => {
    const page = await editor(t, { platform });
    await click(page, cell(2, 2));
    await frames(page);
    await click(page, `${BARS} .round[title="Select Table"]`);
    await press(page, keys);
    await frames(page);
    assert.equal(await render(page), SOURCE);
    assert.equal((await state(page, 'edit.undo')).enabled, false);
    assert.deepEqual(page.errors, []);
  });
}
