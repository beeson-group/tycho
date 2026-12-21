import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { A, B, BACKDROP, DIR, FILES, FIRST_B, PDF, POINTER, QUERY, SAVE_INTO, copyFigure, copySlide, errors, openDeck, pasteElements, pasteSlides, pasted, render, sectionOf, status, withMacrosOfA } from './helpers/cross-deck.mjs';

let browser;
let server;
before(async () => {
  browser = await launch({ offline: false });
  server = await serve('.');
});
after(async () => {
  await browser?.close();
  server?.close();
});

const size = (path) => statSync(`${DIR}/a/${path}`).size;
const deck = async (file) => {
  const page = await openDeck(browser, `${server.origin}/${file}?${QUERY}`, file);
  return file === B ? withMacrosOfA(page) : page;
};

const CARRIED = (text) => text.replace('src="figs/orbit.png"', 'src="figures/orbit-2.png"').replace('src="figs/clip.mp4"', 'src="videos/clip.mp4"').replace('poster="figs/clip.png"', 'poster="videos/clip-2.png"');

async function loaded(page, title) {
  const media = `[...[...document.querySelectorAll('.reveal .slides > section')].find((x) => x.querySelector('h2')?.textContent.trim() === ${JSON.stringify(title)})?.querySelectorAll('img, video') ?? []]`;
  await page.waitFor(`${media}.length > 0 && ${media}.every((m) => (m.localName === 'img' ? m.complete : m.readyState >= 1 || m.error))`, 20000);
  return page.evaluate(`${media}.map((m) => [m.getAttribute('src').slice(0, 5), m.localName === 'img' ? m.naturalWidth > 0 : m.readyState >= 1])`);
}

test('slides pasted from another deck carry their files into figures and videos, in one entry of the history', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = await copySlide(a, FILES);
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, text);
  await pasted(b);
  const section = CARRIED(sectionOf(a.source, FILES));
  const first = sectionOf(b.source, FIRST_B);
  const edited = b.source.replace(first, `${first}\n    ${section}`);
  assert.equal(await render(b), edited);
  assert.deepEqual(await loaded(b, FILES), [['blob:', true], ['blob:', true], ['figs/', true]]);
  assert.match(await b.evaluate(`document.querySelector('video[poster^="blob:"]')?.poster ?? ''`), /^blob:/);
  await b.evaluate('window.BeesonEditor.undo()');
  assert.equal(await render(b), b.source);
  assert.equal((await status(b)).undo, false);
  await b.evaluate('window.BeesonEditor.redo()');
  assert.equal(await render(b), edited);
  const saved = await b.evaluate(SAVE_INTO('files'));
  assert.equal(saved.text, edited);
  assert.deepEqual(saved.files, { 'figures/orbit-2.png': size('figs/orbit.png'), 'videos/clip.mp4': size('figs/clip.mp4'), 'videos/clip-2.png': size('figs/clip.png') });
  assert.deepEqual(errors(a), []);
  assert.deepEqual(errors(b), []);
});

test('a figure pasted alone from another deck carries its file', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = await copyFigure(a, FILES, 'img[src$="orbit.png"]');
  const b = await deck(B);
  t.after(() => b.close());
  await pasteElements(b, FIRST_B, text);
  await pasted(b);
  const pastedFirst = sectionOf(await render(b), FIRST_B);
  assert.match(pastedFirst, /<figure class="figure-box"[^>]*>\s*<img src="figures\/orbit-2\.png" alt="An orbit of deck A">/);
  assert.deepEqual(await loaded(b, FIRST_B), [['blob:', true]]);
  const saved = await b.evaluate(SAVE_INTO('figure'));
  assert.deepEqual(saved.files, { 'figures/orbit-2.png': size('figs/orbit.png') });
  assert.deepEqual(errors(b), []);
});

const dataOf = (path) => {
  const text = readFileSync(`${DIR}/a/${path}`, 'utf8').trim();
  return JSON.parse(text.slice(text.indexOf('(') + 1, text.lastIndexOf(')')));
};
const SAVED_TEXT = (folder, name) => `(async () => {
  const media = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle(${JSON.stringify(folder)})).getDirectoryHandle('src')).getDirectoryHandle('backdrops');
  return (await (await media.getFileHandle(${JSON.stringify(name)})).getFile()).text();
})()`;

test('a backdrop pasted from another deck carries its trajectory file, written again with nothing but its data', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = await copySlide(a, BACKDROP);
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, text);
  await pasted(b);
  assert.equal(sectionOf(await render(b), BACKDROP), sectionOf(a.source, BACKDROP).replace('data-trajectories="data/path.js"', 'data-trajectories="src/backdrops/path.js"'));
  assert.doesNotMatch((await status(b)).message ?? '', /path\.js/);
  const saved = await b.evaluate(SAVE_INTO('backdrop'));
  assert.deepEqual(Object.keys(saved.files), ['src/backdrops/path.js']);
  assert.equal(await b.evaluate(SAVED_TEXT('backdrop', 'path.js')), `Beeson.trajectories(${JSON.stringify(dataOf('data/path.js'))});`);
});

