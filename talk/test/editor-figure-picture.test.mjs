import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { textProblems, themeClasses } from '../src/editor/model/scope.ts';
import { tokenize } from '../src/editor/tokens.ts';
import { byteExact, clickText, drag, frames, panes, press, render, saveAndReopen, showPane, state, type, undo } from './helpers/editor.mjs';

describe('the first click selects the figure', () => {
  const DECK = 'test/pages/editor-figure.html';
  const FIGURES = [{ n: 0, name: 'a pair' }, { n: 1, name: 'one image' }];
  const IMG = '.reveal section.present figure.figure-box > img';
  const CAPTION = '.reveal section.present figure.figure-box > figcaption';
  const BAR = 'dialog.beeson-mask-bar';
  const THEME = new Set(themeClasses(readFileSync('theme/beeson.css', 'utf8')));
  const SOURCE = readFileSync(DECK, 'utf8');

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
  const near = (a, b, by = 1.5) => Math.abs(a - b) <= by;
  let saves = 0;

  const selected = (page) => page.evaluate(`window.BeesonEditor.selection().map((el) => [el.localName, ...el.classList].filter((c) => !c.startsWith('beeson-') && !['visible', 'current-fragment', 'white-figure', 'invert'].includes(c)).join('.'))`);
  const rectOf = (page, selector) => page.evaluate(`(() => {
  const r = [...document.querySelectorAll(${js(selector)})].map((e) => e.getBoundingClientRect()).find((r) => r.width);
  return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
})()`);
  const pictureOf = (page) => page.evaluate(`(() => {
  const img = [...document.querySelectorAll(${js(IMG)})].find((e) => e.getBoundingClientRect().width);
  const r = img.getBoundingClientRect();
  const k = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
  const w = img.naturalWidth * k, h = img.naturalHeight * k;
  const left = r.left + (r.width - w) / 2, top = r.top + (r.height - h) / 2;
  const c = document.querySelector(${js(CAPTION)}).getBoundingClientRect();
  const s = document.querySelector('.reveal .slides');
  return { left, top, right: left + w, bottom: top + h, x: left + w / 2, y: top + h / 2, dx: c.left - left, dy: c.top - top - h, bx: c.left - r.left, by: c.top - r.bottom, k: s.getBoundingClientRect().width / s.offsetWidth };
})()`);
  const underPicture = (now) => near(now.dx, 0) && near(now.dy, 16 * now.k);
  const underBox = (now) => near(now.bx, 0) && near(now.by, 16 * now.k);
  const shownFrames = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-frame.selected')].filter((f) => !f.hidden && f.getBoundingClientRect().width).map((f) => { const r = f.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })`);
  const shownGrips = (page) => page.evaluate(`[...document.querySelectorAll('.beeson-grip')].filter((g) => !g.hidden && g.getBoundingClientRect().width).length`);
  const gripAt = (page, handle) => rectOf(page, `.beeson-grip[data-handle="${handle}"]:not([hidden])`);

  function startTags(html) {
    const seen = {};
    return tokenize(html).filter((t) => t.type === 'start').map((t) => {
      seen[t.name] = (seen[t.name] ?? -1) + 1;
      return { id: `${t.name}#${seen[t.name]}`, text: html.slice(t.start, t.end), start: t.start, end: t.end };
    });
  }

  function changedTags(before, after) {
    const a = startTags(before), b = startTags(after);
    assert.equal(b.length, a.length, 'the edit adds or removes an element');
    const out = {};
    let rebuilt = '', at = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i].text === b[i].text) continue;
      out[a[i].id] = b[i].text;
      rebuilt += before.slice(at, a[i].start) + b[i].text;
      at = a[i].end;
    }
    assert.equal(rebuilt + before.slice(at), after, 'the edit changes more than start tags');
    return out;
  }

  function slideOf(text, n) {
    const at = [...text.matchAll(/<section>/g)][n].index;
    return text.slice(at, text.indexOf('</section>', at));
  }

  function figureText(text, n) {
    const at = text.indexOf('<figure', [...text.matchAll(/<section>/g)][n].index);
    const end = text.indexOf('</figure>', at) + '</figure>'.length;
    let start = at;
    while (/\s/.test(text[start - 1])) start--;
    return { start, at, end };
  }

  function partsOf(mode, n) {
    const imgs = n === 0 ? (mode === 'dark' ? ['img#0', 'img#1'] : ['img#1', 'img#0']) : ['img#2'];
    return { fig: `figure#${n}`, imgs, cap: `figcaption#${n}`, over: `p#${2 * n + 1}`, pic: n === 0 ? `img.for-${mode}` : 'img' };
  }

  async function load(t, platform, mode, n) {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close().catch(() => {}));
    const url = `${server.origin}/${DECK}?edit&still&edit-platform=${platform}`;
    await page.send('Storage.clearDataForOrigin', { origin: server.origin, storageTypes: 'local_storage' });
    await page.goto(url);
    await page.waitFor(deckSettled);
    await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
    if ((await page.evaluate('Beeson.theme.get()')) !== mode) await page.evaluate('Beeson.theme.toggle()');
    page.source = SOURCE;
    const s = await page.evaluate(`window.BeesonEditor.open(${js(page.source)})`);
    assert.deepEqual(s.problems, []);
    if (!(await state(page, 'shell.format')).checked) await exec(page, 'shell.format');
    await page.evaluate(`Reveal.slide(${n})`);
    await frames(page);
    page.parts = partsOf(mode, n);
    return page;
  }

  async function deselect(page) {
    await page.evaluate('document.activeElement instanceof HTMLElement && document.activeElement.blur()');
    for (let i = 0; i < 3 && (await selected(page)).length; i++) await exec(page, 'selection.clear');
    assert.deepEqual(await selected(page), []);
  }

  async function pick(page, from, first = 1) {
    await deselect(page);
    for (let i = 0; i < first + (from === 'picture' ? 1 : 0); i++) {
      await clickText(page, IMG);
      await frames(page);
    }
    assert.deepEqual(await selected(page), [from === 'figure' ? 'figure.figure-box' : page.parts.pic], `the ${from} is not selected by its clicks`);
  }

  function inScope(edited, source) {
    const now = textProblems(edited, THEME);
    for (const p of textProblems(source, THEME)) {
      const i = now.indexOf(p);
      if (i >= 0) now.splice(i, 1);
    }
    assert.deepEqual(now, [], 'the edit writes outside the scope rule');
  }

  async function roundTrip(page, edited) {
    assert.notEqual(edited, page.source, 'the command does not change the file');
    inScope(edited, page.source);
    await undo(page);
    await frames(page);
    await byteExact(page);
    await redo(page);
    await frames(page);
    assert.equal(await render(page), edited, 'a redo does not write the edit again');
    await undo(page);
    await frames(page);
    await byteExact(page);
  }

  async function check(page, what, act, expect, { froms = ['figure', 'picture'], first = 1, same = (text) => text } = {}) {
    let text = null;
    for (const from of froms) {
      await pick(page, from, first);
      const was = await selected(page);
      const kept = await act(from);
      await frames(page);
      const edited = await render(page);
      if (text === null) {
        expect(edited);
        text = edited;
      } else assert.equal(same(edited), same(text), `${what} from the picture does not write what it writes from the figure`);
      if (kept !== false) assert.deepEqual(await selected(page), was, `${what} from the ${from} changes the selection`);
      await roundTrip(page, edited);
    }
    return text;
  }

  async function saved(page, edited, media = null) {
    await redo(page);
    assert.equal(await render(page), edited);
    const { text } = media ? await savedInto(page, media) : await saveAndReopen(page, `r8-1-${++saves}.html`);
    assert.equal(text, edited);
    inScope(text, SOURCE);
    assert.deepEqual(page.errors, []);
    page.source = text;
  }

  async function savedInto(page, media) {
    const { text, names } = await page.evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('r8-1-${++saves}', { create: true });
    const deck = await dir.getFileHandle('deck.html', { create: true });
    window.showDirectoryPicker = async () => dir;
    window.BeesonEditor.attach(deck);
    await window.BeesonEditor.save();
    const names = [];
    for await (const [name] of (await dir.getDirectoryHandle('videos')).entries()) names.push(name);
    return { text: await (await deck.getFile()).text(), names: names.sort() };
  })()`);
    assert.deepEqual(names, media, 'the new media files are not written into videos/');
    const status = await page.evaluate(`window.BeesonEditor.open(${js(text)})`);
    assert.deepEqual(status.problems, []);
    assert.equal(await render(page), text);
    return { text };
  }

  async function typeField(page, id, value) {
    await showPane(page, 'arrange');
    const input = `#beeson-edit-num-${id}`;
    assert.equal(await page.evaluate(`!!document.querySelector('${input}') && !document.querySelector('${input}').disabled`), true, `the field ${id} is not enabled`);
    await page.evaluate(`(() => { const i = document.querySelector('${input}'); i.focus(); i.select(); })()`);
    await type(page, String(value));
    await press(page, 'Enter');
    await frames(page);
  }
  async function fieldValue(page, id) {
    await showPane(page, 'arrange');
    return Number(await page.evaluate(`document.querySelector('#beeson-edit-num-${id}')?.value`));
  }

  const KEYS = {
    mac: { front: 'Mod+Shift+F', forward: 'Mod+Alt+Shift+F', backward: 'Mod+Alt+Shift+B', back: 'Mod+Shift+B', lock: 'Mod+L', unlock: 'Mod+Alt+L', remove: 'Backspace', duplicate: 'Mod+D', free: 'Meta' },
    other: { front: 'Mod+Shift+ArrowUp', forward: 'Mod+ArrowUp', backward: 'Mod+ArrowDown', back: 'Mod+Shift+ArrowDown', lock: 'Mod+L', unlock: 'Mod+Shift+L', remove: 'Delete', duplicate: 'Mod+D', free: 'Alt' },
  };

  const [PAIR, ONE] = FIGURES;
  const COMBOS = [
    { platform: 'mac', mode: 'dark', ...PAIR },
    { platform: 'other', mode: 'dark', ...PAIR },
    { platform: 'other', mode: 'light', ...PAIR },
    { platform: 'other', mode: 'dark', ...ONE },
  ];
  const named = ({ platform, mode, name }) => `${name}, ${mode} mode, ${platform}`;

  for (const combo of COMBOS) {
    const { platform, mode, n } = combo;
    const keys = KEYS[platform];

    test(`the first click on the picture selects the figure with one frame, a second click the picture, and Esc the figure (${named(combo)})`, async (t) => {
      const page = await load(t, platform, mode, n);
      await clickText(page, IMG);
      await frames(page);
      assert.deepEqual(await selected(page), ['figure.figure-box'], 'the first click on the picture does not select its figure');
      const shown = await shownFrames(page);
      assert.equal(shown.length, 1, `the figure is drawn with ${shown.length} frames`);
      const pic = await pictureOf(page);
      const cap = await rectOf(page, CAPTION);
      const holds = (f, b) => f.left <= b.left + 1 && f.top <= b.top + 1 && f.right >= b.right - 1 && f.bottom >= b.bottom - 1;
      assert.ok(holds(shown[0], pic) && holds(shown[0], cap), `the frame ${js(shown[0])} does not hold the picture ${js(pic)} and the caption ${js(cap)}`);
      assert.equal(await shownGrips(page), 8, 'the figure is not drawn with one set of grips');
      assert.deepEqual(await panes(page), ['image', 'arrange']);
      await clickText(page, IMG);
      await frames(page);
      assert.deepEqual(await selected(page), [page.parts.pic], 'a second click on the picture does not select it alone');
      assert.ok((await panes(page)).includes('image'), 'the picture does not have the Image pane');
      await press(page, 'Escape');
      await frames(page);
      assert.deepEqual(await selected(page), ['figure.figure-box'], 'Esc on the picture does not select its figure');
      await press(page, 'Escape');
      assert.deepEqual(await selected(page), []);
      await clickText(page, CAPTION);
      await frames(page);
      assert.equal(await page.evaluate(`!!document.activeElement?.matches('figcaption')`), true, 'a click on the caption does not put the caret in it');
      await press(page, 'Escape');
      await frames(page);
      assert.deepEqual(await selected(page), ['figure.figure-box'], 'Esc in the caption does not select its figure');
      await clickText(page, IMG);
      await clickText(page, CAPTION);
      await frames(page);
      assert.equal(await page.evaluate(`!!document.activeElement?.matches('figcaption')`), true, 'a click on the caption of a selected picture does not put the caret in it');
      assert.equal(await render(page), page.source);
      assert.deepEqual(page.errors, []);
    });

    if (platform === 'other' && mode === 'dark') test(`a drag, the arrow keys, and the X and Y fields move the figure from the figure and from its picture (${named(combo)})`, async (t) => {
      const page = await load(t, platform, mode, n);
      const { fig } = page.parts;
      const moved = (re) => (edited) => {
        const c = changedTags(page.source, edited);
        assert.deepEqual(Object.keys(c), [fig], `the move changes ${js(c)}`);
        assert.match(c[fig], re);
      };
      await check(page, 'a drag', async () => {
        const rest = await pictureOf(page);
        await drag(page, rest, { dx: -70, dy: 40 });
        await frames(page);
        const now = await pictureOf(page);
        assert.ok(now.left < rest.left - 40, 'the picture is not moved by the drag');
        assert.ok(near(now.dx, rest.dx) && near(now.dy, rest.dy), `the caption is at ${js([now.dx, now.dy])} from the picture, not at ${js([rest.dx, rest.dy])}`);
      }, moved(/^<figure class="figure-box" style="translate: -\d+px \d+px">$/));
      await check(page, 'a nudge', () => press(page, 'ArrowRight'), moved(/^<figure class="figure-box" style="translate: 1px 0px">$/));
      await check(page, 'a nudge by 10', () => press(page, 'Shift+ArrowDown'), moved(/^<figure class="figure-box" style="translate: 0px 10px">$/));
      await check(page, 'a typed X', async () => typeField(page, 'x', (await fieldValue(page, 'x')) + 50), moved(/^<figure class="figure-box" style="translate: 50px 0px">$/));
      const last = await check(page, 'a typed Y', async () => typeField(page, 'y', (await fieldValue(page, 'y')) - 30), moved(/^<figure class="figure-box" style="translate: 0px -30px">$/));
      await saved(page, last);
    });

    if (mode === 'dark') test(`a grip and the W and H fields resize the figure from the figure and from its picture, with the caption kept under the picture (${named(combo)})`, async (t) => {
      const page = await load(t, platform, mode, n);
      const { fig, imgs, cap } = page.parts;
      const sized = (width) => (edited) => {
        const c = changedTags(page.source, edited);
        assert.ok(Object.keys(c).every((id) => [fig, cap, ...imgs].includes(id)), `the resize changes ${js(c)}`);
        const widths = imgs.map((id) => c[id]?.match(/ style="(?:object-fit: contain; )?width: (\d+)px/)?.[1]);
        assert.ok(widths.every((w) => w && w === widths[0]), `the images are given the widths ${js(widths)}`);
        if (width) assert.equal(Number(widths[0]), width);
      };
      await check(page, 'a drag of a grip', async () => {
        const rest = await pictureOf(page);
        await drag(page, await gripAt(page, 'se'), { dx: -90, dy: -90, modifiers: keys.free });
        await frames(page);
        const now = await pictureOf(page);
        assert.ok(now.right < rest.right - 40, 'the picture is not made smaller by its grip');
        assert.ok(near(now.left, rest.left) && near(now.top, rest.top), `the corner across from the grip moves from ${js(rest)} to ${js(now)}`);
        assert.ok(underPicture(now), `the caption is at ${js([now.dx, now.dy])} from the picture, not under it`);
      }, sized(), { same: (text) => text.replace(/width: \d+px/g, 'width: Npx') });
      const tall = {};
      const typed = await check(page, 'a typed W', async (from) => {
        await typeField(page, 'width', 300);
        assert.ok(underBox(await pictureOf(page)), 'the caption is not kept under the box of the picture');
        tall[from] = await fieldValue(page, 'height');
      }, sized(300));
      assert.equal(tall.picture, 360);
      assert.ok(tall.figure > 360, `H of the figure is ${tall.figure}, without its caption`);
      const last = await check(page, 'a typed H', (from) => typeField(page, 'height', tall[from]), (edited) => assert.equal(edited, typed, 'a typed H does not write the width at the aspect of the picture'));
      await saved(page, last);
    });

    if (mode === 'dark') test(`Cut, Copy and Paste, Duplicate, and Delete act on the figure from the figure and from its picture (${named(combo)})`, async (t) => {
      const page = await load(t, platform, mode, n);
      const f = figureText(page.source, n);
      const without = page.source.slice(0, f.start) + page.source.slice(f.end);
      await check(page, 'Delete', async () => {
        await press(page, keys.remove);
        assert.deepEqual(await selected(page), []);
        return false;
      }, (edited) => assert.equal(edited, without, 'Delete does not remove the figure with its images and caption'));
      await check(page, 'Cut', async () => {
        await exec(page, 'edit.cut');
        assert.deepEqual(await selected(page), []);
        return false;
      }, (edited) => assert.equal(edited, without, 'Cut does not remove the figure with its images and caption'));
      const copied = (edited) => {
        const slide = slideOf(edited, n);
        const copies = slide.match(/<figure[^>]*>[\s\S]*?<\/figure>/g) ?? [];
        assert.equal(copies.length, 2, `the slide holds ${copies.length} figures`);
        const original = page.source.slice(f.at, f.end);
        assert.equal(copies[0], original);
        assert.equal(copies[1], original.replace('<figure class="figure-box">', '<figure class="figure-box" style="translate: 20px 20px">'));
      };
      const pasted = await check(page, 'Copy and Paste', async () => {
        await exec(page, 'edit.copy');
        await exec(page, 'edit.paste');
        assert.deepEqual(await selected(page), ['figure.figure-box'], 'the copy is not selected');
        return false;
      }, copied);
      const last = await check(page, 'Duplicate', async () => {
        await press(page, keys.duplicate);
        await frames(page);
        assert.deepEqual(await selected(page), ['figure.figure-box'], 'the copy is not selected');
        return false;
      }, (edited) => {
        copied(edited);
        assert.equal(edited, pasted, 'Duplicate does not write what Copy and Paste write');
      });
      await saved(page, last);
    });

    if (platform === 'other') test(`Crop, Replace, and the Image pane act on the picture alone, and on both images of a pair (${named(combo)})`, async (t) => {
      const page = await load(t, platform, mode, n);
      const { imgs } = page.parts;
      const styled = (re) => (edited) => {
        const c = changedTags(page.source, edited);
        assert.deepEqual(Object.keys(c).sort(), [...imgs].sort(), `the edit changes ${js(c)}`);
        const styles = imgs.map((id) => c[id].match(/ style="([^"]*)"/)?.[1]);
        assert.match(styles[0] ?? '', re);
        assert.ok(styles.every((s) => s === styles[0]), `the images of the pair are given the styles ${js(styles)}`);
      };
      const shownOnly = (re) => (edited) => {
        const c = changedTags(page.source, edited);
        assert.deepEqual(Object.keys(c), [imgs[0]], `the edit changes ${js(c)}`);
        assert.match(c[imgs[0]], re);
      };
      await check(page, 'Replace Image', () => page.evaluate(`(async () => {
      const bytes = await (await fetch('/figures/figure-dark.png')).arrayBuffer();
      await window.BeesonEditor.exec('media.replace', { files: [new File([bytes], 'replaced.png', { type: 'image/png' })] });
    })()`), shownOnly(/ src="figures\/replaced[^"]*\.png"/), {
        same: (text) => text.replace(/figures\/replaced(-\d+)?\.png/g, 'figures/replaced.png'),
      });
      const last = await check(page, 'Crop', async () => {
        await exec(page, 'image.editMask');
        await page.waitFor(`!!document.querySelector('${BAR}[open]')`);
        await clickText(page, `${BAR} button[title="Crop"]`);
        await drag(page, await rectOf(page, '.beeson-mask-window i[data-handle=se]'), { dx: -120, dy: -120 });
        await press(page, 'Enter');
        await frames(page);
        assert.equal(await page.evaluate(`!!document.querySelector('${BAR}[open]')`), false, 'Enter does not close Crop');
      }, styled(/clip-path: inset\(/), { froms: ['picture'] });
      await saved(page, last);
    });
  }
});

