import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, editorPage, press } from './helpers/editor.mjs';
import { CONTRAST } from '../../web/src/runtime/icons.ts';

const clipAtEnd = `(async () => {
  const root = document.documentElement;
  const view = '::view-transition-old(root)';
  Beeson.theme.set('dark');
  let flip;
  while (!flip) {
    await new Promise(requestAnimationFrame);
    flip = root.getAnimations({ subtree: true }).find((a) => a.effect?.pseudoElement === view);
  }
  flip.pause();
  flip.currentTime = flip.effect.getComputedTiming().endTime;
  const clip = getComputedStyle(root, view).clipPath;
  flip.finish();
  return clip;
})()`;

const clipAtReady = `(async () => {
  const start = document.startViewTransition.bind(document);
  let clip;
  let early;
  document.startViewTransition = (update) => {
    early = document.documentElement.style.cssText.includes('--flip');
    const flip = start(update);
    clip = flip.ready.then(() => getComputedStyle(document.documentElement, '::view-transition-new(root)').clipPath);
    return flip;
  };
  Beeson.theme.set('light');
  return { clip: await clip, early };
})()`;

const motion = `{
  const query = window.matchMedia;
  window.matchMedia = (q) => (q.includes('reduced-motion') ? { matches: false } : query.call(window, q));
}`;

async function openDeck(t, theme) {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test-deck.html', `theme=${theme}`));
  await page.waitFor(deckSettled);
  await page.evaluate(motion);
  return page;
}

test('the old light view stays clipped at the end of a flip to dark', { timeout: 60000 }, async (t) => {
  const page = await openDeck(t, 'light');

  assert.match(await page.evaluate(clipAtEnd), /^circle\(0px/);
});

test('the new light view is clipped from the start of a flip to light', { timeout: 60000 }, async (t) => {
  const page = await openDeck(t, 'dark');

  const { clip, early } = await page.evaluate(clipAtReady);
  assert.match(clip, /^circle\(0px/);
  assert.equal(early, false, 'the whole page is restyled once more when a variable is set on the root before the flip');
});

test('a light deck keeps its colors where the browser darkens web pages, and names dark in its color-scheme meta, without which an extension such as Dark Mode for Edge darkens it', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 320, height: 180 });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await page.send('Emulation.setAutoDarkModeOverride', { enabled: true });
  await page.goto(deckUrl('test-deck.html', 'theme=light'));
  await page.waitFor(deckSettled);
  const { width, channels, px } = decodePng(await page.screenshot());
  const k = (170 * width + 8) * channels;
  assert.ok(px[k] > 200 && px[k + 1] > 200 && px[k + 2] > 200, `the light background is painted rgb(${px[k]}, ${px[k + 1]}, ${px[k + 2]})`);
  assert.equal(await page.evaluate(`document.querySelector('meta[name="color-scheme"]')?.content ?? ''`), 'light dark');
});

test('a viewer with data-keep-theme keeps its theme through a flip of the mode', { timeout: 60000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl('test/pages/viewer-steps.html', 'theme=dark'));
  await page.waitFor(deckSettled);
  const themes = await page.evaluate(`(async () => {
    const viewer = document.querySelector('tycho-viewer');
    const flip = async (mode) => { Beeson.theme.set(mode); await new Promise((done) => setTimeout(done, 1500)); };
    viewer.setAttribute('data-keep-theme', '');
    await flip('light');
    const kept = [Beeson.theme.get(), viewer.getAttribute('theme')];
    viewer.removeAttribute('data-keep-theme');
    await flip('dark');
    await flip('light');
    return [kept, [Beeson.theme.get(), viewer.getAttribute('theme')]];
  })()`);
  assert.deepEqual(themes, [['light', 'dark'], ['light', 'light']]);
});

const animations = `(() => {
  const slide = Reveal.getCurrentSlide();
  const on = (list) => list.filter((x) => slide.contains(x.el));
  const ended = (o) => !o.loop && o.trajectories.every((s, k) => o.idx[k] >= s.times.length - 1);
  return [
    ...on(Beeson.backdrops).map((o) => ({ kind: 'backdrop', playing: !!o.raf || ended(o), at: o.loop ? performance.now() - o.t0 : o.idx.reduce((a, j) => a + j, 0), ended: ended(o) })),
    ...on(Beeson.surfaces).map((s) => ({ kind: 'surface', playing: !!s.raf, at: s.azimuth })),
    ...on(Beeson.plots).map((p) => ({ kind: 'plot', playing: p.playing, at: p.frame })),
    ...[...slide.querySelectorAll('video')].map((v) => ({ kind: 'video', playing: !v.paused, at: v.currentTime })),
    ...[...slide.querySelectorAll('tycho-viewer')].map((v) => ({ kind: 'scene', playing: !!v.store?.playing, at: v.store?.index })),
  ].filter((a) => a.playing);
})()`;

