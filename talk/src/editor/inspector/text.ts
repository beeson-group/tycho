import type { App } from '../app.ts';
import { TONES as STEP_TONES, colorSteps, wordColors, type ColorStep } from '../commands/math.ts';
import { deckKinds, theoremOf } from '../commands/text.ts';
import { isShape, toneOfShape } from '../commands/shape.ts';
import { kindOf, listKind, type ListKind, PARAGRAPH_STYLES, selectedTextElements, startList, styleOf } from '../text/elements.ts';
import { around, FORMATS, inlineTargets, isTone, wordsSelected, type FormatName } from '../text/inline.ts';
import { injectStyle, make } from '../ui/dom.ts';
import { parseNumber } from '../ui/number.ts';
import { dropdown, entering, icons, kept, numberField, row, section, shownWhen, swatches, textField, type Control, type Item, type Run } from './controls.ts';
import { COLOR_CSS, coloredItem, stepRow, toneName } from './formula.ts';

const STYLES = PARAGRAPH_STYLES.map((s) => `text.style.${s}`);

const CSS = `
.beeson-edit-inspector [data-pane="text"] > .ed-sec { padding-top: 8px; border-top: 0; }
.beeson-edit-inspector [data-pane="text"] > .ed-sec > * + * { margin-top: 0; }
.beeson-edit-inspector [data-pane="text"] .ed-drop:not(:has(> .label)) { width: fit-content; max-width: calc(100% + 16px); }
.beeson-edit-inspector [data-pane="text"] .ed-drop:not(:has(> .label)) > [aria-haspopup] { font-weight: 600; }
.beeson-edit-inspector [data-pane="text"] .ed-drop:not(:has(> .label)) > .ed-warn { order: 1; }
.beeson-edit-inspector [data-pane="text"] .ed-row:has(> .ed-icons) { justify-content: flex-start; gap: 10px; }
.beeson-edit-inspector [data-pane="text"] .ed-icons { gap: 2px; }
.beeson-edit-inspector .ed-icon :is(.b, .i, .u) { font: 16px/1 Georgia, "Times New Roman", serif; }
.beeson-edit-inspector .ed-icon .b { font-weight: 700; }
.beeson-edit-inspector .ed-icon .i { font-style: italic; }
.beeson-edit-inspector .ed-icon .u { text-decoration: underline; text-underline-offset: 2px; }
.beeson-edit-inspector .ed-icon .mono { font: 13px/1 ui-monospace, Menlo, Consolas, monospace; white-space: nowrap; }
.beeson-edit-inspector .ed-step .ed-swatches { justify-content: flex-end; gap: calc((100% - 168px) / 6); }
.beeson-edit-inspector .ed-step .ed-colored { min-height: 26px; margin: 0 -6px; }
.beeson-edit-inspector .ed-step .sym { font: 13px/18px var(--ed-font); }
@media (hover: none) { .beeson-edit-inspector .ed-step .ed-colored { min-height: 44px; } }
`;

const TONES: [string, string, string][] = [
  ['text', 'Text', '--text'],
  ['subtle', 'Subtle', '--subtle'],
  ['muted', 'Muted', '--muted'],
  ['accent', 'Accent', '--accent'],
  ['violet', 'Violet', '--violet'],
  ['blue', 'Blue', '--blue'],
  ['red', 'Red', '--red'],
];

function perText<T>(app: App, value: (host: Element, text: Node) => T): T[] | null {
  if (app.selection.kind !== 'elements' || app.selection.elements().length < 2) return null;
  return inlineTargets(app, true).flatMap(({ host, range }) => {
    const out: T[] = [];
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (range.intersectsNode(n) && n.textContent!.trim() && !n.parentElement?.closest('mjx-container')) out.push(value(host, n));
    }
    return out;
  });
}

function formatState(app: App, name: FormatName): () => boolean | 'mixed' | null {
  return () => {
    const on = perText(app, (host, n) => !!around(host, n, FORMATS[name].match));
    if (!on) return app.commands.get(`text.${name}`) ? app.commands.state(`text.${name}`).checked : null;
    return on.length > 0 && on.every(Boolean) ? true : on.some(Boolean) ? 'mixed' : false;
  };
}

const tonesOf = (app: App): Set<string> | null => {
  const shapes = app.selection.elements().filter(isShape);
  const tones = perText(app, (host, n) => (shapes.some((el) => el.contains(host)) ? null : around(host, n, isTone)?.classList[0].slice(5) ?? 'text'));
  return tones && new Set([...tones.filter((t) => t !== null), ...shapes.map(toneOfShape)]);
};

