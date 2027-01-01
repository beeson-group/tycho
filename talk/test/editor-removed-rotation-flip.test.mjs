import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, drag, frames, press, render, saveAndReopen, state, type, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-removed-rotation-flip.html';
const SOURCE = readFileSync(DECK, 'utf8');
const REMOVED = ['arrange.rotateLeft', 'arrange.rotateRight', 'arrange.setRotation', 'arrange.resetRotation', 'arrange.flipHorizontal', 'arrange.flipVertical'];
const OLD = '.reveal section.present .old';
const PLAIN = '.reveal section.present > p:not(.old)';
const ELEMENTS = [
  { name: 'turned paragraph', rotate: '20deg', scale: 'none', angle: 20, size: [500, null] },
  { name: 'turned picture', rotate: '30deg', scale: 'none', angle: 30, size: [400, 480] },
  { name: 'turned figure with a caption', rotate: '340deg', scale: 'none', angle: 340, size: [400, null] },
  { name: 'turned shape', rotate: '30deg', scale: 'none', angle: 30, size: [500, 200] },
  { name: 'flipped picture', rotate: 'none', scale: '-1 1', angle: 0, size: [400, 480] },
  { name: 'flipped shape', rotate: 'none', scale: 'none', angle: 0, size: [80, 400] },
].map((e, slide) => ({ ...e, slide }));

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
const exec = async (page, id) => {
  await page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)})).then(() => true)`);
  await frames(page);
};
const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');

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

const geometry = `(() => {
  const s = document.querySelector('.reveal .slides'), o = s.getBoundingClientRect(), k = o.width / s.offsetWidth;
  return [...document.querySelectorAll('.reveal section.present .old')].map((el) => {
    const r = el.getBoundingClientRect(), c = getComputedStyle(el), art = el.querySelector(':scope > svg');
    return { x: (r.left + r.width / 2 - o.left) / k, y: (r.top + r.height / 2 - o.top) / k, width: el.offsetWidth, height: el.offsetHeight, rotate: c.rotate, scale: c.scale, art: art ? getComputedStyle(art).scale : null };
  });
})()`;
const look = async (page) => (await page.evaluate(geometry))[0];

const FRAME = `(() => {
  const s = document.querySelector('.reveal .slides'), k = s.getBoundingClientRect().width / s.offsetWidth, o = s.getBoundingClientRect();
  const shown = [...document.querySelectorAll('.beeson-frame.selected')].filter((f) => !f.hidden && f.getClientRects().length);
  const g = [...document.querySelectorAll('.beeson-grip')].filter((e) => !e.hidden && e.getClientRects().length).map((e) => { const b = e.getBoundingClientRect(); return [e.dataset.handle, { x: b.left + b.width / 2, y: b.top + b.height / 2 }]; });
  return shown.map((f) => {
    const r = f.getBoundingClientRect();
    return { x: (r.left + r.width / 2 - o.left) / k, y: (r.top + r.height / 2 - o.top) / k, width: f.offsetWidth / k, height: f.offsetHeight / k, rotate: getComputedStyle(f).rotate, grips: Object.fromEntries(g), k };
  });
})()`;
async function frameOf(page) {
  const list = await page.evaluate(FRAME);
  assert.equal(list.length, 1, 'one frame is displayed');
  return list[0];
}

async function pick(page) {
  await page.evaluate(`window.BeesonEditor.exec('selection.clear')`);
  const at = await page.evaluate(`(() => { const r = document.querySelector(${js(OLD)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(page, at);
  await frames(page);
  const on = await page.evaluate(`(() => { const s = window.BeesonEditor.selection(), el = document.querySelector(${js(OLD)}); return s.length === 1 && (s[0].contains(el) || el.contains(s[0])); })()`);
  assert.ok(on, 'the element of the old deck is not selected');
  return at;
}

const unchanged = (was, now, what) => {
  for (const n of ['rotate', 'scale', 'art']) assert.equal(now[n], was[n], `the ${n} ${what}`);
};

for (const e of ELEMENTS) {
  test(`a ${e.name} is displayed as before in the show and in the editor, and its markup stays when another element is edited and the deck is saved`, async (t) => {
    for (const query of ['still&theme=light', undefined]) {
      const seen = await look(await load(t, e.slide, query));
      assert.equal(seen.rotate, e.rotate);
      assert.equal(seen.scale, e.scale);
      assert.equal(seen.art, e.name === 'flipped shape' ? '-1' : null);
      assert.ok(near(seen.width, e.size[0], 1) && (e.size[1] === null || near(seen.height, e.size[1], 1)), js(seen));
    }
    const page = await load(t, e.slide);
    await clickText(page, PLAIN);
    await press(page, 'End');
    await type(page, ' More.');
    await frames(page);
    const { text } = await saveAndReopen(page, `removed-rotation-${e.slide}.html`);
    const parts = SOURCE.split('A plain paragraph.');
    assert.equal(text, `${parts.slice(0, e.slide + 1).join('A plain paragraph.')}A plain paragraph. More.${parts.slice(e.slide + 1).join('A plain paragraph.')}`);
    assert.deepEqual(page.errors, []);
  });

  test(`a ${e.name} is selected with a frame around what is displayed, and a drag, a resize, and Delete leave its rotation and its flip`, async (t) => {
    const page = await load(t, e.slide);
    const at = await pick(page);
    const was = await look(page);
    const frame = await frameOf(page);
    assert.equal(parseFloat(frame.rotate) || 0, e.angle, 'the angle of the frame');
    const below = e.name.includes('caption') ? (frame.height - 16 / frame.k - was.height) / 2 : 0;
    assert.ok(near(Math.hypot(frame.x - was.x, frame.y - was.y), below, 4), `the frame is at ${js(frame)}, and the element at ${js(was)}`);
    assert.ok(frame.width >= was.width - 1 && frame.height >= was.height - 1, `the frame ${js(frame)} is smaller than the element ${js(was)}`);

    await drag(page, at, { dx: -60, dy: 40, modifiers: 'Alt' });
    await frames(page);
    const moved = await look(page);
    unchanged(was, moved, 'after a drag');
    assert.ok(near(moved.x - was.x, -60 / frame.k, 2) && near(moved.y - was.y, 40 / frame.k, 2), `a drag moves the element from ${js(was)} to ${js(moved)}`);
    await undo(page);
    await byteExact(page);

    await pick(page);
    const { grips } = await frameOf(page);
    const grip = grips.se ?? grips.e;
    const a = (e.angle * Math.PI) / 180;
    await drag(page, grip, { dx: 60 * Math.cos(a), dy: 60 * Math.sin(a), modifiers: 'Alt' });
    await frames(page);
    const sized = await look(page);
    unchanged(was, sized, 'after a resize');
    assert.ok(sized.width > was.width + 20, `a resize changes the width from ${was.width} to ${sized.width}`);
    const across = (await frameOf(page)).grips, far = grips.nw ? 'nw' : 'w';
    assert.ok(near(across[far].x, grips[far].x, 2) && (far === 'w' || near(across[far].y, grips[far].y, 2)), `the corner across moves from ${js(grips[far])} to ${js(across[far])}`);
    await undo(page);
    await byteExact(page);

    await pick(page);
    await press(page, 'Delete');
    await frames(page);
    assert.equal(await page.evaluate(`document.querySelectorAll(${js(OLD)}).length`), 0);
    await undo(page);
    await byteExact(page);
    assert.deepEqual(page.errors, []);
  });

  test(`a ${e.name} keeps its rotation and its flip through Cut, Copy, Paste, Duplicate, Reset Position, and Reset Size`, async (t) => {
    const page = await load(t, e.slide);
    await pick(page);
    const was = await look(page);
    const all = () => page.evaluate(geometry);

    await exec(page, 'edit.copy');
    await exec(page, 'edit.paste');
    let now = await all();
    assert.equal(now.length, 2, 'after Paste');
    for (const el of now) unchanged(was, el, 'after Paste');
    await undo(page);
    await byteExact(page);

    await pick(page);
    await exec(page, 'edit.duplicate');
    now = await all();
    assert.equal(now.length, 2, 'after Duplicate');
    for (const el of now) unchanged(was, el, 'after Duplicate');
    await undo(page);
    await byteExact(page);

    await pick(page);
    await exec(page, 'edit.cut');
    assert.equal((await all()).length, 0, 'after Cut');
    await exec(page, 'edit.paste');
    now = await all();
    assert.equal(now.length, 1, 'after Cut and Paste');
    unchanged(was, now[0], 'after Cut and Paste');
    await undo(page);
    await undo(page);
    await byteExact(page);

    await pick(page);
    for (const id of ['arrange.resetPosition', 'arrange.resetSize']) {
      if (!(await state(page, id)).enabled) continue;
      await exec(page, id);
      const edited = await render(page);
      assert.notEqual(edited, SOURCE, id);
      unchanged(was, await look(page), `after ${id}`);
      await undo(page);
      await byteExact(page);
      await redo(page);
      assert.equal(await render(page), edited);
      await undo(page);
    }
    assert.deepEqual(page.errors, []);
  });
}

test('the editor has no command, no menu entry, no key, and no handle for a rotation or a flip', async (t) => {
  const page = await load(t, 1);
  await pick(page);
  for (const id of REMOVED) await assert.rejects(state(page, id), new RegExp(`there is no command ${id.replace('.', '\\.')}`));
  if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-inspector .ed-tabs button')].find((b) => b.textContent === 'Arrange').click()`);
  await frames(page);
  const words = await page.evaluate(`(() => {
    const walk = (items) => items.flatMap((i) => i.command ? [window.BeesonEditor.state(i.command).label] : i.items ? [i.label, ...walk(typeof i.items === 'function' ? i.items() : i.items)] : i.label ? [i.label] : []);
    return { menu: walk(window.BeesonEditorShell.menuItems('Arrange')), panel: document.querySelector('.beeson-edit-inspector').innerText.split('\\n').map((l) => l.trim()).filter(Boolean) };
  })()`);
  assert.ok(words.menu.includes('Reset Position') && words.panel.includes('Reset Size'), js(words));
  await exec(page, 'help.keys');
  await page.waitFor(`document.querySelectorAll('.beeson-edit-keys .row').length > 20`);
  const keys = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-keys .row')].map((r) => r.textContent)`);
  for (const list of [words.menu, words.panel, keys]) assert.deepEqual(list.filter((l) => /rotat|flip h|flip v|angle \[|^angle$/i.test(l)), []);
  assert.equal(await page.evaluate(`document.querySelectorAll('[class*="rotor"]').length`), 0);
  assert.deepEqual(page.errors, []);
});
