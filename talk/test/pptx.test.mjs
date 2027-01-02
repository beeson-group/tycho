import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { deckUrl, launch, printView, showStep } from '../scripts/chrome.mjs';
import { pptx, stepsOf, zip } from '../scripts/pptx.mjs';
import { stream as mp4Stream } from './helpers/mp4.mjs';
import { unzip } from './helpers/pptx.mjs';
import { SMALL, sizeArgs } from './helpers/small.mjs';

const EMU_PER_PX = 6350;
const { scale, fps } = SMALL;
const sized = (px, by = scale) => 2 * Math.round((px * by) / 2);

const text = (parts, name) => parts.get(name).toString('utf8');

function relationships(parts, name) {
  const rels = `${dirname(name)}/_rels/${posix.basename(name)}.rels`;
  if (!parts.has(rels)) return new Map();
  return new Map([...text(parts, rels).matchAll(/<Relationship Id="([^"]+)" Type="[^"]+" Target="([^"]+)"/g)]
    .map(([, id, target]) => [id, posix.normalize(`${dirname(name)}/${target}`)]));
}

function assertBalanced(xml, name) {
  const open = [];
  for (const [, close, tag, empty] of xml.replace(/<\?.*?\?>/g, '').matchAll(/<(\/?)([\w:]+)(?:\s[^<>]*?)?(\/?)>/g)) {
    if (close) assert.equal(open.pop(), tag, `${name}: ${tag} is closed out of order`);
    else if (!empty) open.push(tag);
  }
  assert.deepEqual(open, [], `${name}: elements are left open`);
}

function assertPackage(parts) {
  const types = text(parts, '[Content_Types].xml');
  for (const [name, data] of parts) {
    if (/\.(xml|rels)$/.test(name)) assertBalanced(data.toString('utf8'), name);
    if (name === '[Content_Types].xml') continue;
    const extension = name.split('.').pop();
    assert.ok(types.includes(`PartName="/${name}"`) || types.includes(`Extension="${extension}"`), `${name} has a content type`);
    if (name.endsWith('.rels') || !name.endsWith('.xml')) continue;
    const rels = relationships(parts, name);
    for (const target of rels.values()) assert.ok(parts.has(target), `${name}: ${target} exists`);
    for (const [, id] of text(parts, name).matchAll(/r:(?:id|embed|link)="([^"]+)"/g)) {
      assert.ok(rels.has(id), `${name}: ${id} is a relationship`);
    }
  }
  for (const [, name] of types.matchAll(/PartName="\/([^"]+)"/g)) assert.ok(parts.has(name), `${name} of the content types exists`);
}

