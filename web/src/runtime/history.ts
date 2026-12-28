import { icon } from './icons.js';
import { historyKey } from './readouts.js';
import { partStyle } from './tokens.js';

/**
 * An action of a page, given to {@link PageHistory.record}. `undo` brings back the state before the action and `redo` the state after it.
 * Both states include the results computed by the action, hence these results are not computed again.
 */
export interface HistoryEntry {
  /** The scope of the action, e.g. `sketch` for an action in a panel with a sketch, or none for an action of the page. */
  scope?: string;
  /** The name of the action, e.g. the label of its control. */
  label: string;
  undo(): void;
  redo(): void;
}

/** The options of `tycho.history.create`. */
export interface HistoryOptions {
  /** The element around the controls of the page, by default the body. Pointer and key gestures inside it are folded into one action each. */
  root?: Element;
  /** The count of actions that are kept, by default 100. */
  depth?: number;
  /** The count of the newest actions that are given an entry in the history of the browser, by default 30. Back undoes these actions. */
  backDepth?: number;
}

/** A gesture opened by {@link PageHistory.gesture}. The actions recorded until `end` is called are folded into one. */
export interface Gesture {
  end(entry?: Pick<HistoryEntry, 'undo' | 'redo'>): void;
}

/** The parts of `window` that a {@link PageHistory} uses to tie its actions to the Back and Forward buttons of the browser. */
export interface BrowserWindow {
  history: {
    state: unknown;
    pushState(state: unknown, title: string): void;
    replaceState(state: unknown, title: string): void;
    go(delta: number): void;
    scrollRestoration?: string;
  };
  addEventListener(type: string, listener: (ev: Event) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (ev: Event) => void, capture?: boolean): void;
  setTimeout(run: () => void, ms: number): number;
  clearTimeout(handle: number): void;
}

interface Part {
  scope: string | undefined;
  label: string;
  undo: () => void;
  redo: () => void;
}

interface Kept {
  parts: Part[];
}

interface Open {
  kept: Kept | null;
  scope: string | undefined;
  label: string;
}

const DEPTH = 100;
const BACK_DEPTH = 30;
const BURST_IDLE = 500;
const STEP_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);
const TEXT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week', '']);
const live = new Set<PageHistory>();
const shown = new Set<TychoHistoryButtonsElement>();

function numberOf(state: unknown): number | null {
  const n = (state as { tychoUndo?: unknown } | null)?.tychoUndo;
  return typeof n === 'number' ? n : null;
}

function scopeOf(kept: Kept): string | undefined {
  const first = kept.parts[0]!.scope;
  return kept.parts.every((p) => p.scope === first) ? first : undefined;
}

function composedParent(node: Node): Node | null {
  return node.parentNode ?? (node as ShadowRoot).host ?? null;
}

function covers(root: Node, node: Node): boolean {
  for (let x: Node | null = node; x !== null; x = composedParent(x)) if (x === root) return true;
  return false;
}

function typesText(target: EventTarget | undefined): boolean {
  const e = target as HTMLElement | undefined;
  if (e === undefined || e.tagName === undefined) return false;
  if (e.isContentEditable || e.tagName === 'TEXTAREA') return true;
  return e.tagName === 'INPUT' && TEXT_TYPES.has((e as HTMLInputElement).type ?? '');
}

export function pageHistory(node: Node): PageHistory | null {
  for (const h of live) if (h.root !== null && covers(h.root, node)) return h;
  return null;
}

/**
 * The undo history of a page, made by `tycho.history.create`. Each change made through a control of the page is recorded as one action
 * with {@link record}, and {@link undo} and {@link redo} step through the actions. A new action drops every action that {@link redo} would bring back.
 *
 * An action may belong to a scope, e.g. `sketch` for a panel with a sketch, marked by `data-undo-scope="sketch"`. The scope of such a panel is
 * selected by a pointerdown or a focus inside it, and the page is selected again by a pointerdown elsewhere or by Escape. Cmd+Z and Cmd+Shift+Z on
 * macOS, and Ctrl+Z, Ctrl+Shift+Z, and Ctrl+Y elsewhere, undo and redo in the selected scope. In a scope, the newest action of the scope is undone.
 * For the page, the newest action of any scope is undone. In a text field, the text is undone by the browser.
 *
 * The actions recorded from a pointerdown inside the root to its pointerup are folded into one action. So are the actions recorded during a burst
 * of arrow keys, which ends after 500 ms without a key. When two folded actions have the same label, the `undo` of the first and the `redo` of the
 * last are kept.
 *
 * Each of the newest actions is given an entry in the history of the browser. Back undoes in the page scope and Forward redoes. Once no action is
 * left, the page is left by Back. The event `change` is sent after each change of the history.
 *
 * When a link that differs in its fragment is opened in the page, the browser itself makes an entry. This entry is given to the next action, e.g.
 * to the opening of the object in the link, so that the action and the change of the address are undone by one Back. An undo or a redo brings back the
 * page as it was at an address. The event `hashchange` of this address is therefore not passed to the listeners added after the history was made,
 * which would open the link again.
 */