const flips = {
  key: `(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', keyCode: 68, which: 68, bubbles: true }));
    return document.documentElement.matches('.to-dark, .to-light');
  })()`,
  click: `(() => {
    const button = document.querySelector('.theme-switch'), b = button.getBoundingClientRect();
    button.dispatchEvent(new MouseEvent('click', { detail: 1, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, bubbles: true }));
    return document.documentElement.matches('.to-dark, .to-light');
  })()`,
};

test('every animation of a slide plays on after a flip of the mode, with the key d or the button', { timeout: 600000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const kinds = new Set();
  let longest = { ms: 0, at: '' };
  for (const deck of ['test-deck.html', 'test-deck-3d.html', 'test/pages/plot-reveals.html']) {
    await page.goto(deckUrl(deck, 'theme=dark'));
    await page.waitFor(deckSettled);
    const count = await page.evaluate(`document.querySelectorAll('.reveal .slides > section').length`);
    let clicked = false;
    for (let i = 0; i < count; i++) {
      await page.evaluate(`Reveal.slide(${i}, 0, 99)`);
      await sleep(800);
      let before = await page.evaluate(animations);
      if (!before.length) continue;
      for (const [how, flip] of Object.entries(flips)) {
        if (how === 'click' && clicked) continue;
        clicked ||= how === 'click';
        const theme = await page.evaluate('Beeson.theme.get()');
        assert.ok(await page.evaluate(flip), `${deck}, slide ${i + 1}: the flip with the ${how} is a view transition`);
        const flipped = `Beeson.theme.get() !== '${theme}' && !document.documentElement.matches('.to-dark, .to-light')`;
        const started = Date.now();
        if (!(await page.waitFor(flipped, 60000).then(() => true, () => false))) {
          const state = await page.evaluate(`(async () => {
            const t0 = performance.now();
            const frame = await Promise.race([
              new Promise((done) => requestAnimationFrame(() => done(Math.round(performance.now() - t0)))),
              new Promise((done) => setTimeout(() => done('none in 3 s'), 3000)),
            ]);
            return { theme: Beeson.theme.get(), classes: document.documentElement.className, visibility: document.visibilityState, frame, transition: !!document.activeViewTransition };
          })()`);
          assert.fail(`${deck}, slide ${i + 1}: the flip with the ${how} did not end in 60 s: ${JSON.stringify(state)}, with ${JSON.stringify(before)}`);
        }
        if (Date.now() - started > longest.ms) longest = { ms: Date.now() - started, at: `${deck}, slide ${i + 1}, ${how}, ${before.map((a) => a.kind).join(' ')}` };
        let after = await page.evaluate(animations);
        for (let wait = 0; wait < 60000 && after.some((a, k) => !a.ended && a.at === before[k]?.at); wait += 250) {
          await sleep(250);
          after = await page.evaluate(animations);
        }
        const name = `${deck}, slide ${i + 1}, after a flip with the ${how}`;
        assert.deepEqual(after.map((a) => a.kind), before.map((a) => a.kind), `${name}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
        after.forEach((a, k) => {
          if (!a.ended) assert.notEqual(a.at, before[k].at, `${name}: the ${a.kind} is not advanced`);
          kinds.add(a.kind);
        });
        before = after;
      }
    }
  }
  t.diagnostic(`the longest flip took ${longest.ms} ms: ${longest.at}`);
  assert.deepEqual([...kinds].sort(), ['backdrop', 'plot', 'scene', 'surface', 'video']);
  assert.deepEqual(page.errors, []);
});

function decodePng(png) {
  let at = 8, width = 0, height = 0, channels = 4;
  const data = [];
  while (at < png.length) {
    const length = png.readUInt32BE(at), kind = png.toString('ascii', at + 4, at + 8), body = png.subarray(at + 8, at + 8 + length);
    if (kind === 'IHDR') ({ width, height, channels } = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), channels: body[9] === 6 ? 4 : 3 });
    if (kind === 'IDAT') data.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data)), stride = width * channels, px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[y * stride + x - channels] : 0, b = y ? px[(y - 1) * stride + x] : 0;
      const c = x >= channels && y ? px[(y - 1) * stride + x - channels] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      px[y * stride + x] = raw[y * (stride + 1) + 1 + x] + [0, a, b, (a + b) >> 1, paeth][filter];
    }
  }
  return { width, channels, px };
}

const heldFlip = (ms) => `(async () => {
  const root = document.documentElement;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', keyCode: 68, which: 68, bubbles: true }));
  let flip = [];
  while (!flip.length) {
    await new Promise(requestAnimationFrame);
    flip = root.getAnimations({ subtree: true }).filter((a) => a.effect?.pseudoElement?.startsWith('::view-transition'));
  }
  for (const a of flip) { a.pause(); a.currentTime = ${ms}; }
  await new Promise(requestAnimationFrame);
  const toLight = root.classList.contains('to-light');
  const [r, x, y] = getComputedStyle(root, toLight ? '::view-transition-new(root)' : '::view-transition-old(root)').clipPath.match(/[\\d.]+/g).map(Number);
  const box = Reveal.getCurrentSlide().querySelector('.backdrop').getBoundingClientRect();
  return { toLight, r, x, y, box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom } };
})()`;

test('a traced backdrop is painted while still under the old view of a flip, in both directions', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await page.goto(deckUrl('test-deck.html', 'theme=dark'));
  await page.waitFor(deckSettled);
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const index = await page.evaluate(`[...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => s.querySelector('.backdrop[data-trajectories="src/backdrops/broucke-sample.js"]'))`);
  assert.ok(index > 0, 'test-deck.html does not have a slide with the backdrop of src/backdrops/broucke-sample.js after its first slide');
  for (const to of ['light', 'dark']) {
    await page.evaluate(`Reveal.slide(${index - 1})`);
    await sleep(300);
    await page.evaluate(`Reveal.slide(${index})`);
    await sleep(1500);
    const flip = await page.evaluate(heldFlip(100));
    assert.equal(flip.toLight, to === 'light');
    const before = decodePng(await page.screenshot());
    const { left, top, right, bottom } = flip.box;
    const count = (after) => {
      const changed = { old: 0, new: 0 };
      for (let y = Math.max(0, Math.ceil(top)); y < bottom; y++) {
        for (let x = Math.max(0, Math.ceil(left)); x < Math.min(right, before.width); x++) {
          const d = Math.hypot(x - flip.x, y - flip.y);
          if (Math.abs(d - flip.r) < 20) continue;
          const k = (y * before.width + x) * before.channels;
          const diff = Math.abs(before.px[k] - after.px[k]) + Math.abs(before.px[k + 1] - after.px[k + 1]) + Math.abs(before.px[k + 2] - after.px[k + 2]);
          if (diff > 12) changed[(d < flip.r) === flip.toLight ? 'new' : 'old']++;
        }
      }
      return changed;
    };
    let changed = { old: 0, new: 0 };
    for (let n = 0; n < 20 && !changed.old; n++) {
      await sleep(500);
      changed = count(decodePng(await page.screenshot()));
    }
    await page.evaluate(`document.documentElement.getAnimations({ subtree: true }).forEach((a) => a.effect?.pseudoElement && a.finish())`);
    assert.ok(changed.old > 0, `slide ${index + 1}, a flip to ${to}: of the pixels of the backdrop, ${changed.new} are changed in 10 s under the new view and ${changed.old} under the old view`);
  }
  assert.deepEqual(page.errors, []);
});

const layersLeft = `(() => ({
  theme: Beeson.theme.get(),
  named: [...document.body.querySelectorAll('*')].map((el) => getComputedStyle(el).viewTransitionName).filter((name) => name && name !== 'none'),
}))()`;

test('two presses of d before the update of the first flip flip the mode twice, and leave no layer of a flip behind', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ motion: true });
  await page.goto(deckUrl('test-deck.html', 'theme=dark'));
  await page.waitFor(deckSettled);
  await page.evaluate('Reveal.slide(1), Reveal.slide(0), true');
  await page.waitFor(`Beeson.backdrops.some((o) => o.tracing && Reveal.getCurrentSlide().contains(o.el))`, 10000);
  const lifted = await page.evaluate(`(() => {
    ${flips.key};
    const deck = document.querySelector('.reveal').style.viewTransitionName;
    ${flips.key};
    return deck;
  })()`);
  assert.equal(lifted, 'flip-deck', 'the first flip is not drawn over the traced backdrop of the title slide');
  await page.waitFor(`!document.documentElement.matches('.to-dark, .to-light')`, 60000);
  assert.deepEqual(await page.evaluate(layersLeft), { theme: 'dark', named: [] });
  await page.evaluate(flips.key);
  await page.waitFor(`Beeson.theme.get() === 'light' && !document.documentElement.matches('.to-dark, .to-light')`, 60000);
  assert.deepEqual(await page.evaluate(layersLeft), { theme: 'light', named: [] });
  await page.evaluate(`(() => { ${flips.key}; document.activeViewTransition.skipTransition(); return true; })()`);
  await page.waitFor(`Beeson.theme.get() === 'dark' && !document.documentElement.matches('.to-dark, .to-light')`, 60000);
  assert.deepEqual(await page.evaluate(layersLeft), { theme: 'dark', named: [] }, 'a skipped flip leaves a layer behind');
  assert.deepEqual(page.errors, []);
});

test('a flip with the key d in the show of Presenter View is followed by the editor and by the previews of Presenter View', { timeout: 120000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await serve('.');
  t.after(() => server.close());
  const page = await browser.newPage({ width: 1600, height: 1000 });
  await page.goto(`${server.origin}/test-deck.html?edit&still`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync('test-deck.html', 'utf8');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`)).problems, []);
  await page.evaluate(`(() => { const real = window.open; window.open = function (...a) { return (window.__show = real.apply(window, a)); }; return true; })()`);
  await press(page, 'Alt+Enter');
  await page.waitFor(`!!document.querySelector('dialog.beeson-edit-presenter[open]') && !!window.__show?.Reveal?.isReady()`, 20000);
  const modes = `(() => ({
    show: window.__show.Beeson.theme.get(),
    editor: Beeson.theme.get(),
    previews: [...document.querySelectorAll('dialog.beeson-edit-presenter .pic')].map((pic) => pic.shadowRoot?.querySelector('.beeson-thumb')?.dataset.theme),
  }))()`;
  assert.deepEqual(await page.evaluate(modes), { show: 'dark', editor: 'dark', previews: ['dark', 'dark'] });
  await page.evaluate(`window.__show.document.dispatchEvent(new window.__show.KeyboardEvent('keydown', { key: 'd', keyCode: 68, which: 68, bubbles: true })), true`);
  await page.waitFor(`window.__show.Beeson.theme.get() === 'light'`, 10000);
  await page.waitFor(`Beeson.theme.get() === 'light'`, 10000).catch(() => {});
  assert.deepEqual(await page.evaluate(modes), { show: 'light', editor: 'light', previews: ['light', 'light'] });
  assert.equal((await page.evaluate('window.BeesonEditor.status()')).dirty, false);
  await byteExact(page);
  assert.deepEqual(page.errors, []);
});

