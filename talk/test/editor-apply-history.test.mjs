import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { typeKeys } from './helpers/editor.mjs';
import { E, applied, applyOn, caretAtEnd, sessionPage, showSlide } from './helpers/apply.mjs';
import { freshDeck } from './helpers/fresh.mjs';

let browser;
before(async () => {
  browser = await launch();
});
after(() => browser?.close());

const P1 = `[...document.querySelectorAll('.reveal p')].find((p) => p.textContent.includes('the complete slide'))`;
const P2 = `[...document.querySelectorAll('.reveal p')].find((p) => p.textContent.includes('the code into its box'))`;
const once = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `${from} is once in the text`);
  return text.replace(from, to);
};
const H2 = `[...document.querySelectorAll('.reveal h2')].find((h) => h.textContent.startsWith('Show your steps'))`;
const status = (page) => page.evaluate(`${E}.status()`);
const sessionText = (page) => page.evaluate(`${E}.session.text()`);
const render = (page) => page.evaluate(`${E}.render()`);
const beforeCaret = (page) => page.evaluate(`(() => {
  const p = ${P1};
  const sel = getSelection();
  if (!sel.rangeCount || !sel.isCollapsed || !p.contains(sel.focusNode) || document.activeElement !== p) return null;
  const r = document.createRange();
  r.setStart(p, 0);
  r.setEnd(sel.focusNode, sel.focusOffset);
  return r.toString();
})()`);

test('an entry of typing is kept when an apply changes its text element or another, and its undo keeps the change of the apply', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  await caretAtEnd(b, P1);
  await typeKeys(b, ' One.');
  await b.waitFor(`${E}.status().undo`);
  let text = once(await sessionText(b), 'Copy-paste the code', 'Paste the code');
  assert.equal((await applyOn(b, text)).reload, false);
  assert.equal((await status(b)).undo, true, 'the typing in another paragraph is kept');
  text = once(text, 'Design the complete', 'Plan the complete');
  assert.equal((await applyOn(b, text)).reload, false);
  assert.equal((await status(b)).undo, true, 'the typing in the paragraph of the apply is kept');
  await b.evaluate(`${E}.undo()`);
  text = once(text, 'viewer\'s attention. One.</p>', 'viewer\'s attention.</p>');
  assert.equal(await render(b), text, 'the undo takes the typing and keeps the change of the apply');
  await caretAtEnd(b, P1);
  await typeKeys(b, ' Two.');
  await b.waitFor(`${E}.status().undo`);
  await b.evaluate(`${E}.undo()`);
  assert.equal(await b.evaluate(`${E}.render()`), text);
  const kept = await sessionText(b);
  await b.evaluate(`${E}.doc.remove(${P2})`);
  await b.waitFor(`${E}.status().undo`);
  text = once(await sessionText(b), 'Thank you', 'Thanks');
  assert.equal((await applyOn(b, text)).reload, false);
  assert.equal((await status(b)).undo, true, 'the removal of an element on another slide is kept');
  await b.evaluate(`${E}.undo()`);
  assert.equal(await b.evaluate(`!!${P2}`), true, 'the undo puts the paragraph back');
  assert.equal(await b.evaluate(`${E}.render()`), once(kept, 'Thank you', 'Thanks'));
  await caretAtEnd(b, P1);
  await typeKeys(b, ' Three.');
  await b.waitFor(`${E}.status().undo`);
  text = await sessionText(b);
  const start = text.lastIndexOf('\n', text.indexOf('<p>Plan the complete')) + 1;
  text = text.slice(0, start) + text.slice(text.indexOf('\n', start) + 1);
  assert.equal((await applyOn(b, text)).reload, false);
  await applied(b, text, 'the paragraph taken');
  assert.deepEqual(b.errors, []);
});

const AFTER_DESIGN = `(() => { const p = ${P1}; p.focus(); getSelection().collapse(p.firstChild, 'Design the'.length); return true; })()`;

