import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames, press } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-184-frames.html';
const PARAGRAPH = '.reveal section.present p.plain';
const MENUS = ['File', 'Edit', 'Insert', 'Slide', 'Format', 'Arrange', 'View', 'Play', 'Help'];
const HOST = 'window.BeesonEditorHost = { menuBar: true }; window.told = []; document.addEventListener("beeson:menu-bar", (ev) => window.told.push(ev.detail));';

const FLAT = `((items) => {
  const walk = (list) => list.flatMap((e) => (e.separator ? [] : [e, ...walk(e.submenu ?? [])]));
  return walk(items);
})`;
const all = (page) => page.evaluate(`${FLAT}(BeesonEditor.menuBar.read())`);
const entry = async (page, id) => (await all(page)).find((e) => e.id === id);

const COPY = `(() => {
  let bar = null;
  for (const detail of told) {
    if (detail.bar) bar = structuredClone(detail.bar);
    else for (const change of detail.changes) Object.assign(${FLAT}(bar).find((e) => e.id === change.id && e.arg === change.arg), change);
  }
  return bar;
})()`;
const agreed = (page, what) => page.waitFor(`JSON.stringify(${COPY}) === JSON.stringify(BeesonEditor.menuBar.read())`, 5000)
  .catch((error) => assert.fail(`${what}: the host does not have the state of the menu bar, ${error.message.split('\n')[0].slice(0, 80)}`));

const ROWS = `((menu) => [...menu.children].map((el) => (el.matches('.rule') ? '-' : [
  el.querySelector('.label').textContent,
  el.getAttribute('aria-disabled') !== 'true',
  el.hasAttribute('aria-checked') ? el.getAttribute('aria-checked') === 'true' : null,
  el.getAttribute('aria-haspopup') === 'menu',
])))`;
const rowsOf = (entries) => entries.map((e) => (e.separator ? '-' : [e.label, e.enabled, e.checked, !!e.submenu]));

