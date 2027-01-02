import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { fromHeader, writeFigure } from '../src/editor/tex/from-data.ts';
import { front } from './helpers/apply.mjs';
import { open as openSession, sessionUrl, TALK } from './helpers/client.mjs';
import { center, choose, click, editorPage, frames, panes, places, press, showPane, type, VALUE, withoutHover } from './helpers/editor.mjs';
import { startEdit, stopEdit, talkFolder } from './helpers/session.mjs';

const PANEL = '#beeson-edit-panel-format';
const SIZES = [['a desktop', { width: 1440, height: 1200 }], ['a phone', { width: 390, height: 844, mobile: true }]];
const ROWS = ['Backdrop', 'Center X', 'Center Y', 'Half Height', 'Live', 'Duration', 'Start'];
const POINTS = ['L1', 'L2', 'Moon', 'Earth'];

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

const labels = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows :is(.label, h5)')].filter((el) => el.checkVisibility()).map((el) => el.textContent)`);
const buttons = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-btn')].filter((el) => el.checkVisibility()).map((el) => el.textContent)`);
const warnings = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-warn')].filter((el) => el.checkVisibility({ visibilityProperty: true })).map((el) => el.title)`);
const spots = async (page) => (await places(page, VALUE)).map((part) => part.replace(' off ', ' '));
const lines = (page) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-rows :is(.ed-line, .ed-btn)')].filter((el) => el.checkVisibility())
  .map((el) => { const r = el.getBoundingClientRect(); return [(el.querySelector('.label') ?? el).textContent, r.left, r.top, r.width, r.height].join(' '); })`);
const exec = async (page, id, arg) => {
  await page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${JSON.stringify(id)}, ${JSON.stringify(arg ?? null)} ?? undefined)).then(() => true)`);
  await frames(page);
};
const pressButton = (page, text) => page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-btn')].find((b) => b.textContent === ${JSON.stringify(text)}).click()`);

async function plain(page) {
  const [line, button] = (await withoutHover(page)) ? [44, 40] : [34, 26];
  const found = await page.evaluate(`(() => {
    const shown = (q) => [...document.querySelectorAll('${PANEL} ' + q)].filter((el) => el.checkVisibility());
    const low = (q) => Math.min(...shown(q).map((el) => el.getBoundingClientRect().height));
    const panel = document.querySelector('${PANEL}').getBoundingClientRect();
    return {
      line: low('.ed-rows .ed-line'),
      button: low('.ed-rows .ed-btn'),
      old: shown(':is(h6, .ed-note, .ed-seg, .ed-label, select, fieldset)').length,
      wide: shown('.ed-rows :is(.label, .ed-btn)').filter((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).display !== 'inline').map((el) => el.textContent),
      out: shown('.ed-rows *').filter((el) => el.getBoundingClientRect().right > panel.right).map((el) => el.className),
    };
  })()`);
  assert.deepEqual(found, { line, button, old: 0, wide: [], out: [] });
}

async function pick(page, name, label) {
  await page.evaluate(`document.querySelector('${PANEL} [aria-label="${name}"]').scrollIntoView({ block: 'center' })`);
  await choose(page, name, label);
  await page.evaluate(`document.querySelectorAll('.beeson-edit-inspector, .beeson-edit-inspector *').forEach((el) => { el.scrollTop = 0; })`);
  await frames(page);
}

