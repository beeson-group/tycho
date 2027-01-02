import { deckChanges } from '../decks.ts';
import { slidesOf } from '../slides.ts';
import type { Client } from './client.ts';
import { make } from './dom.ts';
import { messageOf, type GitConflicts } from './history-types.ts';

export const CHANGES_CSS = `
.beeson-session-history .changes { flex: none; display: flex; flex-direction: column; padding: 0 14px 10px; border-bottom: 1px solid var(--ed-line); }
.beeson-session-history .list { display: flex; flex-direction: column; margin: 0 -14px 8px; max-height: 40vh; overflow: auto; overscroll-behavior: contain; }
.beeson-session-history .list:empty { display: none; }
.beeson-session-history .change { flex: none; display: grid; grid-template-columns: 73px minmax(0, 1fr) 14px; align-items: center; column-gap: 10px; width: 100%; margin: 0; padding: 4px 14px; border: 0; background: transparent; text-align: left; }
.beeson-session-history .change.file { grid-template-columns: minmax(0, 1fr) 14px; min-height: 26px; }
.beeson-session-history button.change:hover { background: var(--ed-hover); }
.beeson-session-history .change .pic { display: block; box-sizing: border-box; width: 73px; height: 41px; border-radius: 4px; background: var(--ed-canvas); box-shadow: 0 0 0 1px var(--ed-line); overflow: hidden; content-visibility: auto; }
.beeson-session-history .change .text { display: flex; flex-direction: column; min-width: 0; line-height: 17px; }
.beeson-session-history .change .name, .beeson-session-history .change .what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.beeson-session-history .change .what { color: var(--ed-muted); }
.beeson-session-history .kind { display: grid; place-items: center; height: 18px; color: var(--ed-changed); font-weight: 600; }
.beeson-session-history .kind[data-kind="A"] { color: var(--ed-added); }
.beeson-session-history .kind[data-kind="D"] { color: var(--ed-error); }
.beeson-session-history .kind[data-kind="C"] { color: var(--ed-guide); }
.beeson-session-history .kind[data-kind="picked"] { color: var(--ed-muted); }
.beeson-session-history input.message { box-sizing: border-box; width: 100%; height: 30px; margin: 0 0 8px; padding: 0 8px; border: 1px solid var(--ed-control-line); border-radius: 6px; background: var(--ed-control); color: var(--ed-text); font: 16px/1.3 var(--ed-font); }
@media (pointer: fine) { .beeson-session-history input.message { font-size: 12px; } }
.beeson-session-history input.message::placeholder { color: var(--ed-muted); opacity: 1; }
.beeson-session-history input.message:disabled { opacity: 0.6; }
.beeson-session-history button.go { display: grid; place-items: center; box-sizing: border-box; width: 100%; height: 30px; padding: 0 10px; border: 0; border-radius: 6px; background: var(--ed-ink); color: var(--ed-on-ink); font-weight: 600; }
.beeson-session-history button.go:not(:disabled):hover { opacity: 0.9; }
.beeson-session-history button.go:disabled { opacity: 0.45; }
.beeson-session-history button.go[aria-busy="true"] { cursor: progress; }
.beeson-session-history .line { height: 18px; margin: 6px 0 0; color: var(--ed-guide); line-height: 18px; text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.beeson-session-history .line.error { color: var(--ed-error); }
@media (pointer: coarse) { .beeson-session-history :is(input.message, button.go) { height: 40px; } }
`;

export type ChangeKind = 'M' | 'A' | 'D' | 'C';
export type Change = { kind: ChangeKind; number: number; title: string; slide: number; text: string; picked?: boolean };
export type Changes = { slides: Change[]; files: { path: string; kind: ChangeKind }[] };

export const messageFor = ({ slides, files }: Changes): string => messageOf(slides.map((c) => c.number), files.map((f) => f.path));

const WAIT = 700;
const PICTURE = 73;

const parser = document.createElement('template');

export function titleOf(slide: string): string {
  const heading = /<h([1-6])\b[^>]*>([^]*?)<\/h\1\s*>/i.exec(slide)?.[2] ?? '';
  parser.innerHTML = heading;
  return (parser.content.textContent ?? '').replace(/\s+/g, ' ').trim();
}

