import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch, printView } from '../scripts/chrome.mjs';
import { parseBundle } from '../src/bundle.ts';

const DECK = 'test/pages/bundle.html';
const STATES = ['', 'a', 'a b'];
const bundle = `Beeson.surfaces.find((s) => s.el.matches('[data-bundle]'))`;

test('a bundle that cannot be displayed is reported with the reason', () => {
  assert.match(parseBundle('{'), /malformed/);
  assert.match(parseBundle('{"orbit": [[0, 0, 0]], "strips": []}'), /fewer than three/);
  const orbit = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
  assert.match(parseBundle(JSON.stringify({ orbit, strips: [{ id: 'a', half_width: 1, ribs: [0], directions: [[0, 0, 1]] }] })), /1 directions for 3 points/);
  assert.match(parseBundle(JSON.stringify({ orbit, strips: [{ id: 'a', half_width: 0, ribs: [0], directions: orbit }] })), /positive half_width/);
  assert.match(parseBundle(JSON.stringify({ orbit, strips: [{ id: 'a', half_width: 1, ribs: [3], directions: orbit }] })), /not a point of the orbit/);
  assert.match(parseBundle(JSON.stringify({ orbit, strips: [], arrows: [{ id: 'Sun', toward: [0, 0] }] })), /arrow Sun/);
  assert.equal(typeof parseBundle(JSON.stringify({ orbit, strips: [] })), 'object');
});

test('a bundle without strips, or with a strip without ribs or with a malformed point, is reported with the reason', () => {
  const orbit = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
  assert.match(parseBundle(JSON.stringify({ orbit })), /strips/);
  assert.match(parseBundle(JSON.stringify({ orbit, strips: [{ id: 'a', half_width: 1, directions: orbit }] })), /ribs of the strip a/);
  assert.match(parseBundle(JSON.stringify({ orbit, strips: [{ id: 'a', half_width: 1, ribs: [0], directions: [[0, 0, 1], [0, 0], [0, 0, 1]] }] })), /direction 1 of the strip a/);
  assert.match(parseBundle(JSON.stringify({ orbit: [[0, 0, 0], [1, 0], [0, 1, 0]], strips: [] })), /point 1 of the orbit/);
  assert.match(parseBundle(JSON.stringify({ orbit, libration_point: [0, 0], strips: [] })), /libration_point/);
  assert.match(parseBundle(JSON.stringify({ orbit, strips: [], arrows: { id: 'Sun' } })), /arrows/);
});

for (const motion of ['no-preference', 'reduce']) test(`a deck with malformed bundles is started, and each bundle is reported once and left blank (${motion})`, { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motion }] });
  await page.goto(deckUrl('test/pages/bundle-malformed.html'));
  await page.waitFor(deckSettled);
  const mode = await page.evaluate('document.documentElement.dataset.theme');
  await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', keyCode: 68, which: 68, bubbles: true }))`);
  await page.waitFor(`document.documentElement.dataset.theme !== '${mode}'`, 5000);
  assert.equal(await page.evaluate(`document.querySelectorAll('.surface[data-bundle] canvas').length`), 0);
  assert.deepEqual(page.errors.map((e) => e.replace(/, since .*/, '')), ['console.error: beeson: the bundle bare is not displayed', 'console.error: beeson: the bundle ribless is not displayed']);
  await page.evaluate(`(document.getElementById('bare').textContent = '{"orbit":[[1,0,0],[0,1,0],[-1,0,0]],"strips":[]}', Beeson.mount(document.body), true)`);
  assert.equal(await page.evaluate(`document.querySelectorAll('.surface[data-bundle="bare"] canvas').length`), 1, 'the corrected bundle bare is not drawn');
  assert.equal(page.errors.length, 2);
});

const shown = `Promise.all([...document.querySelectorAll('.surface[data-bundle]')].filter((s) => s.getClientRects().length).map(async (s) => {
  const canvas = s.querySelector('canvas'), ctx = canvas.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let drawn = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) drawn++;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const label = Number(s.querySelector('.label[data-at="a"]').style.opacity);
  const sun = Number(s.querySelector('.label[data-at="Sun"]').style.opacity);
  return { state: s.dataset.shown, drawn: drawn / (data.length / 4), digest: [...digest.slice(0, 8)].join('.'), label, sun };
}))`;

