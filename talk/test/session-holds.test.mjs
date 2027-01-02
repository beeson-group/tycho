import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caretAtEnd, frame, front } from './helpers/apply.mjs';
import { C, clean, converge, loads, ONLINE, show } from './helpers/client.mjs';
import { center, click, drag, press, typeKeys } from './helpers/editor.mjs';
import { NET } from './helpers/net.mjs';
import { BUBBLE, el, HOLDER, keep, leave, P, REFUSED, select, session, unbubble } from './helpers/presence.mjs';
import { until } from './helpers/session.mjs';

const ALPHA = el(1, 'li:nth-child(1)');
const BETA = el(1, 'li:nth-child(2)');
const SECOND = el(1, 'p');
const listOf = (page) => page.evaluate(`${el(1, 'ul')}.outerHTML`);
const ITEMS = (text) => text.match(/<ul>[\s\S]*?<\/ul>/)?.[0].replace(/\s+/g, ' ');
const LAST = (text) => `[...${el(1, 'h2')}.parentElement.querySelectorAll('*')].findLast((e) => e.textContent.startsWith(${JSON.stringify(text)}))`;

const caretOf = (page, name, expression) => page.evaluate(`${P}.resolved().some((r) => r.name === ${JSON.stringify(name)} && r.caret?.el === ${expression})`);

async function holding(ana, ben, expression, text) {
  await front(ana);
  await caretAtEnd(ana, expression);
  await typeKeys(ana, text);
  await until(() => ben.evaluate(`${HOLDER(expression)} === 'Ana' && ${expression}.textContent.endsWith(${JSON.stringify(text)})`), 'the text element that Ana types in, with her text, to be held on the page of Ben');
}

async function kept(ana, ben, expression, text) {
  await holding(ana, ben, expression, text);
  await keep(ben);
}

const MOD = process.platform === 'darwin' ? 4 : 2;
async function edit(page, letter, command) {
  const base = { key: letter, code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), modifiers: MOD };
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, commands: [command] });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

test('a text selection from an item into a locked item refuses Backspace, Delete, a typed letter, a cut, a paste, and a drop, which a text selection over two items that are not locked takes, and the holder keeps typing', { timeout: 240_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await session(t, ['Ana', 'Ben'], { edits: [['    <li>Beta</li>\n', '    <li>Beta</li>\n    <li>Gamma</li>\n    <li>Delta</li>\n']] });
  await show(ana, 'Two');
  await show(ben, 'Two');
  await kept(ana, ben, BETA, ' typed by Ana');
  const before = await listOf(ben);
  await ben.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  const drop = async (n) => {
    const at = await center(ben, `section.present li:nth-child(${n})`);
    const data = { items: [{ mimeType: 'text/plain', data: 'dropped' }], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await ben.send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data });
  };
  const cases = [
    ['Backspace', () => press(ben, 'Backspace')],
    ['Delete', () => press(ben, 'Delete')],
    ['a typed letter', () => typeKeys(ben, 'X')],
    ['a cut', () => edit(ben, 'x', 'cut')],
    ['a paste', async () => {
      assert.equal(await ben.evaluate(`navigator.clipboard.writeText('word').then(() => true)`), true);
      await edit(ben, 'v', 'paste');
    }],
    ['a drop', drop],
  ];
  for (const [what, act] of cases) {
    for (const n of [2, 4]) {
      await front(ben);
      await leave(ben);
      await frame(ben);
      await ben.evaluate(`(() => { const a = ${el(1, `li:nth-child(${n - 1})`)}; a.focus(); getSelection().collapse(a.firstChild, 2); })()`);
      await press(ben, 'Shift+ArrowDown');
      await frame(ben);
      assert.ok(await ben.evaluate(`${C}.app.commands.enabled('text.flow.delete')`), `a text selection over two items for ${what}`);
      await unbubble(ben);
      await act(n);
      await frame(ben);
      if (n === 2) {
        assert.equal(await listOf(ben), before, `${what} leaves both items as they were`);
        assert.equal(await ben.evaluate(BUBBLE), REFUSED, what);
        continue;
      }
      assert.notEqual(await listOf(ben), before, `${what} over two items that are not held is taken`);
      assert.equal(await ben.evaluate(BUBBLE), null, `${what} over two items that are not held`);
      assert.ok((await listOf(ben)).includes('<li contenteditable="true">Beta typed by Ana</li>'), `${what} over two items that are not held leaves the held item as it was`);
      for (let i = 0; i < 4 && (await listOf(ben)) !== before; i++) await ben.evaluate(`${C}.app.commands.run('edit.undo')`);
      assert.equal(await listOf(ben), before, `${what} over two items that are not held is undone`);
    }
  }
  assert.ok(await caretOf(ben, 'Ana', BETA), 'the caret of Ana stays in her item');
  await caretAtEnd(ana, BETA);
  await typeKeys(ana, ' more');
  const text = await converge(server, [ana, ben]);
  assert.equal(ITEMS(text), '<ul> <li>Alpha</li> <li>Beta typed by Ana more</li> <li>Gamma</li> <li>Delta</li> </ul>');
  clean(ana);
  clean(ben);
});

