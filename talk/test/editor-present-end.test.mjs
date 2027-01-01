import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, click, clickText, drag, frames, press, render, saveAndReopen, selectFigure } from './helpers/editor.mjs';

const SHOWN_AT = `(() => { const heading = (s) => s?.querySelector('h1, h2')?.textContent; const shown = document.querySelector('dialog.beeson-edit-presenter .shot.current .pic')?.shadowRoot?.querySelector('.slides > section'); return [...document.querySelectorAll('.reveal .slides > section')].findIndex((s) => heading(s) === heading(shown)) + 1; })()`;

describe('the end of Present past its last slide', () => {
  const PLATFORMS = ['mac', 'other'];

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
  const exec = (page, id) => page.evaluate(`window.BeesonEditor.exec(${js(id)})`).then(() => frames(page));

  async function load(t, platform, n = 0, deck = 'test-deck.html') {
    const text = readFileSync(deck, 'utf8');
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${deck}?edit&still&theme=light&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = text;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(text)})`);
    assert.deepEqual(s.problems, []);
    if (n) await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const transitionAt = async (page, n) => {
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page.evaluate(`['none', 'fade', 'magic'].filter((k) => window.BeesonEditor.state('slide.transition.' + k).checked)`);
  };

  for (const platform of ['other']) {
    test(`Duplicate Slide keeps the transition of the original and gives it to the copy (${platform})`, async (t) => {
      const page = await load(t, platform, 2);
      await exec(page, 'slide.transition.none');
      assert.deepEqual(await transitionAt(page, 2), ['none']);
      assert.deepEqual(await transitionAt(page, 3), ['fade']);
      const before = await render(page);
      await exec(page, 'slide.duplicate');
      assert.equal(await page.evaluate('Reveal.getTotalSlides()'), 14);
      assert.deepEqual(await transitionAt(page, 2), ['none'], 'the slide before the original lost its transition');
      assert.deepEqual(await transitionAt(page, 3), ['fade'], 'the original lost its transition');
      assert.deepEqual(await transitionAt(page, 4), ['fade'], 'the copy does not have the transition of the original');
      const done = await render(page);
      await page.evaluate('window.BeesonEditor.undo()');
      assert.equal(await render(page), before, 'the duplicate is not one entry undone byte for byte');
      await page.evaluate('window.BeesonEditor.redo()');
      assert.equal(await render(page), done);
      await saveAndReopen(page);
      assert.deepEqual(page.errors, []);
    });
  }

  const switchAt = (page) => page.evaluate(`(() => { const l = [...document.querySelectorAll('.beeson-edit-inspector label')].find((l) => l.textContent.trim() === 'Caption'); const r = l.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);

  for (const platform of ['other']) {
    test(`Caption turned off and on again puts back the caption with its text (${platform})`, async (t) => {
      const page = await load(t, platform, 4);
      await selectFigure(page, 'img.for-light');
      await exec(page, 'figure.caption');
      assert.ok(!(await render(page)).includes('Zero-velocity curves at'), 'Caption off keeps the caption');
      const off = await render(page);
      await exec(page, 'figure.caption');
      await byteExact(page);
      await page.evaluate('window.BeesonEditor.undo()');
      assert.equal(await render(page), off);
      await page.evaluate('window.BeesonEditor.redo()');
      await byteExact(page);
      await saveAndReopen(page);
      assert.deepEqual(page.errors, []);
    });

    test(`Caption on a picture without a caption writes the caption only once it has text (${platform})`, async (t) => {
      const page = await load(t, platform, 10);
      await selectFigure(page, 'video.for-light');
      await exec(page, 'figure.caption');
      assert.ok(await page.evaluate(`!!Reveal.getCurrentSlide().querySelector('.figure-box > .caption')`), 'Caption does not show a caption to type into');
      await byteExact(page);
      await sleep(100);
      await page.send('Input.insertText', { text: 'x' });
      await frames(page);
      assert.match(await render(page), /<p class="caption">x<\/p>\s*<\/div>/);
      await page.evaluate('window.BeesonEditor.undo()');
      await byteExact(page);
      await selectFigure(page, 'video.for-light');
      await exec(page, 'figure.caption');
      await page.evaluate('document.activeElement.blur()');
      await sleep(100);
      assert.ok(await page.evaluate(`!Reveal.getCurrentSlide().querySelector('.figure-box > .caption')`), 'an empty caption stays on the page');
      await byteExact(page);
      await byteExact(page);
      await saveAndReopen(page);
      assert.deepEqual(page.errors, []);
    });

    test(`the Caption switch of the Image pane shows an empty caption, which Caption takes off again (${platform})`, async (t) => {
      const page = await load(t, platform, 0, 'test/pages/editor-multi.html');
      await selectFigure(page, 'img.for-light');
      await click(page, await page.evaluate(`(() => { const b = [...document.querySelectorAll('.beeson-edit-inspector .ed-tabs button')].find((b) => b.textContent.trim() === 'Image'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
      await frames(page);
      await clickText(page, await switchAt(page));
      await sleep(150);
      const shown = `!!document.querySelector('figure > figcaption')`;
      assert.equal(await page.evaluate(shown), true, 'the switch does not show a caption');
      await byteExact(page);
      await exec(page, 'figure.caption');
      assert.equal(await page.evaluate(shown), false, 'Caption does not take the empty caption off');
      assert.equal((await page.evaluate(`window.BeesonEditor.state('figure.caption')`)).checked, false);
      await byteExact(page);
      await selectFigure(page, 'img.for-light');
      await exec(page, 'figure.caption');
      await page.send('Input.insertText', { text: 'A caption' });
      await frames(page);
      assert.match(await render(page), /<figcaption class="caption">A caption<\/figcaption>\s*<\/figure>/);
      assert.deepEqual(page.errors, []);
    });
  }

  const SHOW = `document.querySelector('.beeson-edit-show iframe.finished')?.contentWindow`;
  const showReady = `(() => { try { const w = ${SHOW}; return !!w?.Reveal?.isReady() && (!w.MathJax || (w.MathJax.startup?.promise?.then(() => true) ?? false)); } catch { return false; } })()`;
  async function present(t, platform, n) {
    const page = await load(t, platform, n);
    await press(page, 'Mod+Enter');
    await page.waitFor(showReady, 20000);
    await frames(page);
    return page;
  }

  for (const platform of ['other']) {
    test(`the show played by Present returns to the editor at a move forward past its last slide (${platform})`, async (t) => {
      const page = await load(t, platform, 12);
      for (const key of ['ArrowRight', 'Enter', 'Space', 'PageDown', 'n']) {
        await press(page, 'Mod+Enter');
        await page.waitFor(showReady, 20000);
        await frames(page);
        assert.equal(await page.evaluate(`${SHOW}.Reveal.isLastSlide()`), true);
        await press(page, key);
        await page.waitFor(`!document.querySelector('.beeson-edit-show')`, 5000).catch(() => {});
        assert.equal(await page.evaluate(`!!document.querySelector('.beeson-edit-show')`), false, `${js(key)} at the last slide does not end the show`);
        assert.equal(await page.evaluate('Reveal.getIndices().h'), 12);
      }
      await byteExact(page);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`after a show, a menu that opens does not compute the style of the whole editor again (${platform})`, async (t) => {
      const page = await present(t, platform, 0);
      await press(page, 'Escape');
      await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
      await frames(page);
      await page.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories: ['devtools.timeline'] } });
      await page.evaluate(`document.querySelector('.beeson-edit-menubar [role="menuitem"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
      await page.waitFor(`!!document.querySelector('[role="menu"]')`);
      await frames(page);
      const ended = page.next('Tracing.tracingComplete');
      await page.send('Tracing.end');
      const { stream } = await ended;
      let text = '';
      for (let eof = false; !eof;) {
        const part = await page.send('IO.read', { handle: stream, size: 1 << 20 });
        text += part.base64Encoded ? Buffer.from(part.data, 'base64').toString('utf8') : part.data;
        eof = part.eof;
      }
      const styled = JSON.parse(text).traceEvents.filter((e) => e.name === 'UpdateLayoutTree').map((e) => e.args.elementCount);
      assert.ok(styled.length, 'the trace has no computation of a style');
      const whole = await page.evaluate(`document.querySelectorAll('body *').length`);
      assert.ok(Math.max(...styled) < whole / 4, `of ${whole} elements the style of ${Math.max(...styled)} elements is computed`);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`the show played by Present goes through the steps of its last slides before it ends (${platform})`, async (t) => {
      const page = await present(t, platform, 11);
      const steps = await page.evaluate(`${SHOW}.Reveal.availableFragments().next`);
      await press(page, 'ArrowRight');
      await sleep(200);
      if (steps) assert.equal(await page.evaluate(`${SHOW}.Reveal.getIndices().h`), 11, 'a step of slide 12 is skipped');
      for (let i = 0; i < 10 && (await page.evaluate(`${SHOW}.Reveal.getIndices().h`)) < 12; i++) {
        await press(page, 'ArrowRight');
        await sleep(200);
      }
      assert.equal(await page.evaluate(`${SHOW}.Reveal.getIndices().h`), 12);
      assert.equal(await page.evaluate(`!!document.querySelector('.beeson-edit-show')`), true, 'the show ends at the arrival on its last slide');
      await press(page, 'Escape');
      await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
      assert.deepEqual(page.errors, []);
    });
  }

  test('a deck opened by itself stays at its last slide at a key forward', async (t) => {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.goto(`${server.origin}/test-deck.html?still#/12`);
    await page.waitFor(deckSettled);
    for (const key of ['ArrowRight', 'Space', 'Enter']) await press(page, key);
    await sleep(300);
    assert.equal(await page.evaluate('Reveal.getIndices().h'), 12);
    assert.equal(await page.evaluate('location.search'), '?still');
    assert.deepEqual(page.errors, []);
  });

  const DISPLAY = 'dialog.beeson-edit-presenter[open]';
  async function display(t, platform, n) {
    const page = await load(t, platform, n);
    await page.evaluate(`(() => { window.open = () => null; return true; })()`);
    await press(page, 'Alt+Enter');
    await page.waitFor(`!!document.querySelector(${js(DISPLAY)})`, 20000);
    await frames(page);
    return page;
  }
  const slideOf = (page) => page.evaluate(SHOWN_AT);

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`the presenter display drops a typed number at another key, and a number out of range goes to the first or the last slide (${platform})`, async (t) => {
      const page = await display(t, platform, 5);
      assert.equal(await slideOf(page), 6);
      for (const key of ['2', 'ArrowLeft', 'Enter']) await press(page, key);
      await sleep(200);
      assert.equal(await slideOf(page), 6, 'the number is kept after another key');
      for (const key of ['9', '9', 'Enter']) await press(page, key);
      await sleep(200);
      assert.equal(await slideOf(page), 13, '99 and Return do not go to the last slide');
      for (const key of ['0', 'Enter']) await press(page, key);
      await sleep(200);
      assert.equal(await slideOf(page), 1, '0 and Return do not go to the first slide');
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`the show played by Present goes to the first or the last slide for a number out of range (${platform})`, async (t) => {
      const page = await present(t, platform, 5);
      for (const key of ['9', '9', 'Enter']) await press(page, key);
      await sleep(300);
      assert.equal(await page.evaluate(`${SHOW}.Reveal.getIndices().h`), 12);
      for (const key of ['0', 'Enter']) await press(page, key);
      await sleep(300);
      assert.equal(await page.evaluate(`${SHOW}.Reveal.getIndices().h`), 0);
      await press(page, 'Escape');
      await page.waitFor(`!document.querySelector('.beeson-edit-show')`);
      assert.deepEqual(page.errors, []);
    });
  }

  const centerOf = (page, selector) => page.evaluate(`(() => { const r = [...Reveal.getCurrentSlide().querySelectorAll(${js(selector)})].map((e) => e.getBoundingClientRect()).find((r) => r.width); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const rotorShown = (page) => page.evaluate(`(() => { const g = document.querySelector('.beeson-rotor'); return !!g && getComputedStyle(g).display !== 'none' && g.getBoundingClientRect().width > 0; })()`);

  for (const platform of ['other']) {
    test(`a group in a selection of several elements is turned as one object about its center (${platform})`, async (t) => {
      const page = await load(t, platform, 4);
      await selectFigure(page, 'img.for-light');
      await click(page, '.reveal section.present > p', { modifiers: 'Shift' });
      await exec(page, 'arrange.group');
      await click(page, '.reveal section.present > h2', { modifiers: 'Shift' });
      await frames(page);
      assert.equal(await page.evaluate('window.BeesonEditor.selection().length'), 3);
      assert.equal(await rotorShown(page), true, 'the selection does not have a rotate handle');
      const grouped = await render(page);
      const before = { p: await centerOf(page, 'p'), img: await centerOf(page, 'img.for-light'), h2: await centerOf(page, 'h2') };
      await drag(page, '.beeson-rotor', { dx: 120, dy: 60 });
      await frames(page);
      const dragged = { p: await centerOf(page, 'p'), img: await centerOf(page, 'img.for-light'), h2: await centerOf(page, 'h2') };
      assert.ok(Math.abs(gap(dragged.p, dragged.img) - gap(before.p, before.img)) < 2, 'the handle moves the members of the group apart');
      assert.ok(gap(dragged.p, before.p) > 10, 'the handle does not turn the group about its center');
      assert.ok(gap(dragged.h2, before.h2) < 2, 'the handle does not turn the heading about its own center');
      await page.evaluate('window.BeesonEditor.undo()');
      assert.equal(await render(page), grouped);
      await page.evaluate(`window.BeesonEditor.exec('arrange.setRotation', { deg: 20 })`);
      await frames(page);
      const now = { p: await centerOf(page, 'p'), img: await centerOf(page, 'img.for-light'), h2: await centerOf(page, 'h2') };
      assert.ok(Math.abs(gap(now.p, now.img) - gap(before.p, before.img)) < 2, 'the members of the group are moved apart');
      assert.ok(gap(now.p, before.p) > 20, 'the group is not turned about its center');
      assert.ok(gap(now.h2, before.h2) < 2, 'the heading is not turned about its own center');
      const angle = (a, b) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      assert.ok(Math.abs(angle(now.p, now.img) - angle(before.p, before.img) - 20) < 1.5, 'the group is not turned by the angle');
      const turned = await render(page);
      assert.match(turned, /<h2 style="rotate: 20deg">/);
      await page.evaluate('window.BeesonEditor.undo()');
      assert.equal(await render(page), grouped);
      await page.evaluate('window.BeesonEditor.redo()');
      assert.equal(await render(page), turned);
      await saveAndReopen(page);
      assert.deepEqual(page.errors, []);
    });
  }

  async function command(page, platform, key, name) {
    const base = { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers: platform === 'mac' ? 4 : 2 };
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, commands: [name] });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  const endOf = (page) => page.evaluate(`(() => {
  const li = [...Reveal.getCurrentSlide().querySelectorAll('li')].find((e) => e.textContent.includes('Two elements with the same index'));
  const node = li.lastChild, end = node.data.trimEnd().length;
  const r = document.createRange();
  r.setStart(node, end - 2);
  r.setEnd(node, end - 1);
  const b = r.getBoundingClientRect();
  return { x: b.left + 1, y: b.top + b.height / 2 };
})()`);

  for (const platform of PLATFORMS) {
    test(`a paste of several lines into a list item makes an item of each line (${platform})`, async (t) => {
      const page = await load(t, platform, 2);
      await page.send('Browser.grantPermissions', { origin: server.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(() => {});
      await clickText(page, await endOf(page));
      await press(page, 'End');
      await page.evaluate(`navigator.clipboard.writeText(' one\\ntwo\\nthree')`);
      await command(page, platform, 'v', 'paste');
      await sleep(200);
      await frames(page);
      const pasted = '<li class="fragment" data-fragment-index="2">Two elements with the same index are shown together. one</li>';
      const text = await render(page);
      assert.ok(!text.includes('one<br>two'), 'the lines are written as line breaks of one item');
      assert.ok(text.includes(pasted), 'the first line is not pasted at the caret');
      assert.match(text.slice(text.indexOf(pasted) + pasted.length), /^\s*<li class="fragment" data-fragment-index="2">two<\/li>\s*<li class="fragment" data-fragment-index="2">three<\/li>/);
      assert.equal(await page.evaluate(`window.getSelection().anchorNode.parentElement.closest('li')?.textContent`), 'three', 'the caret is not at the end of the last item');
      await page.evaluate('window.BeesonEditor.undo()');
      await byteExact(page);
      await page.evaluate('window.BeesonEditor.redo()');
      assert.equal(await render(page), text);
      await page.evaluate('window.BeesonEditor.undo()');
      await clickText(page, await endOf(page));
      await press(page, 'End');
      await page.evaluate(`window.BeesonEditor.exec('edit.paste', ' one\\ntwo\\nthree')`);
      await frames(page);
      assert.equal(await render(page), text, 'Paste of the Edit menu does not make an item of each line');
      await saveAndReopen(page);
      assert.deepEqual(page.errors, []);
    });
  }
});

describe('the slide shown after a show ends', () => {
  const PLATFORMS = ['mac', 'other'];
  const LAST = 12;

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
  const within = (page, expression, timeout) => page.waitFor(expression, timeout).then(() => true, () => false);

  async function load(t, platform, n = 0) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/test-deck.html?edit&still&theme=light&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(readFileSync('test-deck.html', 'utf8'))})`);
    assert.deepEqual(s.problems, []);
    if (n) await page.evaluate(`Reveal.slide(${n})`);
    await page.evaluate(`(() => { const real = window.open; window.__shows = []; window.open = function (...a) { const w = real.apply(window, a); window.__shows.push(w); return w; }; return true; })()`);
    await frames(page);
    return page;
  }

  const SHOW = `document.querySelector('.beeson-edit-show iframe.finished')?.contentWindow`;
  const TAB = 'window.__shows?.at(-1)';
  const ready = (w) => `(() => { try { const w = ${w}; return !!w?.Reveal?.isReady() && (!w.MathJax || (w.MathJax.startup?.promise?.then(() => true) ?? false)); } catch { return false; } })()`;
  const stageGone = `!document.querySelector('.beeson-edit-show')`;

  async function present(t, platform, n) {
    const page = await load(t, platform, n);
    await press(page, 'Mod+Enter');
    await page.waitFor(ready(SHOW), 20000);
    await frames(page);
    return page;
  }

  const SPEAKER = 'window.__speakerKept';
  const CURRENT = `${SPEAKER}?.document.querySelector('#current-slide iframe')?.contentWindow`;
  const keepSpeaker = (w) => `(() => { const w = ${w}; const real = w.open; w.open = function (...a) { const v = real.apply(w, a); window.__speakerKept = v; return v; }; return true; })()`;

  const clickIn = (w) => `(() => {
  const w = ${w};
  const el = w.Reveal.getCurrentSlide().querySelector('h1, h2') ?? w.Reveal.getCurrentSlide();
  const r = el.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, composed: true, clientX: r.left + 8, clientY: r.top + r.height / 2, button: 0, isPrimary: true, pointerId: 1 };
  el.dispatchEvent(new w.PointerEvent('pointerdown', o));
  el.dispatchEvent(new w.PointerEvent('pointerup', o));
  el.dispatchEvent(new w.MouseEvent('click', o));
  return true;
})()`;
  const keyIn = (w, key, keyCode) => `(${w}.document.dispatchEvent(new KeyboardEvent('keydown', { key: ${js(key)}, keyCode: ${keyCode}, bubbles: true, cancelable: true })), true)`;

  async function openSpeaker(page, w) {
    await page.evaluate(keepSpeaker(w));
    await press(page, 's');
    await page.waitFor(ready(CURRENT), 20000);
    await sleep(1200);
  }

  const toStepEnd = (w, n) => `(() => { const R = ${w}.Reveal; R.slide(${n}); while (R.availableFragments().next) R.nextFragment(); return R.availableFragments().next === false; })()`;
  const twice = (w, how) => `(() => { for (let i = 0; i < 2; i++) ${how === 'click' ? clickIn(w) : keyIn(w, 'ArrowRight', 39)}; return true; })()`;

  const DISPLAY = `!!document.querySelector('dialog.beeson-edit-presenter[open]')`;
  for (const platform of ['other']) {
    test(`Presenter View ended by two quick keys or clicks in its tab leaves the editor on the last slide (${platform})`, async (t) => {
      for (const how of ['key', 'click']) {
        const page = await load(t, platform, LAST - 1);
        await press(page, 'Alt+Enter');
        await page.waitFor(`${DISPLAY} && ${ready(TAB)}`, 20000);
        await sleep(1200);
        assert.equal(await page.evaluate(toStepEnd(TAB, LAST - 1)), true);
        await page.waitFor(`${SHOWN_AT} === ${LAST}`, 5000);
        await sleep(1200);
        assert.equal(await page.evaluate('Reveal.getIndices().h'), LAST - 1);
        await page.evaluate(twice(TAB, how));
        assert.ok(await within(page, `!${DISPLAY}`, 5000), `two ${how}s in the tab do not end the show`);
        assert.equal(await page.evaluate('Reveal.getIndices().h'), LAST, `two quick ${how}s leave the editor on another slide than the last`);
        assert.deepEqual(page.errors, []);
      }
    });
  }

  for (const platform of ['other']) {
    test(`Present ended by two quick keys or clicks in the speaker view leaves the editor on the slide that the speaker view showed last (${platform})`, async (t) => {
      for (const how of ['key', 'click']) {
        const page = await present(t, platform, LAST - 1);
        await openSpeaker(page, SHOW);
        assert.equal(await page.evaluate(toStepEnd(SHOW, LAST - 1)), true);
        assert.ok(await within(page, `(() => { try { const R = ${CURRENT}.Reveal; return R.getIndices().h === ${LAST - 1} && !R.availableFragments().next; } catch { return false; } })()`, 3000), 'the speaker view is not at the last step of slide 12');
        await page.evaluate(twice(CURRENT, how));
        assert.ok(await within(page, stageGone, 5000), `two ${how}s in the speaker view do not end the show`);
        assert.equal(await page.evaluate('Reveal.getIndices().h'), LAST, `two quick ${how}s leave the editor on another slide than the last`);
        assert.deepEqual(page.errors, []);
      }
    });
  }
});
