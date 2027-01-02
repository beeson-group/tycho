import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';

const PAGE = 'test/pages/tex/index.html';

const THEOREMS = (root) => `[...${root}.querySelectorAll('p.theorem')].map((p) => {
  const head = getComputedStyle(p, '::before'), end = getComputedStyle(p, '::after'), words = getComputedStyle(p);
  const first = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode();
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(first, 1);
  const em = p.querySelector('em');
  return {
    head: p.dataset.head,
    weight: head.fontWeight,
    slant: head.fontStyle,
    words: words.fontStyle,
    em: em ? getComputedStyle(em).fontStyle : '',
    indent: range.getBoundingClientRect().left - p.getBoundingClientRect().left > 2 * parseFloat(words.fontSize),
    square: end.content !== 'none' && end.float === 'right',
    red: head.color !== words.color,
    missing: p.dataset.missing !== undefined,
  };
})`;

const look = (head, weight, slant, words, more = {}) => ({ head, weight, slant, words, em: '', indent: true, square: false, red: false, missing: false, ...more });
const EXPECTED = [
  look('Definition 1.', '500', 'normal', 'normal'),
  look('Theorem 1 (stable manifold).', '500', 'normal', 'italic', { em: 'normal' }),
  look('Proof.', '400', 'italic', 'normal', { square: true }),
  look('Lemma 2.', '500', 'normal', 'italic'),
  look('Theorem 3.', '500', 'normal', 'italic'),
  look('Corollary.', '500', 'normal', 'italic'),
  look('Note 1.', '400', 'italic', 'normal'),
  look('Proof of Theorem 3.', '400', 'italic', 'normal', { square: true }),
  look('conjecture.', '500', 'normal', 'italic', { red: true, missing: true }),
  look('Theorem 4.', '500', 'normal', 'italic'),
];

for (const mode of ['dark', 'light']) {
  test(`the theorems of a deck are headed and numbered through its slides, in the ${mode} mode`, { timeout: 60000 }, async (t) => {
    const browser = await launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(deckUrl(PAGE, `theme=${mode}&still`));
    await page.waitFor(deckSettled);
    assert.deepEqual(await page.evaluate(THEOREMS('document')), EXPECTED);
    assert.ok(await page.evaluate(`(() => { const p = document.querySelector('p.theorem'); return getComputedStyle(p, '::before').color === getComputedStyle(p).color; })()`));
    assert.deepEqual(page.errors, []);
  });
}

test('the theorems are numbered again after one is added to a slide', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl(PAGE, 'still'));
  await page.waitFor(deckSettled);
  const heads = await page.evaluate(`(() => {
    const slide = document.querySelectorAll('.slides section')[1];
    slide.querySelector('p.theorem').insertAdjacentHTML('beforebegin', '<p class="theorem" data-kind="lemma">A new lemma.</p>');
    Beeson.mount(slide);
    return [...document.querySelectorAll('p.theorem')].map((p) => p.dataset.head);
  })()`);
  assert.deepEqual(heads, ['Lemma 1.', 'Definition 1.', 'Theorem 2 (stable manifold).', 'Proof.', 'Lemma 3.', 'Theorem 4.', 'Corollary.', 'Note 1.', 'Proof of Theorem 3.', 'conjecture.', 'Theorem 5.']);
  const fixed = await page.evaluate(`(() => {
    const p = document.querySelector('p.theorem[data-missing]');
    p.dataset.kind = 'definition';
    Beeson.mount(p.closest('section'));
    return { head: p.dataset.head, missing: p.dataset.missing !== undefined, style: p.dataset.style };
  })()`);
  assert.deepEqual(fixed, { head: 'Definition 2.', missing: false, style: 'definition' });
  assert.deepEqual(page.errors, []);
});