test('a locked paragraph refuses a paragraph style, a list style, and Enter, which a paragraph beside it takes, and the holder keeps typing', { timeout: 240_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await session(t, ['Ana', 'Ben'], { edits: [['    <li>Beta</li>\n  </ul>', '    <li>Beta</li>\n  </ul>\n  <p>Third</p>']] });
  await show(ana, 'Two');
  await show(ben, 'Two');
  await kept(ana, ben, SECOND, ' typed');
  const before = await ben.evaluate(`${SECOND}.outerHTML`);
  const slide = `${el(1, 'h2')}.parentElement.innerHTML`;
  const cases = [
    ['text.style.subheading', () => ben.evaluate(`${C}.app.commands.run('text.style.subheading')`)],
    ['text.list.ul', () => ben.evaluate(`${C}.app.commands.run('text.list.ul')`)],
    ['Enter', () => press(ben, 'Enter')],
  ];
  for (const [what, act] of cases) {
    await front(ben);
    await leave(ben);
    await frame(ben);
    await ben.evaluate(`(() => { const p = ${SECOND}; p.focus(); getSelection().collapse(p.firstChild, 3); })()`);
    await unbubble(ben);
    await act();
    await frame(ben);
    assert.equal(await ben.evaluate(`${SECOND}?.outerHTML`), before, `${what} leaves the paragraph as it was`);
    assert.equal(await ben.evaluate(BUBBLE), REFUSED, what);
    const all = await ben.evaluate(slide);
    await leave(ben);
    await frame(ben);
    await ben.evaluate(`(() => { const p = ${LAST('Third')}; p.focus(); getSelection().collapse(p.firstChild, 3); })()`);
    await unbubble(ben);
    await act();
    await frame(ben);
    assert.notEqual(await ben.evaluate(slide), all, `${what} in a paragraph that is not held is taken`);
    assert.equal(await ben.evaluate(BUBBLE), null, `${what} in a paragraph that is not held`);
    assert.equal(await ben.evaluate(`${SECOND}?.outerHTML`), before, `${what} in a paragraph that is not held leaves the held paragraph as it was`);
    for (let i = 0; i < 4 && (await ben.evaluate(slide)) !== all; i++) await ben.evaluate(`${C}.app.commands.run('edit.undo')`);
    assert.equal(await ben.evaluate(slide), all, `${what} in a paragraph that is not held is undone`);
  }
  assert.ok(await caretOf(ben, 'Ana', SECOND), 'the caret of Ana stays in her paragraph');
  await caretAtEnd(ana, SECOND);
  await typeKeys(ana, ' more');
  const text = await converge(server, [ana, ben]);
  assert.match(text, /<h2>Two<\/h2>\s*<p>Second slide typed more<\/p>\s*<ul>/);
  assert.match(text, /<\/ul>\s*<p>Third<\/p>/);
  clean(ana);
  clean(ben);
});

