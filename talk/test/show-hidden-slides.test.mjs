import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { E, front } from './helpers/apply.mjs';
import { clean, ONLINE, TALK } from './helpers/client.mjs';
import { managed } from './helpers/managed.mjs';

const slide = (title, attrs = '', body = '<p class="fragment">First step</p>\n  <p class="fragment">Second step</p>') => `<section${attrs}>\n  <h2>${title}</h2>\n  ${body}\n</section>\n\n`;
const inner = (title, attrs = '') => `<section${attrs}><h2>${title}</h2></section>\n`;
const deckOf = (...slides) => TALK.replace(/<section>[\s\S]*<\/section>\n\n/, slides.join(''));
const DECK = deckOf(slide('Opening', ' class="title"'), slide('One'), slide('Secret'), slide('Two'), slide('Three'), slide('Thanks', ' class="closing"'), slide('Extra'), slide('More'));

const POLLS = `window.__polls = 0;
  const fetched = window.fetch;
  window.fetch = (...args) => fetched(...args).then((res) => { if (String(args[0]).includes('.session/live?')) res.clone().text().then(() => window.__polls++); return res; });`;
const SEEN = `(() => {
  const at = Reveal.getCurrentSlide();
  const { h, v, f } = Reveal.getIndices();
  return { title: at.querySelector('h2').textContent, place: [h, v, f ?? null].join(), number: document.querySelector('.reveal .slide-number').textContent.replace(/\\s/g, ''), hash: location.hash };
})()`;
const TITLES = `[...document.querySelectorAll('.reveal .slides section:not(:has(section))')].map((s) => s.querySelector('h2')?.textContent ?? '')`;

let browser;
before(async () => (browser = await launch({ offline: false })));
after(() => browser?.close());

async function watched(t, deck, at, size = { width: 1280, height: 800 }) {
  const site = await managed(t, deck);
  const owner = await browser.newPage({ width: 1280, height: 800 });
  t.after(() => owner.close());
  await owner.goto(site.edit);
  await owner.waitFor(ONLINE, 30_000);
  const visitor = await browser.newPage(size);
  t.after(() => visitor.close());
  await visitor.send('Page.addScriptToEvaluateOnNewDocument', { source: POLLS });
  await visitor.goto(site.show);
  await visitor.waitFor(`!!window.Reveal?.isReady() && window.__polls >= 2`, 30_000);
  await visitor.evaluate(`(document.querySelectorAll('.reveal .slides > section').forEach((s) => (s.__first = true)), Reveal.slide(${at.join()}), true)`);
  const find = (title) => `[...document.querySelectorAll('.reveal .slides section')].find((s) => s.querySelector(':scope > h2')?.textContent === '${title}')`;
  const hide = async (title, hidden = true) => {
    await front(owner);
    await owner.evaluate(`(${E}.doc.hide(${find(title)}, ${hidden}), true)`);
    await front(visitor);
  };
  const titles = async (...want) => {
    await visitor.waitFor(`JSON.stringify(${TITLES}) === ${JSON.stringify(JSON.stringify(want))}`, 10_000).catch(() => {});
    assert.deepEqual(await visitor.evaluate(TITLES), want);
  };
  const press = async (key) => {
    for (const type of ['keyDown', 'keyUp']) await visitor.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: { ArrowLeft: 37, ArrowRight: 39 }[key] });
  };
  const seen = async (want) => {
    await visitor.waitFor(`location.hash === '${want.hash}'`, 5000).catch(() => {});
    assert.deepEqual(await visitor.evaluate(SEEN), want);
  };
  const kept = (title) => visitor.evaluate(`${find(title)}.__first === true`);
  return { site, owner, visitor, hide, titles, press, seen, kept };
}

for (const [name, size] of [
  ['a phone', { width: 390, height: 844, mobile: true }],
  ['a desktop', { width: 1280, height: 800 }],
]) {
  test(`a slide that is hidden while a visitor watches on ${name} is gone without a reload, and comes back with its content`, { timeout: 120_000 }, async (t) => {
    const { visitor, owner, hide, titles, press, seen, kept } = await watched(t, DECK, [3, 0, 0], size);
    await seen({ title: 'Two', place: '3,0,0', number: '3/4', hash: '#/3/0/0' });
    await hide('Secret');
    await titles('Opening', 'One', 'Two', 'Three', 'Thanks', 'Extra', 'More');
    await seen({ title: 'Two', place: '2,0,0', number: '2/3', hash: '#/2/0/0' });
    assert.equal(await kept('Two'), true);
    await press('ArrowLeft');
    await press('ArrowLeft');
    await visitor.waitFor(`Reveal.getIndices().h === 1`);
    assert.equal((await visitor.evaluate(SEEN)).title, 'One');
    await visitor.evaluate(`(Reveal.slide(6), true)`);
    assert.equal((await visitor.evaluate(SEEN)).number, 'A2');
    await hide('Extra');
    await titles('Opening', 'One', 'Two', 'Three', 'Thanks', 'More');
    assert.equal((await visitor.evaluate(SEEN)).number, 'A1');
    await hide('Secret', false);
    await titles('Opening', 'One', 'Secret', 'Two', 'Three', 'Thanks', 'More');
    assert.equal((await visitor.evaluate(SEEN)).title, 'More');
    await visitor.evaluate(`(Reveal.slide(2), true)`);
    assert.match(await visitor.evaluate(`Reveal.getCurrentSlide().textContent`), /First step/);
    assert.equal((await visitor.evaluate(SEEN)).number, '2/4');
    assert.equal(await owner.evaluate(`document.querySelectorAll('.reveal .slides > section').length`), 8);
    clean(visitor);
  });
}

