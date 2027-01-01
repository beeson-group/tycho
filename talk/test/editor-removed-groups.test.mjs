import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, drag, frames, press, render, saveAndReopen, state, type, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-removed-groups.html';
const SOURCE = readFileSync(DECK, 'utf8');
const REMOVED = ['arrange.group', 'arrange.ungroup', 'arrange.regroup'];
const PLAIN = '.reveal section.present > p:not(.old)';
const SLIDES = [
  { name: 'group', turn: 0, groups: ['g1', 'g1'] },
  { name: 'group in a group', turn: 0, groups: ['g2 g3', 'g2 g3', 'g2'] },
  { name: 'turned group', turn: 30, groups: ['g4', 'g4'] },
].map((s, slide) => ({ ...s, slide }));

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
const old = (i) => `[...document.querySelectorAll('.reveal section.present .old')][${i}]`;
const tagsOf = (text) => [...text.matchAll(/<[^>]* data-group="[^"]*"[^>]*>/g)].map((m) => m[0]);
const exec = async (page, id) => {
  await page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)})).then(() => true)`);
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
  return [...document.querySelectorAll('.reveal section.present .old')].map((el) => {
    const r = (el.querySelector('img') ?? el).getBoundingClientRect();
    return { x: (r.left - o.left) / k, y: (r.top - o.top) / k, width: r.width / k, height: r.height / k, k };
  });
})()`);
const shown = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-frame:not(.caret)')].filter((f) => !f.hidden && f.getClientRects().length).map((f) => ({ name: f.className, rotate: getComputedStyle(f).rotate }))`);
const gripAt = (page, names) => page.evaluate(`(() => {
  for (const h of ${js(names)}) {
    const g = [...document.querySelectorAll('.beeson-grip')].find((g) => g.dataset.handle === h && !g.hidden && g.getClientRects().length);
    if (g) { const b = g.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }
  }
  return null;
})()`);

async function pick(page, i) {
  await page.evaluate(`window.BeesonEditor.exec('selection.clear')`);
  const at = await page.evaluate(`(() => { const r = ${old(i)}.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 }; })()`);
  await click(page, at);
  await frames(page);
  const on = await page.evaluate(`window.BeesonEditor.selection().map((s) => [...document.querySelectorAll('.reveal section.present .old')].findIndex((el) => el === s || el.contains(s) || s.contains(el)))`);
  assert.deepEqual(on, [i], `a click on element ${i} selects ${js(on)}`);
  return at;
}

async function pickAll(page) {
  await page.evaluate(`window.BeesonEditor.exec('selection.clear')`);
  const n = await page.evaluate(`document.querySelectorAll('.reveal section.present .old').length`);
  for (let i = 0; i < n; i++) {
    const at = await page.evaluate(`(() => { const r = ${old(i)}.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 }; })()`);
    await click(page, at, { modifiers: 'Shift' });
    await frames(page);
    assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), i + 1);
  }
}

function alone(was, now, i, what) {
  was.forEach((w, n) => {
    if (n !== i) for (const k of ['x', 'y', 'width', 'height']) assert.ok(near(now[n][k], w[k], 1), `${what} of element ${i} changes the ${k} of element ${n} from ${w[k]} to ${now[n][k]}`);
  });
}

