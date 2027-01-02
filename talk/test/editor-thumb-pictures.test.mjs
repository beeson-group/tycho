import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { launch as launchDriver, serve } from '../scripts/webdriver.mjs';
import { front } from './helpers/apply.mjs';
import { C, clean, converge, open, sessionUrl, show, TALK, talk } from './helpers/client.mjs';
import { center, click, frames, LIVE_THUMBS, press, type } from './helpers/editor.mjs';
import { firefoxSkip } from './helpers/firefox.mjs';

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
const SLIDES = `[...document.querySelectorAll('.reveal:not(.beeson-peek) .slides > section')]`;
const SWITCH = `(document.querySelector('.theme-switch').click(), true)`;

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
const numbers = (page) => page.evaluate(`${SLIDES}.map((_, i) => i + 1)`);
const sorter = (page) => page.evaluate(`window.BeesonEditor.exec('view.lightTable').then(() => true)`);
const FILLED = '.beeson-thumb, .beeson-picture';
async function opened(page, alive = []) {
  await sorter(page);
  await page.waitFor(`${js(js(alive))} === JSON.stringify(${live(TILES)}) && [...document.querySelectorAll('${TILES}:not([data-away])')].every((pic) => pic.shadowRoot?.querySelector('.beeson-thumb, img.beeson-picture'))`, 30_000);
  await settled(page, alive);
}

async function layersOf(page) {
  await page.send('DOM.enable');
  const told = page.next('LayerTree.layerTreeDidChange', 10_000);
  await page.send('LayerTree.enable');
  await page.evaluate(`new Promise((done) => { const box = document.createElement('div'); box.style.cssText = 'position: fixed; left: 0; top: 0; width: 9px; height: 9px; background: red; will-change: transform'; document.body.append(box); requestAnimationFrame(() => requestAnimationFrame(() => { box.remove(); done(true); })); })`);
  let { layers } = await told;
  const next = page.next('LayerTree.layerTreeDidChange', 1000).then((e) => e.layers, () => layers);
  await frames(page);
  layers = await next;
  await page.send('LayerTree.disable');
  return layers.length;
}

const LOOKS = (shots, rects) => `(async () => {
  const [across, down] = [48, 27];
  const grays = await Promise.all(${js(shots)}.map(async (shot) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + shot;
    await image.decode();
    return ${js(rects)}.map(([x, y, w, h]) => {
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = [Math.floor(w) - 8, Math.floor(h) - 8];
      const pen = canvas.getContext('2d');
      pen.drawImage(image, -Math.round(x) - 4, -Math.round(y) - 4);
      const { data } = pen.getImageData(0, 0, canvas.width, canvas.height);
      const sums = new Float64Array(across * down), counts = new Float64Array(across * down);
      for (let i = 0; i < data.length; i += 4) {
        const at = (i / 4) % canvas.width, line = Math.floor(i / 4 / canvas.width);
        const block = Math.floor((line * down) / canvas.height) * across + Math.floor((at * across) / canvas.width);
        sums[block] += (data[i] + data[i + 1] + data[i + 2]) / 3;
        counts[block]++;
      }
      return [...sums].map((sum, i) => sum / counts[i]);
    });
  }));
  return grays[0].map((was, n) => {
    const apart = was.map((gray, i) => Math.abs(gray - grays[1][n][i]));
    const mean = (all) => all.reduce((a, b) => a + b, 0) / all.length;
    return { slide: n + 1, light: [mean(was), mean(grays[1][n])], apart: mean(apart), most: Math.max(...apart) };
  });
})()`;

test('no live copy is left in the Navigator and the Slide Sorter once the thumbnails have settled, and the pictures add no layer', async (t) => {
  const page = await load(t);
  await settled(page);
  const slides = await page.evaluate(`${SLIDES}.length`);
  assert.equal(await page.evaluate(`${pictured()}.length`), slides);
  assert.ok(await page.evaluate(`[...document.querySelectorAll('${NAV}')].every((pic) => { const img = pic.shadowRoot.querySelector('img'); return img.alt === '' && img.complete && img.naturalWidth === Math.round(pic.clientWidth * devicePixelRatio); })`), 'a picture has an accessible name, or another size than the thumbnail');
  const withPictures = await layersOf(page);
  await page.evaluate(`(document.head.append(Object.assign(document.createElement('style'), { id: 'hide', textContent: '${NAV} { visibility: hidden; }' })), true)`);
  await frames(page);
  const without = await layersOf(page);
  assert.ok(withPictures <= without + 1, `${withPictures} layers with the pictures and ${without} without them`);
  await page.evaluate(`(document.querySelector('#hide').remove(), true)`);
  await opened(page);
  await old(page);
  await sorter(page);
  await opened(page);
  assert.deepEqual(await page.evaluate(`[${made()}, ${made(TILES)}]`), [[], []], 'the slides with a new picture after the second opening of the Slide Sorter');
  assert.deepEqual(page.errors, []);
});

