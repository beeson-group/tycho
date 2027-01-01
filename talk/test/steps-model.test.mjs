import assert from 'node:assert/strict';
import { test } from 'node:test';
import { itemsOf, moveTo, oneByOne, planOf, remapKeep, setFinal, setStart, setStep, shift, shownAt, startOf, stepAt } from '../src/editor/shown-steps.ts';

const at = (index) => ({ fragment: true, index, final: false });
const loose = { fragment: true, index: null, final: false };
const last = { fragment: true, index: null, final: true };
const none = { fragment: false, index: null, final: false };

const written = (items, plan, kept) => itemsOf(items, plan, kept).map((it) => (!it.fragment ? '' : it.final ? 'last' : it.index));

test('a plan orders the indexes, then the fragments without an index, and keeps the finals last', () => {
  const items = [none, at(3), loose, at(1), last, at(3), loose];
  const plan = planOf(items);
  assert.deepEqual(plan, { groups: [[3], [1, 5], [2], [6]], finals: [4] });
  assert.deepEqual(items.map((_, i) => stepAt(plan, i)), [-1, 1, 2, 0, 4, 1, 3]);
  assert.deepEqual(items.map((_, i) => startOf(plan, i)), [null, 'click', 'click', 'click', 'click', 'with', 'click']);
  assert.deepEqual(written(items, plan), ['', 2, 3, 1, 'last', 2, 4]);
  assert.deepEqual(written([at(0), at(2)], planOf([at(0), at(2)])), [0, 1]);
  assert.deepEqual(written([at(5), none], planOf([at(5), none])), [1, '']);
});

test('a row dragged from step 3 to step 1 moves its step before the others', () => {
  const items = [none, at(1), at(2), at(3), at(4)];
  const plan = planOf(items);
  const moved = moveTo(plan, 3, 0);
  assert.deepEqual(written(items, moved), ['', 2, 3, 1, 4]);
  assert.deepEqual(written(items, moveTo(plan, 1, 4)), ['', 4, 1, 2, 3]);
  assert.deepEqual(written(items, moveTo(plan, 2, null)), ['', 1, '', 2, 3]);
  const shared = [at(1), at(1), at(2)];
  assert.deepEqual(written(shared, moveTo(planOf(shared), 1, 1)), [1, 2, 3]);
  assert.deepEqual(written(shared, moveTo(planOf(shared), 1, 2)), [1, 3, 2]);
  assert.deepEqual(written(items, moveTo(plan, 2, 1)), written(items, plan));
  assert.deepEqual(written(items, moveTo(plan, 2, 2)), written(items, plan));
});

test('a step chosen in the menu joins that step, or makes a new first or last step', () => {
  const items = [none, at(1), at(2), at(3)];
  const plan = planOf(items);
  assert.deepEqual(written(items, setStep(plan, 3, 0)), ['', 1, 2, 1]);
  assert.deepEqual(written(items, setStep(plan, 0, 1)), [2, 1, 2, 3]);
  assert.deepEqual(written(items, setStep(plan, 0, 'first')), [1, 2, 3, 4]);
  assert.deepEqual(written(items, setStep(plan, 1, 'last')), ['', 3, 1, 2]);
  assert.deepEqual(written(items, setStep(plan, 2, null)), ['', 1, '', 2]);
});

test('With Previous joins the step before, and On Click splits a step at its row', () => {
  const items = [at(1), at(2), at(2), at(3)];
  const plan = planOf(items);
  assert.deepEqual(written(items, setStart(plan, 1, 'with')), [1, 1, 1, 2]);
  assert.deepEqual(written(items, setStart(plan, 2, 'click')), [1, 2, 3, 4]);
  assert.deepEqual(setStart(plan, 0, 'with'), plan);
});

test('Show Last puts a row after every step, and off makes it the last step', () => {
  const items = [at(1), at(2), none];
  const plan = setFinal(planOf(items), 0, true);
  assert.deepEqual(written(items, plan), ['last', 1, '']);
  assert.deepEqual(written(items, setFinal(plan, 0, false)), [2, 1, '']);
  assert.deepEqual(written(items, setFinal(planOf(items), 2, true)), [1, 2, 'last']);
});

test('the arrows of a row swap its step with a neighbor, or give it a step of its own', () => {
  const items = [at(1), at(2), at(2), at(3)];
  const plan = planOf(items);
  assert.deepEqual(written(items, shift(plan, 3, -1)), [1, 3, 3, 2]);
  assert.deepEqual(written(items, shift(plan, 0, 1)), [2, 1, 1, 3]);
  assert.deepEqual(written(items, shift(plan, 2, -1)), [1, 3, 2, 4]);
  assert.deepEqual(written(items, shift(plan, 1, 1)), [1, 3, 2, 4]);
  assert.deepEqual(shift(plan, 0, -1), plan);
});

