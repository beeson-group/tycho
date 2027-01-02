import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { lineText } from '../src/editor/commands/line.ts';
import { byteExact, choose, click, drag, frames, panes, press, render, saveAndReopen, state } from './helpers/editor.mjs';

const LAYOUTS = 'test/pages/editor-layouts.html';
const PLATFORMS = ['mac', 'other'];
const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
const PANEL = '#beeson-edit-panel-format';
const SECTIONS = [...readFileSync(LAYOUTS, 'utf8').matchAll(/<section[\s\S]*?<\/section>/g)].map((m) => m[0]);
const MATH = SECTIONS.findIndex((s) => s.includes('<h2>Math, an ordered list, and a zone</h2>'));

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

async function linePage(platform, n = MATH) {
  await last?.close().catch(() => {});
  const page = await browser.newPage();
  last = page;
  await page.goto(`${server.origin}/${LAYOUTS}?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync(LAYOUTS, 'utf8');
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(status.problems, []);
  await page.evaluate(`Reveal.slide(${n})`);
  await frames(page);
  return page;
}

const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
const undo = (page) => page.evaluate('window.BeesonEditor.undo()');
const redo = (page) => page.evaluate('window.BeesonEditor.redo()');

async function inScope(page) {
  const now = textProblems(await render(page), THEME);
  for (const p of textProblems(page.source, THEME)) {
    const i = now.indexOf(p);
    if (i >= 0) now.splice(i, 1);
  }
  assert.deepEqual(now, []);
}

const screen = (page, x, y) => page.evaluate(`(() => {
  const s = document.querySelector('.reveal .slides');
  const r = s.getBoundingClientRect(), k = r.width / s.offsetWidth;
  return { x: r.left + ${x} * k, y: r.top + ${y} * k };
})()`);

const lines = (page) => page.evaluate(`[...Reveal.getCurrentSlide().querySelectorAll('svg.line')].map((svg) => {
  const l = svg.querySelector('line');
  const [tx, ty] = (svg.style.translate || '0px 0px').split(' ').map((v) => parseFloat(v) || 0);
  const n = (a) => Number(l.getAttribute(a));
  return { ends: [tx + n('x1'), ty + n('y1'), tx + n('x2'), ty + n('y2')], cls: svg.getAttribute('class'), id: svg.querySelector('marker').id,
    start: l.getAttribute('marker-start'), end: l.getAttribute('marker-end'), stroke: getComputedStyle(l).stroke, width: svg.getBoundingClientRect().width };
})`);

async function inserted(page) {
  const text = await render(page);
  const m = /\n[ \t]*(<svg class="line[^\n]*<\/svg>)/.exec(text);
  assert.ok(m, 'a line is not in the rendered text');
  assert.equal(text.slice(0, m.index) + text.slice(m.index + m[0].length), page.source);
  return m[1];
}

for (const platform of PLATFORMS) {
  if (platform === 'other') test(`Insert > Arrow writes an svg before the notes, undone and redone byte for byte, and saved, on ${platform}`, async () => {
    const page = await linePage(platform);
    assert.equal((await state(page, 'insert.arrow')).enabled, true);
    await exec(page, 'insert.arrow', { from: { x: 300, y: 400 }, to: { x: 700, y: 600 } });
    await frames(page);
    const svg = await inserted(page);
    assert.equal(svg, lineText({ x1: 300, y1: 400, x2: 700, y2: 600 }, { id: 'line-1', heads: 'end' }));
    const [l] = await lines(page);
    assert.deepEqual(l.ends, [300, 400, 700, 600]);
    assert.equal(l.end, 'url(#line-1)');
    const text = await page.evaluate(`(() => { const d = document.createElement('div'); d.style.color = 'var(--text)'; Reveal.getCurrentSlide().append(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`);
    assert.equal(l.stroke, text);
    assert.ok(l.width > 100);
    assert.equal((await state(page, 'line.heads.none')).enabled, true);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await frames(page);
    assert.deepEqual(await panes(page), ['line', 'arrange']);
    await inScope(page);
    await undo(page);
    await byteExact(page);
    await redo(page);
    assert.equal(await inserted(page), svg);
    const { text: saved } = await saveAndReopen(page, `line-${platform}.html`);
    assert.ok(saved.includes(svg));
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`the Line pane sets the tone and the arrowheads, and the end handles and a drag move a line, on ${platform}`, async () => {
    const page = await linePage(platform);
    await exec(page, 'insert.line', { from: { x: 300, y: 500 }, to: { x: 800, y: 500 } });
    await exec(page, 'selection.clear');
    assert.equal((await state(page, 'line.heads.none')).enabled, false);
    await frames(page);
    const m = await screen(page, 550, 500);
    await click(page, { x: m.x, y: m.y + 3 });
    await frames(page);
    assert.equal((await state(page, 'line.heads.none')).enabled, true);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('.beeson-line-end')].filter((g) => !g.hidden).length`), 2);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await frames(page);
    const svg = await inserted(page);
    await click(page, `${PANEL} [data-command="line.tone.accent"]`);
    await frames(page);
    let [l] = await lines(page);
    assert.equal(l.cls, 'line tone-accent');
    const accent = await page.evaluate(`getComputedStyle(Reveal.getCurrentSlide()).getPropertyValue('--accent').trim()`);
    assert.ok(accent);
    assert.equal(await inserted(page), svg.replace('class="line"', 'class="line tone-accent"'));
    await choose(page, 'Arrowheads', 'Arrowheads at Both Ends');
    [l] = await lines(page);
    assert.equal(l.start, `url(#${l.id})`);
    assert.equal(l.end, `url(#${l.id})`);
    assert.equal((await state(page, 'line.heads.both')).checked, true);
    await inScope(page);
    await undo(page);
    await undo(page);
    assert.equal(await inserted(page), svg);
    await redo(page);
    await redo(page);
    const styled = await inserted(page);
    const end = await page.evaluate(`(() => { const r = document.querySelector('.beeson-line-end[data-end="2"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const at = await screen(page, l.ends[2], l.ends[3]);
    const to = await screen(page, 800, 700);
    await drag(page, end, { dx: to.x - at.x, dy: to.y - at.y, modifiers: platform === 'mac' ? 'Meta' : 'Alt' });
    await frames(page);
    [l] = await lines(page);
    assert.deepEqual(l.ends.slice(0, 2), [300, 500]);
    assert.ok(Math.abs(l.ends[2] - 800) <= 2 && Math.abs(l.ends[3] - 700) <= 2, `${l.ends}`);
    await inScope(page);
    await undo(page);
    assert.equal(await inserted(page), styled);
    await redo(page);
    const moved = await inserted(page);
    const mid = await screen(page, 550, 600);
    await drag(page, mid, { dx: 0, dy: -100, modifiers: platform === 'mac' ? 'Meta' : 'Alt' });
    await frames(page);
    const [k] = await lines(page);
    assert.ok(Math.abs(k.ends[1] - l.ends[1] - (k.ends[3] - l.ends[3])) <= 1 && k.ends[1] < l.ends[1], `${k.ends} ${l.ends}`);
    await undo(page);
    assert.equal(await inserted(page), moved);
    await redo(page);
    await press(page, 'Mod+D');
    await frames(page);
    const all = await lines(page);
    assert.equal(all.length, 2);
    assert.notEqual(all[0].id, all[1].id);
    for (const one of all) assert.equal(one.end, `url(#${one.id})`);
    await inScope(page);
    const { text } = await saveAndReopen(page, `line-pane-${platform}.html`);
    assert.equal((text.match(/<svg class="line/g) ?? []).length, 2);
    assert.deepEqual(page.errors, []);
  });
}

describe('curved and elbow arrows with weights and dashes', async () => {
  const { bboxOf, bendTo, gripOf, parseStroke, pointsOf, rebend, strokeText, withKind } = await import('../src/editor/canvas/stroke.ts').catch(() => ({}));

  const PLATFORMS = ['mac', 'other'];
  const DECK = 'test/pages/editor-r20-3.html';
  const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
  const PANEL = '#beeson-edit-panel-format';
  const ORIGINAL = readFileSync(DECK, 'utf8').match(/<svg class="line fragment"[^\n]*<\/svg>/)[0];
  const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
  const child = (localName, attrs) => ({ localName, getAttribute: (n) => attrs[n] ?? null });

  test('the text, the box, the grip, and a moved end of a curve and an elbow in canvas/stroke.ts', () => {
    const curve = { kind: 'curve', x1: 100, y1: 500, x2: 500, y2: 500, c: { x: 300, y: 300 } };
    const t = strokeText(curve);
    assert.equal(t.tag, 'path');
    assert.deepEqual(t.box, { left: 100, top: 400, width: 400, height: 100 });
    assert.equal(t.attrs.d, 'M0 100 Q200 -100 400 100');
    assert.deepEqual(parseStroke(child('path', t.attrs), { x: 100, y: 400 }), curve);
    assert.deepEqual(gripOf(curve), { x: 300, y: 400 });
    assert.deepEqual(bendTo(curve, { x: 300, y: 400 }), curve);
    assert.deepEqual(bendTo(curve, { x: 200, y: 450 }).c, { x: 100, y: 400 });
    const pts = pointsOf(curve);
    assert.equal(pts.length, 25);
    assert.deepEqual(pts[12], { x: 300, y: 400 });
    const turned = rebend(curve, { x1: 100, y1: 100, x2: 100, y2: 900 });
    assert.ok(near(turned.c.x, 500, 1e-9) && near(turned.c.y, 500, 1e-9), JSON.stringify(turned.c));
    assert.deepEqual(withKind({ x1: 100, y1: 500, x2: 500, y2: 500 }, 'curve').c, { x: 300, y: 400 });
    const s = strokeText(withKind({ x1: 700, y1: 600, x2: 300, y2: 400 }, 'straight'));
    assert.deepEqual(s, { box: { left: 300, top: 400, width: 400, height: 200 }, tag: 'line', attrs: { x1: '400', y1: '200', x2: '0', y2: '0' } });
    const elbow = withKind({ x1: 100, y1: 200, x2: 500, y2: 400 }, 'elbow');
    assert.deepEqual(elbow, { kind: 'elbow', x1: 100, y1: 200, x2: 500, y2: 400, h: true, m: 300 });
    const e = strokeText(elbow);
    assert.deepEqual(e.box, { left: 100, top: 200, width: 400, height: 200 });
    assert.equal(e.attrs.d, 'M0 0 H200 V200 H400');
    assert.deepEqual(parseStroke(child('path', e.attrs), { x: 100, y: 200 }), elbow);
    assert.deepEqual(gripOf(elbow), { x: 300, y: 300 });
    assert.deepEqual(pointsOf(elbow), [{ x: 100, y: 200 }, { x: 300, y: 200 }, { x: 300, y: 400 }, { x: 500, y: 400 }]);
    const out = bendTo(elbow, { x: 600, y: 999 });
    assert.equal(out.m, 600);
    assert.deepEqual(strokeText(out).box, { left: 100, top: 200, width: 500, height: 200 });
    const one = bendTo(elbow, { x: 495, y: 300 }, 8);
    assert.equal(one.m, 500);
    assert.equal(strokeText(one).attrs.d, 'M0 0 H400 V200');
    assert.deepEqual(parseStroke(child('path', { d: 'M0 0 H400 V200' })), { kind: 'elbow', h: true, m: 400, x1: 0, y1: 0, x2: 400, y2: 200 });
    assert.equal(strokeText(bendTo(elbow, { x: 104, y: 0 }, 8)).attrs.d, 'M0 0 V200 H400');
    const up = withKind({ x1: 100, y1: 100, x2: 200, y2: 500 }, 'elbow');
    assert.equal(strokeText(up).attrs.d, 'M0 0 V200 H100 V400');
    assert.equal(rebend(up, { x1: 100, y1: 100, x2: 200, y2: 900 }).m, 500);
    assert.equal(parseStroke(child('path', { d: 'M0 0 C10 10 20 20 30 30' })), null);
    assert.equal(parseStroke(child('path', { d: 'M0 0 H10 H20' })), null);
    assert.deepEqual(bboxOf({ kind: 'straight', x1: 10, y1: 5, x2: 10, y2: 5 }), { left: 10, top: 5, width: 1, height: 1 });
  });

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
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg ? `, ${js(arg)}` : ''})`);
  const undo = (page) => page.evaluate('window.BeesonEditor.undo()');
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo').label`);
  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((e) => e.localName + (e.getAttribute('class') ? '.' + e.getAttribute('class').split(' ')[0] : ''))`);
  const grips = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-line-end')].filter((g) => !g.hidden).map((g) => { const r = g.getBoundingClientRect(); return { end: g.dataset.end, x: r.left + r.width / 2, y: r.top + r.height / 2, locked: g.classList.contains('locked') }; })`);
  const free = (platform) => (platform === 'mac' ? 'Meta' : 'Alt');
  let saves = 0;

  async function load(t, platform, n = 0) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${DECK}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    await page.send('Browser.grantPermissions', { origin: server.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(() => {});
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

  async function roundTrip(page, undos = 1) {
    const edited = await render(page);
    await inScope(page);
    for (let i = 0; i < undos; i++) await undo(page);
    await byteExact(page);
    for (let i = 0; i < undos; i++) await redo(page);
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, `r20-3-${++saves}.html`);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
    return edited;
  }

  const screen = (page, x, y) => page.evaluate(`(() => {
  const s = document.querySelector('.reveal .slides');
  const r = s.getBoundingClientRect(), k = r.width / s.offsetWidth;
  return { x: r.left + ${x} * k, y: r.top + ${y} * k };
})()`);

  const lines = (page) => page.evaluate(`[...Reveal.getCurrentSlide().querySelectorAll('svg.line')].map((svg) => {
  const l = svg.querySelector(':scope > line, :scope > path');
  const cs = getComputedStyle(l);
  const [tx, ty] = (svg.style.translate || '0px 0px').split(' ').map((v) => parseFloat(v) || 0);
  return { tag: l.localName, d: l.getAttribute('d'), t: [tx, ty], w: Number(svg.getAttribute('width')), h: Number(svg.getAttribute('height')), cls: svg.getAttribute('class'),
    id: svg.querySelector('marker').id, start: l.getAttribute('marker-start'), end: l.getAttribute('marker-end'),
    fill: cs.fill, stroke: cs.stroke, weight: cs.strokeWidth, dash: cs.strokeDasharray, rotate: svg.style.rotate,
    head: svg.querySelector('marker path').getBoundingClientRect().width };
})`);

  async function inserted(page) {
    const text = await render(page);
    const m = /\n[ \t]*(<svg class="line[^\n]*<\/svg>)/.exec(text);
    assert.ok(m, 'a line is not in the rendered text');
    assert.equal(text.slice(0, m.index) + text.slice(m.index + m[0].length), page.source);
    return m[1];
  }

  const curveOf = (l) => l.d.match(/-?\d+/g).map((v, i) => Number(v) + l.t[i % 2]);
  const closeTo = (a, b, tol = 2) => a.length === b.length && a.every((v, i) => near(v, b[i], tol));
  const reselect = async (page, x, y) => {
    await click(page, await screen(page, x, y));
    await frames(page);
  };

  const curve = (page) => exec(page, 'insert.curve', { from: { x: 300, y: 600 }, to: { x: 1100, y: 600 } });

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`Curved Arrow and Elbow Arrow write a path before the notes, not filled, and follow Arrow in the menus, on ${platform}`, async (t) => {
      const page = await load(t, platform);
      assert.equal((await state(page, 'insert.curve')).enabled, true);
      await curve(page);
      await frames(page);
      const svg = await inserted(page);
      assert.equal(svg, lineText(withKind({ x1: 300, y1: 600, x2: 1100, y2: 600 }, 'curve'), { id: 'line-2', heads: 'end' }));
      assert.match(await render(page), /<svg class="line"[^\n]*<\/svg>\n  <aside class="notes">Notes\./);
      let [l] = await lines(page);
      assert.equal(l.tag, 'path');
      assert.equal(l.fill, 'none');
      const text = await page.evaluate(`(() => { const d = document.createElement('div'); d.style.color = 'var(--text)'; Reveal.getCurrentSlide().append(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`);
      assert.equal(l.stroke, text);
      assert.equal(l.end, `url(#${l.id})`);
      assert.equal(await undoLabel(page), 'Undo Insert Curved Arrow');
      if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
      await frames(page);
      assert.deepEqual(await panes(page), ['line', 'arrange']);
      assert.equal(await page.evaluate(`document.querySelector('${PANEL} [aria-label="Line"]').title`), 'Curved');
      assert.equal((await state(page, 'line.kind.curve')).checked, true);
      await roundTrip(page);
      page.source = await render(page);
      await exec(page, 'insert.elbow', { from: { x: 300, y: 700 }, to: { x: 1100, y: 900 } });
      await frames(page);
      [, l] = await lines(page);
      assert.equal(l.d, 'M0 0 H400 V200 H800');
      assert.deepEqual(l.t, [300, 700]);
      assert.equal(await undoLabel(page), 'Undo Insert Elbow Arrow');
      await roundTrip(page);
      const shape = await page.evaluate(`(() => { const r = document.querySelector('.beeson-edit-split:has([data-command="insert.shape.rounded"]) .more').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await click(page, shape);
      await frames(page);
      const listed = await page.evaluate(`[...[...document.querySelectorAll('.beeson-edit-menu')].filter((m) => m.getClientRects().length).at(-1).querySelectorAll('.item')].map((i) => i.dataset.command)`);
      assert.deepEqual(listed.slice(listed.indexOf('insert.arrow'), listed.indexOf('insert.arrow') + 3), ['insert.arrow', 'insert.curve', 'insert.elbow']);
      await press(page, 'Escape');
    });

    if (platform === 'other') test(`a drag in the mode of Curved Arrow displays a curve with its bend, and of Elbow Arrow an elbow, on ${platform}`, async (t) => {
      const page = await load(t, platform);
      await exec(page, 'insert.curve');
      assert.equal((await state(page, 'insert.curve')).checked, true);
      const a = await screen(page, 300, 600);
      const b = await screen(page, 700, 600);
      await drag(page, a, { dx: b.x - a.x, dy: b.y - a.y, modifiers: free(platform) });
      await frames(page);
      let [l] = await lines(page);
      const m = /^M(\S+) (\S+) Q(\S+) (\S+) (\S+) (\S+)$/.exec(l.d);
      assert.ok(m, l.d);
      const [x1, y1, cx, cy, x2, y2] = m.slice(1).map(Number).map((v, i) => v + l.t[i % 2]);
      assert.ok(near(x1, 300, 2) && near(y1, 600, 2) && near(x2, 700, 2) && near(y2, 600, 2), l.d);
      assert.ok(near(cx, 500, 2) && near(cy, 500, 2), `${cx} ${cy}`);
      assert.equal((await state(page, 'insert.curve')).checked, null);
      await undo(page);
      await byteExact(page);
      await exec(page, 'insert.elbow');
      const c = await screen(page, 500, 900);
      await drag(page, a, { dx: c.x - a.x, dy: c.y - a.y, modifiers: free(platform) });
      await frames(page);
      [l] = await lines(page);
      assert.match(l.d, /^M0 0 V\d+ H\d+ V\d+$/);
      await undo(page);
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });

    test(`the grip of the bend moves the control point of a curve, Esc puts it back, and a moved end keeps the arc, on ${platform}`, async (t) => {
      const page = await load(t, platform);
      await curve(page);
      await frames(page);
      page.source = await render(page);
      let g = await grips(page);
      assert.deepEqual(g.map((x) => x.end), ['1', '2', 'bend']);
      const bend = g[2];
      const apex = await screen(page, 700, 500);
      assert.ok(near(bend.x, apex.x) && near(bend.y, apex.y), `the grip is at ${bend.x},${bend.y}, not on the apex ${apex.x},${apex.y}`);
      const to = await screen(page, 700, 300);
      await drag(page, bend, { dx: to.x - bend.x, dy: to.y - bend.y, modifiers: free(platform), hold: true });
      await press(page, 'Escape');
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
      await frames(page);
      await byteExact(page);
      assert.equal((await grips(page)).length, 3, 'Esc in a drag of the bend leaves the curve');
      await drag(page, bend, { dx: to.x - bend.x, dy: to.y - bend.y, modifiers: free(platform) });
      await frames(page);
      let [l] = await lines(page);
      assert.ok(closeTo(curveOf(l), [300, 600, 700, 0, 1100, 600]), l.d);
      assert.ok(l.d.startsWith('M0 ') && /^M0 \d+ Q\d+ -\d+ 800 \d+$/.test(l.d), l.d);
      assert.equal(await undoLabel(page), 'Undo Bend Line');
      await roundTrip(page);
      page.source = await render(page);
      await reselect(page, 700, 302);
      g = await grips(page);
      const end = g.find((x) => x.end === '2');
      const at = await screen(page, 1100, 600);
      const mid = await screen(page, 700, 600);
      await drag(page, end, { dx: mid.x - at.x, dy: mid.y - at.y, modifiers: free(platform) });
      await frames(page);
      [l] = await lines(page);
      const [x1, y1, cx, cy, x2, y2] = curveOf(l);
      assert.ok(closeTo([x1, y1, x2, y2], [300, 600, 700, 600], 0), l.d);
      assert.ok(closeTo([cx, cy], [500, 300], 3), l.d);
      await roundTrip(page);
    });

    if (platform === 'other') test(`the segment Kind takes an arrow at a step, with the attribute of an old group, to a curve, an elbow, and back to its bytes, on ${platform}`, async (t) => {
      const page = await load(t, platform, 1);
      await click(page, await screen(page, 500, 500));
      await frames(page);
      assert.deepEqual(await selected(page), ['svg.line']);
      assert.equal((await state(page, 'line.kind.straight')).checked, true);
      await exec(page, 'line.kind.curve');
      await frames(page);
      let text = await render(page);
      const curved = text.match(/<svg class="line fragment"[^\n]*<\/svg>/)[0];
      assert.equal(curved, '<svg class="line fragment" width="400" height="50" style="translate: 300px 450px" data-group="g1" data-fragment-index="1"><defs><marker id="line-1" orient="auto-start-reverse"><path d="M-4-2.5 1 0-4 2.5z"></path></marker></defs><path d="M0 50 Q200 -50 400 50" marker-end="url(#line-1)"></path></svg>');
      assert.equal(text.replace(curved, ORIGINAL), page.source);
      assert.equal(await undoLabel(page), 'Undo Line Kind');
      assert.deepEqual(await selected(page), ['svg.line']);
      assert.equal((await state(page, 'line.kind.curve')).checked, true);
      await roundTrip(page);
      await reselect(page, 500, 452);
      await exec(page, 'line.kind.elbow');
      await frames(page);
      text = await render(page);
      assert.ok(text.includes('<svg class="line fragment" width="400" height="1" style="translate: 300px 500px" data-group="g1" data-fragment-index="1"><defs><marker id="line-1" orient="auto-start-reverse"><path d="M-4-2.5 1 0-4 2.5z"></path></marker></defs><path d="M0 0 H200 V0 H400" marker-end="url(#line-1)"></path></svg>'));
      await exec(page, 'line.kind.straight');
      await frames(page);
      assert.equal(await render(page), page.source);
      assert.deepEqual(await selected(page), ['svg.line']);
      await undo(page);
      assert.equal((await lines(page))[0].tag, 'path');
      await undo(page);
      assert.equal(await render(page), page.source.replace(ORIGINAL, curved));
      assert.deepEqual(page.errors, []);
    });

  }
});
