import type { App } from '../app.ts';
import { keysOf } from '../commands.ts';
import { matches } from '../keymap.ts';
import { injectStyle, make } from '../ui/dom.ts';
import { TONES } from '../text/inline.ts';
import { icon } from '../ui/icons.ts';
import { closeMenus, commandKeys, menuOpen, openMenu, type MenuItem } from '../ui/menu.ts';
import { numberInput, parseNumber } from '../ui/number.ts';

export type Entering = { enter(): unknown; follow(): void };
export const entering = new WeakMap<Element, Entering>();

const CSS = `
.beeson-edit-inspector .panel.format { padding: 0 0 16px; font: 13px/1.35 var(--ed-font); }
.beeson-edit-inspector .ed-sec { padding: 12px 16px; border-top: 1px solid var(--ed-line); }
.beeson-edit-inspector .ed-panes > :first-child .ed-sec:first-child { border-top: 0; padding-top: 4px; }
.beeson-edit-inspector .ed-sec > h5 { margin: 0 0 8px; font: 600 13px/1.3 var(--ed-font); color: var(--ed-text); }
.beeson-edit-inspector .ed-row { display: flex; align-items: flex-start; gap: 8px; }
.beeson-edit-inspector .ed-sec > * + * { margin-top: 8px; }
.beeson-edit-inspector .ed-sec > h5 + * { margin-top: 0; }
.beeson-edit-inspector .ed-rows.ed-rows { padding-top: 8px; border-top: 0; }
.beeson-edit-inspector .ed-rows > * + * { margin-top: 0; }
.beeson-edit-inspector .ed-label { flex: 0 0 auto; min-width: 72px; padding-top: 5px; color: var(--ed-text); }
.beeson-edit-inspector .ed-seg { display: flex; flex: 1; min-width: 0; padding: 2px; border-radius: 7px; background: var(--ed-pressed); }
.beeson-edit-inspector .ed-seg button { position: relative; flex: 1; min-width: max-content; height: 24px; padding: 0 4px; border: 0; border-radius: 5px; background: transparent; color: var(--ed-text); display: flex; align-items: center; justify-content: center; gap: 4px; font: 12px/1 var(--ed-font); white-space: nowrap; cursor: default; }
.beeson-edit-inspector .ed-seg button + button::before { content: ""; position: absolute; left: 0; top: 6px; bottom: 6px; width: 1px; background: var(--ed-edge); }
.beeson-edit-inspector .ed-seg button[aria-pressed="true"]::before, .beeson-edit-inspector .ed-seg button[aria-pressed="true"] + button::before { background: transparent; }
.beeson-edit-inspector .ed-seg button[aria-pressed="true"] { background: var(--ed-segment); box-shadow: 0 0.5px 2px rgba(0, 0, 0, 0.2); }
.beeson-edit-inspector .ed-seg button[aria-pressed="mixed"] { background: color-mix(in srgb, var(--ed-segment) 50%, transparent); }
.beeson-edit-inspector .ed-seg button:not(:disabled):not([aria-pressed="true"]):hover { background: var(--ed-hover); }
.beeson-edit-inspector .ed-seg button:not(:disabled):active { background: var(--ed-pressed); }
.beeson-edit-inspector .ed-seg button:disabled { color: var(--ed-faint); }
.beeson-edit-inspector .ed-row:has(> .ed-icons) { align-items: center; justify-content: space-between; min-height: 36px; margin: 0 -8px; }
.beeson-edit-inspector .ed-icons { display: flex; }
.beeson-edit-inspector .ed-icon { flex: none; display: grid; place-items: center; width: 34px; height: 32px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--ed-text); cursor: default; }
.beeson-edit-inspector .ed-icon:not(:disabled):hover { background: var(--ed-hover); }
.beeson-edit-inspector .ed-icon[aria-pressed="true"] { background: var(--ed-pressed); }
.beeson-edit-inspector .ed-icon[aria-pressed="mixed"] { background: color-mix(in srgb, var(--ed-pressed) 50%, transparent); }
.beeson-edit-inspector .ed-icon:disabled { color: var(--ed-faint); }
.beeson-edit-inspector .ed-btn { flex: 1; height: 26px; padding: 0 10px; border: 0; border-radius: 7px; background: var(--ed-pressed); color: var(--ed-text); display: flex; align-items: center; justify-content: center; gap: 5px; font: 12px/1 var(--ed-font); white-space: nowrap; cursor: default; }
.beeson-edit-inspector .ed-btn:not(:disabled):hover { background: color-mix(in srgb, var(--ed-pressed), var(--ed-text) 6%); }
.beeson-edit-inspector .ed-btn:disabled { color: var(--ed-faint); }
.beeson-edit-inspector .beeson-edit-select { height: 24px; padding: 0 6px 0 9px; border: 0; border-radius: 6px; background: var(--ed-control); box-shadow: inset 0 0 0 1px var(--ed-control-line); color: var(--ed-text); font: 12px/1 var(--ed-font); cursor: default; }
.beeson-edit-inspector .beeson-edit-select:disabled { color: var(--ed-faint); }
.beeson-edit-inspector .ed-line { position: relative; display: flex; align-items: center; gap: 8px; box-sizing: border-box; min-height: 34px; margin: 0 -8px; padding: 0 8px; border-radius: 8px; }
.beeson-edit-inspector .ed-sec > .ed-line + .ed-line { margin-top: 0; }
.beeson-edit-inspector .ed-row:has(> .ed-line) { align-items: center; gap: 16px; }
.beeson-edit-inspector .ed-row > .ed-line { flex: 1; min-width: 0; margin: 0 -4px; padding: 0 4px; }
.beeson-edit-inspector .ed-row > .ed-num { min-width: max-content; }
.beeson-edit-inspector .ed-line > .label { flex: none; color: var(--ed-muted); }
.beeson-edit-inspector .ed-line.off, .beeson-edit-inspector .ed-line.off > .label { color: var(--ed-faint); }
.beeson-edit-inspector .ed-num input { flex: none; width: 52px; height: 28px; margin: 0 -4px 0 auto; box-sizing: border-box; padding: 0 4px; border: 0; border-radius: 6px; background: transparent; color: var(--ed-text); text-align: right; font: 13px/1 var(--ed-font); font-variant-numeric: tabular-nums; }
.beeson-edit-inspector .ed-num input:not(:disabled):hover { background: var(--ed-hover); }
.beeson-edit-inspector .ed-num input:focus { background: var(--ed-pressed); }
.beeson-edit-inspector .ed-num input:disabled { color: var(--ed-faint); }
.beeson-edit-inspector .ed-num .unit { margin-left: -4px; color: var(--ed-muted); font-size: 11px; }
.beeson-edit-inspector .ed-num.off .unit { color: var(--ed-faint); }
.beeson-edit-inspector .ed-check > .label { flex: 1; }
.beeson-edit-inspector .ed-check input { appearance: none; -webkit-appearance: none; position: relative; flex: none; width: 28px; height: 17px; margin: 0; border-radius: 9px; background: var(--ed-control-line); transition: background 0.12s; }
.beeson-edit-inspector .ed-check input::before { content: ""; position: absolute; top: 2px; left: 2px; width: 13px; height: 13px; border-radius: 50%; background: var(--ed-panel); transition: transform 0.12s; }
.beeson-edit-inspector .ed-check input:checked { background: var(--ed-ink); }
.beeson-edit-inspector .ed-check input:checked::before { transform: translateX(11px); }
.beeson-edit-inspector .ed-check input:indeterminate::before { transform: translateX(5px); }
.beeson-edit-inspector .ed-check.off input { opacity: 0.45; }
.beeson-edit-inspector .ed-drop > [aria-haspopup] { display: flex; flex: 1; align-self: stretch; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; padding: 0; border: 0; background: none; color: var(--ed-text); font: 13px/18px var(--ed-font); cursor: default; }
.beeson-edit-inspector .ed-drop > [aria-haspopup]::after { content: ""; position: absolute; inset: 0; border-radius: 8px; }
.beeson-edit-inspector .ed-drop > [aria-haspopup]:focus-visible { outline: none; }
.beeson-edit-inspector .ed-drop > [aria-haspopup]:focus-visible::after { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-inspector .ed-drop > [aria-haspopup]:disabled { color: var(--ed-faint); }
.beeson-edit-inspector .ed-drop > .label ~ [aria-haspopup] { justify-content: flex-end; }
.beeson-edit-inspector .ed-drop .value { min-height: 18px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.beeson-edit-inspector .ed-drop .value + .beeson-icon { flex: none; margin-right: -3px; color: var(--ed-faint); }
.beeson-edit-inspector :is(.ed-check, .ed-drop):not(.off):hover, .beeson-edit-inspector .ed-drop:has([aria-expanded="true"]) { background: var(--ed-hover); }
.beeson-edit-inspector .ed-warn { position: relative; z-index: 1; flex: none; display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--ed-guide); cursor: default; }
.beeson-edit-inspector .ed-warn:hover { background: var(--ed-pressed); }
.beeson-edit-inspector .ed-field { display: flex; flex-direction: column; gap: 4px; padding: 6px 0; }
.beeson-edit-inspector .ed-field > h5 { margin: 0; color: var(--ed-muted); font: 13px/18px var(--ed-font); }
.beeson-edit-inspector .ed-field :is(input, textarea) { width: 100%; box-sizing: border-box; padding: 8px 10px; border: 1px solid var(--ed-line); border-radius: 10px; background: transparent; color: var(--ed-text); font: 13px/18px var(--ed-font); resize: none; }
.beeson-edit-inspector .ed-field input { height: 36px; }
.beeson-edit-inspector .ed-field :is(input, textarea):disabled { color: var(--ed-faint); }
@media (hover: none) { .beeson-edit-inspector :is(.ed-line, .ed-row:has(> .ed-icons)) { min-height: 44px; } .beeson-edit-inspector .ed-icon { height: 40px; } .beeson-edit-inspector .ed-field input { height: 44px; } .beeson-edit-inspector .ed-warn { width: 40px; height: 40px; } }
.beeson-edit-inspector .ed-note { color: var(--ed-muted); font: 11px/1.35 var(--ed-font); }
.beeson-edit-inspector .ed-note.warn { color: var(--ed-guide); }
.beeson-edit-inspector .ed-panes [hidden] { display: none; }
.beeson-edit-inspector .ed-chooser { display: flex; align-items: center; gap: 12px; margin: 6px 16px 12px; padding: 10px; border-radius: 9px; background: var(--ed-control); box-shadow: 0 0 0 1px var(--ed-line), 0 1px 2px rgba(0, 0, 0, 0.06); }
.beeson-edit-inspector .ed-chooser .thumb { flex: 0 0 auto; display: flex; }
.beeson-edit-inspector .ed-chooser .what { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.beeson-edit-inspector .ed-chooser .what span:first-child { color: var(--ed-muted); font-size: 11px; }
.beeson-edit-inspector .ed-chooser .what span:last-child { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.beeson-edit-inspector .ed-swatches { display: flex; flex: 1; align-items: center; justify-content: space-between; height: 44px; }
.beeson-edit-inspector .ed-swatches button { position: relative; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; background: var(--swatch); box-shadow: inset 0 0 0 1px var(--ed-edge); cursor: default; }
.beeson-edit-inspector .ed-swatches button::after { content: ""; position: absolute; inset: -10px -6px; }
.beeson-edit-inspector .ed-swatches button[aria-pressed="true"] { outline: 2px solid var(--ed-select); outline-offset: 2px; }
.beeson-edit-inspector .ed-swatches button[aria-pressed="mixed"] { outline: 2px dashed var(--ed-select); outline-offset: 2px; }
.beeson-edit-inspector .ed-swatches button:disabled { opacity: 0.35; }
.beeson-edit-inspector :is(button, input, textarea):focus-visible { outline: 2px solid var(--ed-focus); outline-offset: 1px; }
`;