test('the slide on the screen of a visitor is gone when it is hidden, and the next one is shown at its start', { timeout: 120_000 }, async (t) => {
  const { visitor, hide, titles, press, seen } = await watched(t, DECK, [2, 0, 1]);
  await seen({ title: 'Secret', place: '2,0,1', number: '2/4', hash: '#/2/0/1' });
  await visitor.evaluate(`(window.__moves = [], Reveal.on('slidechanged', (ev) => window.__moves.push(ev.currentSlide.querySelector('h2').textContent)), true)`);
  await hide('Secret');
  await titles('Opening', 'One', 'Two', 'Three', 'Thanks', 'Extra', 'More');
  await seen({ title: 'Two', place: '2,0,-1', number: '2/3', hash: '#/2' });
  assert.deepEqual(await visitor.evaluate('window.__moves'), ['Two']);
  assert.equal(await visitor.evaluate(`document.querySelectorAll('.reveal .slides > section.present').length`), 1);
  assert.equal(await visitor.evaluate(`document.querySelector('.beeson-live-pill .apply').hidden`), true);
  await hide('Secret', false);
  await titles('Opening', 'One', 'Secret', 'Two', 'Three', 'Thanks', 'Extra', 'More');
  await seen({ title: 'Two', place: '3,0,-1', number: '3/4', hash: '#/3' });
  await press('ArrowLeft');
  await visitor.waitFor(`Reveal.getCurrentSlide().querySelector('h2').textContent === 'Secret'`);
  await visitor.evaluate(`(Reveal.slide(7), true)`);
  await hide('More');
  await titles('Opening', 'One', 'Secret', 'Two', 'Three', 'Thanks', 'Extra');
  assert.equal((await visitor.evaluate(SEEN)).title, 'Extra');
  clean(visitor);
});

test('a talk with a slide that is hidden from the start keeps its numbers and its slides through the edits of a visitor view', { timeout: 120_000 }, async (t) => {
  const hidden = DECK.replace('<section>\n  <h2>Secret', '<section data-visibility="hidden">\n  <h2>Secret').replace('<section class="closing">', '<section class="closing" data-visibility="hidden">');
  const { site, visitor, titles, seen, kept } = await watched(t, hidden, [2]);
  await titles('Opening', 'One', 'Two', 'Three', 'Extra', 'More');
  await seen({ title: 'Two', place: '2,0,-1', number: '2/3', hash: '#/2' });
  const edit = (from, to) => {
    const at = site.session.authority.text.indexOf(from);
    site.session.authority.enter([{ start: at, end: at + from.length, text: to }], 'test');
  };
  edit('<h2>Opening</h2>', '<h2>Welcome</h2>');
  await titles('Welcome', 'One', 'Two', 'Three', 'Extra', 'More');
  await seen({ title: 'Two', place: '2,0,-1', number: '2/3', hash: '#/2' });
  assert.equal(await kept('Two'), true);
  edit('<h2>Two</h2>', '<h2>Second</h2>');
  await visitor.waitFor(`!document.querySelector('.beeson-live-pill .apply').hidden`);
  edit('<section>\n  <h2>One', '<section data-visibility="hidden">\n  <h2>One');
  await titles('Welcome', 'Two', 'Three', 'Extra', 'More');
  await visitor.evaluate(`(document.querySelector('.beeson-live-pill .apply').click(), true)`);
  await titles('Welcome', 'Second', 'Three', 'Extra', 'More');
  await seen({ title: 'Second', place: '1,0,-1', number: '1/2', hash: '#/1' });
  edit('</section>\n\n</div>', `</section>\n\n${slide('New')}</div>`);
  await titles('Welcome', 'Second', 'Three', 'Extra', 'More', 'New');
  await seen({ title: 'Second', place: '1,0,-1', number: '1/2', hash: '#/1' });
  await visitor.evaluate(`(Reveal.slide(4), true)`);
  assert.equal((await visitor.evaluate(SEEN)).number, 'A2');
  clean(visitor);
});

test('a hidden slide of a stack is gone for a visitor, and a stack of hidden slides is no slide', { timeout: 120_000 }, async (t) => {
  const stack = `<section>\n${inner('Up')}${inner('Middle')}${inner('Down')}</section>\n\n`;
  const { visitor, hide, titles } = await watched(t, deckOf(slide('One'), stack, slide('Two')), [1, 1]);
  const at = async () => {
    const { title, place } = await visitor.evaluate(SEEN);
    return `${title} ${place}`;
  };
  assert.equal(await at(), 'Middle 1,1,');
  await hide('Up');
  await titles('One', 'Middle', 'Down', 'Two');
  assert.equal(await at(), 'Middle 1,0,');
  await hide('Middle');
  await titles('One', 'Down', 'Two');
  assert.equal(await at(), 'Down 1,0,');
  await hide('Down');
  await titles('One', 'Two');
  assert.equal(await at(), 'Two 1,0,-1');
  await hide('Middle', false);
  await titles('One', 'Middle', 'Two');
  assert.equal(await at(), 'Two 2,0,-1');
  await hide('One');
  await hide('Two');
  await hide('Middle');
  await titles();
  await hide('Two', false);
  await titles('Two');
  assert.equal(await at(), 'Two 0,0,-1');
  clean(visitor);
});
