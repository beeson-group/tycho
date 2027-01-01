import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { build } from 'esbuild';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';

const SEED = 20261110;
const EDITS = 200;

const run = (seed, edits, before = '', after = '') => `(async () => {
  const E = window.BeesonEditor;
  const doc = E.doc;
  let s = ${seed} >>> 0;
  const random = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];
  const root = document.querySelector('.reveal .slides');
  const slides = () => [...root.querySelectorAll(':scope > section')];
  const inFile = (el) => { try { doc.tagState(el); return true; } catch { return false; } };
  const children = (slide) => [...slide.children].filter((c) => !c.hasAttribute('data-generated') && inFile(c));
  const elements = () => slides().flatMap(children);
  const layouts = ['title', 'section', 'content', 'narrow', 'wide', 'figure', 'split', 'closing'];
  const kinds = ['text', 'image', 'video', 'table', 'formula', 'code', 'qr', 'backdrop', 'shape'];
  const options = { image: { src: 'figures/figure-dark.png', alt: 'A figure' }, video: { src: 'videos/clip-dark.mp4', poster: 'videos/clip-dark.png' } };
  const log = [];
  const saves = [];
  const ops = [
    async () => { const l = pick(layouts); await doc.insertSlide(l, pick([...slides(), null])); return 'slide ' + l; },
    async () => { const k = pick(kinds); const sl = pick(slides()); await doc.insertElement(k, sl, pick([...children(sl), null]), options[k] ?? {}); return 'element ' + k; },
    async () => { await doc.duplicate(pick(slides())); return 'duplicate slide'; },
    async () => { const el = pick(elements()); if (!el) return 'none'; await doc.duplicate(el); return 'duplicate ' + el.localName; },
    async () => { if (slides().length < 4) return 'none'; await doc.remove(pick(slides())); return 'remove slide'; },
    async () => { const el = pick(elements()); if (!el) return 'none'; await doc.remove(el); return 'remove ' + el.localName; },
    async () => { const sl = pick(slides()); await doc.move(sl, root, pick([...slides(), null])); return 'move slide'; },
    async () => {
      const el = pick(elements());
      if (!el) return 'none';
      const to = pick(slides());
      await doc.move(el, to, pick([...children(to).filter((c) => c !== el), null]));
      return 'move ' + el.localName;
    },
    async () => { const sl = pick(slides()); doc.hide(sl, !sl.hasAttribute('data-visibility')); return 'hide'; },
    async () => {
      const el = pick(elements());
      if (!el) return 'none';
      const edit = pick([
        { classes: { small: !el.classList.contains('small') } },
        { fragment: !el.classList.contains('fragment'), index: Math.floor(random() * 4) + 1 },
        { style: { translate: Math.round(random() * 80 - 40) + 'px ' + Math.round(random() * 80 - 40) + 'px' } },
        { translate: null },
        { attrs: { 'data-tone': pick(['violet', 'blue', null]) } },
      ]);
      doc.setTag(el, edit);
      return 'tag ' + el.localName + ' ' + JSON.stringify(edit);
    },
    async () => {
      const el = pick(elements().filter((e) => e.localName === 'p' || e.localName === 'h3'));
      if (!el) return 'none';
      await doc.retag(el, el.localName === 'p' ? 'h3' : 'p');
      return 'retag ' + el.localName;
    },
  ];
  ${before}
  for (let i = 0; i < ${edits}; i++) {
    const what = await pick(ops)();
    log.push(what);
    ${after}
    if (i % 25 === 24) {
      const text = E.render();
      const status = E.open(text, false);
      const again = E.render();
      saves.push({ at: i, problems: status.problems, same: again === text });
    }
  }
  let undone = 0;
  while (E.status().undo) {
    await E.undo();
    undone++;
  }
  return { log, saves, undone, text: E.render(), problems: E.status().problems };
})()`;

