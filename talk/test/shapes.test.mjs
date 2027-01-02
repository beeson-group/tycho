import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { shapePath } from '../src/shapes.ts';

const PAGE = 'test/pages/shapes.html';

const looks = (page) => page.evaluate(`[...Reveal.getCurrentSlide().querySelectorAll('.shape')].map((el) => {
  const s = getComputedStyle(el);
  const svg = el.querySelector(':scope > svg');
  const path = svg?.querySelector('path');
  const ps = path ? getComputedStyle(path) : null;
  const p = el.querySelector('p');
  const r = el.getBoundingClientRect(), w = p?.getBoundingClientRect();
  return { border: s.borderTopWidth + ' ' + s.borderTopStyle + ' ' + s.borderTopColor, radius: s.borderTopLeftRadius, bg: s.backgroundColor,
    svg: !!svg, hidden: svg?.getAttribute('aria-hidden') ?? null, d: path?.getAttribute('d') ?? null, fill: ps?.fill ?? null, stroke: ps?.stroke ?? null, strokeWidth: ps?.strokeWidth ?? null,
    flip: svg ? getComputedStyle(svg).scale : null, words: p ? getComputedStyle(p).color : null, center: w ? Math.round(w.left + w.width / 2 - r.left - r.width / 2) : null, pointer: s.pointerEvents };
})`);
const token = (page, name) => page.evaluate(`(() => { const d = document.createElement('div'); d.style.color = 'var(${name})'; Reveal.getCurrentSlide().append(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`);
const mixed = (page, tone, pct, over) => page.evaluate(`(() => { const d = document.createElement('div'); d.style.color = 'color-mix(in srgb, var(${tone}) ${pct}%, ${over})'; Reveal.getCurrentSlide().append(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`);

test('each geometry of the test deck is displayed in both modes, with the outline in the tone over its tint', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const theme of ['dark', 'light']) {
    await page.goto(deckUrl(PAGE, `theme=${theme}&still`));
    await page.waitFor(deckSettled);
    const text = await token(page, '--text');
    const accent = await token(page, '--accent');
    const [plain, rounded, ellipse, translucent] = await looks(page);
    assert.equal(plain.border, `3px solid ${text}`, theme);
    assert.equal(plain.bg, await mixed(page, '--text', 20, 'var(--bg)'), theme);
    assert.equal(plain.radius, '0px');
    assert.equal(plain.words, text);
    assert.equal(plain.center, 0);
    assert.equal(plain.pointer, 'none');
    assert.equal(plain.svg, false);
    assert.equal(rounded.border, `6px solid ${accent}`, theme);
    assert.equal(rounded.radius, '24px');
    assert.equal(rounded.bg, await mixed(page, '--accent', 20, 'var(--bg)'), theme);
    assert.equal(rounded.words, text, 'the words keep the color of the text');
    assert.equal(ellipse.radius, '50%');
    assert.equal(ellipse.bg, 'rgba(0, 0, 0, 0)');
    assert.equal(ellipse.border, `3px solid ${await token(page, '--red')}`);
    assert.equal(translucent.border.split(' ')[0], '0px');
    assert.equal(translucent.bg, await mixed(page, '--bg', 75, 'transparent'));
    await page.evaluate('Reveal.slide(1)');
    await page.waitFor(deckSettled);
    const drawn = await looks(page);
    assert.deepEqual(drawn.map((s) => [s.svg, s.hidden, s.border.split(' ')[0], s.bg]), drawn.map(() => [true, 'true', '0px', 'rgba(0, 0, 0, 0)']), theme);
    const [triangle, arrow, , brace, , equals] = drawn;
    assert.equal(triangle.d, 'M100 1.5L198.5 158.5L1.5 158.5Z');
    assert.equal(triangle.stroke, text);
    assert.equal(triangle.strokeWidth, '3px');
    assert.equal(triangle.fill, await mixed(page, '--text', 20, 'var(--bg)'));
    assert.equal(arrow.stroke, await token(page, '--blue'));
    assert.equal(brace.fill, 'none');
    assert.equal(brace.flip, '-1 1');
    assert.equal(brace.d, shapePath('brace', 80, 400, 3));
    assert.equal(equals.strokeWidth, '0px');
    assert.deepEqual(page.errors, []);
  }
});

test('a shape is displayed again at a change of its size and class, and a shape added after the start by Beeson.mount', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl(PAGE, 'still'));
  await page.waitFor(deckSettled);
  await page.evaluate('Reveal.slide(1)');
  await page.waitFor(deckSettled);
  const frame = 'new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))';
  const slide = 'Reveal.getCurrentSlide()';
  await page.evaluate(`${slide}.querySelector('.triangle').style.width = '400px'`);
  await page.evaluate(frame);
  assert.equal(await page.evaluate(`${slide}.querySelector('.triangle > svg path').getAttribute('d')`), 'M200 1.5L398.5 158.5L1.5 158.5Z');
  await page.evaluate(`${slide}.querySelector('.triangle').classList.replace('triangle', 'rounded')`);
  await page.evaluate(frame);
  assert.equal(await page.evaluate(`!!${slide}.querySelector('.rounded > svg')`), false);
  await page.evaluate(`${slide}.querySelector('.shape.rounded').classList.replace('rounded', 'plus')`);
  await page.evaluate(frame);
  assert.ok(await page.evaluate(`${slide}.querySelector('.shape.plus > svg path').getAttribute('d').startsWith('M')`));
  await page.evaluate(`${slide}.querySelector('.shape.plus').classList.add('weight-8')`);
  await page.evaluate(frame);
  assert.equal(await page.evaluate(`getComputedStyle(${slide}.querySelector('.shape.plus > svg path')).strokeWidth`), '8px');
  assert.ok(await page.evaluate(`${slide}.querySelector('.shape.plus > svg path').getAttribute('d').startsWith('M')`));
  const added = await page.evaluate(`(() => {
    const el = Object.assign(document.createElement('div'), { className: 'shape arrow-both' });
    el.style.cssText = 'width: 300px; height: 100px';
    ${slide}.append(el);
    window.Beeson.mount(el);
    return el.querySelectorAll(':scope > svg').length;
  })()`);
  assert.equal(added, 1);
  await page.evaluate(`window.Beeson.mount(${slide})`);
  assert.deepEqual(await page.evaluate(`[...${slide}.querySelectorAll('.arrow-both')].map((el) => el.querySelectorAll(':scope > svg').length)`), [1, 1]);
  assert.deepEqual(page.errors, []);
});

