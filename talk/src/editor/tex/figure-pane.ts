import { ROLE_FOLDERS } from '../../layout.mjs';
import type { Control } from '../inspector/controls.ts';
import { make, injectStyle } from '../ui/dom.ts';
import { applied, errorLine, rewritten, sourceOf } from './figures.ts';
import { failure, post } from './request.ts';
import { COLORS, csvOf, curveFor, fromHeader, headerOf, MARK, readFigure, texText, writeFigure, type DataFigure, type Kind, type Labels } from './from-data.ts';
import type { TexHost } from './install.ts';

const CSS = `
.beeson-edit-inspector .ed-compiled { height: 3lh; overflow: auto; color: var(--ed-muted); overflow-wrap: anywhere; }
.beeson-edit-inspector .ed-compiled.error { color: var(--ed-guide); }
`;

const KINDS: [Kind, string][] = [['line', 'Line'], ['points', 'Points'], ['both', 'Line and Points']];
const LABELS: [Labels, string][] = [['curves', 'At the Curves'], ['legend', 'Legend'], ['none', 'None']];
const toneName = (c: string): string => c.replace(/^data(\d)$/, 'Data $1').replace(/^\w/, (l) => l.toUpperCase());
const TONES = COLORS.map((c): [string, string] => [c, toneName(c)]);
const time = (t: number): string => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

async function textOf(path: string): Promise<string | null> {
  const r = await fetch(new URL(path, location.href), { cache: 'no-store' }).catch(() => null);
  return r?.ok ? r.text() : null;
}

