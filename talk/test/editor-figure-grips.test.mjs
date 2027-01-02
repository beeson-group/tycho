import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { byteExact, click, drag, frames, render, saveAndReopen, state } from './helpers/editor.mjs';

describe('a figure resized by each of its grips', () => {
  const PLATFORMS = ['mac', 'other'];
  const MODES = ['dark', 'light'];
  const DECK = 'test/pages/editor-r8-5.html';
  const FIGURE_BOX_PAIR = 0, FIGURE_BOX_ONE = 1, PLATE_PAIR = 2, PLATE_ONE = 3;
  const FIGURES = [FIGURE_BOX_PAIR, FIGURE_BOX_ONE, PLATE_PAIR, PLATE_ONE];
  const NAMES = ['a pair in a zone', 'one image in a zone', 'a pair in a plate', 'one image in a plate'];
  const PAIRS = [FIGURE_BOX_PAIR, PLATE_PAIR];
  const IMG = '.reveal section.present img';
  const FRAME = '.beeson-overlay > .beeson-frame.selected';
  const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  const SIGN = { nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0] };
  const FREE = { mac: 'Meta', other: 'Alt' };
  const GAP = 16;
  const INSET = 8;
  const TOL = 1.5;
  const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));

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
  const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})).then(() => true)`);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const near = (a, b, by = TOL) => Math.abs(a - b) <= by;
  const show = (b) => (b ? `${Math.round(b.left)}, ${Math.round(b.top)}, ${Math.round(b.width)} × ${Math.round(b.height)}` : 'nothing');
  const right = (b) => b.left + b.width;
  const bottom = (b) => b.top + b.height;
  const cx = (b) => b.left + b.width / 2;
  const cy = (b) => b.top + b.height / 2;
  const sameBox = (a, b, by = TOL) => !!a && !!b && near(a.left, b.left, by) && near(a.top, b.top, by) && near(right(a), right(b), by) && near(bottom(a), bottom(b), by);
  const union = (...boxes) => {
    const left = Math.min(...boxes.map((b) => b.left)), top = Math.min(...boxes.map((b) => b.top));
    return { left, top, width: Math.max(...boxes.map(right)) - left, height: Math.max(...boxes.map(bottom)) - top };
  };
  const reach = (points) => union(...points.map((p) => ({ left: p.x, top: p.y, width: 0, height: 0 })));
  const grow = (b, by) => ({ left: b.left - by, top: b.top - by, width: b.width + 2 * by, height: b.height + 2 * by });
  const framed = (pic, now) => (now.cap ? grow(union(pic, now.cap), INSET) : pic);
  const turned = (box, deg, x, y) => {
    const a = (deg * Math.PI) / 180, c = { x: cx(box), y: cy(box) };
    return { x: c.x + (x - c.x) * Math.cos(a) - (y - c.y) * Math.sin(a), y: c.y + (x - c.x) * Math.sin(a) + (y - c.y) * Math.cos(a) };
  };
  const gripOn = (box, deg, h) => {
    const [sx, sy] = SIGN[h];
    return turned(box, deg, sx < 0 ? box.left : sx > 0 ? right(box) : cx(box), sy < 0 ? box.top : sy > 0 ? bottom(box) : cy(box));
  };

  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => [el.localName, ...[...el.classList].filter((c) => /^(figure-box|plate|caption|for-dark|for-light)$/.test(c))].join('.'))`);

  const LOOK = `(() => {
  const s = document.querySelector('.reveal .slides');
  const k = s.getBoundingClientRect().width / s.offsetWidth;
  const rect = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height }; };
  const shown = (sel) => [...document.querySelectorAll(sel)].filter((e) => !e.hidden && e.getBoundingClientRect().width);
  const angle = (e) => parseFloat(getComputedStyle(e).rotate) || 0;
  const pictures = shown(${js(IMG)}).map((img) => {
    const b = img.getBoundingClientRect(), st = getComputedStyle(img);
    const w0 = img.offsetWidth * k, h0 = img.offsetHeight * k;
    let w = w0, h = h0, dx = 0, dy = 0;
    if (st.objectFit === 'contain') {
      const q = Math.min(w0 / img.naturalWidth, h0 / img.naturalHeight);
      w = img.naturalWidth * q;
      h = img.naturalHeight * q;
      const [px, py] = st.objectPosition.split(' ').map((v) => parseFloat(v) / 100);
      dx = (w0 - w) * px + w / 2 - w0 / 2;
      dy = (h0 - h) * py + h / 2 - h0 / 2;
    }
    const a = angle(img) * Math.PI / 180, c = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
      const x = dx + sx * w / 2, y = dy + sy * h / 2;
      return { x: c.x + x * Math.cos(a) - y * Math.sin(a), y: c.y + x * Math.sin(a) + y * Math.cos(a) };
    });
    return { corners, deg: angle(img), width: w, height: h, layout: { left: c.x - w0 / 2, top: c.y - h0 / 2, width: w0, height: h0 } };
  });
  const cap = document.querySelector('.reveal section.present .figure-box > figcaption, .reveal section.present .figure-box > .caption');
  const text = cap && document.createRange();
  text?.selectNodeContents(cap);
  const frame = shown(${js(FRAME)})[0] ?? null;
  const grips = Object.fromEntries(shown('.beeson-grip').map((g) => { const q = g.getBoundingClientRect(); return [g.dataset.handle, { x: q.left + q.width / 2, y: q.top + q.height / 2 }]; }));
  return {
    k, origin: rect(s), pictures, cap: rect(cap), capDeg: cap ? angle(cap) : 0, text: text ? rect(text) : null,
    frame: rect(frame), frameDeg: frame ? angle(frame) : 0, frameSize: frame ? { width: frame.offsetWidth, height: frame.offsetHeight } : null, figDeg: cap ? angle(cap.parentElement) : 0,
    grips,
  };
})()`;
  async function look(page) {
    const out = await page.evaluate(LOOK);
    out.pic = out.pictures.length ? reach(out.pictures[0].corners) : null;
    return out;
  }

  async function load(t, platform, mode, n, deck = DECK) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    if ((await page.evaluate('Beeson.theme.get()')) !== mode) await page.evaluate('Beeson.theme.toggle()');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    page.figure = n === PLATE_PAIR || n === PLATE_ONE ? 'div.plate' : 'figure.figure-box';
    return page;
  }

  async function pick(page, from) {
    await page.evaluate('document.activeElement instanceof HTMLElement && document.activeElement.blur()');
    for (let i = 0; i < 3 && (await selected(page)).length; i++) await exec(page, 'selection.clear');
    await frames(page);
    await click(page, IMG);
    await frames(page);
    if (from === 'picture') {
      await click(page, IMG);
      await frames(page);
      assert.match((await selected(page)).join(), /^img(\.for-(dark|light))?$/, 'the picture is not selected by a second click on it');
    } else assert.deepEqual(await selected(page), [page.figure], 'the figure is not selected by a click on its picture');
  }

  function inScope(edited, source) {
    const now = textProblems(edited, THEME);
    for (const p of textProblems(source, THEME)) {
      const i = now.indexOf(p);
      if (i >= 0) now.splice(i, 1);
    }
    assert.deepEqual(now, [], 'the edit writes outside the scope rule');
  }

  async function roundTrip(page, edited) {
    assert.notEqual(edited, page.source, 'the edit does not change the file');
    inScope(edited, page.source);
    await undo(page);
    await frames(page);
    await byteExact(page);
    await redo(page);
    await frames(page);
    assert.equal(await render(page), edited, 'a redo does not write the edit again');
    await undo(page);
    await frames(page);
    await byteExact(page);
  }

  async function saved(page, edited, name) {
    await redo(page);
    await frames(page);
    assert.equal(await render(page), edited);
    const { text } = await saveAndReopen(page, name);
    assert.equal(text, edited);
    assert.deepEqual(page.errors, []);
  }

  function changedLines(source, edited) {
    const a = source.split('\n'), b = edited.split('\n');
    assert.equal(b.length, a.length, 'the edit adds or removes a line');
    return b.filter((l, i) => l !== a[i]).map((l) => l.trim());
  }

  const release = (page, at) => page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });

  const anchorOf = (b, h) => {
    const [sx, sy] = SIGN[h];
    return { x: sx > 0 ? b.left : sx < 0 ? right(b) : cx(b), y: sy > 0 ? b.top : sy < 0 ? bottom(b) : cy(b) };
  };

  function atPointer(g, ptr, h, a, where) {
    const [sx, sy] = SIGN[h];
    assert.ok(g, `${where}: the grip ${h} is not drawn`);
    if (!sy) assert.ok(near(g.x, ptr.x), `${where}: the grip ${h} is at x ${g.x.toFixed(1)}, and the pointer at ${ptr.x.toFixed(1)}`);
    else if (!sx) assert.ok(near(g.y, ptr.y), `${where}: the grip ${h} is at y ${g.y.toFixed(1)}, and the pointer at ${ptr.y.toFixed(1)}`);
    else {
      const u = [sx, sy / a], n = Math.hypot(...u);
      const along = ((ptr.x - g.x) * u[0] + (ptr.y - g.y) * u[1]) / n;
      assert.ok(Math.abs(along) <= TOL, `${where}: the grip ${h} at ${g.x.toFixed(1)}, ${g.y.toFixed(1)} is ${along.toFixed(1)} px along its diagonal from the pointer at ${ptr.x.toFixed(1)}, ${ptr.y.toFixed(1)}`);
    }
  }

  function captionUnder(now, where) {
    if (!now.cap) return;
    const lay = now.pictures[0].layout;
    assert.ok(near(now.cap.top, bottom(lay) + GAP * now.k) && near(now.cap.left, lay.left) && near(now.cap.width, lay.width), `${where}: the caption is at ${show(now.cap)}, not under the picture at ${show(lay)}`);
    assert.equal(now.capDeg, 0, `${where}: the caption is turned`);
  }

  function gripHeld(now, h, box, where) {
    assert.ok(sameBox(now.frame, box), `${where}: the frame is at ${show(now.frame)}, not around ${show(box)}`);
    assert.ok(Object.keys(now.grips).length > 1 && h in now.grips, `${where}: the grips ${js(Object.keys(now.grips))} are drawn`);
    const want = gripOn(box, 0, h), g = now.grips[h];
    assert.ok(near(g.x, want.x) && near(g.y, want.y), `${where}: the grip ${h} is at ${js(g)}, not on the frame ${show(box)} at ${js(want)}`);
  }

  function resized(now, rest, h, ptr, from, where, held = false) {
    const box = from === 'figure' ? framed(now.pic, now) : now.pic;
    if (held) gripHeld(now, h, box, where);
    else assert.ok(sameBox(now.frame, box), `${where}: the frame is at ${show(now.frame)}, not around ${show(box)}`);
    captionUnder(now, where);
    const a = anchorOf(box, h), a0 = anchorOf(rest.frame, h);
    assert.ok(near(a.x, a0.x) && near(a.y, a0.y), `${where}: the side across from the grip ${h} moves from ${show(rest.frame)} to ${show(box)}`);
    atPointer(now.grips[h], ptr, h, now.pic.width / now.pic.height, where);
  }

  const inward = (h, by = 40) => ({ dx: -SIGN[h][0] * by, dy: -SIGN[h][1] * by });

  for (const platform of PLATFORMS) {
    for (const mode of MODES) {
      for (const n of mode === 'dark' ? FIGURES : PAIRS) {
        if (platform === 'other' || (mode === 'dark' && n === FIGURE_BOX_ONE)) test(`each grip resizes ${NAMES[n]} from the figure and from the picture, with the frame around the picture and its caption at the pointer, on ${platform} in ${mode} mode`, async (t) => {
          const page = await load(t, platform, mode, n);
          let last = null;
          for (const from of ['figure', 'picture']) {
            for (const h of HANDLES) {
              const where = `the grip ${h} of ${NAMES[n]} from the ${from} on ${platform} in ${mode} mode`;
              await pick(page, from);
              const rest = await look(page);
              assert.ok(rest.frame, `${where}: the frame is not drawn`);
              const g = rest.grips[h];
              assert.ok(g, `${where}: the grip is not drawn`);
              const { dx, dy } = inward(h);
              const ptr = { x: g.x + dx, y: g.y + dy };
              await drag(page, g, { dx, dy, modifiers: FREE[platform], hold: true });
              resized(await look(page), rest, h, ptr, from, `${where}, in the drag`, true);
              await release(page, ptr);
              await frames(page);
              resized(await look(page), rest, h, ptr, from, `${where}, after the drag`);
              const edited = await render(page);
              const lines = changedLines(page.source, edited);
              for (const l of lines) assert.match(l, /^<(figure class="figure-box"|div class="plate"|img )/, `${where}: the resize writes ${l}`);
              const widths = lines.filter((l) => l.startsWith('<img')).map((l) => / style="width: (\d+)px"/.exec(l)?.[1]);
              assert.equal(widths.length, PAIRS.includes(n) ? 2 : 1, `${where}: the resize writes ${js(lines)}`);
              assert.ok(widths.every((w) => w && w === widths[0]), `${where}: the images are given the widths ${js(widths)}`);
              await roundTrip(page, edited);
              last = edited;
            }
          }
          await saved(page, last, `r9-1-resize-${n}.html`);
        });
      }

    }
  }
});