export class PageHistory extends EventTarget {
  /** The element around the controls of the page, or null without a document. */
  readonly root: Element | null;
  private readonly depth: number;
  private readonly backDepth: number;
  private readonly win: BrowserWindow | null;
  private done: Kept[] = [];
  private undone: Kept[] = [];
  private open: Open | null = null;
  private burst = 0;
  private selected: string | null = null;
  private at = 0;
  private ahead = 0;
  private wanted = 0;
  private loadedAt = 0;
  private going = false;
  private moving = false;
  private linked = false;
  private stepped = false;
  private pushes = 0;
  private readonly listeners: [EventTarget, string, (ev: Event) => void, boolean][] = [];

  constructor(options: HistoryOptions = {}, win: BrowserWindow | null = null) {
    super();
    this.root = options.root ?? null;
    this.depth = options.depth ?? DEPTH;
    this.backDepth = options.backDepth ?? BACK_DEPTH;
    this.win = win;
    live.add(this);
    if (win !== null) this.bindBrowser(win);
    if (this.root !== null) this.bindRoot(this.root);
    for (const b of shown) b.rebind();
  }

  /** The scope selected by the last pointerdown, focus, or Escape, or null for the page. */
  get scope(): string | null {
    return this.selected;
  }

  /** Records an action. Inside an open gesture, the action is folded into the action of the gesture. */
  record(entry: HistoryEntry): void {
    const part: Part = { scope: entry.scope, label: entry.label, undo: entry.undo, redo: entry.redo };
    const open = this.open;
    if (open?.kept != null && this.done.at(-1) === open.kept) {
      const last = open.kept.parts.at(-1)!;
      if (last.label === part.label && last.scope === part.scope) last.redo = part.redo;
      else open.kept.parts.push(part);
      this.changed();
      return;
    }
    const kept: Kept = { parts: [part] };
    if (open !== null) open.kept = kept;
    this.done.push(kept);
    if (this.done.length > this.depth) this.done.shift();
    this.undone = [];
    this.pushEntry();
    this.changed();
  }

  /** Opens a gesture, e.g. at the start of a drag, and ends the gesture opened before. The actions recorded until its `end` are folded into one. */
  gesture(scope?: string, label = ''): Gesture {
    this.endGesture();
    const open: Open = { kept: null, scope, label };
    this.open = open;
    return {
      end: (entry) => {
        if (entry !== undefined && this.open === open) this.record({ scope: open.scope, label: open.label, undo: entry.undo, redo: entry.redo });
        if (this.open === open) this.endGesture();
      },
    };
  }

  /** Whether an action can be undone or redone in `scope`, or for the page without a scope. */
  can(change: 'undo' | 'redo', scope?: string | null): boolean {
    return this.find(change === 'undo' ? this.done : this.undone, scope) >= 0;
  }

  /** Undoes the newest action of `scope`, or of the page without a scope. Returns whether an action was undone. */
  undo(scope?: string | null): boolean {
    return this.step('undo', scope, true);
  }

  /** Redoes the action undone last in `scope`, or for the page without a scope. Returns whether an action was redone. */
  redo(scope?: string | null): boolean {
    return this.step('redo', scope, true);
  }

  /** Removes the listeners of the history. Afterward, actions are still recorded, but keys, Back, and Forward are ignored. */
  dispose(): void {
    this.endGesture();
    for (const [target, type, listener, capture] of this.listeners) target.removeEventListener(type, listener, capture);
    this.listeners.length = 0;
    live.delete(this);
    for (const b of shown) b.rebind();
  }

  private find(list: Kept[], scope: string | null | undefined): number {
    if (scope == null) return list.length - 1;
    for (let i = list.length - 1; i >= 0; i--) if (scopeOf(list[i]!) === scope) return i;
    return -1;
  }

