import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { clean, converge, open, sessionUrl, talk, TEXT } from './helpers/client.mjs';
import { A, B, BACKDROP, DIR, FILES, FIRST_B, PDF, QUERY, copySlide, openDeck, pasteSlides, pasted, status, withMacrosOfA } from './helpers/cross-deck.mjs';
import { click } from './helpers/editor.mjs';
import { edit } from './helpers/offline.mjs';

const MB = 1024 * 1024;
const DIALOG = 'dialog.beeson-edit-dialog.deck-folder';
const ORIGIN = (text) => JSON.parse(text.match(/<!--beeson-origin (.*?)-->/s)[1]);
const PROBED = /status of 404 .*\/(data|figs|figures|videos|src\/backdrops)\//;
const media = (server) =>
  ['figures', 'videos', 'src/backdrops']
    .flatMap((d) => (existsSync(join(server.talk, d)) ? readdirSync(join(server.talk, d)).map((n) => `${d}/${n}`) : []))
    .sort();

async function deckA(browser, server, change = () => {}) {
  const dir = join(server.talk, DIR, 'a');
  cpSync(resolve(DIR, 'a'), dir, { recursive: true });
  change(dir);
  return openDeck(browser, `${server.edit.url}${A}?${QUERY}`, A);
}

async function answer(page, label) {
  await page.waitFor(`!!document.querySelector('${DIALOG}[open]')`, 20000);
  const text = await page.evaluate(`document.querySelector('${DIALOG}').textContent`);
  const at = await page.evaluate(`(() => { const r = [...document.querySelectorAll('${DIALOG} button')].find((b) => b.textContent === ${JSON.stringify(label)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(page, at);
  return text;
}

test('a slide pasted into a session brings the file of trajectories of its backdrop, written again from its data, and the later edits of the page reach index.html', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const a = await deckA(browser, server);
  const text = await copySlide(a, BACKDROP);
  await a.close();
  const ann = await open(browser, sessionUrl(server.edit));
  await pasteSlides(ann, 'One', text);
  await pasted(ann);
  const { message } = await status(ann);
  await edit(ann, 0, 'p', ' typed');
  const after = await converge(server, [ann]);
  assert.match(after, /<p>First slide typed<\/p>/);
  assert.match(after, /data-trajectories="src\/backdrops\/path\.js"/);
  assert.deepEqual(media(server), ['src/backdrops/path.js']);
  const data = JSON.parse(/^Beeson\.trajectories\(([\s\S]*)\);?\s*$/.exec(readFileSync(resolve(DIR, 'a/data/path.js'), 'utf8').trim())[1]);
  assert.equal(readFileSync(join(server.talk, 'src/backdrops/path.js'), 'utf8'), `Beeson.trajectories(${JSON.stringify(data)});`);
  assert.ok(!message.includes('path.js'), message);
  assert.ok(!message.includes('..'), message);
  clean(ann, [PROBED]);
});

test('a picture over the limit of a session is not added by a paste, and the later edits of the page reach index.html', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const a = await deckA(browser, server, (dir) => writeFileSync(join(dir, 'figs/orbit.png'), Buffer.alloc(17 * MB)));
  const text = await copySlide(a, FILES);
  await a.close();
  const ann = await withMacrosOfA(await open(browser, sessionUrl(server.edit)));
  await pasteSlides(ann, 'One', text);
  await pasted(ann);
  const { message } = await status(ann);
  await edit(ann, 0, 'p', ' typed');
  const after = await converge(server, [ann]);
  assert.match(after, /<p>First slide typed<\/p>/);
  assert.match(after, /<img src="figs\/orbit\.png"/);
  assert.deepEqual(media(server), ['figures/shared.png', 'videos/clip.mp4', 'videos/clip.png']);
  assert.ok(message.includes('figs/orbit.png was not copied: orbit.png is larger than 16 MB, the largest file that can be sent to the others.'), message);
  clean(ann, [PROBED]);
});

test('a PDF figure pasted into a session carries its PDF into figures/, and data-pdf names it beside a PDF of the same name', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  mkdirSync(join(server.talk, 'figures'), { recursive: true });
  writeFileSync(join(server.talk, 'figures/plot.pdf'), '%PDF-1.4 another PDF of the talk');
  const a = await deckA(browser, server);
  const text = await copySlide(a, PDF);
  await a.close();
  const ann = await open(browser, sessionUrl(server.edit));
  await pasteSlides(ann, 'One', text);
  await pasted(ann);
  const after = await converge(server, [ann]);
  assert.equal((after.match(/data-pdf="figures\/plot-2\.pdf"/g) ?? []).length, 2, after);
  assert.deepEqual(media(server), ['figures/plot-2.pdf', 'figures/plot-dark.png', 'figures/plot-light.png', 'figures/plot.pdf']);
  assert.deepEqual(readFileSync(join(server.talk, 'figures/plot-2.pdf')), readFileSync(resolve(DIR, 'a/figs/plot.pdf')));
  clean(ann, [PROBED]);
});

test('a copy in a session', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const stat = await serve('.');
  t.after(() => stat.close());
  const server = await talk(t);
  mkdirSync(join(server.talk, 'media'));
  writeFileSync(join(server.talk, 'media/fig.png'), readFileSync(resolve('figures/figure-light.png')));
  writeFileSync(server.file, server.read().replace('<p>First slide</p>', '<p>First slide</p>\n  <img src="media/fig.png" alt="A figure">'));
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  await ann.waitFor(`${TEXT}.includes('media/fig.png')`);
  const ben = await open(browser, sessionUrl(server.edit), { name: 'Ben' });
  await converge(server, [ann, ben]);
  const text = await copySlide(ann, 'One');

  await t.test('names the deck by a hash of the key of the session', async () => {
    assert.ok(!text.includes(server.edit.key), text.slice(0, 300));
    const origin = ORIGIN(text);
    assert.match(origin.deck, /^http:\/\/127\.0\.0\.1:\d+\/session-[0-9a-z]+\/index\.html$/);
    assert.equal(origin.session, true);
    assert.equal(ORIGIN(await copySlide(ben, 'Two')).deck, origin.deck);
  });

  await t.test('is pasted by another page of the session at the same origin as a copy of the same deck', async () => {
    await pasteSlides(ben, 'Two', text);
    await pasted(ben);
    assert.equal(await ben.evaluate(`!!document.querySelector('${DIALOG}[open]')`), false);
    const after = await converge(server, [ann, ben]);
    assert.equal(after.match(/<img src="media\/fig\.png" alt="A figure">/g).length, 2);
    assert.equal((await status(ben)).message.includes('not copied'), false);
  });

  await t.test('asks a plain deck for the talk folder of the session that it was copied from, without its key', async (t) => {
    const b = await openDeck(browser, `${stat.origin}/${B}?${QUERY}`, B);
    t.after(() => b.close());
    await pasteSlides(b, FIRST_B, text);
    const asked = await answer(b, 'Paste Without Files');
    assert.ok(asked.includes('The images, videos, figures, and backdrops that you pasted are files in the talk folder of the session that you copied from.'), asked);
    assert.ok(!asked.includes(server.edit.key), asked);
    await pasted(b);
    const { message } = await status(b);
    assert.ok(message.endsWith('media/fig.png was not copied from the talk folder of the session that you copied from.'), message);
    assert.equal(b.errors.filter((e) => e.includes('session-')).length, 0, b.errors.join('\n'));
  });

  clean(ann);
  clean(ben);
});
