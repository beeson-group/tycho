import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, deckUrl, launch, printView } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { clickText, drag, frames, press, render, saveAndReopen, state } from './helpers/editor.mjs';
import { layers, pickLayer, selectedLayers } from './helpers/layers.mjs';

describe('the order of the layers', () => {
  const DECK = 'test-deck.html';
  const slideOf = (deck, has) => [...readFileSync(deck, 'utf8').matchAll(/<section[\s\S]*?<\/section>/g)].findIndex((m) => has(m[0]));
  const FIGURES = slideOf(DECK, (s) => s.includes('Figures are first class citizens'));
  const PLATFORMS = ['mac', 'other'];
  const KEYS = {
    mac: { front: 'Mod+Shift+F', forward: 'Mod+Alt+Shift+F', backward: 'Mod+Alt+Shift+B', back: 'Mod+Shift+B' },
    other: { front: 'Mod+Shift+ArrowUp', forward: 'Mod+ArrowUp', backward: 'Mod+ArrowDown', back: 'Mod+Shift+ArrowDown' },
  };
  const S = '.reveal section.present';
  const EL = { h2: `${S} > h2`, p: `${S} > p`, ul: `${S} > ul`, figure: `${S} > figure` };
  const ROWS = { h2: 'Figures are first', p: 'Export your matplotlib', ul: 'Dark and light mode', figure: 'Zero-velocity' };

  let browser;
  let offline;
  let server;
  before(async () => {
    browser = await launch({ offline: false });
    offline = await launch();
    server = await serve('.');
  });
  after(async () => {
    await browser?.close();
    await offline?.close();
    server?.close();
  });

  const js = (v) => JSON.stringify(v);
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const orders = async (page) => Object.fromEntries(await Promise.all(['front', 'forward', 'backward', 'back'].map(async (o) => [o, (await state(page, `arrange.order.${o}`)).enabled])));
  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((e) => e.localName)`);
  const rows = async (page) => (await layers(page)).filter((name) => name !== 'Backdrop');
  const named = async (page) => (await rows(page)).map((r) => Object.keys(ROWS).find((k) => r.startsWith(ROWS[k])) ?? r);

  async function load(t, platform, { n = FIGURES, deck = DECK } = {}) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function pick(page, selector, name) {
    await clickText(page, selector);
    await frames(page);
    if (js(await selected(page)) !== js([name])) await press(page, 'Escape');
    await frames(page);
    assert.deepEqual(await selected(page), [name]);
  }

  async function layer(page, platform, name, order) {
    await pick(page, EL[name], name);
    await press(page, KEYS[platform][order]);
    await frames(page);
  }

  async function checkEdit(page, edited, base) {
    assert.notEqual(edited, base);
    await undo(page);
    await frames(page);
    assert.equal(await render(page), base, 'the undo does not give the file back byte for byte');
    await redo(page);
    await frames(page);
    assert.equal(await render(page), edited);
    await saveAndReopen(page, `r15-2-${Math.random().toString(36).slice(2)}.html`);
    assert.deepEqual(page.errors, []);
  }

  const textOverPicture = (selector) => `(() => {
  const el = document.querySelector(${js(selector)});
  const img = [...el.closest('section').querySelectorAll('figure img')].find((i) => i.getClientRects().length);
  const b = img.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(el);
  for (const r of range.getClientRects()) {
    const x = Math.min(r.right, b.right) - 12, y = r.top + r.height / 2;
    if (x > Math.max(r.left, b.left) + 4 && y > b.top && y < b.bottom) return { x, y };
  }
  return null;
})()`;
  const childAt = (page, at, slide = S) => page.evaluate(`(() => {
  const hit = document.elementsFromPoint(${at.x}, ${at.y}).find((e) => e.closest(${js(slide)}));
  const child = hit?.closest(${js(slide + ' > *')});
  return child ? child.localName : null;
})()`);

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`${platform}: a figure dragged over the heading and the paragraph is sent behind both by Send to Back`, async (t) => {
      const page = await load(t, platform);
      const scale = await page.evaluate(`document.querySelector(${js(S)}).getBoundingClientRect().width / 1920`);
      const img = await page.evaluate(`(() => { const r = [...document.querySelectorAll(${js(S + ' figure img')})].find((i) => i.getClientRects().length).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await clickText(page, img);
      await frames(page);
      assert.deepEqual(await selected(page), ['figure']);
      await drag(page, img, { dx: -556 * scale, dy: -226 * scale, steps: 12 });
      await frames(page);
      const dragged = await render(page);
      assert.notEqual(dragged, page.source);
      const overH2 = await page.evaluate(textOverPicture(EL.h2));
      const overP = await page.evaluate(textOverPicture(EL.p));
      assert.ok(overH2 && overP, 'the figure is not dragged over the heading and the paragraph');
      assert.equal(await childAt(page, overH2), 'figure');
      assert.equal(await childAt(page, overP), 'figure');
      assert.deepEqual(await orders(page), { front: false, forward: false, backward: true, back: true });

      await press(page, KEYS[platform].back);
      await frames(page);
      assert.equal(await childAt(page, overH2), 'h2', 'Send to Back leaves the figure over the heading');
      assert.equal(await childAt(page, overP), 'p', 'Send to Back leaves the figure over the paragraph');
      assert.equal((await named(page)).at(-1), 'figure', 'the figure is not at the back');
      assert.deepEqual(await orders(page), { front: true, forward: true, backward: false, back: false });
      const back = await render(page);
      await checkEdit(page, back, dragged);

      const file = `.r15-2-back-${platform}.html`;
      writeFileSync(file, back);
      t.after(() => rmSync(file, { force: true }));
      const show = await offline.newPage({ width: 1600, height: 1000 });
      const inDeck = async () => {
        await show.evaluate(`(() => { const s = [...document.querySelectorAll('.reveal .slides section')].filter((x) => x.textContent.includes('Figures are first')).at(-1); s.scrollIntoView(); s.id = 'r15-2'; return true; })()`);
        const at = await show.evaluate(textOverPicture('#r15-2 > h2'));
        assert.ok(at, 'the figure is not over the heading in the deck');
        return childAt(show, at, '#r15-2');
      };
      await show.goto(deckUrl(file, 'still', `/${FIGURES}`));
      await show.waitFor(deckSettled);
      assert.equal(await inDeck(), 'h2', 'the show draws the figure over the heading');
      await printView(show, deckUrl(file, 'print-pdf&still'));
      assert.equal(await inDeck(), 'h2', 'the print view draws the figure over the heading');
    });

    if (platform === 'other') test(`${platform}: Send to Back and Send Backward pass the texts in the flow, one layer at a time`, async (t) => {
      const page = await load(t, platform);
      assert.deepEqual(await named(page), ['figure', 'ul', 'p', 'h2']);
      await pick(page, EL.ul, 'ul');
      assert.deepEqual(await orders(page), { front: true, forward: true, backward: true, back: true }, 'a command that passes a text in the flow is dimmed');
      await press(page, KEYS[platform].back);
      await frames(page);
      assert.deepEqual(await named(page), ['figure', 'p', 'h2', 'ul'], 'Send to Back does not put the list behind the texts');
      assert.deepEqual(await orders(page), { front: true, forward: true, backward: false, back: false });
      await undo(page);
      await frames(page);
      assert.equal(await render(page), page.source, 'the undo does not give the file back byte for byte');

      await layer(page, platform, 'ul', 'backward');
      assert.deepEqual(await named(page), ['figure', 'p', 'ul', 'h2'], 'Send Backward does not pass one layer');
      await layer(page, platform, 'ul', 'backward');
      assert.deepEqual(await named(page), ['figure', 'p', 'h2', 'ul']);
      await layer(page, platform, 'ul', 'forward');
      assert.deepEqual(await named(page), ['figure', 'p', 'ul', 'h2'], 'Bring Forward does not pass one layer');
      await layer(page, platform, 'ul', 'forward');
      assert.deepEqual(await named(page), ['figure', 'ul', 'p', 'h2']);
      assert.equal(await render(page), page.source, 'a declaration is left once the list is back in the order of the file');
      await layer(page, platform, 'p', 'forward');
      assert.deepEqual(await named(page), ['figure', 'p', 'ul', 'h2']);
      await layer(page, platform, 'p', 'backward');
      assert.equal(await render(page), page.source);
      assert.deepEqual(page.errors, []);
    });

  }
});