const STYLE = (expression) => `${expression}.getAttribute('style')`;

test('a drag of the move handle or a grip of a locked paragraph is refused, also by a touch on a phone, and the holder keeps typing', { timeout: 300_000 }, async (t) => {
  const { server, pages: [ana, ben, cy] } = await session(t, ['Ana', 'Ben', 'Cy'], { pages: [{}, {}, { width: 390, height: 844, mobile: true }] });
  for (const page of [ana, ben, cy]) await show(page, 'Two');
  await holding(ana, ben, SECOND, ' typed');
  for (const handle of ['.beeson-handle', '.beeson-grip[data-handle="e"]']) {
    await select(ben, SECOND);
    await frame(ben);
    await unbubble(ben);
    await drag(ben, handle, { dx: 60, dy: 50 });
    await frame(ben);
    assert.equal(await ben.evaluate(STYLE(SECOND)), null, `a drag of ${handle} leaves the paragraph in place`);
    assert.equal(await ben.evaluate(BUBBLE), REFUSED, handle);
  }
  await until(() => cy.evaluate(`${HOLDER(SECOND)} === 'Ana'`), 'the paragraph to be held on the phone of Cy');
  await select(cy, SECOND);
  await frame(cy);
  await unbubble(cy);
  await cy.evaluate(`(() => {
    const grip = document.querySelector('.beeson-grip[data-handle="e"]');
    const r = grip.getBoundingClientRect();
    const touch = (type, i) => grip.dispatchEvent(new PointerEvent(type, {
      pointerId: 2, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, composed: true,
      button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1,
      clientX: r.left + r.width / 2 + i * 8, clientY: r.top + r.height / 2 + i * 6,
    }));
    touch('pointerdown', 0);
    for (let i = 1; i <= 8; i++) touch('pointermove', i);
    touch('pointerup', 8);
    return true;
  })()`);
  await frame(cy);
  assert.equal(await cy.evaluate(STYLE(SECOND)), null, 'a touch drag of the grip leaves the paragraph as it was');
  assert.equal(await cy.evaluate(BUBBLE), REFUSED, 'a touch drag of the grip');
  assert.ok(await caretOf(ben, 'Ana', SECOND), 'the caret of Ana stays in her paragraph');
  await caretAtEnd(ana, SECOND);
  await typeKeys(ana, ' more');
  const text = await converge(server, [ana, ben, cy]);
  assert.match(text, /<p>Second slide typed more<\/p>/);
  clean(ana);
  clean(ben);
  clean(cy);
});


const TABLE = `  <p>First slide</p>
  <table>
    <tr><th>A1</th><th>B1</th></tr>
    <tr><td>A2</td><td>B2</td></tr>
    <tr><td>A3</td><td>B3</td></tr>
  </table>`;
const OTHER = `  <p>Second slide</p>
  <table>
    <tr><th>C1</th><th>D1</th></tr>
    <tr><td>C2</td><td>D2</td></tr>
    <tr><td>C3</td><td>D3</td></tr>
  </table>`;
const GESTURES = ['beeson-dragging', 'beeson-column-resizing', 'beeson-resizing', 'beeson-line-moving', 'beeson-line-refused'];