test('the keys of one entry typed between applies on both sides of them are undone in one step, which keeps every change of the applies', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  await b.evaluate(AFTER_DESIGN);
  await typeKeys(b, ' whole');
  await b.waitFor(`${E}.status().undo`);
  const typed = (await sessionText(b)).replace('Design the whole', 'Now design the whole');
  assert.equal(await b.evaluate(`${E}.apply(${JSON.stringify(typed)}).then((r) => (document.execCommand('insertText', false, ' new'), r.reload))`), false);
  const more = (await sessionText(b)).replace('slide first,', 'slide at first,');
  assert.equal(await b.evaluate(`${E}.apply(${JSON.stringify(more)}).then((r) => (document.execCommand('insertText', false, ' big'), r.reload))`), false);
  const text = await sessionText(b);
  assert.ok(text.includes('<p>Now design the whole new big complete slide at first,'), 'the keys and the applies');
  await b.evaluate(`${E}.undo()`);
  assert.equal(await render(b), once(text, 'the whole new big complete', 'the complete'), 'one undo takes every key');
  assert.equal((await status(b)).undo, false, 'the keys are one entry');
  await b.evaluate(`${E}.redo()`);
  assert.equal(await render(b), text);
  assert.deepEqual(b.errors, []);
});

test('an undo of an entry of typing whose letters another person took away is refused and changes nothing, and the next undo takes the entry before it', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  await caretAtEnd(b, H2);
  await typeKeys(b, '!');
  await b.waitFor(`${E}.status().undo`);
  await caretAtEnd(b, P1);
  await typeKeys(b, ' One.');
  await b.waitFor(`${E}.render().includes('attention. One.')`);
  const text = once(await sessionText(b), 'viewer\'s attention. One.</p>', 'viewer\'s</p>');
  assert.equal((await applyOn(b, text)).reload, false);
  await b.evaluate(`${E}.undo()`);
  assert.equal(await render(b), text, 'the refused undo changes nothing');
  await b.evaluate(`${E}.undo()`);
  assert.equal(await render(b), once(text, 'one at a time!</h2>', 'one at a time</h2>'), 'the deletion is kept and the heading undone');
  const s = await status(b);
  assert.equal(s.undo, false);
  assert.equal(s.redo, true);
  await b.evaluate(`${E}.redo()`);
  assert.equal(await render(b), text);
  assert.equal((await status(b)).redo, false, 'the skipped entry is not redone');
  assert.deepEqual(b.errors, []);
});

test('an entry of the document model that set the content of a text element is dropped when another person writes into it', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  await b.evaluate(`(${E}.doc.setContent(${P1}, 'Set the complete slide.'), true)`);
  await b.waitFor(`${E}.status().undo && !${E}.doc.busy`);
  const text = once(await sessionText(b), 'Set the complete slide.', 'Set the complete slide now.');
  assert.equal((await applyOn(b, text)).reload, false);
  await applied(b, text, 'the entry dropped');
  assert.deepEqual(b.errors, []);
});

test('the undo and the redo of typing by one person give the text before and after it in a text element with a formula and in one with a link', async (t) => {
  const deck = once(readFileSync('test-deck.html', 'utf8'), '<p>Design the complete slide first,', '<p>Design the <a href="https://example.org/steps">complete slide</a> first,');
  const b = await sessionPage(browser, { deck: freshDeck(t, deck), text: deck });
  t.after(() => b.close());
  const FORMULA = `[...document.querySelectorAll('.reveal p')].find((p) => p.textContent.includes('is the effective potential.'))`;
  for (const [label, heading, host] of [['a formula', 'Equations are first class', FORMULA], ['a link', 'Show your steps', P1]]) {
    await showSlide(b, heading);
    assert.equal(await b.evaluate(`!!${host}.querySelector('${label === 'a link' ? 'a' : 'mjx-container'}')`), true, `the text element has ${label}`);
    await caretAtEnd(b, host);
    const before = await render(b);
    await typeKeys(b, ' Typed');
    await b.waitFor(`${E}.render().includes(' Typed</p>')`);
    const typed = await render(b);
    await b.evaluate(`${E}.undo()`);
    assert.equal(await render(b), before, `${label}: the undo`);
    await b.evaluate(`${E}.redo()`);
    assert.equal(await render(b), typed, `${label}: the redo`);
    await b.evaluate(`${E}.undo()`);
  }
  assert.deepEqual(b.errors, []);
});