for (const s of SLIDES) {
  test(`the elements of a ${s.name} are displayed as before, and their markup stays when another element is edited and the deck is saved`, async (t) => {
    const show = await look(await load(t, s.slide, 'still&theme=light'));
    assert.equal(show.length, s.groups.length);
    const page = await load(t, s.slide);
    (await look(page)).forEach((el, i) => {
      for (const k of ['x', 'y', 'width', 'height']) assert.ok(near(el[k], show[i][k], 1.5), `the ${k} of element ${i} is ${show[i][k]} in the show and ${el[k]} in the editor`);
    });
    await clickText(page, PLAIN);
    await press(page, 'End');
    await type(page, ' More.');
    await frames(page);
    const { text } = await saveAndReopen(page, `removed-groups-${s.slide}.html`);
    const parts = SOURCE.split('A plain paragraph.');
    assert.equal(text, `${parts.slice(0, s.slide + 1).join('A plain paragraph.')}A plain paragraph. More.${parts.slice(s.slide + 1).join('A plain paragraph.')}`);
    assert.deepEqual(page.errors, []);
  });

  test(`the elements of a ${s.name} are selected, moved, resized, and deleted one by one, and keep their attribute`, async (t) => {
    const page = await load(t, s.slide);
    const first = tagsOf(SOURCE).findIndex((tag) => tag.includes(`data-group="${s.groups[0]}"`));
    const edited = async (i, what) => {
      const text = await render(page), was = tagsOf(SOURCE), now = tagsOf(text);
      assert.equal(now.length, was.length, what);
      now.forEach((tag, n) => n !== first + i && assert.equal(tag, was[n], `${what} of element ${i}`));
      assert.ok(now[first + i].includes(` data-group="${s.groups[i]}"`), `${what} of element ${i} writes ${now[first + i]}`);
    };
    for (const i of s.groups.keys()) {
      const was = await look(page);
      const at = await pick(page, i);
      const frame = await shown(page);
      assert.equal(frame.length, 1, js(frame));
      assert.equal(parseFloat(frame[0].rotate) || 0, s.turn);

      await drag(page, at, { dx: 30, dy: 25, modifiers: 'Alt' });
      await frames(page);
      const moved = await look(page);
      assert.ok(near(moved[i].x - was[i].x, 30 / was[i].k, 2) && near(moved[i].y - was[i].y, 25 / was[i].k, 2), `a drag moves element ${i} from ${js(was[i])} to ${js(moved[i])}`);
      alone(was, moved, i, 'a drag');
      await edited(i, 'a drag');
      await undo(page);
      await byteExact(page);

      await pick(page, i);
      const grip = await gripAt(page, ['se', 'e']);
      assert.ok(grip, `element ${i} does not have grips`);
      await drag(page, grip, { dx: 60, dy: 30, modifiers: 'Alt' });
      await frames(page);
      const sized = await look(page);
      assert.ok(sized[i].width > was[i].width + 20, `a resize changes the width of element ${i} from ${was[i].width} to ${sized[i].width}`);
      alone(was, sized, i, 'a resize');
      await edited(i, 'a resize');
      await undo(page);
      await byteExact(page);

      await pick(page, i);
      await press(page, 'Delete');
      await frames(page);
      const left = tagsOf(SOURCE);
      left.splice(first + i, 1);
      assert.deepEqual(tagsOf(await render(page)), left, `Delete of element ${i}`);
      assert.equal((await look(page)).length, was.length - 1);
      await undo(page);
      await byteExact(page);
    }
    assert.deepEqual(page.errors, []);
  });

  test(`a Paste, a Duplicate, and a Cut of the elements of a ${s.name} write the attribute as it was copied`, async (t) => {
    const page = await load(t, s.slide);
    const values = (text) => tagsOf(text).map((tag) => tag.match(/ data-group="([^"]*)"/)[1]).sort();
    const was = values(SOURCE);
    for (const all of [false, true]) {
      const copied = all ? s.groups : s.groups.slice(0, 1);
      const choose = () => (all ? pickAll(page) : pick(page, 0));
      for (const ids of [['edit.copy', 'edit.paste'], ['edit.duplicate'], ['edit.cut', 'edit.paste']]) {
        await choose();
        for (const id of ids) await exec(page, id);
        const kept = ids[0] === 'edit.cut' ? [] : copied;
        assert.deepEqual(values(await render(page)), [...was, ...kept].sort(), ids.join(' and '));
        await undo(page);
        if (ids[0] === 'edit.cut') await undo(page);
        await byteExact(page);
      }
    }
    assert.deepEqual(page.errors, []);
  });
}

test('the editor has no command, no menu entry, no key, and no button for a group', async (t) => {
  const page = await load(t, 0);
  for (const id of REMOVED) await assert.rejects(state(page, id), new RegExp(`there is no command ${id.replace('.', '\\.')}`));
  if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
  if (!(await state(page, 'view.objects')).checked) await exec(page, 'view.objects');
  await pickAll(page);
  assert.equal((await shown(page)).length, 2, 'each of the two elements has a frame');
  const words = await page.evaluate(`(() => {
    const walk = (items) => items.flatMap((i) => i.command ? [window.BeesonEditor.state(i.command).label] : i.items ? [i.label, ...walk(typeof i.items === 'function' ? i.items() : i.items)] : i.label ? [i.label] : []);
    const lines = (q) => document.querySelector(q).innerText.split('\\n').map((l) => l.trim()).filter(Boolean);
    return { menu: walk(window.BeesonEditorShell.menuItems('Arrange')), panel: lines('.beeson-edit-inspector'), objects: lines('.beeson-edit-objects'), titles: [...document.querySelectorAll('.beeson-overlay [title]')].map((e) => e.title) };
  })()`);
  assert.ok(words.menu.includes('Lock') && words.panel.includes('Unlock') && words.objects.some((w) => w.startsWith('Text: A grouped')) && words.titles.includes('Lock'), js(words));
  await exec(page, 'help.keys');
  await page.waitFor(`document.querySelectorAll('.beeson-edit-keys .row').length > 20`);
  const keys = await page.evaluate(`[...document.querySelectorAll('.beeson-edit-keys .row')].map((r) => r.textContent)`);
  for (const list of [...Object.values(words), keys]) assert.deepEqual(list.filter((l) => /group\b/i.test(l)), []);
  assert.deepEqual(page.errors, []);
});