test('a drag of the grip of a column, of the edge of a table, of the table, or of the bar of a row, in a table whose cell is locked, is refused at its first move, the same drag in a table that is not locked is taken, and the holder keeps typing', { timeout: 360_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await session(t, ['Ana', 'Ben'], { edits: [['  <p>First slide</p>', TABLE], ['  <p>Second slide</p>', OTHER]] });
  await show(ana, 'One');
  await show(ben, 'One');
  const a2 = el(0, 'td');
  await kept(ana, ben, a2, ' typed');
  const rows = (n) => ben.evaluate(`[...${el(n, 'table')}.rows].map((r) => { const b = r.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; })`);
  const run = (id) => ben.evaluate(`${C}.app.commands.run(${JSON.stringify(id)})`);
  const cases = [
    ['the grip of a column', () => click(ben, 'section.present th:nth-child(2)'), () => ben.evaluate(`(() => { const r = document.querySelector('.beeson-table-bars .grip[data-grip="1"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 8 }; })()`), async () => ({ dx: 40 })],
    ['the edge of the table', async () => {
      await click(ben, 'section.present th:nth-child(2)');
      await press(ben, 'Escape');
    }, '.beeson-table-bars .beeson-grip[data-handle="e"]', async () => ({ dx: 40 })],
    ['the bar of a row', async () => {
      await click(ben, 'section.present tr:nth-child(3) td');
      await run('table.selectRow');
    }, () => ben.evaluate(`(() => { const r = document.querySelector('.beeson-table-bars .bar.rows > [data-index="2"]').getBoundingClientRect(); return { x: r.left + 1, y: r.top + r.height / 2 }; })()`), async (n, from) => ({ dy: (await rows(n))[1].top + 4 - from.y })],
    ['the table', async () => {
      await click(ben, 'section.present th:nth-child(2)');
      await press(ben, 'Escape');
    }, 'section.present tr:nth-child(3) td:nth-child(2)', async () => ({ dx: 40, dy: 20 })],
  ];
  for (const [what, put, grip, far] of cases) {
    for (const [n, heading] of [[0, 'One'], [1, 'Two']]) {
      const table = el(n, 'table');
      await show(ben, heading);
      await leave(ben);
      await ben.evaluate(`${C}.app.selection.clear()`);
      await put();
      await frame(ben);
      const before = await ben.evaluate(`${C}.app.doc.elementText(${table})`);
      await unbubble(ben);
      const from = typeof grip === 'string' ? await center(ben, grip) : await grip();
      const { dx = 0, dy = 0 } = await far(n, from);
      await drag(ben, from, { dx, dy, steps: 12, hold: true });
      if (n === 0) {
        assert.equal(await ben.evaluate(BUBBLE), REFUSED, `a drag of ${what} is refused before its release`);
        assert.deepEqual(await ben.evaluate(`${JSON.stringify(GESTURES)}.filter((c) => document.documentElement.classList.contains(c))`), [], `a refused drag of ${what} ends at its first move`);
        assert.ok(!(await ben.evaluate(`${table}.outerHTML`)).includes('style'), `a refused drag of ${what} does not change the table on the page`);
      }
      await unbubble(ben);
      await ben.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x + dx, y: from.y + dy, button: 'left', clickCount: 1 });
      await frame(ben);
      const after = await ben.evaluate(`${C}.app.doc.elementText(${table})`);
      if (n === 0) {
        assert.equal(after, before, `a refused drag of ${what} leaves the table as it was`);
        assert.ok(!(await ben.evaluate(`${table}.outerHTML`)).includes('style'), `a refused drag of ${what} leaves no style on the page`);
        assert.equal(await ben.evaluate(BUBBLE), null, `the release of a refused drag of ${what} is not refused again`);
        continue;
      }
      assert.notEqual(after, before, `a drag of ${what} in a table that is not held is taken`);
      assert.equal(await ben.evaluate(BUBBLE), null, `a drag of ${what} in a table that is not held`);
      await run('edit.undo');
      assert.equal(await ben.evaluate(`${C}.app.doc.elementText(${table})`), before, `a drag of ${what} in a table that is not held is undone`);
    }
  }
  assert.ok(await caretOf(ben, 'Ana', a2), 'the caret of Ana stays in her cell');
  await caretAtEnd(ana, a2);
  await typeKeys(ana, ' more');
  const text = await converge(server, [ana, ben]);
  assert.match(text, /<tr><th>A1<\/th><th>B1<\/th><\/tr>\s*<tr><td>A2 typed more<\/td><td>B2<\/td><\/tr>\s*<tr><td>A3<\/td><td>B3<\/td><\/tr>/);
  assert.ok(!text.match(/<table>[\s\S]*?<\/table>/)[0].includes('width'), 'the widths are not saved');
  clean(ana);
  clean(ben);
});


