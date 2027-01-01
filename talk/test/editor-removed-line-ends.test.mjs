import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, center, click, clickText, drag, frames, press, render, saveAndReopen, state, type, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-removed-line-ends.html';
const SOURCE = readFileSync(DECK, 'utf8');
const PLAIN = '.reveal section.present > p:not([style])';
const LINE = '.reveal section.present > svg.line';
const SLIDES = ['straight line', 'curve', 'elbow without an object at its start'];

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

const js = (v) => JSON.stringify(v);
const near = (a, b, d) => Math.abs(a - b) <= d;
const linesOf = (text) => [...text.matchAll(/<svg class="line"[\s\S]*?<\/svg>/g)].map((m) => m[0]);
const endsOf = (text) => linesOf(text).map((l) => l.match(/ data-from="[^"]*" data-to="[^"]*"/)?.[0]);
const exec = async (page, id, arg) => {
  await page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}, ${js(arg ?? null)})).then(() => true)`);
  await frames(page);
};

async function load(t, slide, query = 'edit&still&theme=light&edit-platform=other') {
  const page = await browser.newPage({ width: 1600, height: 1000 });
  t.after(() => page.close().catch(() => {}));
  await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
  await page.goto(`${server.origin}/${DECK}?${query}`);
  await page.waitFor(deckSettled);
  if (query.startsWith('edit')) {
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = SOURCE;
    assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(SOURCE)})`)).problems, []);
  }
  await page.evaluate(`Reveal.slide(${slide})`);
  await frames(page);
  return page;
}

const look = (page) => page.evaluate(`(() => {
  const s = document.querySelector('.reveal .slides'), o = s.getBoundingClientRect(), k = o.width / s.offsetWidth;
  return [...document.querySelectorAll('${LINE}')].map((svg) => {
    const p = svg.querySelector(':scope > line, :scope > path'), m = p.getScreenCTM();
    return [0, 0.5, 1].flatMap((f) => { const q = p.getPointAtLength(f * p.getTotalLength()).matrixTransform(m); return [(q.x - o.left) / k, (q.y - o.top) / k]; });
  });
})()`);
const scaleOf = (page) => page.evaluate(`(() => { const s = document.querySelector('.reveal .slides'); return s.getBoundingClientRect().width / s.offsetWidth; })()`);
const same = (was, now, what) => {
  assert.equal(now.length, was.length, what);
  now.forEach((v, i) => assert.ok(near(v, was[i], 0.6), `${what}: the line goes through ${js(now)}, not through ${js(was)}`));
};

async function pick(page, name) {
  await exec(page, 'selection.clear');
  const q = `.reveal section.present > .${name}`;
  const at = await center(page, q);
  await click(page, at);
  await frames(page);
  if (await page.evaluate(`window.BeesonEditor.selection().length !== 1`)) await press(page, 'Escape');
  await frames(page);
  assert.equal(await page.evaluate(`(() => { const s = window.BeesonEditor.selection(), el = document.querySelector('.reveal section.present > .${name}'); return s.length === 1 && (s[0] === el || el.contains(s[0]) || s[0].contains(el)); })()`), true, `a click on the object .${name} does not select it`);
  return at;
}

async function pickLine(page) {
  await exec(page, 'selection.clear');
  const at = await page.evaluate(`(() => { const p = document.querySelector('${LINE}').querySelector(':scope > line, :scope > path'), q = p.getPointAtLength(p.getTotalLength() * 0.3).matrixTransform(p.getScreenCTM()); return { x: q.x, y: q.y }; })()`);
  await click(page, at);
  await frames(page);
  assert.equal(await page.evaluate(`(() => { const s = window.BeesonEditor.selection(); return s.length === 1 && s[0].matches('svg.line'); })()`), true, 'a click on the line does not select it');
  return at;
}

