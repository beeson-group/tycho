import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, StreamLanguage, bracketMatching, syntaxHighlighting } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { basics, type Colors } from '../../../src/codemirror.ts';
import { diff } from '../../../src/session/patch.ts';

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

const KIT = {
  commands: { defaultKeymap, history, historyKeymap, indentWithTab },
  language: { HighlightStyle, bracketMatching, syntaxHighlighting },
  view: { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers },
  highlight: { tags },
};
const COLORS: Colors = {
  text: 'var(--text)',
  background: 'var(--panel)',
  faint: 'var(--faint)',
  muted: 'var(--muted)',
  hover: 'var(--hover)',
  highlight: 'var(--highlight)',
  font: 'var(--mono)',
  keyword: 'var(--code-keyword)',
  string: 'var(--code-string)',
  number: 'var(--code-number)',
  name: 'var(--code-name)',
  selection: 'var(--code-selection)',
};
const sized = EditorView.theme({ '&': { height: '100%', fontSize: '13px' } });

export type Code = { text(): string; set(text: string): void; destroy(): void };

export function mount(parent: HTMLElement, o: { text: string; language: Extension; readOnly: boolean; onChange(text: string): void }): Code {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: o.text,
      extensions: [
        ...basics(KIT, COLORS, { lines: true, tab: true }),
        sized,
        o.language,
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
    set: (text) => view.dispatch({ changes: diff(view.state.doc.toString(), text).map((p) => ({ from: p.start, to: p.end, insert: p.text })) }),
    destroy: () => view.destroy(),
  };
}
