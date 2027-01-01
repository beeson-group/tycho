import electron from 'electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { deliver } from '../../app/server/deliver.ts';
import { startDeviceServer } from '../../app/server/device-server.ts';
import { recordAnimation } from '../../scripts/animations.mjs';
import { deckUrl, launch, printView } from '../../scripts/chrome.mjs';
import { decodePng } from '../../test/helpers/png.mjs';
import { unzip } from '../../test/helpers/pptx.mjs';
import { SMALL } from '../../test/helpers/small.mjs';
import { withoutEncoder } from '../../test/helpers/without-encoder.mjs';
import { exportSizeFor } from '../export-size.ts';
import { launchWith, SWITCH } from '../launch-export.ts';

const DESKTOP = resolve(import.meta.dirname, '..');
const TALK = resolve(DESKTOP, '..');
const launchApp = launchWith({ command: electron, args: [DESKTOP, SWITCH] });
const LIMIT = { timeout: 240_000 };
const BLOCKS = { across: 64, down: 36 };
const FAR = 24;
const PLACE = /(?<=\b(?:x|y|cx|cy)=")\d+/g;
const ONE_PIXEL = 6350;
const RECORDED_PARTS = 20;
const GROWTH_MB = 300;
const SHOWN_PAGES = [0, 2, 9, 20, 33, 47];

const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-desktop-exports-')));
let chrome;
before(async () => (chrome = await launch()));
after(async () => {
  await chrome.close();
  rmSync(dir, { recursive: true, force: true });
});

const SENTENCE = 'Something was left out.';
const GB = 2 ** 30;

async function server(t, launchExport) {
  const dataDir = mkdtempSync(join(dir, 'data-'));
  const { running, origin, key, session } = await startDeviceServer({ dataDir, repoRoot: TALK, userName: 'Ann', log: () => {}, launchExport, exportSize: SMALL, leftOut: SENTENCE });
  t.after(() => running.close());
  const { host, port } = new URL(origin);
  const ask = async (path, body) => {
    const headers = { host, origin, 'x-slides-app': '1', 'x-tycho-app': key, cookie: `slides_session=${session}`, 'content-type': 'application/json' };
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
    assert.ok(answer.ok, `${path}: ${answer.status}`);
    return answer.json();
  };
  return async ({ title, template, format, change }) => {
    const { project } = await ask('/api/projects', { title, template });
    change?.(join(dataDir, 'talks', `talk-${title.toLowerCase()}`));
    const path = `/api/projects/${project.id}/exports`;
    const to = join(dataDir, `${title}.${format}`);
    const { job } = await ask(path, { format, mode: 'dark', to });
    for (;;) {
      const now = (await ask(path)).jobs.find(({ id }) => id === job.id);
      assert.equal(now.error, undefined);
      if (now.status === 'expired') return { file: readFileSync(to), job: now };
      await new Promise((done) => setTimeout(done, 100));
    }
  };
}

const both = async (t, asked) => (await Promise.all([server(t, launchApp), server(t)])).map((run) => run(asked));

const SECTIONS = `<section class="title"><h1>Low Energy</h1></section>
<section><h2>A clip</h2><p>Words beside the clip, and \\(x^2 + y^2\\).</p><video src="videos/clip-dark.mp4" poster="videos/clip-dark.png" muted loop></video><p class="fragment">The second step.</p></section>`;
const withClip = (folder) => {
  cpSync(join(TALK, 'videos'), join(folder, 'videos'), { recursive: true });
  const index = join(folder, 'index.html');
  const html = readFileSync(index, 'utf8');
  const end = html.lastIndexOf('</section>') + '</section>'.length;
  writeFileSync(index, `${html.slice(0, end)}\n${SECTIONS}\n${html.slice(end)}`);
};

const blocksOf = (png) => {
  const { width, height, channels, px } = decodePng(png);
  const [sums, counts] = [new Float64Array(BLOCKS.across * BLOCKS.down), new Uint32Array(BLOCKS.across * BLOCKS.down)];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const block = Math.floor((y * BLOCKS.down) / height) * BLOCKS.across + Math.floor((x * BLOCKS.across) / width);
      sums[block] += px[(y * width + x) * channels];
      counts[block]++;
    }
  return sums.map((sum, i) => sum / counts[i]);
};
function assertAlike(a, b, name) {
  const [one, other] = [blocksOf(a), blocksOf(b)];
  const far = one.filter((light, i) => Math.abs(light - other[i]) > FAR).length;
  assert.equal(far, 0, `${far} of ${one.length} blocks of ${name} differ`);
  return Math.max(...one) - Math.min(...one);
}