export function installStyle(): void {
  injectStyle('inspector', CSS);
}

export type Control = { el: HTMLElement; sync(): void; flush?(): void };

export const group = (el: HTMLElement, parts: Control[]): Control => {
  el.append(...parts.map((p) => p.el));
  return { el, sync: () => parts.forEach((p) => p.sync()), flush: () => parts.forEach((p) => p.flush?.()) };
};

export function section(title: string | null, parts: Control[]): Control {
  const el = make('div', 'ed-sec');
  if (title) el.append(make('h5', '', title));
  return group(el, parts);
}

export const rows = (parts: Control[]): Control => group(make('div', 'ed-sec ed-rows'), parts);

export function row(parts: Control[], label?: string): Control {
  const el = make('div', 'ed-row');
  if (label) el.append(make('span', 'ed-label', label));
  return group(el, parts);
}

export function note(text: () => string, warn: () => boolean = () => false): Control {
  const el = make('div', 'ed-note');
  const sync = () => {
    el.textContent = text();
    el.hidden = !el.textContent;
    el.classList.toggle('warn', warn());
  };
  sync();
  return { el, sync };
}

export function kept(c: Control, on: () => boolean): Control {
  const sync = () => {
    c.sync();
    c.el.style.visibility = on() ? '' : 'hidden';
  };
  sync();
  return { ...c, sync };
}

