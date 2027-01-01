import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { deckSettled, deckUrl, launch } from '../scripts/chrome.mjs';
import { byteExact, click, editorPage, frames, press, render, state, type, undo } from './helpers/editor.mjs';

const DECK = 'test/pages/editor-removed-settings.html';
const SOURCE = readFileSync(DECK, 'utf8');
const REMOVED = ['figure.whiteFigure', 'figure.oval', 'arrange.faint', 'arrange.constrainProportions', 'math.hold', 'slide.runningHead', 'slide.footnote'];
const [WHITE, OVAL, CROP, FAINT, KEPT, STRETCHED, SECTION, FOOT] = SOURCE.split('<section').slice(1).keys();

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const editor = async (t, clear = false) => {
  const page = await editorPage(browser, { deck: DECK, query: 'edit&still&edit-platform=mac', page: { width: 1440, height: 900 }, clear });
  t.after(() => page.close());
  return page;
};

const show = async (t, query = 'still') => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(deckUrl(DECK, query));
  await page.waitFor(deckSettled);
  return page;
};

const slideTo = async (page, n) => {
  await page.evaluate(`Reveal.slide(${n})`);
  await frames(page);
};

const looks = (page, selector, names) =>
  page.evaluate(`[...document.querySelectorAll(${JSON.stringify(`.reveal section.present ${selector}`)})].map((el) => {
    const s = getComputedStyle(el);
    return ${JSON.stringify(names)}.map((n) => n === 'text' ? el.textContent : n === 'size' ? el.offsetWidth + ' x ' + el.offsetHeight : s[n]);
  })`);

const DISPLAYED = [
  ['White Figure', WHITE, 'img', ['backgroundColor', 'padding'], [['rgb(255, 255, 255)', '24px']]],
  ['Oval', OVAL, 'img', ['clipPath'], [['inset(0px round 50%)']]],
  ['Oval of a cropped picture', CROP, 'img', ['clipPath', 'scale'], [['inset(25% round 50%)', '2']]],
  ['Faint', FAINT, 'p', ['opacity'], [['0.25'], ['0.25']]],
  ['Constrain Proportions switched off', STRETCHED, 'img', ['size', 'objectFit'], [['600 x 200', 'fill']]],
  ['Running Head', FOOT, '.run', ['text'], [['Short name']]],
  ['Footnote', FOOT, '.foot', ['text', 'position', 'left', 'bottom'], [['A footnote written earlier.', 'absolute', '120px', '50px']]],
];

for (const [name, slide, selector, names, expected] of DISPLAYED) {
  test(`a deck written with ${name} is displayed as before in the show and in the editor, and is written back byte for byte`, async (t) => {
    for (const page of [await show(t), await editor(t)]) {
      await slideTo(page, slide);
      assert.deepEqual(await looks(page, selector, names), expected);
      assert.deepEqual(page.errors, []);
      if (page.source) await byteExact(page, []);
    }
  });
}

test('a deck written with Keep Through the Next Step holds the display at full opacity for one step, and is written back byte for byte', async (t) => {
  const page = await show(t, '');
  await slideTo(page, KEPT);
  const held = [];
  for (let step = 1; step <= 3; step++) {
    await page.evaluate('Reveal.next()');
    await page.waitFor(`Reveal.getIndices().f === ${step - 1}`);
    await page.waitFor(`document.querySelector('.reveal section.present').getAnimations({ subtree: true }).every((a) => a.playState !== 'running')`);
    held.push([...(await looks(page, '.math', ['opacity'])).flat(), await page.evaluate(`document.querySelector('.reveal section.present .math').hasAttribute('data-held')`)]);
  }
  assert.deepEqual(held, [['1', false], ['1', true], ['0.45', false]]);
  assert.deepEqual(page.errors, []);
  const edited = await editor(t);
  await slideTo(edited, KEPT);
  assert.deepEqual(await looks(edited, '.math', ['opacity']), [['1']]);
  await byteExact(edited, []);
});

