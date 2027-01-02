import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { findTools } from '../scripts/figures.mjs';
import { fromHeader, writeFigure } from '../src/editor/tex/from-data.ts';
import { front } from './helpers/apply.mjs';
import { C, open, sessionUrl, TALK } from './helpers/client.mjs';
import { center, click, contrast, GROUND } from './helpers/editor.mjs';
import { managed } from './helpers/managed.mjs';
import { startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';

const tools = findTools();
const WITHOUT_TEX = !tools.latex || !tools.dvisvgm ? 'latex and dvisvgm are not installed, as on the test runners of CI' : false;
const E = 'window.BeesonEditor';
const CSV = 't,x,y pos\n0,1,0\n1,0.5,0.2\n2,0.25,0.3\n3,0.12,0.35\n';
const DECAY = writeFigure(fromHeader('data/decay.csv', ['t', 'x', 'y pos']));
const ORBIT = '\\begin{tikzpicture}\n\\draw[accent] (0,0) circle (1);\n\\end{tikzpicture}\n';
const LOST = DECAY.replace('\\end{axis}', '\\draw (0,0) -- (1,1);\n\\end{axis}');
const tag = (name, i) => `<div class="tikz" data-figure="${name}" style="width: 500px; height: 300px; translate: ${600 * i}px ${-300 * i}px"></div>`;
const DECK = TALK.replace('<p>First slide</p>', `<p>First slide</p>\n  ${tag('decay', 0)}\n  ${tag('orbit', 1)}\n  ${tag('lost', 2)}`);
const PANEL = '#beeson-edit-panel-format';

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

const wait = (page) => page.evaluate('new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true))), 50))');
const pane = (page) => page.evaluate(`(() => {
  const p = document.querySelector('${PANEL}');
  const field = p.querySelector('fieldset');
  return {
    panes: [...p.querySelectorAll('[data-pane]')].map((el) => el.dataset.pane),
    headings: [...p.querySelectorAll('h5')].map((h) => h.textContent),
    text: p.textContent,
    off: field ? field.disabled : null,
    data: p.querySelector('.ed-tikz .path')?.textContent ?? null,
    curves: p.querySelectorAll('.ed-tikz .curve').length,
    deletable: [...p.querySelectorAll('.ed-tikz .curve button')].map((b) => !b.disabled),
  };
})()`);
const set = (page, label, value) => page.evaluate(`(() => {
  const el = document.querySelector('${PANEL} [aria-label=${JSON.stringify(label)}]');
  if (!el) throw new Error('the pane does not have a field ${label}');
  if (el.type === 'checkbox') el.checked = ${JSON.stringify(value)};
  else el.value = ${JSON.stringify(value)};
  el.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
async function press(page, text) {
  const at = await page.evaluate(`(() => { const b = [...document.querySelectorAll('${PANEL} button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === ${JSON.stringify(text)}); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  assert.ok(at, `the pane does not have a button ${text}`);
  await click(page, at);
  await wait(page);
}

test('the TikZ Figure pane shows the file and the state of a figure, and writes the source of From Data again from its fields', { skip: WITHOUT_TEX, timeout: 300000 }, async (t) => {
  const folder = talkFolder(t, DECK);
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(folder.talk, dir), { recursive: true });
  for (const name of ['tikz', 'data']) mkdirSync(join(folder.talk, name));
  for (const [name, text] of [['data/decay.csv', CSV], ['tikz/decay.tex', DECAY], ['tikz/orbit.tex', ORBIT], ['tikz/lost.tex', LOST]]) writeFileSync(join(folder.talk, name), text);
  const edit = await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config } });
  t.after(async () => {
    await stopEdit(edit);
    rmSync(folder.root, { recursive: true, force: true });
  });
  const read = (name) => (existsSync(join(folder.talk, name)) ? readFileSync(join(folder.talk, name), 'utf8') : null);
  const page = await open(browser, sessionUrl(edit), { name: 'Ann', width: 1600, height: 1000 });
  t.after(() => page.close());
  await front(page);
  await page.waitFor(`['decay', 'orbit', 'lost'].every((n) => !!window.beesonFigures?.[n])`, 90_000);
  await page.evaluate(`${E}.state('shell.format').checked || ${E}.exec('shell.format')`);
  const select = async (name) => {
    await click(page, await center(page, `.reveal .slides > section.present .tikz[data-figure="${name}"]`));
    await wait(page);
  };

  await select('decay');
  await page.waitFor(`document.querySelectorAll('${PANEL} .ed-tikz .curve').length === 2`);
  let shown = await pane(page);
  assert.deepEqual(shown.panes, ['tikz', 'arrange']);
  assert.deepEqual(shown.headings, ['File', 'Data', 'Curves', 'X Axis', 'Y Axis', 'Labels']);
  assert.ok(shown.text.includes('decay.tex') && shown.text.includes('Edit Source…'), shown.text);
  assert.match(shown.text, /Compiled/);
  assert.equal(shown.data, 'data/decay.csv');
  assert.equal(shown.off, false);

  const figure = fromHeader('data/decay.csv', ['t', 'x', 'y pos']);
  const written = (what) => until(() => read('tikz/decay.tex') === writeFigure(figure), what);
  await set(page, 'Label of curve 1', 'decay of x');
  figure.curves[0].label = 'decay of x';
  await written('the label of curve 1 to be written');
  await set(page, 'Kind of curve 2', 'points');
  figure.curves[1].kind = 'points';
  await written('the kind of curve 2 to be written');
  await set(page, 'Color of curve 2', 'violet');
  figure.curves[1].color = 'violet';
  await written('the color of curve 2 to be written');
  await press(page, 'Legend');
  figure.labels = 'legend';
  await written('the legend to be written');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(`document.documentElement.dataset.theme = '${theme}'`);
    await wait(page);
    const [pressed, others] = await page.evaluate(`(() => { const b = document.querySelector('${PANEL} .ed-seg button[aria-pressed="true"]'); return [b, b.parentElement].map(${GROUND}); })()`);
    assert.ok(contrast(pressed, others) > 1.25, `${pressed} on ${others} in the ${theme} theme`);
  }
  await set(page, 'Logarithmic y axis', true);
  await set(page, 'Min of the y axis', '0.01');
  figure.axes.y = { ...figure.axes.y, log: true, min: '0.01' };
  await written('the y axis to be written');
  await set(page, 'Label of the x axis', 'time in s');
  figure.axes.x.label = 'time in s';
  await written('the label of the x axis to be written');

  await press(page, 'Add Curve');
  figure.curves.push({ part: 'x-2', column: 1, kind: 'line', color: 'data3', label: 'x' });
  await written('the new curve to be written');
  await set(page, 'Column of curve 3', '2');
  figure.curves[2].column = 2;
  await written('the column of curve 3 to be written');
  await press(page, 'Delete curve 3');
  await press(page, 'Delete curve 2');
  figure.curves.splice(1, 2);
  await written('the curves to be deleted');
  await page.waitFor(`document.querySelectorAll('${PANEL} .ed-tikz .curve').length === 1`);
  assert.deepEqual((await pane(page)).deletable, [false]);

  await page.evaluate(`(() => {
    const input = document.querySelector('${PANEL} input[type=file]');
    const dt = new DataTransfer();
    dt.items.add(new File(['time,a,b\\n0,1,2\\n1,2,3\\n'], 'other.csv'));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const replaced = { ...fromHeader('data/other.csv', ['time', 'a', 'b']), axes: figure.axes, labels: figure.labels };
  await until(() => read('tikz/decay.tex') === writeFigure(replaced), 'the new data to be written');
  assert.equal(read('data/other.csv'), 'time,a,b\n0,1,2\n1,2,3\n');
  await page.waitFor(`document.querySelector('${PANEL} .ed-tikz .path')?.textContent === 'data/other.csv'`);

  await select('orbit');
  await page.waitFor(`[...document.querySelectorAll('${PANEL} h5')].map((h) => h.textContent).join() === 'File'`);
  shown = await pane(page);
  assert.ok(shown.text.includes('orbit.tex'), shown.text);
  assert.equal(shown.off, null);

  await select('lost');
  await page.waitFor(`document.querySelector('${PANEL} fieldset')?.disabled === true`);
  shown = await pane(page);
  assert.ok(shown.text.includes('The source is no longer in the shape written with From Data, hence these fields are off. Edit it with Edit Source…'), shown.text);
  assert.deepEqual(page.errors.filter((e) => !/tikz\/[\w-]+\.js/.test(e)), []);
});

const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844, mobile: true } };
const failed = (message, line = null) => ({ outputs: {}, compiled: {}, errors: { decay: [{ file: null, line, message }] } });
const STATES = {
  'no state': [null, ''],
  compiled: [{ outputs: { decay: 'a' }, compiled: {}, errors: {} }, 'Compiled'],
  'a missing font': [failed('The font eurmo10 is not available. Use another font.'), 'The font eurmo10 is not available. Use another font.'],
  'a lost connection': [failed('The figure was not compiled, since the connection was lost. Edit the figure to try again.'), 'The figure was not compiled, since the connection was lost. Edit the figure to try again.'],
  'a long error': [failed(`Package pgfkeys Error: I do not know the key '/tikz/${'long'.repeat(40)}'. ${'Perhaps you misspelled it. '.repeat(8)}`.trim(), 4), null],
};
const PARTS = `[...document.querySelectorAll('${PANEL} *')].filter((el) => el !== window.__state && el.checkVisibility()).map((el) => {
  const { left, top, width, height } = el.getBoundingClientRect();
  return [el.tagName, el.className, el.textContent.length < 30 && !el.contains(window.__state) ? el.textContent : '', left, top, width, height].join(' ');
})`;
for (const [where, size] of Object.entries(SIZES)) {
  test(`no part of the TikZ Figure pane is moved when the state of the figure changes, and a long state is cut after three lines, at the width of a ${where}`, { timeout: 60_000 }, async (t) => {
    const known = process.env.TYCHO_TALK_TEXBIN;
    process.env.TYCHO_TALK_TEXBIN = resolve('test/tex');
    t.after(() => (known === undefined ? delete process.env.TYCHO_TALK_TEXBIN : (process.env.TYCHO_TALK_TEXBIN = known)));
    const server = await managed(t, DECK);
    const root = resolve(server.file, '..');
    for (const [name, text] of [['data/decay.csv', CSV], ['tikz/decay.tex', DECAY]]) {
      mkdirSync(resolve(root, name, '..'));
      writeFileSync(join(root, name), text);
    }
    const page = await open(browser, server.edit, size);
    t.after(() => page.close());
    await page.waitFor(`${C}.figures?.compiler === 'missing' && ${C}.figures.uncompiled === 1`);
    await page.evaluate(`${E}.state('shell.format').checked || ${E}.exec('shell.format')`);
    await wait(page);
    await click(page, await center(page, '.reveal .slides > section.present .tikz[data-figure="decay"]'));
    await page.waitFor(`document.querySelectorAll('${PANEL} .ed-tikz .curve').length === 2`);
    await page.evaluate(`(window.__state = document.querySelector('${PANEL} .ed-tikz .ed-note'), true)`);
    let before = null;
    const heights = {};
    for (const [what, [figures, text]] of Object.entries(STATES)) {
      await page.evaluate(`(() => { const client = ${C}; const known = client.figures; client.figures = ${JSON.stringify(figures && { compiling: null, uncompiled: 0, compiler: 'found', ...figures })}; client.emit('figures', client.figures ?? known); return true; })()`);
      await wait(page);
      const shown = await page.evaluate(`({ text: __state.textContent, title: __state.title, lines: __state.getBoundingClientRect().height / parseFloat(getComputedStyle(__state).lineHeight), cut: __state.scrollHeight > __state.clientHeight + 1 })`);
      assert.equal(shown.text, text ?? `Line 4: ${figures.errors.decay[0].message}`, what);
      const parts = await page.evaluate(PARTS);
      assert.ok(parts.length > 40, `only ${parts.length} parts are compared`);
      assert.deepEqual(parts, (before ??= parts), what);
      heights[what] = [Math.round(shown.lines * 10) / 10, shown.cut];
    }
    assert.ok(await page.evaluate('__state.title === __state.textContent'), 'the whole text is the title of the state');
    assert.deepEqual(heights, Object.fromEntries(Object.keys(STATES).map((what) => [what, [3, what === 'a long error']])));
  });
}
