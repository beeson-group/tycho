import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { deckUrl, launch, printView, showStep } from '../scripts/chrome.mjs';
import { serveTalk, talkOf } from '../scripts/folder.mjs';
import { sendFile, serve } from '../scripts/webdriver.mjs';
import { decodePng } from './helpers/png.mjs';

function pageImages(pdf) {
  const text = pdf.toString('latin1');
  const objects = new Map();
  for (const m of text.matchAll(/(\d+) 0 obj\b(.*?)(stream\r?\n|endobj)/gs)) {
    objects.set(m[1], { dictionary: m[2], start: m.index + m[0].length });
  }
  const image = (id) => {
    const { dictionary, start } = objects.get(id);
    if (!/\/Subtype \/Image/.test(dictionary)) return null;
    const [width, height, length] = ['Width', 'Height', 'Length'].map((key) => Number(dictionary.match(`/${key} (\\d+)`)[1]));
    const data = inflateSync(pdf.subarray(start, start + length));
    const colors = new Set();
    for (let i = 0; i + 2 < data.length; i += 3) colors.add(data.readUIntBE(i, 3));
    return { width, height, colors: colors.size };
  };
  const pages = (id) => {
    const { dictionary } = objects.get(id);
    const kids = dictionary.match(/\/Kids \[(.*?)\]/s);
    if (kids) return [...kids[1].matchAll(/(\d+) 0 R/g)].flatMap(([, kid]) => pages(kid));
    const table = dictionary.match(/\/XObject <<(.*?)>>/s)?.[1] ?? '';
    return [[...table.matchAll(/\/\w+ (\d+) 0 R/g)].map(([, object]) => image(object)).filter(Boolean)];
  };
  return pages(text.match(/\/Pages (\d+) 0 R/)[1]);
}

const PRINT = 300000;

test('a video without a poster is printed with its frame on every step', { timeout: PRINT }, async (t) => {
  const server = await serve('.', { delay: (path) => (path.endsWith('.mp4') ? 1500 : 0) });
  const browser = await launch({ offline: false });
  t.after(async () => {
    await browser.close();
    server.close();
  });
  const page = await browser.newPage();
  await printView(page, `${server.origin}/test/pages/video-steps.html?print-pdf&still`);

  const [width, height] = await page.evaluate(`[document.querySelector('video').videoWidth, document.querySelector('video').videoHeight]`);
  const frames = pageImages(await page.pdf()).map((images) => images.filter((i) => i.width === width && i.height === height).length);

  assert.deepEqual(frames, [1, 1, 1, 1]);
});

test('the videos of the print view are loaded again one after the other', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await printView(page, deckUrl('test/pages/video-steps.html', 'print-pdf&still'));

  assert.equal(await page.evaluate(`document.querySelectorAll('video').length`), 4);
  assert.equal(await page.evaluate(`window.loadedAtOnce`), 1);
});

async function printedVideos(t) {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await printView(page, deckUrl('test/pages/video-steps.html', 'print-pdf&still&pdfPageHeightOffset=0'));
  const tops = await page.evaluate(`[...document.querySelectorAll('.pdf-page')].map((step) => window.scrollY + step.getBoundingClientRect().top)`);
  return { page, tops };
}

test('a step is displayed after a frame without it, since Chrome can leave the parts of an old layer out of a picture', { timeout: PRINT }, async (t) => {
  const { page, tops } = await printedVideos(t);
  for (const n of [0, 2]) {
    await page.evaluate(`(() => {
      const title = document.querySelectorAll('.pdf-page')[${n}].querySelector('h2');
      const frames = window.frames${n} = [];
      requestAnimationFrame(function look() {
        frames.push({ top: window.scrollY, shown: title.checkVisibility() });
        requestAnimationFrame(look);
      });
    })()`);
    await showStep(page, tops[n]);
    await page.waitFor(`window.frames${n}.at(-1).shown`);
    const frames = await page.evaluate(`window.frames${n}`);
    assert.ok(frames.some(({ top, shown }) => top === tops[n] && !shown), `step ${n} was displayed in each frame: ${JSON.stringify(frames)}`);
    assert.equal(frames.at(-1).top, tops[n]);
  }
});