const NEVER_IDLE = `(() => {
  const ask = window.requestIdleCallback;
  window.requestIdleCallback = (use, options) => (options?.timeout ? ask.call(window, use, options) : 0);
})();`;
const again = (n) => `(${SLIDES}[${n}].querySelector('h2').append(' again'), true)`;

test('the pictures are made when the browser gives no idle callback by itself, and an edit is drawn also while the Navigator is closed', async (t) => {
  const page = await load(t, { script: NEVER_IDLE });
  await settled(page);
  await old(page);
  await page.evaluate(again(2));
  await madeAgain(page, [3]);
  const drawn = `+document.querySelectorAll('${NAV}')[3].dataset.drawn`;
  const before = await page.evaluate(drawn);
  const toggle = () => page.evaluate(`window.BeesonEditor.exec('view.navigator').then(() => true)`);
  await toggle();
  await page.evaluate(again(3));
  await page.waitFor(`${drawn} > ${before}`, 10_000);
  await toggle();
  clean(page);
});

test('the Slide Sorter leaves no live copy in the Navigator when it is closed before its pictures are made', async (t) => {
  const page = await load(t);
  await settled(page);
  await page.evaluate(`(window.acting = setInterval(() => dispatchEvent(new Event('scroll')), 300), dispatchEvent(new Event('scroll')))`);
  await sorter(page);
  await page.waitFor(`${live()}.length > 0`);
  await sorter(page);
  const was = await page.evaluate('window.written');
  await page.evaluate('(clearInterval(window.acting), true)');
  await settled(page);
  assert.equal(await page.evaluate('window.written'), was);
  assert.deepEqual(page.errors, []);
});

test('a figure is drawn into a picture from twice the pixels at which it is displayed, and not from those of the whole slide', async (t) => {
  const page = await load(t, {
    script: `${COUNTED}(() => {
      window.reduced = [];
      const reduce = window.createImageBitmap;
      window.createImageBitmap = (image, { resizeWidth, resizeHeight }) => (window.reduced.push([resizeWidth, resizeHeight]), reduce(image, { resizeWidth, resizeHeight, resizeQuality: 'high' }));
    })();`,
  });
  await settled(page);
  await page.evaluate(`(window.Reveal.slide(${SLIDES}.findIndex((slide) => slide.querySelector('img.for-dark'))), true)`);
  await frames(page);
  const figure = await page.evaluate(`(() => { const img = document.querySelector('.reveal section.present img.for-dark'); return [img.offsetWidth, img.offsetHeight]; })()`);
  await opened(page);
  const scale = await page.evaluate(`(2 * devicePixelRatio * Math.max(...['${NAV}', '${TILES}'].map((pics) => document.querySelector(pics).clientWidth))) / parseFloat(document.querySelector('.reveal .slides').style.width)`);
  const want = figure.map((length) => length * scale);
  const reduced = await page.evaluate('window.reduced');
  assert.ok(want[0] > 20 && reduced.some((size) => size.every((length, i) => Math.abs(length - want[i]) <= 2)), `a figure displayed at ${want.map((v) => v / 2)} pixels is reduced to none of ${JSON.stringify(reduced)}`);
  assert.deepEqual(page.errors, []);
});

test('the Slide Sorter has no blank tile when it is opened right after the first picture is made', async (t) => {
  const page = await load(t, {
    deck: 'test-deck-3d.html',
    script: `${COUNTED}(() => {
      const look = () => {
        if (!window.BeesonEditor || !${pictured()}.length) return setTimeout(look, 2);
        window.early = ${pictured()};
        window.opened = window.BeesonEditor.exec('view.lightTable').then(() => ${slidesWith(TILES, FILLED)});
      };
      look();
    })();`,
  });
  await page.waitFor('window.opened');
  const early = await page.evaluate('window.early');
  assert.ok(early.length < 8, 'all pictures were made before the Slide Sorter was opened, and the case is not checked');
  assert.deepEqual(await page.evaluate('window.opened'), await numbers(page));
  assert.deepEqual(page.errors, []);
});

