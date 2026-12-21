import type * as Language from '@codemirror/language';
import type * as State from '@codemirror/state';
import type * as View from '@codemirror/view';
import { basics, type Colors, type Kit } from '../../codemirror.ts';
import { own } from '../../session/client/trusted.ts';
import { script } from './script.ts';

type CodeMirror = Kit & { language: typeof Language; state: typeof State; view: typeof View; stex: Language.StreamParser<unknown> };

declare global {
  interface Window {
    CodeMirror6?: CodeMirror;
  }
}

const COLORS: Colors = {
  text: 'var(--ed-text)',
  background: 'var(--ed-control)',
  faint: 'var(--ed-faint)',
  muted: 'var(--ed-muted)',
  hover: 'var(--ed-hover)',
  highlight: 'var(--ed-highlight)',
  font: 'ui-monospace, Menlo, Consolas, monospace',
  keyword: 'var(--ed-focus)',
  string: 'var(--ed-guide)',
  number: 'var(--ed-guide)',
  name: 'var(--ed-text)',
  selection: 'color-mix(in srgb, var(--ed-select) 30%, transparent)',
};

const ARIA = ['aria-label', 'aria-autocomplete', 'aria-controls', 'aria-expanded', 'aria-activedescendant'];
const OWN = ['value', 'disabled', 'focus', 'blur', 'select', 'setSelectionRange', 'setRangeText'];
const TEXTAREA = HTMLTextAreaElement.prototype;
const VALUE = Object.getOwnPropertyDescriptor(TEXTAREA, 'value')!;
const DISABLED = Object.getOwnPropertyDescriptor(TEXTAREA, 'disabled')!;

type Code = { view: View.EditorView; mark(lines: number[]): void; unmount(): void };

let loading: Promise<CodeMirror> | null = null;
const load = () =>
  (loading ??= script('vendor/codemirror/codemirror.js')
    .then(() => window.CodeMirror6 ?? Promise.reject(new Error('theme/vendor/codemirror/codemirror.js did not start')))
    .catch((e) => {
      loading = null;
      throw e;
    }));

const codes = new Map<HTMLTextAreaElement, Code>();
const asked = new WeakSet<HTMLTextAreaElement>();
const marks = new WeakMap<HTMLTextAreaElement, number[]>();

export const editing = (field: HTMLTextAreaElement): boolean => document.activeElement === field || !!codes.get(field)?.view.hasFocus;

export const holds = (field: HTMLTextAreaElement, target: EventTarget | null): boolean =>
  target === field || (target instanceof Node && !!codes.get(field)?.view.dom.contains(target));

export function caretOf(field: HTMLTextAreaElement): { x: number; y: number } | null {
  const view = codes.get(field)?.view;
  const at = view?.coordsAtPos(view.state.selection.main.head);
  return at ? { x: at.left, y: at.bottom } : null;
}

export function markLines(field: HTMLTextAreaElement, lines: number[]): void {
  marks.set(field, lines);
  codes.get(field)?.mark(lines);
}

export function code(field: HTMLTextAreaElement, o: { lines: boolean }): void {
  for (const c of codes.values()) if (!c.view.dom.isConnected) c.unmount();
  if (asked.has(field)) return;
  asked.add(field);
  void load().then(
    (cm) => {
      if (field.parentNode && !codes.has(field)) codes.set(field, mount(cm, field, o));
    },
    () => asked.delete(field),
  );
}

const keyOf = (ev: KeyboardEvent): KeyboardEventInit => ({
  key: ev.key,
  code: ev.code,
  location: ev.location,
  repeat: ev.repeat,
  isComposing: ev.isComposing,
  altKey: ev.altKey,
  ctrlKey: ev.ctrlKey,
  metaKey: ev.metaKey,
  shiftKey: ev.shiftKey,
});

