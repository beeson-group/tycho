import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckSettled, deckUrl, launch as chrome } from '../scripts/chrome.mjs';
import { launch as driven, serve } from '../scripts/webdriver.mjs';
import { firefoxSkip } from './helpers/firefox.mjs';

const PAGE = 'test/pages/transitions.html';
const WINDOWS = [
  ['a desktop', { width: 1280, height: 720 }],
  ['a wide window', { width: 1600, height: 600 }],
  ['a phone', { width: 390, height: 844, mobile: true }],
];

const middle = (from, to, before = from) => `(async () => {
  const slides = [...document.querySelectorAll('.reveal .slides > section')];
  for (const a of document.getAnimations()) a.finish();
  const moving = () => document.getAnimations().filter((a) => slides.includes(a.effect.target));
  const hold = (moves) => { for (const a of moves) { a.pause(); a.currentTime = 200; } return moves; };
  Reveal.slide(${before});
  for (const a of document.getAnimations()) a.finish();
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  if (${before} !== ${from}) {
    Reveal.slide(${from});
    hold(moving());
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  }
  Reveal.slide(${to});
  const moves = hold(moving());
  const stage = document.querySelector('.reveal .slides').getBoundingClientRect();
  const read = (s) => {
    const r = s.getBoundingClientRect(), c = getComputedStyle(s);
    return { x: (r.left - stage.left) / stage.width, y: (r.top - stage.top) / stage.height, opacity: Number(c.opacity), shown: c.visibility === 'visible' && c.display !== 'none' };
  };
  const at = { old: read(slides[${from}]), next: read(slides[${to}]), others: slides.flatMap((s, i) => (i !== ${from} && i !== ${to} && read(s).shown && read(s).opacity > 0 ? [i] : [])), ms: Math.max(0, ...moves.map((a) => a.effect.getComputedTiming().endTime)), clipped: getComputedStyle(document.querySelector('.reveal .slides')).overflowX === 'clip' };
  for (const a of moves) a.finish();
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  return { ...at, end: { old: read(slides[${from}]), next: read(slides[${to}]) } };
})()`;

const magicMiddle = (from, to) => `(async () => {
  const slides = [...document.querySelectorAll('.reveal .slides > section')];
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  const settle = async (index) => {
    Reveal.slide(index);
    await frame();
    for (const a of document.getAnimations()) a.finish();
    await frame();
  };
  const stage = document.querySelector('.reveal .slides').getBoundingClientRect();
  const boxOf = (slide, selector) => {
    const el = slide.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: (r.left - stage.left) / stage.width, y: (r.top - stage.top) / stage.height, opacity: Number(getComputedStyle(el).opacity) };
  };
  const read = (slide) => ({
    box: boxOf(slide, '[data-id="magic-box"]'),
    text: boxOf(slide, '[data-id="magic-text"]'),
    extra: boxOf(slide, '.extra'),
  });
  await settle(${to});
  const end = read(slides[${to}]);
  await settle(${from});
  const start = read(slides[${from}]);
  Reveal.slide(${to});
  await frame();
  const moves = document.getAnimations().filter((a) => slides[${to}].contains(a.effect?.target));
  for (const a of moves) { a.pause(); a.currentTime = 250; }
  const at = { ...read(slides[${to}]), ms: Math.max(0, ...moves.map((a) => a.effect.getComputedTiming().endTime)) };
  for (const a of moves) a.finish();
  await frame();
  return { start, at, end };
})()`;

const CHANGES = [[0, 'push'], [1, 'push-up'], [2, 'none'], [3, 'fade'], [4, 'fade'], [5, 'fade'], [6, 'fade'], [7, 'push-up'], [8, 'push-up']];
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.01, `${what}: ${a} in place of ${b}`);
const between = (v, what) => assert.ok(v > 0.01 && v < 0.99, `${what}: ${v}`);
const betweenEnds = (v, a, b, what) => between((v - a) / (b - a), what);