test('a seeded run of 200 edits with saves is the file again after every edit is undone', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const text = readFileSync('test-deck.html', 'utf8');
  const page = await browser.newPage();
  await page.goto(deckUrl('test-deck.html', 'edit&still'));
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(text)})`)).problems, []);
  const result = await page.evaluate(run(SEED, EDITS));
  assert.equal(result.log.length, EDITS);
  assert.ok(result.log.filter((w) => w !== 'none').length > EDITS * 0.9, result.log.join('\n'));
  for (const save of result.saves) {
    assert.deepEqual(save.problems, [], `the save after edit ${save.at}`);
    assert.ok(save.same, `the text of the save after edit ${save.at} is rendered again`);
  }
  if (result.text !== text) {
    let i = 0;
    while (i < text.length && result.text[i] === text[i]) i++;
    assert.fail(`the text after the undos differs at ${i}: ${JSON.stringify(result.text.slice(i - 80, i + 120))}\nexpected: ${JSON.stringify(text.slice(i - 80, i + 120))}`);
  }
  assert.deepEqual(page.errors, []);
});

const TYPED = `
  const typed = async () => {
    const el = pick([...root.querySelectorAll('h2, h3, p, li')].filter((e) => !e.closest('[data-generated]') && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())));
    if (!el) return 'none';
    const text = pick([...el.childNodes].filter((n) => n.nodeType === 3 && n.data.trim()));
    const at = Math.floor(random() * (text.length + 1));
    text.replaceData(at, Math.floor(random() * 3), pick(['a', ' orbit', 'é', '&', '<', '']));
    return 'type in ' + el.localName;
  };
  const attribute = async () => {
    const old = pick([...root.querySelectorAll('.inline')]);
    if (!old) return 'none';
    const el = old.cloneNode(true);
    const media = el.localName === 'video';
    if (media) for (const name of ['src', 'poster']) el.removeAttribute(name);
    old.replaceWith(el);
    read(watched);
    const name = pick(media ? ['data-defer-src', 'data-defer-poster'] : ['role', 'aria-label', 'hidden', 'inert', 'aria-hidden']);
    if (random() < 0.3) el.removeAttribute(name);
    else el.setAttribute(name, 'videos/clip-dark.png?' + random());
    return name + ' of ' + el.localName;
  };
  ops.push(typed, typed, typed, typed, typed, typed, attribute, attribute, attribute, attribute, attribute, attribute);
  const host = doc.host;
  const unlike = [];
  const own = Object.getOwnPropertyDescriptor(Element.prototype, 'children');
  const slidesRead = (act) => {
    const seen = new Set();
    Object.defineProperty(Element.prototype, 'children', { ...own, get() {
      if (this.parentElement === root) seen.add(this);
      return own.get.call(this);
    } });
    try {
      act();
      return seen.size;
    } finally {
      Object.defineProperty(Element.prototype, 'children', own);
    }
  };
  const read = (pairing) => {
    const { text, edits, changed, warnings, places } = Renders.renderDeck(host.source(), pairing, host.math(), host.tags);
    return { text, edits: JSON.stringify(edits), changed: changed.length, elements: changed, warnings: JSON.stringify(warnings), places: JSON.stringify(places) };
  };
  let watched = host.pairing(), parts = 0;
  Renders.watchPairing(watched, root);
  read(watched);
  const letter = root.children[2].querySelector('h2').firstChild;
  letter.appendData('x');
  const afterLetter = slidesRead(() => read(watched));
  letter.deleteData(letter.length - 1, 1);
  const compare = (what) => {
    const pairing = host.pairing();
    if (pairing !== watched) Renders.watchPairing((watched = pairing), root);
    const part = read(pairing), whole = read({ ...pairing });
    for (const key of ['text', 'edits', 'changed', 'warnings', 'places']) if (part[key] !== whole[key]) unlike.push(what + ': ' + key);
    if (part.elements.some((e, i) => e !== whole.elements[i])) unlike.push(what + ': the changed elements');
    if (part.text !== host.source().text) parts++;
  };
  const shown = (what) => {
    const text = E.render(), mark = document.createComment('');
    root.append(mark);
    mark.remove();
    if (E.render() !== text) unlike.push(what + ': the text of the editor');
  };