export function figurePane(host: TexHost, figure: HTMLElement): Control {
  injectStyle('tikz-pane', CSS);
  const { dropdown, readout, row, rows, textButton, textField, toggle } = host.controls;
  const app = host.app;
  const name = figure.dataset.figure ?? '';

  let base: string | null | undefined;
  let shape: DataFigure | null = null;
  let last: DataFigure | null = null;
  let columns: string[] = [];
  let seen: string | null = null;
  let said = '';
  let turns = 0;
  let writing: Promise<void> = Promise.resolve();
  let fields: Control[] = [];
  const on = (): boolean => !!shape && !host.why() && !figure.hasAttribute('data-locked');

  const compiled = make('div', 'ed-compiled');
  compiled.setAttribute('aria-live', 'polite');
  const state = (): void => {
    const s = host.link()?.state();
    const error = s && s.compiling !== name ? s.errors[name]?.[0] : undefined;
    compiled.classList.toggle('error', !!error);
    compiled.textContent = compiled.title = !s ? '' : error ? errorLine(name, error) : s.compiling === name ? 'Compiling…' : !s.outputs[name] ? 'Not compiled' : s.compiled[name] ? `Compiled at ${time(s.compiled[name])}` : 'Compiled';
  };
  const head = rows([readout(app, { label: 'Name', value: () => `${name}.tex`, warning: () => said || (host.why() ?? '') }), { el: compiled, sync: state }]);
  const el = make('div');
  el.append(head.el);

  const say = (t: string): void => {
    said = t;
    head.sync();
  };
  const write = (): Promise<void> =>
    (writing = writing.then(async () => {
      const link = host.link();
      if (!link || !shape) return;
      const source = writeFigure(shape);
      if (source === base) return;
      const answer = await post(link, 'source', { name, source, base: base ?? null });
      if (answer.status === 409) {
        say(`Someone else changed ${ROLE_FOLDERS.tikz}/${name}.tex, hence the fields show their text`);
        base = undefined;
        return void (await refresh());
      }
      if (answer.status !== 200) return say(failure(answer).message);
      say('');
      const was = base;
      base = source;
      if (was) await applied(host, name, was, source);
    }).catch((e: unknown) => say(e instanceof Error ? e.message : String(e))));
  const change = (fn: (f: DataFigure) => void, redraw = false): void => {
    if (!shape) return;
    fn(shape);
    if (redraw) draw(true);
    else for (const c of fields) c.sync();
    void write();
  };

  async function replace(file: File): Promise<void> {
    const link = host.link();
    if (!link || !shape) return;
    const csv = csvOf(file.name, await file.text());
    const answer = await post(link, 'data', { stem: file.name, text: csv.text });
    const path = answer.value?.path;
    if (answer.status !== 200 || typeof path !== 'string') return say(failure(answer).message);
    columns = csv.columns;
    const was = shape;
    change(() => (shape = { ...fromHeader(path, columns), axes: was.axes, labels: was.labels }), true);
  }

  const pick = <T extends string>(label: string, options: [T, string][], now: () => T, set: (v: T) => void): Control => dropdown(app, {
    label,
    value: () => options.find(([v]) => v === now())?.[1] ?? now(),
    items: () => options.map(([v, text]) => ({ label: text, checked: v === now(), run: () => set(v) })),
    enabled: on,
  });

  function dataRows(f: DataFigure): Control {
    const picker = make('input');
    picker.type = 'file';
    picker.accept = '.csv,text/csv';
    picker.hidden = true;
    picker.setAttribute('aria-label', 'Replace the data');
    picker.addEventListener('change', () => {
      const file = picker.files?.[0];
      picker.value = '';
      if (file) void replace(file).catch((e: unknown) => say(String(e)));
    });
    const why = () => (shape ? '' : 'The source is no longer in the shape written with From Data, hence these fields are off. Edit it with Edit Source…');
    return rows([
      readout(app, { label: 'Data', value: () => f.data, warning: why }),
      row([textButton('Replace…', () => picker.click(), on), { el: picker, sync: () => {} }]),
    ]);
  }

  function curveRows(f: DataFigure, i: number): Control {
    const c = f.curves[i];
    const options = [...new Set([...columns.keys()].slice(1).concat(c.column))].map((k): [string, string] => [String(k), columns[k] || `Column ${k + 1}`]);
    return rows([
      textField(app, { label: `Curve ${i + 1}`, name: `curve-${i + 1}`, value: () => c.label, enabled: on, commit: (v) => change(() => (c.label = v)) }),
      pick('Column', options, () => String(c.column), (v) => change(() => (c.column = Number(v)))),
      pick('Kind', KINDS, () => c.kind, (v) => change(() => (c.kind = v))),
      pick('Color', TONES, () => c.color, (v) => change(() => (c.color = v))),
      row([textButton('Delete Curve', () => change((g) => g.curves.splice(i, 1), true), () => on() && f.curves.length > 1)]),
    ], `Curve ${i + 1}`);
  }

  function axisRows(f: DataFigure, key: 'x' | 'y'): Control {
    const a = f.axes[key];
    const limit = (label: string, end: 'min' | 'max'): Control => textField(app, { label, name: `${key}-${end}`, value: () => a[end], enabled: on, commit: (v) => change(() => (a[end] = v.trim())) });
    const { el: log, input } = toggle('Logarithmic');
    input.addEventListener('change', () => change(() => (a.log = input.checked)));
    const sync = () => {
      input.checked = a.log;
      input.disabled = !on();
      log.classList.toggle('off', input.disabled);
    };
    sync();
    const title = `${key.toUpperCase()} Axis`;
    return rows([
      textField(app, { label: title, name: `${key}-axis`, value: () => a.label, enabled: on, commit: (v) => change(() => (a.label = v)) }),
      row([limit('Min', 'min'), limit('Max', 'max')]),
      { el: log, sync },
    ], title);
  }

  function draw(marked: boolean): void {
    const f = shape ?? last ?? fromHeader('', []);
    const add = textButton('Add Curve', () => change((g) => {
      const k = [...columns.keys()].slice(1).find((c) => !g.curves.some((x) => x.column === c)) ?? g.curves[0]?.column ?? 1;
      g.curves.push(curveFor(g, k, columns[k] ?? ''));
    }, true), on);
    const labels = pick('Labels', LABELS, () => f.labels, (v) => change((g) => {
      g.labels = v;
      for (const c of g.curves) c.label ||= texText(columns[c.column] ?? '');
    }));
    fields = marked ? [dataRows(f), ...f.curves.map((_, i) => curveRows(f, i)), rows([row([add])]), axisRows(f, 'x'), axisRows(f, 'y'), rows([labels])] : [];
    el.replaceChildren(head.el, ...fields.map((c) => c.el));
  }

  async function refresh(): Promise<void> {
    const turn = ++turns;
    const was = base;
    const source = await sourceOf(name).catch(() => null);
    if (source === base || turn !== turns) return;
    const next = source === null ? null : readFigure(source);
    const header = next ? headerOf((await textOf(next.data)) ?? '') : columns;
    if (turn !== turns) return;
    if (base !== was) return refresh();
    if (base !== undefined && shape && writeFigure(shape) !== base) return void write();
    base = source;
    shape = next;
    last = next ?? last;
    columns = header;
    draw(!!source?.startsWith(`${MARK}\n`));
  }

  const sync = (): void => {
    head.sync();
    for (const c of fields) c.sync();
    const s = host.link()?.state();
    const now = s ? JSON.stringify([s.outputs[name], s.compiled[name], s.errors[name]?.length, rewritten.get(name)]) : '';
    if (s !== undefined && now !== seen) {
      seen = now;
      void refresh();
    }
  };
  return { el, sync, flush: () => fields.forEach((c) => c.flush?.()) };
}
