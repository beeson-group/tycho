import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { center, click, editorPage, frames, press, render } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-locks.html';
const LEFT_OUT = [
  'file.open', 'file.save', 'file.saveAs', 'file.export.pdf', 'file.export.html', 'file.export.pptx', 'file.print',
  'insert.image', 'insert.video', 'insert.file',
  'file.present', 'file.presentStart', 'play.presenter', 'play.customizePresenter', 'play.rehearse',
  'arrange.toggleLock',
];
const SETTING = new RegExp([
  '^(slide\\.(new|width)\\.|text\\.(tone|style|align)\\.|text\\.list\\.(none|ul|ol)$|text\\.uncolor$|media\\.matchMode$)',
  '^(figure\\.(caption|invert|mode\\.\\w+)$|table\\.header$|line\\.|shape\\.(tone|fill|weight|corner|kind)\\.)',
].join('|'));

const ELEMENTS = [
  ['a heading', 'h2'],
  ['a paragraph', 'p.said'],
  ['a list', 'ul.listed li'],
  ['a theorem', 'p.theorem'],
  ['a formula', 'div.math'],
  ['a table', 'table.tabled td'],
  ['a code box', 'pre'],
  ['a figure', '.captioned img'],
  ['a caption', '.captioned figcaption'],
  ['a PDF figure', '.pdf img'],
  ['a plate of two images', '.left-image'],
  ['a child of a stack', '.r-stack .first p'],
  ['a TikZ figure', '.tikz'],
  ['a tycho viewer', 'tycho-viewer.lone'],
  ['a video', '.clip video'],
  ['a plot', '.plotted .plot'],
  ['a surface', '.surface'],
  ['a QR code', '.qr'],
  ['a shape', '.shape.loose p'],
  ['a line', 'svg.line'],
];
const WORDS = [
  ['words of a paragraph', 'p.said'],
  ['words of a cell', 'table.tabled td'],
];

const WITHOUT_WEBGL = `{
  const context = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return kind.startsWith('webgl') ? null : context.call(this, kind, ...rest); };
}`;
const IN_PAGE = `window.locks = {
  ids() {
    const walk = (items) => items.flatMap((i) => ('command' in i ? [i.command] : 'items' in i ? walk(typeof i.items === 'function' ? i.items() : i.items) : []));
    const bar = [...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].flatMap((m) => walk(BeesonEditorShell.menuItems(m.textContent.trim())));
    return [...new Set([...bar, ...app.commands.list().map((c) => c.id).filter((id) => ${SETTING}.test(id))])];
  },
  dialog: () => [...document.querySelectorAll('dialog, [role=dialog]')].some((el) => el.checkVisibility()),
  at: () => JSON.stringify([locks.dialog(), Reveal.getIndices().h, BeesonEditor.selection().map((el) => el.hasAttribute('data-locked')), !!document.querySelector('.beeson-table-bars .range'), document.activeElement?.isContentEditable ? getSelection().toString() : null]),
  async exec(id) {
    let over = false;
    const run = BeesonEditor.exec(id).finally(() => { over = true; });
    while (!over && !document.querySelector('dialog[open]')) await new Promise((d) => setTimeout(d));
    if (over) await run;
  },
  async show(selector) {
    BeesonEditorShell.closeMenus();
    document.querySelector('.beeson-find:not([hidden]) .close')?.click();
    document.activeElement.blur();
    for (let i = 0; i < 5 && BeesonEditor.state('selection.clear').enabled; i++) await BeesonEditor.exec('selection.clear');
    await BeesonEditor.exec('zoom.fit');
    Reveal.slide(Reveal.getIndices(document.querySelector('.reveal .slides ' + selector).closest('section')).h);
  },
  async run(ids, { at, source, markup }) {
    const ran = [], changed = [];
    for (const [i, id] of ids.entries()) {
      if (i && locks.at() !== at) return { ran, changed, rest: ids.slice(i) };
      const { enabled, checked } = BeesonEditor.state(id);
      if (!enabled) continue;
      ran.push(id);
      if (id.startsWith('edit.paste')) await navigator.clipboard.writeText('Pasted');
      await locks.exec(id);
      const text = BeesonEditor.render().replace(/ data-id="[^"]*"/g, '');
      if (!text.includes(markup) && text.split('<section').length >= source.split('<section').length) changed.push(id);
      for (let k = 0; k < 5 && BeesonEditor.render() !== source; k++) await BeesonEditor.undo();
      if (BeesonEditor.render() !== source) throw new Error(id + ' is not undone');
      if (checked !== null && BeesonEditor.state(id).checked !== checked) await locks.exec(id);
      await new Promise((d) => setTimeout(d));
    }
    return { ran, changed, rest: [] };
  },
};`;

const markupOf = (source) => {
  const mark = source.indexOf(' data-locked');
  const [name] = source.slice(source.lastIndexOf('<', mark) + 1).match(/^[\w-]+/);
  const tags = new RegExp(`<(/?)${name}\\b`, 'g');
  tags.lastIndex = source.lastIndexOf('<', mark);
  let open = 0, tag;
  do open += (tag = tags.exec(source))[1] ? -1 : 1; while (open);
  return source.slice(source.lastIndexOf('<', mark), tags.lastIndex + 1);
};