test('a step that is displayed again keeps its video, its canvases, its scroll position, and its animations', { timeout: PRINT }, async (t) => {
  const { page, tops } = await printedVideos(t);
  await page.evaluate(`(async () => {
    const step = document.querySelectorAll('.pdf-page')[1];
    step.insertAdjacentHTML('beforeend', \`<div style="position: absolute; left: 0; top: 0">
      <style>@keyframes turn { to { opacity: 0.999 } } .turning { animation: turn 1000s linear; transition: all 1s }</style>
      <canvas width="64" height="64"></canvas><canvas width="64" height="64"></canvas>
      <div class="scrolls" style="width: 99px; height: 50px; overflow: auto"><div style="height: 999px"></div></div>
      <p class="turning">Turning</p></div>\`);
    const [flat, deep] = step.querySelectorAll('canvas');
    const g = flat.getContext('2d');
    g.fillStyle = 'rgb(200, 100, 50)';
    g.fillRect(8, 8, 32, 32);
    const gl = deep.getContext('webgl');
    gl.clearColor(0, 0.5, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    step.querySelector('.scrolls').scrollTop = 123;
    window.transitions = 0;
    document.addEventListener('transitionrun', () => window.transitions++);
    window.turning = step.querySelector('.turning').getAnimations()[0];
    await turning.ready;
    const video = step.querySelector('video');
    const sought = new Promise((done) => video.addEventListener('seeked', done, { once: true }));
    video.currentTime = 0.5;
    await sought;
    window.scrollTo(0, ${tops[1]});
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  })()`);
  const state = () => page.evaluate(`(() => {
    const step = document.querySelectorAll('.pdf-page')[1];
    const video = step.querySelector('video');
    return {
      time: video.currentTime,
      paused: video.paused,
      canvas: step.querySelector('canvas').toDataURL(),
      scrolled: step.querySelector('.scrolls').scrollTop,
      began: window.turning.startTime,
      same: step.querySelector('.turning').getAnimations()[0] === window.turning,
      transitions: window.transitions,
      tops: [...document.querySelectorAll('.pdf-page')].map((other) => window.scrollY + other.getBoundingClientRect().top),
    };
  })()`);
  const before = await state();
  const picture = decodePng(await page.screenshot());

  await showStep(page, tops[1]);

  assert.deepEqual(await state(), before);
  assert.deepEqual([before.time, before.scrolled, before.same, before.transitions, before.tops], [0.5, 123, true, 0, tops]);
  const again = decodePng(await page.screenshot());
  let most = 0;
  for (let i = 0; i < picture.px.length; i++) most = Math.max(most, Math.abs(picture.px[i] - again.px[i]));
  assert.ok(most <= 2, `a channel of a pixel of the step differs by ${most}`);
});

test('a page that gets no frame gives an error within the limit', { timeout: PRINT }, async (t) => {
  const { page, tops } = await printedVideos(t);
  await page.evaluate('void (window.requestAnimationFrame = () => 0)');

  await assert.rejects(showStep(page, tops[1], 300), /no frame of the page was displayed within 0\.3 s/);

  assert.equal(await page.evaluate(`document.querySelectorAll('.pdf-page')[1].querySelector('h2').checkVisibility()`), true);
});

test('a tycho viewer is printed with its scene', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await printView(page, deckUrl('test-deck-3d.html', 'print-pdf&still'));
  const step = await page.evaluate(`[...document.querySelectorAll('.pdf-page')]
    .findIndex((p) => p.querySelector('h2')?.textContent === 'Embedding TyCHO scenes')`);

  const images = pageImages(await page.pdf())[step];

  const scene = images.reduce((a, b) => (a.width * a.height > b.width * b.height ? a : b));
  assert.ok(scene.colors > 100, `the largest image of the page has ${scene.colors} colors, and it is ${scene.width} by ${scene.height}`);
});

