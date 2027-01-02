import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { findTools } from '../scripts/figures.mjs';
import { fromHeader, writeFigure } from '../src/editor/tex/from-data.ts';
import { front } from './helpers/apply.mjs';
import { C, open, sessionUrl, TALK } from './helpers/client.mjs';
import { center, click, panes, places, press as keys, type, VALUE } from './helpers/editor.mjs';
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
const GROUPS = `[...document.querySelectorAll('${PANEL} [role="group"]:not([aria-label=""])')].map((g) => g.getAttribute('aria-label')).filter((name) => /^(Curve|[XY] Axis)/.test(name)).join()`;

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

const wait = (page) => page.evaluate('new Promise((d) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => d(true))), 50))');
const pane = (page) => page.evaluate(`(() => {
  const p = document.querySelector('${PANEL} [data-pane="tikz"]');
  const line = (label) => [...p.querySelectorAll('.ed-line')].find((el) => el.querySelector('.label').textContent === label)?.querySelector('.value').textContent ?? null;
  return {
    name: line('Name'),
    data: line('Data'),
    compiled: p.querySelector('.ed-compiled').textContent,
    error: p.querySelector('.ed-compiled').classList.contains('error'),
    warnings: [...p.querySelectorAll('.ed-warn')].map((b) => (b.checkVisibility({ visibilityProperty: true }) ? b.title : '')),
    groups: [...p.querySelectorAll('[role="group"]')].map((g) => g.getAttribute('aria-label')),
    off: [...p.querySelectorAll('input:not([type="file"]), button:not(.ed-warn)')].map((b) => b.disabled),
  };
})()`);
const deletable = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-btn')].filter((b) => b.textContent === 'Delete Curve').map((b) => !b.disabled)`);
const field = (group, label) => `${PANEL} [role="group"][aria-label="${group}"] [aria-label="${label}"]`;
const spots = async (page) => {
  await page.evaluate(`document.querySelectorAll('.beeson-edit-inspector, .beeson-edit-inspector *').forEach((el) => { el.scrollTop = 0; })`);
  return (await places(page, `${VALUE}, .ed-line .value`)).map((part) => part.replace('ed-compiled error', 'ed-compiled'));
};
async function set(page, group, label, value) {
  const selector = typeof value === 'boolean' ? `${PANEL} [role="group"][aria-label="${group}"] .ed-check` : field(group, label);
  await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
  await click(page, selector);
  if (typeof value === 'boolean') return;
  await keys(page, 'Mod+A', { command: 'selectAll' });
  await type(page, value);
  await keys(page, 'Enter');
}
async function pick(page, group, label, value) {
  const selector = group ? field(group, label) : `${PANEL} .ed-drop [aria-label="${label}"]`;
  await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
  await click(page, selector);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu .item')].find((i) => i.querySelector('.label').textContent === ${JSON.stringify(value)}).click()`);
  await wait(page);
}
async function press(page, text) {
  const at = await page.evaluate(`(() => { const b = [...document.querySelectorAll('${PANEL} button')].find((b) => b.textContent === ${JSON.stringify(text.split(' of ')[0])} && (b.closest('[role="group"]')?.getAttribute('aria-label') ?? '') === ${JSON.stringify(text.split(' of ')[1] ?? '')}); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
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
  await page.waitFor(`${GROUPS} === 'Curve 1,Curve 2,X Axis,Y Axis'`);
  assert.deepEqual(await panes(page), ['tikz', 'arrange']);
  let shown = await pane(page);
  assert.match(shown.compiled, /^Compiled/);
  assert.deepEqual({ name: shown.name, data: shown.data, error: shown.error, warnings: shown.warnings, off: shown.off.includes(true) }, { name: 'decay.tex', data: 'data/decay.csv', error: false, warnings: ['', ''], off: false });

  const figure = fromHeader('data/decay.csv', ['t', 'x', 'y pos']);
  const written = (what) => until(() => read('tikz/decay.tex') === writeFigure(figure), what);
  await set(page, 'Curve 1', 'Curve 1', 'decay of x');
  figure.curves[0].label = 'decay of x';
  await written('the label of curve 1 to be written');
  await pick(page, 'Curve 2', 'Kind', 'Points');
  figure.curves[1].kind = 'points';
  await written('the kind of curve 2 to be written');
  await pick(page, 'Curve 2', 'Color', 'Violet');
  figure.curves[1].color = 'violet';
  await written('the color of curve 2 to be written');
  await pick(page, null, 'Labels', 'Legend');
  figure.labels = 'legend';
  await written('the legend to be written');
  await set(page, 'Y Axis', 'Logarithmic', true);
  await set(page, 'Y Axis', 'Min', '0.01');
  figure.axes.y = { ...figure.axes.y, log: true, min: '0.01' };
  await written('the y axis to be written');
  await set(page, 'X Axis', 'X Axis', 'time in s');
  figure.axes.x.label = 'time in s';
  await written('the label of the x axis to be written');

  await page.waitFor(`document.querySelector('${PANEL} .ed-compiled').textContent.startsWith('Compiled at')`, 90_000);
  const calm = await spots(page);
  await set(page, 'X Axis', 'X Axis', '\\nosuchcommand');
  await page.waitFor(`document.querySelector('${PANEL} .ed-compiled').classList.contains('error')`, 90_000);
  shown = await pane(page);
  assert.match(shown.compiled, /nosuchcommand|Undefined control sequence/);
  assert.deepEqual(await spots(page), calm, 'a part is moved by an error of TeX');
  await set(page, 'X Axis', 'X Axis', 'time in s');
  await written('the label of the x axis to be repaired');
  await page.waitFor(`document.querySelector('${PANEL} .ed-compiled').textContent.startsWith('Compiled at')`, 90_000);
  assert.deepEqual(await spots(page), calm, 'a part is moved by the next output');

  await press(page, 'Add Curve');
  figure.curves.push({ part: 'x-2', column: 1, kind: 'line', color: 'data3', label: 'x' });
  await written('the new curve to be written');
  await pick(page, 'Curve 3', 'Column', 'y pos');
  figure.curves[2].column = 2;
  await written('the column of curve 3 to be written');
  await press(page, 'Delete Curve of Curve 3');
  await press(page, 'Delete Curve of Curve 2');
  figure.curves.splice(1, 2);
  await written('the curves to be deleted');
  await page.waitFor(`${GROUPS} === 'Curve 1,X Axis,Y Axis'`);
  assert.deepEqual(await deletable(page), [false]);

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
  await page.waitFor(`[...document.querySelectorAll('${PANEL} .ed-line .value')].some((el) => el.textContent === 'data/other.csv')`);

  await select('orbit');
  await page.waitFor(`document.querySelector('${PANEL} .ed-line .value')?.textContent === 'orbit.tex'`);
  shown = await pane(page);
  assert.deepEqual([shown.data, shown.groups, shown.off], [null, [], []]);

  await select('lost');
  await page.waitFor(`${GROUPS} === 'X Axis,Y Axis'`);
  shown = await pane(page);
  assert.deepEqual(shown.warnings, ['', 'The source is no longer in the shape written with From Data, hence these fields are off. Edit it with Edit Source…']);
  assert.ok(!shown.off.includes(false), 'a field of a changed source can be used');
  assert.deepEqual(page.errors.filter((e) => !/tikz\/[\w-]+\.js/.test(e)), []);
});

test('an edit made while the source of another person is read is not lost without a message', { timeout: 120000 }, async (t) => {
  const folder = talkFolder(t, DECK);
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(folder.talk, dir), { recursive: true });
  for (const name of ['tikz', 'data', 'empty']) mkdirSync(join(folder.talk, name));
  for (const [name, text] of [['data/decay.csv', CSV], ['tikz/decay.tex', DECAY]]) writeFileSync(join(folder.talk, name), text);
  const edit = await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config, TYCHO_TALK_TEXBIN: join(folder.talk, 'empty') } });
  t.after(async () => {
    await stopEdit(edit);
    rmSync(folder.root, { recursive: true, force: true });
  });
  const read = () => readFileSync(join(folder.talk, 'tikz/decay.tex'), 'utf8');
  const page = await open(browser, sessionUrl(edit), { name: 'Ann', width: 1600, height: 1000 });
  t.after(() => page.close());
  await front(page);
  await page.evaluate(`(() => {
    const client = window.BeesonSession.client();
    let state = client.figures;
    window.compiled = {};
    Object.defineProperty(client, 'figures', { get: () => ({ ...state, compiler: 'found', compiled: window.compiled }), set: (s) => { state = s; } });
    const fetched = window.fetch;
    window.held = null;
    window.fetch = async (url, init) => {
      if (window.held && String(url).endsWith('data/decay.csv')) await new Promise((go) => window.held.push(go));
      return fetched(url, init);
    };
  })()`);
  await page.evaluate(`${E}.state('shell.format').checked || ${E}.exec('shell.format')`);
  await click(page, await center(page, `.reveal .slides > section.present .tikz[data-figure="decay"]`));
  await page.waitFor(`${GROUPS} === 'Curve 1,Curve 2,X Axis,Y Axis'`);
  assert.deepEqual((await pane(page)).warnings, ['', '']);

  const figure = fromHeader('data/decay.csv', ['t', 'x', 'y pos']);
  figure.axes.y.label = 'of another person';
  writeFileSync(join(folder.talk, 'tikz/decay.tex'), writeFigure(figure));
  await page.evaluate(`(() => {
    const client = window.BeesonSession.client();
    window.held = [];
    window.compiled = { decay: 1 };
    client.emit('figures', client.figures);
  })()`);
  await page.waitFor('window.held.length === 1');
  await set(page, 'Curve 1', 'Curve 1', 'lost');
  await page.waitFor(`document.querySelector('${PANEL} .ed-warn').title.startsWith('Someone else changed tikz/decay.tex')`);
  await page.evaluate('(() => { const all = window.held; window.held = null; all.forEach((go) => go()); })()');
  await page.waitFor(`document.querySelector('${field('Y Axis', 'Y Axis')}').value === 'of another person'`);
  assert.equal(await page.evaluate(`document.querySelector('${field('Curve 1', 'Curve 1')}').value`), 'x');
  assert.equal(read(), writeFigure(figure));

  await set(page, 'Curve 1', 'Curve 1', 'kept');
  figure.curves[0].label = 'kept';
  await until(() => read() === writeFigure(figure), 'the next edit to be written');
  await wait(page);
  assert.deepEqual((await pane(page)).warnings, ['', '']);
  assert.equal(await page.evaluate(`document.querySelector('${field('Curve 1', 'Curve 1')}').value`), 'kept');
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
    await page.waitFor(`${GROUPS} === 'Curve 1,Curve 2,X Axis,Y Axis'`);
    await page.evaluate(`(window.__state = document.querySelector('${PANEL} .ed-compiled'), true)`);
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