const FIGURE = '<figure id="first"><img src="brand/logo.png" alt="A"><figcaption class="caption">The first figure.</figcaption></figure>';
const THREE = `<section>
  <h2>Three</h2>
  <figure id="second"><img src="brand/logo.png" alt="B"><figcaption class="caption">The second figure.</figcaption></figure>
  <div class="foot">Another note</div>
</section>`;

test('Caption off, Delete of a footnote, and a layout of the slide are refused when they would take off a locked caption or footnote, and taken on a slide where nothing is locked', { timeout: 420_000 }, async (t) => {
  const edits = [
    ['  <p>First slide</p>', `  <p>First slide</p>\n  ${FIGURE}`],
    ['  <p>Second slide</p>', '  <p>Second slide</p>\n  <div class="foot">A note</div>'],
    ['  </ul>\n</section>\n', `  </ul>\n</section>\n\n${THREE}\n`],
  ];
  const { server, pages: [ana, ben] } = await session(t, ['Ana', 'Ben'], { edits });
  await show(ana, 'One');
  await show(ben, 'One');
  const caption = el(0, 'figcaption');
  const foot = el(1, '.foot');
  const slide = (n) => `${C}.app.doc.elementText(document.querySelectorAll('.reveal .slides > section')[${n}])`;
  const none = async () => {
    await front(ben);
    await leave(ben);
    await ben.evaluate(`${C}.app.selection.clear()`);
  };
  const run = async (id) => {
    await unbubble(ben);
    await ben.evaluate(`${C}.app.commands.run(${JSON.stringify(id)})`);
    await frame(ben);
  };
  const cases = [
    ['figure.caption with the picture selected', 'figure.caption', (n) => select(ben, el(n, 'img')), (n) => el(n, 'figcaption')],
    ['figure.caption with a caret in the caption', 'figure.caption', async (n) => {
      await none();
      await ben.evaluate(`(() => { const c = ${el(n, 'figcaption')}; c.focus(); getSelection().collapse(c.firstChild, 3); })()`);
      await frame(ben);
    }, (n) => el(n, 'figcaption')],
    ['slide.layout.title with nothing selected', 'slide.layout.title', none, null],
    ['element.delete with the footnote selected', 'element.delete', () => click(ben, '.reveal section.present .foot'), (n) => el(n, '.foot')],
  ];
  const holds = [[caption, 0, 'One'], [caption, 0, 'One'], [caption, 0, 'One'], [foot, 1, 'Two']];
  for (const [i, [what, id, put, off]] of cases.entries()) {
    const [held, n, heading] = holds[i];
    if (held !== holds[i - 1]?.[0]) {
      await show(ana, heading);
      await kept(ana, ben, held, ' typed');
    }
    await show(ben, heading);
    await put(n);
    const before = await ben.evaluate(slide(n));
    await run(id);
    assert.equal(await ben.evaluate(slide(n)), before, `${what} leaves the slide of the held element as it was`);
    assert.equal(await ben.evaluate(BUBBLE), REFUSED, what);
    await show(ben, 'Three');
    await put(2);
    const three = await ben.evaluate(slide(2));
    await run(id);
    assert.notEqual(await ben.evaluate(slide(2)), three, `${what} on a slide where nothing is held is taken`);
    assert.equal(await ben.evaluate(BUBBLE), null, `${what} on a slide where nothing is held`);
    if (off) assert.equal(await ben.evaluate(`${off(2)} === null`), true, `${what} on a slide where nothing is held takes off its element`);
    for (let k = 0; k < 4 && (await ben.evaluate(slide(2))) !== three; k++) await ben.evaluate(`${C}.app.commands.run('edit.undo')`);
    assert.equal(await ben.evaluate(slide(2)), three, `${what} on a slide where nothing is held is undone`);
  }
  assert.ok(await caretOf(ben, 'Ana', foot), 'the caret of Ana stays in the footnote');
  await caretAtEnd(ana, foot);
  await typeKeys(ana, ' more');
  const text = await converge(server, [ana, ben]);
  assert.match(text, /The first figure\. typed<\/figcaption><\/figure>/);
  assert.match(text, /<div class="foot">A note typed more<\/div>/);
  clean(ana);
  clean(ben);
});


