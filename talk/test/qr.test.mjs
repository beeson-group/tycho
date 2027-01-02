import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import jsQR from 'jsqr';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { QUIET, capacity, encode } from '../src/qr.ts';

const PAGE = 'test/pages/qr.html';
const ADDRESSES = [
  'https://example.com/x.pdf',
  'https://github.com/beeson-group/slides',
  'https://arc.aiaa.org/doi/10.2514/6.2026-1234?download=true&utm_source=beeson-group-talk&slide=42',
  'https://beeson-group.github.io/slides/talks/2026/bifurcation-tracking/slides.pdf?from=qr&session=astrodynamics-specialist-conference&track=orbit-determination-and-mission-design&room=ballroom-b&note=the-families-of-halo-orbits-continued-through-their-bifurcations',
  'https://example.com/café/Δv?ν=1',
];

function raster(code, scale = 4) {
  const side = (code.size + 2 * QUIET) * scale;
  const px = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let r = 0; r < code.size; r++) {
    for (let c = 0; c < code.size; c++) {
      if (!code.dark[r][c]) continue;
      for (let y = 0; y < scale; y++) {
        for (let x = 0; x < scale; x++) {
          const i = (((r + QUIET) * scale + y) * side + (c + QUIET) * scale + x) * 4;
          px[i] = px[i + 1] = px[i + 2] = 0;
        }
      }
    }
  }
  return { px, side };
}

const filler = (n) => Array.from({ length: n }, (_, i) => 'abcdefghijklmnopqrstuvwxyz0123456789-./?='[(i * 7) % 41]).join('');

test('a text as long as each version allows is encoded in that version, and decoded back, at versions 1 to 40', () => {
  for (let version = 1; version <= 40; version++) {
    const text = filler(capacity(version));
    const code = encode(text);
    assert.equal(code.version, version);
    assert.equal(code.size, 4 * version + 17);
    const { px, side } = raster(code);
    const read = jsQR(px, side, side, { inversionAttempts: 'dontInvert' });
    assert.equal(read?.data, text, `version ${version}`);
    assert.equal(read.version, version);
  }
  assert.deepEqual([1, 2, 3, 10, 40].map((version) => capacity(version)), [14, 26, 42, 213, 2331]);
  assert.throws(() => encode(filler(2332)), /takes at most 2331/);
});

const require = createRequire(import.meta.url);
const jsqrSource = readFileSync(require.resolve('jsqr/dist/jsQR.js'), 'utf8');

async function readSlide(page) {
  const boxes = await page.evaluate(`[...document.querySelectorAll('.reveal .slides section.present .qr > svg')].map((svg) => {
    const r = svg.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height, side: svg.viewBox.baseVal.width };
  })`);
  const out = [];
  for (const { side, ...box } of boxes) {
    const png = (await page.screenshot({ ...box, scale: 1 })).toString('base64');
    const ring = (QUIET + 0.5) / side, eye = (QUIET + 3.5) / side;
    out.push(await page.evaluate(`(async () => {
      if (!window.jsQR) (0, eval)(${JSON.stringify(jsqrSource)});
      const image = new Image();
      image.src = 'data:image/png;base64,${png}';
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      const read = window.jsQR(data, image.width, image.height, { inversionAttempts: 'dontInvert' });
      const tile = [...context.getImageData(Math.floor(image.width / 2), 2, 1, 1).data.slice(0, 3)];
      const ink = [...context.getImageData(Math.floor(image.width * ${ring}), Math.floor(image.height * ${eye}), 1, 1).data.slice(0, 3)];
      const eye = [...context.getImageData(Math.floor(image.width * ${eye}), Math.floor(image.height * ${eye}), 1, 1).data.slice(0, 3)];
      return { text: read?.data ?? null, tile, ink, eye };
    })()`));
  }
  return out;
}

const luminance = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

test('each code of the test deck is read back from the slide in both modes, dark on a light tile with the logo in its middle, without inverting it', { timeout: 90000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const theme of ['dark', 'light']) {
    await page.goto(deckUrl(PAGE, `theme=${theme}&still`));
    await page.waitFor(deckSettled);
    assert.equal(await page.evaluate('document.documentElement.dataset.theme'), theme);
    const read = [];
    for (let h = 0; h < ADDRESSES.length; h++) {
      await page.evaluate(`Reveal.slide(${h}, 0, 99)`);
      await page.waitFor(deckSettled);
      await new Promise((done) => setTimeout(done, 500));
      const codes = await readSlide(page);
      assert.equal(codes.length, 1, `${theme}, slide ${h + 1}`);
      read.push(codes[0].text);
      assert.ok(luminance(codes[0].tile) > 0.9, `${theme}, slide ${h + 1}: the tile is ${codes[0].tile}`);
      assert.ok(luminance(codes[0].ink) < 0.1, `${theme}, slide ${h + 1}: the ink is ${codes[0].ink}`);
      assert.deepEqual(codes[0].eye, [116, 51, 221], `${theme}, slide ${h + 1}`);
    }
    const logos = await page.evaluate(`Promise.all([...document.querySelectorAll('.qr > svg')].map(async (svg) => {
      const logo = svg.parentElement.querySelector(':scope > .qr-logo');
      const image = new Image();
      image.src = getComputedStyle(logo).backgroundImage.slice(5, -2);
      await image.decode();
      const a = svg.getBoundingClientRect(), b = logo.getBoundingClientRect();
      const share = parseFloat(logo.style.width) / 100 / (1 - 2 * ${QUIET} / svg.viewBox.baseVal.width);
      return [image.src.split('/').slice(-2).join('/'), image.naturalWidth > 0, Math.round(share * 100), Math.round(b.left + b.width / 2 - a.left - a.width / 2), Math.round(b.height - b.width)];
    }))`);
    assert.deepEqual(logos, ADDRESSES.map(() => ['brand/logo.png', true, 30, 0, 0]), theme);
    assert.deepEqual(read, ADDRESSES, theme);
    assert.match(await page.evaluate(`document.querySelector('#too-long .qr-error')?.textContent`), /2332 bytes long, and a QR code at level M takes at most 2331/);
    assert.deepEqual(page.errors, []);
  }
});

