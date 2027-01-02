import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { pdfFigureStatus } from '../scripts/pdf-figures.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { front } from './helpers/apply.mjs';
import { C, clean, converge, open, sessionUrl, show, STATE, talk, TEXT } from './helpers/client.mjs';
import { click, press as keys } from './helpers/editor.mjs';
import { ACTION, dropFiles, edit, goOffline, goOnline, SHOWN, tab } from './helpers/offline.mjs';
import { post, raw, until } from './helpers/session.mjs';

const LIGHT = readFileSync(resolve('figures/figure-light.png'));
const DARK = readFileSync(resolve('figures/figure-dark.png'));
const FAILED = (path) => `Could not send ${path}. Try again`;
const IMG = /<img [^>]*src="(figures\/[^"]+)"[^>]*>/g;
const sources = (text) => text.split('<section').slice(1).map((s) => [...s.matchAll(IMG)].map((m) => m[1]));
const SHOWN_ALT = (alt, path) => `(() => { const i = document.querySelector('.reveal .slides img[alt=${JSON.stringify(alt)}]'); return !!i && i.getAttribute('src') === ${JSON.stringify(path)} && i.complete && i.naturalWidth > 0; })()`;
const IMAGES = `(${TEXT}.match(/<img /g) ?? []).length`;
const PROXIED = [/status of 50[04]/, /ERR_EMPTY_RESPONSE|ERR_CONNECTION_RESET|Failed to fetch/];
const SEEN = (text, scroll = false) => `[...document.body.querySelectorAll('*')].filter((el) => {
  const has = (e) => e.textContent.includes(${JSON.stringify(text)});
  if (!has(el) || [...el.children].some(has) || getComputedStyle(el).visibility !== 'visible') return false;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight || el.scrollWidth > el.clientWidth) return false;
  const scrolls = ${scroll} && getComputedStyle(el).overflowY === 'auto';
  const range = document.createRange();
  range.selectNodeContents(el);
  const lines = scrolls ? [r] : [...range.getClientRects()];
  for (let p = scrolls ? el.parentElement : el; p; p = p.parentElement) {
    if (getComputedStyle(p).overflow === 'visible') continue;
    const q = p.getBoundingClientRect();
    if (lines.some((l) => l.left < q.left - 1 || l.right > q.right + 1 || l.top < q.top - 1 || l.bottom > q.bottom + 1)) return false;
  }
  return true;
}).length`;
const NOTE = `document.querySelector('.beeson-edit-note:not([hidden])')`;
const SAID = `${NOTE}?.querySelector('span').textContent ?? null`;

function file(server, dir, name, bytes) {
  mkdirSync(join(server.root, dir), { recursive: true });
  const path = join(server.root, dir, name);
  writeFileSync(path, bytes);
  return path;
}

function leftover(server, name, bytes) {
  mkdirSync(join(server.talk, 'figures'), { recursive: true });
  writeFileSync(join(server.talk, 'figures', name), bytes);
}

async function dropOnto(page, selector, path) {
  const at = await page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, ...at, data: { items: [], files: [path], dragOperationsMask: 1 } });
}

const disk = (server, path) => readFileSync(join(server.talk, path));
const media = (server) => readdirSync(join(server.talk, 'figures')).sort();

function writeOutside(server, html) {
  const text = server.read();
  assert.ok(text.includes('<p>Second slide</p>'));
  writeFileSync(server.file, text.replace('<p>Second slide</p>', `<p>Second slide</p>\n  ${html}`));
}

