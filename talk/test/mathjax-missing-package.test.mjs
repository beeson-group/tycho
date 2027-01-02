import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { launch } from '../scripts/chrome.mjs';
import { singleOf } from '../src/edit/single.ts';
import { openProject } from '../theme/edit.mjs';
import { clean, TALK } from './helpers/client.mjs';

const HEAD = [
  '<script src="tex.js"></script>',
  '<script src="theme/mathjax-config.js"></script>',
  '<script src="theme/vendor/mathjax/tex-svg.js"></script>',
  '</head>',
].join('\n');
const slide = (title, body) => `<section>\n  <h2>${title}</h2>\n  ${body}\n</section>\n\n`;
const FORMULA_ONE = slide('Formula One', '<p>Square \\(x^2\\) and rate \\(\\dv{x}{t}\\) and crossed \\(\\cancel{x}\\)</p>');
const FORMULA_TWO = slide('Formula Two', '<p>Cube \\(y^3\\)</p>');
const LABELS = slide(
  'Labels',
  `<div class="backdrop">
    <span class="label" data-at="earth">\\(\\dv{x}{t}\\)</span>
    <span class="label" data-at="moon">Moon</span>
    <span class="label" data-at="L1">\\(\\cancel{x}\\)</span>
    <span class="label" data-at="L2">L<sub>2</sub></span>
  </div>`,
);
const DECK = TALK.replace('</head>', HEAD).replace('</section>\n\n</div>', `</section>\n\n${FORMULA_ONE}${FORMULA_TWO}${LABELS}</div>`);
const TEX = 'window.beesonTex = { packages: ["physics", "absent", "alsoabsent", "cancel"] };\n';
const EXPECTED_ERRORS = [/404/, /ERR_FILE_NOT_FOUND/, /not in this single web page/];
const SHOWN = `(() => {
  const slide = Reveal.getCurrentSlide();
  const h2 = slide?.querySelector('h2');
  return !!slide && !slide.hasAttribute('data-loading') && !!h2?.checkVisibility({ visibilityProperty: true, opacityProperty: true });
})()`;
const GOOD_MATH = `(() => {
  const all = [...Reveal.getCurrentSlide().querySelectorAll('mjx-container')];
  return all.filter((c) => !c.hasAttribute('data-mjx-error') && !c.querySelector('[data-mjx-error]')).length;
})()`;
const BAD_MATH = `(() => {
  const all = [...Reveal.getCurrentSlide().querySelectorAll('mjx-container')];
  return all.filter((c) => c.hasAttribute('data-mjx-error') || !!c.querySelector('[data-mjx-error]')).length;
})()`;

const RECORD_CONSOLE = `(() => {
  window.__logs = [];
  for (const level of ['log', 'warn', 'error']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => {
      window.__logs.push(args.map(String).join(' '));
      orig(...args);
    };
  }
})()`;

async function watchConsole(page) {
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: RECORD_CONSOLE });
  return () => page.evaluate('window.__logs');
}

async function siteWithMissing(t, { tex = TEX, drop = ['/enclose.js'], delay = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'slides-missing-pkg-'));
  writeFileSync(join(root, 'index.html'), DECK);
  writeFileSync(join(root, 'tex.js'), tex);
  const session = openProject({
    root,
    managed: true,
    overlays: { theme: resolve('theme'), brand: resolve('brand') },
    liveShow: resolve('theme/live-show.js'),
    themeFingerprint: 'a1b2c3d4e5f6',
  });
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const at = req.url.indexOf('?');
    const path = at < 0 ? req.url : req.url.slice(0, at);
    const rest = path.replace(/^\/[ps]\/[^/]+\//, '');
    for (const [suffix, ms] of Object.entries(delay)) if (rest.endsWith(suffix)) await new Promise((done) => setTimeout(done, ms));
    if (drop.some((suffix) => rest.endsWith(suffix))) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('missing');
      return;
    }
    const role = path.startsWith('/s/') ? 'show' : 'owner';
    const request = { method: req.method, path, query: at < 0 ? '' : req.url.slice(at + 1), headers: req.headers, body: Buffer.concat(chunks), direct: true };
    const { status, headers, body } = await session.handle(request, rest, { userId: role, name: 'Ann', role, direct: true });
    res.writeHead(status, headers);
    const out =
      body === undefined
        ? undefined
        : typeof body === 'object' && !Buffer.isBuffer(body)
          ? readFileSync(body.file).subarray(body.start, body.end + 1)
          : body;
    res.end(out);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await session.close();
    rmSync(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { root, show: `${base}/s/1/index.html`, edit: `${base}/p/1/index.html?edit&session` };
}

