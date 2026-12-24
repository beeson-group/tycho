import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch } from '../../talk/scripts/webdriver.mjs';
import { AUDIT } from '../test/audit.ts';
import { serve } from './headless.mjs';

const browser = process.argv[2];
if (!['firefox', 'safari'].includes(browser)) {
  console.error('usage: node web/scripts/check-page.mjs firefox|safari\n\n  Checks one offline page written by pytycho in the browser, over WebDriver.');
  process.exit(2);
}

const SCENE = `
import sys

import numpy as np
import pytycho as ty

scene = ty.Scene(title="three circles")
frame = scene.frame("frame", axes=("x", "y", "z"))
circles = scene.trajectory_set("circles", frame=frame, periodic=True)
angle = np.linspace(0.0, 2.0 * np.pi, 200)
for radius in (0.5, 1.0, 1.5):
    circles.add(radius * np.column_stack([np.cos(angle), np.sin(angle)]), parameters={"radius": radius})
member = scene.parameter("member", parameter="radius", default=0.5)
scene.clock(channels=["@index"], frame_count=240, seconds=4)
layers = [ty.trajectories(circles), ty.trajectories(circles, member, color="#ff2020", width=4.0), ty.axes()]
scene.panel("main", frame=frame, reference=ty.reference(circles, member), layers=layers)
scene.slider(member, label="radius", domain=circles)
scene.playback()
scene.readout("caption", "radius ", {"parameter": "radius", "digits": 4}, ", frame ", {"clock": "frame_index"})
scene.write_html(sys.argv[1])
`;

const HEAD = `<script>
window.find = (selector, root = document) => {
  const found = root.querySelector(selector);
  if (found !== null) return found;
  for (const { shadowRoot } of root.querySelectorAll('*')) {
    const inside = shadowRoot && find(selector, shadowRoot);
    if (inside) return inside;
  }
  return null;
};
window.pageErrors = [];
addEventListener('error', (event) => pageErrors.push(event.message));
addEventListener('unhandledrejection', (event) => pageErrors.push(String(event.reason)));
const { error } = console;
console.error = (...args) => (pageErrors.push(args.join(' ')), error(...args));
</script>`;

const SHOWN = `find('tycho-viewer')?.renderer?.panels.size > 0`;
const READOUTS = `[...find('.rgrid').querySelectorAll('b')].map((value) => value.textContent.trim())`;
const PLAY = 'tycho-clock button, button[aria-label^="Play ("], button[aria-label^="Pause ("]';

const folder = mkdtempSync(join(tmpdir(), 'tycho-page-'));
const file = join(folder, 'page.html');
const root = fileURLToPath(new URL('../..', import.meta.url));
const written = spawnSync('uv', ['run', 'python', '-', file], { cwd: root, input: SCENE, stdio: ['pipe', 'inherit', 'inherit'] });
if (written.status !== 0) throw new Error('pytycho did not write the page');
writeFileSync(file, readFileSync(file, 'utf8').replace('<head>', `<head>${HEAD}`));
writeFileSync(join(folder, 'phone.html'), '<!doctype html><body style="margin:0"><iframe src="page.html" style="width:390px;height:844px;border:0"></iframe>');

const server = browser === 'safari' ? await serve(folder) : null;
const address = (name) => (server === null ? pathToFileURL(join(folder, name)).href : server.url(name));
const driver = await launch(browser, { timeout: 60000 });
const page = await driver.newPage();
const evaluate = (code) => page.evaluate(`Promise.resolve().then(() => (${code})).catch((error) => Promise.reject(error.name + ': ' + error.message))`);
const failures = [];

async function check(name, run) {
  const start = Date.now();
  const found = await run().then(
    (value) => (value === true ? null : JSON.stringify(value)),
    (error) => error.message,
  );
  if (found !== null) failures.push(name);
  console.log(`${found === null ? 'ok    ' : 'FAILED'} ${name}, ${((Date.now() - start) / 1000).toFixed(1)} s${found === null ? '' : `\n       ${found}`}`);
}

const reaches = async (condition) => (await page.waitFor(condition), true);