async function readPdf(t, file) {
  const page = await chrome.newPage();
  t.after(() => page.close());
  await page.goto('about:blank');
  await page.evaluate(readFileSync(join(TALK, 'theme', 'vendor', 'pdfjs', 'pdf.js'), 'utf8'));
  return page.evaluate(`(async () => {
    const data = Uint8Array.from(atob(${JSON.stringify(file.toString('base64'))}), (c) => c.charCodeAt(0));
    const doc = await pdfjsLib.getDocument({ data }).promise;
    const pages = [];
    for (let n = 0; n < doc.numPages; n++) {
      const page = await doc.getPage(n + 1);
      const text = (await page.getTextContent()).items.map((item) => item.str).join('');
      const { width, height } = page.getViewport({ scale: 1 });
      const tags = JSON.stringify(await page.getStructTree(), (key, value) => (key === 'id' ? undefined : value));
      pages.push({ text, width, height, tags });
      if (!${JSON.stringify(SHOWN_PAGES)}.includes(n)) continue;
      const viewport = page.getViewport({ scale: 640 / width });
      const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
      await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport, intent: 'print' }).promise;
      pages[n].png = canvas.toDataURL().split(',')[1];
    }
    return pages;
  })()`);
}

test('a PDF of the app has the pages, the texts, the tags, and the pictures of a PDF that is exported with Chrome', LIMIT, async (t) => {
  const files = await Promise.all(await both(t, { title: 'Template', template: 'demo', format: 'pdf' }));
  const [app, server] = await Promise.all(files.map(({ file }) => readPdf(t, file)));
  const shape = (pages) => pages.map(({ text, width, height, tags }) => ({ text, width, height, tags }));
  assert.ok(app.length > SHOWN_PAGES.at(-1), `${app.length} pages`);
  assert.deepEqual(shape(app), shape(server));
  assert.ok(app.every(({ tags }) => tags.includes('"role":')), 'a page has no tags');
  for (const n of SHOWN_PAGES) assert.ok(assertAlike(Buffer.from(app[n].png, 'base64'), Buffer.from(server[n].png, 'base64'), `page ${n + 1}`) > FAR, `page ${n + 1} is empty`);
});

test('a PowerPoint file of the app has the slides, the texts, and the pictures of one that is exported with Chrome', LIMIT, async (t) => {
  const files = await Promise.all(await both(t, { title: 'Clip', template: 'blank', format: 'pptx', change: withClip }));
  const [app, server] = files.map(({ file }) => unzip(file));
  assert.deepEqual([...app.keys()].sort(), [...server.keys()].sort());
  assert.ok([...app.keys()].some((name) => name.endsWith('.mp4')));
  const contrasts = [];
  for (const [name, part] of app) {
    if (/\.(xml|rels)$/.test(name)) {
      const [one, other] = [part, server.get(name)].map(String);
      assert.ok(one.replace(PLACE, '') === other.replace(PLACE, ''), `${name} differs`);
      const places = other.match(PLACE) ?? [];
      for (const [i, place] of (one.match(PLACE) ?? []).entries()) assert.ok(Math.abs(place - places[i]) <= ONE_PIXEL, `${name}: ${place} and ${places[i]}`);
    } else if (name.endsWith('.png')) contrasts.push(assertAlike(part, server.get(name), name));
  }
  assert.ok(contrasts.filter((contrast) => contrast > FAR).length >= 3, contrasts.join(' '));
});

test('without an H.264 encoder, a PowerPoint file has a picture of each step and no recording, and its message says so', LIMIT, async (t) => {
  const run = await server(t, withoutEncoder(launchApp));
  const { file, job } = await run({ title: 'Plain', template: 'blank', format: 'pptx' });
  assert.equal(job.message, `Ready to download. ${SENTENCE}`);
  const names = [...unzip(file).keys()];
  assert.ok(names.includes('ppt/slides/slide1.xml') && names.some((name) => name.endsWith('.png')));
  assert.ok(!names.some((name) => name.endsWith('.mp4')));
});

test('a page that is exported is refused every permission', LIMIT, async (t) => {
  const browser = await launchApp({});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl(join(TALK, 'test', 'pages', 'viewer-webgl-never.html')));
  const states = await page.evaluate(`Promise.all(['geolocation', 'notifications', 'camera', 'microphone', 'clipboard-read', 'clipboard-write', 'midi']
    .map(async (name) => name + ' ' + (await navigator.permissions.query({ name })).state))`);
  assert.deepEqual(states.filter((state) => !state.endsWith(' denied')), []);
});

test('a PowerPoint file is made at scale 1 on a computer with at most 8 GB of memory', () => {
  for (const [memory, scale] of [[7.8, 1], [8, 1], [16, 2], [64, 2]]) assert.deepEqual(exportSizeFor(memory * GB), { scale, fps: 60 }, `${memory} GB`);
});

test('a picture of the app has the colors of the talk, also on a screen with other colors', LIMIT, async (t) => {
  const browser = await launchApp({});
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 64, height: 64 });
  for (const color of [[0, 158, 115], [86, 180, 233], [230, 159, 0]]) {
    await page.evaluate(`document.body.style.background = 'rgb(${color})'`);
    await page.waitFor('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
    assert.deepEqual([...decodePng(await page.screenshot()).px.slice(0, 3)], color);
  }
});