describe('a locked element', () => {
  let browser, page;
  before(async () => { browser = await launch(); });
  beforeEach(async () => {
    if (page && await render(page) === page.source) return;
    await page?.close();
    page = await editorPage(browser, { deck: DECK, query: 'edit&still&edit-platform=mac', clear: true, client: WITHOUT_WEBGL });
    await page.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await page.evaluate(IN_PAGE);
    await page.evaluate(`BeesonEditorShell.define({ id: 'test.app', label: 'App', run: (app) => { window.app = app; } })`);
    await page.evaluate(`BeesonEditor.exec('test.app')`);
  });
  after(async () => { await browser?.close(); });

  const undo = async () => {
    await page.evaluate(`BeesonEditor.undo()`);
    assert.equal(await render(page), page.source, 'the deck is not as it was before');
  };

  test('the steps of locked elements stay as they are in Steps One by One and All Steps with the Slide', async () => {
    await page.evaluate(`Reveal.slide(document.querySelectorAll('.reveal .slides > section').length - 1)`);
    await page.evaluate(`BeesonEditor.exec('steps.oneByOne')`);
    assert.equal(await render(page), page.source
      .replace('<p>A first line', '<p class="fragment" data-fragment-index="1">A first line')
      .replace('<p>A second line', '<p class="fragment" data-fragment-index="3">A second line')
      .replace('data-fragment-index="5">A third line', 'data-fragment-index="4">A third line'));
    await undo();
    await page.evaluate(`BeesonEditor.exec('steps.allAtOnce')`);
    assert.equal(await render(page), page.source.replace('<p class="fragment" data-fragment-index="5">A third line', '<p>A third line'));
    assert.equal(await page.evaluate(`BeesonEditor.state('steps.allAtOnce').enabled`), false, 'only locked elements have a step');
    await undo();
  });

  test('Delete in the Navigator deletes the slide after the caret was in a locked paragraph', async () => {
    await page.evaluate(`Reveal.slide(document.querySelectorAll('.reveal .slides > section').length - 1)`);
    await frames(page);
    for (let i = 0; i < 2; i++) await click(page, '.reveal section.present p[data-locked]:not(.fragment)');
    await page.evaluate(`getSelection().modify('extend', 'backward', 'word')`);
    await frames(page);
    assert.equal(await page.evaluate(`BeesonEditor.state('element.delete').enabled`), false, 'the words of a locked paragraph can be deleted');
    await click(page, '.beeson-edit-nav .row.current, .beeson-edit-nav .row[aria-selected="true"]');
    await press(page, 'Delete');
    await frames(page);
    assert.ok(!(await render(page)).includes('<h2>Locked steps</h2>'), 'the slide is not deleted');
    await undo();
  });

  for (const [name, selector, part] of [...ELEMENTS, ...WORDS.map((x) => [...x, 'words']), ['cells of a table', 'table.tabled td', 'cells']]) {
    test(`${name}: the markup is the same after each command of the menu bar and each setting`, async () => {
      const target = `.reveal section.present ${selector}`;
      const hit = async () => {
        const at = await center(page, target);
        for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]]) await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons, clickCount: 1 });
      };
      const pick = async (part) => {
        for (let i = 0; i < 2 && (!i || await page.evaluate('locks.dialog()')); i++) await press(page, 'Escape');
        await page.evaluate(`locks.show(${JSON.stringify(selector)})`);
        await hit();
        if (part === 'words') {
          await hit();
          await page.evaluate(`getSelection().modify('extend', 'backward', 'word')`);
        } else if (part !== 'cells' && selector.endsWith(' td')) await page.evaluate(`BeesonEditor.exec('table.selectTable')`);
        else if (await page.evaluate('document.activeElement.isContentEditable')) await press(page, 'Escape');
        return page.evaluate('locks.at()');
      };
      await pick();
      await page.evaluate(`BeesonEditor.exec('arrange.lock')`);
      const source = await render(page);
      assert.equal(source.split(' data-locked').length, page.source.split(' data-locked').length + 1, `the element is not locked after ${await page.evaluate('locks.at()')}`);
      await page.evaluate(`BeesonEditor.open(${JSON.stringify(source)})`);
      const at = await pick(part);
      const given = { at, source, markup: markupOf(source) };
      let rest = (await page.evaluate('locks.ids()')).filter((id) => !LEFT_OUT.includes(id));
      const ran = [], changed = [];
      while (rest.length) {
        const r = await page.evaluate(`locks.run(${JSON.stringify(rest)}, ${JSON.stringify(given)})`);
        rest = r.rest;
        ran.push(...r.ran);
        changed.push(...r.changed);
        for (let i = 0, now = null; now !== at; i++) {
          now = await pick(part);
          assert.ok(now === at || i < 5, `${now} is selected after ${ran.at(-1)}, not ${at}`);
        }
      }
      await page.evaluate(`BeesonEditor.exec('arrange.unlock')`);
      assert.equal(await render(page), page.source, 'the element is not unlocked');
      assert.ok(ran.length > 60, `only ${ran.length} commands are available`);
      assert.deepEqual(changed, []);
    });
  }
});
