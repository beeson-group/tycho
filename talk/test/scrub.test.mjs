import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch, printView } from '../scripts/chrome.mjs';

async function openDeck(t, query = '', { deck = 'test-deck.html', ...size } = {}) {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage(size);
  await page.goto(deckUrl(deck, query));
  await page.waitFor(deckSettled);
  const mouse = (type, x, y) => page.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
  const key = (code, k) => page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: code, key: k })
    .then(() => page.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: code, key: k }));
  const rest = async (x = 960) => {
    await mouse('mouseMoved', x, 1075);
    await page.waitFor(scrubbing);
  };
  const click = async (at, y = 1075) => {
    const x = Math.min(at, 1918);
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
  };
  const finger = (type, x, y) => page.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, radiusX: 4, radiusY: 4, force: 1, id: 1 }] });
  return { page, mouse, key, rest, click, finger };
}

const scrubbing = `document.querySelector('.reveal').classList.contains('scrubbing')`;

const tickX = (i) => `(() => {
  const band = document.querySelector('.scrub').getBoundingClientRect();
  return band.left + band.width * parseFloat(document.querySelectorAll('.scrub-tick')[${i}].style.left) / 100;
})()`;
const shown = `(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, y: (r.top + r.bottom) / 2 }; };
  const band = box(document.querySelector('.scrub'));
  return {
    band,
    ticks: [...document.querySelectorAll('.scrub-tick')].map((t) => ({
      number: t.firstChild.textContent, x: band.left + (band.right - band.left) * parseFloat(t.style.left) / 100,
      numbered: getComputedStyle(t.firstChild).visibility === 'visible', classes: [...t.classList].slice(1),
    })),
    names: [...document.querySelectorAll('.scrub-name')].map((n) => ({ text: n.textContent, ...box(n), classes: [...n.classList].slice(1) })),
    heading: document.querySelector('.scrub-heading').textContent,
  };
})()`;
const current = `({ h: Reveal.getIndices().h, f: Reveal.getIndices().f, heading: Reveal.getCurrentSlide().querySelector('h1, h2').textContent })`;

test('a click on a tick ahead shows its slide at its first step, and a click on a tick behind shows every step',{ timeout: 60000 }, async (t) => {
  const { page, mouse, rest, click } = await openDeck(t);
  await rest();
  const deck = await page.evaluate(`(() => {
    const slides = Reveal.getSlides();
    const stepped = slides.map((s, i) => i).filter((i) => i > 0 && i < slides.length - 1 && slides[i].querySelector('.fragment'));
    return { ahead: stepped[1], behind: stepped[0], last: slides.length - 1, h: slides.map((s) => Reveal.getIndices(s).h) };
  })()`);
  assert.ok(deck.behind > 0 && deck.ahead > deck.behind, 'the demo deck has two slides with steps between its first and its last numbered slide');

  const x = await page.evaluate(tickX(deck.ahead));
  await mouse('mouseMoved', x, 1075);
  const hovered = await page.evaluate(shown);
  assert.ok(hovered.ticks[deck.ahead].classes.includes('hover'));
  assert.notEqual(hovered.heading, '');
  await click(x);
  await page.waitFor(`Reveal.getIndices().h === ${deck.h[deck.ahead]}`);
  assert.equal(await page.evaluate(`Reveal.getCurrentSlide().querySelectorAll('.fragment.visible').length`), 0);
  await page.waitFor(`document.querySelectorAll('.scrub-tick')[${deck.ahead}].classList.contains('now')`);

  await click(await page.evaluate(tickX(deck.last)));
  await page.waitFor(`Reveal.getIndices().h === ${deck.h[deck.last]}`);
  await click(await page.evaluate(tickX(deck.behind)));
  await page.waitFor(`Reveal.getIndices().h === ${deck.h[deck.behind]}`);
  const steps = await page.evaluate(`[Reveal.getCurrentSlide().querySelectorAll('.fragment.visible').length, Reveal.getCurrentSlide().querySelectorAll('.fragment').length]`);
  assert.equal(steps[0], steps[1]);
});

const phone = { width: 844, height: 390, mobile: true };

