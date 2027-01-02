import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { resolve } from 'node:path';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, clickText, frames, press, render, saveAndReopen, state, type, undo } from './helpers/editor.mjs';

describe('keys typed right after an insert', () => {
  const LAYOUTS = 'test/pages/editor-layouts.html';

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

  async function editor(platform, index = 2, deck = LAYOUTS, size) {
    await last?.close().catch(() => {});
    const page = await browser.newPage(size);
    last = page;
    await page.send('Page.bringToFront');
    await page.goto(`${server.origin}/${deck}?edit&still&edit-platform=${platform}`);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    await page.evaluate('localStorage.clear()');
    page.source = readFileSync(deck, 'utf8');
    const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
    assert.deepEqual(status.problems, []);
    await page.evaluate(`Reveal.slide(${index})`);
    await frames(page);
    return page;
  }

  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${JSON.stringify(id)}${arg ? `, ${JSON.stringify(arg)}` : ''})`);
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const wait = (page, ms) => page.evaluate(`new Promise((d) => setTimeout(() => d(true), ${ms}))`);
  const until = async (page, expr, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(page, 50)) if (await page.evaluate(expr)) return true;
    return false;
  };
  const renderedWith = async (page, pattern, ms = 15000) => {
    let text = await render(page);
    for (const end = Date.now() + ms; !pattern.test(text) && Date.now() < end; text = await render(page)) await wait(page, 50);
    return text;
  };

  let saves = 0;
  async function saved(page) {
    const { text } = await saveAndReopen(page, `r5-7-${++saves}.html`);
    page.source = text;
    await byteExact(page);
    return text;
  }

  function burst(page, text) {
    const sent = [];
    for (const c of text) {
      const base = c === '\n'
        ? { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' }
        : { key: c, code: c === ' ' ? 'Space' : `Key${c.toUpperCase()}`, windowsVirtualKeyCode: c === ' ' ? 32 : c.toUpperCase().charCodeAt(0), text: c, unmodifiedText: c };
      sent.push(page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base }));
      sent.push(page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: base.key, code: base.code, windowsVirtualKeyCode: base.windowsVirtualKeyCode }));
    }
    return Promise.all(sent);
  }

  async function undoAll(page, source) {
    const text = await render(page);
    let n = 0;
    while ((await render(page)) !== source) {
      assert.ok(n++ < 20, 'the undo does not reach the text of the deck');
      await undo(page);
    }
    await byteExact(page);
    for (let i = 0; i < n; i++) await redo(page);
    assert.equal(await render(page), text);
  }

  const NEW_TEXTS = [
    { id: 'insert.code', slide: 5, keys: 'a\nbc\n\nd', written: /<pre><code class="language-python">a\nbc\n\nd\n?<\/code><\/pre>/ },
    { id: 'insert.text', slide: 2, keys: 'a\nbc d', written: /<p>a<\/p>\s*<p>bc d<\/p>/ },
    { id: 'insert.footnote', slide: 3, keys: 'a\nbc d', written: /<div class="foot">a<br>bc d<\/div>/ },
  ];

  for (const platform of ['other']) {
    test(`every key typed back to back lands at the end of a code box, and in a new text of ${NEW_TEXTS.map((n) => n.id).join(', ')} on ${platform}`, async () => {
      const page = await editor(platform, 5);
      const CODE = 'x = 1\ny = x + 1</code>';
      await page.evaluate(`(() => {
      const c = document.querySelector('.reveal section.present pre code');
      c.closest('[contenteditable="true"]').focus();
      const r = document.createRange();
      r.selectNodeContents(c);
      r.collapse(false);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
      await burst(page, '\nz');
      await wait(page, 200);
      await renderedWith(page, /x = 1\ny = x \+ 1\nz<\/code>/);
      await byteExact(page, [[CODE, 'x = 1\ny = x + 1\nz</code>']]);
      assert.equal(await page.evaluate(`document.querySelectorAll('.reveal section.present pre code').length`), 1);
      await undoAll(page, page.source);
      await saved(page);
      await page.evaluate(`(() => { const t = MathJax.typesetPromise.bind(MathJax); MathJax.typesetPromise = (n) => new Promise((d) => setTimeout(d, 150)).then(() => t(n)); })()`);
      for (const { id, slide, keys, written } of NEW_TEXTS) {
        await page.evaluate(`Reveal.slide(${slide})`);
        await frames(page);
        const source = page.source;
        await exec(page, id);
        await frames(page);
        await burst(page, keys);
        await wait(page, 600);
        const text = await renderedWith(page, written);
        assert.match(text, written, `a key is lost in ${id}: ${JSON.stringify(text.split('\n').filter((l) => !source.includes(l)))}`);
        await undoAll(page, source);
        await saved(page);
      }
      assert.deepEqual(page.errors, []);
    });

    test(`every key typed back to back after Insert > Formula in a text, after a click of the Formula button, reaches the TeX field of its inline formula on ${platform}`, async () => {
      const page = await editor(platform, 2);
      const P = '.reveal section.present > p:not(.small)';
      const before = await page.evaluate(`document.querySelector(${JSON.stringify(P)}).textContent`);
      await clickText(page, P);
      await press(page, 'End');
      await frames(page);
      const { x, y } = await page.evaluate(`(() => { const r = document.querySelector('.beeson-edit-top [data-command="insert.formula"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await Promise.all([
        page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }),
        page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }),
        burst(page, 'abc d'),
      ]);
      await until(page, `document.querySelector('.beeson-math textarea')?.value === 'abc d'`);
      const field = await page.evaluate(`(() => { const f = document.querySelector('.beeson-math textarea'); return f && { value: f.value, focused: (f === document.activeElement || !!f.nextElementSibling?.contains(document.activeElement)) }; })()`);
      assert.deepEqual(field, { value: 'abc d', focused: true });
      assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(P)}).textContent`), before);
      assert.deepEqual(page.errors, []);
    });

  }


});