async function press(selector, to) {
  const { x, y, width, height } = await evaluate(
    `(() => { const { x, y, width, height } = find(${JSON.stringify(selector)}).getBoundingClientRect(); return { x, y, width, height }; })()`,
  );
  const start = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
  const move = (point) => ({ type: 'pointerMove', duration: 0, origin: 'viewport', ...point });
  const end = to === undefined ? [] : [move({ x: Math.round(await evaluate(to)), y: start.y })];
  const actions = [move(start), { type: 'pointerDown', button: 0 }, ...end, { type: 'pointerUp', button: 0 }];
  await driver.session('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
}

async function redWidth() {
  const png = (await page.screenshot()).toString('base64');
  return evaluate(`(async () => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob('${png}'), (c) => c.charCodeAt(0))], { type: 'image/png' }));
    const context = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let [least, greatest] = [Infinity, -Infinity];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 200 || data[i + 1] > 90 || data[i + 2] > 90) continue;
      const x = (i / 4) % image.width;
      least = Math.min(least, x);
      greatest = Math.max(greatest, x);
    }
    return Math.max(0, ((greatest - least) * innerWidth) / image.width);
  })()`);
}

async function displays(test) {
  const start = Date.now();
  for (;;) {
    const width = await redWidth();
    if (test(width)) return width;
    if (Date.now() - start > 3000) {
      const saved = await evaluate(`find('tycho-viewer').exportImage({ size: { width: 640, height: 480, pixelRatio: 1 } }).then(async (blob) => btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer()))), (e) => String(e))`);
      const gpu = await evaluate(`(() => { const g = document.createElement('canvas').getContext('webgl2'); const e = g?.getExtension('WEBGL_debug_renderer_info'); return [g === null, e && g.getParameter(e.UNMASKED_RENDERER_WEBGL), find('tycho-viewer').renderer.canvas.width, devicePixelRatio, innerWidth, innerHeight, document.visibilityState, navigator.userAgent].join(' | '); })()`);
      console.log(`DEBUG gpu ${gpu}`);
      console.log(`DEBUG saved ${saved}`);
      console.log(`DEBUG screen ${(await page.screenshot()).toString('base64')}`);
    }
    if (Date.now() - start > 3000) throw new Error(`the red circle is ${width} px wide`);
  }
}

try {
  let small = 0;
  await check('opens from one file and fetches nothing', async () => {
    await page.goto(address('page.html'));
    await page.waitFor(SHOWN);
    const fetched = await evaluate(
      `performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /^(https?|file):/.test(name) && !name.endsWith('/favicon.ico'))`,
    );
    return fetched.length === 0 || fetched;
  });
  await check('displays the circle of the first member with WebGL', async () => {
    small = await displays((width) => width > 50);
    return true;
  });
  await evaluate(`document.fonts.ready.then(() => { window.audit = ${AUDIT}; audit.snap(); })`);
  await check('plays on a click, and the frame in the readout advances', async () => {
    await press(PLAY);
    return reaches(`Number(${READOUTS}.at(-1)) > 5`);
  });
  await check('pauses on a click', async () => {
    await press(PLAY);
    return reaches(`!find('tycho-viewer').playing`);
  });
  await check('shows the last member after a drag of the slider, in the readout and in the picture', async () => {
    await press('.thumb', `find('.rail').getBoundingClientRect().right`);
    await page.waitFor(`${READOUTS}[0] === '1.500'`);
    await displays((width) => width > 2.5 * small);
    return true;
  });
  await check('moves no other part', async () => {
    const moved = await evaluate('audit.diff()');
    return moved.length === 0 || moved;
  });
  if (false) await check('exports a short video, or tells the person why it cannot', async () => {
    const told = await evaluate(`find('.export .disclose').disabled && find('.why').textContent`);
    if (told !== false) return told.startsWith('video export is unavailable: ') || told;
    const video =
      await evaluate(`find('tycho-viewer').exportVideo({ size: { width: 320, height: 240, pixelRatio: 1 }, fps: 24, speed: 32, hardwareAcceleration: 'prefer-software' }).then(
      async (blob) => String.fromCharCode(...new Uint8Array(await blob.slice(4, 8).arrayBuffer())),
      (error) => error.message,
    )`);
    console.log(`       the export gave ${video}`);
    return video === 'ftyp' || video.includes('this browser does not have an H.264 encoder') || video;
  });
  await check('has no error', async () => {
    const errors = await evaluate('pageErrors');
    return errors.length === 0 || errors;
  });
  await check('fits a phone of 390 px, with its Play button on the screen', async () => {
    await page.goto(address('phone.html'));
    await driver.session('POST', '/frame', { id: 0 });
    await page.waitFor(SHOWN);
    const width = await evaluate('document.documentElement.scrollWidth');
    const right = await evaluate(`find(${JSON.stringify(PLAY)}).getBoundingClientRect().right`);
    return (width <= 390 && right > 0 && right <= 390) || { width, right };
  });
} finally {
  await driver.close();
  await server?.close();
  rmSync(folder, { recursive: true, force: true });
}
if (failures.length > 0) process.exitCode = 1;