async function proxy(t, edit) {
  const modes = [];
  const held = [];
  const p = {
    puts: 0,
    down: false,
    full: false,
    held,
    url: '',
    next: (...m) => modes.push(...m),
    release: () => held.splice(0).forEach((go) => go()),
  };
  const forward = (req, body) =>
    new Promise((done) => {
      const up = httpRequest({ host: '127.0.0.1', port: edit.port, method: req.method, path: req.url, agent: false, headers: { ...req.headers, host: `127.0.0.1:${edit.port}` } }, (r) => {
        const parts = [];
        r.on('data', (c) => parts.push(c));
        r.on('end', () => done({ status: r.statusCode, headers: r.headers, body: Buffer.concat(parts) }));
      });
      up.on('error', () => done({ status: 502, headers: {}, body: Buffer.alloc(0) }));
      up.end(body);
    });
  const answer = (res, { status, headers, body }) => {
    const out = { ...headers, 'content-length': body.length };
    delete out['transfer-encoding'];
    delete out.connection;
    res.writeHead(status, out).end(body);
  };
  const json = (status, error) => ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ error })) });
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      const upload = req.method === 'PUT' && req.url.includes('/.session/media/');
      const mode = !upload ? 'pass' : p.down ? 'cut' : (modes.shift() ?? 'pass');
      if (upload) p.puts++;
      if (upload && p.full) {
        if (mode === 'hold') await new Promise((go) => held.push(go));
        return answer(res, json(413, 'Storage Full'));
      }
      if (mode === 'stall') return;
      if (mode === 'cut') return req.socket.destroy();
      if (mode === 'refuse') return answer(res, json(500, 'the proxy refused the upload'));
      if (mode === 'large') return answer(res, { status: 413, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: Buffer.from('the body is larger than the limit of the relay') });
      if (mode === 'hold') await new Promise((go) => held.push(go));
      const got = await forward(req, body);
      if (res.destroyed) return;
      answer(res, mode === 'lose' ? json(504, 'the proxy lost the answer') : got);
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  });
  p.url = sessionUrl(edit).replace(`:${edit.port}/`, `:${server.address().port}/`);
  return p;
}

test('a name that the edit command gives is written only into the edits of the page that uploaded the file', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());

  await t.test('while another page is in the session, the picture of each page keeps its own file', async (t) => {
    const server = await talk(t);
    const p = await proxy(t, server.edit);
    const ann = await tab(browser, p.url);
    const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
    await converge(server, [ann, ben]);
    p.next('hold');
    await show(ann, 'One');
    await dropFiles(ann, [file(server, 'a', 'plot.png', LIGHT)]);
    await until(() => p.held.length, 'the upload of Ann to be held');
    await show(ben, 'Two');
    await dropFiles(ben, [file(server, 'b', 'plot.png', DARK)]);
    await until(() => sources(server.read())[1].length, 'the picture of Ben in index.html');
    await front(ann);
    await ann.waitFor(`${IMAGES} === 2`);
    assert.doesNotMatch(await ann.evaluate(`document.querySelectorAll('.reveal .slides > section')[1].querySelector('img').getAttribute('src')`), /^blob:/);
    p.release();
    const [one, two] = sources(await converge(server, [ann, ben]));
    assert.equal(one.length, 1);
    assert.equal(two.length, 1);
    assert.match(one[0], /^figures\/plot-[0-9a-z]{4}\.png$/);
    assert.match(two[0], /^figures\/plot-[0-9a-z]{4}\.png$/);
    assert.ok(disk(server, one[0]).equals(LIGHT), `${one[0]} is the picture of Ann`);
    assert.ok(disk(server, two[0]).equals(DARK), `${two[0]} is the picture of Ben`);
    await show(ann, 'Two');
    await ann.waitFor(SHOWN(two[0]));
    clean(ann);
    clean(ben);
    await ann.close();
    await ben.close();
  });

  await t.test('an image whose upload the authority delays keeps the name of the file in figures/', async (t) => {
    const server = await talk(t);
    leftover(server, 'plot.png', DARK);
    const p = await proxy(t, server.edit);
    const ann = await tab(browser, p.url);
    p.next('hold');
    await show(ann, 'One');
    await dropFiles(ann, [file(server, 'a', 'plot.png', LIGHT)]);
    await until(() => p.held.length, 'the upload of Ann to be held');
    writeOutside(server, '<img src="figures/plot.png" alt="folder">');
    await ann.waitFor(`${TEXT}.includes('alt="folder"')`);
    p.release();
    const text = await converge(server, [ann]);
    assert.match(text, /<img src="figures\/plot\.png" alt="folder">/);
    assert.deepEqual(sources(text)[0], ['figures/plot-2.png']);
    assert.ok(disk(server, 'figures/plot-2.png').equals(LIGHT));
    assert.ok(disk(server, 'figures/plot.png').equals(DARK));
    await show(ann, 'Two');
    await ann.waitFor(SHOWN_ALT('folder', 'figures/plot.png'));
    clean(ann);
    await ann.close();
  });
});