test('the Slide Sorter has no blank tile when it is first opened right after a switch of the theme', async (t) => {
  const page = await load(t);
  await settled(page);
  const filled = await page.evaluate(`new Promise((done) => {
    new MutationObserver(() => window.BeesonEditor.exec('view.lightTable').then(() => done(${slidesWith(TILES, FILLED)}))).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    ${SWITCH};
  })`);
  assert.deepEqual(filled, await numbers(page));
  assert.deepEqual(page.errors, []);
});

test('a scroll of the Slide Sorter right after its opening draws no live copy, leaves no tile blank, and is followed by the pictures', async (t) => {
  const page = await load(t, { size: { width: 1000, height: 600 } });
  await settled(page);
  await sorter(page);
  await page.waitFor(`${live(TILES)}.length && !document.querySelector('.beeson-edit-nav [data-due]')`);
  const { most, drawn, blank } = await page.evaluate(`(async () => {
    const box = document.querySelector('${TILES}').closest('.groups');
    const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    const counted = () => [...document.querySelectorAll('${NAV}')].reduce((sum, pic) => sum + Number(pic.dataset.drawn), 0);
    const most = box.scrollHeight - box.clientHeight;
    box.scrollTop = 1;
    await frame();
    const was = counted();
    let blank = 0;
    for (let k = 1; k <= 40; k++) {
      box.scrollTop = (k * most) / 40;
      await frame();
      await frame();
      const seen = box.getBoundingClientRect();
      blank += [...box.querySelectorAll('.pic')].filter((pic) => {
        const r = pic.getBoundingClientRect();
        return r.bottom > seen.top && r.top < seen.bottom && !pic.shadowRoot?.querySelector('${FILLED}');
      }).length;
    }
    return { most, drawn: counted() - was, blank };
  })()`);
  assert.ok(most > 600, 'the tiles do not fill two windows');
  assert.deepEqual({ drawn, blank }, { drawn: 0, blank: 0 });
  await page.waitFor(`[...document.querySelectorAll('${TILES}:not([data-away])')].every((pic) => pic.shadowRoot.querySelector('img.beeson-picture'))`, 30_000);
});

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

test('an edit while the Navigator is closed is in its picture when it is opened again, and no thumbnail is blank', async (t) => {
  const page = await load(t);
  await settled(page);
  const toggle = () => page.evaluate(`window.BeesonEditor.exec('view.navigator').then(() => true)`);
  await toggle();
  await sorter(page);
  await frames(page);
  await old(page);
  await page.evaluate(`(${SLIDES}[2].querySelector('h2').append(' again'), true)`);
  await page.waitFor(`${made(TILES)}.includes(3)`, 30_000);
  await sorter(page);
  await toggle();
  assert.deepEqual(await page.evaluate(slidesWith(NAV, FILLED)), await numbers(page));
  assert.ok((await page.evaluate(made())).includes(3));
  assert.deepEqual(page.errors, []);
});

test('a switch of the theme and a new name of a chapter are in the picture of every slide that shows them', async (t) => {
  const page = await load(t);
  await settled(page);
  await old(page);
  assert.ok((await page.evaluate(GRAY)).every((v) => v < 100), 'a picture of the dark theme is light');
  await page.evaluate(SWITCH);
  await madeAgain(page, await numbers(page));
  assert.ok((await page.evaluate(GRAY)).every((v) => v > 155), 'a picture of the light theme is dark');
  await old(page);
  const texts = `${SLIDES}.map((slide) => slide.textContent)`;
  const before = await page.evaluate(texts);
  await page.evaluate(`window.BeesonEditor.exec('slide.renameSection', { head: ${SLIDES}[1], text: 'Another name' }).then(() => true)`);
  await sleep(500);
  const changed = (await page.evaluate(texts)).flatMap((text, i) => (text === before[i] ? [] : [i + 1]));
  assert.ok(changed.length > 2, `the name is on the slides ${changed} only, and the case is not checked`);
  await madeAgain(page, changed);
  assert.deepEqual(page.errors, []);
});