function runExport(deck, before = [], after = [], { noH264 = false, reduced = false, size = SMALL } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'beeson-pptx-'));
  try {
    const output = join(folder, 'deck.pptx');
    const preload = [...(noH264 ? ['--import', './test/helpers/no-h264.mjs'] : []), ...(reduced ? ['--import', './test/helpers/reduced-motion.mjs'] : [])];
    const run = spawnSync(process.execPath, [...preload, 'scripts/export-pptx.mjs', ...(size ? sizeArgs(size) : []), ...before, deck, output, ...after], { encoding: 'utf8' });
    return { run, parts: run.status === 0 ? unzip(readFileSync(output)) : null };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function exportDeck(deck, before, after, options) {
  const { run, parts } = runExport(deck, before, after, options);
  assert.equal(run.status, 0, run.stderr);
  return parts;
}

const slideCount = (parts) => [...parts.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length;
const box = (px) => `<a:off x="${px.x * EMU_PER_PX}" y="${px.y * EMU_PER_PX}"/><a:ext cx="${px.width * EMU_PER_PX}" cy="${px.height * EMU_PER_PX}"/>`;

test('a zip is read back with its names and contents', () => {
  const parts = unzip(zip([['a.xml', '<a>é</a>'], ['b/c.png', Buffer.from([1, 2, 3])]]));
  assert.equal(text(parts, 'a.xml'), '<a>é</a>');
  assert.deepEqual([...parts.get('b/c.png')], [1, 2, 3]);
});

test('a step has the named texts, numbers, and videos of the page only, and a video is embedded from its bytes', () => {
  const box = { x: 1, y: 2, width: 3, height: 4 };
  const video = { sources: ['a.mp4'], ...box, duration: 5, loop: true, muted: false };
  const step = { top: 0, continues: false, name: 'A', notes: ['One'], videos: [video, { scene: 6, ...box }] };
  assert.deepEqual(stepsOf([step]), [step]);
  const more = { ...step, images: 'b', recording: { data: 'b' }, tops: ['b'], videos: step.videos.map((v) => ({ ...v, data: 'b', path: 'b', poster: 'b', animation: 'b', after: true })) };
  assert.deepEqual(stepsOf([more]), [step]);
  const other = stepsOf([{ top: '1', continues: 1, name: 2, notes: [3], videos: [{ sources: [4], x: '5', y: null, width: {}, height: [], duration: null, loop: 'c', muted: 0 }] }]);
  assert.deepEqual(other, [{ top: NaN, continues: true, name: '2', notes: ['3'], videos: [{ sources: ['4'], x: NaN, y: NaN, width: NaN, height: NaN, duration: NaN, loop: true, muted: false }] }]);
  const slide = { name: 'A', images: [Buffer.from([1])], notes: [], videos: [{ ...video, data: 'videos/clip-dark.mp4', poster: Buffer.from([2]) }] };
  assert.throws(() => pptx([slide]), /a video is embedded from its bytes/);
});

const recorded = ({ tops = 3, loop = true } = {}) => ({
  name: 'Recorded',
  notes: [],
  images: [Buffer.from([1])],
  recording: { data: Buffer.from([2]), poster: Buffer.from([3]), duration: 5000, loop },
  tops: Array.from({ length: tops }, (_, n) => Buffer.from([10 + n])),
  videos: [{ data: Buffer.from([4]), poster: Buffer.from([5]), x: 10, y: 20, width: 30, height: 40, duration: 2000, loop: false, muted: false }],
});

const pictures = (slide) => [...slide.matchAll(/<p:pic><p:nvPicPr><p:cNvPr id="(\d+)" name="([^"]+)"/g)].map((m) => m.slice(1));

function targets(parts, name, shape) {
  const picture = text(parts, name).match(new RegExp(`<p:cNvPr id="${shape}" [^]*?</p:pic>`))[0];
  const rels = relationships(parts, name);
  return [...picture.matchAll(/r:(?:embed|link)="([^"]+)"/g)].map((m) => rels.get(m[1]));
}

test('a click shows the next picture of the words and hides the one before', () => {
  const slide = text(unzip(pptx([recorded()])), 'ppt/slides/slide1.xml');
  const sequence = slide.slice(0, slide.indexOf('<p:prevCondLst>'));
  const clicks = sequence.split('<p:cond delay="indefinite"/></p:stCondLst>').slice(1);
  assert.equal(clicks.length, 2);
  assert.equal(slide.match(/nodeType="clickEffect"/g).length, 2);
  const swaps = clicks.map((click) => [
    ...click.matchAll(/presetClass="(entr|exit)"[^>]*nodeType="(\w+)"[^]*?<p:spTgt spid="(\d+)"[^]*?<p:strVal val="(\w+)"/g),
  ].map((m) => m.slice(1)));
  assert.deepEqual(swaps, [
    [['entr', 'clickEffect', '5', 'visible'], ['exit', 'withEffect', '4', 'hidden']],
    [['entr', 'clickEffect', '6', 'visible'], ['exit', 'withEffect', '5', 'hidden']],
  ]);
  const ids = [...slide.matchAll(/<p:cTn id="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(ids, ids.map((_, n) => n + 1));
});

test('every XML part of a file with a recording is well formed, as read by xmllint', (t) => {
  if (spawnSync('xmllint', ['--version']).error) {
    t.skip('xmllint is not installed');
    return;
  }
  const parts = unzip(pptx([recorded(), { ...recorded({ tops: 1 }), notes: ['A <note> & more'] }]));
  const folder = mkdtempSync(join(tmpdir(), 'beeson-pptx-'));
  try {
    const files = [...parts].filter(([name]) => /\.(xml|rels)$/.test(name)).map(([name, data], n) => {
      const file = join(folder, `${n}-${posix.basename(name)}`);
      writeFileSync(file, data);
      return file;
    });
    const run = spawnSync('xmllint', ['--noout', ...files], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('videos are placed on their steps of a deck, in the box of their picture', () => {
  const parts = exportDeck('test/pages/video-placed.html');
  assertPackage(parts);
  assert.equal(slideCount(parts), 4);
  const slides = [1, 2, 3, 4].map((n) => text(parts, `ppt/slides/slide${n}.xml`));
  assert.deepEqual(slides.map((slide) => slide.match(/<a:videoFile /g)?.length ?? 0), [1, 0, 0, 1]);
  assert.ok(slides[0].includes(box({ x: 1327.5, y: 200, width: 472.5, height: 630 })));
  assert.ok(slides[0].includes('repeatCount="indefinite"') && slides[0].includes('mute="1"'));
  assert.ok(!slides[3].includes('repeatCount') && !slides[3].includes('mute="1"'));
  assert.equal([...parts.keys()].filter((name) => name.endsWith('.mp4')).length, 1);
  const notes = text(parts, 'ppt/notesSlides/notesSlide1.xml');
  assert.ok(notes.includes('<a:t>The first paragraph &lt;of the notes&gt;.</a:t>'), notes);
  assert.ok(notes.includes('<a:t>The second paragraph.</a:t>'), notes);
  assert.ok(!parts.has('ppt/notesSlides/notesSlide2.xml'));
});

async function differences(a, b) {
  const pixels = async ({ png, mp4, time, fps, crop }) => {
    let source, over = [];
    if (png) {
      [source, ...over] = await Promise.all([png].flat().map(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        return image;
      }));
    } else {
      const video = document.createElement('video');
      video.muted = true;
      video.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(mp4), (c) => c.charCodeAt(0))], { type: 'video/mp4' }));
      await new Promise((done, fail) => {
        video.onloadeddata = done;
        video.onerror = () => fail(new Error(`the MP4 is not decoded: ${video.error?.message}`));
      });
      video.currentTime = time;
      const frame = () => {
        try {
          return new VideoFrame(video);
        } catch (error) {
          if (error.name !== 'InvalidStateError') throw error;
          return null;
        }
      };
      const wanted = (f) => f && f.timestamp / 1e6 <= time && time < f.timestamp / 1e6 + 1 / fps;
      while (!wanted((source = frame()))) {
        source?.close();
        await new Promise(requestAnimationFrame);
      }
    }
    const { x = 0, y = 0, width = source.displayWidth ?? source.naturalWidth, height = source.displayHeight ?? source.naturalHeight } = crop ?? {};
    const g = new OffscreenCanvas(width, height).getContext('2d');
    for (const image of [source, ...over]) g.drawImage(image, x, y, width, height, 0, 0, width, height);
    source.close?.();
    return g.getImageData(0, 0, width, height);
  };
  const [p, q] = await Promise.all([pixels(a), pixels(b)]);
  if (p.width !== q.width || p.height !== q.height) return { size: [p.width, p.height, q.width, q.height] };
  const n = p.width * p.height;
  let max = 0, few = 0, over = 0, sum = 0, squares = 0;
  for (let i = 0; i < n; i++) {
    let most = 0;
    for (let c = 0; c < 3; c++) {
      const e = Math.abs(p.data[4 * i + c] - q.data[4 * i + c]);
      most = Math.max(most, e);
      sum += e;
      squares += e * e;
    }
    max = Math.max(max, most);
    if (most > 8) few++;
    if (most > 32) over++;
  }
  return { size: [p.width, p.height], max, few: few / n, over: over / n, mean: sum / (3 * n), psnr: 10 * Math.log10((255 * 255 * 3 * n) / Math.max(squares, 1)) };
}

const compare = (page, a, b) => page.evaluate(`(${differences})(${JSON.stringify(a)}, ${JSON.stringify(b)})`);

async function printedSteps(page, deck) {
  await printView(page, deckUrl(deck, 'print-pdf&still&pdfPageHeightOffset=0'));
  const boxes = await page.evaluate(`[...document.querySelectorAll('.pdf-page')]
    .map((step) => ({ y: window.scrollY + step.getBoundingClientRect().top, height: step.getBoundingClientRect().height }))`);
  const shots = [];
  for (const { y } of boxes) {
    await showStep(page, y);
    shots.push(await page.screenshot({ x: 0, y, width: 1920, height: 1080, scale: 1 }));
  }
  return { heights: boxes.map((b) => b.height), shots };
}

const stepOf = (parts, n) => parts.get(relationships(parts, `ppt/slides/slide${n}.xml`).get(
  text(parts, `ppt/slides/slide${n}.xml`).match(/<a:blip r:embed="([^"]+)"/)[1]));

test('the picture of each step is its page of the print view, the last page too', { timeout: 300000 }, async (t) => {
  const parts = exportDeck('test/pages/print-rows.html');
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ scale });
  const { heights, shots } = await printedSteps(page, 'test/pages/print-rows.html');
  assert.deepEqual(heights, shots.map(() => 1080));
  assert.equal(slideCount(parts), shots.length);
  const off = [];
  for (const [n, shot] of shots.entries()) {
    const seen = await compare(page, { png: stepOf(parts, n + 1).toString('base64') }, { png: shot.toString('base64') });
    t.diagnostic(`step ${n + 1}: ${JSON.stringify(seen)}`);
    if (!(seen.over < 1e-5 && seen.mean < 0.01)) off.push({ step: n + 1, ...seen });
  }
  assert.deepEqual(off, []);
});

const pngSize = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];

function placeOf(slide, shape) {
  const [, x, y, cx, cy] = slide.match(new RegExp(`<p:cNvPr id="${shape}" [^]*?<a:off x="(\\d+)" y="(\\d+)"/><a:ext cx="(\\d+)" cy="(\\d+)"/>`));
  const [left, top, width, height] = [x, y, cx, cy].map((emu) => Number(emu) / EMU_PER_PX);
  return { x: left, y: top, width, height };
}

function videosOf(parts, n) {
  const name = `ppt/slides/slide${n}.xml`;
  const slide = text(parts, name);
  return pictures(slide).filter(([, label]) => label.startsWith('Video')).map(([shape]) => {
    const [link, embed, poster] = targets(parts, name, shape);
    assert.equal(link, embed);
    return { ...placeOf(slide, shape), recording: link, poster };
  });
}

const SCENE = { ...SMALL, scale: 1 };
let sceneParts;
const sceneDeck = () => (sceneParts ??= exportDeck('test/pages/scene-record.html', [], [], { size: SCENE }));

test('a tycho scene is recorded into a video in the box of its viewer, at the scale and the frames per second of the export, and with one key frame', () => {
  const parts = sceneDeck();
  assertPackage(parts);
  assert.equal(slideCount(parts), 3);
  const slide = text(parts, 'ppt/slides/slide1.xml');
  assert.deepEqual(pictures(slide).map(([, name]) => name.split(' ')[0]), ['Step', 'Step', 'Video']);
  const [video] = videosOf(parts, 1);
  assert.deepEqual({ ...video, recording: undefined, poster: undefined }, { x: 1200, y: 120, width: 600, height: 800, recording: undefined, poster: undefined });
  assert.deepEqual(mp4Stream(parts.get(video.recording)), { width: 600, height: 800, fps, frames: fps, duration: 1, keys: [1] });
  assert.deepEqual(pngSize(parts.get(video.poster)), [600, 800]);
  assert.match(slide, /<p:cMediaNode vol="80000" mute="1"><p:cTn id="\d+" repeatCount="indefinite"/);
  assert.equal(slide.match(/nodeType="clickEffect"/g).length, 1);
  assert.equal([...parts.keys()].filter((name) => name.endsWith('.mp4')).length, 3);
});

let animationsRun;
const animationsDeck = () => {
  animationsRun ??= runExport('test/pages/animations-record.html', [], [], { reduced: true });
  assert.equal(animationsRun.run.status, 0, animationsRun.run.stderr);
  return animationsRun;
};

function playedOf(parts, n) {
  const slide = text(parts, `ppt/slides/slide${n}.xml`);
  const shapes = pictures(slide).filter(([, label]) => label.startsWith('Video')).map(([shape]) => shape);
  return videosOf(parts, n).map((video, k) => {
    const node = [...slide.matchAll(/<p:cMediaNode [^>]*><p:cTn id="\d+"([^>]*)>[^]*?<p:spTgt spid="(\d+)"/g)].find((m) => m[2] === shapes[k]);
    return { ...video, shape: shapes[k], stream: mp4Stream(parts.get(video.recording)), looped: node[1].includes('repeatCount="indefinite"') };
  });
}

test('a plot is recorded at each step as a loop of its pass and its pause, at the scale of the export', { timeout: 300000 }, () => {
  const { parts } = animationsDeck();
  const [one] = playedOf(parts, 3);
  const [two] = playedOf(parts, 4);
  assert.deepEqual([kinds(parts, 3), kinds(parts, 4)], [['Step', 'Video'], ['Step', 'Video']]);
  assert.notEqual(one.recording, two.recording);
  for (const video of [one, two]) {
    const size = [sized(video.width), sized(video.height)];
    assert.deepEqual({ ...video.stream, duration: undefined }, { width: size[0], height: size[1], fps, frames: 1.5 * fps, duration: undefined, keys: [1] });
    assert.equal(video.looped, true);
    assert.deepEqual(pngSize(parts.get(video.poster)), size);
  }
});

test('with --still, the surfaces and the plots are the pictures of their steps, and the export needs no H.264 encoder', { timeout: 300000 }, () => {
  const parts = exportDeck('test/pages/animations-record.html', ['--still'], [], { noH264: true });
  assertPackage(parts);
  assert.equal(slideCount(parts), 7);
  for (let n = 1; n <= 7; n++) assert.deepEqual(kinds(parts, n), ['Step']);
  assert.ok(![...parts.keys()].some((name) => name.endsWith('.mp4')));
  const { run } = runExport('test/pages/animations-record.html', [], [], { noH264: true });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /H\.264/);
  assert.match(run.stderr, /--still to keep the surfaces and the plots as stills/);
});