export function shownWhen(c: Control, on: () => boolean): Control {
  const sync = () => {
    c.el.hidden = !on();
    if (!c.el.hidden) c.sync();
  };
  sync();
  return { ...c, sync };
}

export function keepFocus(el: HTMLElement): void {
  el.addEventListener('pointerdown', (ev) => ev.preventDefault());
  el.addEventListener('mousedown', (ev) => ev.preventDefault());
}

export function runner(app: App, after: () => void) {
  return (id: string, arg?: unknown) =>
    app.commands
      .run(id, arg)
      .catch((e) => app.fail(e))
      .finally(after);
}

export type Run = ReturnType<typeof runner>;

const stateOf = (app: App, id: string) => (app.commands.get(id) ? app.commands.state(id) : null);

export type Item = { command: string; off?: string; arg?: unknown; icon?: string; text?: string | (() => Node); title?: string; pressed?: () => boolean | 'mixed' | null };

function itemButton(app: App, run: Run, item: Item, className: string): { el: HTMLButtonElement; sync(): void } {
  const b = make('button', className);
  b.type = 'button';
  b.dataset.command = item.command;
  if (item.icon) b.append(icon(item.icon, 18));
  if (typeof item.text === 'function') b.append(item.text());
  else if (item.text) b.append(make('span', '', item.text));
  if (item.title && typeof item.text !== 'string') b.setAttribute('aria-label', item.title);
  keepFocus(b);
  b.addEventListener('click', () => void run((b.getAttribute('aria-pressed') === 'true' && item.off) || item.command, item.arg));
  const sync = () => {
    const s = stateOf(app, item.command);
    b.disabled = !s?.enabled;
    const on = item.pressed ? item.pressed() : s?.checked;
    if (on === null || on === undefined) b.removeAttribute('aria-pressed');
    else b.setAttribute('aria-pressed', on === 'mixed' && !b.disabled ? 'mixed' : String(on === true && !b.disabled));
    if (!item.title && s && typeof item.text !== 'string') b.setAttribute('aria-label', s.label);
    const name = item.title ?? (s && typeof item.text !== 'string' ? s.label : '');
    const c = app.commands.get(item.command);
    const keys = name && c ? commandKeys(c, app.platform) : '';
    b.title = s?.why ?? (keys ? `${name} (${keys})` : name);
  };
  sync();
  return { el: b, sync };
}

