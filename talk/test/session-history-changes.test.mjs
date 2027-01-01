import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { clean, converge, HISTORY_KEY, open, sessionUrl, TALK, talk } from './helpers/client.mjs';
import { frames, LIVE_THUMBS, press } from './helpers/editor.mjs';
import { crafted, HELD, MIN, named, nameNow, openPane, openPoint, PANE, SHOWN, tapOn } from './helpers/history.mjs';

const COUNT = 40;
const ITEMS = 30;
const ROWS = `[...document.querySelectorAll('${PANE} .list .change')]`;
const LISTED = `document.querySelector('${PANE} .list')`;
const DRAWN = `[...document.querySelectorAll('${PANE} .list .change .pic')].filter((p) => p.shadowRoot?.querySelectorAll('li').length === ${ITEMS})`;
const DRAWN_IN_VIEW = `((box) => ${ROWS}.every((r) => { const b = r.getBoundingClientRect(); return b.bottom <= box.top || b.top >= box.bottom || ${DRAWN}.includes(r.querySelector('.pic')); }))(${LISTED}.getBoundingClientRect())`;

function changedTalk() {
  const slide = (n) => `<section>\n  <h2>Slide ${n}</h2>\n  <ul>${Array.from({ length: ITEMS }, (_, i) => `<li>Item ${i}</li>`).join('')}</ul>\n</section>\n\n`;
  const at = TALK.indexOf('</div>\n</div>');
  const base = TALK.slice(0, at) + Array.from({ length: COUNT }, (_, n) => slide(n)).join('') + TALK.slice(at);
  const patches = Array.from({ length: COUNT }, (_, n) => base.indexOf(`<h2>Slide ${n}<`) + `<h2>Slide ${n}`.length).map((start) => ({ start, end: start, text: 'x' }));
  const text = patches.reduceRight((t, p) => t.slice(0, p.start) + p.text + t.slice(p.start), base);
  const time = Date.now() - 60 * MIN;
  const lines = [
    { kind: 'base', time, text: base },
    { kind: 'version', id: 'v0', time, authors: [], slides: [], patches: [], marks: [], start: true },
    { kind: 'version', id: 'v1', time: time + 30 * MIN, authors: ['pa'], slides: patches.map((_, n) => n + 3), patches, marks: patches.map((p, n) => ({ start: p.start + n, end: p.start + n + 1, author: 'pa' })) },
  ];
  return { jsonl: `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, text };
}

async function listed(t) {
  const server = await crafted(t, changedTalk(), HELD);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann', script: LIVE_THUMBS });
  await converge(server, [ann]);
  await openPane(ann);
  await ann.waitFor(`${ROWS}.length === ${COUNT} && ${DRAWN_IN_VIEW}`, 60_000);
  return ann;
}

async function scrolledThrough(page) {
  for (let k = 1; k <= COUNT; k++) {
    await page.evaluate(`(${ROWS}[${k} % ${COUNT}].scrollIntoView({ block: 'nearest' }), true)`);
    await page.waitFor(DRAWN_IN_VIEW, 60_000);
  }
}

const COLORS = ['bg', 'text', 'subtle', 'muted', 'line', 'violet', 'accent'];
const colorsOf = (el) => `${JSON.stringify(COLORS)}.map((c) => getComputedStyle(${el}).getPropertyValue('--' + c)).join()`;

const slide = (heading, attributes = '') => `<section${attributes}>\n  <h2>${heading}</h2>\n</section>`;

async function started(t, more, size = {}) {
  const server = await talk(t, { deck: TALK.replace('</div>\n</div>', `${more}\n\n</div>\n</div>`), env: HELD });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann', script: LIVE_THUMBS, ...size });
  await converge(server, [ann]);
  await nameNow(ann, 'Start');
  const write = (from, to) => {
    assert.ok(server.read().includes(from));
    writeFileSync(server.file, server.read().replace(from, to));
  };
  const shown = (rows) => ann.waitFor(`JSON.stringify(${ROWS}.map((r) => [r.querySelector('.kind').textContent, r.querySelector('.name').textContent, r.querySelector('.what').textContent, r.querySelector('.pic').shadowRoot?.querySelector('h2')?.textContent])) === ${JSON.stringify(JSON.stringify(rows.map(([kind, number, title]) => [kind, `Slide ${number}`, title, title])))}`, 60_000);
  return { server, ann, write, shown };
}

const PAINTED = `new Promise((done) => requestAnimationFrame(() => {
  const paint = new MessageChannel();
  paint.port1.onmessage = () => done(true);
  paint.port2.postMessage(0);
}))`;

async function styledIn(page, run) {
  await page.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories: ['devtools.timeline'] } });
  await run();
  const ended = page.next('Tracing.tracingComplete');
  await page.send('Tracing.end');
  const { stream } = await ended;
  let text = '';
  for (let eof = false; !eof;) {
    const part = await page.send('IO.read', { handle: stream, size: 1 << 20 });
    text += part.base64Encoded ? Buffer.from(part.data, 'base64').toString('utf8') : part.data;
    eof = part.eof;
  }
  return JSON.parse(text).traceEvents.filter((e) => e.name === 'UpdateLayoutTree' && 'elementCount' in e.args).reduce((n, e) => n + e.args.elementCount, 0);
}

test('only the pictures in view of the list of changed slides are styled when History opens, and no row moves when the list is scrolled', { timeout: 300_000 }, async (t) => {
  const ann = await listed(t);
  await scrolledThrough(ann);
  await ann.waitFor(`${DRAWN}.length === ${COUNT}`, 60_000);
  const opened = async () => {
    await press(ann, HISTORY_KEY);
    await ann.waitFor(`!(${SHOWN})`);
    await frames(ann);
    return styledIn(ann, async () => {
      await press(ann, HISTORY_KEY);
      await ann.waitFor(SHOWN);
      await frames(ann);
      await ann.evaluate(PAINTED);
    });
  };
  const styled = await opened();
  const out = await ann.evaluate(`(() => { const box = document.querySelector('${PANE} .list').getBoundingClientRect(); return ${ROWS}.filter((r) => { const b = r.getBoundingClientRect(); return b.bottom < box.top || b.top > box.bottom; }).length; })()`);
  assert.ok(out > COUNT / 2, `only ${out} rows are out of view`);
  const places = `(() => { const list = document.querySelector('${PANE} .list'), top = list.getBoundingClientRect().top - list.scrollTop; return JSON.stringify([list.scrollHeight, ...${ROWS}.map((r) => [r, r.querySelector('.pic')].map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.top - top, b.width, b.height].map((v) => Math.round(v * 100) / 100); }))]); })()`;
  const first = await ann.evaluate(places);
  const end = await ann.evaluate(`(() => { const list = document.querySelector('${PANE} .list'); return list.scrollHeight - list.clientHeight; })()`);
  assert.ok(end > 0, 'the list is not scrolled');
  for (let k = 1; k <= 12; k++) {
    await ann.evaluate(`(document.querySelector('${PANE} .list').scrollTop = ${end} * (${k} % 9) / 8, true)`);
    await frames(ann);
    assert.equal(await ann.evaluate(places), first, `the rows are moved at step ${k} of the scroll`);
  }
  await ann.evaluate(`(document.querySelector('${PANE} .list').scrollTop = 0, document.head.append(Object.assign(document.createElement('style'), { textContent: '${PANE} .pic { content-visibility: visible !important; }' })), true)`);
  const whole = await opened();
  assert.ok(whole - styled > (out * ITEMS) / 2, `the style of ${styled} elements is computed, and of ${whole} with every picture`);
  clean(ann);
});

test('the pictures out of view of the list of changed slides are not drawn until they are scrolled into view', { timeout: 300_000 }, async (t) => {
  const ann = await listed(t);
  await ann.evaluate(`new Promise((done) => {
    let left = ${2 * COUNT};
    const next = () => (left-- ? requestIdleCallback(next) : done(true));
    next();
  })`);
  const last = `${DRAWN}.includes(${ROWS}[${COUNT - 1}].querySelector('.pic'))`;
  assert.equal(await ann.evaluate(last), false, 'the picture of the last row is drawn out of view');
  await ann.evaluate(`(${ROWS}[${COUNT - 1}].scrollIntoView({ block: 'nearest' }), true)`);
  await ann.waitFor(last, 60_000);
  clean(ann);
});

for (const [where, size] of [['at desktop width', { width: 1280, height: 800 }], ['on a phone', { width: 390, height: 844, mobile: true }]]) {
  test(`${where}, the pictures show a changed slide, a vertical slide, a deleted slide, and a slide that is changed while History is open`, { timeout: 180_000 }, async (t) => {
    const stack = `<section>\n${['Down one', 'Down two'].map((h) => slide(h)).join('\n')}\n</section>`;
    const { server, ann, write, shown } = await started(t, [slide('Gone'), slide('Three'), stack].join('\n\n'), size);
    write(slide('Gone'), '');
    write('Down two', 'Down two now');
    write('<h2>One', '<h2>One now');
    await converge(server, [ann]);
    await tapOn(ann, `document.querySelector('.beeson-session-clock')`);
    await shown([['M', 1, 'One now'], ['D', 3, 'Gone'], ['M', 5, 'Down two now']]);
    write('Three', 'Three now');
    await shown([['M', 1, 'One now'], ['D', 3, 'Gone'], ['M', 3, 'Three now'], ['M', 5, 'Down two now']]);
    write('Three now', 'Three again');
    await shown([['M', 1, 'One now'], ['D', 3, 'Gone'], ['M', 3, 'Three again'], ['M', 5, 'Down two now']]);
    const seen = [];
    for (const theme of ['dark', 'light']) {
      const deck = await ann.evaluate(`(document.documentElement.dataset.theme = '${theme}', ${colorsOf('document.documentElement')})`);
      const pictures = await ann.evaluate(`${ROWS}.map((r) => ${colorsOf("r.querySelector('.pic').shadowRoot.querySelector('.beeson-thumb')")})`);
      assert.deepEqual(pictures, [deck, deck, deck, deck], `the colors of a picture are not those of the ${theme} talk`);
      seen.push(deck);
    }
    assert.notEqual(seen[0], seen[1]);
    clean(ann);
  });
}

test('a hidden slide and the slide after it, which have the same number, each have a row, and the rows stay in the list when History is opened again', { timeout: 180_000 }, async (t) => {
  const { server, ann, write, shown } = await started(t, [slide('Aside', ' data-visibility="hidden"'), slide('Three')].join('\n\n'));
  write('Aside', 'Aside now');
  write('Three', 'Three now');
  await converge(server, [ann]);
  await openPane(ann);
  await shown([['M', 3, 'Aside now'], ['M', 3, 'Three now']]);
  await ann.evaluate(`(window.__moved = 0, new MutationObserver((records) => (window.__moved += records.length)).observe(${LISTED}, { childList: true }), true)`);
  await press(ann, HISTORY_KEY);
  await ann.waitFor(`!(${SHOWN})`);
  await press(ann, HISTORY_KEY);
  await ann.waitFor(SHOWN);
  await frames(ann);
  assert.equal(await ann.evaluate('window.__moved'), 0, 'the rows are put in again');
  clean(ann);
});

test('only the rows of the Navigator that are marked in a comparison take the colors of History', { timeout: 180_000 }, async (t) => {
  const { server, ann, write, shown } = await started(t, slide('Three'));
  write('Three', 'Three now');
  await converge(server, [ann]);
  await openPane(ann);
  await shown([['M', 3, 'Three now']]);
  const colored = `[...document.querySelectorAll('.beeson-edit-nav .row')].map((row) => !!getComputedStyle(row).getPropertyValue('--ed-changed'))`;
  assert.deepEqual(await ann.evaluate(colored), [false, false, false]);
  await openPoint(ann, named('Start'));
  await ann.waitFor(`document.querySelectorAll('.beeson-edit-nav .row')[2].hasAttribute('data-history')`);
  assert.deepEqual(await ann.evaluate(colored), [false, false, true]);
  const mark = `getComputedStyle(document.querySelector('.beeson-edit-nav .row[data-history] .frame'), '::after').color`;
  assert.equal(await ann.evaluate(mark), await ann.evaluate(`getComputedStyle(document.querySelector('${PANE} .kind')).color`));
  clean(ann);
});
