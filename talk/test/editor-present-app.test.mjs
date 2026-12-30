import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { openProject } from '../theme/edit.mjs';
import { open, TALK } from './helpers/client.mjs';
import { press } from './helpers/editor.mjs';

const SHOW = `document.querySelector('.beeson-edit-show iframe.finished')?.contentWindow`;
const SHOWN = `${SHOW}?.Reveal?.isReady?.() && ${SHOW}.document.querySelector('section.present h2').textContent`;
const RENDERED = `[...document.querySelectorAll('.beeson-edit-nav .row, .reveal .slides > section.present')].filter((el) => el.checkVisibility()).length`;
const DRAWN = `[...document.querySelectorAll('.beeson-edit-nav [data-drawn]')].map((el) => Number(el.dataset.drawn))`;

test('Present in a talk of the app shows the slide of the editor while every request is unanswered, and Esc returns to the editor at the slide of the show', { timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-present-'));
  writeFileSync(join(root, 'index.html'), TALK.replace('</head>', '<script src="tex.js"></script>\n</head>'));
  writeFileSync(join(root, 'tex.js'), 'window.beesonTex = {\n  "macros": {},\n};\n');
  const session = openProject({ root, managed: true, themeFingerprint: 'abcdef012345', liveShow: resolve('theme/live-show.js'), overlays: { theme: resolve('theme'), brand: resolve('brand') } });
  let unanswered = null;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (unanswered) await new Promise((answer) => unanswered.push(answer));
    const at = req.url.indexOf('?');
    const path = at < 0 ? req.url : req.url.slice(0, at);
    const request = { method: req.method, path, query: at < 0 ? '' : req.url.slice(at + 1), headers: req.headers, body: Buffer.concat(chunks), direct: true };
    const answer = await session.handle(request, path.replace(/^\/p\/1\//, ''), { userId: 'gh-owner-1', name: 'Ann', role: 'owner' });
    const b = answer.body;
    res.writeHead(answer.status, answer.headers);
    res.end(b === undefined ? undefined : typeof b === 'object' && !Buffer.isBuffer(b) ? readFileSync(b.file).subarray(b.start, b.end + 1) : b);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const browser = await launch({ offline: false });
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await session.close();
    rmSync(root, { recursive: true, force: true });
  });
  const page = await open(browser, `http://127.0.0.1:${server.address().port}/p/1/index.html?edit&session`);
  const present = async () => {
    await page.evaluate(`void window.BeesonEditor.exec('file.present')`);
    await page.waitFor(`${SHOWN} === 'Two'`, 3000);
  };
  await page.waitFor(`${DRAWN}.length === 2 && !document.querySelector('.beeson-edit-nav [data-due]')`);
  await page.evaluate('Reveal.slide(1)');
  await present();
  assert.equal(await page.evaluate(RENDERED), 0, 'the editor is rendered behind the show');
  const drawn = await page.evaluate(`window.__drawn = ${DRAWN}`);
  const modes = `[document, ${SHOW}?.document].map((d) => d?.documentElement.dataset.theme)`;
  const [before] = await page.evaluate(modes);
  const after = before === 'dark' ? 'light' : 'dark';
  await page.evaluate(`${SHOW}.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', keyCode: 68, bubbles: true }))`);
  await page.waitFor(`${modes}[1] === '${after}'`);
  await new Promise((done) => setTimeout(done, 1000));
  assert.deepEqual(await page.evaluate(modes), [before, after], 'the editor follows the mode of the show while it is behind the show');
  assert.deepEqual(await page.evaluate(DRAWN), drawn, 'a thumbnail is drawn behind the show');
  await press(page, 'Escape');
  await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
  assert.equal((await page.evaluate(modes))[0], after, 'the editor is not in the mode of the show after the show');
  await page.waitFor(`${DRAWN}.every((n, i) => n > window.__drawn[i]) && !document.querySelector('.beeson-edit-nav [data-due]')`);
  assert.notEqual(await page.evaluate(RENDERED), 0, 'the editor is not rendered after the show');

  unanswered = [];
  await present();
  assert.equal(await page.evaluate(`${SHOW}.beesonTex.macros !== undefined`), true, 'the show does not have the TeX definitions of the talk');
  await page.evaluate(`${SHOW}.Reveal.slide(0)`);
  await press(page, 'Escape');
  await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
  assert.equal(await page.evaluate(`document.querySelector('.reveal section.present h2').textContent`), 'One', 'the editor is not at the slide of the show');
  for (const answer of unanswered.splice(0)) answer();
  unanswered = null;
  assert.deepEqual(page.errors, []);
});
