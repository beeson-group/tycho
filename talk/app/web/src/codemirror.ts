import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, StreamLanguage, bracketMatching, syntaxHighlighting } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';

const tex = () => import('@codemirror/legacy-modes/mode/stex').then((m) => StreamLanguage.define(m.stex));
const script = () => import('@codemirror/lang-javascript').then((m) => m.javascript());
const LANGUAGES: Record<string, () => Promise<Extension>> = {
  tex,
  sty: tex,
  cls: tex,
  bib: tex,
  py: () => import('@codemirror/lang-python').then((m) => m.python()),
  js: script,
  mjs: script,
  ts: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ typescript: true })),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  html: () => import('@codemirror/lang-html').then((m) => m.html()),
};

export const languageOf = (path: string): Promise<Extension> => LANGUAGES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()]?.() ?? Promise.resolve([]);

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text)', backgroundColor: 'var(--panel)', fontSize: '13px' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.5' },
  '.cm-content': { caretColor: 'var(--text)' },
  '.cm-cursor': { borderLeftColor: 'var(--text)' },
  '.cm-gutters': { backgroundColor: 'var(--panel)', color: 'var(--faint)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'var(--hover)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--hover)', color: 'var(--muted)' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--code-selection)' },
  '.cm-matchingBracket': { backgroundColor: 'var(--highlight)' },
});

const colors = HighlightStyle.define([
  { tag: [tags.keyword, tags.tagName, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: 'var(--code-keyword)' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--code-string)' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--code-number)' },
  { tag: [tags.comment, tags.meta], color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [tags.attributeName, tags.propertyName, tags.typeName, tags.className], color: 'var(--code-name)' },
  { tag: [tags.bracket, tags.punctuation, tags.operator], color: 'var(--muted)' },
]);

export type Code = { text(): string; destroy(): void };

export function mount(parent: HTMLElement, o: { text: string; language: Extension; readOnly: boolean; onChange(text: string): void }): Code {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: o.text,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        bracketMatching(),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        o.language,
        syntaxHighlighting(colors),
        theme,
        EditorView.lineWrapping,
        EditorState.readOnly.of(o.readOnly),
        EditorView.editable.of(!o.readOnly),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) o.onChange(u.state.doc.toString());
        }),
      ],
    }),
  });
  return {
    text: () => view.state.doc.toString(),
    destroy: () => view.destroy(),
  };
}
