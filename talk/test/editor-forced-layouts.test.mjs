import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { frames, press } from './helpers/editor.mjs';
import { styledIn, traced } from './helpers/trace.mjs';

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

const PICS = '.beeson-edit-nav .row .pic';
const FILLED = `document.querySelector('${PICS}') && [...document.querySelectorAll('${PICS}')].every((pic) => !pic.checkVisibility() || pic.shadowRoot?.querySelector('.beeson-thumb, .beeson-picture')) && !document.querySelector('.beeson-edit-nav [data-due]')`;
const PICTURED = `document.querySelector('${PICS}') && [...document.querySelectorAll('${PICS}')].every((pic) => pic.shadowRoot?.querySelector('.beeson-picture')) && !document.querySelector('.beeson-edit-nav [data-due]')`;

const MARK_DRAWN = `(() => {
  new MutationObserver((records) => {
    const pics = [...document.querySelectorAll('${PICS}')];
    for (const { target } of records) {
      const slide = document.querySelectorAll('.reveal .slides > section')[pics.indexOf(target)];
      if (slide) performance.mark('drawn', { detail: { slide: pics.indexOf(target) + 1, measured: !!slide.querySelector('canvas, .backdrop, .plot, .surface, tycho-viewer') } });
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-drawn'] });
})()`;

const MARK_BOXES = `(() => {
  const box = (name) => performance.mark('box', { detail: name });
  for (const [type, names] of [[Element, ['getBoundingClientRect', 'getClientRects', 'checkVisibility']], [Range, ['getBoundingClientRect', 'getClientRects']]]) {
    for (const name of names) {
      const read = type.prototype[name];
      type.prototype[name] = function (...given) { box(name); return read.apply(this, given); };
    }
  }
  for (const type of [Element, HTMLElement]) {
    for (const name of ['offsetWidth', 'offsetHeight', 'offsetLeft', 'offsetTop', 'offsetParent', 'clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight']) {
      const own = Object.getOwnPropertyDescriptor(type.prototype, name);
      if (own) Object.defineProperty(type.prototype, name, { ...own, get() { box(name); return own.get.call(this); } });
    }
  }
})()`;

const WITH_STACKS = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.stack', 'blink.user_timing'];

const LAYOUTS = ['UpdateLayoutTree', 'Layout'];
const within = (task, e) => e.pid === task.pid && e.tid === task.tid && e.ts >= task.ts && e.ts < task.ts + task.dur;
const stackOf = (e) => e.args.beginData?.stackTrace ?? [];
const forcedIn = (events, task) => events.filter((e) => LAYOUTS.includes(e.name) && e.ph === 'X' && stackOf(e).length && within(task, e));
const told = (e) => `${e.name} of ${e.args.elementCount ?? e.args.beginData?.totalObjects} from ${stackOf(e).slice(0, 4).map((f) => f.functionName || 'a listener').join(' < ')}`;
const detailOf = (e) => JSON.parse(e.args.data?.detail ?? e.args.detail ?? 'null');
const boxesIn = (events, task) => events.filter((e) => e.name === 'box' && e.cat.includes('blink.user_timing') && within(task, e)).map(detailOf);
const tasksOf = (events) => events.filter((e) => e.name === 'RunTask' && e.ph === 'X');

async function open(t, hash = '', scripts = []) {
  const page = await browser.newPage({ width: 1600, height: 1000 });
  t.after(() => page.close().catch(() => {}));
  for (const source of scripts) await page.send('Page.addScriptToEvaluateOnNewDocument', { source });
  const go = () => page.goto(`${server.origin}/test-deck.html?edit&still&theme=light&edit-platform=other${hash}`);
  return { page, go };
}

test('a thumbnail of the Navigator is drawn without a forced layout and without a box that is read', async (t) => {
  const { page, go } = await open(t, '#/8', [MARK_DRAWN, MARK_BOXES]);
  const events = await traced(page, async () => {
    await go();
    await page.waitFor(FILLED, 30000);
  }, WITH_STACKS);
  const marks = events.filter((e) => e.name === 'drawn' && e.cat.includes('blink.user_timing'));
  const plain = marks.map((e) => ({ e, ...detailOf(e) })).filter((m) => !m.measured);
  assert.ok(plain.length >= 5, `only ${plain.length} thumbnails without a figure to measure are drawn`);
  const tasks = tasksOf(events);
  const forced = plain.flatMap(({ e, slide }) => forcedIn(events, tasks.find((task) => within(task, e))).map((f) => `slide ${slide}: ${told(f)}`));
  assert.deepEqual(forced, []);
  const boxes = plain.flatMap(({ e, slide }) => boxesIn(events, tasks.find((task) => within(task, e))).map((name) => `slide ${slide}: ${name}`));
  assert.deepEqual(boxes, []);
  assert.deepEqual(page.errors, []);
});

const NEAR = `(() => {
  const at = Reveal.getIndices().h;
  return Reveal.getSlides().filter((_, i) => Math.abs(i - at) <= 4).reduce((sum, slide) => sum + 1 + slide.querySelectorAll('*').length + slide.querySelectorAll('use').length, 0);
})()`;