test('a selection and the caret stay at their characters when one apply changes a formatted paragraph before and after them', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  let text = once(b.source, 'the complete slide first', 'the <em>complete</em> slide first');
  assert.deepEqual(await applyOn(b, text), { reload: false, changed: ['p'] });
  await applied(b, text, 'the tag');
  await b.evaluate(`(() => {
    const p = ${P1};
    p.focus();
    getSelection().setBaseAndExtent(p.lastChild, ' '.length, p.lastChild, ' sli'.length);
    return true;
  })()`);
  const selected = () => b.evaluate(`(() => {
    const sel = getSelection();
    if (!sel.rangeCount || !${P1}.contains(sel.focusNode)) return null;
    const r = document.createRange();
    r.setStart(${P1}, 0);
    r.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
    return [r.toString(), sel.toString()];
  })()`);
  assert.deepEqual(await selected(), ['Design the complete ', 'sli']);
  text = once(once(text, '<p>Design the', '<p>BDesign the'), "viewer's attention.</p>", "viewer's attention.C</p>");
  assert.deepEqual(await applyOn(b, text), { reload: false, changed: ['p'] });
  await applied(b, text, 'a change on both sides of a selection');
  assert.deepEqual(await selected(), ['BDesign the complete ', 'sli']);
  await b.evaluate(`(getSelection().collapseToEnd(), true)`);
  assert.equal(await beforeCaret(b), 'BDesign the complete sli');
  text = once(once(text, '<p>BDesign the', '<p>BBDesign the'), "viewer's attention.C</p>", "viewer's attention.CC</p>");
  assert.deepEqual(await applyOn(b, text), { reload: false, changed: ['p'] });
  assert.equal(await beforeCaret(b), 'BBDesign the complete sli');
  await b.evaluate(`((window.__p = ${P1}), true)`);
  await typeKeys(b, 'A');
  assert.equal(await b.evaluate(`window.__p.textContent`), "BBDesign the complete sliAde first, then break it up into steps. Direct the viewer's attention.CC");
  assert.deepEqual(b.errors, []);
});

for (const hosted of [false, true]) {
  test(`changes of another person on several slides at once keep the typing, the selection, and the history of the person${hosted ? ' in a session of the app' : ''}`, async (t) => {
    const b = await sessionPage(browser);
    t.after(() => b.close());
    await b.evaluate(`${E}.session.managed(${hosted})`);
    await showSlide(b, 'Show your steps');
    await caretAtEnd(b, H2);
    await typeKeys(b, ' now');
    await b.waitFor('window.__changes > 0');
    await b.evaluate(`((window.__p = ${P1}).focus(), getSelection().setBaseAndExtent(window.__p.firstChild, 'Design the complete'.length, window.__p.firstChild, 'Design the '.length), true)`);
    const change = (text) => [['<p>Design the', '<p>First design the'], ['into steps. Direct', 'into small steps. Direct'], ['Copy-paste the code', 'Paste the code'], ['>Code boxes', '>The code boxes'], ['Thank you', 'Thanks']].reduce((s, [from, to]) => once(s, from, to), text);
    const typed = await sessionText(b);
    assert.equal((await applyOn(b, change(typed))).reload, false);
    assert.equal(await render(b), change(typed));
    const selected = `(() => { const s = getSelection(); return [document.activeElement === window.__p, window.__p === ${P1}, s.toString(), s.anchorOffset - s.focusOffset]; })()`;
    assert.deepEqual(await b.evaluate(selected), [true, true, 'complete', 8]);
    await b.evaluate(`${E}.undo()`);
    assert.equal(await render(b), change(b.source), 'the undo takes the typing alone');
    assert.equal((await status(b)).undo, false);
    await b.evaluate(`${E}.redo()`);
    assert.equal(await render(b), change(typed), 'the redo puts the typing back');
    assert.deepEqual(b.errors, []);
  });
}

test('an unsaved edit of the person is kept through an apply of a change elsewhere, with its entry and its caret', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  await b.evaluate(`window.__p = ${P1}`);
  await caretAtEnd(b, P1);
  await typeKeys(b, ' Unsaved.');
  await b.waitFor('window.__changes > 0');
  const typed = await sessionText(b);
  assert.ok(typed.includes('viewer\'s attention. Unsaved.'));
  const text = once(typed, 'Copy-paste the code', 'Paste the code');
  assert.equal((await applyOn(b, text)).reload, false);
  assert.equal(await b.evaluate(`${E}.render()`), text);
  assert.equal(await b.evaluate(`${P1} === window.__p`), true, 'the paragraph with the edit is the same node');
  assert.equal(await beforeCaret(b), 'Design the complete slide first, then break it up into steps. Direct the viewer\'s attention. Unsaved.');
  const s = await status(b);
  assert.deepEqual(s.problems, []);
  assert.equal(s.undo, true, 'the typing is kept in the history');
  await b.evaluate(`${E}.undo()`);
  assert.equal(await b.evaluate(`${E}.render()`), once(b.source, 'Copy-paste the code', 'Paste the code'));
  assert.deepEqual(b.errors, []);
});