test('a tycho viewer is printed with its scene on every step of its slide', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await printView(page, deckUrl('test/pages/viewer-steps.html', 'print-pdf&still'));

  const stills = await page.evaluate(`[...document.querySelectorAll('.pdf-page')].map((p) => {
    const image = p.querySelector('img[alt="A still of a tycho scene"]');
    if (!image) return null;
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]) painted++;
    return { width: image.naturalWidth, height: image.naturalHeight, painted };
  })`);

  assert.equal(stills.length, 19);
  const empty = stills.map((still, i) => [i + 1, still]).filter(([, still]) => !still || still.painted < still.width * still.height);
  assert.deepEqual(empty, []);
  assert.equal(new Set(stills.map((still) => `${still.width}x${still.height}`)).size, 1, 'the still has one size on every step');
});

test('a slide with a picture past its bottom is printed on one page', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await printView(page, deckUrl('test/pages/print-past-bottom.html', 'print-pdf&still'));

  const pages = pageImages(await page.pdf()).length;

  assert.equal(pages, 3, `the PDF of three slides has ${pages} pages`);
  const foot = await page.evaluate(`(() => {
    const last = document.querySelectorAll('.pdf-page')[2];
    const p = last.getBoundingClientRect();
    const f = last.querySelector('.foot').getBoundingClientRect();
    return { inside: f.top >= p.top && f.bottom <= p.bottom, height: f.height };
  })()`);
  assert.ok(foot.height > 0 && foot.inside, 'the footnote of the last slide is cut');
});

test('a page of the print view is numbered as its slide is in the deck', { timeout: PRINT }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const deck = 'test/pages/print-numbers.html';
  await page.goto(deckUrl(deck, 'still'));
  await page.waitFor(`!!window.Reveal?.isReady()`);
  const shown = await page.evaluate(`Object.fromEntries([...document.querySelectorAll('.reveal .slides > section')].map((slide) => {
      window.Reveal.slide(window.Reveal.getIndices(slide).h);
      return [slide.querySelector('h1, h2').textContent, document.querySelector('.slide-number').textContent.replace(/\\s+/g, '')];
    }))`);
  await printView(page, deckUrl(deck, 'print-pdf&still'));

  const printed = await page.evaluate(`[...document.querySelectorAll('.pdf-page')].map((p) =>
    [p.querySelector('h1, h2').textContent, p.querySelector('.slide-number-pdf')?.textContent.replace(/\\s+/g, '') ?? ''])`);

  assert.deepEqual(printed, [
    ['Title', ''],
    ['Steps', '1/2'], ['Steps', '1/2'], ['Steps', '1/2'], ['Steps', '1/2'],
    ['Section', ''],
    ['Plain', '2/2'],
    ['Closing', ''],
    ['Appendix one', 'A1'],
    ['Appendix two', 'A2'],
  ]);
  assert.deepEqual(printed.map(([heading, number]) => [heading, shown[heading]]), printed);
});

