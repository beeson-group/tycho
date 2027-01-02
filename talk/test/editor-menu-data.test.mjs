import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { click, editorPage, frames, press } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-184-frames.html';
const PARAGRAPH = '.reveal section.present p.plain';
const MENUS = ['File', 'Edit', 'Insert', 'Slide', 'Format', 'Arrange', 'View', 'Play', 'Help'];
const HOST = 'window.BeesonEditorHost = { menuBar: true }; window.told = []; document.addEventListener("beeson:menu-bar", (ev) => window.told.push(ev.detail));';
const TOLD = 1000;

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
const pause = (page, ms = TOLD) => page.evaluate(`new Promise((done) => setTimeout(() => done(true), ${ms}))`);
const clear = (page) => page.evaluate('(told.length = 0, true)');

const COUNTED = `(window.counted = 0, BeesonEditorShell.define({
  id: 'test.counted', label: 'Counted', menu: { bar: 'Help', group: 'test', order: 99 }, enabled: () => { window.counted++; return true; }, run() {},
}), true)`;

const ROWS = `((menu) => [...menu.children].map((el) => (el.matches('.rule') ? '-' : [
  el.querySelector('.label').textContent,
  el.getAttribute('aria-disabled') !== 'true',
  el.hasAttribute('aria-checked') ? el.getAttribute('aria-checked') === 'true' : null,
  el.getAttribute('aria-haspopup') === 'menu',
])))`;
const rowsOf = (entries) => entries.map((e) => (e.separator ? '-' : [e.label, e.enabled, e.checked, !!e.submenu]));

