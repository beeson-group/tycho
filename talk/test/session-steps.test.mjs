import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caretAtEnd, frame, front } from './helpers/apply.mjs';
import { C, clean, converge, show } from './helpers/client.mjs';
import { click, drag, typeKeys } from './helpers/editor.mjs';
import { BUBBLE, el, HOLDER, keep, REFUSED, session, unbubble } from './helpers/presence.mjs';
import { until } from './helpers/session.mjs';
import { clickRow, pickStep, ROW, rowAt, stepRows } from './helpers/steps.mjs';

const WORDS = el(1, 'p');
const ALPHA = el(1, 'li:nth-child(1)');
const BETA = el(1, 'li:nth-child(2)');
const edits = [
  ['<p>Second slide</p>', '<p class="fragment" data-fragment-index="1">Second slide</p>'],
  ['<li>Alpha</li>', '<li class="fragment" data-fragment-index="2">Alpha</li>'],
  ['<li>Beta</li>', '<li class="fragment" data-fragment-index="3">Beta</li>'],
];
const LISTED = ['0 Two', '1 Second slide', '2 Alpha', '3 Beta'];

const listed = async (page) => (await stepRows(page)).map((r) => `${r.step} ${r.text}${r.mark ? ` · ${r.mark}` : ''}`);
const run = (page, id, arg) => page.evaluate(`${C}.app.commands.run(${JSON.stringify(id)}, ${arg}).then(() => true)`);
const step = (page, n) => page.evaluate(`(() => { const r = document.querySelector('.beeson-edit-side .step[data-step="${n - 1}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);

async function pair(t) {
  const all = await session(t, ['Ana', 'Ben'], { edits });
  for (const page of all.pages) await show(page, 'Two');
  const [, ben] = all.pages;
  await front(ben);
  await run(ben, 'view.steps', 'undefined');
  await frame(ben);
  assert.deepEqual(await listed(ben), LISTED);
  return all;
}

async function displayed(ana, ben, id, arg, want) {
  await front(ana);
  await run(ana, id, arg);
  await until(async () => JSON.stringify(await listed(ben)) === JSON.stringify(want), `${id} of Ana to be displayed in the column of Ben as ${want.join(', ')}`);
}

test('a change of the steps by another person is displayed in the Steps column, and the row selected there stays selected', { timeout: 240_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await pair(t);
  await clickRow(ben, 'Beta');
  await frame(ben);
  await displayed(ana, ben, 'steps.set', `{ els: [${WORDS}], to: null }`, ['0 Two', '0 Second slide', '1 Alpha', '2 Beta']);
  await displayed(ana, ben, 'steps.effect', `{ els: [${ALPHA}], effect: 'out' }`, ['0 Two', '0 Second slide', '1 Alpha · Fade Out', '2 Beta']);
  await displayed(ana, ben, 'steps.final', `{ els: [${BETA}], on: true }`, ['0 Two', '0 Second slide', '1 Alpha · Fade Out', '2 Beta · Show Last']);
  await displayed(ana, ben, 'steps.set', `{ els: [${BETA}], to: 0 }`, ['0 Two', '0 Second slide', '1 Alpha · Fade Out', '1 Beta']);
  assert.deepEqual((await stepRows(ben)).filter((r) => r.selected).map((r) => r.text), ['Beta']);
  await converge(server, [ana, ben]);
  clean(ana);
  clean(ben);
});

test('the menu, a drag, the plus, and a delivery of a list are refused for an element in which another person types, and taken for the others', { timeout: 240_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await pair(t);
  const holding = async (expression, letters) => {
    await front(ana);
    await caretAtEnd(ana, expression);
    await typeKeys(ana, letters);
    await until(() => ben.evaluate(`${HOLDER(expression)} === 'Ana' && ${expression}.textContent.endsWith(${JSON.stringify(letters)})`), 'the element that Ana types in to be held on the page of Ben');
    await keep(ben);
    await front(ben);
    await frame(ben);
  };
  const refused = async (what, act) => {
    const before = await listed(ben);
    await unbubble(ben);
    await act();
    await frame(ben);
    assert.equal(await ben.evaluate(BUBBLE), REFUSED, `${what} shows who types there`);
    assert.deepEqual(await listed(ben), before, `${what} changes nothing`);
  };
  const onto = async (text, n) => {
    const from = await rowAt(ben, text);
    const to = await step(ben, n);
    await drag(ben, from, { dy: to.y - from.y });
  };

  await holding(BETA, 's');
  await refused('Fade Out', () => pickStep(ben, 'Betas', 'Fade Out'));
  await refused('Show Last', () => pickStep(ben, 'Betas', 'Show Last'));
  await refused('a step', () => pickStep(ben, 'Betas', 'Step', 'Step 1'));
  await refused('a drag', () => onto('Betas', 1));
  await refused('a delivery', () => pickStep(ben, 'Alpha', 'List All at Once'));
  await unbubble(ben);
  await onto('Alpha', 1);
  await frame(ben);
  assert.equal(await ben.evaluate(BUBBLE), null, 'a drag of a row that is not held');
  assert.deepEqual(await listed(ben), ['0 Two', '1 Second slide', '1 Alpha', '2 Betas']);

  await holding(el(1, 'h2'), 's');
  await refused('the plus', async () => {
    await clickRow(ben, 'Twos');
    await click(ben, await ben.evaluate(`(() => { const r = ${ROW('Twos')}.querySelector('.more').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
  });
  await converge(server, [ana, ben]);
  clean(ana);
  clean(ben);
});

test('a row dropped after another person changed the steps is not moved', { timeout: 240_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await pair(t);
  const from = await rowAt(ben, 'Beta');
  const to = await step(ben, 1);
  await drag(ben, from, { dy: to.y - from.y, hold: true });
  assert.ok(await ben.evaluate(`!!document.querySelector('.beeson-steps-ghost')`), 'the row is carried');
  await front(ana);
  await run(ana, 'steps.set', `{ els: [${WORDS}], to: null }`);
  await until(() => ben.evaluate(`!${WORDS}.classList.contains('fragment')`), 'the change of Ana on the page of Ben');
  await front(ben);
  await ben.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x, y: to.y, button: 'left', clickCount: 1 });
  await frame(ben);
  assert.deepEqual(await listed(ben), ['0 Two', '0 Second slide', '1 Alpha', '2 Beta']);
  assert.match(await converge(server, [ana, ben]), /<p>Second slide<\/p>[\s\S]*index="1">Alpha<[\s\S]*index="2">Beta</);
  clean(ana);
  clean(ben);
});