for (const [name, size] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 844, mobile: true }],
]) {
  test(
    `a show link on ${name} starting on a formula slide displays it, typesets other formulas, and keeps keys working when packages are missing`,
    { timeout: 60_000 },
    async (t) => {
    const site = await siteWithMissing(t, { delay: { '/physics.js': 100 } });
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const page = await browser.newPage(size);
    const readLogs = await watchConsole(page);
    await page.goto(`${site.show}#/2`);
    await page.waitFor(`${SHOWN} && ${GOOD_MATH} >= 2`, 10_000);
    assert.equal(await page.evaluate(BAD_MATH), 1);
    const logs = await readLogs();
    assert.ok(logs.some((m) => m.includes('absent.js')), logs.join('\n'));
    assert.ok(logs.some((m) => m.includes('alsoabsent.js')), logs.join('\n'));
    assert.ok(logs.some((m) => m.includes('enclose.js')), logs.join('\n'));
    assert.equal(await page.evaluate('document.documentElement.dataset.theme'), 'dark');
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'd', code: 'KeyD', windowsVirtualKeyCode: 68, nativeVirtualKeyCode: 68 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'd', code: 'KeyD', windowsVirtualKeyCode: 68, nativeVirtualKeyCode: 68 });
    await page.waitFor(`document.documentElement.dataset.theme === 'light'`, 5_000);
    await page.evaluate('(Reveal.slide(3), true)');
    await page.waitFor(`${SHOWN} && ${GOOD_MATH} === 1`, 10_000);
    clean(page, EXPECTED_ERRORS);
  });
}

test('a show link starting on another slide displays later formula slides when packages are missing', { timeout: 60_000 }, async (t) => {
  const site = await siteWithMissing(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  const readLogs = await watchConsole(page);
  await page.goto(site.show);
  await page.waitFor(SHOWN, 10_000);
  await page.evaluate('(Reveal.slide(2), true)');
  await page.waitFor(`${SHOWN} && ${GOOD_MATH} >= 2`, 10_000);
  assert.equal(await page.evaluate(BAD_MATH), 1);
  const logs = await readLogs();
  assert.ok(logs.some((m) => m.includes('absent.js')), logs.join('\n'));
  await page.evaluate('(Reveal.slide(3), true)');
  await page.waitFor(`${SHOWN} && ${GOOD_MATH} === 1`, 10_000);
  clean(page, EXPECTED_ERRORS);
});

test('a talk folder and a single web page opened from a file display formula slides when packages are missing', { timeout: 90_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-file-missing-pkg-'));
  const alone = mkdtempSync(join(tmpdir(), 'slides-single-missing-pkg-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(alone, { recursive: true, force: true });
  });
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(root, dir), { recursive: true });
  rmSync(join(root, 'theme/vendor/mathjax/input/tex/extensions/enclose.js'));
  writeFileSync(join(root, 'index.html'), DECK);
  writeFileSync(join(root, 'tex.js'), TEX);

  const built = await singleOf(root, DECK, TEX, 64 * 1024 * 1024);
  assert.ok(built);
  const singleHtml = await built.single.piece(0, built.single.size);
  const singleFile = join(alone, 'talk.html');
  mkdirSync(alone, { recursive: true });
  writeFileSync(singleFile, singleHtml);

  const browser = await launch({ offline: true });
  t.after(() => browser.close());

  for (const file of [join(root, 'index.html'), singleFile]) {
    const url = pathToFileURL(file).href;

    const first = await browser.newPage({ width: 1280, height: 800 });
    const readLogs = await watchConsole(first);
    await first.goto(`${url}#/2`);
    await first.waitFor(`${SHOWN} && ${GOOD_MATH} >= 2`, 10_000);
    assert.equal(await first.evaluate(BAD_MATH), 1);
    const logs = await readLogs();
    assert.ok(logs.some((m) => m.includes('absent.js')), logs.join('\n'));
    await first.evaluate('(Reveal.slide(3), true)');
    await first.waitFor(`${SHOWN} && ${GOOD_MATH} === 1`, 10_000);
    clean(first, EXPECTED_ERRORS);
    await first.close();

    const other = await browser.newPage({ width: 1280, height: 800 });
    await other.goto(url);
    await other.waitFor(SHOWN, 10_000);
    await other.evaluate('(Reveal.slide(2), true)');
    await other.waitFor(`${SHOWN} && ${GOOD_MATH} >= 2`, 10_000);
    await other.evaluate('(Reveal.slide(3), true)');
    await other.waitFor(`${SHOWN} && ${GOOD_MATH} === 1`, 10_000);
    clean(other, EXPECTED_ERRORS);
    await other.close();
  }
});

