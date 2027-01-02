import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { deckSettled, deckUrl, launch as chrome } from '../scripts/chrome.mjs';
import { launch as driven, serve } from '../scripts/webdriver.mjs';
import { editorPage, frames, render } from './helpers/editor.mjs';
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

const CHANGES = [[0, 'push'], [1, 'push-up'], [2, 'none'], [3, 'fade'], [4, 'fade'], [5, 'fade'], [6, 'fade'], [7, 'push-up'], [8, 'push-up']];
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.01, `${what}: ${a} in place of ${b}`);
const between = (v, what) => assert.ok(v > 0.01 && v < 0.99, `${what}: ${v}`);
const betweenEnds = (v, a, b, what) => between((v - a) / (b - a), what);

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

test('a list or text box moved or resized on a Magic Move copy travels once, keeps steps, and keeps formulas', { timeout: 60_000 }, async (t) => {
  const source = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Magic Move list and text</title>
<link rel="stylesheet" href="theme/vendor/reveal/reset.css">
<link rel="stylesheet" href="theme/vendor/reveal/reveal.css">
<link rel="stylesheet" href="theme/beeson.css">
<script src="theme/mathjax-config.js"></script>
<script src="theme/vendor/mathjax/tex-svg.js"></script>
</head>
<body>
<div class="reveal"><div class="slides">
<section>
  <h2>Slide with a list and text</h2>
  <p id="lead" style="width: 1000px">A formula \\(\\alpha + \\beta = 1\\) in a text box.</p>
  <ul id="moved" style="translate: 0px 100px; width: 1000px">
    <li>First item</li>
    <li class="fragment" data-fragment-index="1">Second step</li>
  </ul>
  <ul id="plain">
    <li>Plain one<ul><li>Nested item</li></ul></li>
    <li>Plain two</li>
  </ul>
  <div class="shape rounded" style="width: 300px; height: 150px; translate: 1100px 500px"><p>Inside shape</p></div>
</section>
<section data-auto-animate>
  <h2 data-id="old-head">Old copy</h2>
  <ul style="translate: 0px 100px"><li>Legacy item</li></ul>
</section>
<section data-auto-animate>
  <h2 data-id="old-head" style="translate: 200px 0px">Old copy</h2>
  <ul style="translate: 300px 100px"><li>Legacy item</li></ul>
</section>
</div></div>
<script src="theme/vendor/reveal/reveal.js"></script>
<script src="theme/beeson.js"></script>
<script>Beeson.start({});</script>
</body>
</html>`;
  const file = `.magic-list-${process.pid}.html`;
  writeFileSync(file, source);
  t.after(() => rmSync(file, { force: true }));
  const browser = await chrome();
  t.after(() => browser.close());
  const ed = await editorPage(browser, { deck: file, text: source });
  await ed.evaluate(`window.BeesonEditor.exec('slide.magicMove')`);
  await frames(ed);
  const copied = await render(ed);
  await ed.close();
  const sections = [...copied.matchAll(/<section[\s\S]*?<\/section>/g)].map((m) => m[0]);
  assert.equal(sections.length, 4, 'Magic Move to Copy did not copy the slide');
  const idsOf = (sec) => [...sec.matchAll(/\bdata-id="([^"]+)"/g)].map((m) => m[1]);
  const [ids0, ids1] = sections.slice(0, 2).map(idsOf);
  assert.deepEqual(ids0, ids1, 'the copy does not carry the same data-id values');
  assert.equal(new Set(ids0).size, ids0.length, `duplicate data-id on one slide: ${ids0}`);
  assert.doesNotMatch(sections[0], /<li[^>]*data-id=/, 'list items must not receive data-id');
  assert.doesNotMatch(sections[0], /<ul[^>]*data-id=[^>]*><li>Nested item/, 'a nested list must not receive data-id');
  assert.doesNotMatch(sections[0], /<p[^>]*data-id=[^>]*>Inside shape/, 'a paragraph inside a shape must not receive data-id');
  assert.doesNotMatch(sections[2], /<ul[^>]*data-id=/, 'an existing copy was rewritten');
  const movedCopy = sections[1]
    .replace(/(<p\b[^>]*id="lead-1"[^>]*)style="width: 1000px"/, '$1style="width: 550px; translate: 400px 80px"')
    .replace(/(<ul\b[^>]*id="moved-1"[^>]*)style="translate: 0px 100px; width: 1000px"/, '$1style="translate: 480px 260px; width: 600px"')
    .replace(/(<ul\b[^>]*id="plain-1")/, '$1 style="translate: 420px 120px"')
    .replace('width: 300px; height: 150px; translate: 1100px 500px', 'width: 420px; height: 190px; translate: 1350px 500px');
  assert.ok(movedCopy.includes('translate: 480px 260px; width: 600px'), 'moved list was not updated on the copy');
  assert.ok(movedCopy.includes('translate: 420px 120px'), 'plain list was not updated on the copy');
  assert.ok(movedCopy.includes('width: 550px; translate: 400px 80px'), 'text box was not updated on the copy');
  writeFileSync(file, copied.replace(sections[1], movedCopy));
  const page = await browser.newPage({ motion: true });
  await page.goto(deckUrl(file));
  await page.waitFor(deckSettled);
  await page.waitFor(`document.querySelectorAll('.reveal .slides > section')[1].querySelector('#lead-1 mjx-container svg')`);
  const seen = await page.evaluate(`(async () => {
    const slides = [...document.querySelectorAll('.reveal .slides > section')];
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const stage = document.querySelector('.reveal .slides').getBoundingClientRect();
    const scale = stage.width / 1920;
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x: (r.left - stage.left) / scale, y: (r.top - stage.top) / scale, w: r.width / scale, h: r.height / scale };
    };
    const read = (slide, suf) => {
      const moved = slide.querySelector('#moved' + suf);
      const plain = slide.querySelector('#plain' + suf);
      return {
        lead: box(slide.querySelector('#lead' + suf)),
        moved: box(moved),
        movedLi: box(moved.querySelector('li')),
        plain: box(plain),
        plainLi: box(plain.querySelector('li')),
        fragOpacity: Number(getComputedStyle(moved.querySelector('li.fragment')).opacity),
        fragVisible: moved.querySelector('li.fragment').classList.contains('visible'),
      };
    };
    const measure = async (from, to, suf) => {
      Reveal.slide(from, 0, -1);
      await frame();
      for (const a of document.getAnimations()) a.finish();
      await frame();
      Reveal.slide(to);
      await frame();
      const moves = document.getAnimations().filter((a) => slides[to].contains(a.effect?.target));
      const samples = {};
      for (const ms of [0, 125, 250, 375]) {
        for (const a of moves) { a.pause(); a.currentTime = ms; }
        samples[ms] = read(slides[to], suf);
      }
      for (const a of moves) a.finish();
      await frame();
      return samples;
    };
    const mjxBefore = slides[1].querySelector('#lead-1 mjx-container');
    Reveal.slide(1, 0, -1);
    await frame();
    for (const a of document.getAnimations()) a.finish();
    await frame();
    const end = read(slides[1], '-1');
    Reveal.slide(0, 0, -1);
    await frame();
    for (const a of document.getAnimations()) a.finish();
    await frame();
    const start = read(slides[0], '');
    const forward = await measure(0, 1, '-1');
    const sameMjx = slides[1].querySelector('#lead-1 mjx-container') === mjxBefore;
    const svgCount = slides[1].querySelectorAll('#lead-1 mjx-container svg').length;
    const fragAtStep0 = Number(getComputedStyle(slides[1].querySelector('#moved-1 li.fragment')).opacity);
    Reveal.nextFragment();
    await frame();
    const fragAfterStep = slides[1].querySelector('#moved-1 li.fragment').classList.contains('visible');
    const backward = await measure(1, 0, '');
    Reveal.slide(2, 0, -1);
    await frame();
    for (const a of document.getAnimations()) a.finish();
    await frame();
    const oldStart = box(slides[2].querySelector('[data-id="old-head"]'));
    Reveal.slide(3, 0, -1);
    await frame();
    const oldMoves = document.getAnimations().filter((a) => slides[3].contains(a.effect?.target));
    for (const a of oldMoves) { a.pause(); a.currentTime = 250; }
    const oldMid = box(slides[3].querySelector('[data-id="old-head"]'));
    for (const a of oldMoves) a.finish();
    await frame();
    const oldEnd = box(slides[3].querySelector('[data-id="old-head"]'));
    return { start, end, forward, backward, sameMjx, svgCount, fragAtStep0, fragAfterStep, old: { start: oldStart, mid: oldMid, end: oldEnd } };
  })()`);
  for (const [dir, samples, from, to] of [['forward', seen.forward, seen.start, seen.end], ['backward', seen.backward, seen.end, seen.start]]) {
    const mid = samples[250];
    betweenEnds(mid.moved.x, from.moved.x, to.moved.x, `${dir} moved list x at 250 ms`);
    betweenEnds(mid.moved.y, from.moved.y, to.moved.y, `${dir} moved list y at 250 ms`);
    betweenEnds(mid.moved.w, from.moved.w, to.moved.w, `${dir} moved list width at 250 ms`);
    betweenEnds(mid.plain.x, from.plain.x, to.plain.x, `${dir} plain list x at 250 ms`);
    betweenEnds(mid.plain.y, from.plain.y, to.plain.y, `${dir} plain list y at 250 ms`);
    betweenEnds(mid.lead.x, from.lead.x, to.lead.x, `${dir} text box x at 250 ms`);
    betweenEnds(mid.lead.y, from.lead.y, to.lead.y, `${dir} text box y at 250 ms`);
    betweenEnds(mid.lead.w, from.lead.w, to.lead.w, `${dir} text box width at 250 ms`);
    for (const ms of [0, 125, 250, 375]) {
      const s = samples[ms];
      assert.ok(Math.abs((s.movedLi.x - s.moved.x) - (to.movedLi.x - to.moved.x)) < 1, `${dir} moved list item drifted x at ${ms} ms`);
      assert.ok(Math.abs((s.movedLi.y - s.moved.y) - (to.movedLi.y - to.moved.y)) < 1, `${dir} moved list item drifted y at ${ms} ms`);
      assert.ok(Math.abs((s.plainLi.x - s.plain.x) - (to.plainLi.x - to.plain.x)) < 1, `${dir} plain list item drifted x at ${ms} ms`);
      assert.ok(Math.abs((s.plainLi.y - s.plain.y) - (to.plainLi.y - to.plain.y)) < 1, `${dir} plain list item drifted y at ${ms} ms`);
      assert.equal(s.fragVisible, dir === 'backward', `${dir} fragment item changed state at ${ms} ms`);
      if (dir === 'forward') assert.equal(s.fragOpacity, 0, `forward fragment item shown early at ${ms} ms`);
    }
  }
  betweenEnds(seen.old.mid.x, seen.old.start.x, seen.old.end.x, 'existing copy heading still moves');
  assert.equal(seen.fragAtStep0, 0, 'fragment item did not stay hidden at step 0');
  assert.equal(seen.fragAfterStep, true, 'fragment item did not appear on next step');
  assert.equal(seen.sameMjx, true, 'inline formula was re-typeset');
  assert.equal(seen.svgCount, 1, 'inline formula SVG was broken');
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
