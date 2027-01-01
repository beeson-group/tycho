import assert from 'node:assert/strict';
import { test } from 'node:test';
import { menuTemplate } from '../../desktop/menu.ts';
import { TalkMenu } from '../../desktop/talk-menu.ts';

const RUN = { settings: () => {}, openFolder: () => {}, cloneRepository: () => {}, checkForUpdates: () => {} };
const entry = (id, more) => ({ id, label: id, enabled: true, checked: null, ...more });
const undo = { role: 'undo', accelerator: 'Command+Z' };
const BAR = [
  entry('File', { submenu: [entry('file.print', { label: 'Print…', accelerator: 'Command+P' }), { separator: true }, entry('file.save', { enabled: false })] }),
  entry('Edit', {
    submenu: [entry('edit.undo', { ...undo, byRole: false }), entry('element.delete', { accelerator: 'Backspace', registerAccelerator: false })],
  }),
  entry('Insert', { submenu: [entry('insert.theorem', { arg: 'lemma', label: 'Lemma' }), entry('insert.theorem', { arg: 'proof', label: 'Proof' })] }),
  entry('View', { submenu: [entry('view.notes', { checked: true })] }),
  entry('Help', { submenu: [entry('help.keys')] }),
];
const WINDOW = { name: 'the window' };
const SHORTCUT = { triggeredByAccelerator: true };

const electron = (template) => ({
  items: template.map(({ submenu, ...item }) => {
    const made = { enabled: true, checked: false, ...item, ...(submenu && { submenu: electron(submenu) }) };
    made.click = (window = WINDOW, event = {}) => {
      if (made.type === 'checkbox') made.checked = !made.checked;
      item.click(made, window, event);
    };
    return made;
  }),
});
function host() {
  const at = { calls: [], built: 0, focus: 'editor' };
  at.talk = new TalkMenu({
    build: (items) => (at.built++, electron(menuTemplate(RUN, items))),
    run: (args) => void at.calls.push(['run', ...args]),
    edit: (role, window) => void at.calls.push(['edit', role, window === WINDOW]),
    focus: (window) => (window === WINDOW ? at.focus : null),
  });
  at.take = (detail) => at.talk.take(JSON.stringify(detail));
  at.all = (items = at.talk.menu.items) => items.flatMap((item) => [item, ...at.all(item.submenu?.items ?? [])]);
  at.find = (label) => at.all().find((item) => item.label === label);
  return at;
}
const names = ({ items }) => items.map((item) => item.label ?? item.role ?? '-');

test('the menus of a talk and of the app are one menu bar, and the entries of the app keep their places', () => {
  const at = host();
  assert.equal(at.take({ bar: BAR }), true);
  const { menu } = at.talk;
  assert.deepEqual(names(menu), ['appMenu', 'File', 'Edit', 'Insert', 'View', 'windowMenu', 'Help']);
  assert.deepEqual(names(menu.items[1].submenu), ['Open Folder…', 'Clone Repository…', '-', 'Print…', '-', 'file.save', '-', 'close']);
  const home = electron(menuTemplate(RUN));
  assert.deepEqual(names(home), ['appMenu', 'File', 'editMenu', 'windowMenu']);
  assert.deepEqual(names(menu.items[0].submenu), names(home.items[0].submenu));
  assert.deepEqual([at.find('Print…').enabled, at.find('file.save').enabled, at.find('view.notes').checked], [true, false, true]);
  assert.deepEqual([at.find('Print…').accelerator, at.find('element.delete').accelerator], ['Command+P', undefined]);
});

test('a change of the state is made in the menu that is shown, and only a change of an entry builds it again', () => {
  const at = host();
  at.take({ bar: BAR });
  const [{ menu }, save, notes] = [at.talk, at.find('file.save'), at.find('view.notes')];
  assert.equal(at.take({ changes: [entry('file.save'), entry('view.notes', { checked: false, enabled: false }), entry('unknown')] }), false);
  assert.deepEqual([save.enabled, notes.enabled, notes.checked], [true, false, false]);
  assert.equal(at.take({ bar: BAR }), false);
  assert.deepEqual([at.talk.menu === menu, at.built, save.enabled, notes.checked], [true, 1, false, true]);
  const renamed = structuredClone(BAR);
  renamed[1].submenu[0].label = 'Undo Lock';
  assert.equal(at.take({ bar: renamed }), true);
  assert.deepEqual([at.built, at.find('Undo Lock').role, at.find('edit.undo')], [2, undefined, undefined]);
  at.talk.clear();
  assert.equal(at.talk.menu, null);
  assert.equal(at.take({ changes: [entry('file.save')] }), false);
  assert.equal(at.talk.menu, null);
});