const buttons = (className: string, each: string) => (app: App, run: Run, items: Item[], label: string): Control => {
  const el = make('div', className);
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', label);
  return group(el, items.map((item) => itemButton(app, run, item, each)));
};
export const segmented = buttons('ed-seg', '');
export const icons = buttons('ed-icons', 'ed-icon');
export const iconButton = (app: App, run: Run, item: Item): Control => itemButton(app, run, item, 'ed-icon');

export function button(app: App, run: Run, item: Item): Control {
  return itemButton(app, run, item, 'ed-btn');
}

type SwatchOptions = {
  label: string;
  tones?: string[];
  command(tone: string): string;
  choose?(tone: string): unknown;
  pressed?(): (tone: string) => boolean | 'mixed';
};

export function swatches(app: App, run: Run, o: SwatchOptions): Control {
  const el = make('div', 'ed-swatches');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', o.label);
  const buttons = Object.entries(TONES).filter(([tone]) => o.tones?.includes(tone) ?? true).map(([tone, label]) => {
    const b = make('button');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.dataset.command = o.command(tone);
    keepFocus(b);
    b.addEventListener('click', () => void (o.choose ? o.choose(tone) : run(o.command(tone))));
    el.append(b);
    return { b, tone };
  });
  const sync = () => {
    const slide = app.current() ?? document.querySelector('.reveal');
    const style = slide ? getComputedStyle(slide) : null;
    const pressed = o.pressed?.();
    for (const { b, tone } of buttons) {
      const s = stateOf(app, o.command(tone));
      b.style.setProperty('--swatch', style?.getPropertyValue(`--${tone}`).trim() || 'transparent');
      b.disabled = !s?.enabled;
      b.setAttribute('aria-pressed', b.disabled ? 'false' : String(pressed ? pressed(tone) : !!s?.checked));
    }
  };
  sync();
  return { el, sync };
}