test('the check fails on a video without a poster', () => {
  const out = mkdtempSync(join(tmpdir(), 'beeson-poster-'));
  try {
    const run = spawnSync(process.execPath, ['scripts/check.mjs', '--deck', 'test/pages/video-steps.html', '--out', out], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /video without a poster: \.\.\/\.\.\/videos\/clip-dark\.mp4/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('the check reads the heads of a backdrop that is a step', { timeout: 120000 }, () => {
  const out = mkdtempSync(join(tmpdir(), 'beeson-heads-'));
  try {
    const run = spawnSync(process.execPath, ['scripts/check.mjs', '--deck', 'test/pages/title-step.html', '--out', out], { encoding: 'utf8' });
    assert.doesNotMatch(run.stdout + run.stderr, /heads are not painted/);
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

for (const [page, lost] of [['once', false], ['never', true]]) test(`the check opens a slide again when its first open has no WebGL, and reports a viewer that has no WebGL at the second open either: ${page}`, { timeout: 180000 }, () => {
  const out = mkdtempSync(join(tmpdir(), 'beeson-webgl-'));
  try {
    const run = spawnSync(process.execPath, ['scripts/check.mjs', '--deck', `test/pages/viewer-webgl-${page}.html`, '--themes', 'dark', '--out', out], { encoding: 'utf8' });
    if (lost) {
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /dark-01\.png \(#\/0\/0\): WebGL is not available/);
    } else assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

function talkFolder(t, sections, files) {
  const root = mkdtempSync(join(tmpdir(), 'beeson-talk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const talk = join(root, 'Vortrag über Bahnen');
  for (const dir of ['../shared', 'brand', 'figures/alte Bilder', '.kept']) mkdirSync(join(talk, dir), { recursive: true });
  symlinkSync(resolve('theme'), join(talk, 'theme'), 'junction');
  symlinkSync(join(root, 'shared'), join(talk, 'linked'), 'junction');
  for (const [to, from] of Object.entries(files)) {
    if (from.startsWith('<')) writeFileSync(join(talk, to), from);
    else copyFileSync(from, join(talk, to));
  }
  const deck = join(talk, 'index.html');
  writeFileSync(deck, readFileSync('test/pages/video-steps.html', 'utf8').replaceAll('../../theme/', 'theme/').replace(/<section>[\s\S]*<\/section>/, () => sections));
  const run = (script, ...options) => {
    const output = join(root, script);
    const { status, stdout, stderr } = spawnSync(process.execPath, [`scripts/${script}.mjs`, ...options, deck, output], { encoding: 'utf8' });
    return { status, stdout, stderr, file: existsSync(output) ? readFileSync(output) : null };
  };
  return { root, talk, deck, run };
}

const imageSizes = (pdf) => new Set(pageImages(pdf).flat().map(({ width, height }) => `${width}x${height}`));

test('a talk in a folder with spaces and umlauts is exported with its images, frames, videos, fonts, and links', { timeout: PRINT }, (t) => {
  const { talk, run } = talkFolder(t, `
    <section><h2>Größe</h2><style>@font-face { font-family: Eigen; src: url("figures/Schrift ä.woff2"); }</style><p style="font-family: Eigen">Eigene Schrift</p>
      <p><a href="figures/seite.html#x">Datei</a> <a href="https://example.org/a">Netz</a></p><img src="figures/alte Bilder/Größe %231.png" alt=""></section>
    <section><h2>Rahmen</h2><iframe src="figures/seite.html" width="600" height="300"></iframe></section>
    <section><h2>Film</h2><div class="figure-box"><video src="figures/Übersicht 1.mp4"></video></div></section>`, {
    'brand/logo.png': 'brand/logo.png',
    'figures/alte Bilder/Größe #1.png': 'figures/figure-dark.png',
    'figures/alte Bilder/inner.png': 'brand/favicon-192x192.png',
    'figures/Übersicht 1.mp4': 'videos/clip-dark.mp4',
    'figures/Schrift ä.woff2': 'theme/vendor/latin-modern/latin-modern-roman-400-italic.woff2',
    'figures/seite.html': '<!doctype html><a href="mehr (1).html">Mehr</a><img src="alte Bilder/inner.png">',
  });

  const pdf = run('export-pdf');
  const pptx = run('export-pptx', '--still');

  assert.deepEqual([pdf.status, pdf.stderr, pptx.status, pptx.stderr], [0, '', 0, '']);
  assert.match(pptx.stdout, /: 3 slides for 3 steps of .*, placed videos: 1$/m);
  const sizes = imageSizes(pdf.file);
  for (const size of ['1200x1440', '192x192', '750x1000']) assert.ok(sizes.has(size), `an image of ${size} is in the PDF`);
  const text = pdf.file.toString('latin1');
  assert.match(text, /\/FontName \/[A-Z]+\+LMRoman10-Italic/);
  const links = [...text.matchAll(/\/URI \(((?:\\.|[^\\)])*)\)/g)].map(([, link]) => link.replace(/\\(.)/g, '$1'));
  const figures = pathToFileURL(join(talk, 'figures')).href;
  assert.deepEqual(links, [`${figures}/seite.html#x`, 'https://example.org/a', `${figures}/mehr%20(1).html`]);
});

test('an export has only files of the talk folder, and each other file is reported by its name', { timeout: PRINT }, (t) => {
  const outside = ['../shared/lockup.png', 'linked/icon.png', '.kept/kept.png', '../shared/page.html'];
  const sections = `<section><h2>Files</h2><img src="figures/own.png" alt=""><img src="${outside[0]}" alt=""><img src="${outside[1]}" alt=""><img src="${outside[2]}" alt=""><iframe src="${outside[3]}"></iframe></section>`;
  const { root, talk, deck, run } = talkFolder(t, sections, {
    'brand/logo.png': 'brand/logo.png',
    'figures/own.png': 'figures/figure-dark.png',
    '../shared/lockup.png': 'brand/lockup-dark.png',
    '../shared/icon.png': 'brand/apple-touch-icon-180x180.png',
    '../shared/inner.png': 'brand/favicon-192x192.png',
    '../shared/page.html': '<!doctype html><img src="inner.png">',
    '../shared/clip.mp4': 'videos/clip-dark.mp4',
    '.kept/kept.png': 'videos/clip-dark.png',
  });

  for (const { status, stderr, file } of [run('export-pdf'), run('export-pptx', '--still')]) {
    assert.equal(status, 1);
    for (const name of outside) {
      const address = pathToFileURL(resolve(talk, name)).href;
      assert.equal(stderr.split('\n').filter((line) => line.includes('outside the talk folder or hidden') && line.endsWith(` ${address}`)).length, 1, `${name}\n${stderr}`);
    }
    if (file.subarray(0, 4).toString() === '%PDF') assert.deepEqual([...imageSizes(file)], ['1200x1440']);
  }

  writeFileSync(deck, readFileSync(deck, 'utf8').replace(/<img[\s\S]*<\/iframe>/, '<div class="figure-box"><video src="../shared/clip.mp4"></video></div>'));
  const video = run('export-pptx', '--still');
  assert.equal(video.status, 1);
  assert.ok(video.stderr.includes(`a video is outside the talk folder or hidden: ${pathToFileURL(join(root, 'shared', 'clip.mp4')).href}`), video.stderr);
});

test('a deck in a folder of a talk is exported with the files of this talk, also when theme/ is a link', { timeout: PRINT }, (t) => {
  const { root, talk } = talkFolder(t, '', { 'brand/logo.png': 'brand/logo.png', 'figures/own.png': 'figures/figure-dark.png', 'figures/own.mp4': 'videos/clip-dark.mp4' });
  const real = realpathSync.native(root);
  const named = realpathSync.native(talk);
  const place = (...names) => {
    mkdirSync(join(root, ...names), { recursive: true });
    return talkOf(join(root, ...names, 'part.html'));
  };
  const inside = relative(root, talk);
  assert.equal(place(inside), named);
  assert.equal(place(inside, 'decks', 'first'), named);
  assert.equal(place(inside, '.kept', 'decks'), join(named, '.kept', 'decks'));
  assert.equal(place('second'), join(real, 'second'));
  symlinkSync(resolve('theme'), join(root, 'theme'));
  assert.equal(place('second'), join(real, 'second'), 'a folder without an index.html is not the folder of a talk');
  rmSync(join(root, 'theme'));
  writeFileSync(join(root, 'index.html'), '');
  mkdirSync(join(root, 'theme'));
  assert.equal(place('second'), join(real, 'second'), 'a folder without the theme of tycho.talk is not the folder of a talk');

  const deck = join(talk, 'decks', 'part.html');
  const page = readFileSync('test/pages/video-steps.html', 'utf8').replaceAll('../../theme/', '../theme/');
  writeFileSync(deck, page.replace(/<section>[\s\S]*<\/section>/, () => '<section><h2>Part</h2><img src="../figures/own.png" alt=""><div class="figure-box"><video src="../figures/own.mp4"></video></div></section>'));
  for (const [script, ...options] of [['export-pdf'], ['export-pptx', '--still']]) {
    const { status, stderr } = spawnSync(process.execPath, [`scripts/${script}.mjs`, ...options, deck, join(root, script)], { encoding: 'utf8' });
    assert.deepEqual([status, stderr], [0, ''], script);
  }
  assert.ok(imageSizes(readFileSync(join(root, 'export-pdf'))).has('1200x1440'));
  assert.ok(readFileSync(join(root, 'export-pptx')).includes(readFileSync('videos/clip-dark.mp4')));
});

const square = (color) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="${color}"/></svg>`;

function pixelsOf(file, [red, green, blue]) {
  const { px, channels } = decodePng(readFileSync(file));
  let found = 0;
  for (let i = 0; i < px.length; i += channels) if (Math.abs(px[i] - red) + Math.abs(px[i + 1] - green) + Math.abs(px[i + 2] - blue) < 60) found++;
  return found;
}

test('the pictures of the check have only files of the talk folder, and a file that cannot be read from the disk is still reported', { timeout: PRINT }, (t) => {
  const { talk, deck } = talkFolder(t, `<section data-notes=""><h2>Files</h2><img src="figures/own.svg" alt=""><img src="linked/other.svg" alt=""><iframe src="figures/page.html" width="300" height="300"></iframe>
    <script>fetch('figures/orbit.json').catch(() => {});</script></section>`, {
    'brand/logo.png': 'brand/logo.png',
    'figures/own.svg': square('#0000ff'),
    '../shared/other.svg': square('#00ff00'),
    'figures/page.html': '<!doctype html><img src="../../shared/other.svg">',
    'figures/orbit.json': '<p>',
  });
  const out = join(talk, 'check');
  const { status, stdout, stderr } = spawnSync(process.execPath, ['scripts/check.mjs', '--deck', deck, '--themes', 'dark', '--out', out], { encoding: 'utf8' });

  assert.equal(status, 1);
  for (const name of ['dark-01.png', 'steps-dark-01.png']) {
    assert.ok(pixelsOf(join(out, name), [0, 0, 255]) > 1000, `${name} has the image of the talk folder`);
    assert.equal(pixelsOf(join(out, name), [0, 255, 0]), 0, `${name} has an image from outside the talk folder`);
  }
  const lines = stderr.split('\n').filter((line) => line.trim().startsWith('dark-01.png (#/0/0): '));
  const [linked, orbit] = ['linked/other.svg', 'figures/orbit.json'].map((path) => pathToFileURL(join(talk, path)).href);
  assert.ok(lines.some((line) => line.includes('outside the talk folder or hidden') && line.endsWith(` ${linked}`)), stderr);
  assert.ok(lines.some((line) => line.includes('not read in a deck that is opened from the disk') && line.endsWith(` ${orbit}`)), stderr);
  assert.doesNotMatch(stdout + stderr, /\.localhost/);
});

test('a deck that loads its theme from outside the talk folder is refused at once, with the names of the files', { timeout: PRINT }, (t) => {
  const { deck, root, run } = talkFolder(t, '<section><h2>Theme</h2></section>', {});
  const theme = pathToFileURL(resolve('theme')).href;
  writeFileSync(deck, readFileSync(deck, 'utf8').replaceAll('"theme/', `"${theme}/`));
  const start = performance.now();
  const check = spawnSync(process.execPath, ['scripts/check.mjs', '--deck', deck, '--themes', 'dark', '--out', join(root, 'check')], { encoding: 'utf8' });
  for (const { status, stderr } of [run('export-pdf'), run('export-pptx', '--still'), check]) {
    assert.equal(status, 1);
    assert.match(stderr, /reveal\.js is not loaded in the deck/);
    assert.ok(stderr.includes(`${theme}/vendor/reveal/reveal.js`), stderr);
    assert.doesNotMatch(stderr, /\.localhost/);
  }
  assert.ok(performance.now() - start < 40_000, `the three commands took ${((performance.now() - start) / 1000).toFixed(0)} s`);
});

test('a talk is served in parts of 1 MB, and only under its own address', async (t) => {
  const { talk, deck } = talkFolder(t, '', {});
  const large = Buffer.alloc(1536 * 1024, 'abc');
  writeFileSync(join(talk, 'figures', 'large.mp4'), large);
  const { proxy, url, placed } = await serveTalk(deck);
  const get = (path, headers = {}, method = 'GET') => new Promise((done, fail) => {
    const asked = request({ host: '127.0.0.1', port: new URL(proxy).port, path, headers, method, agent: false }, async (response) => {
      const parts = [];
      for await (const part of response) parts.push(part);
      done({ status: response.statusCode, type: response.headers['content-type'], range: response.headers['content-range'], body: Buffer.concat(parts) });
    }).on('error', fail);
    asked.on('connect', (response, socket) => {
      socket.destroy();
      done({ status: response.statusCode });
    }).end();
  });

  assert.deepEqual((await get(url)).body, readFileSync(deck));
  assert.equal((await get(new URL('/favicon.ico', url).href)).status, 204, 'the icon that a browser asks for by itself is not a file of the deck');
  const page = new URL('figures/page.html', url).href;
  for (const [encoding, type] of [['utf8', 'text/html; charset=utf-8'], ['latin1', 'text/html']]) {
    writeFileSync(join(talk, 'figures', 'page.html'), Buffer.from('<p>Größe</p>', encoding));
    assert.equal((await get(page)).type, type);
  }
  const read = async (mode, dest) => (await get(url, { 'Sec-Fetch-Mode': mode, 'Sec-Fetch-Dest': dest })).status;
  assert.deepEqual([await read('no-cors', 'image'), await read('cors', 'font'), await read('cors', 'empty'), await read('cors', 'script'), await read('same-origin', 'worker')], [200, 200, 403, 403, 403]);
  const file = new URL('figures/large.mp4', url).href;
  const first = await get(file, { Range: 'bytes=0-' });
  const second = await get(file, { Range: 'bytes=1048576-' });
  assert.deepEqual([first.status, first.range, second.status, second.range], [206, 'bytes 0-1048575/1572864', 206, 'bytes 1048576-1572863/1572864']);
  assert.ok(Buffer.concat([first.body, second.body]).equals(large));
  const { pathname } = new URL(url);
  for (const [path, method] of [[pathname], [`http://localhost${pathname}`], [`http://example.org${pathname}`], ['127.0.0.1:80', 'CONNECT']]) {
    const answer = await get(path, {}, method);
    assert.ok(answer.status === 403 || answer.status === 404, `${path}: ${answer.status}`);
    assert.equal(answer.body?.length ?? 0, 0);
  }
  copyFileSync('brand/logo.png', join(talk, '../shared/logo.png'));
  const direct = await serve(talk, { placed });
  t.after(() => direct.close());
  const answers = await Promise.all(['index.html', 'theme/beeson.css', 'linked/logo.png'].map((path) => fetch(`${direct.origin}/${path}`)));
  assert.deepEqual(answers.map(({ status }) => status), [200, 200, 404]);
  await assert.rejects(serveTalk(join(talk, 'gone.html')), /gone\.html is not found/);
});

test('a file is not sent for a request that was dropped, and both servers go on', { timeout: 60000 }, async (t) => {
  const started = await new Promise((done) => {
    const server = createServer(async (asked, response) => {
      response.destroy();
      await sendFile(asked, response, 'videos/clip-dark.mp4');
      done(response.headersSent);
    }).listen(0, '127.0.0.1', () => request({ host: '127.0.0.1', port: server.address().port }).on('error', () => {}).end());
    t.after(() => server.close());
  });
  assert.equal(started, false);

  const { proxy, url } = await serveTalk('index.html');
  const direct = await serve('.');
  t.after(() => direct.close());
  for (const [address, path] of [[proxy, new URL('videos/clip-dark.mp4', url).href], [direct.origin, '/videos/clip-dark.mp4']]) {
    const { port } = new URL(address);
    let dropped = 0;
    for (let n = 0; n < 100; n++) {
      await new Promise((done) => {
        const socket = connect(port, '127.0.0.1', () => {
          dropped++;
          socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nRange: bytes=0-\r\n\r\n`);
          setTimeout(() => socket.destroy(), Math.random());
        });
        socket.on('error', () => {}).on('close', done);
      });
    }
    assert.equal(dropped, 100);
    const status = await new Promise((done, fail) => request({ host: '127.0.0.1', port, path }, (response) => done(response.resume().statusCode)).on('error', fail).end());
    assert.equal(status, 200);
  }
});