test('undo and redo of a picture that the edit command renamed', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  leftover(server, 'plot.png', DARK);
  const ann = await tab(browser, sessionUrl(server.edit));
  await show(ann, 'One');
  await dropFiles(ann, [file(server, 'a', 'plot.png', LIGHT)]);
  await ann.waitFor(`${IMAGES} === 1`);
  assert.deepEqual(sources(await converge(server, [ann]))[0], ['figures/plot-2.png']);
  await keys(ann, 'Mod+Z');
  await until(() => !server.read().includes('<img'), 'the undo of the drop in index.html', 15_000);
  await converge(server, [ann]);
  await keys(ann, 'Mod+Shift+Z');
  await until(() => server.read().includes('<img'), 'the redo of the drop in index.html', 15_000);
  assert.deepEqual(sources(await converge(server, [ann]))[0], ['figures/plot-2.png']);
  assert.deepEqual(media(server), ['plot-2.png', 'plot.png']);
  clean(ann);
});

test('a picture over 16 MB is refused on the host as well, a video of the host up to 64 MB is not, and a file of another kind is refused by its extension', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const ann = await tab(browser, sessionUrl(server.edit));
  assert.equal(await ann.evaluate(`${C}.host`), true);
  const refuse = (name, type, mb) => ann.evaluate(`${C}.shell.media.refuse(new File([new Uint8Array(${mb} * 1024 * 1024)], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }))`);
  assert.equal(await refuse('big.png', 'image/png', 17), 'big.png is too large. The limit is 16 MB.');
  assert.equal(await refuse('big.png', 'image/png', 15), null);
  assert.equal(await refuse('big.mp4', 'video/mp4', 17), null);
  assert.equal(await refuse('big.mp4', 'video/mp4', 65), 'big.mp4 is too large. The limit is 64 MB.');
  assert.equal(await refuse('IMG_2041.heic', 'image/heic', 1), '.heic files are not supported. Use a PNG or a JPEG.');
  assert.equal(await refuse('clip.MKV', 'video/x-matroska', 1), '.mkv files are not supported. Use an MP4 or a WebM.');
  assert.equal(await refuse('clip.mkv', 'application/octet-stream', 1), '.mkv files are not supported. Use a PNG, a JPEG, an MP4, or a WebM.');
  assert.equal(await refuse('scan', '', 1), 'Files without an extension are not supported. Use a PNG, a JPEG, an MP4, or a WebM.');
  clean(ann);
});