  private step(change: 'undo' | 'redo', scope: string | null | undefined, moveBrowser: boolean): boolean {
    this.endGesture();
    const [from, to] = change === 'undo' ? [this.done, this.undone] : [this.undone, this.done];
    const i = this.find(from, scope);
    if (i < 0) return false;
    const [kept] = from.splice(i, 1);
    if (change === 'undo') for (const p of [...kept!.parts].reverse()) p.undo();
    else for (const p of kept!.parts) p.redo();
    to.push(kept!);
    if (moveBrowser) this.followBrowser(change);
    this.changed();
    return true;
  }

  private endGesture(): void {
    this.open = null;
    if (this.burst !== 0) this.win?.clearTimeout(this.burst);
    this.burst = 0;
  }

  private changed(): void {
    this.dispatchEvent(new Event('change'));
  }

  private pushEntry(): void {
    if (this.win === null) return;
    this.flushGo();
    if (this.moving) {
      this.pushes += 1;
      return;
    }
    if (!this.linked && this.wanted - this.loadedAt >= this.backDepth) return;
    const { history } = this.win;
    const next = this.at + 1;
    try {
      if (this.linked) this.numberEntry(next);
      else {
        if (numberOf(history.state) === null) this.numberEntry(this.at);
        history.pushState({ tychoUndo: next }, '');
      }
      this.at = next;
    } catch {}
    this.linked = false;
    this.ahead = this.wanted = this.at;
  }

  private numberEntry(n: number): void {
    const { history } = this.win!;
    history.replaceState({ ...(history.state as object | null), tychoUndo: n }, '');
  }

  private followBrowser(change: 'undo' | 'redo'): void {
    if (this.win === null) return;
    if (change === 'undo') {
      if (this.pushes > 0) {
        this.pushes -= 1;
        return;
      }
      if (this.wanted === this.loadedAt) return;
      this.wanted -= 1;
    } else if (this.wanted < this.ahead) this.wanted += 1;
    else return this.pushEntry();
    if (this.going) return;
    this.going = true;
    queueMicrotask(() => this.flushGo());
  }

  private flushGo(): void {
    if (!this.going || this.win === null) return;
    this.going = false;
    this.travel();
  }

  private travel(): void {
    if (this.moving || this.win === null) return;
    if (this.wanted !== this.at) {
      this.moving = true;
      this.win.history.go(this.wanted - this.at);
      return;
    }
    for (; this.pushes > 0 && !this.moving; this.pushes--) this.pushEntry();
  }

  private bindBrowser(win: BrowserWindow): void {
    const n = numberOf(win.history.state);
    if (n === null) this.numberEntry(0);
    else this.at = this.ahead = this.wanted = this.loadedAt = n;
    if (win.history.scrollRestoration !== undefined) win.history.scrollRestoration = 'manual';
    this.listen(win as unknown as EventTarget, 'popstate', (ev) => this.popped((ev as PopStateEvent).state));
    this.listen(win as unknown as EventTarget, 'hashchange', (ev) => this.stepped && ev.stopImmediatePropagation());
  }

  private popped(state: unknown): void {
    if (this.win === null) return;
    const n = numberOf(state);
    this.linked = n === null;
    this.stepped = n !== null && (this.moving || n !== this.wanted);
    if (n === null) {
      try {
        this.numberEntry(this.wanted);
      } catch {}
      if (!this.moving) this.ahead = this.wanted;
      return;
    }
    if (this.going) this.flushGo();
    this.ahead = Math.max(this.ahead, n);
    if (this.moving) {
      this.moving = false;
      this.at = n;
      return this.travel();
    }
    let page = this.wanted;
    for (; page > n; page--) {
      if (!this.step('undo', null, false)) {
        this.at = this.wanted = n;
        this.win.history.go(-1);
        return;
      }
    }
    for (; page < n; page++) if (!this.step('redo', null, false)) break;
    this.at = n;
    this.wanted = page;
    this.travel();
  }

  private listen(target: EventTarget, type: string, listener: (ev: Event) => void, capture = false): void {
    target.addEventListener(type, listener, capture);
    this.listeners.push([target, type, listener, capture]);
  }

  private bindRoot(root: Element): void {
    const view = this.win as unknown as EventTarget | null;
    const scoped = (ev: Event): string | null => {
      for (const n of ev.composedPath()) {
        const s = (n as Element).getAttribute?.('data-undo-scope');
        if (s != null) return s;
      }
      return null;
    };
    this.listen(
      root,
      'pointerdown',
      (ev) => {
        this.selected = scoped(ev);
        this.gesture(this.selected ?? undefined);
      },
      true,
    );
    this.listen(root, 'focusin', (ev) => (this.selected = scoped(ev)), true);
    this.listen(root, 'keydown', (ev) => this.stepKey(ev as KeyboardEvent), true);
    if (view === null) return;
    const ended = () => {
      if (this.burst === 0) this.endGesture();
    };
    this.listen(view, 'pointerup', ended);
    this.listen(view, 'pointercancel', ended);
    this.listen(view, 'keydown', (ev) => this.useKey(ev as KeyboardEvent));
  }

