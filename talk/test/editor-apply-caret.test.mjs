import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { press, type, typeKeys } from './helpers/editor.mjs';
import { E, applyOn, caretAtEnd, sessionPage, showSlide } from './helpers/apply.mjs';
import { closeGate, openGate } from './helpers/gate.mjs';

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const P1 = `[...document.querySelectorAll('.reveal p')].find((p) => p.textContent.includes('the complete slide'))`;
const H2 = `[...document.querySelectorAll('.reveal h2')].find((h) => h.textContent.startsWith('Show your steps'))`;
const LINE = '  <p>Design the complete slide first, then break it up into steps. Direct the viewer\'s attention.</p>\n';
const once = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `${from} is once in the text`);
  return text.replace(from, to);
};

function duplicated(text, heading) {
  const from = text.lastIndexOf('<section', text.indexOf(`<h2>${heading}`));
  const to = text.indexOf('</section>', from) + '</section>\n'.length;
  assert.ok(from > 0 && to > from, `the slide ${heading} is in the text`);
  return text.slice(0, to) + text.slice(from, to) + text.slice(to);
}

const MOVED = [
  ['a slide with formulas placed by the apply', (text) => duplicated(text, 'Equations are first class')],
  ['a tag put into the text of the caret', (text) => once(text, 'Design the complete', 'Design <strong>Hi</strong> the complete')],
];

for (const [label, change] of MOVED) {
  test(`a caret moved by the person while the formulas of an apply are typeset stays where the person put it, after ${label}`, async (t) => {
    const b = await sessionPage(browser);
    t.after(() => b.close());
    await showSlide(b, 'Show your steps');
    assert.equal(await b.evaluate(`(() => {
      const p = ${P1};
      p.focus();
      getSelection().collapse(p.firstChild, 6);
      return document.activeElement === p;
    })()`), true);
    await closeGate(b);
    await b.evaluate(`(() => {
      window.__result = null;
      ${E}.apply(${JSON.stringify(change(b.source))}).then((r) => (window.__result = r.reload));
      return true;
    })()`);
    await b.waitFor('window.__held > 0');
    assert.equal(await b.evaluate(`(() => {
      const h = ${H2};
      h.focus();
      getSelection().collapse(h.firstChild, 4);
      return document.activeElement === h;
    })()`), true);
    await openGate(b);
    await b.waitFor('window.__result !== null');
    assert.equal(await b.evaluate('window.__result'), false);
    assert.deepEqual(await b.evaluate(`(() => {
      const h = ${H2};
      const sel = getSelection();
      return { active: document.activeElement === h, node: sel.focusNode === h.firstChild, offset: sel.focusOffset };
    })()`), { active: true, node: true, offset: 4 });
    assert.deepEqual(b.errors, []);
  });
}

test('a caret whose paragraph is moved to another slide stays in it, and the person stays on the slide until a key types into the paragraph', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  await caretAtEnd(b, P1);
  const text = once(once(b.source, LINE, ''), '  <h2>Code boxes, you guessed it...</h2>\n', '  <h2>Code boxes, you guessed it...</h2>\n' + LINE);
  assert.deepEqual(await applyOn(b, text), { reload: false, changed: ['p'] });
  assert.equal(await b.evaluate('Reveal.getCurrentSlide() === window.__shown'), true, 'the person stays on the slide');
  await press(b, 'Mod+C');
  assert.equal(await b.evaluate('Reveal.getCurrentSlide() === window.__shown'), true, 'the person stays on the slide after a key that does not type');
  await typeKeys(b, 'Xyz');
  await b.waitFor(`${P1}.textContent.endsWith('attention.Xyz')`);
  assert.equal(await b.evaluate(`${E}.render()`), once(text, 'viewer\'s attention.</p>', 'viewer\'s attention.Xyz</p>'));
  assert.deepEqual(await b.evaluate(`({ shown: Reveal.getCurrentSlide().contains(${P1}), active: document.activeElement === ${P1} })`), { shown: true, active: true }, 'the slide of the paragraph is shown, with the caret in it');
  assert.deepEqual(b.errors, []);
});

const moveP1 = (text) => once(once(text, LINE, ''), '  <h2>Code boxes, you guessed it...</h2>\n', '  <h2>Code boxes, you guessed it...</h2>\n' + LINE);

async function parkP1(b) {
  await showSlide(b, 'Show your steps');
  await caretAtEnd(b, P1);
  const text = moveP1(b.source);
  assert.equal((await applyOn(b, text)).reload, false);
  assert.equal(await b.evaluate('Reveal.getCurrentSlide() === window.__shown'), true, 'the person stays on the slide');
  return text;
}

