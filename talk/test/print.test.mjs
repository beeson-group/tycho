import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { deckUrl, launch, printView } from '../scripts/chrome.mjs';
import { serveTalk } from '../scripts/folder.mjs';
import { serve } from '../scripts/webdriver.mjs';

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