test('the key d in a show of the editor changes the colors at once while an animation runs, since a flip then ends the page of Chrome, and flips the mode when nothing runs', { timeout: 120000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await serve('.');
  t.after(() => server.close());
  const page = await browser.newPage({ width: 1280, height: 800, motion: true });
  await page.goto(`${server.origin}/test-deck.html?edit&theme=dark`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await press(page, 'Mod+Enter');
  const show = `document.querySelector('.beeson-edit-show iframe.finished')?.contentWindow`;
  await page.waitFor(`!!${show}?.document.querySelector('.reveal.ready')`, 30000);
  const resting = `!${show}.document.activeViewTransition && !${show}.document.getAnimations().some((a) => a.playState === 'running')`;
  const flip = (start) => page.evaluate(`(async () => {
    const show = ${show};
    const before = show.Beeson.theme.get();
    (${start})(show);
    await new Promise((done) => setTimeout(done, 100));
    show.eval(${JSON.stringify(flips.key)});
    return { atOnce: show.Beeson.theme.get() !== before, flip: !!show.document.activeViewTransition };
  })()`);
  const inShadow = `(show) => {
    const box = show.document.createElement('div');
    box.attachShadow({ mode: 'open' }).innerHTML = '<div>a</div>';
    show.Reveal.getCurrentSlide().append(box);
    box.shadowRoot.firstChild.animate({ opacity: [0, 1] }, 1000).finished.then(() => box.remove());
  }`;
  for (const [what, start] of [['a step', '(show) => show.Reveal.next()'], ['an animation in a shadow tree', inShadow]]) {
    await page.waitFor(resting);
    assert.deepEqual(await flip(start), { atOnce: true, flip: false }, what);
    await page.evaluate('new Promise((done) => setTimeout(done, 1200))');
    await page.waitFor(resting);
    assert.deepEqual(await flip('() => {}'), { atOnce: false, flip: true }, `after ${what}`);
  }
  await page.waitFor(resting);
  assert.deepEqual(page.errors, []);
});

const switchBox = `(() => {
  const b = document.querySelector('.theme-switch').getBoundingClientRect();
  return { width: Math.round(b.width * 10) / 10, height: Math.round(b.height * 10) / 10 };
})()`;

test('the mode button and the one of the status bar show the same phase of the Moon in both modes', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ width: 1280, height: 800 });
  const moon = { grid: '0 0 24 24', d: [...CONTRAST.d, ...CONTRAST.filled], fill: 'currentColor' };
  const seen = (selector) => page.evaluate(`(() => {
    const svg = document.querySelector('${selector}');
    return { grid: svg.getAttribute('viewBox'), d: [...svg.children].map((p) => p.getAttribute('d')), fill: svg.lastElementChild.getAttribute('fill') };
  })()`);
  for (const theme of ['dark', 'light']) {
    await page.goto(deckUrl('test-deck.html', `edit&still&theme=${theme}`));
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor?.ready.then(() => true)');
    assert.deepEqual(await seen('.theme-switch svg'), moon, theme);
    assert.deepEqual(await seen('.beeson-edit-bottom [aria-label="Flip the mode of the slide"] svg'), moon, theme);
  }
});