test('an edit made while an apply waits for its turn is merged into the text of the apply', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  await caretAtEnd(b, P1);
  const text = once(b.source, 'Copy-paste the code', 'Paste the code');
  const result = await b.evaluate(`(() => {
    const done = ${E}.apply(${JSON.stringify(text)});
    document.execCommand('insertText', false, ' Typed.');
    return done.then((r) => ({ reload: r.reload }));
  })()`);
  assert.equal(result.reload, false);
  const want = once(text, 'viewer\'s attention.</p>', 'viewer\'s attention. Typed.</p>');
  assert.equal(await b.evaluate(`${E}.render()`), want);
  assert.equal(await sessionText(b), want);
  assert.deepEqual((await status(b)).problems, []);
  assert.deepEqual(b.errors, []);
});

test('an apply into a text with an open composition resolves at once and leaves the text until its end, and an apply into another text is applied at once', async (t) => {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  await showSlide(b, 'Show your steps');
  await caretAtEnd(b, P1);
  await b.evaluate(`${P1}.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))`);
  const into = once(b.source, 'Design the complete', 'Plan the complete');
  assert.equal((await applyOn(b, into)).reload, false);
  assert.equal(await b.evaluate(`${E}.render()`), b.source, 'the composing text is left as it is');
  assert.equal(await b.evaluate(`${E}.session.text()`), into, 'the text read holds the change');
  await b.evaluate(`${P1}.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }))`);
  await applied(b, into, 'after the composition');
  await caretAtEnd(b, P1);
  await b.evaluate(`${P1}.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))`);
  const elsewhere = once(into, 'Copy-paste the code', 'Paste the code');
  assert.equal((await applyOn(b, elsewhere)).reload, false);
  await applied(b, elsewhere, 'during a composition in another text');
  await b.evaluate(`${P1}.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }))`);
  assert.deepEqual(b.errors, []);
});

const sectionsOf = (text) => [...text.matchAll(/^<section[\s\S]*?^<\/section>/gm)].map((m) => m[0]);
const farMove = (text) => {
  const closing = sectionsOf(text).find((s) => s.startsWith('<section class="closing">'));
  const first = sectionsOf(text).find((s) => s.startsWith('<section class="section">'));
  assert.ok(closing && first, 'the closing slide and a section slide are in the text');
  return text.replace(`${closing}\n`, '').replace(first, `${closing}\n${first}`);
};
const SLIDE = (heading) => `[...document.querySelectorAll('.reveal .slides > section')].find((s) => s.querySelector('h1, h2')?.textContent.startsWith(${JSON.stringify(heading)}))`;

const KINDS = {
  delete: async (b) => b.evaluate(`${E}.doc.remove(${P2})`),
  insert: async (b) => b.evaluate(`${E}.doc.insert('<p>An inserted paragraph.</p>', ${P2}.parentElement, ${P2}.nextElementSibling).then(() => true)`),
  'new slide': async (b) => {
    await showSlide(b, 'Code boxes');
    await b.evaluate(`${E}.exec('slide.new')`);
  },
  style: async (b) => {
    await showSlide(b, 'Code boxes');
    await caretAtEnd(b, P2);
    await b.evaluate(`${E}.exec('text.style.subheading')`);
  },
  move: async (b) => b.evaluate(`(() => { const s = ${SLIDE('Embedding videos')}; return ${E}.doc.move(s, s.parentElement, ${SLIDE('Code boxes')}).then(() => true); })()`),
};

async function entry(t, kind) {
  const b = await sessionPage(browser);
  t.after(() => b.close());
  const before = await sessionText(b);
  await KINDS[kind](b);
  await b.waitFor(`${E}.status().undo && !${E}.doc.busy`);
  const made = await sessionText(b);
  assert.notEqual(made, before, `${kind}: the entry changed the text`);
  return { b, before, made };
}

test('the entry of New Slide is kept through a move of a slide far away, while its slide is in the deck', async (t) => {
  const { b, before, made } = await entry(t, 'new slide');
  let text = farMove(made);
  assert.equal((await applyOn(b, text)).reload, false);
  assert.equal((await status(b)).undo, true, 'the entry is kept');
  const added = sectionsOf(text).find((s) => !sectionsOf(before).includes(s));
  assert.ok(added, 'the new slide is in the text');
  text = text.replace(`${added}\n`, '');
  assert.equal((await applyOn(b, text)).reload, false);
  assert.equal((await status(b)).undo, false, 'the entry is dropped with its slide');
  assert.deepEqual(b.errors, []);
});