const PDF = resolve('test/pages/figure.pdf');
const PDF_FILE = `new File([Uint8Array.from(atob(${JSON.stringify(readFileSync(PDF).toString('base64'))}), (c) => c.charCodeAt(0))], 'figure.pdf', { type: 'application/pdf' })`;
const middle = async (page, selector) => {
  const drawn = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getBoundingClientRect().width > 0)`;
  await page.waitFor(`!!${drawn}`);
  return page.evaluate(`(() => { const r = ${drawn}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
};
const run = (page, id, arg) => page.evaluate(`${C}.app.commands.run(${JSON.stringify(id)}, ${arg}).then(() => 'taken', (e) => e.message)`);

const pdfsOf = (text) => text.split('<section').slice(1).map((s) => [...s.matchAll(/<img [^>]*data-pdf="([^"]+)"/g)].map((m) => m[1]));
const states = (server) => pdfFigureStatus(server.file).map((f) => f.state);

test('a PDF that is dropped, or chosen with Replace…, is written into figures/ with its renders, and npm run tex finds them current', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const ann = await tab(browser, sessionUrl(server.edit));
  await show(ann, 'Two');
  await dropFiles(ann, [PDF]);
  await ann.waitFor(`${IMAGES} === 2`).catch(async () => assert.fail(`the PDF is not added: ${await ann.evaluate(`${C}.app.note?.text ?? null`)}`));
  let text = await converge(server, [ann]);
  assert.deepEqual(sources(text)[1], ['figures/figure-dark.png', 'figures/figure-light.png']);
  assert.deepEqual(pdfsOf(text)[1], ['figures/figure.pdf', 'figures/figure.pdf']);
  assert.ok(disk(server, 'figures/figure.pdf').equals(readFileSync(PDF)));
  assert.deepEqual(media(server), ['figure-dark.png', 'figure-light.png', 'figure.pdf']);
  assert.deepEqual(states(server), ['current', 'current']);

  await show(ann, 'One');
  await dropFiles(ann, [file(server, 'a', 'plot.png', LIGHT)]);
  await ann.waitFor(`${IMAGES} === 3`);
  await converge(server, [ann]);
  await click(ann, await middle(ann, '.reveal .slides img:not([data-pdf])'));
  assert.equal(await run(ann, 'media.replace', `{ files: [${PDF_FILE}] }`), 'taken');
  await until(() => pdfsOf(server.read())[0].length === 2, 'the PDF figure on slide One in index.html', 30_000);
  text = await converge(server, [ann]);
  assert.deepEqual(pdfsOf(text), [['figures/figure-2.pdf', 'figures/figure-2.pdf'], ['figures/figure.pdf', 'figures/figure.pdf']]);
  assert.deepEqual(sources(text)[0], ['figures/figure-2-dark.png', 'figures/figure-2-light.png']);
  assert.ok(disk(server, 'figures/figure-2.pdf').equals(readFileSync(PDF)));
  assert.deepEqual(states(server), Array(4).fill('current'));
  clean(ann);
});

test('a PDF that the edit command renames is named by data-pdf on every page, also after an undo and a redo', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  leftover(server, 'figure.pdf', 'another file');
  leftover(server, 'figure-dark.png', 'another picture');
  const ann = await tab(browser, sessionUrl(server.edit));
  await show(ann, 'Two');
  await dropFiles(ann, [PDF]);
  await ann.waitFor(`${IMAGES} === 2`);
  const check = async (pages) => {
    const text = await converge(server, pages);
    assert.deepEqual(pdfsOf(text)[1], ['figures/figure-2.pdf', 'figures/figure-2.pdf']);
    assert.deepEqual(sources(text)[1], ['figures/figure-dark-2.png', 'figures/figure-light.png']);
    for (const page of pages) assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.reveal .slides img[data-pdf]')].map((i) => i.getAttribute('data-pdf'))`), ['figures/figure-2.pdf', 'figures/figure-2.pdf']);
  };
  await until(() => server.read().includes('figure-2.pdf'), 'the new name of the PDF in index.html', 30_000);
  await check([ann]);
  assert.ok(disk(server, 'figures/figure-2.pdf').equals(readFileSync(PDF)));
  assert.equal(readFileSync(join(server.talk, 'figures/figure.pdf'), 'utf8'), 'another file');
  assert.deepEqual(states(server), ['current', 'current']);
  await keys(ann, 'Mod+Z');
  await until(() => !server.read().includes('<img'), 'the undo of the drop in index.html', 15_000);
  await converge(server, [ann]);
  await keys(ann, 'Mod+Shift+Z');
  await until(() => server.read().includes('<img'), 'the redo of the drop in index.html', 15_000);
  await until(() => !server.read().includes('"figures/figure.pdf"'), 'the new name of the PDF after the redo', 15_000);
  await check([ann]);
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  await show(ben, 'Two');
  await check([ann, ben]);
  await ben.waitFor(SHOWN('figures/figure-dark-2.png'), 15_000);
  assert.deepEqual(media(server), ['figure-2.pdf', 'figure-dark-2.png', 'figure-dark.png', 'figure-light.png', 'figure.pdf']);
  clean(ann);
  clean(ben);
});