async function reload(page) {
  const count = await loads(page);
  await page.evaluate('location.reload()').catch(() => {});
  await until(async () => (await loads(page).catch(() => 0)) > count, 'the page to load again');
  await page.waitFor('window.BeesonEditor && window.BeesonEditor.ready.then(() => true)');
  await page.waitFor(ONLINE);
  await front(page);
}

const PAUSED = `${P}.resolved().some((r) => r.name === 'Ana' && r.caret?.at === 'Second slide typed'.length && !r.typing)`;

test('a page that loads again, or rejoins after a restart, while a person who typed in the last 30 s pauses, sees the text element of their caret locked and refuses its delete', { timeout: 540_000 }, async (t) => {
  const { server, pages: [ana, ben] } = await session(t, ['Ana', 'Ben'], { pages: [{ script: NET }, {}] });
  const { port } = server.edit;
  await show(ana, 'Two');
  await show(ben, 'Two');
  await holding(ana, ben, SECOND, ' typed');
  await until(() => ben.evaluate(PAUSED), 'Ana to stop typing on the page of Ben');
  const refused = async (what) => {
    await until(() => caretOf(ben, 'Ana', SECOND), `the caret of Ana to be read on the page of Ben ${what}`);
    assert.equal(await ben.evaluate(HOLDER(SECOND)), 'Ana', `the paragraph is held on the page of Ben ${what}`);
    await select(ben, SECOND);
    await unbubble(ben);
    await ben.evaluate(`${C}.app.commands.run('element.delete')`);
    await frame(ben);
    assert.equal(await ben.evaluate(BUBBLE), REFUSED, `the delete is refused ${what}`);
    assert.ok(await ben.evaluate(`!!${SECOND}`), `the paragraph stays ${what}`);
  };
  await reload(ben);
  await refused('after it loads again');

  await front(ana);
  await caretAtEnd(ana, ALPHA);
  await until(() => caretOf(ben, 'Ana', ALPHA), 'the caret of Ana in the first item on the page of Ben');
  await caretAtEnd(ana, SECOND);
  await until(() => ben.evaluate(PAUSED), 'the caret of Ana back in the paragraph on the page of Ben');
  server.edit.child.kill('SIGKILL');
  await server.edit.exited;
  await ana.evaluate(`__net.rule('/.session/hello', 'hold')`);
  await until(() => ana.evaluate(`${C}.connection !== 'online'`), 'Ana offline');
  await until(() => ben.evaluate(`${C}.connection !== 'online'`), 'Ben offline');
  await server.start(['--port', String(port)]);
  await ben.evaluate(`${C}.tryNow(); true`);
  await ben.waitFor(ONLINE, 20_000);
  await until(() => ben.evaluate(`${C}.people.length === 1 && ${P}.resolved().length === 0`), 'Ben alone at the edit command');
  await ana.evaluate(`(__net.clear(), __net.release('/.session/hello'), ${C}.tryNow(), true)`);
  await ana.waitFor(ONLINE, 20_000);
  await refused('after the restart');

  await front(ana);
  await caretAtEnd(ana, SECOND);
  await typeKeys(ana, ' more');
  await until(() => server.read().includes('<p>Second slide typed more</p>'), 'the keys of Ana to reach index.html');
  const lost = [/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_SOCKET_NOT_CONNECTED/, /status of 404 .*\/\.session\/events\?/, /status of 400 .*\/\.session\/hello/];
  clean(ana, lost);
  clean(ben, lost);
});