test('a trajectory file with more than one call of Beeson.trajectories is left out and named, and one with spaces is carried', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = await copySlide(a, BACKDROP);
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, text.replace('data/path.js', 'data/extra.js'));
  await pasted(b);
  assert.equal(sectionOf(await render(b), BACKDROP), sectionOf(a.source, BACKDROP).replace('data/path.js', 'data/extra.js'));
  assert.match((await status(b)).message, /data\/extra\.js was not copied, since a trajectory file is copied only when its whole content is one call of Beeson\.trajectories with JSON data\./);
  assert.equal(await b.evaluate('window.__ran'), undefined);
  await pasteSlides(b, FIRST_B, text.replace('data/path.js', 'data/spaced.js'));
  await pasted(b);
  assert.match(await render(b), /data-trajectories="src\/backdrops\/spaced\.js"/);
  await b.evaluate(SAVE_INTO('spaced'));
  assert.equal(await b.evaluate(SAVED_TEXT('spaced', 'spaced.js')), `Beeson.trajectories(${JSON.stringify(dataOf('data/spaced.js'))});`);
  assert.equal(await b.evaluate('window.__ran'), undefined);
});

test('a PDF figure pasted from another deck carries its PDF, and data-pdf names it', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = await copySlide(a, PDF);
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, text);
  await pasted(b);
  const carried = sectionOf(a.source, PDF).replace('src="figs/plot-dark.png"', 'src="figures/plot-dark.png"').replace('src="figs/plot-light.png"', 'src="figures/plot-light.png"').replaceAll('data-pdf="figs/plot.pdf"', 'data-pdf="figures/plot-2.pdf"');
  assert.equal(sectionOf(await render(b), PDF), carried);
  const saved = await b.evaluate(SAVE_INTO('pdf'));
  assert.equal(sectionOf(saved.text, PDF), carried);
  assert.deepEqual(saved.files, { 'figures/plot-dark.png': size('figs/plot-dark.png'), 'figures/plot-light.png': size('figs/plot-light.png'), 'figures/plot-2.pdf': size('figs/plot.pdf') });
  assert.deepEqual(errors(b), []);
});

test('slides pasted in the deck they were copied from keep their paths', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = await copySlide(a, FILES);
  await pasteSlides(a, FILES, text);
  await pasted(a);
  const out = await render(a);
  assert.equal(out.split('src="figs/orbit.png"').length, 3, 'the pasted slide does not name figs/orbit.png');
  assert.ok(!/="(figures|videos)\//.test(out), 'a file of the deck was copied into figures or videos');
  assert.deepEqual(errors(a), []);
});

test('a file whose path has a malformed escape is carried under a safe name', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = (await copySlide(a, FILES)).replace('src="figs/shared.png"', 'src="figs/100%.png"');
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, text);
  await pasted(b);
  assert.equal(sectionOf(await render(b), FILES), CARRIED(sectionOf(a.source, FILES)).replace('src="figs/shared.png"', 'src="figures/100.png"'));
});

test('a second paste of the same slide names the files that the first paste carried', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = await copySlide(a, FILES);
  const b = await deck(B);
  t.after(() => b.close());
  for (let i = 0; i < 2; i++) {
    await pasteSlides(b, FIRST_B, text);
    await pasted(b);
  }
  const out = await render(b);
  const named = CARRIED(sectionOf(a.source, FILES)).match(/(src|poster)="(figures|videos)\/[^"]*"/g).join(' ');
  assert.equal(out.match(/(src|poster)="(figures|videos)\/[^"]*"/g).join(' '), `${named} ${named} src="figures/orbit.png"`);
  const saved = await b.evaluate(SAVE_INTO('twice'));
  assert.deepEqual(saved.files, { 'figures/orbit-2.png': size('figs/orbit.png'), 'videos/clip.mp4': size('figs/clip.mp4'), 'videos/clip-2.png': size('figs/clip.png') });
});

test('a file that the first deck has not saved yet is listed as not copied', async (t) => {
  const a = await deck(A);
  t.after(() => a.close());
  const text = (await copySlide(a, FILES)).replace('src="figs/shared.png"', 'src="media/unsaved.png"');
  const b = await deck(B);
  t.after(() => b.close());
  await pasteSlides(b, FIRST_B, text);
  await pasted(b);
  assert.equal(sectionOf(await render(b), FILES), CARRIED(sectionOf(a.source, FILES)).replace('src="figs/shared.png"', 'src="media/unsaved.png"'));
  assert.ok((await status(b)).message.endsWith('media/unsaved.png was not copied from the folder a.'));
});

test('a deck at the root of a server is named by its address in the note', async (t) => {
  const root = await serve(`${DIR}/b/figures`);
  t.after(() => root.close());
  const a = await deck(A);
  t.after(() => a.close());
  const text = (await copySlide(a, FILES)).replace(/("deck":")[^"]*"/, `$1${root.origin}/index.html"`);
  const b = await deck(B);
  t.after(() => b.close());
  await b.evaluate(`window.showDirectoryPicker = undefined; true`);
  await b.evaluate(POINTER('touch'));
  await pasteSlides(b, FIRST_B, text);
  await pasted(b);
  assert.ok((await status(b)).message.endsWith(`figs/orbit.png, figs/clip.mp4, figs/clip.png, and figs/shared.png were not copied from ${root.origin}/index.html, since your browser cannot open folders.`), (await status(b)).message);
});