function assertMagic(seen, moving, where) {
  const { start, at, end } = seen;
  if (!moving) {
    assert.equal(at.ms, 0, `${where}: nothing moves`);
    for (const part of ['box', 'text']) {
      near(at[part].x, end[part].x, `${where}: ${part} x`);
      near(at[part].y, end[part].y, `${where}: ${part} y`);
    }
    if (at.extra) assert.equal(at.extra.opacity, 1, `${where}: unmatched element is already shown`);
  } else {
    assert.equal(at.ms, 500, `${where}: duration`);
    for (const part of ['box', 'text']) {
      betweenEnds(at[part].x, start[part].x, end[part].x, `${where}: ${part} x`);
      betweenEnds(at[part].y, start[part].y, end[part].y, `${where}: ${part} y`);
    }
    if (at.extra) between(at.extra.opacity, `${where}: unmatched element opacity`);
  }
}

function assertChange(kind, seen, forward, where) {
  const { old, next, end, ms } = seen;
  const [first, second] = forward ? [old, next] : [next, old];
  const along = kind === 'push' ? 'x' : 'y', across = kind === 'push' ? 'y' : 'x';
  assert.equal(next.shown, true, `${where}: the new slide is displayed`);
  assert.deepEqual(seen.others, [], `${where}: no third slide is displayed`);
  if (kind === 'none') {
    assert.equal(ms, 0, `${where}: nothing moves`);
    assert.ok(!old.shown || old.opacity === 0, `${where}: nothing of the old slide is left`);
    assert.equal(next.opacity, 1, where);
    near(next.x, 0, where);
    near(next.y, 0, where);
  } else if (kind === 'fade') {
    assert.equal(ms, 400, where);
    for (const s of [old, next]) {
      between(s.opacity, `${where}: opacity`);
      near(s.x, 0, where);
      near(s.y, 0, where);
    }
  } else {
    assert.equal(ms, 800, where);
    assert.equal(old.shown, true, `${where}: the old slide is displayed while it leaves`);
    for (const s of [old, next]) {
      assert.equal(s.opacity, 1, `${where}: no fade`);
      near(s[across], 0, where);
    }
    between(second[along], `${where}: place`);
    near(second[along] - first[along], 1, `${where}: edge to edge`);
    assert.equal(seen.clipped, true, `${where}: no slide is displayed beside the stage`);
  }
  assert.ok(!end.old.shown || end.old.opacity === 0, `${where}: the old slide is gone at the end`);
  assert.deepEqual([end.next.shown, end.next.opacity], [true, 1], where);
  near(end.next.x, 0, where);
  near(end.next.y, 0, where);
}

async function everyChange(page, name) {
  await page.waitFor(deckSettled);
  for (const [i, kind] of CHANGES) {
    assertChange(kind, await page.evaluate(middle(i, i + 1)), true, `${kind} from slide ${i} to ${i + 1} on ${name}`);
    assertChange(kind, await page.evaluate(middle(i + 1, i)), false, `${kind} from slide ${i + 1} back to ${i} on ${name}`);
  }
}

async function everyQuickChange(page, name) {
  await page.waitFor(deckSettled);
  for (const [i, kind] of CHANGES.slice(0, -1)) {
    const [, then] = CHANGES[i + 1];
    if (kind !== 'fade' || then !== 'fade') assertChange(then, await page.evaluate(middle(i + 1, i + 2, i)), true, `${kind} then ${then} from slide ${i} on ${name}`);
    if (kind !== 'fade' || then !== 'fade') assertChange(kind, await page.evaluate(middle(i + 1, i, i + 2)), false, `${then} then ${kind} back from slide ${i + 2} on ${name}`);
  }
}

async function everyJump(page, name) {
  await page.waitFor(deckSettled);
  for (const by of [2, 3]) {
    for (let i = 0; i + by <= CHANGES.length; i++) {
      for (const [from, to] of [[i, i + by], [i + by, i]]) {
        const seen = await page.evaluate(middle(from, to));
        assertChange(seen.ms ? 'fade' : 'none', seen, to > from, `a jump from slide ${from} to ${to} on ${name}`);
      }
    }
  }
}