test('the input of a keyboard of a phone, whose key is Unidentified, goes into a parked caret', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  const text = await parkP1(b);
  const base = { key: 'Unidentified', code: '', windowsVirtualKeyCode: 229, modifiers: 0 };
  await b.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  assert.equal(await b.evaluate('Reveal.getCurrentSlide() === window.__shown'), true, 'a key that does not type leaves the person on the slide');
  await b.evaluate(`document.activeElement.dispatchEvent(Object.assign(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: 'x' }), { [Symbol.for('beeson-own-event')]: true }))`);
  assert.deepEqual(await b.evaluate(`({ shown: Reveal.getCurrentSlide().contains(${P1}), active: document.activeElement === ${P1} })`), { shown: true, active: true }, 'the slide of the paragraph is shown, with the caret in it');
  await type(b, 'x');
  await b.waitFor(`${P1}.textContent.endsWith('x')`);
  assert.equal(await b.evaluate(`${E}.render()`), once(text, 'viewer\'s attention.</p>', 'viewer\'s attention.x</p>'));
  assert.deepEqual(b.errors, []);
});

const SAME = [
  ['a formula put at the end of its text', (text) => once(text, 'viewer\'s attention.</p>', 'viewer\'s attention. \\(x\\)</p>')],
  ['a slide with formulas placed after it', (text) => duplicated(text, 'Equations are first class')],
];

for (const [label, change] of SAME) {
  test(`a caret that the person moves inside the same text while the formulas of an apply are typeset stays there, after ${label}`, async (t) => {
    const b = await sessionPage(browser);
    t.after(() => b.close());
    await showSlide(b, 'Show your steps');
    assert.equal(await b.evaluate(`(() => {
      const p = ${P1};
      p.focus();
      getSelection().collapse(p.firstChild, 6);
      return document.activeElement === p;
    })()`), true);
    await closeGate(b);
    await b.evaluate(`(() => {
      window.__result = null;
      ${E}.apply(${JSON.stringify(change(b.source))}).then((r) => (window.__result = r.reload));
      return true;
    })()`);
    await b.waitFor('window.__held > 0');
    await b.evaluate(`(() => {
      window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      getSelection().collapse(${P1}.firstChild, 3);
      return true;
    })()`);
    await openGate(b);
    await b.waitFor('window.__result !== null');
    assert.equal(await b.evaluate('window.__result'), false);
    assert.deepEqual(await b.evaluate(`(() => {
      const sel = getSelection();
      return { node: sel.focusNode === ${P1}.firstChild, offset: sel.focusOffset };
    })()`), { node: true, offset: 3 });
    assert.deepEqual(b.errors, []);
  });
}

const selectionIn = (expression) => `(() => {
  const p = ${expression};
  const sel = getSelection();
  if (!p || !sel.rangeCount || !p.contains(sel.anchorNode) || !p.contains(sel.focusNode)) return null;
  const at = (node, offset) => { const r = document.createRange(); r.selectNodeContents(p); r.setEnd(node, offset); return r.toString().length; };
  return { anchor: at(sel.anchorNode, sel.anchorOffset), focus: at(sel.focusNode, sel.focusOffset) };
})()`;
const selectComplete = (b, backward) => b.evaluate(`(() => {
  const p = ${P1};
  p.focus();
  const t = p.firstChild;
  const s = t.data.indexOf('complete'), e = s + 'complete'.length;
  if (${backward}) getSelection().setBaseAndExtent(t, e, t, s);
  else getSelection().setBaseAndExtent(t, s, t, e);
  return document.activeElement === p ? [s, e] : null;
})()`);

for (const backward of [false, true]) {
  test(`a ${backward ? 'backward' : 'forward'} selection keeps its characters and its direction through a tag put before it`, async (t) => {
    const b = await sessionPage(browser);
    t.after(() => b.close());
    await showSlide(b, 'Show your steps');
    const [s, e] = await selectComplete(b, backward);
    const text = once(b.source, 'Design the complete', '<b>Hi</b> Design the complete');
    assert.deepEqual(await applyOn(b, text), { reload: false, changed: ['p'] });
    const d = '<b>Hi</b> '.length - '<b></b>'.length;
    assert.deepEqual(await b.evaluate(selectionIn(P1)), backward ? { anchor: e + d, focus: s + d } : { anchor: s + d, focus: e + d });
    assert.equal(await b.evaluate(`getSelection().toString()`), 'complete');
    assert.equal(await b.evaluate(`${E}.render()`), text);
    assert.deepEqual(b.errors, []);
  });
}