test('an entry is run with its arguments, and its mark is only changed by the talk', () => {
  const at = host();
  at.take({ bar: BAR });
  at.find('Proof').click();
  at.find('view.notes').click();
  assert.deepEqual(at.calls, [
    ['run', 'insert.theorem', 'proof'],
    ['run', 'view.notes'],
  ]);
  assert.equal(at.find('view.notes').checked, true);
  assert.equal(at.find('Proof').checked, false);
});

test('a shortcut acts once: in the editor, or in the menu bar when the editor does not have the focus', () => {
  const at = host();
  at.take({ bar: BAR });
  for (const label of ['Print…', 'element.delete']) at.find(label).click(WINDOW, SHORTCUT);
  assert.deepEqual(at.calls, []);
  at.find('edit.undo').click(WINDOW, SHORTCUT);
  at.find('edit.undo').click();
  at.take({ changes: [entry('edit.undo', { enabled: false, byRole: true })] });
  assert.equal(at.find('edit.undo').enabled, true, 'macOS drops the shortcut of a disabled entry');
  at.find('edit.undo').click();
  at.take({ changes: [entry('edit.undo', { byRole: false })] });
  for (const label of ['edit.undo', 'Print…']) at.find(label).click(null, SHORTCUT);
  assert.deepEqual(at.calls.splice(0), [
    ['edit', 'undo', true],
    ['run', 'edit.undo'],
    ['edit', 'undo', true],
    ['edit', 'undo', false],
  ]);
  at.focus = 'page';
  for (const event of [SHORTCUT, {}]) for (const label of ['edit.undo', 'Print…']) at.find(label).click(WINDOW, event);
  assert.deepEqual(at.calls, [
    ['edit', 'undo', true],
    ['run', 'file.print'],
    ['edit', 'undo', true],
    ['run', 'file.print'],
  ]);
});

test('a talk cannot bring a field, a role, or a size that is not known', () => {
  const at = host();
  const shown = (more) => {
    assert.equal(at.take({ bar: [entry('Insert', { submenu: [entry('given', more)] })] }), true);
    return at.find(more.label ?? 'given');
  };
  for (const role of ['quit', 'toggleDevTools', 'reload', 'constructor', 7]) assert.equal(shown({ role, label: `As ${role}` }).role, undefined);
  for (const field of ['icon', 'type', 'visible', 'click', 'toolTip', 'sublabel']) assert.notEqual(shown({ [field]: 'radio', label: field })[field], 'radio');
  const { menu } = at.talk;
  const deep = (n) => entry(`depth ${n}`, { submenu: n ? [deep(n - 1)] : [] });
  const refused = [
    null,
    {},
    { bar: {} },
    { bar: [null] },
    { bar: [entry(7)] },
    { bar: [entry('a'.repeat(201))] },
    { bar: [entry('a', { arg: 'b'.repeat(201) })] },
    { bar: [entry('a', { label: 'b'.repeat(201) })] },
    { bar: [entry('a', { label: undefined })] },
    { bar: [entry('a', { accelerator: 7 })] },
    { bar: Array.from({ length: 1001 }, (_, i) => entry(`${i}`)) },
    { bar: [0, 1].map((m) => entry(`${m}`, { submenu: Array.from({ length: 600 }, (_, i) => entry(`${m} ${i}`)) })) },
    { bar: [deep(4)] },
    { changes: 'all' },
  ];
  for (const detail of refused) assert.equal(at.take(detail), false, JSON.stringify(detail).slice(0, 80));
  for (const text of [undefined, 7, '', '{', JSON.stringify({ bar: BAR }).padEnd(200_001)]) assert.equal(at.talk.take(text), false);
  assert.equal(at.talk.menu, menu);
});