test('a second change during another displays two slides only, and slides that are jumped over are never displayed', { timeout: 120_000 }, async (t) => {
  const browser = await chrome();
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 720, motion: true });
  await page.goto(deckUrl(PAGE));
  await everyQuickChange(page, 'a desktop');
  await everyJump(page, 'a desktop');
  const turned = await page.evaluate(`(async () => {
    const slide = document.querySelectorAll('.reveal .slides > section')[1];
    const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const hold = (ms) => { for (const a of slide.getAnimations()) { a.pause(); a.currentTime = ms; } };
    Reveal.slide(0);
    for (const a of document.getAnimations()) a.finish();
    await frame();
    Reveal.slide(1);
    hold(200);
    await frame();
    const before = slide.getBoundingClientRect().left;
    Reveal.slide(0);
    hold(0);
    return Math.abs(slide.getBoundingClientRect().left - before);
  })()`);
  near(turned, 0, 'a push that is taken back turns around where it is');
  assert.deepEqual(page.errors, []);
});

test('None is a cut, Push moves both slides edge to edge without a fade, and Fade stays, forward and backward', { timeout: 120_000 }, async (t) => {
  const browser = await chrome();
  t.after(() => browser.close());
  for (const [name, size] of WINDOWS) {
    const page = await browser.newPage({ ...size, motion: true });
    await page.goto(deckUrl(PAGE));
    await everyChange(page, name);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test('a backdrop is kept on its slide until the slide has left, and is not reset when one comes back before', { timeout: 60_000 }, async (t) => {
  const browser = await chrome();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await page.goto(deckUrl(PAGE));
  await page.waitFor(deckSettled);
  const drawn = 'Beeson.backdrops[0].done';
  const leave = async () => {
    await page.evaluate('Reveal.slide(1)');
    await page.waitFor(drawn);
    await page.evaluate(`(async () => {
      Reveal.slide(2);
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      for (const a of document.getAnimations()) a.pause();
    })()`);
    assert.equal(await page.evaluate(drawn), true, 'the backdrop is gone while its slide moves');
  };
  await leave();
  await page.evaluate('for (const a of document.getAnimations()) a.finish()');
  await page.waitFor(`!${drawn}`);
  await leave();
  await page.evaluate('Reveal.slide(1)');
  await page.waitFor(drawn);
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal(await page.evaluate(drawn), true, 'the backdrop is reset on the slide that came back');
  assert.deepEqual(page.errors, []);
});

for (const [name, query, value] of [['with reduced motion', '', 'reduce'], ['in the editor and the speaker view, where transitions are turned off,', 'transition=none', 'no-preference']]) {
  test(`${name} every slide change is a cut`, { timeout: 60_000 }, async (t) => {
    const browser = await chrome();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
    await page.goto(deckUrl(PAGE, query));
    await page.waitFor(deckSettled);
    for (const [i] of CHANGES) {
      for (const [from, to] of [[i, i + 1], [i + 1, i]]) {
        const where = `from ${from} to ${to}`;
        const seen = await page.evaluate(middle(from, to));
        assert.equal(seen.ms, 0, where);
        assert.ok(!seen.old.shown || seen.old.opacity === 0, where);
        assert.deepEqual([seen.next.shown, seen.next.opacity], [true, 1], where);
        near(seen.next.x, 0, where);
        near(seen.next.y, 0, where);
      }
    }
    assert.deepEqual(page.errors, []);
  });
}

test('Magic Move cuts with reduced motion, moves without it, and follows the setting while open', { timeout: 60_000 }, async (t) => {
  const browser = await chrome();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.goto(deckUrl(PAGE));
  await page.waitFor(deckSettled);
  const cases = [
    ['opened with reduced motion', 'reduce', false],
    ['switched to motion while open', 'no-preference', true],
    ['switched back to reduced motion while open', 'reduce', false],
  ];
  for (const [label, value, moving] of cases) {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
    for (const [from, to] of [[10, 11], [11, 10]]) {
      assertMagic(await page.evaluate(magicMiddle(from, to)), moving, `${label}, from ${from} to ${to}`);
    }
  }
  assert.deepEqual(page.errors, []);
});

test('the slides change the same way in Firefox', { timeout: 120_000, skip: firefoxSkip() }, async (t) => {
  const site = await serve('.');
  t.after(() => site.close());
  const browser = await driven('firefox');
  t.after(() => browser.close());
  const page = browser.newPage();
  await page.goto(`${site.origin}/${PAGE}`);
  await everyChange(page, 'Firefox');
  await everyQuickChange(page, 'Firefox');
  await everyJump(page, 'Firefox');
});
