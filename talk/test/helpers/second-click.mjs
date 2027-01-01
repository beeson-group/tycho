import assert from 'node:assert/strict';
import { click, press } from './editor.mjs';

const MENU = '.beeson-edit-menu';
const ENTRIES = `[...document.querySelectorAll('${MENU} [role^=menuitem]')].map((e) => (e.querySelector('.label') ?? e).textContent)`;
const FOCUSED = `(document.querySelector('${MENU} .hi .label') ?? document.querySelector('${MENU} .hi'))?.textContent ?? null`;
export const RED = `document.querySelector('${MENU} .danger')`;
const DOUBLE_CLICK_MS = 500;

const places = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(' '); })`;
const inMenu = places(`${MENU}, ${MENU} > *, ${MENU} > :not(.danger, .twice) *`);

export async function asksTwice(page, { label, open, others, kept, touch = false, run = (code) => page.evaluate(code), origin = () => ({ x: 0, y: 0 }) }) {
  const how = `${label} by ${touch ? 'touch' : 'mouse'}`;
  const until = async (code, want, what) => {
    let got;
    for (let k = 0; k < 100; k++) {
      got = await run(code);
      if (JSON.stringify(got) === JSON.stringify(want)) return;
      await new Promise((done) => setTimeout(done, 50));
    }
    assert.deepEqual(got, want, `${how}: ${what}`);
  };
  const at = async (share, selector = `${MENU} .danger`) => {
    const { x, y } = await origin();
    const r = await run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width * ${share}, y: r.y + r.height / 2 }; })()`);
    return { x: x + r.x, y: y + r.y };
  };
  const hit = async (point, count = 1) => {
    if (!touch) return click(page, point, { count });
    const sent = [];
    for (let n = 0; n < count; n++) sent.push(page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] }), page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
    await Promise.all(sent);
  };

  const rest = await run(places(others));
  assert.ok(rest.length > 2, others);
  await open();
  await until(`!!${RED}`, true, 'the red entry');
  const entries = await run(ENTRIES);
  assert.equal(entries.at(-1), label, 'the red entry is the last one');
  assert.equal(await run(`${RED}.previousElementSibling.getAttribute('role')`), 'separator');
  assert.equal(await run(`${RED}.nextElementSibling`), null);
  const menu = await run(inMenu);
  const shows = async (expected, focused, what) => {
    await until(`[${ENTRIES}, ${FOCUSED}]`, [expected, focused], what);
    assert.deepEqual(await run(inMenu), menu, `${how}: the menu after ${what}`);
    assert.deepEqual(await run(places(others)), rest, `${how}: the other parts after ${what}`);
    assert.equal(await kept(), true, `${how}: the act is run by ${what}`);
  };
  const asked = (what, focused = 'Cancel') => shows([...entries.slice(0, -1), 'Cancel', label], focused, what);
  const back = (what) => shows(entries, label, what);

  for (const share of [0.2, 0.8]) {
    const point = await at(share);
    await hit(point);
    await asked('one click');
    if (!touch) {
      for (const x of [point.x + 1, point.x]) await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: point.y });
      await asked('a move of the mouse');
    }
    await press(page, 'Enter');
    await back('Return after one click');
    await hit(point, 2);
    await back('a double click');
  }
  await press(page, 'Enter');
  await asked('Return');
  await press(page, 'ArrowRight');
  await asked('the right arrow key', label);
  await press(page, 'ArrowLeft');
  await asked('the left arrow key');
  await press(page, 'ArrowRight');
  await press(page, 'Escape');
  await back('Escape');
  await hit(await at(0.5));
  await asked('a click');
  await hit(await at(0.5, `${MENU} .cancel`));
  await back('Cancel');
  await press(page, 'Escape');
  await until(`document.querySelectorAll('${MENU}').length`, 0, 'Escape closes the menu');
  assert.equal(await kept(), true);

  await open();
  await until(`!!${RED}`, true, 'the red entry');
  await hit(await at(0.5));
  await asked('a click');
  await new Promise((done) => setTimeout(done, DOUBLE_CLICK_MS + 50));
  await hit(await at(0.5));
  await until(`document.querySelectorAll('${MENU}').length`, 0, 'the red button closes the menu');
  for (let k = 0; k < 100 && (await kept()); k++) await new Promise((done) => setTimeout(done, 50));
  assert.equal(await kept(), false, `${how}: the act is not run by the red button`);
}