let recordRun, recordStill;

const kinds = (parts, n) => pictures(text(parts, `ppt/slides/slide${n}.xml`)).map(([, name]) => name.split(' ')[0]);

async function cornerLuma(page, png) {
  return page.evaluate(`(async () => {
    const img = new Image();
    img.src = 'data:image/png;base64,${png.toString('base64')}';
    await img.decode();
    const g = new OffscreenCanvas(16, 16).getContext('2d');
    g.drawImage(img, 0, 0, 16, 16, 0, 0, 16, 16);
    const d = g.getImageData(4, 4, 1, 1).data;
    return (d[0] + d[1] + d[2]) / 3;
  })()`);
}

function pdfFills(pdf) {
  const text = pdf.toString('latin1');
  const fills = [];
  for (const m of text.matchAll(/\/Length (\d+)[^]*?stream\r?\n/g)) {
    const start = m.index + m[0].length;
    try {
      const dec = inflateSync(pdf.subarray(start, start + Number(m[1]))).toString('latin1');
      for (const fill of dec.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) rg/g)) fills.push([Number(fill[1]), Number(fill[2]), Number(fill[3])]);
    } catch {}
  }
  return fills;
}

test('export-pptx and export-pdf honor --mode light, --mode dark, and the data-theme of the deck', { timeout: 300000 }, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'beeson-mode-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const lightDeck = join(folder, 'light.html');
  writeFileSync(lightDeck, readFileSync('test/pages/record-none.html', 'utf8')
    .replace('data-theme="dark"', 'data-theme="light"')
    .replaceAll('../../theme/', 'theme/'));
  symlinkSync(resolve('theme'), join(folder, 'theme'), 'junction');
  cpSync('brand/logo.png', join(folder, 'brand', 'logo.png'));

  const darkPptx = exportDeck('test/pages/record-none.html', ['--still', '--mode', 'dark']);
  const lightPptx = exportDeck('test/pages/record-none.html', ['--still', '--mode', 'light']);
  const defaultLightPptx = exportDeck(lightDeck, ['--still']);
  assertPackage(darkPptx);
  assertPackage(lightPptx);
  assertPackage(defaultLightPptx);

  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  assert.ok((await cornerLuma(page, stepOf(darkPptx, 1))) < 30, 'dark PPTX background is dark');
  assert.ok((await cornerLuma(page, stepOf(lightPptx, 1))) > 230, 'light PPTX background is light');
  assert.ok((await cornerLuma(page, stepOf(defaultLightPptx, 1))) > 230, 'default PPTX matches light data-theme');

  for (const [label, args, bright] of [
    ['dark', ['--mode', 'dark', 'test/pages/record-none.html'], false],
    ['light', ['--mode', 'light', 'test/pages/record-none.html'], true],
    ['default-light', [lightDeck], true],
  ]) {
    const out = join(folder, `${label}.pdf`);
    const run = spawnSync(process.execPath, ['scripts/export-pdf.mjs', ...args, out], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const [r, g, b] = pdfFills(readFileSync(out))[0] ?? [-1, -1, -1];
    const lightBg = r > 0.9 && g > 0.9 && b > 0.9;
    const darkBg = r >= 0 && r < 0.1 && g >= 0 && g < 0.1 && b >= 0 && b < 0.1;
    assert.equal(lightBg, bright, `${label}: expected light background=${bright}, got ${JSON.stringify([r, g, b])}`);
    assert.equal(darkBg, !bright, `${label}: expected dark background=${!bright}, got ${JSON.stringify([r, g, b])}`);
  }
});