test('two pages that add PDFs of the same name at once each keep their own PDF and renders', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const blue = plainPdf('0 0 1');
  const p = await proxy(t, server.edit);
  const ann = await tab(browser, p.url);
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  await converge(server, [ann, ben]);
  p.next('hold');
  await show(ann, 'One');
  await dropFiles(ann, [PDF]);
  await until(() => p.held.length, 'the upload of Ann to be held');
  await show(ben, 'Two');
  await dropFiles(ben, [file(server, 'b', 'figure.pdf', blue)]);
  await until(() => pdfsOf(server.read())[1].length === 2, 'the PDF figure of Ben in index.html', 30_000);
  p.release();
  await until(() => pdfsOf(server.read())[0].length === 2, 'the PDF figure of Ann in index.html', 30_000);
  const text = await converge(server, [ann, ben]);
  const [one, two] = pdfsOf(text);
  assert.equal(new Set(one).size, 1);
  assert.equal(new Set(two).size, 1);
  assert.match(one[0], /^figures\/figure-[0-9a-z]{4}\.pdf$/);
  assert.match(two[0], /^figures\/figure-[0-9a-z]{4}\.pdf$/);
  assert.ok(disk(server, one[0]).equals(readFileSync(PDF)), `${one[0]} is the PDF of Ann`);
  assert.ok(disk(server, two[0]).equals(blue), `${two[0]} is the PDF of Ben`);
  const renders = sources(text);
  assert.equal(new Set([...renders[0], ...renders[1]]).size, 4, renders.flat().join(' '));
  for (const [i, pdf] of [one[0], two[0]].entries()) assert.deepEqual(renders[i], ['dark', 'light'].map((m) => pdf.replace(/\.pdf$/, `-${m}.png`)));
  assert.deepEqual(states(server), Array(4).fill('current'));
  clean(ann);
  clean(ben);
});

test('a guest who drops a PDF over 16 MB is told of the limit, and the deck and figures/ are kept', { timeout: 300_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const { url } = await relayed(t, server);
  const gus = await tab(browser, `${url}index.html?edit&session`, { name: 'Gus' });
  const before = await converge(server, [gus]);
  await show(gus, 'Two');
  await dropFiles(gus, [file(server, 'a', 'noise.pdf', noisePdf())]);
  await gus.waitFor(`/^noise\\.pdf is too large/.test(${C}.app.note?.text ?? '')`).catch(async () => assert.fail(`the reason of the drop reads ${await gus.evaluate(`${C}.app.note?.text ?? null`)}`));
  assert.equal(await gus.evaluate(IMAGES), 0);
  assert.equal(await converge(server, [gus]), before);
  assert.ok(!existsSync(join(server.talk, 'figures')) || !media(server).length, 'figures/ is kept');
  clean(gus);
});

function pdfOf(objects) {
  const parts = [Buffer.from('%PDF-1.4\n')];
  let length = parts[0].length;
  const offsets = objects.map((o, i) => {
    const at = length;
    for (const part of [`${i + 1} 0 obj\n`, ...o, '\nendobj\n']) {
      const bytes = Buffer.isBuffer(part) ? part : Buffer.from(part);
      parts.push(bytes);
      length += bytes.length;
    }
    return at;
  });
  const xref = offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}

function noisePdf() {
  const [w, h] = [3840, 2160];
  const pixels = randomBytes(w * h * 3);
  const content = 'q 1920 0 0 1080 0 0 cm /Im0 Do Q';
  return pdfOf([
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1920 1080] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>'],
    [`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${pixels.length} >>\nstream\n`, pixels, '\nendstream'],
    [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  ]);
}