test('a picture that is being made while the theme is switched does not show the theme of before', async (t) => {
  const page = await load(t, { script: `${COUNTED}{
    const write = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, ...given) {
      return write.call(this, (blob) => Promise.resolve(window.held).then(() => done(blob)), ...given);
    };
  }` });
  await settled(page);
  await old(page);
  const at = await page.evaluate(`${SLIDES}.findIndex((slide) => !slide.querySelector('.backdrop, canvas, tycho-viewer, .tikz, .plot, .surface, .bundle, video, img'))`);
  assert.ok(at >= 0, 'no slide follows the theme by its styles alone, and the case is not checked');
  await page.evaluate(`(() => {
    window.held = new Promise((go) => (window.release = go));
    window.written = 0;
    ${SLIDES}[${at}].querySelector('h2').append(' again');
  })()`);
  await page.waitFor('window.written > 0', 30_000);
  await page.evaluate(SWITCH);
  await page.waitFor(`document.querySelectorAll('${NAV}')[${at}].shadowRoot.querySelector('.beeson-thumb').dataset.theme === 'light'`);
  await page.evaluate('(window.release(), true)');
  await madeAgain(page, await numbers(page));
  assert.ok((await page.evaluate(GRAY))[at] > 155, `the picture of slide ${at + 1} is dark`);
  assert.deepEqual(page.errors, []);
});

for (const [status, alive] of [[503, [1]], [404, []]]) {
  test(`a font whose first request is answered with ${status} is in the later pictures`, async (t) => {
    const words = (text) => `<p style="font: 90px OwnFace">${text} of the talk</p>`;
    const style = '<style>@font-face { font-family: OwnFace; src: url("theme/vendor/latin-modern/latin-modern-roman-400-italic.woff2"); }</style>';
    const { edit } = await talk(t, { deck: TALK.replace('</head>', `${style}</head>`).replace('<p>First slide</p>', words('A font')).replace('<p>Second slide</p>', words('The same font')) });
    const second = [];
    for (const failing of [false, true]) {
      const page = await open(browser, sessionUrl(edit), { name: failing ? 'Ana' : 'Ben', script: `${COUNTED}{
        const ask = window.fetch;
        window.refused = 0;
        window.fetch = (url, ...given) => (${failing} && String(url).includes('roman-400-italic') && !window.refused++ ? Promise.resolve(new Response('', { status: ${status} })) : ask(url, ...given));
      }` });
      t.after(() => page.close().catch(() => {}));
      await settled(page, failing ? alive : []);
      if (failing) assert.ok(await page.evaluate('window.refused') > 1, 'the font is not asked for again');
      second.push(await page.evaluate(dataOf(1)));
    }
    assert.ok(apart(...second) < 5, `${apart(...second)} values of the second picture are not those with the font`);
  });
}

test('a live copy stays in the Navigator after an error while its figures are measured', async (t) => {
  const page = await load(t, { script: `${COUNTED}{
    const styles = window.getComputedStyle;
    window.getComputedStyle = (el, ...given) => {
      if (el.localName === 'img' && el.getRootNode() instanceof ShadowRoot) throw new Error('no styles');
      return styles(el, ...given);
    };
  }` });
  const figures = await page.evaluate(`${SLIDES}.flatMap((slide, i) => (slide.querySelector('img') ? [i + 1] : []))`);
  assert.ok(figures.length);
  await settled(page, figures);
  assert.deepEqual(page.errors, []);
});

test('a script of the page finds no frame of its own while the pictures are made', async (t) => {
  const page = await load(t, { script: `${COUNTED}{
    window.found = 0;
    const write = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...given) {
      window.found += document.querySelectorAll('iframe').length;
      return write.apply(this, given);
    };
    if (window === top) addEventListener('DOMContentLoaded', () => new MutationObserver((records) => {
      window.found += records.flatMap((r) => [...r.addedNodes]).filter((node) => node.localName === 'iframe').length;
    }).observe(document, { childList: true, subtree: true }), { once: true });
  }` });
  await settled(page);
  assert.ok(await page.evaluate('window.written') > 0);
  assert.equal(await page.evaluate('window.found'), 0);
});

