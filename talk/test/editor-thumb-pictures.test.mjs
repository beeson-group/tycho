import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { clean, converge, open, sessionUrl, TALK, talk } from './helpers/client.mjs';
import { click, press, type } from './helpers/editor.mjs';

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

const js = (v) => JSON.stringify(v);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const NAV = '.beeson-edit-nav .row .pic';
const TILES = '.beeson-edit-sorter .tile .pic';

const COUNTED = `(() => {
  window.written = 0;
  const write = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (...given) {
    window.written++;
    return write.apply(this, given);
  };
})();`;

const slidesWith = (pics, inside) => `[...document.querySelectorAll('${pics}')].flatMap((pic, i) => (pic.shadowRoot?.querySelector('${inside}') ? [i + 1] : []))`;
const live = (pics = NAV) => slidesWith(pics, '.beeson-thumb');
const pictured = (pics = NAV) => slidesWith(pics, 'img.beeson-picture');
const made = (pics = NAV) => slidesWith(pics, '.beeson-picture:not([data-old])');
const SETTLED = (alive) => `${js(alive)} === JSON.stringify(${live()}) && ${pictured()}.length + ${alive}.length === document.querySelectorAll('${NAV}').length && !document.querySelector('.beeson-edit-nav [data-due]')`;

const GRAY = `[...document.querySelectorAll('${NAV}')].map((pic) => { const canvas = document.createElement('canvas'); [canvas.width, canvas.height] = [24, 13]; const pen = canvas.getContext('2d'); pen.drawImage(pic.shadowRoot.querySelector('.beeson-picture'), 0, 0, 24, 13); const { data } = pen.getImageData(0, 0, 24, 13); return data.reduce((sum, v, i) => sum + (i % 4 < 3 ? v : 0), 0) / (24 * 13 * 3); })`;

const dataOf = (n) => `(() => { const img = document.querySelectorAll('${NAV}')[${n}].shadowRoot.querySelector('.beeson-picture'); const canvas = document.createElement('canvas'); [canvas.width, canvas.height] = [img.naturalWidth, img.naturalHeight]; const pen = canvas.getContext('2d'); pen.drawImage(img, 0, 0); return [...pen.getImageData(0, 0, canvas.width, canvas.height).data]; })()`;
const apart = (a, b) => a.filter((v, i) => Math.abs(v - b[i]) > 16).length;

async function load(t, { deck = 'test-deck.html', script = COUNTED, theme = 'dark', size = { width: 1600, height: 1000 } } = {}) {
  const page = await browser.newPage(size);
  t.after(() => page.close().catch(() => {}));
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: script });
  await page.goto(`${server.origin}/${deck}?edit&still&theme=${theme}&edit-platform=other#/2`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  return page;
}

async function settled(page, alive = []) {
  await page.waitFor(SETTLED(js(alive)), 30_000).catch(async (error) => {
    assert.deepEqual(await page.evaluate(live()), alive, 'the slides with a live copy in the Navigator after it has settled');
    throw error;
  });
}

const old = (page) => page.evaluate(`(document.querySelectorAll('${NAV}, ${TILES}').forEach((pic) => pic.shadowRoot?.querySelector('.beeson-picture')?.setAttribute('data-old', '')), true)`);
async function madeAgain(page, slides) {
  await page.waitFor(`${js(js(slides))} === JSON.stringify(${made()})`, 30_000).catch(async (error) => {
    assert.deepEqual(await page.evaluate(made()), slides, 'the slides with a new picture');
    throw error;
  });
  await settled(page);
  assert.deepEqual(await page.evaluate(made()), slides);
}
const sorter = (page) => page.evaluate(`window.BeesonEditor.exec('view.lightTable').then(() => true)`);


test('typing makes one picture per place after the pause, of the slide that is edited and of no other, and an undo gives the picture of before', async (t) => {
  const page = await load(t);
  await settled(page);
  const first = await page.evaluate(dataOf(2));
  await sorter(page);
  await sorter(page);
  const heading = '.reveal section.present h2';
  await click(page, heading);
  await click(page, heading, { count: 2 });
  await press(page, 'End');
  await settled(page);
  await old(page);
  const was = await page.evaluate('window.written');
  for (const letter of 'wider') {
    await type(page, letter);
    await sleep(350);
    assert.equal(await page.evaluate('window.written'), was, 'a picture is made between two letters');
  }
  await madeAgain(page, [3]);
  assert.equal(await page.evaluate('window.written'), was + 1, 'a picture is made for another slide, or for the Slide Sorter while it is closed');
  const edited = await page.evaluate(dataOf(2));
  assert.ok(apart(first, edited) > 20, 'the edit is not in the picture');
  await press(page, 'Escape');
  await page.evaluate('window.BeesonEditor.undo()');
  await page.waitFor(`document.querySelectorAll('${NAV}')[2].dataset.due !== undefined || ${live()}.includes(3)`);
  await settled(page);
  assert.ok(apart(first, await page.evaluate(dataOf(2))) < 5, 'the picture after the undo is not that of before');
  assert.deepEqual(await page.evaluate(made()), [3]);
  assert.deepEqual(page.errors, []);
});


test('a change of many slides that arrives at once is in the picture of each of them and of no other', async (t) => {
  const box = (n, color) => `\n<section>\n  <h2>Box ${n}</h2>\n  <div style="width: 1500px; height: 700px; background: ${color}"></div>\n</section>\n`;
  const boxes = Array.from({ length: 12 }, (_, i) => i + 1);
  const server = await talk(t, { deck: TALK.replace('\n</div>\n</div>', `${boxes.map((n) => box(n, 'black')).join('')}$&`) });
  const page = await open(browser, sessionUrl(server.edit), { script: COUNTED });
  t.after(() => page.close().catch(() => {}));
  await converge(server, [page]);
  await settled(page);
  await old(page);
  const changed = boxes.filter((n) => n % 6);
  writeFileSync(server.file, changed.reduce((text, n) => text.replace(box(n, 'black'), box(n, 'white')), server.read()));
  await page.waitFor(`document.querySelectorAll('.slides div[style*="white"]').length === ${changed.length}`);
  await madeAgain(page, changed.map((n) => n + 2));
  const grays = await page.evaluate(GRAY);
  assert.deepEqual(boxes.filter((n) => grays[n + 1] > 100), changed, `the grays ${grays.map(Math.round)} of the pictures`);
  clean(page);
});