export function toggle(text: string): { el: HTMLLabelElement; input: HTMLInputElement } {
  const el = make('label', 'ed-line ed-check');
  const input = make('input');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  el.append(make('span', 'label', text), input);
  return { el, input };
}

export function checkbox(app: App, run: Run, command: string, text: string, checked?: () => boolean, arg?: unknown): Control {
  const { el, input } = toggle(text);
  input.dataset.command = command;
  keepFocus(el);
  el.addEventListener('click', (ev) => {
    ev.preventDefault();
    if (!input.disabled) void Promise.resolve(run(command, arg)).then(() => setTimeout(sync));
  });
  const sync = () => {
    const s = stateOf(app, command);
    input.disabled = !s?.enabled;
    input.checked = checked ? checked() : !!s?.checked;
    el.classList.toggle('off', input.disabled);
    el.title = s?.why ?? '';
  };
  sync();
  return { el, sync };
}

type FieldOptions = {
  label?: string;
  name: string;
  placeholder?: string;
  multiline?: boolean;
  value(): string | null;
  enabled(): boolean;
  commit(text: string): unknown;
  hint?(text: string): { text: string; warn: boolean } | null;
};

export function textField(app: App, o: FieldOptions): Control & { input: HTMLInputElement | HTMLTextAreaElement } {
  const el = make('div', 'ed-field');
  if (o.label) el.append(make('h5', '', o.label));
  const input = o.multiline ? make('textarea') : make('input');
  if (input instanceof HTMLTextAreaElement) input.rows = 3;
  else input.type = 'text';
  input.name = o.name;
  input.setAttribute('aria-label', o.label ?? o.name);
  const hint = make('div', 'ed-note');
  el.append(input, hint);
  let shown = '';
  const showHint = () => {
    const h = o.hint?.(input.value) ?? null;
    hint.hidden = !h;
    hint.textContent = h?.text ?? '';
    hint.classList.toggle('warn', !!h?.warn);
  };
  const flush = () => {
    if (input.value === shown || input.disabled) return;
    shown = input.value;
    return Promise.resolve(o.commit(input.value)).catch((e) => app.fail(e));
  };
  entering.set(input, {
    enter: flush,
    follow: () => {
      shown = o.value() ?? '';
      input.value = shown;
      showHint();
    },
  });
  input.addEventListener('input', showHint);
  input.addEventListener('blur', flush);
  (input as HTMLElement).addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      flush();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      input.value = shown;
      showHint();
      input.blur();
    }
  });
  const sync = () => {
    input.disabled = !o.enabled();
    input.placeholder = o.placeholder ?? '';
    if (document.activeElement === input) return;
    shown = o.value() ?? '';
    input.value = shown;
    showHint();
  };
  sync();
  return { el, sync, flush, input };
}