const compass = (az) => `(() => {
  const b = ${bundle};
  b.azimuth = ${az} * Math.PI / 180;
  b.draw();
  const { needle: [m, t], scene: [a, c] } = b.probe().arrows.find((r) => r.id === 'Sun');
  const turn = Math.atan2(t[1] - m[1], t[0] - m[0]) - Math.atan2(c[1] - a[1], c[0] - a[0]);
  const canvas = b.el.querySelector('canvas'), k = canvas.width / b.el.offsetWidth;
  const px = canvas.getContext('2d').getImageData(Math.round((k * (m[0] + t[0])) / 2) - 1, Math.round((k * (m[1] + t[1])) / 2) - 1, 3, 3).data;
  const lab = b.el.querySelector('.label[data-at="Sun"]');
  return {
    length: Math.hypot(t[0] - m[0], t[1] - m[1]),
    angle: (Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * 180) / Math.PI,
    drawn: px.some((v, i) => i % 4 === 3 && v > 0),
    label: Math.hypot(parseFloat(lab.style.left) - m[0], parseFloat(lab.style.top) - m[1]),
  };
})()`;

const KEEP_GL = `const get = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
  const c = get.call(this, type, ...rest);
  if (c && /webgl/.test(type)) window.gl = c;
  return c;
};`;

const webgl = `(() => {
  ${bundle}.draw();
  const gl = window.gl, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(4 * w * h);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  let n = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 0) n++;
  return n / (w * h);
})()`;

const live = (page) => page.evaluate(`new Promise((done) => {
  if (!window.gl || !window.gl.isContextLost()) return done();
  window.gl.canvas.addEventListener('webglcontextrestored', () => requestAnimationFrame(() => done()), { once: true });
})`);

test('a bundle is displayed at each of its states, live and in the print view, with its compass toward its arrow', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());

  const page = await browser.newPage();
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: KEEP_GL });
  await page.goto(deckUrl(DECK, 'still'));
  await page.waitFor(deckSettled);
  const states = [];
  for (let f = -1; f <= 1; f++) {
    await page.evaluate(`Reveal.slide(0, 0, ${f})`);
    await live(page);
    const [s] = await page.evaluate(shown);
    states.push({ ...s, webgl: await page.evaluate(webgl) });
  }
  assert.deepEqual(page.errors, []);
  assert.deepEqual(states.map((s) => s.state), STATES);
  const at = (state) => states.find((s) => s.state === state);
  assert.ok(at('').webgl > 0.002, `${(100 * at('').webgl).toFixed(2)}% of the image of WebGL is drawn without a strip`);
  assert.ok(at('a').webgl > at('').webgl + 0.01 && at('a b').webgl > at('a').webgl, JSON.stringify(states));
  assert.ok(at('a').drawn > at('').drawn + 0.01 && at('a b').drawn > at('a').drawn, JSON.stringify(states));
  assert.equal(new Set(states.map((s) => s.digest)).size, STATES.length);
  assert.deepEqual(states.map((s) => s.label), [0, 1, 1]);
  assert.ok(states.every((s) => s.sun === 1), 'the label of the Sun is shown at every step');

  for (const az of [-60, 30, 120, 210]) {
    const c = await page.evaluate(compass(az));
    assert.ok(c.length > 20 && c.angle < 5 && c.drawn, `at the azimuth ${az}, the needle is ${JSON.stringify(c)}`);
    assert.ok(c.label > c.length, `at the azimuth ${az}, the label is ${c.label} from the middle of the compass, and the tip ${c.length}`);
  }

  const print = await browser.newPage();
  await print.send('Page.addScriptToEvaluateOnNewDocument', { source: KEEP_GL });
  await printView(print, deckUrl(DECK, 'print-pdf&still'));
  await live(print);
  const pages = await print.evaluate(shown);
  assert.deepEqual(print.errors, []);
  assert.deepEqual(pages.map((s) => s.state).filter((state, i, all) => state !== all[i - 1]), STATES);
  for (const s of pages) {
    assert.ok(Math.abs(s.drawn - at(s.state).drawn) < 0.002, `a page at the state "${s.state}" is drawn over ${s.drawn}, and the slide over ${at(s.state).drawn}`);
  }
});

const POINT = 'test/pages/bundle-point.html';
const POINT_STATES = ['', 'start', 'nudge', 'flow', 'flow a'];

test('a bundle is reported when its times are not increasing fractions of the period, one for each point of the orbit', () => {
  const orbit = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
  for (const times of [[0, 0.5], [0, 0.5, 0.5], [0, 0.5, 1], [0.1, 0.05, 0.5], [-0.1, 0.2, 0.5], 'a']) {
    assert.match(parseBundle(JSON.stringify({ orbit, strips: [], times })), /times/, JSON.stringify(times));
  }
  assert.equal(typeof parseBundle(JSON.stringify({ orbit, strips: [], times: [0, 0.3, 0.6] })), 'object');
});

