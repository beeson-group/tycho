import type { App, Platform, Region } from './app.ts';
import { shownOnPoster, isPoster } from './poster.ts';
import { display, fallback, matches, type KeyEvent } from './keymap.ts';

export type Context = 'element' | 'text' | 'canvas' | 'slide' | 'navigator';

export type Command = {
  id: string;
  label: string | ((app: App) => string);
  keys?: { mac?: string[]; other?: string[] };
  keyArg?: string;
  in?: Region[];
  inText?: boolean | Platform[];
  menu?: { bar: string; group: string; order: number; submenu?: string };
  toolbar?: { group: string; order: number; icon: string; label?: string; split?: string };
  context?: Context[];
  listedAs?(app: App): string;
  runsAs?(app: App): string;
  enabled?(app: App): boolean;
  checked?(app: App): boolean | null;
  run(app: App, arg?: unknown): void | Promise<void>;
  undoable?: boolean;
  undo?: string;
  why?(app: App): string | null;
};

export type CommandState = { id: string; label: string; enabled: boolean; checked: boolean | null; why?: string };

export type Group = { group: string; commands: Command[] };

export const DEFAULT_REGIONS: Region[] = ['canvas', 'navigator'];

export const OUTSIDE_DIALOGS: Region[] = ['canvas', 'text', 'field', 'navigator', 'notes', 'inspector'];
export const EVERYWHERE: Region[] = [...OUTSIDE_DIALOGS, 'dialog'];

const HELD = ['Mod+D', 'Mod+O', 'Mod+Shift+S'];

const CLIPBOARD_KEYS: Record<string, string[]> = { 'edit.cut': ['Mod+X'], 'edit.copy': ['Mod+C'], 'edit.paste': ['Mod+V'] };

export const CLIPBOARD_REGIONS: Region[] = ['canvas', 'inspector'];

const VIEWS = new RegExp([
  '^(zoom|toolbar|navigate|help)\\.',
  '^view\\.(?!steps$)',
  '^selection\\.(?!editText$)',
  '^find\\.(?!replace)',
  '^play\\.(?!rehearse$|clearTimings$)',
  '^table\\.(select|extend)',
  '^file\\.(present|presentStart|print|history|save|export\\..+)$',
  '^(edit\\.(copy|spelling)|slide\\.(copy|selectAll|previewTransition))$',
  '^(preview\\.(slide|steps|backdrop|selectBackdrop)|backdrop\\.(preview|select)|insert\\.comment|picture\\.save|dialog\\.close)$',
].join('|'));

const VIEW_ONLY = 'View only';

export function boundKeys(c: Command, platform: Platform): string[] {
  return c.keys?.[platform] ?? [];
}

export function keysOf(c: Command, platform: Platform): string[] {
  return [...new Set(c.keys?.[platform] ?? CLIPBOARD_KEYS[c.id] ?? [])];
}

export function isPlain(value: string): boolean {
  return !/(^|\+)(Mod|Ctrl|Alt|Meta)\+/.test(value) && !/^(Shift\+)?F\d+$/.test(value);
}

const orderOf = (c: Command, place: 'menu' | 'toolbar'): number => c[place]?.order ?? 0;

function grouped(list: Command[], place: 'menu' | 'toolbar'): Group[] {
  const groups = new Map<string, Command[]>();
  for (const c of [...list].sort((a, b) => orderOf(a, place) - orderOf(b, place))) {
    const name = c[place]?.group ?? '';
    groups.set(name, [...(groups.get(name) ?? []), c]);
  }
  return [...groups].map(([group, commands]) => ({ group, commands }));
}

export class Commands {
  private readonly app: App;
  private readonly byId = new Map<string, Command>();

  constructor(app: App) {
    this.app = app;
  }

  define(command: Command): Command {
    if (this.byId.has(command.id)) throw new Error(`the command ${command.id} is defined twice`);
    this.byId.set(command.id, command);
    return command;
  }

  extend(command: Command): Command {
    const known = this.byId.get(command.id);
    return known ? Object.assign(known, command) : this.define(command);
  }

  get(id: string): Command | undefined {
    return this.byId.get(id);
  }

  list(): Command[] {
    const all = [...this.byId.values()];
    return isPoster() ? all.filter((c) => shownOnPoster(c.id)) : all;
  }

  label(id: string): string {
    const c = this.byId.get(id);
    if (!c) return id;
    return typeof c.label === 'function' ? c.label(this.app) : c.label;
  }

  private readonly vetoes: ((app: App, c: Command, ev?: KeyboardEvent) => boolean)[] = [];

  veto(check: (app: App, c: Command, ev?: KeyboardEvent) => boolean): void {
    this.vetoes.push(check);
  }

  private readonly interceptors: ((ev: KeyboardEvent) => boolean)[] = [];

  intercept(take: (ev: KeyboardEvent) => boolean): void {
    this.interceptors.push(take);
  }

  intercepted(ev: KeyboardEvent): boolean {
    return this.interceptors.some((take) => take(ev));
  }

  private readonly refusals: ((app: App, c: Command, arg?: unknown) => boolean)[] = [];

  refuse(check: (app: App, c: Command, arg?: unknown) => boolean): void {
    this.refusals.push(check);
  }

  private viewOnly(c: Command): boolean {
    return this.app.readOnly && !VIEWS.test(c.id);
  }

  refused(id: string, arg?: unknown): boolean {
    const c = this.byId.get(id);
    return !!c && (this.viewOnly(c) || this.refusals.some((r) => r(this.app, c, arg)));
  }

  applies(id: string): boolean {
    const c = this.byId.get(id);
    return !!c && (!isPoster() || shownOnPoster(id)) && (c.enabled?.(this.app) ?? true);
  }

