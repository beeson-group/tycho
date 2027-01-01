import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { deckSettled, deckUrl, launch, openDeck } from '../scripts/chrome.mjs';
import { decodePng, encodePng } from './helpers/png.mjs';

const TALKS = join(import.meta.dirname, 'earlier');
const SCREEN = { width: 960, height: 540, scale: 3 };
const [WIDTH, HEIGHT, COLUMNS] = [240, 135, 3];
const PART = 5;
const DIFFERENCE = 8;

const reduced = ({ width, height, channels, px }, size) => {
  const [columns, rows] = [width / size, height / size];
  const means = new Float64Array(columns * rows * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) means[(Math.floor(y / size) * columns + Math.floor(x / size)) * 3 + c] += px[(y * width + x) * channels + c] / size ** 2;
    }
  }
  return { width: columns, height: rows, channels: 3, px: means };
};

async function picturesOf(browser, deck, mode) {
  const page = await browser.newPage(SCREEN);
  await openDeck(page, deckUrl(deck, `theme=${mode}&still`));
  await page.waitFor(deckSettled, 60000);
  await page.evaluate(
    `document.head.insertAdjacentHTML('beforeend', '<style>.theme-switch { display: none !important; } * { -webkit-font-smoothing: antialiased !important; }</style>')`,
  );
  const slides = await page.evaluate(`document.querySelectorAll('.reveal .slides > section').length`);
  const pictures = [];
  for (let n = 0; n < slides; n++) {
    await page.evaluate(`Reveal.slide(${n}, 0, 99)`);
    await page.waitFor(deckSettled, 60000);
    let [before, now] = [null, await page.screenshot()];
    for (const end = Date.now() + 20000; !before?.equals(now) && Date.now() < end;) {
      await new Promise((done) => setTimeout(done, 150));
      [before, now] = [now, await page.screenshot()];
    }
    assert.ok(before.equals(now), `slide ${n + 1} does not come to rest`);
    pictures.push(reduced(decodePng(now), (SCREEN.width * SCREEN.scale) / WIDTH));
  }
  assert.deepEqual(page.errors, []);
  return pictures;
}

const sheetOf = (pictures) =>
  encodePng(WIDTH * COLUMNS, HEIGHT * Math.ceil(pictures.length / COLUMNS), (x, y) => {
    const picture = pictures[Math.floor(y / HEIGHT) * COLUMNS + Math.floor(x / WIDTH)];
    const at = ((y % HEIGHT) * WIDTH + (x % WIDTH)) * 3;
    return picture ? [...picture.px.subarray(at, at + 3), 255] : [0, 0, 0, 255];
  });

const cut = ({ width, channels, px }, n) => {
  const [left, top] = [(n % COLUMNS) * WIDTH, Math.floor(n / COLUMNS) * HEIGHT];
  const rows = Array.from({ length: HEIGHT }, (_, y) => px.subarray(((top + y) * width + left) * channels, ((top + y) * width + left + WIDTH) * channels));
  return { width: WIDTH, height: HEIGHT, channels, px: Buffer.concat(rows) };
};

const differing = (one, other) => {
  const [a, b] = [one, other].map((picture) => reduced(picture, PART).px);
  return a.reduce((most, value, i) => Math.max(most, Math.abs(value - b[i])), 0);
};

for (const version of readdirSync(TALKS)) {
  test(`a talk of ${version} looks as it did in ${version}`, { timeout: 180000 }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'tycho-earlier-'));
    const browser = await launch();
    t.after(async () => {
      await browser.close();
      rmSync(dir, { recursive: true, force: true });
    });
    cpSync(join(TALKS, version), dir, { recursive: true });
    for (const part of ['theme', 'brand']) symlinkSync(resolve(part), join(dir, part), 'junction');
    const differences = [];
    for (const mode of ['dark', 'light']) {
      const pictures = await picturesOf(browser, join(dir, 'index.html'), mode);
      const sheet = join(TALKS, version, `slides-${mode}.png`);
      if (!existsSync(sheet)) writeFileSync(sheet, sheetOf(pictures));
      const then = decodePng(readFileSync(sheet));
      differences.push(...pictures.map((picture, n) => [`${mode} ${n + 1}`, differing(picture, cut(then, n))]));
    }
    for (const [name, most] of differences) t.diagnostic(`${name}: ${most.toFixed(1)}`);
    assert.deepEqual(
      differences.filter(([, most]) => most > DIFFERENCE),
      [],
    );
  });
}