const ACCELERATORS = {
  mac: {
    'text.bold': 'Command+B', 'edit.redo': 'Command+Shift+Z', 'edit.paste': 'Command+V', 'edit.pasteAndMatchStyle': 'Command+Alt+Shift+V', 'slide.new': 'Control+M',
    'text.indent': 'Command+]', 'text.clear': 'Command+\\', 'slide.moveUp': 'Alt+Up', 'file.presentStart': 'Command+Shift+Return',
  },
  other: { 'text.bold': 'Control+B', 'edit.redo': 'Control+Y', 'edit.paste': 'Control+V', 'slide.moveUp': 'Alt+Up', 'play.presenter': 'Alt+Return' },
};
const PLAIN = ['element.delete', 'help.keys', 'navigate.first', 'navigate.goTo', 'navigate.last', 'navigate.next', 'navigate.previous', 'view.slideDark'];
const SHOWN_ONLY = { mac: PLAIN, other: [...PLAIN, 'text.indent', 'text.outdent', 'zoom.fit'] };
const GRAMMAR = /^((Command|Control|Alt|Shift|Meta)\+)*([A-Z0-9]|F\d\d?|Plus|Space|Tab|Backspace|Delete|Return|Up|Down|Left|Right|Home|End|PageUp|PageDown|Escape|[!-/:-@[-`{-~])$/;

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

  for (const platform of ['mac', 'other']) {
    test(`the data is plain, each entry has its own identifier and argument, and each key has the form of Electron (${platform})`, async (t) => {
      const page = await open(t, { platform });
      assert.equal(await page.evaluate('JSON.stringify(structuredClone(BeesonEditor.menuBar.read())) === JSON.stringify(BeesonEditor.menuBar.read())'), true);
      assert.deepEqual(await page.evaluate('BeesonEditor.menuBar.read().map((menu) => menu.label)'), MENUS);
      const entries = await all(page);
      const names = entries.map((e) => JSON.stringify([e.id, e.arg]));
      assert.deepEqual(names.filter((name, i) => names.indexOf(name) !== i), []);
      assert.deepEqual(entries.filter((e) => e.accelerator && !GRAMMAR.test(e.accelerator)), []);
      assert.deepEqual(entries.filter((e) => e.registerAccelerator === false).map((e) => e.id).sort(), SHOWN_ONLY[platform].toSorted());
      for (const [id, accelerator] of Object.entries(ACCELERATORS[platform])) assert.equal(entries.find((e) => e.id === id)?.accelerator, accelerator, id);
    });
  }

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

  test('the entries that the system handles have a role, and the commands of the editor replace Undo, Redo, and Select All on a slide', async (t) => {
    const page = await open(t);
    const roles = async () => Object.fromEntries((await all(page)).filter((e) => e.role).map((e) => [e.id, [e.role, e.byRole]]));
    const system = { 'edit.cut': ['cut', true], 'edit.copy': ['copy', true], 'edit.paste': ['paste', true] };
    const editor = { 'edit.undo': ['undo', false], 'edit.redo': ['redo', false], ...system, 'selection.all': ['selectAll', false] };
    assert.deepEqual(await roles(), editor);
    await click(page, PARAGRAPH);
    await click(page, PARAGRAPH);
    await frames(page);
    assert.equal(await page.evaluate(`!!document.activeElement.closest('p.plain')`), true);
    assert.deepEqual(await roles(), editor);
    await press(page, 'Mod+F');
    await page.waitFor(`document.activeElement.matches('input')`);
    assert.deepEqual(await roles(), { 'edit.undo': ['undo', true], 'edit.redo': ['redo', true], ...system, 'selection.all': ['selectAll', true] });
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

  test('the host is told the whole menu bar at the load, at the focus, and after the change of a label, and otherwise only the entries that changed', async (t) => {
    const page = await hosted(t);
    await page.waitFor('told.length > 0');
    assert.deepEqual(await page.evaluate('told[0].bar.map((menu) => menu.label)'), MENUS);
    await agreed(page, 'load');
    await pause(page);
    await clear(page);
    await click(page, PARAGRAPH);
    await page.waitFor('told.length > 0');
    const [{ bar, changes }] = await page.evaluate('told');
    assert.equal(bar, undefined);
    assert.deepEqual(changes.find((c) => c.id === 'arrange.toggleLock'), { id: 'arrange.toggleLock', enabled: true, checked: false });
    assert.deepEqual(changes.filter((c) => ['help.keys', 'view.navigator', 'zoom.in'].includes(c.id)), []);
    await pause(page);
    await clear(page);
    await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await page.waitFor('told.length > 0');
    assert.deepEqual(await page.evaluate('told.map((d) => Object.keys(d))'), [['bar']]);
    await clear(page);
    await page.evaluate(`BeesonEditor.exec('arrange.toggleLock')`);
    await page.waitFor('told.length > 0');
    assert.deepEqual(await page.evaluate('told.map((d) => Object.keys(d))'), [['bar']]);
    assert.equal((await page.evaluate(`${FLAT}(told[0].bar).find((e) => e.id === 'edit.undo')`)).label, 'Undo Lock');
    await pause(page);
    assert.equal(await page.evaluate('told.length'), 1);
    await agreed(page, 'Lock');
  });

  test('the detail of the event is read in the isolated world of a preload script', async (t) => {
    const page = await hosted(t);
    const { frameTree } = await page.send('Page.getFrameTree');
    const { executionContextId: contextId } = await page.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'preload' });
    const inWorld = async (expression) => (await page.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true })).result.value;
    assert.equal(await inWorld('typeof window.BeesonEditor'), 'undefined');
    const heard = inWorld(`new Promise((done) => document.addEventListener('beeson:menu-bar', (ev) => done(structuredClone(ev.detail)), { once: true }))`);
    await page.evaluate(`window.dispatchEvent(new Event('focus'))`);
    assert.deepEqual((await heard).bar, await page.evaluate('BeesonEditor.menuBar.read()'));
  });

  test('the state of the entries is not computed while a person types, and never for a page without a host', async (t) => {
    for (const client of [HOST, '']) {
      const page = await open(t, { client: client || 'window.told = [];' });
      await click(page, PARAGRAPH);
      await click(page, PARAGRAPH);
      await page.evaluate(COUNTED);
      await pause(page);
      await page.evaluate('(counted = 0, told.length = 0)');
      await page.evaluate(`document.addEventListener('keydown', () => { window.during = [counted, told.length]; }, true)`);
      for (const key of 'thestateisnotcomputed') {
        await press(page, key);
        await pause(page, 60);
      }
      assert.deepEqual(await page.evaluate('during'), [0, 0]);
      await pause(page);
      assert.deepEqual(await page.evaluate('[counted, told.length]'), client ? [1, 1] : [0, 0]);
    }
  });

  test('the whole text of the deck is not read again for the menu bar until it changes', async (t) => {
    const page = await open(t);
    await page.evaluate(`(() => {
      const whole = BeesonEditor.render().length / 2;
      const { matchAll } = String.prototype;
      window.reads = 0;
      String.prototype.matchAll = function (...args) { if (this.length > whole) window.reads++; return matchAll.apply(this, args); };
    })()`);
    const reads = () => page.evaluate('(reads = 0, BeesonEditor.menuBar.read(), BeesonEditor.menuBar.read(), reads)');
    assert.ok(await reads() <= 1);
    assert.equal(await reads(), 0);
    await page.evaluate(`BeesonEditor.exec('slide.new')`);
    assert.ok(await reads() <= 1);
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

  test('the host has the mode of the slide also when the slide changes after its command was reported', async (t) => {
    const page = await hosted(t);
    await agreed(page, 'load');
    const { checked } = await entry(page, 'view.slideDark');
    await page.evaluate(`(Beeson.theme.toggle(), true)`);
    assert.equal((await entry(page, 'view.slideDark')).checked, !checked);
    await agreed(page, 'the other mode of the slide');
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