test('a finger at rest in the reach opens the band, and the slide of the tick under it is shown when it is lifted', { timeout: 60000 }, async (t) => {
  const { page, finger } = await openDeck(t, '', phone);
  await page.evaluate('Reveal.slide(3)');
  const before = await page.evaluate('Reveal.getIndices()');
  await finger('touchStart', 200, 375);
  await page.waitFor(scrubbing);
  const band = await page.evaluate(shown);
  const target = band.ticks.at(-2);
  await finger('touchMove', target.x, 372);
  await page.waitFor(`document.querySelectorAll('.scrub-tick')[${band.ticks.length - 2}].classList.contains('hover')`);
  assert.deepEqual(await page.evaluate('Reveal.getIndices()'), before);
  const heading = await page.evaluate(`document.querySelector('.scrub-heading').textContent`);
  assert.ok(heading.startsWith(`${target.number} · `), `the number of the tick is written before the heading, in "${heading}"`);
  await finger('touchEnd');
  await page.waitFor(`Reveal.getSlidePastCount() === ${band.ticks.length - 2}`);
  assert.equal(await page.evaluate(scrubbing), false);
  assert.ok(heading.endsWith((await page.evaluate(current)).heading));
});

const counted = `(() => {
  window.calls = { enter: 0, exit: 0 };
  let full = null;
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => full });
  document.documentElement.requestFullscreen = () => { calls.enter++; full = document.documentElement; document.dispatchEvent(new Event('fullscreenchange')); return Promise.resolve(); };
  document.exitFullscreen = () => { calls.exit++; full = null; document.dispatchEvent(new Event('fullscreenchange')); return Promise.resolve(); };
})()`;

test('F enters full screen and leaves it', { timeout: 60000 }, async (t) => {
  const { page, key } = await openDeck(t);
  await page.evaluate(counted);
  await key(70, 'f');
  assert.deepEqual(await page.evaluate('calls'), { enter: 1, exit: 0 });
  await key(70, 'f');
  assert.deepEqual(await page.evaluate('calls'), { enter: 1, exit: 1 });
});

test('a deck in a window as narrow as a phone is shown as slides, not as the scroll view of reveal.js', { timeout: 60000 }, async (t) => {
  const { page } = await openDeck(t, '', { width: 390, height: 844, mobile: true });
  assert.equal(await page.evaluate('Reveal.isScrollView()'), false);
});

test('a hidden slide does not take a number, before the closing slide or after it, in the show, in the print view, and on the band', { timeout: 60000 }, async (t) => {
  const { page, rest } = await openDeck(t, '', { deck: 'test/pages/appendix-sections.html' });
  const deck = 'test/pages/appendix-sections.html';
  const shown = await page.evaluate(`[...document.querySelectorAll('.reveal .slides > section')].map((s, i) => {
    Reveal.slide(i);
    return [s.querySelector('h1, h2').textContent, document.querySelector('.reveal .slide-number').textContent.replace(/\\s+/g, ' ').trim()];
  })`);
  const NUMBERS = [
    ['A title', ''], ['Chapter one', ''], ['First', '1 / 2'], ['Second', '2 / 2'], ['Thank you', ''], ['Loose slide', 'A1'],
    ['Convergence proofs', 'A2'], ['Proof one', 'A3'], ['After the hidden part', 'A4'], ['Numerical data', 'A5'], ['Table one', 'A6'],
  ];
  assert.deepEqual(shown, NUMBERS);

  await page.evaluate(`Reveal.slide(${NUMBERS.findIndex(([h]) => h === 'Table one')})`);
  await rest();
  await page.evaluate('Reveal.slide(0)');
  await page.waitFor(`document.querySelector('.scrub-name.viewed')?.textContent === 'A6'`);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.scrub-tick')].map((t) => t.firstChild.textContent)`), ['1', '2']);

  await printView(page, deckUrl(deck, 'print-pdf&still'));
  const printed = await page.evaluate(`[...document.querySelectorAll('.pdf-page')].map((p) => [p.querySelector('h1, h2').textContent, p.querySelector('.slide-number-pdf')?.textContent.replace(/\\s+/g, '') ?? ''])`);
  assert.deepEqual(printed, NUMBERS.map(([h, n]) => [h, n.replace(/ /g, '')]));
});