test('a selection keeps both ends when another person moves its paragraph to the end of its slide', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  const [s, e] = await selectComplete(b, true);
  const notes = '  <aside class="notes">A new element is faded in';
  const text = once(once(b.source, LINE, ''), notes, LINE + notes);
  assert.equal((await applyOn(b, text)).reload, false);
  assert.equal(await b.evaluate(`${P1}.nextElementSibling?.matches('aside.notes')`), true, 'the paragraph is moved to the end of the slide');
  assert.deepEqual(await b.evaluate(selectionIn(P1)), { anchor: e, focus: s });
  assert.equal(await b.evaluate(`${E}.render()`), text);
  assert.deepEqual(b.errors, []);
});


test('a run between two code elements that becomes a space keeps the selection of the person and both code elements', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  const LI = `[...document.querySelectorAll('.reveal li')].find((li) => li.textContent.startsWith('Each step is'))`;
  const chosen = await b.evaluate(`(() => {
    const li = ${LI};
    li.focus();
    const r = document.createRange();
    r.setStart(li.lastChild, 2);
    r.setEnd(li.lastChild, 6);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    window.__codes = [...li.querySelectorAll('code')];
    return getSelection().toString();
  })()`);
  assert.equal(chosen, 'f ap');
  const text = once(b.source, '</code>, with a <code>data-fragment-index', '</code> <code>data-fragment-index');
  assert.equal((await applyOn(b, text)).reload, false);
  assert.equal(await b.evaluate(`${E}.render()`), text);
  assert.equal(await b.evaluate('getSelection().toString()'), 'f ap', 'the selection is kept');
  assert.deepEqual(await b.evaluate(`window.__codes.map((c) => c.isConnected && ${LI}.contains(c))`), [true, true], 'the code elements are kept');
  assert.deepEqual(b.errors, []);
});

const caretAfter = (b, count) => b.evaluate(`(() => {
  const p = ${P1};
  p.focus();
  getSelection().collapse(p.firstChild, ${count});
  return document.activeElement === p;
})()`);
const CHANGES = [
  ['on both sides of it', (text) => once(text, LINE, LINE.replace('Design', 'BDesign').replace('attention.', 'attention.C')), 'BDesignA the', 'C</p>'],
  ['at it, which leaves it before the letters of the other person', (text) => once(text, LINE, LINE.replace('Design', 'DesignX')), 'DesignAX the', 'attention.</p>'],
];
for (const [label, change, typed, end] of CHANGES) {
  test(`a caret stays at its characters through one apply that changes its text node ${label}`, async (t) => {
    const b = await sessionPage(browser);
    t.after(() => b.close());
    await showSlide(b, 'Show your steps');
    assert.ok(await caretAfter(b, 'Design'.length));
    const text = change(b.source);
    assert.deepEqual(await applyOn(b, text), { reload: false, changed: ['p'] });
    await type(b, 'A');
    const line = (await b.evaluate(`${E}.render()`)).split('\n').find((l) => l.includes('the complete slide first'));
    assert.ok(line.includes(typed) && line.endsWith(end), `the key of the person is at its caret in ${line}`);
    assert.deepEqual(b.errors, []);
  });
}

for (const hosted of [false, true]) {
  const where = hosted ? ' in a session of the app' : '';

  test(`the caret and the selection at a word that another person removes together with a change of another slide are left in its place${where}`, async (t) => {
    const b = await sessionPage(browser);
    t.after(() => b.close());
    await b.evaluate(`${E}.session.managed(${hosted})`);
    await showSlide(b, 'Show your steps');
    await b.evaluate(`((window.__p = ${P1}), true)`);
    const text = once(once(b.source, 'the complete slide first', 'the  slide first'), 'Thank you', 'Thanks');
    for (const from of ['Design the complete'.length, 'Design the '.length]) {
      assert.equal((await applyOn(b, b.source)).reload, false);
      await b.evaluate(`(window.__p.focus(), getSelection().setBaseAndExtent(window.__p.firstChild, ${from}, window.__p.firstChild, 'Design the complete'.length), true)`);
      assert.equal((await applyOn(b, text)).reload, false);
      assert.deepEqual(await b.evaluate(selectionIn('window.__p')), { anchor: 'Design the '.length, focus: 'Design the '.length });
    }
    assert.deepEqual(b.errors, []);
  });
}
