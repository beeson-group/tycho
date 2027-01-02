import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';

const PAGE = 'test/pages/tex/index.html';

const ROWS = `[...document.querySelectorAll('.slides tr[data-case]')].map((row) => {
  const glyphs = (cell) => [...cell.querySelectorAll('mjx-container use')].map((use) => use.getAttribute('xlink:href') ?? use.getAttribute('href'));
  const [got, want] = row.cells;
  return { name: row.dataset.case, got: glyphs(got), want: glyphs(want), red: !!got.querySelector('[fill="red"], [data-mjx-error]') };
})`;

function typeset(rows, count = 8) {
  assert.equal(rows.length, count);
  for (const row of rows) {
    assert.ok(row.want.length > 0, row.name);
    assert.deepEqual(row.got, row.want, row.name);
    assert.ok(!row.red, row.name);
  }
}

test('a formula with a macro, an operator, an environment, or a package of the preamble is typeset', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl(PAGE, 'still'));
  await page.waitFor(deckSettled);
  typeset(await page.evaluate(ROWS));
  assert.deepEqual(page.errors, []);
});

test('an older talk that loads theme/macros.js and does not have a tex.js keeps its macros', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test/pages/old-macros/index.html', 'still'));
  await page.waitFor(deckSettled);
  typeset(await page.evaluate(ROWS), 2);
  assert.deepEqual(page.errors, []);
});