describe('a new formula as one history entry', () => {
  const LAYOUTS = 'test/pages/editor-layouts.html';
  const PLATFORMS = ['mac', 'other'];
  const TEXT = 2;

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
  const exec = (page, id, arg) => page.evaluate(`window.BeesonEditor.exec(${js(id)}${arg === undefined ? '' : `, ${js(arg)}`})`);
  const redo = (page) => page.evaluate('window.BeesonEditor.redo()');
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const meets = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

  async function load(t, platform, n = TEXT, deck = LAYOUTS) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
    const url = `${server.origin}/${deck}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    page.source = readFileSync(deck, 'utf8');
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    return page;
  }

  async function editLabels(page) {
    await clickText(page, await page.evaluate(`(() => {
    const r = [...document.querySelectorAll('.beeson-edit-menubar [role=menuitem]')].find((b) => b.textContent.trim() === 'Edit').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`));
    await frames(page);
    const labels = await page.evaluate(`[...[...document.querySelectorAll('.beeson-edit-menu')].at(-1).querySelectorAll('.item .label')].slice(0, 2).map((l) => l.textContent)`);
    await press(page, 'Escape');
    await frames(page);
    return labels;
  }

  let saves = 0;
  async function oneEntry(page, label, redone = async () => {}) {
    const edited = await render(page);
    assert.notEqual(edited, page.source, 'the action does not change the file');
    assert.deepEqual(await editLabels(page), [`Undo ${label}`, 'Redo']);
    await undo(page);
    await frames(page);
    await byteExact(page);
    assert.equal((await state(page, 'edit.undo')).enabled, false, `one undo does not take ${label} off`);
    assert.deepEqual(await editLabels(page), ['Undo', `Redo ${label}`]);
    await redo(page);
    await frames(page);
    assert.equal(await render(page), edited);
    await redone();
    assert.deepEqual(await editLabels(page), [`Undo ${label}`, 'Redo']);
    const { text } = await saveAndReopen(page, `r8-6-${++saves}.html`);
    assert.equal(text, edited);
    page.source = text;
    return edited;
  }

  const sheetOpen = (page) => page.waitFor(`!!document.querySelector('.beeson-math textarea') && !!document.activeElement?.matches('.beeson-math :is(textarea, .cm-content)')`);
  const sheetClosed = (page) => page.waitFor(`!document.querySelector('.beeson-math')`);
  async function noEntry(page) {
    await sleep(300);
    await byteExact(page);
    assert.equal((await state(page, 'edit.undo')).enabled, false, 'the formula left an entry to undo');
    assert.equal((await state(page, 'edit.redo')).enabled, false, 'the formula left an entry to redo');
  }
  const outside = (page) => page.evaluate(`(() => { const r = document.querySelector('.reveal .slides').getBoundingClientRect(); return { x: r.left + 6, y: r.bottom + 12 }; })()`);

  for (const platform of PLATFORMS) {
    test(`a new display formula is one entry Insert Formula up to its close with the commit key (${platform})`, async (t) => {
      const page = await load(t, platform);
      await exec(page, 'insert.formula');
      await sheetOpen(page);
      await type(page, 'x^2 + y^2');
      await press(page, 'Mod+Enter');
      await sheetClosed(page);
      await frames(page);
      const edited = await oneEntry(page, 'Insert Formula', async () => {
        assert.deepEqual(await page.evaluate(`window.BeesonEditor.selection().map((e) => e.localName + '.' + e.classList[0])`), ['div.math'], 'the formula is not selected after the redo');
      });
      assert.match(edited, /<div class="math">\\\[x\^2 \+ y\^2\\\]<\/div>/);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other') test(`a new display formula closed with Esc or left empty is taken off without an entry, and one closed with a click away keeps its TeX as one entry Insert Formula (${platform})`, async (t) => {
      const page = await load(t, platform);
      await exec(page, 'insert.formula');
      await sheetOpen(page);
      await type(page, 'x');
      await press(page, 'Escape');
      await sheetClosed(page);
      await noEntry(page);
      await exec(page, 'insert.formula');
      await sheetOpen(page);
      await clickText(page, await outside(page));
      await sheetClosed(page);
      await noEntry(page);
      await exec(page, 'insert.formula');
      await sheetOpen(page);
      await press(page, 'Mod+Enter');
      await sleep(300);
      if (await page.evaluate(`!!document.querySelector('.beeson-math')`)) await press(page, 'Escape');
      await sheetClosed(page);
      await noEntry(page);
      assert.equal(await page.evaluate(`document.querySelectorAll('.reveal section.present div.math').length`), 0);
      await exec(page, 'insert.formula');
      await sheetOpen(page);
      await type(page, '\\alpha');
      await sleep(400);
      await clickText(page, await outside(page));
      await sheetClosed(page);
      await sleep(200);
      const edited = await oneEntry(page, 'Insert Formula');
      assert.match(edited, /<div class="math">\\\[\\alpha\\\]<\/div>/);
      assert.deepEqual(page.errors, []);
    });

  }

  const promptBoxes = (page) => page.evaluate(`(() => {
  const slides = document.querySelector('.reveal .slides');
  const s = slides.getBoundingClientRect();
  const k = s.width / slides.offsetWidth;
  const ctx = document.createElement('canvas').getContext('2d');
  return [...document.querySelectorAll('.reveal section.present :is(h1, h2, h3, p)')].filter((el) => el.getClientRects().length && !['none', 'normal'].includes(getComputedStyle(el, '::before').content)).map((el) => {
    const before = getComputedStyle(el, '::before');
    ctx.font = before.font;
    const r = el.getBoundingClientRect();
    const left = (r.left - s.left) / k + parseFloat(getComputedStyle(el).paddingLeft);
    return { name: el.localName + (el.className ? '.' + el.classList[0] : ''), left, top: (r.top - s.top) / k, right: left + ctx.measureText(JSON.parse(before.content)).width, bottom: (r.bottom - s.top) / k };
  });
})()`);
  const slideRect = (page, selector) => page.evaluate(`(() => {
  const slides = document.querySelector('.reveal .slides');
  const s = slides.getBoundingClientRect();
  const k = s.width / slides.offsetWidth;
  const el = [...document.querySelectorAll(${js(selector)})].find((e) => e.getClientRects().length);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { left: (r.left - s.left) / k, top: (r.top - s.top) / k, right: (r.right - s.left) / k, bottom: (r.bottom - s.top) / k };
})()`);

  async function choose(page, id, file) {
    const chosen = exec(page, id);
    await page.waitFor(`!!document.querySelector('input.beeson-media-input')`);
    const { result } = await page.send('Runtime.evaluate', { expression: `document.querySelector('input.beeson-media-input')` });
    await page.send('DOM.setFileInputFiles', { files: [resolve(file)], objectId: result.objectId });
    await chosen;
  }

  const NEW = '.reveal section.present';
  const INSERTS = [
    ['a table', (page) => exec(page, 'insert.table', { rows: 3, columns: 3 }), `${NEW} table`],
    ['a QR code', (page) => exec(page, 'insert.qr'), `${NEW} .qr`],
    ['a text box', (page) => exec(page, 'insert.text'), `${NEW} .beeson-pending`],
    ['a code box', (page) => exec(page, 'insert.code'), `${NEW} pre.beeson-pending`],
    ['a formula', async (page) => {
      await exec(page, 'insert.formula');
      await sheetOpen(page);
      await type(page, 'x^2 + y^2 = r^2');
      await press(page, 'Mod+Enter');
      await sheetClosed(page);
    }, `${NEW} div.math`],
    ['an image', (page) => choose(page, 'insert.image', 'figures/figure-light.png'), `${NEW} img`],
    ['a video', (page) => choose(page, 'insert.video', 'videos/clip-dark.mp4'), `${NEW} video`],
  ];

  for (const platform of ['other']) {
    test(`every insert on a new content, split, or figure slide keeps its element off the two placeholders (${platform})`, async (t) => {
      const page = await load(t, platform, 0);
      for (const layout of ['content', 'split', 'figure']) {
        for (const [what, run, selector] of INSERTS) {
          await exec(page, `slide.new.${layout}`);
          await frames(page);
          await press(page, 'Escape');
          await press(page, 'Escape');
          await frames(page);
          const holders = await promptBoxes(page);
          assert.equal(holders.length, 2, `the new ${layout} slide does not show two placeholders`);
          await run(page);
          await sleep(300);
          await frames(page);
          const box = await slideRect(page, selector);
          assert.ok(box, `${what} is not on the new ${layout} slide`);
          for (const h of holders) assert.ok(!meets(box, h), `${what} at ${js(box)} is drawn over the placeholder ${h.name} at ${js(h)} of a new ${layout} slide`);
          assert.ok(box.left >= -0.5 && box.top >= -0.5 && box.right <= 1920.5 && box.bottom <= 1080.5, `${what} at ${js(box)} is not inside the new ${layout} slide`);
          await page.evaluate(`Reveal.slide(0)`);
          await frames(page);
        }
      }
      assert.deepEqual(page.errors, []);
    });
  }
});
