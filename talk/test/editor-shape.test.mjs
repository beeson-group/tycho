import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { byteExact, choose, click, clickText, drag, frames, panes, press, render, saveAndReopen, showPane, state,  } from './helpers/editor.mjs';
import { shapePath } from '../src/shapes.ts';

describe('shapes made by Insert > Shape', () => {
  const DECK = 'test/pages/editor-r20-2.html';
  const PLATFORMS = ['mac', 'other'];
  const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
  const PANEL = '#beeson-edit-panel-format';
  const [EMPTY, EVERY, FRAME] = [0, 1, 2, 3];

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

  let last = null;

  async function shapePage(platform, n = EMPTY) {
    await last?.close().catch(() => {});
    const page = await browser.newPage();
    last = page;
    await page.goto(`${server.origin}/${DECK}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(status.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
  const undo = (page) => page.evaluate('window.BeesonEditor.undo()');
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const free = (platform) => (platform === 'mac' ? 'Meta' : 'Alt');

  async function inScope(page) {
    const now = textProblems(await render(page), THEME);
    for (const p of textProblems(page.source, THEME)) {
      const i = now.indexOf(p);
      if (i >= 0) now.splice(i, 1);
    }
    assert.deepEqual(now, []);
  }

  const screen = (page, x, y) => page.evaluate(`(() => {
  const s = document.querySelector('.reveal .slides');
  const r = s.getBoundingClientRect(), k = r.width / s.offsetWidth;
  return { x: r.left + ${x} * k, y: r.top + ${y} * k };
})()`);

  const shapes = (page) => page.evaluate(`[...Reveal.getCurrentSlide().querySelectorAll('.shape')].map((el) => ({
  cls: [...el.classList].filter((c) => !c.startsWith('beeson-')).join(' '), translate: el.style.translate, width: el.style.width, height: el.style.height, rotate: el.style.rotate,
  words: [...el.querySelectorAll('p')].map((p) => p.textContent).join('|'), d: el.querySelector(':scope > svg path')?.getAttribute('d') ?? null,
}))`);

  async function inserted(page, source = page.source) {
    const text = await render(page);
    const m = /\n[ \t]*(<div class="shape[^\n]*<\/div>)/.exec(text);
    assert.ok(m, 'a shape is not in the rendered text');
    assert.equal(text.slice(0, m.index) + text.slice(m.index + m[0].length), source);
    return { shape: m[1], text, at: m.index };
  }

  const caretBack = (page) => page.evaluate(`(() => { const p = Reveal.getCurrentSlide().querySelector('.shape p'); p.focus(); const r = document.createRange(); r.selectNodeContents(p); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); })()`);

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`Insert Shape with a box writes a rounded rectangle before the notes, undone and redone byte for byte, and saved, on ${platform}`, async () => {
      const page = await shapePage(platform);
      assert.equal((await state(page, 'insert.shape.rounded')).enabled, true);
      await exec(page, 'insert.shape.rounded', { box: { left: 300, top: 400, width: 500, height: 200 } });
      await frames(page);
      const { shape, text } = await inserted(page);
      assert.equal(shape, '<div class="shape rounded" style="width: 500px; height: 200px; translate: 300px 400px"></div>');
      assert.ok(/<div class="shape[^\n]*<\/div>\n\s*<aside class="notes">Notes of the empty slide/.test(text));
      assert.equal((await state(page, 'edit.undo')).label, 'Undo Insert Shape');
      const sub = await page.evaluate(`window.BeesonEditorShell.menuItems('Insert', 'Shape').filter((i) => i.command).map((i) => i.command)`);
      assert.deepEqual(sub, ['rounded', 'rectangle', 'ellipse', 'triangle', 'arrow', 'arrow-both', 'brace', 'plus', 'equals'].map((k) => `insert.shape.${k}`));
      const top = await page.evaluate(`window.BeesonEditorShell.menuItems('Insert').map((i) => i.command ?? i.label ?? '|')`);
      assert.equal(top[top.indexOf('insert.line') - 1], 'Shape', top.join(' '));
      const rect = await page.evaluate(`(() => { const el = Reveal.getCurrentSlide().querySelector('.shape'); const s = document.querySelector('.reveal .slides'); const k = s.getBoundingClientRect().width / s.offsetWidth; const r = el.getBoundingClientRect(), o = s.getBoundingClientRect(); return [Math.round((r.left - o.left) / k), Math.round((r.top - o.top) / k), Math.round(r.width / k), Math.round(r.height / k)]; })()`);
      assert.deepEqual(rect, [300, 400, 500, 200]);
      if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
      await frames(page);
      assert.deepEqual(await panes(page), ['shape', 'arrange']);
      await inScope(page);
      await undo(page);
      await byteExact(page);
      await redo(page);
      assert.equal((await inserted(page)).shape, shape);
      const { text: saved } = await saveAndReopen(page, `r20-2-insert-${platform}.html`);
      assert.ok(saved.includes(shape));
      assert.deepEqual(page.errors, []);
    });

    test(`a drag in the mode of Insert Shape makes the box, with Shift a square, a click a shape of 240 px, and Esc leaves the mode, on ${platform}`, async () => {
      const page = await shapePage(platform);
      await exec(page, 'insert.shape.ellipse');
      assert.equal((await state(page, 'insert.shape.ellipse')).checked, true);
      const a = await screen(page, 300, 300);
      const b = await screen(page, 700, 500);
      await drag(page, a, { dx: b.x - a.x, dy: b.y - a.y, modifiers: free(platform) });
      await frames(page);
      let [s] = await shapes(page);
      assert.equal(s.cls, 'shape ellipse');
      assert.equal(s.translate, '300px 300px');
      assert.ok(Math.abs(parseFloat(s.width) - 400) <= 2 && Math.abs(parseFloat(s.height) - 200) <= 2, `${s.width} ${s.height}`);
      assert.equal((await state(page, 'insert.shape.ellipse')).checked, null);
      await undo(page);
      await byteExact(page);
      await exec(page, 'insert.shape.rectangle');
      await drag(page, a, { dx: b.x - a.x, dy: b.y - a.y, modifiers: `Shift+${free(platform)}` });
      await frames(page);
      [s] = await shapes(page);
      assert.equal(s.cls, 'shape');
      assert.equal(s.width, s.height);
      assert.ok(Math.abs(parseFloat(s.width) - 400) <= 2, s.width);
      await undo(page);
      await exec(page, 'insert.shape.triangle');
      await click(page, a, { modifiers: free(platform) });
      await frames(page);
      [s] = await shapes(page);
      assert.deepEqual([s.cls, s.translate, s.width, s.height], ['shape triangle', '300px 300px', '240px', '240px']);
      assert.ok(s.d?.startsWith('M120 1.5L'), s.d);
      await undo(page);
      await byteExact(page);
      await exec(page, 'insert.shape.rounded');
      await press(page, 'Escape');
      assert.equal((await state(page, 'insert.shape.rounded')).checked, null);
      await drag(page, await screen(page, 300, 700), { dx: 100, dy: 100 });
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`the grips resize a shape with a free aspect, Shift on a corner keeps it, the fields W and H write each side, and a flip turns a shape's geometry, on ${platform}`, async () => {
      const page = await shapePage(platform);
      await exec(page, 'insert.shape.rounded', { box: { left: 400, top: 300, width: 400, height: 200 } });
      await frames(page);
      const source = await render(page);
      const grip = (h) => page.evaluate(`(() => { const g = [...document.querySelectorAll('.beeson-grip[data-handle="${h}"]')].find((g) => !g.hidden && g.getBoundingClientRect().width); const r = g.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const k = await page.evaluate(`(() => { const s = document.querySelector('.reveal .slides'); return s.getBoundingClientRect().width / s.offsetWidth; })()`);
      await drag(page, await grip('e'), { dx: 100 * k, modifiers: free(platform) });
      await frames(page);
      let [s] = await shapes(page);
      assert.deepEqual([s.translate, s.width, s.height], ['400px 300px', '500px', '200px']);
      await undo(page);
      assert.equal(await render(page), source);
      await drag(page, await grip('s'), { dy: 100 * k, modifiers: free(platform) });
      await frames(page);
      [s] = await shapes(page);
      assert.deepEqual([s.width, s.height], ['400px', '300px']);
      await undo(page);
      await drag(page, await grip('se'), { dx: 200 * k, dy: 20 * k, modifiers: `Shift+${free(platform)}` });
      await frames(page);
      [s] = await shapes(page);
      assert.ok(Math.abs(parseFloat(s.width) / parseFloat(s.height) - 2) < 0.02, `${s.width} ${s.height}`);
      await undo(page);
      assert.equal(await render(page), source);
      await exec(page, 'arrange.setSize', { w: 300 });
      await frames(page);
      [s] = await shapes(page);
      assert.deepEqual([s.width, s.height], ['300px', '200px']);
      await exec(page, 'arrange.setSize', { h: 300 });
      await frames(page);
      [s] = await shapes(page);
      assert.deepEqual([s.width, s.height], ['300px', '300px']);
      await inScope(page);
      await undo(page);
      await undo(page);
      assert.equal(await render(page), source);
      await exec(page, 'shape.kind.triangle');
      await frames(page);
      [s] = await shapes(page);
      assert.equal(s.cls, 'shape triangle');
      await inScope(page);
      await undo(page);
      await frames(page);
      assert.equal(await render(page), source);
      [s] = await shapes(page);
      assert.equal(s.d, null, 'the svg of the triangle is kept after the undo of Change Shape');
      await redo(page);
      await frames(page);
      [s] = await shapes(page);
      assert.ok(s.d?.startsWith('M200 1.5L'), `the svg is not drawn again at the redo: ${s.d}`);
      await exec(page, 'shape.weight.8');
      await frames(page);
      assert.ok((await shapes(page))[0].d.startsWith('M200 4L'));
      await undo(page);
      await frames(page);
      assert.ok((await shapes(page))[0].d.startsWith('M200 1.5L'), 'the undo of the outline does not draw the svg again');
      await redo(page);
      await frames(page);
      assert.ok((await shapes(page))[0].d.startsWith('M200 4L'), 'the redo of the outline does not draw the svg again');
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`the Shape pane sets the tone, the fill, the outline, the corners, and the geometry of every selected shape, on ${platform}`, async () => {
      const page = await shapePage(platform);
      await exec(page, 'insert.shape.rounded', { box: { left: 200, top: 300, width: 400, height: 200 } });
      await exec(page, 'insert.shape.rounded', { box: { left: 800, top: 300, width: 400, height: 200 } });
      await click(page, await screen(page, 230, 330), { modifiers: 'Shift' });
      assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), 2);
      if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
      await frames(page);
      assert.deepEqual(await panes(page), ['shape', 'arrange']);
      const source = await render(page);
      const steps = [
        ['shape.tone.accent', 'shape rounded tone-accent'],
        ['shape.fill.none', 'shape rounded tone-accent fill-none'],
        ['shape.fill.ground', 'shape rounded tone-accent fill-ground'],
        ['shape.fill.translucent', 'shape rounded tone-accent fill-translucent'],
        ['shape.fill.tint', 'shape rounded tone-accent'],
        ['shape.weight.6', 'shape rounded tone-accent weight-6'],
        ['shape.weight.8', 'shape rounded tone-accent weight-8'],
        ['shape.weight.none', 'shape rounded tone-accent no-outline'],
        ['shape.weight.3', 'shape rounded tone-accent'],
        ['shape.corner.small', 'shape rounded tone-accent round-s'],
        ['shape.corner.large', 'shape rounded tone-accent round-l'],
        ['shape.corner.medium', 'shape rounded tone-accent'],
        ['shape.tone.text', 'shape rounded'],
      ];
      for (const [id, cls] of steps) {
        const name = { fill: 'Fill', weight: 'Outline', corner: 'Corners' }[id.split('.')[1]];
        if (name) await choose(page, name, (await state(page, id)).label);
        else await click(page, `${PANEL} [data-command="${id}"]`);
        await frames(page);
        assert.deepEqual((await shapes(page)).map((s) => s.cls), [cls, cls], id);
        assert.equal((await state(page, id)).checked, true, id);
      }
      await inScope(page);
      await exec(page, 'shape.tone.blue');
      await exec(page, 'shape.kind.arrow');
      await frames(page);
      let all = await shapes(page);
      assert.deepEqual(all.map((s) => [s.cls, s.width, s.height]), [['shape tone-blue arrow', '400px', '200px'], ['shape tone-blue arrow', '400px', '200px']]);
      assert.ok(all.every((s) => s.d?.startsWith('M1.5 ')), all[0].d);
      assert.equal((await state(page, 'shape.corner.small')).enabled, false);
      await exec(page, 'shape.kind.ellipse');
      await frames(page);
      all = await shapes(page);
      assert.deepEqual(all.map((s) => [s.cls, s.d]), [['shape tone-blue ellipse', null], ['shape tone-blue ellipse', null]]);
      await click(page, `${PANEL} .ed-drop [aria-label="Shape"]`);
      await frames(page);
      const items = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item')].map((i) => i.getAttribute('aria-label'))`);
      for (const label of ['Rectangle', 'Rounded Rectangle', 'Ellipse', 'Triangle', 'Block Arrow', 'Double Block Arrow', 'Brace', 'Plus', 'Equals']) assert.ok(items.includes(label), `${label} in ${items}`);
      await click(page, '.beeson-edit-menu .item[aria-label="Triangle"]');
      await frames(page);
      all = await shapes(page);
      assert.deepEqual(all.map((s) => s.cls), ['shape tone-blue triangle', 'shape tone-blue triangle']);
      await inScope(page);
      for (let i = 0; i < steps.length + 4; i++) await undo(page);
      await frames(page);
      assert.equal(await render(page), source);
      assert.deepEqual((await shapes(page)).map((s) => s.d), [null, null]);
      const { text } = await saveAndReopen(page, `r20-2-pane-${platform}.html`);
      assert.equal(text, source);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`a typed key starts the words of a selected shape, Return and a double click put the caret at their end, on ${platform}`, async () => {
      const page = await shapePage(platform);
      await exec(page, 'insert.shape.rounded', { box: { left: 400, top: 300, width: 600, height: 300 } });
      await frames(page);
      const { shape, text: source } = await inserted(page);
      await press(page, 'Shift+G');
      await frames(page);
      await page.send('Input.insertText', { text: 'oal' });
      await sleep(50);
      await frames(page);
      let [s] = await shapes(page);
      assert.equal(s.words, 'Goal');
      assert.equal((await inserted(page, page.source)).shape, shape.replace('></div>', '><p>Goal</p></div>'));
      assert.equal((await state(page, 'edit.undo')).label, 'Undo Typing');
      assert.equal(await page.evaluate(`!!document.activeElement.closest('.shape')`), true);
      assert.equal(await page.evaluate(`[...document.querySelectorAll('.beeson-frame.selected')].filter((f) => !f.hidden && f.getBoundingClientRect().width > 300).length > 0`), true);
      if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
      await frames(page);
      await press(page, 'Escape');
      await frames(page);
      assert.deepEqual(await panes(page), ['shape', 'text', 'arrange']);
      await caretBack(page);
      const words = await page.evaluate(`(() => { const el = Reveal.getCurrentSlide().querySelector('.shape'), p = el.querySelector('p'); const a = el.getBoundingClientRect(), b = p.getBoundingClientRect(); return { dx: Math.round(b.left + b.width / 2 - a.left - a.width / 2), dy: Math.round(b.top + b.height / 2 - a.top - a.height / 2), size: getComputedStyle(p).fontSize }; })()`);
      assert.deepEqual(words, { dx: 0, dy: 0, size: '48px' });
      await undo(page);
      await frames(page);
      assert.equal((await shapes(page))[0].words, 'G');
      await undo(page);
      await frames(page);
      assert.equal(await render(page), source);
      await redo(page);
      await redo(page);
      await frames(page);
      assert.equal((await shapes(page))[0].words, 'Goal');
      await inScope(page);
      await press(page, 'Escape');
      await press(page, 'Escape');
      await clickText(page, await screen(page, 430, 330));
      assert.equal(await page.evaluate(`window.BeesonEditor.selection()[0]?.matches('.shape') ?? false`), true);
      await press(page, 'Enter');
      await page.send('Input.insertText', { text: 's' });
      await sleep(50);
      [s] = await shapes(page);
      assert.equal(s.words, 'Goals');
      await exec(page, 'insert.shape.ellipse', { box: { left: 1100, top: 300, width: 300, height: 300 } });
      await frames(page);
      const empty = await render(page);
      await exec(page, 'selection.clear');
      await click(page, await screen(page, 1250, 450), { count: 2 });
      await frames(page);
      assert.equal(await page.evaluate(`!!document.activeElement.closest('.shape.ellipse')`), true, 'the caret is not in the empty shape');
      assert.equal(await render(page), empty);
      await page.send('Input.insertText', { text: 'x' });
      await sleep(50);
      await frames(page);
      assert.ok((await render(page)).includes('<div class="shape ellipse" style="width: 300px; height: 300px; translate: 1100px 300px"><p>x</p></div>'));
      await exec(page, 'selection.clear');
      await frames(page);
      await clickText(page, await screen(page, 700, 450));
      await frames(page);
      assert.equal(await page.evaluate(`window.BeesonEditor.selection().length === 1 && window.BeesonEditor.selection()[0].matches('.shape.rounded')`), true);
      assert.equal(await page.evaluate(`!!document.activeElement.closest('.shape')`), false);
      await clickText(page, await screen(page, 700, 450));
      await frames(page);
      assert.equal(await page.evaluate(`!!document.activeElement.closest('.shape.rounded')`), true);
      await inScope(page);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`a shape is moved, copied, grouped, locked, and ordered byte for byte, on ${platform}`, async () => {
      const page = await shapePage(platform, EVERY);
      const r = await screen(page, 750, 340);
      await clickText(page, r);
      await frames(page);
      assert.equal(await page.evaluate(`[...window.BeesonEditor.selection()[0]?.classList ?? []].filter((c) => !c.startsWith('beeson-')).join(' ')`), 'shape');
      const up = await screen(page, 750, 300);
      await drag(page, r, { dx: 0, dy: up.y - r.y, modifiers: free(platform) });
      await frames(page);
      const moved = await render(page);
      assert.ok(moved.includes('<div class="shape" style="width: 300px; height: 160px; translate: 600px 220px"></div>'), moved.split('\n').filter((l) => l.includes('class="shape"')).join('\n'));
      await undo(page);
      await byteExact(page);
      await clickText(page, r);
      await press(page, 'Mod+D');
      await frames(page);
      assert.equal((await shapes(page)).filter((s) => s.cls === 'shape').length, 2);
      await inScope(page);
      await undo(page);
      await byteExact(page);
      await exec(page, 'selection.all');
      assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), 10);
      await clickText(page, r);
      await click(page, await screen(page, 982, 340), { modifiers: 'Shift' });
      await exec(page, 'arrange.alignTo.selection');
      await exec(page, 'arrange.align.left');
      await frames(page);
      assert.ok((await render(page)).includes('<div class="shape ellipse tone-red fill-none" style="width: 300px; height: 160px; translate: 600px 260px"></div>'));
      await undo(page);
      await byteExact(page);
      await clickText(page, await screen(page, 1460, 400));
      await exec(page, 'arrange.lock');
      await frames(page);
      assert.ok((await render(page)).includes('<div class="shape triangle" style="width: 200px; height: 160px; translate: 1360px 260px" data-locked>'));
      await undo(page);
      await byteExact(page);
      await clickText(page, await screen(page, 160, 300));
      assert.equal(await page.evaluate(`window.BeesonEditor.selection()[0]?.matches('.shape.rounded') ?? false`), true);
      await exec(page, 'arrange.order.front');
      await frames(page);
      const front = await render(page);
      assert.notEqual(front, page.source);
      assert.ok(await page.evaluate(`(() => { const all = [...Reveal.getCurrentSlide().querySelectorAll('.shape')]; return getComputedStyle(all[0]).zIndex !== 'auto' || all.at(-1).matches('.rounded'); })()`));
      await undo(page);
      await byteExact(page);
      const before = await shapes(page);
      const { text } = await saveAndReopen(page, `r20-2-every-${platform}.html`);
      assert.equal(text, page.source);
      await frames(page);
      assert.deepEqual(await shapes(page), before);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`a press inside a shape without a fill goes through it, and a press on its outline or its words selects it, on ${platform}`, async () => {
      const page = await shapePage(platform, FRAME);
      await clickText(page, await screen(page, 300, 400));
      await frames(page);
      assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), 0);
      await drag(page, await screen(page, 300, 400), { dx: 40, dy: 40 });
      await frames(page);
      await byteExact(page);
      await exec(page, 'selection.clear');
      await clickText(page, await screen(page, 202, 550));
      await frames(page);
      assert.equal(await page.evaluate(`window.BeesonEditor.selection()[0]?.matches('.shape') ?? false`), true);
      await exec(page, 'selection.clear');
      await clickText(page, await screen(page, 800, 550));
      await frames(page);
      assert.equal(await page.evaluate(`window.BeesonEditor.selection()[0]?.matches('.shape') ?? false`), true);
      assert.deepEqual(page.errors, []);
    });
  }
});