`;

const INLINE = '<p>A text with <em class="inline" role="note" aria-label="a note" hidden inert aria-hidden="true">a note</em> and <video class="inline" preload="none" src="videos/clip-dark.mp4" poster="videos/clip-dark.png"></video></p>';

async function rendersPage(t, inline = '') {
  const browser = await launch();
  t.after(() => browser.close());
  const { outputFiles } = await build({ entryPoints: ['src/editor/render.ts'], bundle: true, write: false, format: 'iife', globalName: 'Renders', target: 'es2022' });
  const page = await browser.newPage();
  await page.goto(deckUrl('test-deck.html', 'edit&still'));
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await page.evaluate(`document.querySelectorAll('.reveal .slides section').forEach((s) => s.insertAdjacentHTML('beforeend', ${JSON.stringify(inline)}))`);
  const text = readFileSync('test-deck.html', 'utf8').replaceAll('</section>', `${inline}</section>`);
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(text)})`)).problems, []);
  await page.evaluate(`(() => { ${outputFiles[0].text}; window.Renders = Renders; return true; })()`);
  return page;
}

test('over a seeded run of 300 edits, the slides that changed are rendered as in a render of the whole deck', async (t) => {
  const page = await rendersPage(t, INLINE);
  const result = await page.evaluate(run(SEED + 1, 300, TYPED, 'compare(i + \', \' + what); if (i % 10 === 9) shown(i + \', \' + what);').replace('return { log,', 'return { unlike, parts, afterLetter, log,'));
  assert.deepEqual(result.unlike, []);
  assert.ok(result.parts > 150, `${result.parts} renders of a changed deck`);
  assert.equal(result.afterLetter, 1, 'the slides that are read after a letter in one slide');
  assert.deepEqual(page.errors, []);
});

test('an element is in the text of the deck when a render ran while its formulas were typeset', async (t) => {
  const page = await rendersPage(t);
  const seen = await page.evaluate(`(async () => {
    const E = window.BeesonEditor, MJ = window.MathJax, typeset = MJ.typesetPromise, count = () => E.render().split('inserted.png').length - 1;
    const out = [count()];
    MJ.typesetPromise = async (nodes) => {
      await typeset.call(MJ, nodes);
      out.push(count());
    };
    await E.doc.insertElement('image', document.querySelector('.reveal .slides > section'), null, { src: 'figures/inserted.png', alt: 'A figure' });
    return [...out, count()];
  })()`);
  assert.deepEqual(seen, [0, 0, 1]);
});

test('a deck that is paired a second time has each later edit in its text with the first pairing as well', async (t) => {
  const page = await rendersPage(t);
  const texts = await page.evaluate(`(() => {
    const { source, math, tags } = window.BeesonEditor.doc.host, root = document.querySelector('.reveal .slides');
    const pairings = [0, 1].map(() => window.Renders.pair(source(), root, math()));
    const read = () => pairings.map((p) => window.Renders.renderDeck(source(), p, math(), tags).text.includes('a later edit'));
    const before = read();
    root.querySelector('h2').firstChild.appendData('a later edit');
    return [before, read()];
  })()`);
  assert.deepEqual(texts, [[false, false], [true, true]]);
});

test('an element at column 0 after an indented sibling, moved to another slide and saved, is written back at column 0 by the undo', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const text = readFileSync('test-deck-3d.html', 'utf8');
  assert.match(text, /<\/ul>\n<tycho-viewer /);
  const page = await browser.newPage();
  await page.goto(deckUrl('test-deck-3d.html', 'edit&still'));
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  assert.deepEqual((await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(text)})`)).problems, []);
  const result = await page.evaluate(`(async () => {
    const E = window.BeesonEditor;
    const viewer = document.querySelector('.reveal .slides tycho-viewer');
    await E.doc.move(viewer, document.querySelector('.reveal .slides > section'), null);
    E.open(E.render(), false);
    await E.undo();
    return E.render();
  })()`);
  assert.equal(result, text);
  assert.deepEqual(page.errors, []);
});