const point = `Promise.all([...document.querySelectorAll('.surface[data-bundle]')].filter((s) => s.getClientRects().length).map(async (s) => {
  const canvas = s.querySelector('canvas'), ctx = canvas.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let drawn = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) drawn++;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const label = (at) => s.querySelector('.label[data-at="' + at + '"]');
  const place = (at) => [parseFloat(label(at).style.left), parseFloat(label(at).style.top)];
  const [x0, y0] = place('start'), [x1, y1] = place('nudge');
  return {
    state: s.dataset.shown,
    drawn: drawn / (data.length / 4),
    digest: [...digest.slice(0, 8)].join('.'),
    start: Number(label('start').style.opacity),
    nudge: Number(label('nudge').style.opacity),
    a: Number(label('a').style.opacity),
    lap: Number(s.closest('section').querySelector('[data-surface-lap]').style.opacity),
    reach: Math.hypot(x1 - x0, y1 - y0),
  };
}))`;

test('a moving point is displayed at each of its states, live and in the print view, with its labels at its start and past its arrow', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());

  const page = await browser.newPage();
  await page.goto(deckUrl(POINT, 'still'));
  await page.waitFor(deckSettled);
  const live = [];
  for (let f = -1; f <= 3; f++) {
    await page.evaluate(`Reveal.slide(0, 0, ${f})`);
    live.push(...(await page.evaluate(point)));
  }
  assert.deepEqual(page.errors, []);
  assert.deepEqual(live.map((s) => s.state), POINT_STATES);
  const at = (state) => live.find((s) => s.state === state);
  assert.equal(new Set(live.map((s) => s.digest)).size, POINT_STATES.length);
  assert.ok(at('flow a').drawn > at('flow').drawn + 0.01, JSON.stringify(live));
  assert.deepEqual(live.map((s) => s.start), [0, 1, 1, 1, 1]);
  assert.deepEqual(live.map((s) => s.nudge), [0, 0, 1, 0, 0]);
  assert.deepEqual(live.map((s) => s.a), [0, 0, 0, 0, 1]);
  assert.deepEqual(live.map((s) => s.lap), [0, 0, 0, 1, 1]);
  assert.ok(at('nudge').reach > 90, `the label of the nudge is ${at('nudge').reach} px from the start, and the arrow is 90 px long`);

  const print = await browser.newPage();
  await printView(print, deckUrl(POINT, 'print-pdf&still'));
  const pages = await print.evaluate(point);
  assert.deepEqual(print.errors, []);
  assert.deepEqual(pages.map((s) => s.state).filter((state, i, all) => state !== all[i - 1]), POINT_STATES);
  for (const s of pages) {
    const l = at(s.state);
    assert.deepEqual([s.start, s.nudge, s.a, s.lap], [l.start, l.nudge, l.a, l.lap], `a page at the state "${s.state}"`);
    assert.ok(Math.abs(s.drawn - l.drawn) < 0.002, `a page at the state "${s.state}" is drawn over ${s.drawn}, and the slide over ${l.drawn}`);
  }
});

const ring = (r, z) => Array.from({ length: 6 }, (_, k) => [r * Math.cos((k * Math.PI) / 3), r * Math.sin((k * Math.PI) / 3), z]);

test('a bundle of families is read without an orbit or strips, and a malformed family is reported with the reason', () => {
  const family = { id: 'f', tone: 'accent', values: [0, 1], orbits: [ring(1, 0), ring(2, 0)] };
  const data = parseBundle(JSON.stringify({ families: [family] }));
  assert.equal(typeof data, 'object', String(data));
  assert.deepEqual(data.families.map((f) => f.id), ['f']);
  assert.match(parseBundle(JSON.stringify({ families: family })), /families are not a list/);
  assert.match(parseBundle(JSON.stringify({ families: [{ ...family, values: [0] }] })), /family f does not have one value for each orbit/);
  assert.match(parseBundle(JSON.stringify({ families: [{ ...family, orbits: [ring(1, 0), ring(2, 0).slice(1)] }] })), /orbits of the family f do not have the same number of points/);
  assert.match(parseBundle(JSON.stringify({ families: [{ ...family, orbits: [ring(1, 0), [[0, 0], ...ring(2, 0).slice(1)]] }] })), /point of the family f is not three numbers/);
  assert.match(parseBundle(JSON.stringify({ families: [{ ...family, values: [0, 1, 0.5], orbits: [ring(1, 0), ring(2, 0), ring(3, 0)] }] })), /values of the family f are not monotone/);
  assert.match(parseBundle(JSON.stringify({ families: [family], times: [0, 0.5] })), /times/);
  assert.match(parseBundle(JSON.stringify({ families: [] })), /fewer than three/);
});