type DropdownOptions = {
  label?: string;
  name?: string;
  value(): string;
  items(): MenuItem[] | Promise<MenuItem[]>;
  enabled(): boolean;
  title?(): string;
  warning?(): string;
  picture?(): Node | undefined;
  columns?: number;
};

export function dropdown(app: App, o: DropdownOptions): Control {
  const el = make('div', 'ed-line ed-drop');
  const name = o.name ?? o.label ?? '';
  const b = make('button');
  b.type = 'button';
  b.setAttribute('aria-haspopup', 'menu');
  b.setAttribute('aria-expanded', 'false');
  b.setAttribute('aria-label', name);
  const text = make('span', 'value');
  b.append(text, icon('chevron-down', 12));
  const warn = o.warning && warning(app, o.warning);
  if (o.label) el.append(make('span', 'label', o.label));
  if (warn) el.append(warn.el);
  el.append(b);
  let asked = 0;
  const show = (items: MenuItem[], keyboard: boolean) => {
    const line = el.getBoundingClientRect(), value = text.getBoundingClientRect();
    openMenu(app, items, { anchor: new DOMRect(value.left, line.top, value.width, line.height), placement: 'below', owner: b, keyboard, label: name, className: 'select', columns: o.columns, onClose: () => sync() });
  };
  const open = (keyboard: boolean) => {
    const ask = ++asked;
    const items = o.items();
    if (Array.isArray(items)) show(items, keyboard);
    else void items.then((list) => ask === asked && b.isConnected && show(list, keyboard));
  };
  keepFocus(b);
  b.addEventListener('pointerdown', () => {
    if (menuOpen() && b.getAttribute('aria-expanded') === 'true') closeMenus();
    else open(false);
  });
  b.addEventListener('click', (ev) => {
    if (ev.detail === 0) open(true);
  });
  const sync = () => {
    const picture = o.picture?.();
    text.replaceChildren(picture ?? o.value());
    b.disabled = !o.enabled();
    b.title = o.title?.() ?? (picture ? o.value() : '');
    el.classList.toggle('off', b.disabled);
    warn?.sync();
  };
  sync();
  return { el, sync };
}

type Choice = { command: string; label?: string; picture?: () => Node };

export function choice(app: App, label: string, options: Choice[], more: { columns?: number; warning?: () => string } = {}): Control {
  const now = () => options.find((o) => stateOf(app, o.command)?.checked);
  return dropdown(app, {
    label,
    value: () => {
      const o = now();
      return o ? o.label ?? app.commands.label(o.command) : 'Mixed';
    },
    picture: () => now()?.picture?.(),
    columns: options.some((o) => o.picture) ? more.columns ?? options.length : undefined,
    warning: more.warning,
    items: () => options,
    enabled: () => options.some((o) => app.commands.enabled(o.command)),
  });
}

export function warning(app: App, text: () => string): Control {
  const b = make('button', 'ed-warn');
  b.type = 'button';
  b.append(icon('warning', 16));
  keepFocus(b);
  b.addEventListener('click', (ev) => openMenu(app, [{ note: text() }], { anchor: b.getBoundingClientRect(), owner: b, keyboard: ev.detail === 0, label: text() }));
  const sync = () => {
    const t = text();
    b.title = t;
    b.setAttribute('aria-label', t);
    b.style.visibility = t ? '' : 'hidden';
  };
  sync();
  return { el: b, sync };
}

