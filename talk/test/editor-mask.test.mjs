import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { click, drag, frames, press, render, saveAndReopen, state, undo } from './helpers/editor.mjs';

const LAYOUTS = 'test/pages/editor-layouts.html';
const PLATFORMS = ['mac', 'other'];
const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));

const DARK = '<img class="for-dark" src="../../figures/figure-dark.png" alt="A figure, dark version">';
const LIGHT = '<img class="for-light" src="../../figures/figure-light.png" alt="A figure, light version">';
const TUBES = '<div class="backdrop" data-backdrop="tubes" data-cx="0.97" data-cy="0" data-half="0.5">';
const IMG = 'section.present figure.figure-box img.for-dark';
const BAR = 'dialog.beeson-mask-bar';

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

const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
const url = (platform) => `${server.origin}/${LAYOUTS}?edit&still&edit-platform=${platform}`;
const editing = (page) => page.evaluate(`!!document.querySelector('${BAR}[open]')`);
const written = async (page) => (await render(page)).match(/<img class="for-dark"[^>]*?(?: style="([^"]*)")?>/)[1] ?? null;

async function maskPage(platform, n) {
  await last?.close().catch(() => {});
  const page = await browser.newPage();
  last = page;
  await page.goto(url(platform));
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(LAYOUTS, 'utf8');
  const s = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(s.problems, []);
  await page.evaluate(`Reveal.slide(${n})`);
  await frames(page);
  return page;
}

async function selectImage(page) {
  await click(page, 'section.present p');
  await click(page, IMG);
  await click(page, IMG);
}

async function zoomTo(page, z) {
  await page.evaluate(`(() => {
    const s = document.querySelector('${BAR} input[type=range]');
    const [lo, hi] = [Number(s.dataset.lo), Number(s.dataset.hi)];
    s.value = String(Math.round(Math.log(${z} / lo) / Math.log(hi / lo) * 1000));
    s.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await frames(page);
}

function replaced(text, before, after) {
  assert.equal(text.split(before).length, 2, `${before} does not occur once`);
  return text.replace(before, () => after);
}

const onPair = (text, style) => replaced(replaced(text, DARK, DARK.replace('>', ` style="${style}">`)), LIGHT, LIGHT.replace('>', ` style="${style}">`));

async function checkEdit(page, edited) {
  assert.deepEqual(textProblems(edited, THEME), textProblems(page.source, THEME));
  await undo(page);
  assert.equal(await render(page), page.source);
  await redo(page);
  assert.equal(await render(page), edited);
  const { text } = await saveAndReopen(page);
  assert.equal(text, edited);
}

for (const platform of PLATFORMS) {
  test(`a double click on an image, a drag, and the slider mask it, and Return applies (${platform})`, async () => {
    const page = await maskPage(platform, 3);
    await click(page, IMG, { count: 2 });
    await page.waitFor(`!!document.querySelector('${BAR}[open]')`);
    assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('.beeson-mask-window')).display`), 'block');
    await zoomTo(page, 1.5);
    assert.equal(await page.evaluate(`document.querySelector('${BAR} output').textContent`), '150%');
    const box = await page.evaluate(`(() => { const r = document.querySelector('.beeson-mask-window').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await drag(page, box, { dx: 30, dy: 10 });
    await press(page, 'Enter');
    assert.equal(await editing(page), false);
    const style = await written(page);
    assert.match(style, /^scale: 1\.5; clip-path: inset\(16\.667%\); object-position: -?[\d.]+(%|px) -?[\d.]+(%|px)$/);
    const edited = await render(page);
    assert.equal(edited, onPair(page.source, `${style}`));
    const seen = await page.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(IMG)});
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height, ow: el.offsetWidth };
    })()`);
    assert.ok(Math.abs(seen.w / seen.ow - 1.5 * (await page.evaluate('Reveal.getScale()'))) < 0.02);
    await checkEdit(page, edited);
  });

  if (platform === 'other') test(`Fill writes the mask as object-fit cover, and Reset Crop takes it off (${platform})`, async () => {
    const page = await maskPage(platform, 3);
    await click(page, IMG);
    await click(page, IMG);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await exec(page, 'image.editMask');
    await page.waitFor(`!!document.querySelector('${BAR}[open]')`);
    await click(page, `${BAR} button.fill`);
    assert.equal(await page.evaluate(`document.querySelector('${BAR} button.fill').getAttribute('aria-pressed')`), 'true');
    await click(page, `${BAR} button.done`);
    assert.equal(await editing(page), false);
    const edited = await render(page);
    assert.equal(edited, onPair(page.source, 'object-fit: cover'));
    await checkEdit(page, edited);
    await selectImage(page);
    assert.equal((await state(page, 'image.resetMask')).enabled, true);
    await exec(page, 'image.resetMask');
    assert.equal(await render(page), page.source);
    assert.equal((await state(page, 'image.resetMask')).enabled, false);
  });

  if (platform === 'other') test(`the window of a backdrop is dragged and scaled with its labels, and a cut edge is marked (${platform})`, async () => {
    const page = await maskPage(platform, 2);
    const lab = `(() => { const r = document.querySelector('section.present .backdrop .label').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`;
    const before = await page.evaluate(lab);
    assert.equal((await state(page, 'backdrop.edit')).enabled, true);
    await exec(page, 'backdrop.edit');
    await page.waitFor(`!!document.querySelector('${BAR}[open]')`);
    assert.equal(await page.evaluate(`document.querySelector('${BAR} .what').textContent`), 'Window');
    const box = await page.evaluate(`(() => { const r = document.querySelector('.beeson-mask-window').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await drag(page, box, { dx: -40, dy: 0 });
    const moved = await page.evaluate(lab);
    assert.ok(Math.abs(moved.x - before.x + 40) < 1.5 && Math.abs(moved.y - before.y) < 1.5, `the label moved from ${JSON.stringify(before)} to ${JSON.stringify(moved)}`);
    await zoomTo(page, 2);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.beeson-mask-cut')].map((c) => c.dataset.edge)`), ['left']);
    await press(page, 'Enter');
    assert.equal(await editing(page), false);
    assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-mask-cut').length`), 0);
    const edited = await render(page);
    const tag = edited.match(/<div class="backdrop" data-backdrop="tubes"[^>]*>/g)[1];
    assert.match(tag, /^<div class="backdrop" data-backdrop="tubes" data-cx="[\d.]+" data-cy="0" data-half="0\.25">$/);
    assert.notEqual(tag, TUBES);
    assert.equal(edited, replaced(page.source, TUBES, tag));
    const view = () => page.evaluate(`(() => { const o = Beeson.backdrops.find((b) => b.el.matches('section.present .backdrop')); return o.view; })()`);
    assert.equal((await view()).half, 0.25);
    await undo(page);
    assert.deepEqual(await view(), { cx: 0.97, cy: 0, half: 0.5 });
    const back = await page.evaluate(lab);
    assert.ok(Math.abs(back.x - before.x) < 1 && Math.abs(back.y - before.y) < 1);
    await redo(page);
    assert.equal((await view()).half, 0.25);
    await checkEdit(page, edited);
  });

}