describe('the menu bar as data', () => {
  let browser;
  before(async () => {
    browser = await launch();
  });
  after(() => browser?.close());

  const open = async (t, { platform = 'mac', client = '', deck = DECK } = {}) => {
    const page = await editorPage(browser, { deck, query: `edit&still&edit-platform=${platform}`, page: { width: 1440, height: 900 }, client });
    t.after(() => page.close());
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    return page;
  };
  const hosted = (t, options) => open(t, { client: HOST, ...options });

  test('the menus of the page show the entries of the data with their state', async (t) => {
    const page = await open(t);
    await click(page, PARAGRAPH);
    await frames(page);
    for (const [i, menu] of (await page.evaluate('BeesonEditor.menuBar.read()')).entries()) {
      await click(page, `.beeson-edit-menubar [role=menuitem]:nth-child(${i + 1})`);
      const shown = await page.evaluate(`${ROWS}(document.querySelector('.beeson-edit-menu'))`.replace('[...menu.children]', `[...menu.querySelectorAll(':scope > .item, :scope > .item ~ .rule')]`));
      assert.deepEqual(shown, rowsOf(menu.submenu), menu.label);
      if (menu.label === 'Insert') {
        const at = menu.submenu.findIndex((e) => e.label === 'Theorem');
        for (let n = 0; n <= at; n++) await press(page, 'ArrowDown');
        await press(page, 'ArrowRight');
        assert.deepEqual(await page.evaluate(`${ROWS}([...document.querySelectorAll('.beeson-edit-menu')].at(-1))`), rowsOf(menu.submenu[at].submenu));
        await press(page, 'Escape');
      }
      await press(page, 'Escape');
    }
    assert.deepEqual(page.errors, []);
  });

  test('a page whose host has the menu bar does not show its own, and the other parts of the title row stay in place', async (t) => {
    const places = (page) => page.evaluate(`['.beeson-edit-titlebar', '.beeson-edit-titlebar .right', '.beeson-edit-titlebar .autosave', '.beeson-edit-top', '.beeson-edit-nav', '.reveal', '.beeson-edit-inspector'].map((s) => {
      const r = document.querySelector(s).getBoundingClientRect();
      return [s, r.left, r.top, r.width, r.height];
    })`);
    const [own, other] = [await open(t), await hosted(t)];
    assert.equal(await own.evaluate(`document.querySelectorAll('.beeson-edit-menubar [role=menuitem]').length`), MENUS.length);
    assert.equal(await other.evaluate(`document.querySelectorAll('.beeson-edit-menubar').length`), 0);
    assert.deepEqual(await places(other), await places(own));
    await press(other, 'F6');
    assert.equal(await other.evaluate(`!!document.activeElement.closest('.beeson-edit-nav, .beeson-edit-side, .beeson-edit-inspector')`), true);
    assert.deepEqual(other.errors, []);
  });

  test('the host has the state of each entry after commands, keys, and clicks', async (t) => {
    const page = await hosted(t, { deck: 'test-deck.html' });
    const run = (id, arg) => page.evaluate(`BeesonEditor.menuBar.run(${JSON.stringify(id)}, ${JSON.stringify(arg)})`);
    await agreed(page, 'load');
    const commands = [
      'edit.spelling', 'text.smart.quotes', 'view.navigator', 'view.navigator', 'view.steps', 'view.notes', 'shell.format', 'view.slideDark', 'zoom.in', 'zoom.fit', 'slide.new', 'slide.hide', 'insert.text',
      'selection.clear', 'selection.all', 'arrange.toggleLock', 'arrange.toggleLock', 'slide.transition.push', 'navigate.next', 'navigate.last', 'view.lightTable', 'view.lightTable', 'help.keys',
    ];
    for (const id of commands) {
      assert.ok(await entry(page, id), `${id} is not in the menu bar`);
      await run(id);
      await agreed(page, id);
    }
    assert.equal(await page.evaluate(`document.querySelector('dialog.beeson-edit-keys').open`), true);
    assert.deepEqual((await all(page)).filter((e) => e.enabled && !e.role && !e.submenu).map((e) => e.id), [], 'an entry is enabled behind a modal dialog');
    await press(page, 'Escape');
    await agreed(page, 'the closed dialog');
    await press(page, 'Mod+F');
    await agreed(page, 'Find');
    await click(page, '.beeson-find .close');
    await agreed(page, 'the closed Find');
    await click(page, '.beeson-edit-nav .row:nth-child(2)');
    await agreed(page, 'a click in the Navigator');
    await click(page, '.beeson-edit-inspector [role=tab]:nth-child(2)');
    await agreed(page, 'a tab of the Format column');
    await click(page, '.beeson-edit-titlebar .autosave');
    await agreed(page, 'Autosave');
    assert.deepEqual(page.errors, []);
  });

  test('a command of the host runs with its argument, and its failure is shown', async (t) => {
    const page = await hosted(t);
    const lemma = (await all(page)).find((e) => e.id === 'insert.theorem' && e.label === 'Lemma');
    await page.evaluate(`BeesonEditor.menuBar.run(${JSON.stringify(lemma.id)}, ${JSON.stringify(lemma.arg)})`);
    await frames(page);
    assert.equal(await page.evaluate(`document.querySelectorAll('.reveal section.present p.theorem[data-kind="lemma"]').length`), 1);
    await page.evaluate(`BeesonEditorShell.define({ id: 'test.fails', label: 'Fails', run: async () => { throw new Error('The command failed'); } })`);
    await page.evaluate(`BeesonEditor.menuBar.run('test.fails')`);
    assert.match(await page.evaluate('BeesonEditor.status().message'), /The command failed/);
    await page.evaluate(`BeesonEditor.exec('help.keys')`);
    const source = await page.evaluate('BeesonEditor.render()');
    await page.evaluate(`BeesonEditor.menuBar.run('slide.new')`);
    assert.equal(await page.evaluate('BeesonEditor.render()'), source, 'a command of the host changed the deck behind a modal dialog');
  });
});