function listState(app: App, kind: ListKind): () => boolean | 'mixed' | null {
  return () => {
    const els = app.selection.kind === 'elements' ? app.selection.elements() : [];
    if (els.length < 2 || listKind(app) !== null) return app.commands.state(`text.list.${kind}`).checked;
    const found = els.map((el) => (el.matches('ul, ol') ? kindOf(el) : el.localName === 'p' ? 'none' : null));
    return found.includes(null) ? null : found.every((k) => k === kind) ? true : found.includes(kind) ? 'mixed' : false;
  };
}

function tagName(app: App, textEl?: Element): string {
  const host = textEl ?? (app.selection.kind === 'text' ? app.selection.items[0] : app.selection.only());
  const el = host?.closest('h1, h2, h3, li, td, th, p, div') ?? host;
  switch (el?.localName) {
    case 'h1': return 'Title';
    case 'h2': return 'Heading';
    case 'h3': return 'Subheading';
    case 'li': return 'List Item';
    case 'td': case 'th': return 'Table Cell';
    default: return 'Body';
  }
}

function styleRow(app: App): Control {
  return shownWhen(dropdown(app, {
    name: 'Paragraph Style',
    value: () => {
      const on = STYLES.find((id) => app.commands.state(id).checked);
      const textEls = app.selection.kind === 'elements' && app.selection.elements().length > 1 ? selectedTextElements(app) : [];
      const names = new Set(textEls.map((el) => {
        const s = styleOf(app, el);
        return s ? app.commands.label(`text.style.${s}`) : tagName(app, el);
      }));
      return names.size > 1 ? 'Mixed' : on ? app.commands.label(on) : tagName(app);
    },
    items: () => STYLES.map((command) => ({ command })),
    enabled: () => STYLES.some((id) => app.commands.enabled(id)),
    title: () => 'Paragraph Style',
  }), () => STYLES.some((id) => app.commands.applies(id)));
}

function startField(app: App, run: Run): Control {
  const field = numberField(app, {
    label: 'Start at',
    unit: '',
    refuse: true,
    same: true,
    value: () => startList(app)?.start ?? null,
    enabled: () => app.commands.enabled('text.list.start'),
    commit: (n) => run('text.list.start', { start: n }),
  });
  const input = field.input;
  let typed = false;
  input.addEventListener('focus', () => (typed = false));
  input.addEventListener('input', () => (typed = true));
  const read = (leave: boolean) => {
    const v = parseNumber(input.value);
    if (input.disabled || !input.value.trim()) return false;
    if (!Number.isInteger(v)) input.value = '';
    else if (leave && typed && v === startList(app)?.start) void run('text.list.start', { start: v });
    return !Number.isInteger(v);
  };
  const entry = entering.get(input);
  if (entry) entering.set(input, { ...entry, enter: () => (read(false) ? false : entry.enter()) });
  input.addEventListener('blur', () => read(true), true);
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    read(false);
    typed = false;
  }, true);
  return shownWhen(field, () => app.commands.applies('text.list.start'));
}

function textSwatches(app: App, run: Run): Control {
  return swatches(app, run, {
    label: 'Text color',
    tones: TONES,
    command: (tone) => `text.tone.${tone}`,
    pressed: () => {
      const tones = tonesOf(app);
      return (tone) => (tones && tones.size > 1 ? tones.has(tone) && 'mixed' : !!app.commands.state(`text.tone.${tone}`).checked);
    },
  });
}