  enabled(id: string, ev?: KeyboardEvent): boolean {
    const c = this.byId.get(id);
    return !!c && !this.viewOnly(c) && this.applies(id) && !this.vetoes.some((v) => v(this.app, c, ev));
  }

  state(id: string): CommandState {
    const c = this.byId.get(id);
    if (!c) throw new Error(`there is no command ${id}`);
    const enabled = this.enabled(id);
    const why = enabled ? null : this.viewOnly(c) ? VIEW_ONLY : c.why?.(this.app);
    return { id, label: this.label(id), enabled, checked: c.checked?.(this.app) ?? null, ...(why ? { why } : {}) };
  }

  async run(id: string, arg?: unknown, ev?: KeyboardEvent): Promise<void> {
    const c = this.byId.get(id);
    if (!c) throw new Error(`there is no command ${id}`);
    if (!this.enabled(id, ev) || this.refused(id, arg)) return;
    try {
      if (c.undoable) await this.app.history.transact(c.undo ?? this.label(c.runsAs?.(this.app) ?? id), () => c.run(this.app, arg));
      else await c.run(this.app, arg);
    } finally {
      this.app.emit('command');
    }
  }

  listed(id: string): Command | undefined {
    const c = this.byId.get(id);
    return (c?.listedAs && this.byId.get(c.listedAs(this.app))) || c;
  }

  bound(id: string, region: Region): boolean {
    const c = this.listed(id);
    return !!c && boundKeys(c, this.app.platform).length > 0 && this.within(c, region);
  }

  private typedIn(c: Command, region: Region): boolean {
    const inText = c.inText === true || (Array.isArray(c.inText) && c.inText.includes(this.app.platform));
    return region === 'text' && inText && !(c.in ?? DEFAULT_REGIONS).includes(region);
  }

  private within(c: Command, region: Region): boolean {
    return this.typedIn(c, region) || (c.in ?? DEFAULT_REGIONS).includes(region);
  }

  keysFor(c: Command | undefined, arg?: unknown): string[] {
    return c && (c.keyArg === undefined || arg === undefined || arg === c.keyArg) ? keysOf(c, this.app.platform) : [];
  }

  shortcuts(id: string, arg?: unknown): string[] {
    return this.keysFor(this.listed(id), arg).map((k) => display(k, this.app.platform));
  }

  forKey(ev: KeyboardEvent, region: Region, plain = true): Command | undefined {
    const platform = this.app.platform;
    const types = (k: string) => (region === 'text' || region === 'notes') && isPlain(k) && k.split('+').at(-1)!.length === 1;
    const find = (e: KeyEvent) => this.list().find((c) => {
      const typed = this.typedIn(c, region);
      return this.within(c, region) &&
        boundKeys(c, platform).some((k) => (plain || !isPlain(k)) && !(typed && isPlain(k)) && !types(k) && matches(e, k, platform)) &&
        this.enabled(c.id, ev);
    });
    const editable = region === 'text' || region === 'notes' || (document.activeElement as HTMLElement | null)?.isContentEditable === true;
    const cocoa = platform === 'mac' && editable && ev.ctrlKey && !ev.metaKey && /^[abdefhklnoptvy]$/i.test(ev.key);
    const alt = cocoa ? null : fallback(ev, platform);
    return find(ev) ?? (alt ? find(alt) : undefined);
  }

  held(ev: KeyEvent): boolean {
    return HELD.some((k) => matches(ev, k, this.app.platform));
  }

  forToolbar(): Group[] {
    return grouped(this.list().filter((c) => c.toolbar), 'toolbar');
  }

  forContext(kind: Context): Command[] {
    return this.list().filter((c) => c.context?.includes(kind));
  }
}

export function installKeys(app: App): void {
  app.commands.define({
    id: 'math.openFocused',
    label: 'Edit Formula…',
    keys: { mac: ['Enter', 'Space'], other: ['Enter', 'Space'] },
    in: ['canvas', 'text'],
    enabled: (a) => !a.math.isOpen() && !!focusedFormula(a),
    run: (a) => a.math.open(focusedFormula(a) as Element),
  });
  app.commands.define({
    id: 'dialog.close',
    label: (a) => (a.files.askShown() ? 'Cancel' : 'Close'),
    keys: { mac: ['Escape'], other: ['Escape'] },
    in: ['dialog'],
    enabled: (a) => a.files.problemsShown() || a.files.askShown() || a.math.isOpen(),
    run: (a) => {
      if (a.files.problemsShown()) a.files.closeProblems();
      else if (a.files.askShown()) a.files.cancelAsk();
      else a.math.close();
    },
  });
  window.addEventListener('keydown', (ev) => {
    if (app.commands.intercepted(ev)) return void ev.stopImmediatePropagation();
    if (ev.isComposing || ev.keyCode === 229) return;
    const own = (document.activeElement as Element | null)?.closest?.('[data-own-keys]')?.getAttribute('data-own-keys');
    const alt = own ? fallback(ev, app.platform) : null;
    if (own?.split(' ').some((k) => matches(ev, k, app.platform) || (!!alt && matches(alt, k, app.platform)))) return;
    const region = app.region();
    const active = document.activeElement;
    const onBar = region === 'canvas' && active instanceof Element && active !== document.body && active !== document.documentElement && !active.closest('.reveal, .beeson-handle');
    const command = app.commands.forKey(ev, region, !onBar);
    if (!command && app.commands.held(ev)) ev.preventDefault();
    if (!command) return;
    ev.preventDefault();
    ev.stopPropagation();
    void app.commands.run(command.id, undefined, ev).catch((e) => app.fail(e));
  }, true);
}

function focusedFormula(app: App): Element | null {
  const active = document.activeElement;
  return active instanceof Element && active.matches('mjx-container') && app.hostOf(active) ? active : null;
}
