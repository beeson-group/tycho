import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { open as join, sessionUrl, talk } from './helpers/client.mjs';
import { click, editorPage, frames, press, render, state } from './helpers/editor.mjs';

const BARS = {
  File: [
    'Open…', 'Open Recent', '-',
    'Save', 'Save As…', 'Autosave', 'Revert to Saved', '-',
    'Logos…', '-',
    'Preamble…', 'Bibliography…', '-',
    ['Export To', 'PDF…', 'Editable HTML…', 'PowerPoint…'], '-',
    'Print…',
  ],
  Edit: [
    'Undo', 'Redo', '-',
    'Cut', 'Copy', 'Paste', 'Paste and Match Style', 'Delete', '-',
    'Duplicate', 'Select All', 'Deselect', 'Select Figure', 'Select Backdrop', '-',
    'Find…', 'Find Next', 'Find Previous', 'Replace…', '-',
    'Check Spelling While Typing',
    ['Substitutions', 'Smart Quotes', 'Smart Dashes', 'Smart Web and Email Links', 'Markdown Formatting', 'TeX Formulas'],
  ],
  Insert: [
    'Text Box',
    ['Theorem', 'Theorem', 'Lemma', 'Proposition', 'Corollary', 'Definition', 'Example', 'Remark', 'Proof'],
    'Formula', 'Table…', 'Inline Formula', 'Citation…', 'Stack',
    ['Media', 'Image…', 'Video…', 'Backdrop…', '-', 'Choose File…'],
    ['TikZ Figure', 'From Data…', 'From File…', 'Blank'],
    'QR Code', 'Code Box', 'Footnote',
    ['Shape', 'Rounded Rectangle', 'Rectangle', 'Ellipse', 'Triangle', 'Block Arrow', 'Double Block Arrow', 'Brace', 'Plus', 'Equals', '-', 'Line', 'Arrow', 'Curved Arrow', 'Elbow Arrow'],
  ],
  Slide: [
    'New Slide', 'New Section', 'Duplicate Slide', 'Delete Slide', 'Hide Slide', 'Set as Draft', '-',
    'Move Slide Up', 'Move Slide Down', '-',
    'Layout', 'Reset Slide', '-',
    'Make Stack', '-',
    'Steps One by One', 'All Steps with the Slide', '-',
    ['Transition', 'None', 'Fade', 'Magic Move', 'Push ←', 'Push ↑'],
    'Magic Move to Copy of Slide', 'Preview Transition',
  ],
  Format: [
    'Bold', 'Italic', 'Underline', 'Code', '-',
    'Increase Indent Level', 'Decrease Indent Level', '-',
    'Add Link…', 'Remove Link', 'Clear Formatting', '-',
    [
      'Table',
      'Add Row Above', 'Add Row Below', 'Add Column Before', 'Add Column After', '-',
      'Move Row Up', 'Move Row Down', 'Move Column Left', 'Move Column Right', '-',
      'Delete Row', 'Delete Column', '-',
      'Merge Cells', 'Unmerge Cells', '-',
      'Select Row', 'Select Column', '-',
      'Delete Table',
    ],
    ['Image', 'Replace Image…', 'Capture Poster', '-', 'Crop', 'Reset Mask'],
    ['Backdrop', 'Edit Window', 'Fit Window', 'Preview'],
    ['Surface', 'Use Current View', 'Reset View'],
    'Edit Source…',
  ],
  Arrange: [
    'Reset Position', 'Reset Size', '-',
    'Show on Every Tab', '-',
    ['Align', 'Align Left', 'Align Center', 'Align Right', '-', 'Align Top', 'Align Middle', 'Align Bottom', '-', 'Align to Slide', 'Align to Selection'], '-',
    ['Distribute', 'Distribute Horizontally', 'Distribute Vertically', 'Distribute Evenly'], '-',
    'Bring to Front', 'Bring Forward', 'Send Backward', 'Send to Back', '-',
    'Lock',
  ],
  View: [
    'Navigator', 'Slide Sorter', 'Format', 'Steps', 'Notes', '-',
    'Slide in Dark Mode', '-',
    ['Zoom', 'Fit Slide', 'Actual Size', '-', 'Zoom In', 'Zoom Out', '-', '25%', '33%', '50%', '67%', '75%', '100%', '125%', '150%', '200%', '300%', '400%'], '-',
    'Next Slide', 'Previous Slide', 'First Slide', 'Last Slide', 'Go to Slide…',
  ],
  Play: [
    'Present', 'Present from Start', 'Presenter View', '-',
    'Play Slide', 'Trace Backdrop', 'Play Steps', '-',
    'Rehearse Timings', 'Use Rehearsed Timings', 'Clear Timings',
  ],
  Help: ['Keyboard Shortcuts'],
};