describe('the Text pane on the words of shapes', () => {
  const DECK = 'test/pages/editor-r21-1.html';
  const PLATFORMS = ['mac', 'other'];
  const PANEL = '#beeson-edit-panel-format';
  const [WORDS] = [0, 1, 2, 3, 4, 6];
  const SHAPE_P = 'translate: 1100px 400px"><p>Goal</p></div>';
  const PARAGRAPH = 'A paragraph beside a card.';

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

  let last = null;

  async function shapePage(platform, n) {
    await last?.close().catch(() => {});
    const page = await browser.newPage();
    last = page;
    await page.goto(`${server.origin}/${DECK}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(status.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
  const undo = (page) => page.evaluate('window.BeesonEditor.undo()');
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');

  const screen = (page, x, y) => page.evaluate(`(() => {
  const s = document.querySelector('.reveal .slides');
  const r = s.getBoundingClientRect(), k = r.width / s.offsetWidth;
  return { x: r.left + ${x} * k, y: r.top + ${y} * k };
})()`);

  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => el.localName + '.' + [...el.classList].filter((c) => !c.startsWith('beeson-')).join('.'))`);
  const caretInShape = (page) => page.evaluate(`(() => { const s = getSelection(); return !!(s.rangeCount && s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement).closest('.shape')); })()`);

  async function clickShape(page, selector = '.shape') {
    const at = await page.evaluate(`(() => { const r = Reveal.getCurrentSlide().querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await clickText(page, at);
    await frames(page);
  }

  async function selectShape(page) {
    await exec(page, 'selection.clear');
    await frames(page);
    await clickShape(page);
  }

  async function blockEdit(page, id) {
    await clickText(page, await screen(page, 300, 300));
    await press(page, 'Escape');
    await frames(page);
    await exec(page, id);
    const text = await render(page);
    await undo(page);
    await byteExact(page);
    const line = text.split('\n').find((l) => l.includes(PARAGRAPH));
    assert.ok(line && line !== `  <p>${PARAGRAPH}</p>`, `${id} does not change the paragraph selected as a block`);
    return line.trim().replace(PARAGRAPH, 'Goal');
  }

  async function disabledInText(page) {
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await frames(page);
    await showPane(page, 'text');
    return page.evaluate(`[...document.querySelectorAll('${PANEL} [data-pane="text"] button')].filter((b) => b.offsetParent && b.disabled).map((b) => b.dataset.command ?? b.title ?? b.textContent)`);
  }

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`V1: the Text pane formats every word of a selected shape, as of a paragraph selected as a block, on ${platform}`, async () => {
      const page = await shapePage(platform, WORDS);
      const ids = ['text.style.subheading', 'text.bold'];
      const edits = {};
      for (const id of ids) edits[id] = await blockEdit(page, id);
      const paragraphDisabled = await disabledInText(page);
      await clickShape(page);
      assert.deepEqual(await selected(page), ['div.shape.rounded.tone-accent']);
      assert.equal(await caretInShape(page), false);
      for (const id of [...ids, 'text.italic', 'text.style.small', 'text.tone.violet', 'text.align.left']) assert.equal((await state(page, id)).enabled, true, id);
      assert.deepEqual((await disabledInText(page)).filter((b) => !paragraphDisabled.includes(b)), [], 'a button of the Text pane is disabled for a selected shape and not for a paragraph');
      for (const id of ids) {
        await selectShape(page);
        await exec(page, id);
        await frames(page);
        await byteExact(page, [[SHAPE_P, `translate: 1100px 400px">${edits[id]}</div>`]]);
        await undo(page);
        await byteExact(page);
        await redo(page);
        await byteExact(page, [[SHAPE_P, `translate: 1100px 400px">${edits[id]}</div>`]]);
        await undo(page);
      }
      await selectShape(page);
      await exec(page, 'text.tone.violet');
      await frames(page);
      await byteExact(page, [['<div class="shape rounded tone-accent" style="width: 500px; height: 300px; translate: 1100px 400px">', '<div class="shape rounded tone-violet" style="width: 500px; height: 300px; translate: 1100px 400px">']]);
      await undo(page);
      await byteExact(page);
      await selectShape(page);
      await exec(page, 'text.list.ul');
      await frames(page);
      await byteExact(page, [[SHAPE_P, 'translate: 1100px 400px"><ul>\n  <li>Goal</li>\n</ul></div>']]);
      assert.deepEqual(await selected(page), ['div.shape.rounded.tone-accent']);
      await exec(page, 'text.list.none');
      await frames(page);
      await byteExact(page);
      await selectShape(page);
      await exec(page, 'text.bold');
      const { text } = await saveAndReopen(page, `r21-1-v1-${platform}.html`);
      assert.ok(text.includes(`${edits['text.bold']}</div>`));
      assert.deepEqual(page.errors, []);
    });

  }
});