for (const [where, size] of SIZES) {
  test(`a backdrop has one list of rows, which stay in place when a control is used or the drawing is changed, on ${where}`, async (t) => {
    const page = await editorPage(browser, { query: 'edit&still&edit-platform=mac', page: size });
    t.after(() => page.close());
    await page.evaluate('Reveal.slide(1)');
    await frames(page);
    await exec(page, 'backdrop.select');
    await showPane(page, 'backdrop');
    await pick(page, 'Family', '7');
    assert.deepEqual(await panes(page), ['backdrop']);
    assert.deepEqual(await labels(page), [...ROWS, 'Colormap', 'Family', 'Frame', 'Branch']);
    assert.deepEqual(await buttons(page), ['Replace Backdrop…', 'Zoom In', 'Zoom Out', 'Add Label']);
    await plain(page);
    const before = await spots(page);
    const first = (await lines(page)).slice(0, 10);
    assert.ok(before.length > 40, `only ${before.length} parts are compared`);
    for (const [name, label] of [['Frame', 'Inertial'], ['Branch', 'Apoapsis'], ['Colormap', 'Plasma'], ['Colormap', 'Palette']]) {
      await pick(page, name, label);
      assert.deepEqual(await spots(page), before, `a part is moved by ${label}`);
    }
    for (const [id, arg] of [['backdrop.live'], ['backdrop.half', { value: 12.34 }], ['backdrop.zoomIn'], ['backdrop.duration', { value: 120 }], ['arrange.lock'], ['arrange.unlock']]) {
      await exec(page, id, arg);
      assert.deepEqual(await spots(page), before, `a part is moved by ${id}`);
    }
    await pick(page, 'Family', '11');
    assert.deepEqual(await labels(page), [...ROWS, 'Colormap', 'Family', 'Frame']);
    for (const [name, more, button = true] of [['Cislunar Manifolds', POINTS], ['Poincaré Sections', ['System'], false], ['Invariant Tori', ['Plane', 'All Tori', ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `α = ${(n / 50).toFixed(2)}`)], false], ['Saddle Manifolds', []]]) {
      await pick(page, 'Backdrop', name);
      assert.deepEqual(await labels(page), [...ROWS, ...more]);
      await plain(page);
      assert.deepEqual((await lines(page)).slice(0, button ? 10 : 9), first.slice(0, button ? 10 : 9), `a row is moved by ${name}`);
    }
    assert.deepEqual(await warnings(page), []);
    assert.deepEqual(page.errors, []);
  });

  test(`the papers of a citation are rows, which stay in place when a paper is added or a key is missing, on ${where}`, async (t) => {
    for (const key of ['koon2000', 'absent1900']) {
      const deck = `test/pages/tex-sheets/.${key}-${size.width}.html`;
      const source = readFileSync('test/pages/tex-sheets/index.html', 'utf8').replaceAll('data-key="koon2000"', `data-key="${key}"`);
      writeFileSync(deck, source);
      t.after(() => rmSync(deck, { force: true }));
      const page = await browser.newPage(size);
      t.after(() => page.close());
      await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=mac`);
      await page.waitFor(deckSettled);
      await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
      assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(source)})`)).problems, []);
      await page.evaluate(`Reveal.slide(Reveal.getIndices(document.querySelector('.reveal cite[data-key="${key}"]').closest('section')).h)`);
      await frames(page);
      await click(page, `.reveal section.present cite[data-key="${key}"]`);
      await page.waitFor(`!!document.querySelector('${PANEL} [role="group"][aria-label="${key}"] .ed-btn')`);
      await page.evaluate(`document.querySelector('${PANEL} [data-pane="citation"]').scrollIntoView()`);
      await frames(page);
      assert.deepEqual(await warnings(page), key === 'koon2000' ? [] : ['absent1900 is not in references.bib.']);
      assert.equal(await page.evaluate(`document.querySelector('${PANEL} [data-pane="citation"] .value').textContent`), key === 'koon2000' ? 'Open DOI' : '');
      await plain(page);
      const paper = (q = '') => page.evaluate(`[...document.querySelectorAll('${PANEL} [data-pane="text"] *, ${PANEL} [role="group"][aria-label="${key}"]${q}, ${PANEL} [role="group"][aria-label="${key}"] *')].filter((el) => !el.closest('svg') && el.getClientRects().length).map((el) => { const r = el.getBoundingClientRect(); return [el.localName, r.left, r.top, r.width, r.height].join(' '); })`);
      const before = await paper();
      await pressButton(page, 'Add Paper…');
      await page.waitFor(`document.activeElement === document.querySelector('.beeson-cite input[type=search]')`);
      await type(page, 'szeb');
      await page.waitFor(`document.querySelectorAll('.beeson-cite li[data-key]').length === 1`);
      await press(page, 'Enter');
      await page.waitFor(`!!document.querySelector('${PANEL} [aria-label="szebehely1967"]')`);
      await frames(page);
      assert.deepEqual(await paper(), before, 'a part of the first paper is moved by the second');
      assert.deepEqual(page.errors.filter((e) => !/404/.test(e)), []);
    }
  });

  test(`a TikZ figure has one list of rows, which stay in place when it is locked, and a missing TeX is a warning of the first row, on ${where}`, { timeout: 120000 }, async (t) => {
    const source = writeFigure(fromHeader('data/decay.csv', ['t', 'x', 'y pos']));
    const tag = (name, x) => `<div class="tikz" data-figure="${name}" style="width: 500px; height: 300px; translate: ${x}px 0px"></div>`;
    const folder = talkFolder(t, TALK.replace('<p>First slide</p>', `<p>First slide</p>\n  ${tag('decay', 0)}\n  ${tag('lost', 600)}`));
    for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(folder.talk, dir), { recursive: true });
    for (const name of ['tikz', 'data', 'empty']) mkdirSync(join(folder.talk, name));
    for (const [name, text] of [['data/decay.csv', 't,x,y pos\n0,1,0\n1,0.5,0.2\n'], ['tikz/decay.tex', source], ['tikz/lost.tex', source.replace('\\end{axis}', '\\draw (0,0) -- (1,1);\n\\end{axis}')]]) writeFileSync(join(folder.talk, name), text);
    const edit = await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config, TYCHO_TALK_TEXBIN: join(folder.talk, 'empty') } });
    t.after(async () => {
      await stopEdit(edit);
      rmSync(folder.root, { recursive: true, force: true });
    });
    const page = await openSession(browser, sessionUrl(edit), { ...size, mobile: !!size.mobile });
    t.after(() => page.close());
    await front(page);
    await showPane(page, 'slide');
    const select = async (name) => {
      await click(page, await center(page, `.reveal .slides > section.present .tikz[data-figure="${name}"]`));
      await page.waitFor(`document.querySelector('${PANEL} .ed-rows .value')?.textContent === '${name}.tex' && !!document.querySelector('${PANEL} [aria-label="Labels"]')`);
      await frames(page);
    };
    await select('decay');
    const axis = (key) => [`${key} Axis`, 'Min', 'Max', 'Logarithmic'];
    const curve = (n) => [`Curve ${n}`, 'Column', 'Kind', 'Color'];
    assert.deepEqual(await panes(page), ['tikz', 'arrange']);
    assert.deepEqual(await labels(page), ['Name', 'Data', ...curve(1), ...curve(2), ...axis('X'), ...axis('Y'), 'Labels']);
    assert.deepEqual(await buttons(page), ['Replace…', 'Delete Curve', 'Delete Curve', 'Add Curve']);
    assert.equal(await page.evaluate(`document.querySelector('${PANEL} .ed-compiled').textContent`), 'Not compiled');
    const sentences = await warnings(page);
    assert.equal(sentences.length, 1);
    assert.match(sentences[0], /latex and dvisvgm/);
    await plain(page);
    const before = await spots(page);
    for (const id of ['arrange.lock', 'arrange.unlock']) {
      await exec(page, id);
      assert.deepEqual(await spots(page), before, `a part is moved by ${id}`);
    }
    await select('lost');
    assert.equal((await warnings(page))[1], 'The source is no longer in the shape written with From Data, hence these fields are off. Edit it with Edit Source…');
    assert.equal(await page.evaluate(`[...document.querySelectorAll('${PANEL} [data-pane="tikz"] :is(input, button:not(.ed-warn))')].every((el) => el.disabled || el.type === 'file')`), true);
    await plain(page);
    assert.deepEqual(page.errors.filter((e) => !/tikz\/[\w-]+\.js/.test(e)), []);
  });
}