const idle = (fn: () => void): void => {
  if ('requestIdleCallback' in window) requestIdleCallback(fn, { timeout: 2000 });
  else setTimeout(fn, 50);
};

export type State = { label: string; line: string; error?: boolean; message?: string; run: ((message: string) => Promise<boolean | void>) | null; opens?: boolean; typed: boolean };

export class ChangesBox {
  readonly el = make('div', 'changes');
  readonly message = make('input', 'message');
  readonly go = make('button', 'go');
  private readonly line = make('p', 'line');
  private readonly list = make('div', 'list');
  private readonly client: Client;
  private readonly open: (c: Change) => void;
  private readonly rows = new Map<string, { el: HTMLElement; text: string; pic: HTMLElement | null }>();
  private readonly due = new Set<string>();
  private copies: ReturnType<Client['shell']['comments']['pictures']> | null = null;
  private timer = 0;
  private read = '';
  private base: string | null = null;
  private readonly shown = new Map<string, Change>();
  private state: State = { label: 'Commit and Sync', line: '', run: null, typed: false };
  private busy = false;
  on = false;
  linked = false;
  outside = false;
  changed = () => {};

  constructor(client: Client, open: (c: Change) => void, fail: (title: string, e: unknown) => void) {
    this.client = client;
    this.open = open;
    this.go.type = 'button';
    this.message.type = 'text';
    this.message.setAttribute('aria-label', 'Commit message');
    this.line.setAttribute('role', 'status');
    this.go.addEventListener('click', () => void this.press(fail));
    this.message.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' || ev.isComposing) return;
      ev.preventDefault();
      void this.press(fail);
    });
    this.el.append(this.list, this.message, this.go, this.line);
  }

  private async press(fail: (title: string, e: unknown) => void): Promise<void> {
    const { run, label, message, opens } = this.state;
    if (run && opens) return void run('');
    if (!run || this.busy) return;
    this.busy = true;
    this.go.setAttribute('aria-busy', 'true');
    const typed = this.message.value;
    try {
      const unmerged = await run(typed.trim() || (this.state.typed ? this.message.placeholder : ''));
      if (this.message.value === typed && !(message && unmerged)) this.message.value = '';
    } catch (e) {
      fail(label, e);
    } finally {
      this.busy = false;
      this.go.removeAttribute('aria-busy');
      this.update();
    }
  }

  setBase(text: string | null): void {
    if (text === this.base) return;
    this.base = text;
    this.read = '';
  }

  soon(): void {
    clearTimeout(this.timer);
    this.timer = 0;
    if (this.on) this.timer = window.setTimeout(() => idle(() => this.update()), WAIT);
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  slides: Change[] = [];

  private update(): void {
    if (this.count()) this.changed();
  }

  count(): boolean {
    if (this.busy && this.linked) return false;
    const text = this.client.snapshot()?.mine;
    if (!this.on || text === undefined || this.base === null || text === this.read) return false;
    this.read = text;
    const was = slidesOf(this.base), now = slidesOf(text);
    const { slides, outside } = deckChanges(this.base, text, was, now);
    this.outside = outside;
    this.slides = slides.map((c) => {
      const body = c.after >= 0 ? text.slice(now[c.after].start, now[c.after].end) : this.base!.slice(was[c.before].start, was[c.before].end);
      return { kind: c.kind, number: c.number, title: titleOf(body), slide: c.after, text: body };
    });
    return true;
  }

  conflicts(c: GitConflicts, picks: ReadonlyMap<number, unknown>): Change[] {
    const text = this.client.snapshot()?.mine ?? '';
    const slides = slidesOf(text);
    return c.slides.map(({ slide: other, number }) => {
      const slide = slides.findIndex((s) => s.number === number);
      const body = slide < 0 ? '' : text.slice(slides[slide].start, slides[slide].end);
      return { kind: 'C', number, title: titleOf(body), slide, text: body, picked: picks.has(other) };
    });
  }

  render(changes: Changes, state: State): void {
    this.state = state;
    const some = changes.slides.length + changes.files.length > 0;
    const message = state.message ?? (some ? messageFor(changes) : 'No changes');
    if (this.message.placeholder !== message) this.message.placeholder = message;
    const off = !state.run || this.client.readOnly;
    if (this.message.disabled !== off) this.message.disabled = off;
    if (this.go.textContent !== state.label) this.go.textContent = state.label;
    this.go.disabled = !state.run || this.client.readOnly;
    this.go.title = this.client.readOnly ? 'View only' : '';
    if (this.line.textContent !== state.line) this.line.textContent = this.line.title = state.line;
    this.line.classList.toggle('error', !!state.error);
    const used = new Set<string>();
    this.shown.clear();
    const nodes = [
      ...changes.slides.map((c) => {
        let key = `${c.kind}:${c.number}:${c.slide < 0 ? c.title : ''}`;
        while (used.has(key)) key += ':';
        used.add(key);
        this.shown.set(key, c);
        return this.slideRow(key, c);
      }),
      ...changes.files.map((f) => {
        const key = `${f.kind}:${f.path}`;
        used.add(key);
        return this.fileRow(key, f.path, f.kind);
      }),
    ];
    for (const key of this.rows.keys()) if (!used.has(key)) this.rows.delete(key);
    if (nodes.length !== this.list.children.length || nodes.some((n, i) => this.list.children[i] !== n)) {
      const focused = document.activeElement instanceof HTMLElement && this.list.contains(document.activeElement) ? document.activeElement : null;
      this.list.replaceChildren(...nodes);
      focused?.focus();
    }
    this.pictures();
  }

  private slideRow(key: string, c: Change): HTMLElement {
    const row = this.rows.get(key);
    if (row) {
      if (row.text !== c.text) {
        row.text = c.text;
        this.due.add(key);
        const title = row.el.querySelector('.what')!;
        if (title.textContent !== c.title) title.textContent = c.title;
      }
      this.mark(row.el.querySelector<HTMLElement>('.kind')!, c);
      return row.el;
    }
    const el = make('button', 'change');
    el.type = 'button';
    const [pic, text, kind] = [make('span', 'pic'), make('span', 'text'), make('span', 'kind')];
    this.mark(kind, c);
    text.append(make('span', 'name', `Slide ${c.number}`), make('span', 'what', c.title));
    el.append(pic, text, kind);
    el.addEventListener('click', () => {
      const now = this.shown.get(key);
      if (now) this.open(now);
    });
    this.rows.set(key, { el, text: c.text, pic });
    this.due.add(key);
    return el;
  }

  private mark(el: HTMLElement, { kind, picked }: Change): void {
    const mark = picked ? 'picked' : kind;
    if (el.dataset.kind === mark) return;
    el.dataset.kind = mark;
    el.replaceChildren(picked ? this.client.shell.icon('check', 14) : kind);
  }

  private fileRow(key: string, path: string, kind: ChangeKind): HTMLElement {
    const row = this.rows.get(key);
    if (row) return row.el;
    const el = make('div', 'change file');
    const mark = make('span', 'kind', kind);
    mark.dataset.kind = kind;
    const name = make('span', 'name', path);
    name.title = path;
    el.append(name, mark);
    this.rows.set(key, { el, text: '', pic: null });
    return el;
  }

  private pictures(): void {
    if (!this.on) return;
    const { slides, comments } = this.client.shell;
    const all = slides.all();
    const hosts = new Map<Element, HTMLElement>();
    for (const [key, c] of this.shown) {
      const slide = all[c.slide];
      const pic = this.rows.get(key)?.pic;
      if (!pic || !slide || !slides.row(slide)) continue;
      hosts.set(slide, pic);
      this.due.delete(key);
    }
    this.copies ??= comments.pictures(this.list, PICTURE);
    this.copies.setHosts(hosts);
    this.drawRest();
  }

  private drawRest(): void {
    if (!this.on || !this.due.size) return;
    idle(() => {
      const [key] = this.due;
      if (key === undefined || !this.on) return;
      this.due.delete(key);
      const row = this.rows.get(key);
      const change = this.shown.get(key);
      if (row?.pic?.isConnected && change) {
        const { slides } = this.client.shell;
        let el: Element | null = change.slide >= 0 ? (slides.all()[change.slide] ?? null) : null;
        if (!el) {
          parser.innerHTML = change.text;
          el = parser.content.firstElementChild;
        }
        if (el) slides.picture(row.pic, el, PICTURE);
      }
      this.drawRest();
    });
  }
}