describe('braces, double clicks, and lists in shapes', () => {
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

  test('a brace of an empty box, e.g. of a shape taken off the slide, is made without a number that is not one', () => {
    for (const [w, h, s] of [[0, 0, 0], [0, 0, 3], [3, 3, 3]]) assert.ok(!shapePath('brace', w, h, s).includes('NaN'), `${w} by ${h} with ${s}: ${shapePath('brace', w, h, s)}`);
  });




});

describe('copies of groups and lines, drags on shapes', () => {
  const PLATFORMS = ['mac', 'other'];
  const DECK = 'test/pages/editor-r23-2.html';
  const SOURCE = readFileSync(DECK, 'utf8');
  const SLIDE = '.reveal .slides > section.present';
  const [CARDS, ARROWS, WORDS] = [0, 1, 2, 3, 4];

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
  const sleep = (ms) => new Promise((d) => setTimeout(d, ms));
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const undoLabel = async (page) => (await state(page, 'edit.undo')).label;
  const copyKey = (platform) => (platform === 'mac' ? 'Alt' : 'Ctrl');

  async function load(t, platform, slide = 0) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${DECK}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(SOURCE)})`)).problems, []);
    await page.evaluate(`Reveal.slide(${slide})`);
    await sleep(150);
    return page;
  }

  const wordPoint = (page, i) => page.evaluate(`(() => {
  const n = document.querySelector(${js(`${SLIDE} .shape p`)}).firstChild;
  const r = document.createRange();
  r.setStart(n, ${i});
  r.setEnd(n, ${i});
  const b = r.getBoundingClientRect();
  return { x: b.left, y: b.top + b.height / 2 };
})()`);

  const shapes = (page) => page.evaluate(`[...document.querySelectorAll(${js(`${SLIDE} > .shape`)})].map((s) => s.style.translate)`);
  const editing = (page) => page.evaluate(`!!document.activeElement?.closest(${js(`${SLIDE} .shape p`)})`);

  for (const platform of PLATFORMS) {
    test(`H2: a drag on the words of a selected shape moves it or copies it, and a click puts the caret there (${platform})`, async (t) => {
      const page = await load(t, platform, WORDS);
      const k = await page.evaluate(`(() => { const s = document.querySelector('.reveal .slides'); return s.getBoundingClientRect().width / s.offsetWidth; })()`);
      const word = await wordPoint(page, 2);
      await click(page, word);
      await frames(page);
      assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), 1, 'the shape is not selected');
      assert.equal(await editing(page), false);
      await drag(page, word, { dx: 200 * k, dy: 100 * k });
      await sleep(200);
      assert.deepEqual(await shapes(page), ['800px 500px'], 'a drag on the words of the selected shape does not move it');
      assert.equal(await undoLabel(page), 'Undo Move');
      assert.equal(await editing(page), false);
      const moved = await wordPoint(page, 2);
      await drag(page, moved, { dx: -200 * k, dy: 200 * k, modifiers: copyKey(platform) });
      await sleep(300);
      assert.deepEqual(await shapes(page), ['800px 500px', '600px 700px'], 'a drag with the copy key on the words of the selected shape does not copy it');
      assert.equal(await undoLabel(page), 'Undo Duplicate');
      await undo(page);
      await undo(page);
      assert.equal(await render(page), SOURCE, 'two undos do not give the file back');
      await click(page, await page.evaluate(`(() => { const r = document.querySelector(${js(SLIDE)}).getBoundingClientRect(); return { x: r.left + 40, y: r.bottom - 40 }; })()`));
      await frames(page);
      await click(page, word);
      await frames(page);
      assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), 1);
      await click(page, word);
      await frames(page);
      assert.equal(await editing(page), true, 'a click on the words of the selected shape does not put the caret there');
      const caret = await page.evaluate(`(() => { const s = getSelection(); return [s.isCollapsed, s.anchorNode.textContent, s.anchorOffset]; })()`);
      assert.deepEqual(caret, [true, 'Build', 2]);
      const from = await wordPoint(page, 0), to = await wordPoint(page, 5);
      await drag(page, { x: from.x + 2, y: from.y }, { dx: to.x - from.x - 2 });
      await frames(page);
      assert.equal(await page.evaluate('getSelection().toString()'), 'Build', 'a drag in the edited words does not select them');
      assert.deepEqual(await shapes(page), ['600px 400px']);
      assert.equal(await render(page), SOURCE);
      assert.deepEqual(page.errors, []);
    });
  }

});
