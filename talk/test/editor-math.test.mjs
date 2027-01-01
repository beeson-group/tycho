import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { deckSettled, launch } from '../scripts/chrome.mjs';
import { serve } from '../scripts/webdriver.mjs';
import { byteExact, center, click, clickText, press, render, saveAndReopen, type } from './helpers/editor.mjs';

const EQUATIONS = 3;
const DISPLAY = String.raw`\[\ddot x - \class{coriolis}{2\dot y} = -\frac{\partial \class{potential}{\tilde U}}{\partial x},\qquad \ddot y + \class{coriolis}{2\dot x} = -\frac{\partial \class{potential}{\tilde U}}{\partial y},\]`;
const STEP2 = String.raw`<p class="fragment" data-fragment-index="2">where \(\tilde U\) is the effective potential.</p>`;
const STEP4 = '<p class="fragment" data-fragment-index="4" data-highlight="potential" data-tone="violet">';
const FORMAT = '#beeson-edit-panel-format';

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

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const settle = (page) => page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(window.BeesonEditor.status()))))');

async function open(platform) {
  const page = await browser.newPage();
  await page.goto(`${server.origin}/test-deck.html?edit&still&edit-platform=${platform}`);
  await page.waitFor(deckSettled);
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  page.source = readFileSync('test-deck.html', 'utf8');
  const status = await page.evaluate(`window.BeesonEditor.open(${JSON.stringify(page.source)})`);
  assert.deepEqual(status.problems, []);
  await page.evaluate(`Reveal.slide(${EQUATIONS})`);
  await sleep(150);
  return page;
}

let saves = 0;
async function roundTrip(page, undos = 1) {
  const edited = await render(page);
  assert.notEqual(edited, page.source, 'the edit did not change the text');
  for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.undo()');
  await sleep(300);
  await byteExact(page);
  assert.equal((await settle(page)).undo, false, `the edit is more than ${undos} entries of the history`);
  for (let i = 0; i < undos; i++) await page.evaluate('window.BeesonEditor.redo()');
  await sleep(300);
  assert.equal(await render(page), edited);
  const { text } = await saveAndReopen(page, `math-${++saves}.html`);
  assert.equal(text, edited);
  assert.deepEqual(page.errors, []);
}

async function inlineKey(page, platform) {
  if (platform === 'mac') return press(page, 'Mod+Alt+E');
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: '=', code: 'Equal', windowsVirtualKeyCode: 187, modifiers: 1 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '=', code: 'Equal', windowsVirtualKeyCode: 187, modifiers: 1 });
}