test('a slide that waits for its picture is drawn again after a change of the styles, and no picture shows the styles of before', async (t) => {
  const page = await load(t);
  await settled(page);
  await old(page);
  const marked = (color) => `.reveal .slides::after { content: ''; position: absolute; left: 0; top: 0; z-index: 99; width: 100px; height: 100px; background: ${color}; }`;
  const waiting = await page.evaluate(`(() => {
    window.acting = setInterval(() => dispatchEvent(new Event('scroll')), 100);
    dispatchEvent(new Event('scroll'));
    document.head.append(Object.assign(document.createElement('style'), { id: 'mark', textContent: ${js(marked('rgb(255, 0, 0)'))} }));
    return window.written;
  })()`);
  await page.evaluate(SWITCH);
  await page.waitFor(`${live()}.length === ${SLIDES}.length && !document.querySelector('.beeson-edit-nav [data-due]')`, 30_000);
  await page.evaluate(`(document.querySelector('#mark').textContent = ${js(marked('rgb(0, 0, 255)'))}, true)`);
  await sleep(500);
  assert.equal(await page.evaluate('window.written'), waiting, 'a picture is made before the styles are changed');
  await page.evaluate('(clearInterval(window.acting), true)');
  await madeAgain(page, await numbers(page));
  const colors = await page.evaluate(`[...document.querySelectorAll('${NAV}')].map((pic) => { const canvas = document.createElement('canvas'); [canvas.width, canvas.height] = [1, 1]; const pen = canvas.getContext('2d'); pen.drawImage(pic.shadowRoot.querySelector('.beeson-picture'), -2, -2); return [...pen.getImageData(0, 0, 1, 1).data].join(' '); })`);
  assert.deepEqual(colors, colors.map(() => '0 0 255 255'));
  assert.deepEqual(page.errors, []);
});

const BLUE = {
  png: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64'),
  svg: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><rect width="900" height="900" fill="#00f"/></svg>',
};
const COLOR = `(() => { const canvas = document.createElement('canvas'); [canvas.width, canvas.height] = [1, 1]; const pen = canvas.getContext('2d'); pen.drawImage(document.querySelector('${NAV}').shadowRoot.querySelector('.beeson-picture, .beeson-thumb img'), -20, -20); return [...pen.getImageData(0, 0, 1, 1).data].join(' '); })()`;
for (const kind of ['png', 'svg']) {
  test(`a displayed ${kind} figure stays in the thumbnail of its slide after an edit when its file is gone, e.g. while another person renames it`, async (t) => {
    const server = await talk(t, { deck: TALK.replace('<p>First slide</p>', `<img src="figures/blue.${kind}" alt="" style="position: absolute; left: 0; top: 0; width: 900px">`) });
    const figure = join(server.talk, `figures/blue.${kind}`);
    mkdirSync(dirname(figure), { recursive: true });
    writeFileSync(figure, BLUE[kind]);
    const page = await open(browser, sessionUrl(server.edit), { script: COUNTED });
    t.after(() => page.close().catch(() => {}));
    await settled(page);
    assert.equal(await page.evaluate(COLOR), '0 0 255 255');
    rmSync(figure);
    await old(page);
    await page.evaluate(`window.BeesonEditor.doc.setTag(${SLIDES}[0].querySelector('h2'), { style: { width: '300px' } }, 'resize')`);
    await page.waitFor(`document.querySelector('${NAV}').shadowRoot.querySelector(':is(.beeson-picture:not([data-old]), .beeson-thumb)')`);
    await settled(page);
    assert.equal(await page.evaluate(COLOR), '0 0 255 255');
    clean(page);
  });
}

test('an SVG without a width and a height that was just dropped on a slide is in its thumbnail', async (t) => {
  const page = await load(t);
  await settled(page);
  await old(page);
  await page.evaluate(`((svg) => {
    const image = Object.assign(new Image(), { src: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })) });
    image.style.cssText = 'position: absolute; left: 0; top: 0; width: 900px';
    ${SLIDES}[0].append(image);
  })(${js(BLUE.svg.replace('width="900" height="900"', 'viewBox="0 0 900 900"'))})`);
  await page.waitFor(`document.querySelector('${NAV}').shadowRoot.querySelector('.beeson-picture:not([data-old])')`);
  await settled(page);
  assert.equal(await page.evaluate(COLOR), '0 0 255 255');
  assert.deepEqual(page.errors, []);
});