const SESSION = {
  ...BARS,
  File: [
    'Save', 'Save As…', 'History', '-',
    'Logos…', '-',
    'Preamble…', 'Bibliography…', '-',
    'Share…', '-',
    ['Export To', 'PDF…', 'Editable HTML…', 'PowerPoint…', 'Talk Folder…', 'Single Web Page…'], '-',
    'Print…',
  ],
  Insert: [...BARS.Insert, '-', 'Comment'],
  View: [...BARS.View.toSpliced(BARS.View.indexOf('Notes') + 1, 0, 'Comments').toSpliced(0, 0, 'File Tree'), '-', 'Comment Badges'],
};

const LISTED = `(() => {
  const list = (items) => items.map((i) => (i.rule ? '-' : i.items ? [i.label, ...list(typeof i.items === 'function' ? i.items() : i.items)] : i.label ?? window.BeesonEditor.state(i.command).label));
  return Object.fromEntries(window.BeesonEditor.menuBar.read().map((m) => [m.label, list(window.BeesonEditorShell.menuItems(m.label))]));
})()`;

function same(bars, want) {
  for (const name of Object.keys(want)) assert.deepEqual(bars[name], want[name], name);
  assert.deepEqual(Object.keys(bars).sort(), Object.keys(want).sort());
}

const KEPT = {
  mac: { 'Next Pane': 'F6', 'Previous Pane': '⇧F6', Unlock: '⌥⌘L, ⌃⌥⌘L', Center: '⇧⌘|' },
  other: { 'Next Pane': 'F6', 'Previous Pane': 'Shift+F6', Unlock: 'Ctrl+Shift+L' },
};

describe('the entries of the menu bar', () => {
  let browser;
  before(async () => {
    browser = await launch();
  });
  after(() => browser?.close());

  for (const platform of ['mac', 'other']) {
    const open = (t) => editorPage(browser, { query: `edit&still&edit-platform=${platform}`, page: { width: 1440, height: 900 } }).then((page) => {
      t.after(() => page.close());
      return page;
    });

    test(`each menu lists the agreed entries and no others (${platform})`, async (t) => {
      const page = await open(t);
      same(await page.evaluate(LISTED), BARS);
    });

    test(`an entry that left the menu bar is in the shortcut window with its key (${platform})`, async (t) => {
      const page = await open(t);
      await page.evaluate(`window.BeesonEditor.exec('help.keys')`);
      const other = await page.evaluate(`Object.fromEntries([...document.querySelectorAll('dialog.beeson-edit-keys[open] section')].filter((s) => s.querySelector('h3').textContent === 'Other').flatMap((s) => [...s.querySelectorAll('.row')].map((r) => [r.querySelector('span').textContent, r.querySelector('kbd').textContent])))`);
      for (const [label, keys] of Object.entries(KEPT[platform])) assert.equal(other[label], keys, label);
    });
  }

  test('each menu of a session lists the agreed entries and no others', async (t) => {
    const server = await talk(t);
    const online = await launch({ offline: false });
    t.after(() => online.close());
    same(await (await join(online, sessionUrl(server.edit))).evaluate(LISTED), SESSION);
  });

  test('Lock has a check on a locked object, and its key locks and unlocks', async (t) => {
    const page = await editorPage(browser, { deck: 'test/pages/editor-184-frames.html', query: 'edit&still&edit-platform=mac', page: { width: 1440, height: 900 } });
    t.after(() => page.close());
    const lock = async () => {
      const { label, enabled, checked } = await state(page, 'arrange.toggleLock');
      return { label, enabled, checked };
    };
    const undone = async () => (await state(page, 'edit.undo')).label;
    assert.deepEqual(await lock(), { label: 'Lock', enabled: false, checked: false });
    await click(page, '.reveal section.present p.plain');
    await frames(page);
    assert.deepEqual(await lock(), { label: 'Lock', enabled: true, checked: false });
    await press(page, 'Mod+L');
    await frames(page);
    assert.deepEqual(await lock(), { label: 'Lock', enabled: true, checked: true });
    assert.equal(await undone(), 'Undo Lock');
    await press(page, 'Mod+L');
    await frames(page);
    assert.deepEqual(await lock(), { label: 'Lock', enabled: true, checked: false });
    assert.equal(await undone(), 'Undo Unlock');
    assert.equal(await render(page), page.source);
    assert.deepEqual(page.errors, []);
  });
});