function plainPdf(rgb) {
  const content = `q ${rgb} rg 200 150 m 300 150 l 300 250 l 200 250 l h f Q`;
  return pdfOf([
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Contents 4 0 R >>'],
    [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  ]);
}

const PLACES = `[...document.querySelectorAll('.beeson-edit-titlebar, .beeson-edit-titlebar .file, .beeson-edit-titlebar .right button:not([hidden]), .beeson-edit-menubar [role=menuitem], .beeson-edit-top, .beeson-edit-top button, .beeson-edit-nav, .beeson-edit-nav .row, .reveal:not(.beeson-peek), .beeson-edit-bottom, .beeson-edit-bottom button')].map((el) => {
  const r = el.getBoundingClientRect();
  return [el.getAttribute('aria-label') ?? el.classList[0], ...[r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10)].join(' ');
})`;

for (const [width, height, mobile] of [[390, 844, true], [768, 1024, true], [1280, 800, false]]) {
  test(`at ${width} px, a message moves no part of the editor, is read in full below the slide, and is closed with × or by the next edit`, { timeout: 120_000 }, async (t) => {
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const server = await talk(t);
    const p = await proxy(t, server.edit);
    const ann = await open(browser, p.url, { name: 'Ann', width, height, mobile });
    await show(ann, 'Two');
    await ann.waitFor(`${STATE} === 'Saved to index.html'`);
    const places = await ann.evaluate(PLACES);
    const refused = async () => {
      await dropFiles(ann, [file(server, 'a', 'IMG_2041.heic', Buffer.alloc(16))]);
      await ann.waitFor(`(${C}.app.note?.text ?? '').startsWith('.heic files') && !!${NOTE}`);
      const reason = await ann.evaluate(`${C}.app.note.text`);
      assert.equal(await ann.evaluate(SAID), reason);
      assert.equal(await ann.evaluate(SEEN(reason)), 1);
      assert.equal(await ann.evaluate(STATE), 'Saved to index.html');
      if (mobile) assert.ok(await ann.evaluate(`${NOTE}.getBoundingClientRect().top >= Reveal.getCurrentSlide().getBoundingClientRect().bottom`), 'the message covers the slide');
      assert.deepEqual(await ann.evaluate(PLACES), places);
      return reason;
    };
    await refused();
    await click(ann, await middle(ann, '.beeson-edit-canvas, .reveal .slides'));
    assert.ok(await ann.evaluate(`!!${NOTE}`), 'a click beside the message closed it');
    await click(ann, '.beeson-edit-note button.close');
    assert.equal(await ann.evaluate(`${NOTE} === null && ${C}.app.note === null`), true);
    assert.deepEqual(await ann.evaluate(PLACES), places);
    const reason = await refused();
    await edit(ann, 1, 'p', ' typed');
    await ann.waitFor(`${C}.app.note === null && ${NOTE} === null && ${SEEN(reason)} === 0`);
    assert.match(await converge(server, [ann]), /<p>Second slide typed<\/p>/);
    p.next('refuse');
    await show(ann, 'One');
    await dropFiles(ann, [file(server, 'a', 'plot.png', LIGHT)]);
    await ann.waitFor(`${ACTION} === 'Try again' && !!${NOTE}`, 15_000);
    assert.equal(await ann.evaluate(SAID), FAILED('figures/plot.png'));
    assert.deepEqual(await ann.evaluate(PLACES), places);
    await dropFiles(ann, [file(server, 'a', 'IMG_2041.heic', Buffer.alloc(16))]);
    await ann.waitFor(`(${SAID} ?? '').startsWith('Could not send figures/plot.png. Try again. .heic files')`);
    assert.deepEqual(await ann.evaluate(PLACES), places);
    await click(ann, '.beeson-edit-note button.close');
    assert.equal(await ann.evaluate(`${NOTE} === null && ${C}.app.note === null`), true);
    await dropFiles(ann, [file(server, 'a', 'scan.tiff', Buffer.alloc(16))]);
    await ann.waitFor(`(${SAID} ?? '').startsWith('.tiff files')`);
    assert.equal(await ann.evaluate(`document.querySelector('.beeson-session-action').getClientRects().length`), 0, 'the button of the closed message is beside the reason of another one');
    clean(ann, PROXIED);
  });
}

test('an upload that stalls fails at its deadline, and Try again sends the picture', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const p = await proxy(t, server.edit);
  const ann = await tab(browser, `${p.url}&session-upload-wait=1000`);
  p.next('stall');
  await show(ann, 'One');
  await dropFiles(ann, [file(server, 'a', 'plot.png', LIGHT)]);
  await ann.waitFor(`${IMAGES} === 1`);
  await edit(ann, 1, 'p', ' typed');
  await ann.waitFor(`${STATE} === ${JSON.stringify(FAILED('figures/plot.png'))}`, 15_000);
  assert.equal(await ann.evaluate(ACTION), 'Try again');
  assert.match(server.read(), /<p>Second slide typed<\/p>/);
  assert.doesNotMatch(server.read(), /figures\/plot\.png/);
  await click(ann, '.beeson-session-action');
  const text = await converge(server, [ann]);
  assert.match(text, /<p>Second slide typed<\/p>/);
  assert.deepEqual(sources(text)[0], ['figures/plot.png']);
  assert.equal(p.puts, 2);
  assert.equal(await ann.evaluate(STATE), 'Saved to index.html');
  clean(ann, PROXIED);
});