describe('Bring Forward and Send Backward pass one layer', () => {
  const DECK = 'test-deck.html';
  const slideOf = (text, has) => [...text.matchAll(/<section[\s\S]*?<\/section>/g)].findIndex((m) => has(m[0]));
  const SOURCE = readFileSync(DECK, 'utf8');
  const STEPS = slideOf(SOURCE, (s) => s.includes('Show your steps one at a time'));
  const KEYS = {
    mac: { front: 'Mod+Shift+F', forward: 'Mod+Alt+Shift+F', backward: 'Mod+Alt+Shift+B', back: 'Mod+Shift+B' },
    other: { front: 'Mod+Shift+ArrowUp', forward: 'Mod+ArrowUp', backward: 'Mod+ArrowDown', back: 'Mod+Shift+ArrowDown' },
  };
  const LABELS = { front: 'Bring to Front', forward: 'Bring Forward', backward: 'Send Backward', back: 'Send to Back' };
  const S = '.reveal section.present';

  const FOOT = '<div class="foot">Slides can have backdrops';
  const QR = '<div class="qr" data-qr="https://github.com/beeson-group/slides">';
  const OVERLAPS = SOURCE.replace(FOOT, '<div class="foot" style="translate: 0px -150px">Slides can have backdrops')
    .replace(QR, '<div class="qr" data-qr="https://github.com/beeson-group/slides" style="translate: -1589px -245px">');

  const STEP_EL = { h2: `${S} > h2`, p: `${S} > p`, ul: `${S} > ul`, foot: `${S} > .foot` };
  const STEP_ROWS = { h2: 'Show your steps', p: 'Design the complete', ul: 'Each step is', foot: 'Slides can have' };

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
  const undo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.undo()).then(() => true)');
  const redo = (page) => page.evaluate('Promise.resolve(window.BeesonEditor.redo()).then(() => true)');
  const orders = async (page) => Object.fromEntries(await Promise.all(['front', 'forward', 'backward', 'back'].map(async (o) => [o, (await state(page, `arrange.order.${o}`)).enabled])));
  const rows = async (page) => (await layers(page)).filter((name) => name !== 'Backdrop');
  const named = async (page, names) => (await rows(page)).map((r) => Object.keys(names).find((k) => r.startsWith(names[k])) ?? r);

  async function load(t, platform, n) {
    const file = `.r16-2-${platform}-${n}.html`;
    writeFileSync(file, OVERLAPS);
    t.after(() => rmSync(file, { force: true }));
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/${file}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = OVERLAPS;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const pick = (page, names, name) => pickLayer(page, names[name]);

  const isSelected = async (page, names, name) => (await selectedLayers(page)).every((now) => now.startsWith(names[name]));

  async function layer(page, platform, order, names, name) {
    await pick(page, names, name);
    const base = await render(page);
    await press(page, KEYS[platform][order]);
    await frames(page);
    const edited = await render(page);
    if (edited === base) return edited;
    assert.equal((await state(page, 'edit.undo')).label, `Undo ${LABELS[order]}`);
    await undo(page);
    await frames(page);
    assert.equal(await render(page), base, `the undo of ${LABELS[order]} does not give the text back byte for byte`);
    assert.ok(await isSelected(page, names, name), `the undo of ${LABELS[order]} selects another element`);
    await redo(page);
    await frames(page);
    assert.equal(await render(page), edited);
    assert.ok(await isSelected(page, names, name), `the redo of ${LABELS[order]} selects another element`);
    return edited;
  }

  const overlap = (page, a, b) => page.evaluate(`(() => {
  const el = document.querySelector(${js(a)});
  const box = [...document.querySelectorAll(${js(b)})].find((e) => e.getClientRects().length).getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(el);
  for (const r of range.getClientRects()) {
    const x = Math.max(r.left, box.left) + 12, y = r.top + r.height / 2;
    if (x < Math.min(r.right, box.right) - 4 && y > box.top && y < box.bottom) return { x, y };
  }
  return null;
})()`);
  const topAt = (page, at, els) => page.evaluate(`(() => {
  const els = ${js(els)};
  for (const hit of document.elementsFromPoint(${at.x}, ${at.y})) {
    const k = Object.keys(els).find((n) => document.querySelector(els[n]).contains(hit));
    if (k) return k;
  }
  return null;
})()`);

  for (const platform of ['other']) {
    test(`${platform}: Bring Forward and Send Backward of the list of slide 3 pass one layer, past the backdrop (G4)`, async (t) => {
      const page = await load(t, platform, STEPS);
      const pair = { foot: STEP_EL.foot, ul: STEP_EL.ul };
      const at = await overlap(page, STEP_EL.foot, STEP_EL.ul);
      assert.ok(at, 'the foot is not over the list');
      assert.deepEqual(await named(page, STEP_ROWS), ['foot', 'ul', 'p', 'h2']);
      assert.equal(await topAt(page, at, pair), 'foot');
      await pick(page, STEP_ROWS, 'ul');
      assert.deepEqual(await orders(page), { front: true, forward: true, backward: true, back: true });

      await layer(page, platform, 'forward', STEP_ROWS, 'ul');
      assert.deepEqual(await named(page, STEP_ROWS), ['ul', 'foot', 'p', 'h2'], 'Bring Forward does not pass the foot');
      assert.equal(await topAt(page, at, pair), 'ul', 'the foot is drawn over the list brought forward');
      assert.deepEqual(await orders(page), { front: false, forward: false, backward: true, back: true }, 'Send Backward or Send to Back is dimmed');

      await layer(page, platform, 'backward', STEP_ROWS, 'ul');
      assert.deepEqual(await named(page, STEP_ROWS), ['foot', 'ul', 'p', 'h2']);
      assert.equal(await topAt(page, at, pair), 'foot');
      assert.equal(await render(page), page.source, 'a declaration is left once the list is back in the order of the file');
      assert.deepEqual(await orders(page), { front: true, forward: true, backward: true, back: true });

      await layer(page, platform, 'backward', STEP_ROWS, 'ul');
      assert.deepEqual(await named(page, STEP_ROWS), ['foot', 'p', 'ul', 'h2'], 'Send Backward does not pass one layer');
      await layer(page, platform, 'back', STEP_ROWS, 'ul');
      assert.deepEqual(await named(page, STEP_ROWS), ['foot', 'p', 'h2', 'ul']);
      assert.deepEqual(await orders(page), { front: true, forward: true, backward: false, back: false });
      await layer(page, platform, 'front', STEP_ROWS, 'ul');
      assert.deepEqual(await named(page, STEP_ROWS), ['ul', 'foot', 'p', 'h2']);
      assert.equal(await topAt(page, at, pair), 'ul');
      await layer(page, platform, 'backward', STEP_ROWS, 'ul');
      assert.deepEqual(await named(page, STEP_ROWS), ['foot', 'ul', 'p', 'h2']);
      assert.equal(await render(page), page.source, 'a declaration is left once the list is back in the order of the file');
      const { text } = await saveAndReopen(page, `.r16-2-g4-${platform}.html`);
      assert.equal(text, page.source);
      assert.deepEqual(page.errors, []);
    });

  }
});