test('One by one gives each eligible element a step in reading order and keeps the finals', () => {
  const items = [none, at(2), none, last, loose];
  const plan = oneByOne(items, [false, true, true, true, true]);
  assert.deepEqual(written(items, plan), ['', 1, 2, 'last', 3]);
});

test('One by one leaves out the steps of locked elements', () => {
  const given = (items, kept) => written(items, oneByOne(items, kept.map((k) => !k)), kept);
  assert.deepEqual(given([none, none, none, at(2)], [false, false, false, true]), [1, 3, 4, 2]);
  assert.deepEqual(given([none, at(2), at(1), none, at(2)], [false, true, true, false, true]), [3, 2, 1, 4, 2]);
  assert.deepEqual(given([none, at(2), at(7)], [false, false, true]), [1, 2, 7]);
  assert.deepEqual(given([at(0), none, at(1)], [false, false, true]), [0, 2, 1]);
  assert.deepEqual(given([loose, last, none, none], [true, true, true, false]), [null, 'last', '', 1]);
});

test('a locked step keeps its number, and the other steps are numbered around it', () => {
  const items = [at(1), at(2), at(3), at(4), none];
  const plan = planOf(items);
  const kept = [false, false, true, false, false];
  const given = (p) => written(items, p, kept);
  assert.deepEqual(given(plan), [1, 2, 3, 4, '']);
  assert.deepEqual(given(moveTo(plan, 3, 0)), [2, 4, 3, 1, '']);
  assert.deepEqual(given(moveTo(plan, 0, 4)), [5, 1, 3, 4, '']);
  assert.deepEqual(given(moveTo(plan, 0, null)), ['', 1, 3, 4, '']);
  assert.deepEqual(given(moveTo(plan, 3, 2)), [1, 2, 3, 4, '']);
  assert.deepEqual(given(setStep(plan, 1, 2)), [1, 3, 3, 4, '']);
  assert.deepEqual(given(setStep(plan, 4, 'last')), [1, 2, 3, 4, 5]);
  assert.deepEqual(given({ groups: [], finals: [] }), ['', '', 3, '', '']);
  assert.deepEqual(written([at(2), none], setStep(planOf([at(2), none]), 1, 'last'), [true, false]), [2, 3]);
});

test('a locked step without a number keeps its place before the steps after it', () => {
  const items = [loose, loose, loose, loose];
  const kept = [false, true, false, false];
  const plan = planOf(items);
  assert.deepEqual(written(items, plan, kept), [1, null, null, null]);
  assert.deepEqual(written(items, moveTo(plan, 3, 0), kept), [2, null, null, 1]);
  assert.deepEqual(written(items, setStep(plan, 3, 2), kept), [1, null, 2, 2]);
});

test('the arrows of a row go past a locked step', () => {
  const items = [at(1), at(2), at(3), at(3), at(4)];
  const plan = planOf(items);
  const kept = [false, true, false, false, false];
  const given = (i, by) => written(items, shift(plan, i, by, kept), kept);
  assert.deepEqual(given(0, 1), [3, 2, 1, 1, 4]);
  assert.deepEqual(given(4, -1), [1, 2, 4, 4, 3]);
  const first = [at(1), at(1), at(2)];
  assert.deepEqual(shift(planOf(first), 2, -1, [true, false, false]), planOf(first));
  assert.deepEqual(shift(planOf(first), 1, -1, [true, false, false]), planOf(first));
  assert.deepEqual(written(first, shift(planOf(first), 1, 1, [true, false, false]), [true, false, false]), [1, 2, 3]);
});

test('a data-keep of a number follows its step to the new index', () => {
  const before = [at(1), at(2), at(3), at(4)];
  const after = itemsOf(before, moveTo(planOf(before), 2, 0));
  assert.equal(remapKeep(3, before, after), 1);
  assert.equal(remapKeep(1, before, after), 2);
  assert.equal(remapKeep(4, before, after), 4);
  const off = itemsOf(before, moveTo(planOf(before), 2, null));
  assert.equal(remapKeep(3, before, off), 3);
  assert.equal(remapKeep(9, before, after), 9);
});

test('a child of a stack is shown from its step until the step of the next child', () => {
  const span = { el: null, step: 2, kind: 'span', end: 4 };
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((s) => shownAt(span, s)), [false, false, true, true, false, false]);
  const lastChild = { el: null, step: 4, kind: 'span', end: Infinity };
  assert.deepEqual([3, 4, 9].map((s) => shownAt(lastChild, s)), [false, true, true]);
});