test('an edit made during an upload reaches the deck before the upload ends, and the picture after it', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const p = await proxy(t, server.edit);
  const ann = await tab(browser, p.url);
  p.next('hold');
  await show(ann, 'One');
  await dropFiles(ann, [file(server, 'a', 'plot.png', LIGHT)]);
  await until(() => p.held.length === 1, 'the upload');
  await edit(ann, 1, 'p', ' typed');
  await until(() => server.read().includes('<p>Second slide typed</p>'), 'the edit in index.html');
  assert.equal(p.held.length, 1);
  assert.doesNotMatch(server.read(), /figures\/plot\.png/);
  p.release();
  const text = await converge(server, [ann]);
  assert.match(text, /<p>Second slide typed<\/p>/);
  assert.deepEqual(sources(text)[0], ['figures/plot.png']);
  clean(ann, PROXIED);
});

const LOST = {
  host: 'figures/plot.png is not in the talk folder, since the body is larger than the limit of the relay. Delete it from the deck, or add the file to figures/ by hand and reload the page.',
  guest: 'figures/plot.png is not in the talk folder, since the body is larger than the limit of the relay. Delete it from the deck, or ask the host to add the file to figures/, then reload the page.',
};
const SECRET = 'a secret of the relay of the tests';

async function relayed(t, server) {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const shared = await post(server.edit.port, `${server.edit.base}.session/share`, { relay: relay.url, secret: SECRET });
  assert.equal(shared.status, 200, shared.text);
  return { port: Number(new URL(relay.url).port), url: new URL('.', shared.json().link).href };
}

for (const who of ['host', 'guest']) {
  test(`an upload that the session refuses although the page of a ${who} did not is given up and named in the save state, or taken out again when the storage is full, and the later edits of the page reach index.html`, { timeout: 120_000 }, async (t) => {
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const server = await talk(t);
    const p = await proxy(t, who === 'host' ? server.edit : await relayed(t, server));
    const ann = await tab(browser, p.url);
    assert.equal(await ann.evaluate(`${C}.host`), who === 'host');
    p.next('large');
    await show(ann, 'One');
    await dropFiles(ann, [file(server, 'a', 'plot.png', LIGHT)]);
    await ann.waitFor(`${STATE} === ${JSON.stringify(LOST[who])}`, 10_000);
    assert.equal(await ann.evaluate(ACTION), null);
    await edit(ann, 1, 'p', ' typed');
    const text = await converge(server, [ann]);
    assert.match(text, /<p>Second slide typed<\/p>/);
    assert.deepEqual(sources(text)[0], ['figures/plot.png']);
    assert.equal(p.puts, 1);
    assert.equal(await ann.evaluate(STATE), LOST[who]);
    await keys(ann, 'Mod+Z');
    await keys(ann, 'Mod+Z');
    await ann.waitFor(`${IMAGES} === 0`);
    await edit(ann, 0, 'p', ' typed');
    await until(() => server.read().includes('<p>First slide typed</p>'), 'the edit in index.html');
    await ann.waitFor(`${STATE} === ${JSON.stringify(who === 'host' ? 'Saved to index.html' : 'Saved')}`, 10_000);

    await dropFiles(ann, [file(server, 'a', 'old.png', DARK)]);
    await until(() => sources(server.read())[0][0] === 'figures/old.png', 'the picture with room');
    const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
    let whole = await converge(server, [ann, ben]);
    p.full = true;
    for (const i of [0, 1]) {
      await show(ann, ['One', 'Two'][i]);
      p.next('hold');
      const image = file(server, 'a', 'new.png', LIGHT);
      if (i) await dropFiles(ann, [image]);
      else await dropOnto(ann, '.reveal section.present img', image);
      await until(() => p.held.length === 1, 'the upload');
      await edit(ann, i, 'p', ' by Ann');
      await edit(ben, 1 - i, 'p', ' by Ben');
      for (const [k, who] of [[i, 'Ann'], [1 - i, 'Ben']]) whole = whole.replace(new RegExp(`<p>${['First', 'Second'][k]} slide[^<]*`), `$& by ${who}`);
      await until(() => server.read() === whole, 'the edits of both without the picture');
      await front(ann);
      p.held.shift()();
      await ann.waitFor(`${SAID} === 'Storage Full'`, 10_000);
      assert.equal(await converge(server, [ann, ben]), whole);
      await keys(ann, 'Mod+Z');
      await keys(ann, 'Mod+Shift+Z');
      await keys(ann, 'Mod+Shift+Z');
      assert.equal(await converge(server, [ann, ben]), whole);
    }
    clean(ann, [/status of 413/]);
  });
}