describe('layers change the display order, not the steps', () => {
  const SOURCE = readFileSync('test-deck.html', 'utf8');
  const slideOf = (text, has) => [...text.matchAll(/<section[\s\S]*?<\/section>/g)].findIndex((m) => has(m[0]));
  const STEPS = slideOf(SOURCE, (s) => s.includes('Show your steps one at a time'));
  const LAYOUTS = 'test/pages/editor-layouts.html';
  const LAYOUTS_SOURCE = readFileSync(LAYOUTS, 'utf8');
  const PLATFORMS = ['mac', 'other'];
  const KEYS = {
    mac: { front: 'Mod+Shift+F', forward: 'Mod+Alt+Shift+F', backward: 'Mod+Alt+Shift+B', back: 'Mod+Shift+B', undo: 'Mod+Z', redo: 'Mod+Shift+Z' },
    other: { front: 'Mod+Shift+ArrowUp', forward: 'Mod+ArrowUp', backward: 'Mod+ArrowDown', back: 'Mod+Shift+ArrowDown', undo: 'Mod+Z', redo: 'Mod+Shift+Z' },
  };
  const S = '.reveal section.present';

  const FOOT = '<div class="foot">Slides can have backdrops';
  const MOVED_FOOT = '<div class="foot" style="translate: 0px -150px">Slides can have backdrops';
  const QR = '<div class="qr" data-qr="https://github.com/beeson-group/slides">';
  const OVERLAPS = SOURCE.replace(FOOT, MOVED_FOOT).replace(QR, QR.replace('>', ' style="translate: -1589px -245px">'));

  const STEP_EL = { h2: `${S} > h2`, p: `${S} > p`, ul: `${S} > ul`, foot: `${S} > .foot` };
  const STEP_ROWS = { h2: 'Show your steps', p: 'Design the complete', ul: 'Each step is', foot: 'Slides can have' };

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
  const rows = async (page) => (await layers(page)).filter((name) => name !== 'Backdrop');
  const named = async (page, names) => (await rows(page)).map((r) => Object.keys(names).find((k) => r.startsWith(names[k])) ?? r);

  async function load(t, platform, text, n, file = `.r18-1-${platform}-${n}.html`) {
    if (text !== LAYOUTS_SOURCE) {
      writeFileSync(file, text);
      t.after(() => rmSync(file, { force: true }));
    }
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(`${server.origin}/${file}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = text;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(text)})`);
    assert.deepEqual(s.problems, []);
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  const pick = (page, names, name) => pickLayer(page, names[name]);

  async function layer(page, platform, order) {
    const base = await render(page);
    await press(page, KEYS[platform][order]);
    await frames(page);
    const edited = await render(page);
    assert.notEqual(edited, base, `the command ${order} does not change the file`);
    return edited;
  }

  const overlap = (page, a, b) => page.evaluate(`(() => {
  const el = document.querySelector(${js(a)});
  const box = [...document.querySelectorAll(${js(b)})].find((e) => e.getClientRects().length).getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(el);
  for (const r of range.getClientRects()) {
    const x = Math.max(r.left, box.left) + 12, y = r.top + r.height / 2;
    if (x < Math.min(r.right, box.right) - 4 && y > box.top && y < box.bottom) return { x, y };
  }
  return null;
})()`);
  const topAt = (page, at, els) => page.evaluate(`(() => {
  const els = ${js(els)};
  for (const hit of document.elementsFromPoint(${at.x}, ${at.y})) {
    const k = Object.keys(els).find((n) => document.querySelector(els[n]).contains(hit));
    if (k) return k;
  }
  return null;
})()`);

  for (const platform of PLATFORMS) {
    if (platform === 'other') test(`${platform}: three Send Backward and three Bring Forward of the foot of slide 3 give the file back, displayed as listed at each step (C2, C3)`, async (t) => {
      const page = await load(t, platform, OVERLAPS, STEPS);
      const pair = { foot: STEP_EL.foot, ul: STEP_EL.ul };
      const at = await overlap(page, STEP_EL.foot, STEP_EL.ul);
      await pick(page, STEP_ROWS, 'foot');
      const expect = [['ul', 'foot', 'p', 'h2'], ['ul', 'p', 'foot', 'h2'], ['ul', 'p', 'h2', 'foot'], ['ul', 'p', 'foot', 'h2'], ['ul', 'foot', 'p', 'h2'], ['foot', 'ul', 'p', 'h2']];
      for (const [i, order] of ['backward', 'backward', 'backward', 'forward', 'forward', 'forward'].entries()) {
        await layer(page, platform, order);
        const list = await named(page, STEP_ROWS);
        assert.deepEqual(list, expect[i], `step ${i + 1}`);
        assert.equal(await topAt(page, at, pair), list.indexOf('foot') < list.indexOf('ul') ? 'foot' : 'ul', `the order drawn at step ${i + 1} is not the order listed`);
      }
      assert.equal(await render(page), OVERLAPS, 'the file is not the source once the layers are in their first order');
      assert.deepEqual(page.errors, []);
    });

  }
});