function setEnvironment(t, wanted) {
  const given = Object.keys(wanted).map((name) => [name, process.env[name]]);
  t.after(() => given.forEach(([name, value]) => (value === undefined ? delete process.env[name] : (process.env[name] = value))));
  Object.assign(process.env, wanted);
}

const processesOf = (profiles) =>
  execFileSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes(profiles));

test('an export starts no Chrome of the computer, and leaves no process and no profile behind', LIMIT, async (t) => {
  const marker = join(dir, 'started');
  const fake = join(dir, process.platform === 'win32' ? 'chrome.cmd' : 'chrome.sh');
  writeFileSync(fake, process.platform === 'win32' ? `@echo started > "${marker}"\r\n` : `#!/bin/sh\necho started > '${marker}'\n`);
  chmodSync(fake, 0o755);
  const profiles = mkdtempSync(join(dir, 'profiles-'));
  setEnvironment(t, { CHROME_PATH: fake, TMPDIR: profiles, TEMP: profiles });
  const processes = () => processesOf(profiles);
  const seen = [];
  const run = await server(t, async (options) => {
    const browser = await launchApp(options);
    seen.push([readdirSync(profiles).filter((name) => name.startsWith('beeson-chrome-')).length, process.platform === 'win32' || processes().length > 0]);
    return browser;
  });
  await run({ title: 'Plain', template: 'blank', format: 'pdf' });
  assert.deepEqual(seen, [[1, true]]);
  assert.equal(existsSync(marker), false);
  assert.deepEqual(readdirSync(profiles).filter((name) => name.startsWith('beeson-chrome-')), []);
  if (process.platform === 'win32') return;
  for (const end = Date.now() + 5000; processes().length; await new Promise((done) => setTimeout(done, 100))) assert.ok(Date.now() < end, processes().join('\n'));
});

function graphicsMemory(profiles) {
  const [pid] = processesOf(profiles)
    .find((line) => line.includes('--type=gpu-process'))
    .trim()
    .split(' ');
  const [, size, unit] = /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(execFileSync('/usr/bin/footprint', ['-p', pid], { encoding: 'utf8' }));
  return size * { KB: 1 / 1024, MB: 1, GB: 1024 }[unit];
}

test('the graphics memory of an export does not grow while a surface is recorded', { ...LIMIT, skip: process.platform !== 'darwin' || !!process.env.CI }, async (t) => {
  const profiles = mkdtempSync(join(dir, 'profiles-'));
  setEnvironment(t, { TMPDIR: profiles });
  const browser = await launchApp({});
  t.after(() => browser.close());
  const page = await browser.newPage({ scale: 2, motion: true });
  await printView(page, deckUrl(join(TALK, 'index.html'), 'print-pdf&still&pdfPageHeightOffset=0&theme=dark'));
  const sizes = [graphicsMemory(profiles)];
  const evaluate = page.evaluate;
  page.evaluate = async (expression) => {
    const result = await evaluate(expression);
    if (!expression.startsWith('__animate.turn(')) return result;
    if (sizes.push(graphicsMemory(profiles)) > RECORDED_PARTS) throw new Error('enough');
    return result;
  };
  await assert.rejects(recordAnimation(page, 0, null, { scale: 2, fps: 60 }), /enough/);
  assert.ok(Math.max(...sizes) - sizes[0] < GROWTH_MB, sizes.map(Math.round).join(' '));
});

test('an export onto a full disk fails, and leaves no file on it', { ...LIMIT, skip: process.platform !== 'darwin' }, async (t) => {
  const [image, disk, from] = [join(dir, 'disk.dmg'), join(dir, 'disk'), join(dir, 'export.pdf')];
  mkdirSync(disk);
  execFileSync('/usr/bin/hdiutil', ['create', '-quiet', '-size', '4m', '-fs', 'HFS+', '-volname', 'tycho-test', image]);
  execFileSync('/usr/bin/hdiutil', ['attach', '-quiet', '-nobrowse', '-mountpoint', disk, image]);
  t.after(() => execFileSync('/usr/bin/hdiutil', ['detach', '-quiet', '-force', disk]));
  const shown = () => readdirSync(disk).filter((name) => !name.startsWith('.fseventsd') && !name.startsWith('.Trashes'));
  writeFileSync(from, Buffer.alloc(1024 * 1024, 1));
  await deliver(from, join(disk, 'small.pdf'));
  assert.deepEqual(shown(), ['small.pdf']);
  writeFileSync(from, Buffer.alloc(8 * 1024 * 1024, 1));
  await assert.rejects(deliver(from, join(disk, 'large.pdf')), { code: 'ENOSPC' });
  assert.deepEqual(shown(), ['small.pdf']);
  assert.equal(readFileSync(join(disk, 'small.pdf')).length, 1024 * 1024);
});
