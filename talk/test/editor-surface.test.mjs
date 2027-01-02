import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { byteExact, center, click, drag, frames, panes, press, render, saveAndReopen, state, type, undo } from './helpers/editor.mjs';

const LAYOUTS = 'test/pages/editor-layouts.html';
const PLATFORMS = ['mac', 'other'];
const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
const PANEL = '#beeson-edit-panel-format';
const SURFACE_SLIDE = 11;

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

const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
const redo = (page) => page.evaluate('window.BeesonEditor.redo()');

let last = null;

async function deckPage(platform, slide, deck = LAYOUTS) {
  await last?.close().catch(() => {});
  const page = await browser.newPage();
  last = page;
  await page.send('Page.bringToFront');
  await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(deck, 'utf8');
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(status.problems, []);
  if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
  await page.evaluate(`Reveal.slide(${slide})`);
  await frames(page);
  return page;
}

async function inScope(page) {
  const now = textProblems(await render(page), THEME);
  for (const p of textProblems(page.source, THEME)) {
    const i = now.indexOf(p);
    if (i >= 0) now.splice(i, 1);
  }
  assert.deepEqual(now, []);
}

async function until(page, edits) {
  let expected = page.source;
  for (const [a, b] of edits) expected = expected.replace(a, () => b);
  await page.waitFor(`window.BeesonEditor.render() === ${JSON.stringify(expected)}`).catch(() => {});
  await byteExact(page, edits);
}

async function roundTrip(page, edits, label, before = []) {
  await until(page, edits);
  await inScope(page);
  if (label) assert.equal((await state(page, 'edit.undo')).label, `Undo ${label}`);
  await undo(page);
  await byteExact(page, before);
  await redo(page);
  await byteExact(page, edits);
}

let saves = 0;
async function saved(page, edits) {
  const { text } = await saveAndReopen(page, `surface-${++saves}.html`);
  page.source = text;
  await byteExact(page);
  assert.ok(edits.every(([, b]) => text.includes(b)));
}

for (const platform of PLATFORMS) {
  test(`a drag turns a surface without moving it, and Use Current View writes its camera (${platform})`, async () => {
    const page = await deckPage(platform, SURFACE_SLIDE);
    const camera = () => page.evaluate(`Beeson.surfaces.find((s) => document.querySelector('.reveal section.present').contains(s.el)).view()`);
    assert.deepEqual((await camera()).written, { azimuth: -60, elevation: 32, zoom: 1, turn: 90, zscale: 1 });
    await drag(page, '.reveal section.present .surface', { dx: 80, dy: 30 });
    await frames(page);
    const turned = await camera();
    assert.ok(Math.abs(turned.azimuth + 60) > 10, `the azimuth is ${turned.azimuth}`);
    assert.ok(turned.elevation > 32);
    await byteExact(page);
    assert.deepEqual(await panes(page), ['surface', 'arrange']);
    assert.equal(await page.evaluate(`document.querySelector('${PANEL} input[name="Azimuth"]').value`), String(Math.round(turned.azimuth)));
    await exec(page, 'surface.useView');
    const az = Math.round(turned.azimuth), el = Math.round(turned.elevation);
    const tag = '<div class="surface" data-function="effective-potential" data-mu="0.05">';
    const edit = [tag, tag.replace('>', ` data-azimuth="${az}" data-elevation="${el}">`)];
    await roundTrip(page, [edit], 'Use Current View');
    assert.equal(await page.evaluate(`document.querySelector('${PANEL} input[name="Azimuth"]').value`), String(az));
    assert.equal(Math.round((await camera()).azimuth), az);
    await undo(page);
    await frames(page);
    assert.equal(Math.round((await camera()).azimuth), -60);
    await redo(page);
    await click(page, `${PANEL} input[name="Azimuth"]`);
    await page.evaluate(`document.querySelector('${PANEL} input[name="Azimuth"]').select()`);
    assert.deepEqual(await page.evaluate(`['Azimuth', 'Zoom'].map((name) => document.querySelector('${PANEL} input[name="' + name + '"]').inputMode)`), ['text', 'decimal'], 'the keyboard of a phone has no minus sign for the azimuth');
    await type(page, '−20');
    await press(page, 'Enter');
    assert.equal(await page.evaluate(`document.querySelector('${PANEL} input[name="Azimuth"]').value`), '-20');
    await press(page, 'Mod+z');
    await frames(page);
    assert.equal(await page.evaluate(`document.querySelector('${PANEL} input[name="Azimuth"]').value`), String(az));
    await byteExact(page, [edit]);
    await click(page, `${PANEL} input[name="Azimuth"]`);
    await page.evaluate(`document.querySelector('${PANEL} input[name="Azimuth"]').select()`);
    await type(page, '200');
    await press(page, 'Enter');
    const field = [tag, tag.replace('>', ` data-azimuth="-160" data-elevation="${el}">`)];
    await roundTrip(page, [field], 'Surface Azimuth', [edit]);
    await exec(page, 'surface.zscale', { value: 0.5 });
    const scaled = [tag, tag.replace('>', ` data-azimuth="-160" data-elevation="${el}" data-zscale="0.5">`)];
    await roundTrip(page, [scaled], 'Surface Z Scale', [field]);
    assert.equal((await camera()).written.zscale, 0.5);
    const at = await center(page, '.reveal section.present .surface');
    await click(page, at, { button: 'right' });
    assert.ok(await page.evaluate(`[...document.querySelectorAll('.beeson-edit-menu [role="menuitem"]')].some((i) => i.textContent.includes('Use Current View'))`));
    await press(page, 'Escape');
    await saved(page, [scaled]);
    assert.deepEqual(page.errors, []);
  });

}