const pane = async (page, slide, selector, tab) => {
  await slideTo(page, slide);
  if (selector) await click(page, `.reveal section.present ${selector}`);
  await frames(page);
  if (!(await state(page, 'shell.format')).checked) await page.evaluate(`window.BeesonEditor.exec('shell.format')`);
  await frames(page);
  await page.evaluate(`[...document.querySelectorAll('.beeson-edit-inspector .ed-tabs button')].find((b) => b.textContent === ${JSON.stringify(tab)})?.click()`);
  await frames(page);
  return page.evaluate(`(() => {
    const panel = document.querySelector('.beeson-edit-inspector');
    return { labels: panel.innerText.split('\\n').map((l) => l.trim()).filter(Boolean), names: [...panel.querySelectorAll('input, textarea')].map((e) => e.name || e.dataset.command || '') };
  })()`);
};

test('White Figure, Oval, Faint, Constrain Proportions, Keep Through the Next Step, Running Head, and Footnote are not commands of the editor, and the Format column does not have a control for them', async (t) => {
  const page = await editor(t);
  for (const id of REMOVED) await assert.rejects(state(page, id), new RegExp(`there is no command ${id.replace('.', '\\.')}`));
  const image = await pane(page, WHITE, 'img', 'Image');
  assert.ok(image.labels.includes('Caption') && image.labels.some((l) => l.startsWith('Invert in dark mode')), image.labels.join(' | '));
  const arrange = await pane(page, WHITE, 'img', 'Arrange');
  assert.ok(arrange.labels.includes('Reset Size') && arrange.labels.includes('Unlock'), arrange.labels.join(' | '));
  const formula = await pane(page, KEPT, 'div.math', 'Formula');
  assert.ok(formula.labels.includes('TeX'), formula.labels.join(' | '));
  const section = await pane(page, SECTION, null, 'Slide');
  const content = await pane(page, FOOT, null, 'Slide');
  for (const { labels } of [section, content]) assert.ok(labels.includes('Hidden in the show') && labels.includes('Draft'), labels.join(' | '));
  assert.equal(section.labels.includes('Running Head'), false);
  assert.deepEqual(content.labels.slice(-2), ['Running Head', '“Short name”, from the last section slide']);
  for (const { labels, names } of [image, arrange, formula, section, content]) {
    assert.deepEqual(labels.filter((l) => /^(White Figure|Oval|Faint|Constrain Proportions|Keep through|Footnote)/i.test(l)), []);
    assert.deepEqual(names.filter((n) => REMOVED.includes(n) || n === 'running-head'), []);
  }
  assert.deepEqual(page.errors, []);
});

test('Edit Mask keeps the ellipse of a picture written with Oval', async (t) => {
  const page = await editor(t);
  await slideTo(page, OVAL);
  await click(page, '.reveal section.present figure img', { count: 2 });
  await page.waitFor(`!!document.querySelector('dialog.beeson-mask-bar[open]')`);
  await page.evaluate(`(() => {
    const s = document.querySelector('dialog.beeson-mask-bar input[type=range]');
    const [lo, hi] = [Number(s.dataset.lo), Number(s.dataset.hi)];
    s.value = String(Math.round(Math.log(1.5 / lo) / Math.log(hi / lo) * 1000));
    s.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await frames(page);
  await press(page, 'Enter');
  await frames(page);
  const tag = '<img class="oval" src="../../figures/figure-light.png" alt="An oval picture" style="width: 600px">';
  await byteExact(page, [[tag, tag.replace('width: 600px', 'width: 600px; scale: 1.5; clip-path: inset(16.667% round 50%)')]]);
  assert.deepEqual(await looks(page, 'figure img', ['clipPath']), [['inset(16.667% round 50%)']]);
  assert.deepEqual(page.errors, []);
});

test('Insert > Footnote adds a footnote, and Delete removes it while it is selected', async (t) => {
  const page = await editor(t);
  await slideTo(page, STRETCHED);
  assert.equal((await state(page, 'insert.footnote')).enabled, true);
  await page.evaluate(`window.BeesonEditor.exec('insert.footnote')`);
  await type(page, 'A new note');
  await click(page, '.reveal section.present h2');
  await frames(page);
  const added = await render(page);
  assert.equal(added.split('<div class="foot">A new note</div>').length, 2);
  await click(page, '.reveal section.present .foot');
  await frames(page);
  assert.deepEqual(await page.evaluate('window.BeesonEditor.selection().map((el) => el.className)'), ['foot']);
  await press(page, 'Delete');
  await frames(page);
  assert.equal(await render(page), SOURCE);
  await undo(page);
  assert.equal(await render(page), added);
  assert.deepEqual(page.errors, []);
});