export function numberLine(name: string, input: HTMLInputElement, unit: string): HTMLElement {
  const el = make('div', 'ed-line ed-num');
  const label = make('label', 'label', name);
  label.htmlFor = input.id;
  el.append(label, input);
  if (unit) el.append(make('span', 'unit', unit));
  return el;
}

type NumberOptions = {
  label: string;
  unit?: string;
  value(): number | null;
  enabled(): boolean;
  commit(value: number): unknown;
  min?: number;
  max?: number;
  step?: number;
  why?(): string;
  refuse?: boolean;
  same?: boolean;
};

export function numberField(app: App, o: NumberOptions): Control & { input: HTMLInputElement } {
  const input = numberInput(o.label, o.min ?? -Infinity, (by) => {
    const from = Number.isFinite(typed()) ? typed() : shown;
    if (from !== null) void commit(from + by * step);
  });
  input.id = `beeson-edit-num-${o.label.toLowerCase().replace(/\s+/g, '-')}`;
  const el = numberLine(o.label, input, o.unit ?? '');
  const step = o.step ?? 1;
  const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const round = (v: number) => Number((Math.round(v / step) * step).toFixed(digits));
  let shown: number | null = null;
  const show = (v: number | null) => {
    shown = v === null ? null : round(v);
    input.value = v === null ? '' : String(shown);
  };
  const commit = (v: number) => {
    const value = Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, round(v)));
    show(value);
    return Promise.resolve(o.commit(value)).catch((e) => app.fail(e));
  };
  const typed = () => parseNumber(input.value, o.unit ?? 'px');
  const flush = () => {
    if (input.disabled) return;
    const v = typed();
    const out = o.refuse && (round(v) < (o.min ?? -Infinity) || round(v) > (o.max ?? Infinity));
    if (Number.isFinite(v) && !out && round(v) !== shown) return commit(v);
    show(shown);
    return out ? false : undefined;
  };
  entering.set(input, {
    enter: flush,
    follow: () => {
      show(o.value());
      input.select();
    },
  });
  input.addEventListener('blur', flush);
  input.addEventListener('keydown', (ev) => {
    const history = ['edit.undo', 'edit.redo'].find((id) => {
      const c = app.commands.get(id);
      return c && keysOf(c, app.platform).some((k) => matches(ev, k, app.platform));
    });
    if (history && round(typed()) === shown) {
      ev.preventDefault();
      ev.stopPropagation();
      void app.commands.run(history).catch((e) => app.fail(e));
    } else if (history === 'edit.undo') {
      ev.preventDefault();
      ev.stopPropagation();
      show(shown);
      input.select();
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      if (o.same && !input.disabled && round(typed()) === shown) commit(typed());
      else flush();
      input.select();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      show(shown);
      input.blur();
    }
  });
  const sync = () => {
    const on = o.enabled();
    input.disabled = !on;
    el.classList.toggle('off', !on);
    if (o.why) el.title = on ? '' : o.why();
    if (document.activeElement === input) {
      const v = o.value();
      if (round(typed()) !== shown || v === null || round(v) === shown) return;
      const all = input.selectionStart === 0 && input.selectionEnd === input.value.length;
      show(v);
      if (all) input.select();
      return;
    }
    show(o.value());
  };
  sync();
  return { el, sync, flush, input };
}

export function chooserButton(sketch: () => SVGSVGElement, caption: string, value: () => string): Control {
  const el = make('div', 'ed-chooser');
  const thumb = make('div', 'thumb');
  const what = make('div', 'what');
  const name = make('span');
  what.append(make('span', '', caption), name);
  el.append(thumb, what);
  const sync = () => {
    thumb.replaceChildren(sketch());
    name.textContent = value();
  };
  sync();
  return { el, sync };
}
