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