for (const [from, key, most, focus] of [['the slide', 'PageDown', 3, ''], ['the Navigator', 'ArrowDown', 4, `document.querySelector('.beeson-edit-nav .row[aria-current="true"]').focus()`]]) {
  test(`a step to the next slide from ${from} computes the style of each element once and forces at most ${most} layouts`, async (t) => {
    const { page, go } = await open(t, '#/2');
    await go();
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    await page.waitFor(FILLED, 30000);
    if (focus) await page.evaluate(focus);
    await frames(page);
    const near = [];
    const events = await traced(page, async () => {
      for (let i = 0; i < 6; i++) {
        near.push(await page.evaluate(NEAR));
        await press(page, key);
        await frames(page);
      }
    }, WITH_STACKS);
    assert.equal(await page.evaluate('Reveal.getIndices().h'), 8);
    const keys = events.filter((e) => e.name === 'EventDispatch' && e.args.data?.type === 'keydown').sort((a, b) => a.ts - b.ts);
    const steps = [...new Set(keys.map((e) => tasksOf(events).find((task) => within(task, e))))];
    assert.equal(steps.length, 6);
    steps.forEach((task, i) => {
      const forced = forcedIn(events, task);
      const styled = Math.max(...forced.map((e) => e.args.elementCount ?? 0));
      assert.ok(styled < 2 * near[i], `step ${i + 1}: of ${near[i]} elements near the slide, ${styled} styles are computed`);
      const layouts = forced.filter((e) => e.name === 'Layout');
      assert.ok(layouts.length <= most, `step ${i + 1}: ${layouts.length} layouts are forced: ${layouts.map(told).join('; ')}`);
    });
    assert.deepEqual(page.errors, []);
  });
}

test('when Format is opened or closed, the visibility is read only for the backdrops and the plots of the current slide', async (t) => {
  const { page, go } = await open(t, '#/2');
  await go();
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  assert.ok(await page.evaluate(`document.querySelectorAll('.reveal .slides section:not(.present) [data-backdrop], .reveal .slides section:not(.present) canvas').length`) > 5);
  await page.evaluate(`(() => {
    const visible = Element.prototype.checkVisibility;
    window.asked = [];
    Element.prototype.checkVisibility = function (...options) {
      if (this.closest('.reveal .slides') && !Reveal.getCurrentSlide().contains(this)) window.asked.push(this.className || this.localName);
      return visible.apply(this, options);
    };
  })()`);
  for (let i = 0; i < 2; i++) {
    const scale = await page.evaluate('Reveal.getScale()');
    await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
    await frames(page);
    assert.notEqual(await page.evaluate('Reveal.getScale()'), scale);
  }
  assert.deepEqual(await page.evaluate('window.asked'), []);
  assert.deepEqual(page.errors, []);
});

test('when Format is opened or closed, the document is not searched for the parts that have the place of the slide', async (t) => {
  const { page, go } = await open(t, '#/2');
  await go();
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await page.evaluate(`(() => {
    const all = document.querySelectorAll;
    window.searched = [];
    document.querySelectorAll = (at) => {
      if (at.includes('.beeson-badges')) window.searched.push(at);
      return all.call(document, at);
    };
  })()`);
  await page.waitFor(PICTURED, 30000);
  assert.deepEqual(await page.evaluate('window.searched'), [], 'while the pictures of the Navigator are made');
  for (let i = 0; i < 2; i++) {
    const scale = await page.evaluate('Reveal.getScale()');
    await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
    await frames(page);
    assert.notEqual(await page.evaluate('Reveal.getScale()'), scale);
  }
  assert.deepEqual(await page.evaluate('window.searched'), []);
  await page.evaluate(`document.body.append(Object.assign(document.createElement('div'), { className: 'beeson-badges' }))`);
  await frames(page);
  assert.equal(await page.evaluate('window.searched.length'), 1, 'after a part is added');
  assert.deepEqual(page.errors, []);
});

const DRAWINGS = `(document.body.offsetWidth, [...document.querySelectorAll('${PICS}')].reduce((n, pic) => n + Number(pic.dataset.drawn ?? 0), 0))`;

test('when Format is opened or closed, no style is computed in the pictures of the Navigator', async (t) => {
  const { page, go } = await open(t, '#/2');
  await go();
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await page.waitFor(PICTURED, 30000);
  const toggle = async () => {
    await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
    await frames(page);
  };
  const counts = async () => {
    const scale = await page.evaluate('Reveal.getScale()');
    await toggle();
    assert.notEqual(await page.evaluate('Reveal.getScale()'), scale);
    await toggle();
    for (;;) {
      const before = await page.evaluate(DRAWINGS);
      const styled = [await styledIn(page, toggle), await styledIn(page, toggle)];
      if (await page.evaluate(DRAWINGS) === before) return styled;
    }
  };
  const shown = await counts();
  const drawn = await page.evaluate(`[...document.querySelectorAll('${PICS}')].reduce((n, pic) => n + (pic.shadowRoot?.querySelectorAll('*').length ?? 0), 0)`);
  await page.evaluate(`(document.head.append(Object.assign(document.createElement('style'), { textContent: '${PICS} { content-visibility: hidden !important; }' })), true)`);
  const skipped = await counts();
  for (const [i, n] of shown.entries()) assert.ok(n - skipped[i] < drawn / 2, `${n} styles are computed, ${skipped[i]} without the pictures, which have ${drawn} elements`);
  assert.deepEqual(page.errors, []);
});