function stepRows(app: App, run: Run): Control {
  let options: ColorStep[] = [];
  let chosen: string | null = null;
  const step = () => options.find((o) => o.label === chosen) ?? null;
  const read = () => {
    const els = app.selection.kind === 'text' ? app.selection.items : [];
    const last = els[els.length - 1];
    options = last?.isConnected ? colorSteps(app, last) : [];
  };
  const first = (o: ColorStep) => (o.step === null ? o.with : o.els[0]);
  const fresh = (was: ColorStep): ColorStep | null => {
    read();
    const made = was.step === null ? was.with : null;
    const o = options.find((o) => o.step === was.step && first(o) === first(was)) ?? options.find((o) => o.step !== null && !!made && o.els.includes(made)) ?? null;
    chosen = o?.label ?? null;
    sync();
    if (!o) app.fail(new Error('The step of the color is not a step of the slide any more'));
    return o;
  };
  const color = async (tone: string) => {
    const was = step();
    const o = was && fresh(was);
    if (!o) return;
    await run('text.color', { tone, step: o.step, ...(o.step === null ? { with: o.with } : {}) });
    if (o.step === null) fresh(o);
  };
  const choice = stepRow(app, {
    label: 'Step',
    options: () => (read(), options),
    current: step,
    start: 'From the Start',
    choose: (o) => ((chosen = o?.label ?? null), sync()),
    enabled: () => app.commands.enabled('text.color'),
  });
  const colors = swatches(app, run, {
    label: 'Color at a Step',
    tones: TONES.filter(([tone]) => STEP_TONES.some(([t]) => t === tone)),
    command: () => 'text.color',
    choose: color,
    pressed: () => {
      const tones = wordColors(app).filter((c) => c.step !== null && c.step === step()?.step).map((c) => c.tone as string);
      return (tone) => tones.includes(tone);
    },
  });
  const list = make('ul', 'ed-colored');
  list.setAttribute('aria-label', 'Words colored at a step');
  const words = () => list.replaceChildren(...wordColors(app).map((c) => coloredItem(app, c, c.step === null ? 'not colored' : `${toneName(c.tone ?? 'accent')}, Step ${c.step + 1}`, () => void run('text.uncolor', { name: c.name }), 'text.uncolor')));
  const later = [colors, { el: list, sync: words }].map((c) => shownWhen(c, () => !!step()));
  const el = make('div', 'ed-step');
  el.append(choice.el, ...later.map((c) => c.el));
  const sync = () => {
    const o = step();
    if (o && !(o.step === null ? [o.with] : o.els).every((e) => e.isConnected)) chosen = null;
    choice.sync();
    later.forEach((c) => c.sync());
  };
  return kept({ el, sync }, () => wordsSelected(app));
}

function kindRow(app: App, run: Run, el: HTMLElement): Control {
  const kind = () => el.getAttribute('data-kind') || 'theorem';
  const title = () => (Object.hasOwn(deckKinds(), kind()) ? deckKinds()[kind()].title : null);
  return dropdown(app, {
    name: 'Kind',
    value: () => title() ?? kind(),
    items: () => Object.entries(deckKinds()).map(([k, { title }]) => ({ label: title, checked: kind() === k, run: () => void run('theorem.kind', { el, value: k }) })),
    enabled: () => el.isConnected,
    warning: () => (title() === null ? `The kind ${kind()} is not defined in the preamble.` : ''),
  });
}

const nameField = (app: App, run: Run, el: HTMLElement): Control =>
  textField(app, { label: 'Name', name: 'theorem-name', value: () => el.getAttribute('data-name') ?? '', enabled: () => el.isConnected, commit: (value) => run('theorem.name', { el, value }) });

export function textPane(app: App, run: Run): Control[] {
  injectStyle('inspector-text', CSS);
  injectStyle('inspector-color', COLOR_CSS);
  const theorem = theoremOf(app);
  const letter = (name: FormatName, className: string, text: string, title: string): Item => ({ command: `text.${name}`, text: () => make('span', className, text), title, pressed: formatState(app, name) });
  const list = (kind: ListKind, icon: string, title: string): Item => ({ command: `text.list.${kind}`, off: 'text.list.none', icon, title, pressed: listState(app, kind) });
  return [
    section(null, [
      theorem ? kindRow(app, run, theorem) : styleRow(app),
      row([icons(app, run, [
        letter('bold', 'b', 'B', 'Bold'),
        letter('italic', 'i', 'I', 'Italic'),
        letter('underline', 'u', 'U', 'Underline'),
        letter('code', 'mono', '{ }', 'Code'),
        { command: 'text.link', icon: 'link' },
      ], 'Font')]),
      textSwatches(app, run),
      row([
        icons(app, run, [
          { command: 'text.align.left', icon: 'text-left', title: 'Align Left' },
          { command: 'text.align.center', icon: 'text-center', title: 'Center' },
        ], 'Alignment'),
        shownWhen(icons(app, run, [list('ul', 'bullets', 'Bullets'), list('ol', 'numbers', 'Numbers')], 'List'), () => app.commands.applies('text.list.ul')),
        shownWhen(icons(app, run, [
          { command: 'text.outdent', icon: 'outdent', title: 'Decrease Indent Level' },
          { command: 'text.indent', icon: 'indent', title: 'Increase Indent Level' },
        ], 'Indent level'), () => app.commands.applies('text.indent')),
      ]),
      ...(theorem ? [nameField(app, run, theorem)] : []),
      startField(app, run),
      stepRows(app, run),
    ]),
  ];
}