  private stepKey(ev: KeyboardEvent): void {
    if (ev.key === 'Escape') this.selected = null;
    if (!STEP_KEYS.has(ev.key) || ev.metaKey || ev.ctrlKey || ev.altKey || this.win === null) return;
    if (this.burst === 0) this.gesture(this.selected ?? undefined);
    else this.win.clearTimeout(this.burst);
    this.burst = this.win.setTimeout(() => {
      this.burst = 0;
      this.endGesture();
    }, BURST_IDLE);
  }

  private useKey(ev: KeyboardEvent): void {
    const change = historyKey(ev.key, ev.ctrlKey, ev.metaKey, ev.shiftKey, ev.altKey);
    if (change === null || ev.defaultPrevented || typesText(ev.composedPath()[0])) return;
    if (this.step(change, this.selected, true)) ev.preventDefault();
  }
}

export function create(options: HistoryOptions = {}): PageHistory {
  const win = typeof window === 'undefined' ? null : (window as unknown as BrowserWindow);
  const root = options.root ?? (typeof document === 'undefined' ? undefined : document.body);
  return new PageHistory({ ...options, root }, win);
}

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;
const BUTTON = 28;

const CSS = `
:host { display: inline-flex; gap: 4px; vertical-align: middle; }
:host([hidden]) { display: none; }
button { display: grid; place-items: center; box-sizing: border-box; width: ${BUTTON}px; height: ${BUTTON}px; margin: 0; padding: 0; border: 1px solid var(--line);
  border-radius: 4px; background: var(--surface); color: var(--fg); font: inherit; cursor: pointer; touch-action: manipulation; }
button:hover:not(:disabled) { background: var(--raised); }
button:disabled { color: var(--dim); cursor: default; }
button:focus-visible { outline: 2px solid var(--highlight); outline-offset: -2px; }
svg.i { width: 16px; height: 16px; }
`;

/**
 * The undo and redo buttons of a page, `<tycho-history-buttons>`, for the page scope of a {@link PageHistory}. The history in {@link history} is
 * used, by default the history whose root is around the element. Each button is disabled while nothing can be undone or redone. The buttons are
 * placed in the header of the control column, left of Send and Save.
 */
export class TychoHistoryButtonsElement extends Base {
  private readonly buttons: Record<'undo' | 'redo', HTMLButtonElement> | null = null;
  private given: PageHistory | null = null;
  private bound: PageHistory | null = null;
  private readonly sync = () => this.syncButtons();

  constructor() {
    super();
    if (typeof document === 'undefined') return;
    const root = this.attachShadow({ mode: 'open' });
    const make = (change: 'undo' | 'redo', label: string) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.name = change;
      b.title = label;
      b.setAttribute('aria-label', label);
      b.disabled = true;
      b.append(icon(change));
      b.addEventListener('click', () => this.bound?.[change]());
      return b;
    };
    this.buttons = { undo: make('undo', 'Undo'), redo: make('redo', 'Redo') };
    root.append(partStyle(CSS), this.buttons.undo, this.buttons.redo);
  }

  /** The history of the buttons, by default the history whose root is around the element. */
  get history(): PageHistory | null {
    return this.bound;
  }

  set history(h: PageHistory | null) {
    this.given = h;
    this.bind();
  }

  connectedCallback(): void {
    shown.add(this);
    this.bind();
  }

  disconnectedCallback(): void {
    shown.delete(this);
    this.bound?.removeEventListener('change', this.sync);
    this.bound = null;
  }

  rebind(): void {
    this.bind();
  }

  private bind(): void {
    const h = this.given ?? (this.isConnected ? pageHistory(this) : null);
    if (h !== this.bound) {
      this.bound?.removeEventListener('change', this.sync);
      h?.addEventListener('change', this.sync);
      this.bound = h;
    }
    this.syncButtons();
  }

  private syncButtons(): void {
    if (this.buttons === null) return;
    for (const change of ['undo', 'redo'] as const) {
      const off = !(this.bound?.can(change) ?? false);
      if (this.buttons[change].disabled !== off) this.buttons[change].disabled = off;
    }
  }
}

export function defineHistoryButtons(): void {
  if (typeof customElements !== 'undefined' && !customElements.get('tycho-history-buttons'))
    customElements.define('tycho-history-buttons', TychoHistoryButtonsElement);
}