test('an edit of another person is in the picture of its slide and of no other', async (t) => {
  const server = await talk(t);
  const [ana, ben] = [await open(browser, sessionUrl(server.edit), { name: 'Ana', script: COUNTED }), await open(browser, sessionUrl(server.edit), { name: 'Ben' })];
  t.after(() => Promise.all([ana, ben].map((page) => page.close().catch(() => {}))));
  await converge(server, [ana, ben]);
  await front(ana);
  await settled(ana);
  await old(ana);
  await show(ben, 'Two');
  const heading = '.reveal section.present h2';
  await click(ben, heading);
  await click(ben, heading, { count: 2 });
  await press(ben, 'End');
  await type(ben, ' again');
  await press(ben, 'Escape');
  await converge(server, [ana, ben]);
  await front(ana);
  assert.equal(await ana.evaluate(`${SLIDES}[1].querySelector('h2').textContent`), 'Two again');
  await madeAgain(ana, [2]);
  clean(ana);
  clean(ben);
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

test('no picture is made while the Navigator is scrolled, during the show, or while an element is dragged, and all are made afterwards', async (t) => {
  const page = await load(t);
  await settled(page);
  const slides = await numbers(page);
  const mouse = (kind, x, y, more = {}) => page.send('Input.dispatchMouseEvent', { type: kind, x, y, ...more });
  const quiet = async (what, during) => {
    await old(page);
    const was = await page.evaluate('window.written');
    await page.evaluate(SWITCH);
    await during();
    assert.equal(await page.evaluate('window.written'), was, `a picture is made during ${what}`);
  };
  const list = await center(page, '.beeson-edit-nav .rows');
  await mouse('mouseWheel', list.x, list.y, { deltaX: 0, deltaY: 40 });
  await quiet('a scroll', async () => {
    for (let k = 0; k < 20; k++) {
      await mouse('mouseWheel', list.x, list.y, { deltaX: 0, deltaY: k < 10 ? 60 : -60 });
      await sleep(100);
    }
  });
  await madeAgain(page, slides);

  await page.evaluate(`(window.BeesonEditor.exec('file.present'), true)`);
  await page.waitFor(`!!document.querySelector('.beeson-edit-show')`);
  await quiet('the show', () => sleep(2000));
  await press(page, 'Escape');
  await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
  await madeAgain(page, slides);

  const at = await center(page, '.reveal section.present h2');
  await click(page, at);
  await mouse('mousePressed', at.x, at.y, { button: 'left', buttons: 1, clickCount: 1 });
  for (let k = 1; k < 5; k++) await mouse('mouseMoved', at.x + 5 * k, at.y, { button: 'left', buttons: 1 });
  await quiet('a drag', () => sleep(2000));
  await mouse('mouseReleased', at.x + 20, at.y, { button: 'left', clickCount: 1 });
  await madeAgain(page, slides);
});

test('a slide with a page in a frame and a slide with a missing file keep their live copy, and all slides keep it when no picture can be written', async (t) => {
  const page = await load(t);
  await page.evaluate(`(${SLIDES}[3].append(Object.assign(document.createElement('iframe'), { srcdoc: 'A page' })), ${SLIDES}[4].append(Object.assign(document.createElement('img'), { src: 'figures/none.png' })), true)`);
  await settled(page, [4, 5]);
  await opened(page, [4, 5]);
  await sorter(page);
  await page.evaluate(`(${SLIDES}[3].querySelector('iframe').remove(), ${SLIDES}[4].lastElementChild.remove(), true)`);
  await settled(page);

  const failing = await load(t, { script: `${LIVE_THUMBS}${COUNTED}` });
  await failing.waitFor(`window.written >= ${SLIDES}.length`, 30_000);
  await sleep(300);
  assert.deepEqual(await failing.evaluate(live()), await numbers(failing));
  assert.deepEqual(await failing.evaluate(pictured()), []);
  assert.deepEqual(failing.errors, []);
});

const MORE = `(() => {
  const at = (n, html) => ${SLIDES}[n].insertAdjacentHTML('beforeend', html);
  document.head.insertAdjacentHTML('beforeend', '<style>@font-face { font-family: OwnFace; src: url("theme/vendor/latin-modern/latin-modern-roman-400-italic.woff2"); } .own-paint { position: absolute; left: 1000px; top: 150px; width: 300px; height: 500px; background: var(--paint) center / cover teal; }</style>');
  at(1, '<p style="font-family: OwnFace; font-size: 90px; position: absolute; left: 200px; top: 100px">A font of the talk</p>');
  at(4, '<img src="figures/figure-light.png" style="position: absolute; left: 900px; top: 200px; width: 700px; height: 300px; object-fit: cover">');
  at(5, '<div style="position: absolute; left: 1000px; top: 150px; width: 700px; height: 500px; background: url(figures/figure-light.png) center / 60% no-repeat teal"></div>');
  at(6, '<div style="position: absolute; left: 900px; top: 100px; width: 600px"><img src="theme/vendor/agent-icons/agent.svg"></div>');
  at(8, '<img class="white-figure" src="theme/vendor/agent-icons/agent.svg" style="position: absolute; left: 900px; top: 100px; right: 200px">');
  at(9, '<div class="own-paint" style="--paint: url(figures/figure-light.png)"></div><div class="own-paint" style="--paint: url( &#39;figures/figure-light.png&#39; ); left: 1400px"></div>');
  for (const [n, file] of [[10, 'figures/figure-light.png'], [11, 'theme/vendor/agent-icons/agent.svg']]) {
    at(n, '<div class="figure-box" style="position: absolute; left: 900px; top: 100px; width: 300px; height: 800px"><img src="' + file + '"></div>');
    at(n, '<img src="' + file + '" style="position: absolute; left: 1300px; top: 100px; width: 300px; height: 800px">');
  }
  return document.fonts.load('90px OwnFace').then(() => true);
})()`;

const PHONE = { width: 390, height: 844, mobile: true, scale: 2 };
const ALIKE = [
  { deck: 'test-deck.html', theme: 'dark', more: MORE },
  { deck: 'test-deck.html', theme: 'light', more: MORE },
  { deck: 'test-deck-3d.html', theme: 'dark' },
  { deck: 'test-deck-3d.html', theme: 'light' },
  { deck: 'test-deck.html', theme: 'dark', on: 'a phone', size: PHONE },
  { deck: 'test-deck.html', theme: 'light', more: MORE, on: 'Firefox', skip: firefoxSkip() },
];

async function loadInFirefox(t, { deck, script, theme }) {
  const driver = await launchDriver('firefox');
  t.after(() => driver.close());
  const folder = mkdtempSync(join(tmpdir(), 'tycho-talk-pictures-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const scripted = join(folder, deck);
  writeFileSync(scripted, readFileSync(deck, 'utf8').replace('<head>', `<head><script>${script}</script>`));
  const site = await serve('.', { placed: (path) => (path.endsWith(deck) ? scripted : path) });
  t.after(() => site.close());
  const page = driver.newPage();
  await page.goto(`${site.origin}/${deck}?edit&still&theme=${theme}&edit-platform=other#/2`);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)', 60_000);
  return page;
}

for (const { deck, theme, more = 'true', on = 'a desktop', size, skip = false } of ALIKE) {
  test(`the pictures of ${deck} look like the live copies in the ${theme} theme on ${on}, with its backdrops, videos, figures, code, surfaces, and scenes`, { skip }, async (t) => {
    const shots = [];
    let rects;
    for (const script of [LIVE_THUMBS, COUNTED]) {
      const page = await (on === 'Firefox' ? loadInFirefox(t, { deck, script, theme }) : load(t, { deck, script, theme, size }));
      await page.evaluate(more);
      const slides = await numbers(page);
      if (script === COUNTED) await opened(page);
      else {
        await sorter(page);
        await sleep(1500);
        await page.waitFor(`${live()}.length === ${slides.length} && !document.querySelector('.beeson-edit-nav [data-due]')`, 30_000);
      }
      rects = await page.evaluate(`[...document.querySelectorAll('${TILES}')].map((pic) => pic.getBoundingClientRect()).filter((r) => r.bottom < document.querySelector('.beeson-edit-sorter .bar').getBoundingClientRect().top).map((r) => [r.left, r.top, r.width, r.height].map((v) => v * devicePixelRatio))`);
      assert.ok(rects.length === slides.length || (size === PHONE && rects.length > 2), 'a tile is out of view, and its slide is not checked');
      shots.push((await page.screenshot()).toString('base64'));
      if (script === COUNTED) {
        const looks = await page.evaluate(LOOKS(shots, rects));
        const rounded = looks.map(({ slide, light, apart: mean, most }) => `slide ${slide}: gray ${light.map((v) => v.toFixed(1)).join(' and ')}, apart ${mean.toFixed(2)}, at most ${most.toFixed(0)}`);
        t.diagnostic(rounded.join('\n'));
        assert.deepEqual(rounded.filter((_, i) => looks[i].apart > 4 || looks[i].most > 60), []);
      }
      assert.deepEqual(page.errors, []);
    }
  });
}