function mount(cm: CodeMirror, field: HTMLTextAreaElement, o: { lines: boolean }): Code {
  const { Decoration, EditorView, GutterMarker, keymap, lineNumberMarkers, placeholder } = cm.view;
  const { Compartment, EditorState, Prec, RangeSet, StateEffect, StateField } = cm.state;
  const read = (): string => VALUE.get!.call(field);
  const write = (v: string) => VALUE.set!.call(field, v);
  const disabled = (): boolean => DISABLED.get!.call(field);
  let quiet = false;

  const setMarks = StateEffect.define<number[]>();
  const marked = StateField.define<number[]>({
    create: () => marks.get(field) ?? [],
    update: (v, tr) => tr.effects.reduce((m, e) => (e.is(setMarks) ? e.value : m), v),
  });
  const starts = (s: State.EditorState) =>
    [...new Set(s.field(marked))]
      .filter((n) => n >= 1 && n <= s.doc.lines)
      .sort((a, b) => a - b)
      .map((n) => s.doc.line(n).from);
  const error = new (class extends GutterMarker {
    elementClass = 'error';
  })();
  const line = Decoration.line({ class: 'cm-error' });
  const editable = new Compartment();
  const editableOf = (off: boolean) => [EditorView.editable.of(!off), EditorState.readOnly.of(off)];

  const forward = (ev: KeyboardEvent): boolean => {
    const copy = own(new KeyboardEvent(ev.type, { ...keyOf(ev), cancelable: true }));
    let stopped = false;
    for (const name of ['stopPropagation', 'stopImmediatePropagation'] as const) {
      const stop = copy[name].bind(copy);
      copy[name] = () => {
        stopped = true;
        stop();
      };
    }
    field.dispatchEvent(copy);
    if (stopped) ev.stopPropagation();
    if (!copy.defaultPrevented) return false;
    ev.preventDefault();
    return true;
  };

  const extensions = [
    ...basics(cm, COLORS, { lines: o.lines, tab: false }),
    cm.language.StreamLanguage.define(cm.stex),
    field.placeholder ? placeholder(field.placeholder) : [],
    editable.of(editableOf(disabled())),
    marked,
    lineNumberMarkers.compute(['doc', marked], (s) => RangeSet.of(starts(s).map((at) => error.range(at)))),
    EditorView.decorations.compute(['doc', marked], (s) => Decoration.set(starts(s).map((at) => line.range(at)))),
    EditorView.contentAttributes.of({ spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
    Prec.highest(keymap.of([{ any: (_, ev) => forward(ev) }])),
    Prec.highest(
      EditorView.domEventHandlers({
        keyup: (ev) => void field.dispatchEvent(new KeyboardEvent('keyup', keyOf(ev))),
        pointerdown: () => void field.dispatchEvent(new Event('pointerdown')),
        pointerup: () => void field.dispatchEvent(new Event('pointerup')),
        focus: () => void field.dispatchEvent(new FocusEvent('focus')),
        blur: (ev) => void field.dispatchEvent(new FocusEvent('blur', { relatedTarget: ev.relatedTarget })),
      }),
    ),
    EditorView.updateListener.of((u) => {
      if (!u.docChanged && !u.selectionSet) return;
      const { anchor, head } = u.state.selection.main;
      if (u.docChanged) write(u.state.doc.toString());
      TEXTAREA.setSelectionRange.call(field, Math.min(anchor, head), Math.max(anchor, head), head < anchor ? 'backward' : 'forward');
      if (quiet) return;
      field.dispatchEvent(u.docChanged ? new InputEvent('input', { bubbles: true, inputType: 'insertText' }) : new Event('select'));
    }),
  ];
  const clamp = (n: number) => Math.max(0, Math.min(n, read().length));
  const stateOf = (anchor: number, head: number) => EditorState.create({ doc: read(), selection: { anchor: clamp(anchor), head: clamp(head) }, extensions });
  const view = new EditorView({ state: stateOf(field.selectionStart, field.selectionEnd) });
  const focused = document.activeElement === field;
  field.after(view.dom);
  field.hidden = true;
  if (focused) view.focus();

  const select = (anchor: number, head: number) => view.dispatch({ selection: { anchor: clamp(anchor), head: clamp(head) }, scrollIntoView: true });
  const define = (name: string, d: PropertyDescriptor) => Object.defineProperty(field, name, { configurable: true, ...d });
  define('value', {
    get: read,
    set: (v: unknown) => {
      if (String(v) === read()) return;
      write(String(v));
      view.setState(stateOf(read().length, read().length));
    },
  });
  define('disabled', {
    get: disabled,
    set: (v: unknown) => {
      DISABLED.set!.call(field, v);
      view.dispatch({ effects: editable.reconfigure(editableOf(!!v)) });
    },
  });
  define('focus', { writable: true, value: () => view.focus() });
  define('blur', { writable: true, value: () => view.contentDOM.blur() });
  define('select', {
    writable: true,
    value: () => {
      view.focus();
      select(0, read().length);
    },
  });
  define('setSelectionRange', {
    writable: true,
    value: (start: number, end: number, direction?: string) => (direction === 'backward' ? select(end, start) : select(start, end)),
  });
  define('setRangeText', {
    writable: true,
    value: (text: string, start?: number, end?: number, how: SelectionMode = 'preserve') => {
      const s = view.state.selection.main;
      const from = clamp(start ?? s.from);
      const to = clamp(end ?? s.to);
      const after = { select: { anchor: from, head: from + text.length }, start: { anchor: from }, end: { anchor: from + text.length }, preserve: undefined }[
        how
      ];
      quiet = true;
      try {
        view.dispatch({ changes: { from, to, insert: text }, selection: after, scrollIntoView: true });
      } finally {
        quiet = false;
      }
    },
  });
  const copy = () => {
    for (const name of ARIA) {
      const v = field.getAttribute(name);
      if (v === null) view.contentDOM.removeAttribute(name);
      else view.contentDOM.setAttribute(name, v);
    }
  };
  copy();
  const watch = new MutationObserver(copy);
  watch.observe(field, { attributes: true, attributeFilter: ARIA });

  return {
    view,
    mark: (lines) => view.dispatch({ effects: setMarks.of(lines) }),
    unmount: () => {
      watch.disconnect();
      view.destroy();
      for (const name of OWN) delete (field as unknown as Record<string, unknown>)[name];
      field.hidden = false;
      codes.delete(field);
      asked.delete(field);
    },
  };
}
