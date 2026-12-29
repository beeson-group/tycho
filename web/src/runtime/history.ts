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
  /** Whether an object is opened by this action, e.g. the object of the link that is being opened, see {@link PageHistory.openLinks}. */
  opens?: boolean;
  /** Whether what the action changed is gone for good, e.g. a sketch whose board was dropped. Such an action is passed over by an undo and a redo. */
  gone?(): boolean;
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
  location?: { readonly hash: string; readonly href: string };
  history: {
    state: unknown;
    pushState(state: unknown, title: string, address?: string): void;
    replaceState(state: unknown, title: string): void;
    go(delta: number): void;
    scrollRestoration?: string;
  };
  addEventListener(type: string, listener: (ev: Event) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (ev: Event) => void, capture?: boolean): void;
  setTimeout(run: () => void, ms: number): number;
  clearTimeout(handle: number): void;
  dispatchEvent(ev: Event): boolean;
}

interface Part {
  scope: string | undefined;
  label: string;
  opens: boolean;
  gone: () => boolean;
  undo: () => void;
  redo: () => void;
}

interface Kept {
  parts: Part[];
  link?: 'opening' | 'read' | 'left';
  address?: string;
  from?: number;
  href?: string;
  reversed?: boolean;
}

interface Open {
  kept: Kept | null;
  scope: string | undefined;
  label: string;
}

const LINK = '#tyo=';
const DEPTH = 100;
const BACK_DEPTH = 30;
const BURST_IDLE = 500;
const STATE_CLEARED_MS = 100;
const STEP_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);
const TEXT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week', '']);
const live = new Set<PageHistory>();
const shown = new Set<TychoHistoryButtonsElement>();

function numberOf(state: unknown): number | null {
  const n = (state as { tychoUndo?: unknown } | null)?.tychoUndo;
  return typeof n === 'number' ? n : null;
}

function scopeOf(kept: Kept): string | undefined {
  const first = kept.parts[0]?.scope;
  return kept.parts.every((p) => p.scope === first) ? first : undefined;
}

function opensObject(kept: Kept): boolean {
  return kept.link === 'opening' || kept.link === 'left' || kept.parts.some((p) => p.opens);
}