test('an upload whose answer was lost after the write is sent again without a second copy in figures/', { timeout: 120_000 }, async (t) => {
  await t.test('the page', async (t) => {
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const server = await talk(t);
    const p = await proxy(t, server.edit);
    const ann = await tab(browser, p.url);
    p.next('lose');
    await show(ann, 'One');
    await dropFiles(ann, [file(server, 'a', 'plot.png', LIGHT)]);
    await ann.waitFor(`${STATE} === ${JSON.stringify(FAILED('figures/plot.png'))}`);
    assert.deepEqual(media(server), ['plot.png']);
    await click(ann, '.beeson-session-action');
    const text = await converge(server, [ann]);
    assert.deepEqual(sources(text)[0], ['figures/plot.png']);
    assert.deepEqual(media(server), ['plot.png']);
    assert.equal(p.puts, 2);
    clean(ann, PROXIED);
  });

  await t.test('the edit command', async (t) => {
    const server = await talk(t);
    const { port, base } = server.edit;
    const { token } = (await post(port, `${base}.session/hello`, { name: 'Ann' })).json();
    const sha = (body) => createHash('sha256').update(body).digest('hex');
    const put = (name, body, hash) => raw(port, 'PUT', `${base}.session/media/${name}?token=${token}`, { body, headers: hash ? { 'x-content-sha256': hash } : {} });
    assert.deepEqual((await put('x.png', 'one', sha('one'))).json(), { path: 'figures/x.png' });
    assert.deepEqual((await put('x.png', 'one', sha('one'))).json(), { path: 'figures/x.png' });
    assert.deepEqual((await put('x.png', 'two', sha('two'))).json(), { path: 'figures/x-2.png' });
    assert.deepEqual((await put('x.png', 'two', sha('two'))).json(), { path: 'figures/x-2.png' });
    assert.deepEqual((await put('X.PNG', 'two', sha('two').toUpperCase())).json(), { path: 'figures/x-2.png' });
    assert.deepEqual((await put('x.png', 'one')).json(), { path: 'figures/x-3.png' });
    assert.equal((await put('x.png', 'three', sha('one'))).status, 400);
    assert.deepEqual(media(server), ['x-2.png', 'x-3.png', 'x.png']);
  });
});

test('an upload cut on the network is sent again once the page is online again, without Try again', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const p = await proxy(t, server.edit);
  const ann = await tab(browser, p.url);
  p.down = true;
  await show(ann, 'One');
  await dropFiles(ann, [file(server, 'a', 'plot.png', LIGHT)]);
  await ann.waitFor(`${STATE} === ${JSON.stringify(FAILED('figures/plot.png'))}`);
  p.down = false;
  await goOffline(ann);
  await ann.waitFor(`${C}.connection === 'offline'`);
  await goOnline(ann);
  await post(server.edit.port, `${server.edit.base}.session/hello`, { name: 'Ben' });
  const text = await converge(server, [ann]);
  assert.deepEqual(sources(text)[0], ['figures/plot.png']);
  assert.ok(disk(server, 'figures/plot.png').equals(LIGHT));
  assert.equal(await ann.evaluate(STATE), 'Saved to index.html');
  clean(ann, PROXIED);
});