test('the editor renders all Navigator thumbnails and Present shows the slide when packages are missing', { timeout: 60_000 }, async (t) => {
  const site = await siteWithMissing(t);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  const readLogs = await watchConsole(page);
  await page.goto(`${site.edit}#/2`);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)', 10_000);
  await page.waitFor(
    `(() => {
      const pics = [...document.querySelectorAll('.beeson-edit-nav .row .pic')];
      return pics.length === 5 && pics.every((pic) => pic.shadowRoot?.querySelector('.beeson-thumb, .beeson-picture') && !pic.hasAttribute('data-due'));
    })()`,
    10_000,
  );
  await page.waitFor(`${GOOD_MATH} >= 2`, 10_000);
  const logs = await readLogs();
  assert.ok(logs.some((m) => m.includes('absent.js')), logs.join('\n'));

  await page.evaluate(`void window.BeesonEditor.exec('file.present')`);
  await page.waitFor(
    `(() => {
      const w = document.querySelector('.beeson-showing iframe')?.contentWindow;
      if (!w || w.document.body.hasAttribute('data-unfinished')) return false;
      const slide = w.Reveal?.getCurrentSlide?.();
      if (!slide || slide.hasAttribute('data-loading')) return false;
      const good = [...slide.querySelectorAll('mjx-container')].filter((c) => !c.hasAttribute('data-mjx-error') && !c.querySelector('[data-mjx-error]'));
      return good.length >= 2;
    })()`,
    10_000,
  );
  clean(page, EXPECTED_ERRORS);
});

test('a talk whose tex.js names only an unknown package still displays and typesets formula slides', { timeout: 60_000 }, async (t) => {
  const site = await siteWithMissing(t, { tex: 'window.beesonTex = { packages: ["absent"] };\n', drop: [] });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  const readLogs = await watchConsole(page);
  await page.goto(`${site.show}#/3`);
  await page.waitFor(`${SHOWN} && ${GOOD_MATH} === 1`, 10_000);
  assert.equal(await page.evaluate('Array.isArray(window.MathJax.config.tex.packages)'), true);
  const logs = await readLogs();
  assert.ok(logs.some((m) => m.includes('absent.js')), logs.join('\n'));
  clean(page, EXPECTED_ERRORS);
});

test('the labels of a backdrop are shown and typeset when a TeX package is missing', { timeout: 60_000 }, async (t) => {
  const site = await siteWithMissing(t, { delay: { '/physics.js': 100 } });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  const readLogs = await watchConsole(page);
  await page.goto(`${site.show}#/4`);
  const seen = `(() => [...Reveal.getCurrentSlide().querySelectorAll('h2, .label')]
    .map((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })))()`;
  await page.waitFor(`${SHOWN} && ${seen}.every(Boolean) && ${GOOD_MATH} === 2`, 10_000);
  assert.deepEqual(await page.evaluate(seen), [true, true, true, true, true]);
  assert.equal(await page.evaluate(BAD_MATH), 1);
  const logs = await readLogs();
  assert.ok(logs.some((m) => m.includes('absent.js')), logs.join('\n'));
  clean(page, EXPECTED_ERRORS);
});