function acts(kept: Kept): boolean {
  return kept.link === 'opening' || kept.link === 'left' || kept.parts.some((p) => !p.gone());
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

export function canRedo(): boolean {
  return [...live].some((h) => h.can('redo'));
}

export function hasActions(): boolean {
  return canRedo() || [...live].some((h) => h.can('undo'));
}

/**
 * The undo history of a page, made by `tycho.history.create`. Each change made through a control of the page is recorded as one action
 * with {@link record}, and {@link undo} and {@link redo} step through the actions. A new action drops every action that {@link redo} would bring back.
 *
 * An action may belong to a scope, e.g. `sketch` for a panel with a sketch, marked by `data-undo-scope="sketch"`. The scope of such a panel is
 * selected by a pointerdown or a focus inside it, and the page is selected again by a pointerdown elsewhere or by Escape. Cmd+Z and Cmd+Shift+Z on
 * macOS, and Ctrl+Z, Ctrl+Shift+Z, and Ctrl+Y elsewhere, undo and redo in the selected scope. In a scope, the newest action of the scope is undone.
 * When an object was opened after this action, the newest action of the page is undone instead, so that the opening is never skipped. For the page,
 * the newest action of any scope is undone. In a text field, the text is undone by the browser.
 *
 * The actions recorded from a pointerdown inside the root to its pointerup are folded into one action. So are the actions recorded during a burst
 * of arrow keys, which ends after 500 ms without a key. When two folded actions have the same label, the `undo` of the first and the `redo` of the
 * last are kept.
 *
 * Each of the newest actions is given an entry in the history of the browser. Back undoes in the page scope and Forward redoes. Once no action is
 * left, the page is left by Back. The event `step` is sent before each undo and redo, and the event `change` after each change of the history.
 *
 * When a link that differs in its fragment is opened in the page, the browser itself makes an entry. This entry is given to the next action, e.g.
 * to the opening of the object in the link, so that the action and the change of the address are undone by one Back. An undo or a redo brings back the
 * page as it was at an address. The event `hashchange` of this address is therefore not passed to the listeners added after the history was made,
 * which would open the link again. The entry of a link already has its number when `hashchange` is sent. A link and an undo can therefore not be
 * told apart by `history.state`. In a page whose links are opened with {@link openLinks}, each link has its entry from the start.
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
  private known = Infinity;
  private telling = false;
  private wanted = 0;
  private loadedAt = 0;
  private going = false;
  private moving = false;
  private linked = false;
  private stepped = false;
  private pushes = 0;
  private address = '';
  private readonly addresses: (string | undefined)[] = [];
  private openLink: ((address: string) => unknown) | null = null;
  private openings: Promise<unknown> = Promise.resolve();
  private running: Kept | null = null;
  private arriving: { kept: Kept; link: Kept } | null = null;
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

  /**
   * Opens the links `#tyo=` of the page with `open`, which is called with the fragment of one link at a time. It is called for each link that is
   * opened in the page, and for a link opened before a reload once Back or Forward reaches its entry. The action in which the object is displayed is
   * recorded with `opens: true` before the promise of `open` is settled. It belongs to the entry of the link, also when the page has moved to
   * another entry or was changed since. Once an object is displayed at this entry, a further such action is an action of its own. The object of each
   * address is thus displayed after Back and Forward, and a link left before it has opened is brought by Forward. A link without such an action,
   * e.g. a refused one, is passed by an undo and a redo. When more actions follow a link than are given an entry, each of them is still undone by
   * one Back, and the browser is returned to the address of the link.
   */
  openLinks(open: (address: string) => unknown): void {
    this.openLink = open;
    const { win } = this;
    if (win !== null) this.listen(win as unknown as EventTarget, 'click', () => win.setTimeout(() => this.numberAgain(), STATE_CLEARED_MS), true);
  }

  /** Records an action. Inside an open gesture, the action is folded into the action of the gesture. */
  record(entry: HistoryEntry): void {
    const part: Part = {
      scope: entry.scope,
      label: entry.label,
      opens: entry.opens === true,
      gone: () => entry.gone?.() === true,
      undo: entry.undo,
      redo: entry.redo,
    };
    let link = entry.opens === true ? this.linkToFill() : null;
    if (link !== null && this.open?.kept != null) {
      this.endGesture();
      link = this.linkToFill();
    }
    const open = this.open;
    if (open?.kept != null && (open.kept === this.arriving?.kept || this.done.at(-1) === open.kept)) {
      const last = open.kept.parts.at(-1)!;
      if (last.label === part.label && last.scope === part.scope) Object.assign(last, { redo: part.redo, opens: last.opens || part.opens });
      else open.kept.parts.push(part);
      this.changed();
      return;
    }
    const kept: Kept = { parts: [part] };
    if (open !== null) open.kept = kept;
    if (link !== null) {
      this.arriving = { kept, link };
      if (open === null) this.place();
      return;
    }
    this.keep(kept);
    this.undone = [];
    this.ahead = this.wanted;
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
    return this.find(change === 'undo' ? this.done : this.undone, this.scopeFor(change, scope)) >= 0;
  }

  /** Undoes the newest action of `scope`, or of the page without a scope or when an object was opened after it. Returns whether an action was undone. */
  undo(scope?: string | null): boolean {
    return this.step('undo', scope, true);
  }

  /** Redoes the action undone last in `scope`, or for the page without a scope or when an object was opened before it. Returns whether an action was redone. */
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

  private scopeFor(change: 'undo' | 'redo', scope: string | null | undefined): string | null | undefined {
    const opened = (list: Kept[]) => {
      const newest = list.filter((kept) => acts(kept) && (opensObject(kept) || scopeOf(kept) === scope)).at(-1);
      return newest !== undefined && opensObject(newest);
    };
    return opened(this.done) || (change === 'redo' && opened(this.undone)) ? null : scope;
  }

  private find(list: Kept[], scope: string | null | undefined): number {
    for (let i = list.length - 1; i >= 0; i--) {
      const kept = list[i]!;
      if (acts(kept) && (scope == null || scopeOf(kept) === scope)) return i;
    }
    return -1;
  }

  private linkToFill(): Kept | null {
    const link = this.running;
    if (link === null || link.parts.length === 0) return link;
    const newest = (link.reversed ? this.undone : this.done).filter((kept) => kept.from !== undefined).at(-1);
    return newest === link ? null : link;
  }

  private keep(kept: Kept): void {
    this.done.push(kept);
    if (this.done.length > this.depth) this.loadedAt = this.done.shift()!.from ?? this.loadedAt;
  }

  private step(change: 'undo' | 'redo', scope: string | null | undefined, moveBrowser: boolean): boolean {
    this.endGesture(true);
    if (this.can(change, scope)) this.dispatchEvent(new Event('step'));
    scope = this.scopeFor(change, scope);
    const [from, to] = change === 'undo' ? [this.done, this.undone] : [this.undone, this.done];
    const i = moveBrowser ? this.find(from, scope) : from.length - 1;
    if (i < 0) return false;
    for (let left = scope == null ? from.length - i : 1; left > 0; left--) {
      const kept = from.splice(scope == null ? -1 : i, 1)[0]!;
      const parts = kept.parts.filter((p) => !p.gone());
      if ((change === 'undo') !== (kept.reversed === true)) for (const p of parts.reverse()) p.undo();
      else for (const p of parts) p.redo();
      to.push(kept);
      if (moveBrowser) this.followBrowser(change);
    }
    this.changed();
    return true;
  }

  private endGesture(atOnce = false): void {
    this.open = null;
    if (this.burst !== 0) this.win?.clearTimeout(this.burst);
    this.burst = 0;
    if (this.arriving !== null) this.place(atOnce);
  }

  private place(atOnce = false): void {
    const { kept, link } = this.arriving!;
    const { parts } = kept;
    this.arriving = null;
    const i = this.done.indexOf(link);
    const j = this.undone.indexOf(link);
    const shown = link.reversed ? i < 0 : i >= 0;
    const later = i >= 0 ? this.done.slice(i + 1) : j >= 0 ? this.undone.slice(j + 1) : [];
    const passed = later.some((other) => other.parts.length > 0 && (!shown || other.from !== undefined));
    link.parts = passed ? [] : parts;
    if (passed) link.link = 'left';
    else if (!shown || j < 0) {
      const before = shown ? this.done.slice(i + 1) : [];
      link.parts = [...before.flatMap((kept) => kept.parts), ...parts];
      for (const kept of before) kept.parts = [];
      let first = shown ? this.undone.length : j;
      while (this.undone[first - 1]?.from !== undefined && this.undone[first - 1]!.parts.length === 0) first -= 1;
      if (shown || j >= 0) {
        this.undone.splice(0, first);
        this.ahead = this.undone[0]?.from ?? this.wanted;
      }
    }
    const remove = () => {
      for (const p of [...parts].reverse()) p.undo();
    };
    if (passed || !shown) {
      if (atOnce) remove();
      else queueMicrotask(remove);
    }
    this.changed();
  }

  private changed(): void {
    this.dispatchEvent(new Event('change'));
  }

  private pushEntry(redone?: Kept): void {
    if (this.win === null) return;
    this.flushGo();
    if (this.moving) {
      this.pushes += 1;
      return;
    }
    if (!this.linked && redone?.from === undefined && this.wanted - this.loadedAt >= this.backDepth) return;
    const { history } = this.win;
    const next = this.at + 1;
    try {
      if (this.linked) this.numberEntry(next);
      else {
        if (numberOf(history.state) === null) this.numberEntry(this.at);
        history.pushState({ tychoUndo: next }, '', redone?.href);
        if (redone?.from !== undefined) redone.from = next;
        const left = this.address;
        this.address = this.win.location?.hash ?? '';
        if (this.address !== left) queueMicrotask(() => this.tellAddress());
      }
      this.at = next;
      this.addresses[next] = this.win?.location?.href;
    } catch {}
    this.linked = false;
    this.ahead = this.wanted = this.known = this.at;
  }

  private tellAddress(): void {
    this.telling = true;
    this.win!.dispatchEvent(Object.assign(new Event('popstate'), { state: this.win!.history.state }));
    this.telling = false;
  }

  private numberAgain(): void {
    try {
      if (numberOf(this.win?.history.state) === null) this.numberEntry(this.at);
    } catch {}
  }

  private numberEntry(n: number): void {
    const { history } = this.win!;
    history.replaceState({ ...(history.state as object | null), tychoUndo: n }, '');
  }

  private within(n: number): number {
    if (this.openLink === null) return n;
    const newest = (list: Kept[]) => list.filter((kept) => kept.from !== undefined).at(-1)?.from;
    const last = Math.min(this.ahead, (newest(this.undone) ?? Infinity) - 1);
    return Math.max(newest(this.done) ?? this.loadedAt, Math.min(n, last));
  }

  private followBrowser(change: 'undo' | 'redo'): void {
    if (this.win === null) return;
    if (change === 'undo') {
      if (this.pushes > 0) {
        this.pushes -= 1;
        return;
      }
      if (this.wanted === this.loadedAt) return;
      this.wanted = this.within(this.wanted - 1);
    } else if (this.wanted < Math.min(this.ahead, this.known)) this.wanted = this.within(this.wanted + 1);
    else this.pushEntry(this.done.at(-1));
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
    for (; this.pushes > 0 && !this.moving; this.pushes--) this.pushEntry(this.done.at(-this.pushes));
    const after = this.undone.filter((kept) => kept.link !== undefined).at(-1);
    const entry = after?.reversed ? after : this.done.filter((kept) => kept.link !== undefined).at(-1);
    if (entry === undefined || (entry !== after && entry.reversed)) return;
    const unread = entry.link === 'read' && entry.parts.length === 0 && (entry === this.undone.at(-1) || entry === this.done.at(-1));
    if (unread || entry.link === 'left') this.startOpening(entry);
  }

  private bindBrowser(win: BrowserWindow): void {
    const n = numberOf(win.history.state);
    this.address = win.location?.hash ?? '';
    if (n === null) this.numberEntry(0);
    else this.at = this.ahead = this.wanted = this.loadedAt = n;
    this.addresses[this.at] = this.win?.location?.href;
    if (win.history.scrollRestoration !== undefined) win.history.scrollRestoration = 'manual';
    this.listen(win as unknown as EventTarget, 'popstate', (ev) => this.telling || this.popped((ev as PopStateEvent).state));
    this.listen(win as unknown as EventTarget, 'pageshow', (ev) => {
      if ((ev as PageTransitionEvent).persisted) this.known = this.at;
    });
    this.listen(win as unknown as EventTarget, 'hashchange', (ev) => this.stepped && ev.stopImmediatePropagation());
  }

  private popped(state: unknown): void {
    if (this.win === null) return;
    const n = numberOf(state);
    const left = this.address;
    this.address = this.win.location?.hash ?? '';
    const link = this.openLink !== null && this.address.startsWith(LINK);
    if (n === null && this.openLink !== null) return this.address === left ? this.numberAgain() : this.enterLink(link);
    this.linked = n === null;
    this.stepped = n !== null && (this.moving || n !== this.wanted);
    if (n === null) {
      try {
        this.numberEntry(this.wanted);
      } catch {}
      if (!this.moving) this.ahead = this.wanted;
      return;
    }
    this.addresses[n] = this.win?.location?.href;
    if (n > this.known) this.known = Infinity;
    if (this.going) this.flushGo();
    if (this.moving) {
      this.moving = false;
      this.at = n;
      return this.travel();
    }
    const from = this.wanted;
    const next = (n < from ? this.done : this.undone).at(-1);
    const same = this.openLink !== null && this.address === left && Math.abs(n - from) === 1 && next?.parts.length === 0 && next.link !== 'opening';
    const change = n < from ? 'undo' : 'redo';
    const by = Math.sign(n - from);
    let page = from;
    while ((n - page) * by > 0) {
      if (!this.step(change, null, false)) {
        if (this.openLink !== null) return this.enterEarlier(n, page, link && (this.address !== left || n !== from + by));
        if (change === 'redo') break;
        this.at = this.wanted = n;
        this.win.history.go(-1);
        return;
      }
      page = this.within(page + by);
      if (n === from + by && (change === 'undo' ? this.undone : this.done).at(-1)!.parts.length > 0) break;
    }
    this.at = n;
    this.wanted = page;
    this.travel();
    if (same) this.win.history.go(n - from);
  }

  private enterLink(opening: boolean): void {
    this.stepped = this.linked = false;
    this.at = this.ahead = this.wanted = this.at + 1;
    this.known = this.at;
    this.addresses[this.at] = this.win?.location?.href;
    try {
      this.numberEntry(this.at);
    } catch {}
    const link: Kept = { parts: [], from: this.at, href: this.addresses[this.at] };
    this.undone = [];
    this.keep(link);
    if (opening) this.startOpening(link);
    else this.changed();
  }

  private enterEarlier(n: number, page: number, opening: boolean): void {
    const back = n < page;
    const near = Math.abs(n - page) === 1;
    const from = Math.max(n, page);
    const entry: Kept = { parts: [], reversed: back || !near, from, href: this.addresses[from] };
    if (!near) {
      this.done = [];
      this.undone = [];
      this.loadedAt = this.ahead = n;
    } else if (back) this.undone.push(entry);
    else {
      this.keep(entry);
      this.ahead = Math.max(this.ahead, n);
    }
    this.at = this.wanted = n;
    this.loadedAt = Math.min(this.loadedAt, n);
    if (opening) this.startOpening(entry);
    else {
      this.changed();
      this.win!.history.go(back ? -1 : 1);
    }
  }

  private startOpening(link: Kept): void {
    const address = (link.address ??= this.address);
    link.link = 'opening';
    this.changed();
    this.openings = this.openings
      .catch(() => undefined)
      .then(async () => {
        if (this.arriving !== null) this.endGesture(true);
        this.running = link;
        try {
          await this.openLink?.(address);
        } finally {
          this.running = null;
          if (link.link === 'opening') link.link = 'read';
          this.changed();
        }
      });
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