SLIDES.forEach((name, slide) => {
  test(`the ${name} of an old deck is displayed as before, and its markup stays when another element is edited and the deck is saved`, async (t) => {
    const show = await look(await load(t, slide, 'still&theme=light'));
    const page = await load(t, slide);
    same(show[0], (await look(page))[0], 'in the editor');
    await clickText(page, PLAIN);
    await press(page, 'End');
    await type(page, ' More.');
    await frames(page);
    const { text } = await saveAndReopen(page, `removed-line-ends-${slide}.html`);
    const parts = SOURCE.split('A plain paragraph.');
    assert.equal(text, `${parts.slice(0, slide + 1).join('A plain paragraph.')}A plain paragraph. More.${parts.slice(slide + 1).join('A plain paragraph.')}`);
    assert.deepEqual(page.errors, []);
  });

  test(`the ${name} stays where it is drawn when the object at its end is changed`, async (t) => {
    const page = await load(t, slide);
    const was = (await look(page))[0];
    const stays = async (what, count = 1) => {
      assert.deepEqual(linesOf(await render(page)), linesOf(SOURCE), what);
      const now = await look(page);
      assert.equal(now.length, count, what);
      same(was, now[0], what);
    };
    for (const object of ['from', 'to']) {
      for (const [what, change, undos] of [
        ['a drag', async (at) => drag(page, at, { dx: 40, dy: 30, modifiers: 'Alt' }), 1],
        ['three arrow keys', async () => { for (const k of ['ArrowRight', 'ArrowDown', 'ArrowDown']) await press(page, k); }, 1],
        ['a width', () => exec(page, 'arrange.setSize', { w: 210 }), 1],
        ['Align Left', () => exec(page, 'arrange.align.left'), 1],
        ['Duplicate', () => exec(page, 'edit.duplicate'), 1],
        ['Copy and Paste', async () => { await exec(page, 'edit.copy'); await exec(page, 'edit.paste'); }, 1],
        ['Cut and Paste', async () => { await exec(page, 'edit.cut'); await exec(page, 'edit.paste'); }, 2],
        ['Delete', () => press(page, 'Delete'), 1],
      ]) {
        const of = `${what} of .${object}`;
        const at = await pick(page, object);
        await change(at);
        await frames(page);
        assert.notEqual(await render(page), SOURCE, `${of} does not change the deck`);
        await stays(of);
        for (let i = 0; i < undos; i++) await undo(page);
        await frames(page);
        await byteExact(page);
        await stays(`Undo of ${of}`);
      }
    }
    assert.deepEqual(page.errors, []);
  });

  test(`the ${name} is selected, moved, bent to another end, copied, and deleted, and keeps its attributes`, async (t) => {
    const page = await load(t, slide);
    const k = await scaleOf(page);
    const ends = endsOf(SOURCE);
    const was = (await look(page))[0];
    const moved = (by) => was.map((v, i) => v + by[i % 2]);

    const at = await pickLine(page);
    await drag(page, at, { dx: 60, dy: 40, modifiers: 'Alt' });
    await frames(page);
    same(moved([60 / k, 40 / k]), (await look(page))[0], 'a drag of the line');
    assert.deepEqual(endsOf(await render(page)), ends, 'a drag of the line');
    await undo(page);
    await byteExact(page);

    await pickLine(page);
    await drag(page, '.beeson-line-end[data-end="2"]', { dx: 50, dy: -35, modifiers: 'Alt' });
    await frames(page);
    const end = (await look(page))[0];
    assert.ok(near(end[4], was[4] + 50 / k, 1.5) && near(end[5], was[5] - 35 / k, 1.5), `the end is at ${end[4]}, ${end[5]}`);
    assert.deepEqual(endsOf(await render(page)), ends, 'a drag of an end');
    await undo(page);
    await byteExact(page);

    for (const ids of [['edit.copy', 'edit.paste'], ['edit.duplicate'], ['edit.cut', 'edit.paste']]) {
      await pickLine(page);
      for (const id of ids) await exec(page, id);
      const now = endsOf(await render(page));
      assert.deepEqual(now, [...ends.slice(0, slide), ends[slide], ...(ids[0] === 'edit.cut' ? [] : [ends[slide]]), ...ends.slice(slide + 1)], ids.join(' and '));
      await undo(page);
      if (ids[0] === 'edit.cut') await undo(page);
      await byteExact(page);
    }

    await pickLine(page);
    await press(page, 'Delete');
    await frames(page);
    assert.equal(await render(page), SOURCE.replace(`  ${linesOf(SOURCE)[slide]}\n`, ''));
    await undo(page);
    await byteExact(page);
    assert.deepEqual(page.errors, []);
  });
});

test('the editor has no command and no row for the object at the end of a line, and marks no object while a line is drawn', async (t) => {
  const page = await load(t, 0);
  for (const id of ['line.detach.start', 'line.detach.end']) await assert.rejects(state(page, id), new RegExp(`there is no command ${id.replaceAll('.', '\\.')}`));
  if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
  await pickLine(page);
  const lines = await page.evaluate(`document.querySelector('.beeson-edit-inspector').innerText.split('\\n').map((l) => l.trim()).filter(Boolean)`);
  assert.ok(lines.includes('Arrowheads') && lines.includes('Dashed'), js(lines));
  assert.deepEqual(lines.filter((l) => /connect|detach|^(start|end):/i.test(l)), []);

  await exec(page, 'insert.line');
  const from = await center(page, '.reveal section.present > .from'), to = await center(page, '.reveal section.present > .to');
  await drag(page, from, { dx: to.x - from.x, dy: to.y - from.y, steps: 6, hold: true });
  assert.equal(await page.evaluate(`document.querySelectorAll('.beeson-attach-target').length`), 0);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
  await frames(page);
  const text = await render(page);
  assert.equal(linesOf(text).length, linesOf(SOURCE).length + 1, 'the line is not inserted');
  assert.deepEqual(endsOf(text).filter(Boolean), endsOf(SOURCE));
  assert.equal(text.split('data-anchor').length, SOURCE.split('data-anchor').length);
  assert.deepEqual(page.errors, []);
});

test('the end of a line that is drawn near the side of an object snaps to the side and to its middle', async (t) => {
  const page = await load(t, 0);
  const k = await scaleOf(page);
  const box = await center(page, '.reveal section.present > .to');
  const side = { x: box.x - 120 * k, y: box.y };
  await exec(page, 'insert.line');
  const from = { x: side.x - 330 * k, y: side.y + 290 * k };
  await drag(page, from, { dx: side.x + 5 * k - from.x, dy: side.y - 4 * k - from.y, steps: 6 });
  await frames(page);
  const ends = (await look(page)).map((p) => p.slice(-2));
  assert.equal(ends.length, 2, 'the line is not inserted');
  assert.ok(ends.every(([x, y]) => near(x, 1186, 0.6) && near(y, 538, 0.6)), `the lines end at ${js(ends)}, not at 1186, 538`);
  assert.deepEqual(page.errors, []);
});