test('the Moon of the status bar turns with each switch above the circle, in its own ink, and moves no other part', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844, mobile: true }]) {
    const page = await editorPage(browser, { query: 'edit', page: size });
    const turns = (covered) => page.evaluate(`(async () => {
      const root = document.documentElement;
      const button = document.querySelector('.beeson-edit-bottom [aria-label="Flip the mode of the slide"]');
      const moon = button.querySelector('svg');
      const path = () => moon.lastElementChild.getAttribute('d');
      const places = () => JSON.stringify([...document.querySelectorAll('.beeson-edit-bottom, .beeson-edit-bottom *:not(path)')].map((el) => { const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }));
      const cover = document.createElement('div');
      cover.style.cssText = 'position: fixed; inset: 0; z-index: 2147483647';
      if (${covered}) document.body.append(cover);
      const before = Beeson.theme.get();
      const seen = { paths: new Set(), places: new Set([places()]), inks: new Set(), above: new Set() };
      button.click();
      for (const start = performance.now(); performance.now() - start < 1600; await new Promise(requestAnimationFrame)) {
        seen.paths.add(path());
        seen.places.add(places());
        seen.inks.add(getComputedStyle(moon).color);
        if (root.matches(':active-view-transition')) seen.above.add(moon.style.viewTransitionName && getComputedStyle(root, \`::view-transition-group(\${moon.style.viewTransitionName})\`).zIndex);
      }
      cover.remove();
      return { switched: Beeson.theme.get() !== before, turned: seen.paths.size > 3, places: seen.places.size, inks: seen.inks.size, above: seen.above.has('10000'), end: path(), name: moon.style.viewTransitionName };
    })()`);
    const turned = { switched: true, turned: true, places: 1, inks: 1, above: true, end: CONTRAST.filled[0], name: '' };
    for (const k of [1, 2]) assert.deepEqual(await turns(false), turned, `${size.width} px, switch ${k}`);
    for (const k of [1, 2]) assert.deepEqual(await turns(true), { ...turned, above: false }, `${size.width} px, covered, switch ${k}`);
    assert.deepEqual(page.errors, []);
  }
});

test('the mode button is at least 24 px wide and high on a phone, in both modes, and keeps its size of 28 px of the slide on a desktop', { timeout: 120000 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const theme of ['dark', 'light']) {
    const phone = await browser.newPage({ width: 390, height: 844, mobile: true });
    await phone.goto(deckUrl('index.html', `theme=${theme}`));
    await phone.waitFor(deckSettled);
    const box = await phone.evaluate(switchBox);
    assert.ok(box.width >= 24 && box.height >= 24, `${theme}, 390x844: ${JSON.stringify(box)}`);
    const desktop = await browser.newPage({ width: 1280, height: 800 });
    await desktop.goto(deckUrl('index.html', `theme=${theme}`));
    await desktop.waitFor(deckSettled);
    const scale = await desktop.evaluate(`parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--slide-scale')) || parseFloat(getComputedStyle(document.querySelector('.theme-switch')).getPropertyValue('--slide-scale'))`);
    assert.deepEqual(await desktop.evaluate(switchBox), { width: Math.round(28 * scale * 10) / 10, height: Math.round(28 * scale * 10) / 10 }, `${theme}, 1280x800`);
  }
});
