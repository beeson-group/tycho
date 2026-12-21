import type * as Commands from '@codemirror/commands';
import type * as Language from '@codemirror/language';
import type * as State from '@codemirror/state';
import type * as View from '@codemirror/view';
import type * as Highlight from '@lezer/highlight';

export type Kit = {
  commands: Pick<typeof Commands, 'defaultKeymap' | 'history' | 'historyKeymap' | 'indentWithTab'>;
  language: Pick<typeof Language, 'HighlightStyle' | 'bracketMatching' | 'syntaxHighlighting'>;
  view: Pick<typeof View, 'EditorView' | 'drawSelection' | 'highlightActiveLine' | 'highlightActiveLineGutter' | 'keymap' | 'lineNumbers'>;
  highlight: Pick<typeof Highlight, 'tags'>;
};

export type Colors = Record<
  'text' | 'background' | 'faint' | 'muted' | 'hover' | 'highlight' | 'font' | 'keyword' | 'string' | 'number' | 'name' | 'selection',
  string
>;

export function basics(kit: Kit, c: Colors, o: { lines: boolean; tab: boolean }): State.Extension[] {
  const { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } = kit.view;
  const { defaultKeymap, history, historyKeymap, indentWithTab } = kit.commands;
  const { HighlightStyle, bracketMatching, syntaxHighlighting } = kit.language;
  const { tags } = kit.highlight;
  const keys = [...defaultKeymap.filter((k) => k.key !== 'Mod-Enter'), ...historyKeymap, ...(o.tab ? [indentWithTab] : [])];
  const theme = EditorView.theme({
    '&': { color: c.text, backgroundColor: c.background },
    '.cm-scroller': { fontFamily: c.font, lineHeight: '1.5' },
    '.cm-content': { caretColor: c.text },
    '.cm-cursor': { borderLeftColor: c.text },
    '.cm-gutters': { backgroundColor: c.background, color: c.faint, border: 'none' },
    '.cm-activeLine': { backgroundColor: c.hover },
    '.cm-activeLineGutter': { backgroundColor: c.hover, color: c.muted },
    '&.cm-focused': { outline: 'none' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: c.selection },
    '.cm-matchingBracket': { backgroundColor: c.highlight },
    '.cm-placeholder': { color: c.faint },
    '@media (pointer: coarse)': { '.cm-content': { fontSize: '16px' } },
  });
  const colors = HighlightStyle.define([
    { tag: [tags.keyword, tags.tagName, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: c.keyword },
    { tag: [tags.string, tags.special(tags.string), tags.regexp], color: c.string },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: c.number },
    { tag: [tags.comment, tags.meta], color: c.muted, fontStyle: 'italic' },
    { tag: [tags.attributeName, tags.propertyName, tags.typeName, tags.className], color: c.name },
    { tag: [tags.bracket, tags.punctuation, tags.operator], color: c.muted },
  ]);
  return [
    ...(o.lines ? [lineNumbers(), highlightActiveLineGutter(), highlightActiveLine()] : []),
    drawSelection(),
    history(),
    bracketMatching(),
    keymap.of(keys),
    syntaxHighlighting(colors),
    theme,
    EditorView.lineWrapping,
  ];
}