const STEP2_LIVE = `[...document.querySelectorAll('.reveal section.present p')].find((p) => p.textContent.startsWith('where'))`;
async function caretInStep2(page) {
  const at = await page.evaluate(`(() => { const r = ${STEP2_LIVE}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickText(page, at);
  await sleep(150);
  await press(page, 'End');
}

async function selectDisplay(page) {
  await page.evaluate(`Reveal.slide(${EQUATIONS})`);
  await page.evaluate(`(() => { window.BeesonEditor.state('view.steps').checked && window.BeesonEditor.exec('view.steps'); window.BeesonEditor.state('shell.format').checked || window.BeesonEditor.exec('shell.format'); })()`);
  await clickText(page, await center(page, '.reveal section.present div.math mjx-container'));
  await sleep(300);
  await press(page, 'Escape');
  await sleep(300);
  assert.equal(await page.evaluate(`document.querySelector('${FORMAT} .ed-panes')?.dataset.pane`), 'formula');
}

const selectInField = (page, part) =>
  page.evaluate(`(() => {
    const f = document.querySelector('${FORMAT} textarea[name="tex"]');
    f.focus();
    const i = f.value.indexOf(${JSON.stringify(part)});
    f.setSelectionRange(i, i + ${part.length});
    f.dispatchEvent(new Event('select'));
    return i;
  })()`);

async function chooseStep(page, prefix) {
  await clickText(page, await center(page, `${FORMAT} .ed-step`));
  await sleep(150);
  const at = await page.evaluate(`(() => {
    const item = [...document.querySelectorAll('[role=menu] [role=menuitemcheckbox]')].find((i) => i.textContent.startsWith(${JSON.stringify(prefix)}));
    if (!item) return null;
    const r = item.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(at, `the menu of the steps does not have ${prefix}`);
  await clickText(page, at);
  await sleep(150);
}

for (const platform of ['mac', 'other']) {
  if (platform === 'other') test(`an inline formula is written as \\(x\\) at the caret and typeset (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await caretInStep2(page);
    await inlineKey(page, platform);
    await sleep(200);
    assert.equal(await page.evaluate(`document.querySelector('.beeson-math .title')?.textContent`), 'Insert Inline Formula');
    await type(page, 'x');
    await sleep(400);
    assert.equal(await page.evaluate(`!!document.querySelector('.beeson-math .preview mjx-container')`), true, 'the preview is not typeset');
    await press(page, 'Mod+Enter');
    await sleep(500);
    assert.equal(await page.evaluate(`!!document.querySelector('.beeson-math')`), false);
    await byteExact(page, [[STEP2, STEP2.replace('potential.</p>', String.raw`potential.\(x\)</p>`)]]);
    assert.equal(await page.evaluate(`${STEP2_LIVE}.querySelectorAll('mjx-container').length`), 2, 'the formula is not typeset');
    await roundTrip(page);
  });

  if (platform === 'other') test(`a macro of the deck is completed in the TeX field (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await caretInStep2(page);
    await inlineKey(page, platform);
    await sleep(200);
    await type(page, String.raw`x + \L`);
    await sleep(200);
    const items = await page.evaluate(`[...document.querySelectorAll('.beeson-complete [role=option]')].map((o) => o.textContent)`);
    assert.ok(items[0]?.startsWith(String.raw`\LL`), `the macro of the deck is not first: ${items}`);
    assert.equal(await page.evaluate(`document.querySelector('.beeson-math textarea').getAttribute('aria-expanded')`), 'true');
    await press(page, 'Enter');
    await type(page, '1');
    assert.equal(await page.evaluate(`document.querySelector('.beeson-math textarea').value`), String.raw`x + \LL{1}`);
    await type(page, String.raw` \fr`);
    await sleep(200);
    await press(page, 'Escape');
    assert.equal(await page.evaluate(`!!document.querySelector('.beeson-math')`), true, 'Escape closed the sheet with the list open');
    await press(page, 'Escape');
    await sleep(200);
    assert.equal(await page.evaluate(`!!document.querySelector('.beeson-math')`), false);
    await byteExact(page);
    assert.equal((await settle(page)).undo, false, 'a canceled formula is kept in the history');
    assert.deepEqual(page.errors, []);
  });

  test(`a click on the title of the TeX field keeps the focus in the field, so Escape still closes it (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await caretInStep2(page);
    await inlineKey(page, platform);
    await sleep(200);
    await click(page, '.beeson-math .title');
    assert.equal(await page.evaluate(`document.activeElement.matches('.beeson-math :is(textarea, .cm-content)')`), true, 'the click on the title took the focus off the field');
    await press(page, 'Escape');
    await sleep(200);
    assert.equal(await page.evaluate(`!!document.querySelector('.beeson-math')`), false);
    await byteExact(page);
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`an empty TeX is a gray prompt and not an error (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await caretInStep2(page);
    await inlineKey(page, platform);
    await sleep(300);
    const [text, prompt, disabled] = await page.evaluate(`(() => {
      const m = document.querySelector('.beeson-math .error');
      return [m?.textContent, m?.classList.contains('prompt'), [...document.querySelectorAll('.beeson-math button')].find((b) => b.textContent === 'Insert').disabled];
    })()`);
    assert.deepEqual([text, prompt, disabled], ['The formula is empty', true, true]);
    await type(page, String.raw`\frac{`);
    await sleep(400);
    assert.equal(await page.evaluate(`document.querySelector('.beeson-math .error')?.classList.contains('prompt')`), false, 'an error of the TeX is gray');
    await press(page, 'Escape');
    assert.deepEqual(page.errors, []);
  });

  if (platform === 'other') test(`a TeX typed in the Formula pane is written into the display (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await selectDisplay(page);
    await selectInField(page, String.raw`\qquad`);
    await type(page, String.raw`\quad`);
    await press(page, 'Enter');
    await sleep(500);
    await byteExact(page, [[DISPLAY, DISPLAY.replace(String.raw`\qquad`, String.raw`\quad`)]]);
    await roundTrip(page);
  });

  if (platform === 'other') test(`'Hold through the next step' takes data-keep off the display (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await selectDisplay(page);
    await clickText(page, await center(page, `${FORMAT} input[type=checkbox]`));
    await sleep(300);
    await byteExact(page, [['<div class="math fragment" data-fragment-index="1" data-keep>', '<div class="math fragment" data-fragment-index="1">']]);
    await roundTrip(page);
  });

  if (platform === 'other') test(`the symbols of a slide are colored again when the person returns to it (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    const colored = `[...Reveal.getSlides()[${EQUATIONS}].querySelectorAll('.hl-target')].map((e) => e.getAttribute('class') + ' ' + getComputedStyle(e).color)`;
    const before = await page.evaluate(colored);
    assert.ok(before.some((c) => c.includes('hl-violet')), before.join());
    await page.evaluate(`Reveal.slide(${EQUATIONS + 1})`);
    await settle(page);
    await page.evaluate(`for (const e of Reveal.getSlides()[${EQUATIONS}].querySelectorAll('.hl-target')) e.classList.remove('hl-target', 'hl-accent', 'hl-violet')`);
    await page.evaluate(`Reveal.slide(${EQUATIONS})`);
    await settle(page);
    assert.deepEqual(await page.evaluate(colored), before);
  });

  if (platform === 'other') test(`the mark of an empty formula is set again when the person returns to a slide (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    const marks = `[...Reveal.getSlides()[${EQUATIONS}].querySelectorAll('div.math')].map((e) => e.classList.contains('beeson-empty'))`;
    const before = await page.evaluate(marks);
    assert.ok(before.length && !before.includes(true), before.join());
    await page.evaluate(`Reveal.slide(${EQUATIONS + 1})`);
    await settle(page);
    await page.evaluate(`for (const e of Reveal.getSlides()[${EQUATIONS}].querySelectorAll('div.math')) e.classList.add('beeson-empty')`);
    await page.evaluate(`Reveal.slide(${EQUATIONS})`);
    await settle(page);
    assert.deepEqual(await page.evaluate(marks), before);
  });

  if (platform === 'other') test(`a symbol colored violet at step 4 writes \\class and data-highlight with data-tone="violet" (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await selectDisplay(page);
    await selectInField(page, String.raw`\ddot y`);
    await clickText(page, await center(page, `${FORMAT} .ed-tones button[aria-label="Violet"]`));
    await chooseStep(page, 'Step 4');
    await click(page, await center(page, `${FORMAT} button[data-command="math.color"]`));
    await sleep(600);
    await byteExact(page, [
      [DISPLAY, DISPLAY.replace(String.raw`\ddot y`, String.raw`\class{y}{\ddot y}`)],
      [STEP4, '<p class="fragment" data-fragment-index="4" data-highlight="potential y" data-tone="violet">'],
    ]);
    assert.equal(await page.evaluate(`document.querySelector('.reveal section.present div.math .y')?.classList.contains('hl-violet')`), true, 'the symbol is not colored at step 4');
    const rows = await page.evaluate(`[...document.querySelectorAll('${FORMAT} .ed-colored li')].map((l) => l.querySelector('.sym').textContent + ' ' + l.querySelector('.at').textContent)`);
    assert.ok(rows.includes(String.raw`\ddot y Violet, Step 4`), `the pane does not list the symbol: ${rows}`);
    await roundTrip(page);
    await selectDisplay(page);
    await clickText(page, await center(page, `${FORMAT} button[aria-label="Remove the color of y"]`));
    await sleep(600);
    await byteExact(page);
  });

  if (platform === 'other') test(`a symbol colored blue at step 2 writes data-tone="blue" on the paragraph of step 2 (${platform})`, async (t) => {
    const page = await open(platform);
    t.after(() => page.close?.());
    await selectDisplay(page);
    await selectInField(page, String.raw`\ddot x`);
    await clickText(page, await center(page, `${FORMAT} .ed-tones button[aria-label="Blue"]`));
    await chooseStep(page, 'Step 2');
    await click(page, await center(page, `${FORMAT} button[data-command="math.color"]`));
    await sleep(600);
    await byteExact(page, [
      [DISPLAY, DISPLAY.replace(String.raw`\ddot x`, String.raw`\class{x}{\ddot x}`)],
      [STEP2, STEP2.replace('data-fragment-index="2"', 'data-fragment-index="2" data-highlight="x" data-tone="blue"')],
    ]);
    await roundTrip(page);
  });
}

test('the TeX fields of a formula are CodeMirror editors that take typing, keep their own undo, and apply at Mod+Enter', async (t) => {
  const platform = process.platform === 'darwin' ? 'mac' : 'other';
  const page = await open(platform);
  t.after(() => page.close?.());
  const field = (root) => `document.querySelector('${root} textarea')`;
  const editing = (root) => `!!document.querySelector('${root} .cm-editor .cm-content')?.contains(document.activeElement) && ${field(root)}.hidden`;
  await caretInStep2(page);
  await inlineKey(page, platform);
  await page.waitFor(editing('.beeson-math'));
  await type(page, 'x+y');
  await page.waitFor(`${field('.beeson-math')}.value === 'x+y'`);
  await press(page, 'Mod+Z');
  await page.waitFor(`${field('.beeson-math')}.value === ''`);
  assert.equal((await settle(page)).undo, false, 'the undo in the field is a step of the deck');
  await type(page, 'z');
  await press(page, 'Mod+Enter');
  await page.waitFor(`!document.querySelector('.beeson-math')`);
  const inserted = STEP2.replace('potential.</p>', String.raw`potential.\(z\)</p>`);
  await byteExact(page, [[STEP2, inserted]]);

  await selectDisplay(page);
  await selectInField(page, String.raw`\qquad`);
  await page.waitFor(editing(`${FORMAT} .ed-tex`));
  await type(page, 'q');
  await page.waitFor(`${field(`${FORMAT} .ed-tex`)}.value.includes(',q \\\\ddot y')`);
  await press(page, 'Mod+Z');
  await page.waitFor(`${field(`${FORMAT} .ed-tex`)}.value.includes(',\\\\qquad \\\\ddot y')`);
  await byteExact(page, [[STEP2, inserted]]);
  await selectInField(page, String.raw`\qquad`);
  await type(page, String.raw`\quad`);
  await page.waitFor(`${field(`${FORMAT} .ed-tex`)}.value.includes(',\\\\quad \\\\ddot y')`);
  await press(page, 'Enter');
  await sleep(500);
  await byteExact(page, [[STEP2, inserted], [DISPLAY, DISPLAY.replace(String.raw`\qquad`, String.raw`\quad`)]]);
  assert.deepEqual(page.errors, []);
});
