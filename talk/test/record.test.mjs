import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { deckUrl, launch, printView } from '../scripts/chrome.mjs';
import { recorder } from '../scripts/record.mjs';
import { SMALL } from './helpers/small.mjs';

const DECK = 'test/pages/record.html';
const { scale, fps: FPS } = SMALL;
const SIZE = [1920 * scale, 1080 * scale];
const HALF = FPS / 2;

const VIDEO = { mean: 2.2, max: 192, few: 0.12 };

let browser, page, rec;
let title;

const LAB = `window.lab = (() => {
  const bytes = (b64) => {
    const s = atob(b64), u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  };
  const image = (b64) => createImageBitmap(new Blob([bytes(b64)], { type: 'image/png' }));
  const pixels = (draw, w, h) => {
    const c = new OffscreenCanvas(w, h), x = c.getContext('2d');
    draw(x);
    return x.getImageData(0, 0, w, h).data;
  };
  const stats = (a, b) => {
    let max = 0, sum = 0, few = 0;
    for (let i = 0; i < a.length; i += 4) {
      let m = 0;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(a[i + c] - b[i + c]);
        sum += d;
        if (d > m) m = d;
      }
      if (m > max) max = m;
      if (m > 8) few++;
    }
    const n = a.length / 4;
    return { mean: sum / (3 * n), max, few: few / n };
  };
  return {
    async size(b64) {
      const i = await image(b64);
      return [i.width, i.height];
    },
    async hash(b64) {
      const i = await image(b64);
      const data = pixels((x) => x.drawImage(i, 0, 0), i.width, i.height);
      const digest = await crypto.subtle.digest('SHA-256', data);
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    },
    async compare(first, second) {
      const [a, b] = await Promise.all([image(first), image(second)]);
      return stats(pixels((x) => x.drawImage(a, 0, 0), a.width, a.height), pixels((x) => x.drawImage(b, 0, 0), a.width, a.height));
    },
    async layers(still, top, shot) {
      const [s, t, o] = await Promise.all([image(still), image(top), image(shot)]);
      const a = pixels((x) => { x.drawImage(s, 0, 0); x.drawImage(t, 0, 0); }, o.width, o.height);
      return stats(a, pixels((x) => x.drawImage(o, 0, 0), o.width, o.height));
    },
    async video(mp4, frames) {
      const v = document.createElement('video');
      v.muted = true;
      v.src = URL.createObjectURL(new Blob([bytes(mp4)], { type: 'video/mp4' }));
      await new Promise((done, fail) => { v.onloadeddata = done; v.onerror = () => fail(new Error(v.error?.message)); });
      const out = { width: v.videoWidth, height: v.videoHeight, duration: v.duration, frames: [] };
      for (const { time, png } of frames) {
        v.currentTime = time;
        await new Promise((done) => { v.onseeked = done; });
        const o = await image(png);
        const a = pixels((x) => x.drawImage(v, 0, 0, o.width, o.height), o.width, o.height);
        out.frames.push(stats(a, pixels((x) => x.drawImage(o, 0, 0), o.width, o.height)));
      }
      return out;
    },
  };
})()`;

const b64 = (buffer) => buffer.toString('base64');

async function stepsOf(name, p = page) {
  const names = await p.evaluate(`[...document.querySelectorAll('.pdf-page')].map((p) => p.querySelector('h1, h2')?.textContent ?? '')`);
  const steps = names.flatMap((n, i) => (n === name ? [i] : []));
  assert.ok(steps.length, `no step of ${name}`);
  return steps;
}

async function record(p, steps, options, limit = 100_000) {
  let last = null;
  const traced = new Proxy(p, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== 'function') return value;
      return (...args) => {
        last = { call: `${String(key)}(${JSON.stringify(args[0] ?? '').slice(0, 80)})`, at: performance.now() };
        return value.apply(target, args);
      };
    },
  });
  let timer;
  const hang = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Error(`the recording hangs at ${last?.call}, called ${last ? ((performance.now() - last.at) / 1000).toFixed(1) : '?'} s ago`)), limit);
  });
  try {
    return await Promise.race([rec.record(traced, steps, options), hang]);
  } finally {
    clearTimeout(timer);
  }
}

before(async () => {
  browser = await launch();
  page = await browser.newPage({ scale });
  await printView(page, deckUrl(DECK, 'print-pdf&still&pdfPageHeightOffset=0'));
  await page.evaluate(LAB);
  rec = await recorder(browser, SMALL);
  const steps = await stepsOf('A title with steps');
  title = await record(page, steps, { keep: [0, HALF - 1, HALF, HALF + 1, 'last'] }, 280_000);
}, { timeout: 300000 });

after(async () => {
  await browser?.close();
});

test('a recording of a trace ends with its last frame, the still', { timeout: 60000 }, () => {
  const { recording, still, tops } = title;
  assert.equal(recording.frames, FPS + 1);
  assert.equal(recording.duration, (recording.frames * 1000) / FPS);
  assert.equal(recording.loop, false);
  assert.equal(tops.length, 4);
  assert.deepEqual(title.kept.last, still);
  assert.deepEqual(title.kept[0], recording.poster);
});

test('a recording plays in Chrome with the composed frames', { timeout: 120000 }, async () => {
  const { recording, kept } = title;
  const result = await page.evaluate(`lab.video(${JSON.stringify(b64(recording.data))}, ${JSON.stringify([
    { time: 0.5 / FPS, png: b64(kept[0]) },
    ...[HALF, HALF - 1, HALF + 1].map((k) => ({ time: (HALF + 0.5) / FPS, png: b64(kept[k]) })),
  ])})`);
  assert.deepEqual([result.width, result.height], SIZE);
  assert.ok(Math.abs(result.duration - recording.frames / FPS) < 1e-3, `duration ${result.duration}`);
  console.log('video against composed frames', JSON.stringify(result.frames));
  const [first, half, ...neighbors] = result.frames;
  for (const s of neighbors) assert.ok(half.mean < s.mean, 'the frame that is played is the composed frame of its time, and not the one before or after');
  for (const s of [first, half]) {
    assert.ok(s.mean <= VIDEO.mean && s.max <= VIDEO.max && s.few <= VIDEO.few, JSON.stringify(s));
  }
});

