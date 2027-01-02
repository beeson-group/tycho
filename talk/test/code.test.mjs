import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';

const view = (root) => `(() => {
  const codes = [...${root}.querySelectorAll('pre > code')];
  const top = codes.filter((c) => !c.classList.contains('fragment') || c.classList.contains('visible')).pop();
  const rows = [...top.querySelectorAll('tr')];
  const lit = rows.filter((row) => row.classList.contains('highlight-line'));
  const dim = rows.find((row) => !lit.includes(row));
  const opacity = (el) => el && getComputedStyle(el).opacity;
  return { lit: lit.map((row) => rows.indexOf(row) + 1), opacity: [opacity(top), opacity(lit[0]), opacity(dim)] };
})()`;

const still = `(async () => {
  const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  await frame();
  for (let running; (running = Reveal.getCurrentSlide().getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition)).length;) {
    await Promise.all(running.map((a) => a.finished.catch(() => {})));
    await frame();
  }
  return true;
})()`;

const EXPECTED = [[1, 2, 3], [4], [5, 6, 7], [8, 9]].map((lit) => ({ lit, opacity: ['1', '1', '0.35'] }));
const SLIDE = `[...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => s.querySelector('pre code'))`;

test('the code box of the demo deck is colored, and each step lights the next group of its lines', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test-deck.html', 'theme=dark'));
  await page.waitFor(deckSettled);
  await page.evaluate(`Reveal.slide(${SLIDE})`);

  const tokens = await page.evaluate(`Object.fromEntries([...Reveal.getCurrentSlide().querySelectorAll('pre > code:first-child [class^="hljs-"]')]
    .map((e) => [e.className, getComputedStyle(e).color]))`);
  assert.equal(tokens['hljs-keyword'], 'rgb(169, 112, 255)');
  assert.equal(tokens['hljs-title function_'], 'rgb(255, 122, 61)');
  assert.equal(tokens['hljs-built_in'], 'rgb(61, 139, 255)');
  assert.equal(tokens['hljs-number'], 'rgb(255, 210, 63)');
  assert.ok(tokens['hljs-ln-n'], 'the lines are numbered');

  const seen = [];
  for (let i = 0; i < EXPECTED.length; i++) {
    if (i) await page.evaluate('Reveal.next()');
    await page.evaluate(still);
    seen.push(await page.evaluate(view('Reveal.getCurrentSlide()')));
  }
  assert.deepEqual(seen, EXPECTED);
  assert.equal(await page.evaluate(`Reveal.getCurrentSlide().hasAttribute('data-complete')`), true);
  assert.deepEqual(page.errors, []);
});

