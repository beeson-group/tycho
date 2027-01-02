import assert from 'node:assert/strict';
import { readFileSync,  } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { click, drag, frames, press, render, saveAndReopen, state, type } from './helpers/editor.mjs';

describe('a backdrop selected, moved, and deleted', () => {
  const DECK = 'test/pages/editor-r20-6.html';
  const PLATFORMS = ['mac', 'other'];
  const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
  const PANEL = '#beeson-edit-panel-format';
  const TUBES = '<div class="backdrop" data-backdrop="tubes" data-cx="0.97" data-cy="0" data-half="0.5">';
  const TUBES_UNIT = `\n  ${TUBES}</div>`;
  const BACK = 'section.present .backdrop';
  const BARE = '<section>\n  <h2>A content slide without a backdrop</h2>';
  const tubesTag = (text) => text.match(/<h2>A content slide with a backdrop<\/h2>[\s\S]*?(<div class="backdrop" data-backdrop="tubes"[^>]*>)/)[1];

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

  let last = null;

  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
  const undo = (page) => page.evaluate('window.BeesonEditor.undo()');
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const undoLabel = (page) => state(page, 'edit.undo').then((s) => s.label);
  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => el.matches('.backdrop') ? 'backdrop' : el.localName)`);
  const live = (page) => page.evaluate(`(() => {
  const el = document.querySelector('${BACK}');
  const o = el && Beeson.backdrops.find((b) => b.el === el);
  return o ? { ...o.view, trajectories: o.trajectories.length, raf: o.raf, done: o.done, canvases: el.querySelectorAll(':scope > canvas').length, count: Beeson.backdrops.filter((b) => b.el === el).length } : null;
})()`);
  const at = (page, u, v) => page.evaluate(`(() => { const r = document.querySelector('${BACK}').getBoundingClientRect(); return { x: r.left + r.width * ${u}, y: r.top + r.height * ${v} }; })()`);
  const scale = (page) => page.evaluate(`document.querySelector('section.present').getBoundingClientRect().width / 1920`);

  async function backdropPage(platform, n, motion = false) {
    await last?.close().catch(() => {});
    const page = await browser.newPage(motion ? { motion: true } : undefined);
    last = page;
    await page.goto(`${server.origin}/${DECK}?edit${motion ? '' : '&still'}&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DECK, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function tap(page, name) {
    const point = await page.evaluate(`(() => {
    const b = [...document.querySelectorAll('${PANEL} button, ${PANEL} label.ed-check')].find((b) => b.textContent.trim() === ${JSON.stringify(name)} || b.title === ${JSON.stringify(name)} || b.getAttribute('aria-label') === ${JSON.stringify(name)});
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
    assert.ok(point, `the inspector does not have a button ${name}`);
    await click(page, point);
    await frames(page);
  }

  async function showFormat(page) {
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await frames(page);
  }

  async function leave(page) {
    await click(page, 'section.present h2');
    await press(page, 'Escape');
    await press(page, 'Escape');
  }

  function replaced(text, before, after) {
    assert.equal(text.split(before).length, 2, `${before} does not occur once`);
    return text.replace(before, () => after);
  }

  async function checkHistory(page, edited) {
    assert.deepEqual(textProblems(edited, THEME), textProblems(page.source, THEME));
    await undo(page);
    assert.equal(await render(page), page.source);
    await redo(page);
    assert.equal(await render(page), edited);
  }

  async function checkUndone(page, edited) {
    await checkHistory(page, edited);
    await undo(page);
    await frames(page);
  }

  async function checkEdit(page, edited) {
    await checkHistory(page, edited);
    const { text } = await saveAndReopen(page);
    assert.equal(text, edited);
  }

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`Delete removes a backdrop, an undo displays it again, and a lock turns Delete off (${platform})`, async () => {
      const page = await backdropPage(platform, 1);
      await click(page, await at(page, 0.7, 0.6));
      await exec(page, 'element.delete');
      const edited = await render(page);
      assert.equal(edited, replaced(page.source, TUBES_UNIT, ''));
      await undo(page);
      await frames(page);
      assert.equal(await render(page), page.source);
      assert.equal((await live(page)).canvases, 2);
      await redo(page);
      assert.equal(await render(page), edited);
      await undo(page);
      await click(page, await at(page, 0.7, 0.6));
      await exec(page, 'arrange.lock');
      assert.equal((await state(page, 'element.delete')).enabled, false);
    });

    if (platform === 'other') test(`a drag on a selected backdrop and the arrow keys pan its window as one entry (${platform})`, async () => {
      const page = await backdropPage(platform, 1);
      await click(page, await at(page, 0.7, 0.6));
      const k = await scale(page);
      await drag(page, await at(page, 0.5, 0.5), { dx: -108 * k, dy: 54 * k });
      assert.equal(await undoLabel(page), 'Undo Move Backdrop');
      let edited = await render(page);
      const panned = '<div class="backdrop" data-backdrop="tubes" data-cx="1.07" data-cy="0.05" data-half="0.5">';
      assert.equal(edited, replaced(page.source, TUBES, panned));
      assert.deepEqual(await selected(page), ['backdrop']);
      const v = await live(page);
      assert.ok(Math.abs(v.cx - 1.07) < 1e-9 && Math.abs(v.cy - 0.05) < 1e-9, JSON.stringify(v));
      await checkUndone(page, edited);
      await click(page, await at(page, 0.7, 0.6));
      await press(page, 'ArrowLeft');
      await press(page, 'Shift+ArrowUp');
      await press(page, 'Shift+ArrowUp');
      edited = await render(page);
      assert.doesNotMatch(edited, /translate/);
      const tag = tubesTag(edited);
      const cx = Number(tag.match(/data-cx="([^"]+)"/)[1]), cy = Number(tag.match(/data-cy="([^"]+)"/)[1]);
      assert.ok(Math.abs(cx - (0.97 + 1 / 1080)) < 2e-3 && Math.abs(cy + 20 / 1080) < 2e-3, tag);
      await checkEdit(page, edited);
    });

    if (platform === 'other') test(`the pane Backdrop writes the window, the backdrop, the labels, and the motion (${platform})`, async () => {
      const page = await backdropPage(platform, 1);
      await showFormat(page);
      await click(page, await at(page, 0.7, 0.6));
      await frames(page);
      const buttons = await page.evaluate(`[...document.querySelectorAll('${PANEL} .ed-btn')].map((b) => b.textContent)`);
      assert.deepEqual(buttons, ['Replace Backdrop…', 'Zoom In', 'Zoom Out', 'Add Label']);
      const field = await page.evaluate(`(() => { const i = document.querySelector('${PANEL} input[name="Half Height"]'); const r = i.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await click(page, field, { count: 3 });
      await type(page, '0.4');
      await press(page, 'Enter');
      await frames(page);
      let edited = await render(page);
      assert.equal(edited, replaced(page.source, TUBES, TUBES.replace('data-half="0.5"', 'data-half="0.4"')));
      assert.equal((await live(page)).half, 0.4);
      await checkUndone(page, edited);
      await click(page, await at(page, 0.7, 0.6));
      await exec(page, 'backdrop.builtIn', { value: 'wideRibbon' });
      await frames(page);
      edited = await render(page);
      assert.equal(edited, replaced(page.source, TUBES, TUBES.replace('tubes', 'wideRibbon')));
      const ribbon = await live(page);
      assert.equal(ribbon.count, 1);
      assert.equal(ribbon.canvases, 2);
      await undo(page);
      await frames(page);
      const tubes = await live(page);
      assert.ok(tubes.trajectories < ribbon.trajectories, `tubes has ${tubes.trajectories} trajectories and wideRibbon ${ribbon.trajectories}`);
      assert.equal(tubes.count, 1);
      await redo(page);
      await checkUndone(page, edited);
      await click(page, await at(page, 0.7, 0.6));
      await frames(page);
      await tap(page, 'L1');
      await tap(page, 'Moon');
      edited = await render(page);
      assert.equal(edited, replaced(page.source, TUBES_UNIT, `\n  ${TUBES}\n    <span class="label" data-at="L1" data-dy="-34">\\(\\mathcal{L}_{1}\\)</span>\n    <span class="label" data-at="moon" data-dy="36">Moon</span>\n  </div>`));
      const labs = await page.evaluate(`[...document.querySelectorAll('${BACK} .label')].map((l) => l.style.left)`);
      assert.equal(labs.length, 2);
      assert.ok(labs.every((l) => l && l !== '0px'), `the labels are at ${labs}`);
      await tap(page, 'L1');
      await tap(page, 'Moon');
      assert.equal(await render(page), page.source);
      await exec(page, 'backdrop.edit');
      await frames(page);
      assert.equal(await page.evaluate(`!!document.querySelector('dialog.beeson-mask-bar[open]')`), true);
      await press(page, 'Escape');
      assert.equal(await render(page), page.source);
      await tap(page, 'Live');
      edited = await render(page);
      assert.equal(edited, replaced(page.source, TUBES, TUBES.replace('>', ' data-live>')));
      await checkEdit(page, edited);
    });

    if (platform === 'other') test(`Media > Backdrop… adds a backdrop from the gallery, or replaces the 'data-backdrop' in its start tag (${platform})`, async () => {
      const page = await backdropPage(platform, 2);
      await leave(page);
      assert.equal((await state(page, 'insert.backdrop')).label, 'Backdrop…');
      await exec(page, 'insert.backdrop');
      await page.waitFor(`document.querySelectorAll('.beeson-backdrop-gallery [data-tile]').length >= 3`);
      const tiles = await page.evaluate(`[...document.querySelectorAll('.beeson-backdrop-gallery [data-tile]')].map((t) => t.dataset.tile)`);
      for (const name of ['tubes', 'wideRibbon']) assert.ok(tiles.includes(name), `the gallery does not have ${name}`);
      assert.ok((await page.evaluate(`document.querySelectorAll('.beeson-backdrop-gallery [data-tile] canvas').length`)) >= 6);
      const count = await page.evaluate('Beeson.backdrops.length');
      await click(page, '.beeson-backdrop-gallery [data-tile="wideRibbon"]');
      await frames(page);
      const edited = await render(page);
      const added = edited.match(/<section>\n  (<div class="backdrop" data-backdrop="wideRibbon"[^>]*>)<\/div>\n  <h2>A content slide without a backdrop<\/h2>/)[1];
      assert.match(added, /^<div class="backdrop" data-backdrop="wideRibbon" data-cx="[-\d.]+" data-cy="[-\d.]+" data-half="[\d.]+">$/);
      assert.equal(edited, replaced(page.source, BARE, `<section>\n  ${added}</div>\n  <h2>A content slide without a backdrop</h2>`));
      assert.deepEqual(await selected(page), ['backdrop']);
      assert.equal(await page.evaluate('Beeson.backdrops.length'), count + 1);
      assert.equal(await undoLabel(page), 'Undo Add Backdrop');
      await checkUndone(page, edited);
      await page.evaluate('Reveal.slide(1)');
      await frames(page);
      await click(page, await at(page, 0.7, 0.6));
      await exec(page, 'insert.backdrop');
      await page.waitFor(`!!document.querySelector('.beeson-backdrop-gallery [data-tile="wideRibbon"]')`);
      await click(page, '.beeson-backdrop-gallery [data-tile="wideRibbon"]');
      await frames(page);
      const tag = (await render(page)).match(/<h2>A content slide with a backdrop<\/h2>[\s\S]*?(<div class="backdrop"[^>]*>)/)[1];
      assert.match(tag, /^<div class="backdrop" data-backdrop="wideRibbon" data-cx="[-\d.]+" data-cy="[-\d.]+" data-half="[\d.]+">$/);
      assert.equal(await undoLabel(page), 'Undo Replace Backdrop');
      assert.equal((await live(page)).count, 1);
      await checkEdit(page, await render(page));
    });

    if (platform === 'other') test(`a grip resizes the box of a backdrop and keeps the backdrop in place (${platform})`, async () => {
      const page = await backdropPage(platform, 1);
      await click(page, await at(page, 0.7, 0.6));
      const moon = `(() => {
      const el = document.querySelector('${BACK}'), o = Beeson.backdrops.find((b) => b.el === el);
      const s = document.querySelector('section.present').getBoundingClientRect(), r = el.getBoundingClientRect(), k = s.width / 1920;
      const per = r.height / 2 / o.view.half;
      return { x: (r.left - s.left + r.width / 2 + (0.98785 - o.view.cx) * per) / k, y: (r.top - s.top + r.height / 2 + o.view.cy * per) / k };
    })()`;
      const before = await page.evaluate(moon);
      const grip = await page.evaluate(`(() => { const g = [...document.querySelectorAll('.beeson-grip[data-handle="w"]')].find((g) => !g.hidden); const r = g.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await drag(page, grip, { dx: -200 * (await scale(page)), dy: 0 });
      await frames(page);
      const edited = await render(page);
      const tag = tubesTag(edited);
      assert.match(tag, /^<div class="backdrop" data-backdrop="tubes" data-cx="[\d.]+" data-cy="0" data-half="0\.5" style="translate: -200px 0px; width: 920px; height: 1080px">$/);
      assert.ok(Math.abs(Number(tag.match(/data-cx="([^"]+)"/)[1]) - (0.97 - 100 / 1080)) < 1e-3, tag);
      assert.equal(edited, replaced(page.source, TUBES, tag));
      const now = await page.evaluate(moon);
      assert.ok(Math.abs(now.x - before.x) < 1 && Math.abs(now.y - before.y) < 1, `the Moon moved from ${JSON.stringify(before)} to ${JSON.stringify(now)}`);
      assert.equal(await undoLabel(page), 'Undo Resize Backdrop');
      await checkEdit(page, edited);
      await exec(page, 'slide.reset');
      assert.doesNotMatch(tubesTag((await render(page))), /style=/);
    });

  }
});

describe('the Family, Frame, and Branch popups', () => {
  const PICKS = 'test/pages/editor-r28-2.html';
  const PANEL = '#beeson-edit-panel-format';
  const MENU = '.beeson-edit-menu.select';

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
  const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg ? `, ${js(arg)}` : ''})).then(() => true)`);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');

  async function load(t, platform, deck, n) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function selectBackdrop(page) {
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await exec(page, 'backdrop.select');
    await frames(page);
  }

  const popupText = (page, label) => page.evaluate(`(() => {
  const b = document.querySelector('${PANEL} [aria-label="${label}"]');
  return b && b.getClientRects().length ? b.textContent : null;
})()`);

  async function popupItems(page, label) {
    await click(page, `${PANEL} [aria-label="${label}"]`);
    await page.waitFor(`!!document.querySelector('${MENU}')`);
    return page.evaluate(`[...document.querySelectorAll('${MENU} .item')].map((i) => [i.querySelector('.label')?.textContent ?? i.textContent, i.getAttribute('aria-checked') === 'true'])`);
  }

  async function choose(page, name, text) {
    await page.evaluate(`[...document.querySelectorAll('${MENU} .item')].find((i) => (i.querySelector('.label')?.textContent ?? i.textContent) === ${js(name)}).setAttribute('data-pick', '')`);
    await click(page, `${MENU} .item[data-pick]`);
    if (text !== undefined) await page.waitFor(`window.BeesonEditor.render() !== ${js(text)}`);
    await frames(page);
  }

  async function pickItem(page, label, name, text) {
    await popupItems(page, label);
    await choose(page, name, text);
  }

  const tagOf = (text, heading) => text.match(new RegExp(`${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?(<div class="backdrop"[^>]*>)`))[1];

  for (const platform of ['other']) {
    test(`each pick replaces the whole selection with one of the eight as one entry of the history, keeping the frame, and keeping the branch in Frame (${platform})`, async (t) => {
      const page = await load(t, platform, PICKS, 0);
      await selectBackdrop(page);
      const tag = (select) => `<div class="backdrop" data-trajectories="../../src/backdrops/broucke-sample.js" data-trajectories-select="${select}" data-trajectories-color="family" data-trajectories-ramp="e">`;
      await pickItem(page, 'Family', '7');
      assert.equal(await render(page), page.source);
      const steps = [
        ['Branch', 'Apoapsis', 'family=7,branch=apoapsis,frame=rotating', ['7', 'Rotating', 'Apoapsis']],
        ['Frame', 'Inertial', 'family=7,branch=apoapsis,frame=inertial-m2', ['7', 'Inertial', 'Apoapsis']],
        ['Branch', 'Periapsis', 'family=7,branch=periapsis,frame=inertial-m2', ['7', 'Inertial', 'Periapsis']],
        ['Family', '11', 'family=11,frame=inertial', ['11', 'Inertial', null]],
        ['Frame', 'Rotating', 'family=11,frame=pulsating', ['11', 'Rotating', null]],
        ['Family', '7/11', 'frame=pulsating', ['7/11', 'Rotating', null]],
        ['Frame', 'Inertial', 'frame=inertial', ['7/11', 'Inertial', null]],
        ['Family', '7', 'family=7,branch=periapsis,frame=inertial-m2', ['7', 'Inertial', 'Periapsis']],
        ['Branch', 'Apoapsis', 'family=7,branch=apoapsis,frame=inertial-m2', ['7', 'Inertial', 'Apoapsis']],
        ['Family', '7/11', 'frame=inertial', ['7/11', 'Inertial', null]],
        ['Frame', 'Rotating', 'frame=pulsating', ['7/11', 'Rotating', null]],
        ['Family', '7', 'family=7,branch=periapsis,frame=pulsating', ['7', 'Rotating', 'Periapsis']],
      ];
      const texts = [page.source];
      for (const [label, name, select, shown] of steps) {
        await pickItem(page, label, name, texts.at(-1));
        const text = await render(page);
        assert.equal(tagOf(text, '<h2>Seven rotating periapsis'), tag(select), `${label} ${name}`);
        assert.equal(text.replace(tag(select), ''), page.source.replace(tag('family=7,branch=periapsis,frame=pulsating'), ''), `${label} ${name}`);
        assert.equal((await state(page, 'edit.undo')).label, `Undo ${label}`);
        for (const [i, l] of ['Family', 'Frame', 'Branch'].entries()) assert.equal(await popupText(page, l), shown[i], `${l} after ${label} ${name}`);
        texts.push(text);
      }
      for (let i = texts.length - 2; i >= 0; i--) {
        await undo(page);
        assert.equal(await render(page), texts[i], `undo ${i}`);
      }
      await redo(page);
      assert.equal(await render(page), texts[1]);
      assert.equal((await saveAndReopen(page)).text, texts[1]);
    });

  }
});

describe('built-in backdrops whose file is not found', () => {
  const TALK = 'test/pages/editor-r36-4.html';
  const TILES = '.beeson-backdrop-gallery [data-tile]';
  const KEYS = ['logo', 'tubes', 'wideRibbon', 'poincare', 'tori', 'saddle', 'normalForm', 'broucke'];
  const LIST = ['Beeson Logo', 'Cislunar Manifolds', 'Earth Manifolds', 'Poincaré Sections', 'Invariant Tori', 'Saddle Manifolds', 'Normal Form', 'Broucke Families'];
  const LOGO_TITLE = 'brand/transfer.js is not found next to the deck';
  const BROUCKE_TITLE = 'src/backdrops/broucke-sample.js is not found next to the deck';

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
  const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg ? `, ${js(arg)}` : ''})).then(() => true)`);

  async function load(t, platform, deck, n) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const failures = (page, path) => page.errors.filter((e) => e.includes(`/test/pages/${path}`)).length;

  async function openList(page) {
    await exec(page, 'insert.backdrop');
    await page.waitFor(`!!document.querySelector('.beeson-backdrop-gallery')`);
    await frames(page);
    return page.evaluate(`[...document.querySelectorAll('${TILES}')].map((b) => ({ key: b.dataset.tile, name: b.querySelector('.name').textContent, disabled: b.disabled, title: b.title, text: b.textContent }))`);
  }

  for (const platform of ['other']) {
    test(`in a talk without the files, Beeson Logo and Broucke Families are tiles at their places, dimmed with the reason, and a click on them adds nothing (${platform})`, async (t) => {
      const page = await load(t, platform, TALK, 1);
      const list = await openList(page);
      assert.deepEqual(list.map((e) => e.key), KEYS);
      assert.deepEqual(list.map((e) => e.name), LIST);
      assert.deepEqual(list.map((e) => e.disabled), [true, false, false, false, false, false, false, true]);
      assert.equal(list[0].title, LOGO_TITLE);
      assert.equal(list[7].title, BROUCKE_TITLE);
      assert.match(list[0].text, /File not found/);
      assert.match(list[7].text, /File not found/);
      assert.ok(list.slice(1, 7).every((e) => e.title === e.name && !/File not found/.test(e.text)));
      assert.equal(await page.evaluate(`(() => { const b = document.querySelector('${TILES}[data-tile="broucke"]'); b.focus(); return document.activeElement === b; })()`), false);
      for (const key of ['broucke', 'logo']) {
        await click(page, `${TILES}[data-tile="${key}"]`);
        await frames(page);
        assert.equal(await render(page), page.source, key);
      }
      await press(page, 'Escape');
      await openList(page);
      await press(page, 'Escape');
      assert.equal(failures(page, 'src/backdrops/broucke-sample.js'), 1, page.errors.join('\n'));
      assert.equal(failures(page, 'brand/transfer.js'), 1, page.errors.join('\n'));
    });

  }
});

describe('Poincaré Sections and Invariant Tori', () => {
  const DEMO = 'test-deck.html';
  const TILES = '.beeson-backdrop-gallery [data-tile]';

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
  const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg ? `, ${js(arg)}` : ''})).then(() => true)`);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const undoLabel = (page) => state(page, 'edit.undo').then((s) => s.label);

  let shared = null;

  async function show(platform) {
    const page = shared ??= await load(platform);
    for (let i = 0; i < 20 && (await render(page)) !== page.source; i++) await undo(page);
    assert.equal(await render(page), page.source);
    await exec(page, 'backdrop.select');
    await frames(page);
    return page;
  }

  async function load(platform) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    const url = `${server.origin}/${DEMO}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(DEMO, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    const n = await page.evaluate(`[...document.querySelectorAll('.reveal .slides > section')].findIndex((slide) => slide.querySelector('.backdrop[data-backdrop="wideRibbon"]'))`);
    assert.ok(n > 0, 'the slide of the Earth Manifolds is not found');
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await exec(page, 'backdrop.select');
    await frames(page);
    return page;
  }

  const drawn = (page) => page.evaluate(`(async () => {
    const el = window.BeesonEditor.selection()[0];
    const all = Beeson.backdrops.filter((b) => b.el === el);
    await all[0]?.ready;
    const c = all[0]?.canvases[0];
    const d = c ? c.getContext('2d').getImageData(0, 0, c.width, c.height).data : [];
    let inked = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) inked++;
    return { count: all.length, canvases: [...el.querySelectorAll(':scope > canvas')].map((x) => x.className), labels: el.querySelectorAll('.label').length, inked, fitted: all[0]?.fittedToDrawing };
  })()`);

  for (const platform of ['other']) {
    if (platform === 'other') test(`the tiles Poincaré Sections, Invariant Tori, Saddle Manifolds, and Normal Form are displayed in the gallery, and a tile adds its backdrop fitted to its box (${platform})`, async () => {
      const page = await show(platform);
      await press(page, 'Delete');
      const bare = await render(page);
      await exec(page, 'insert.backdrop');
      await page.waitFor(`document.querySelectorAll('${TILES}').length >= 7`);
      const inked = `(async (key) => {
        const c = document.querySelector('${TILES}[data-tile="' + key + '"] canvas');
        for (let n = 0; n < 200; n++) {
          const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          let count = 0;
          for (let i = 3; i < d.length; i += 4) if (d[i]) count++;
          if (count > 50) return count;
          await new Promise((done) => setTimeout(done, 50));
        }
        return 0;
      })`;
      assert.ok((await page.evaluate(`${inked}('poincare')`)) > 50, 'the tile Poincaré Sections is empty');
      assert.ok((await page.evaluate(`${inked}('tori')`)) > 50, 'the tile Invariant Tori is empty');
      assert.ok((await page.evaluate(`${inked}('saddle')`)) > 50, 'the tile Saddle Manifolds is empty');
      assert.ok((await page.evaluate(`${inked}('normalForm')`)) > 50, 'the tile Normal Form is empty');
      const stable = await page.evaluate(`(() => {
        const c = document.querySelector('${TILES}[data-tile="normalForm"] canvas'), g = c.getContext('2d');
        g.fillStyle = getComputedStyle(c).getPropertyValue('--violet').trim();
        const v = String(g.fillStyle).match(/[0-9a-f]{2}/gi).map((h) => parseInt(h, 16));
        const d = g.getImageData(0, 0, c.width, c.height).data, out = { rising: 0, falling: 0 };
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 128 || Math.abs(d[i] - v[0]) + Math.abs(d[i + 1] - v[1]) + Math.abs(d[i + 2] - v[2]) > 60) continue;
          const x = (i / 4) % c.width - c.width / 2, y = Math.floor(i / 4 / c.width) - c.height / 2;
          if (x * y < 0) out.rising++;
          else out.falling++;
        }
        return out;
      })()`);
      assert.ok(stable.falling > 10 && stable.falling > 5 * stable.rising, `the stable manifold of the tile Normal Form is not drawn from the upper left to the lower right, ${js(stable)}`);
      await click(page, `${TILES}[data-tile="tori"]`);
      await page.waitFor(`window.BeesonEditor.render() !== ${js(bare)}`);
      await frames(page);
      assert.ok((await render(page)).includes('<div class="backdrop" data-backdrop="tori"></div>'), 'the backdrop of the tile is not written');
      assert.equal(await undoLabel(page), 'Undo Add Backdrop');
      const added = await drawn(page);
      assert.ok(added.count === 1 && added.fitted && added.inked > 1000, js(added));
      assert.deepEqual(page.errors, []);
    });
  }
});

describe('the step at which a backdrop starts', () => {
  const DECK = 'test/pages/backdrop-play.html';
  const PANEL = '#beeson-edit-panel-format';
  const MENU = '.beeson-edit-menu.select';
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
  const exec = (page, id, arg) => page.evaluate(`Promise.resolve(window.BeesonEditor.exec(${js(id)}${arg ? `, ${js(arg)}` : ''})).then(() => true)`);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const undoLabel = (page) => page.evaluate(`window.BeesonEditor.state('edit.undo')`).then((s) => s.label);
  const items = async (page) => {
    await click(page, `${PANEL} [aria-label="Start"]`);
    await page.waitFor(`!!document.querySelector('${MENU}')`);
    return page.evaluate(`[...document.querySelectorAll('${MENU} .item')].map((i) => [i.querySelector('.label')?.textContent ?? i.textContent, i.getAttribute('aria-checked') === 'true'])`);
  };
  async function choose(page, n) {
    const text = await render(page);
    await items(page);
    await page.evaluate(`document.querySelectorAll('${MENU} .item')[${n}].setAttribute('data-pick', '')`);
    await click(page, `${MENU} .item[data-pick]`);
    await page.waitFor(`window.BeesonEditor.render() !== ${js(text)}`);
    await frames(page);
    return render(page);
  }

  for (const platform of ['other']) {
    test(`the Start menu of the Backdrop pane writes data-backdrop-play on the first element of the chosen step, and With the Slide takes it off (${platform})`, async (t) => {
      const page = await browser.newPage({ width: 1600, height: 1000 });
      t.after(() => page.close().catch(() => {}));
      const url = `${server.origin}/${DECK}?edit&still&edit-platform=${platform}`;
      await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
      await page.goto(url);
      await page.waitFor(deckSettled);
      await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
      const source = readFileSync(DECK, 'utf8');
      assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${js(source)})`)).problems, []);
      await page.evaluate('Reveal.slide(1)');
      await frames(page);
      if (!(await page.evaluate(`window.BeesonEditor.state('shell.format')`)).checked) await exec(page, 'shell.format');
      await exec(page, 'backdrop.select');
      await frames(page);
      assert.equal(await page.evaluate('Beeson.backdrops.find((b) => b.el.closest("section") === Reveal.getCurrentSlide()).done'), true, 'the backdrop is not complete in the editor');
      const listed = await items(page);
      await press(page, 'Escape');
      assert.deepEqual(listed.map(([, on]) => on), [false, false, true]);
      assert.deepEqual(listed.map(([text]) => text), ['With the Slide', 'Step 1', 'Step 2'], 'the steps are not named as in the step menu of the Steps pane');
      const first = await choose(page, 1);
      assert.match(first, /<p class="fragment" data-fragment-index="0" data-backdrop-play(="")?>First<\/p>\s*<p class="fragment" data-fragment-index="1">Second<\/p>/);
      assert.equal(await undoLabel(page), 'Undo Start');
      await undo(page);
      assert.equal(await render(page), source);
      const none = await choose(page, 0);
      assert.ok(!none.includes('data-backdrop-play'), none);
      assert.equal(none, source.replace(' data-backdrop-play>', '>'));
      await undo(page);
      assert.equal(await render(page), source);
      assert.deepEqual(page.errors, []);
    });
  }
});
