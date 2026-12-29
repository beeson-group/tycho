import { decodeLink, read, write, type TychoObject } from '../objects.js';
import { canRedo, hasActions } from './history.js';

/** The state of a page kept by {@link session}: the text of the `.tyo` file written by the Save of the page, and a view record that is not written into files. */
export interface SessionState {
  tyo: string;
  view: unknown;
}

interface Entry extends SessionState {
  saved: string;
  seen: number;
}

interface Sent {
  path: string;
  text: string;
  seen: number;
}

const DATABASE = 'tycho-session';
const STORE = 'pages';
const TAB_KEY = 'tycho:tab';
const PENDING_KEY = 'tycho:pending:';
const ANSWERED_KEY = 'tycho:answered';
const SENT = '@sent';
const UNSEEN_MS = 7 * 24 * 3600 * 1000;
const WRITE_DELAY_MS = 500;
const OPEN_MS = 2000;
const REOPEN_MS = 10_000;
const STAYED_MS = 1000;

const shown = new Map<string, { state: SessionState; saved: string }>();
const pending = new Map<string, SessionState>();
const unread = new Map<string, string | undefined>();
const written: (() => void)[] = [];
let elsewhere: string[] = [];
let tabId: string | null | undefined;
let connection: Promise<IDBDatabase | null> | null = null;
let opened = false;
let started: Promise<void> | null = null;
let writeTimer: ReturnType<typeof setTimeout> | undefined;
let leaving = false;
let belowMarker = false;
let hidden = false;
let guarded = false;
let marked: unknown;

function tab(): string | null {
  if (tabId !== undefined) return tabId;
  try {
    if (typeof indexedDB === 'undefined' || typeof addEventListener !== 'function') throw new Error('this page cannot keep a state per tab');
    if (window.top !== window) throw new Error('a page in a frame shares the tab id of the page around it');
    let id = sessionStorage.getItem(TAB_KEY);
    if (id === null) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
      sessionStorage.setItem(TAB_KEY, id);
    }
    tabId = id;
  } catch {
    tabId = null;
  }
  return tabId;
}

function answered(): boolean {
  try {
    return sessionStorage.getItem(ANSWERED_KEY) !== null;
  } catch {
    return false;
  }
}

async function openedByLink(address: string): Promise<boolean> {
  const [visit] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  return visit?.type === 'navigate' && (await decodeLink(address).then(Boolean, () => false));
}

const key = (page: string) => `${tab()}:${page}`;

function request<T>(made: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    made.onsuccess = () => resolve(made.result);
    made.onerror = () => reject(made.error);
  });
}

function database(): Promise<IDBDatabase | null> {
  if (connection !== null) return connection;
  const made = new Promise<IDBDatabase | null>((resolve) => {
    let late = false;
    const timer = setTimeout(
      () => {
        late = true;
        resolve(null);
      },
      answered() ? REOPEN_MS : OPEN_MS,
    );
    const answer = (db: IDBDatabase | null) => {
      clearTimeout(timer);
      resolve(db);
    };
    try {
      const opening = indexedDB.open(DATABASE, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      opening.onsuccess = () => {
        const db = opening.result;
        try {
          sessionStorage.setItem(ANSWERED_KEY, '');
        } catch {}
        if (late && connection !== made) return db.close();
        db.onversionchange = () => {
          db.close();
          connection = null;
          opened = false;
        };
        opened = true;
        if (late) connection = Promise.resolve(db);
        else answer(db);
      };
      opening.onerror = () => answer(null);
      opening.onblocked = () => answer(null);
    } catch {
      answer(null);
    }
  });
  connection = made;
  return made;
}

async function transact<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => Promise<T>): Promise<T | null> {
  if (tab() === null) return null;
  const db = await database();
  if (db === null) return null;
  try {
    const t = db.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      t.oncomplete = () => resolve();
      t.onerror = t.onabort = () => reject(t.error);
    });
    const result = await act(t.objectStore(STORE));
    await done;
    return result;
  } catch {
    return null;
  }
}

function prune(store: IDBObjectStore, now: number): Promise<string[]> {
  const own = `${tab()}:`;
  const newest = new Map<string, number>();
  const others: string[] = [];
  const unsaved: string[] = [];
  const tabOf = (k: string) => k.slice(0, k.indexOf(':'));
  return new Promise((resolve, reject) => {
    const cursor = store.openCursor();
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (at === null) {
        for (const k of others) if ((newest.get(tabOf(k)) ?? 0) < now - UNSEEN_MS) store.delete(k);
        resolve(unsaved);
        return;
      }
      const k = String(at.key);
      const value = at.value as Partial<Entry & Sent>;
      if (!k.startsWith(own)) {
        newest.set(tabOf(k), Math.max(newest.get(tabOf(k)) ?? 0, typeof value.seen === 'number' ? value.seen : 0));
        others.push(k);
      } else if (k === own + SENT) {
        if (value.path !== location.pathname) at.delete();
      } else {
        at.update({ ...value, seen: now });
        if (typeof value.tyo === 'string' && value.tyo !== value.saved) unsaved.push(k.slice(own.length));
      }
      at.continue();
    };
  });
}

function mirrored(): [string, Entry][] {
  try {
    return Object.keys(sessionStorage)
      .filter((k) => k.startsWith(PENDING_KEY))
      .map((k) => [k.slice(PENDING_KEY.length), JSON.parse(sessionStorage.getItem(k)!) as Entry]);
  } catch {
    return [];
  }
}

function unmirror(stored: [string, Entry][]): void {
  const text = (entry: Entry) => JSON.stringify({ ...entry, seen: 0 });
  const copies = new Map(mirrored());
  for (const [page, entry] of stored) {
    const copy = copies.get(page);
    if (copy !== undefined && (copy.seen < entry.seen || text(copy) === text(entry))) sessionStorage.removeItem(PENDING_KEY + page);
  }
}

function writable(): [string, SessionState][] {
  return [...pending].filter(([page, { tyo }]) => !unread.has(page) || hasActions() || (unread.get(page) ?? tyo) !== tyo);
}

function mirror(): void {
  try {
    for (const [page, state] of writable()) sessionStorage.setItem(PENDING_KEY + page, JSON.stringify(entryOf(page, state, Date.now())));
  } catch {}
}

function refresh(): Promise<void> {
  let moved: [string, Entry][] = [];
  return transact('readwrite', (store) => {
    moved = mirrored();
    for (const [page, entry] of moved) store.put(entry, key(page));
    return prune(store, Date.now());
  }).then((unsaved) => {
    if (unsaved !== null) unmirror(moved);
    elsewhere = unsaved ?? [];
    guard();
  });
}

function start(): Promise<void> {
  if (started !== null) return started;
  if (tab() === null) return (started = Promise.resolve());
  addEventListener('pagehide', () => {
    hidden = true;
    mirror();
    void flush();
    connection?.then((db) => db?.close());
    connection = null;
    opened = false;
  });
  addEventListener('pageshow', (event) => {
    leaving = false;
    hidden = false;
    if (!event.persisted) return;
    if (belowMarker) history.forward();
    belowMarker = false;
    void refresh();
  });
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, markBack, true);
  addEventListener('popstate', (event) => {
    leaving = belowMarker = false;
    marked = valueIn(event.state, MARKER) ?? marked;
    if (marked === undefined || valueIn(event.state, BELOW_MARKER) !== marked) return;
    marked = undefined;
    leaving = belowMarker = true;
    history.back();
    setTimeout(() => (leaving = false), STAYED_MS);
  });
  addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.composedPath().find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement && node.hasAttribute('href'));
    if (link === undefined || link.hasAttribute('download') || (link.target !== '' && link.target !== '_self')) return;
    if (new URL(link.href, location.href).origin === location.origin) leaving = true;
  });
  marked = valueIn(history.state, MARKER);
  started = refresh();
  return started;
}

const MARKER = 'tychoBack';
const BELOW_MARKER = 'tychoBelowBack';

function valueIn(state: unknown, name: string): unknown {
  return typeof state === 'object' && state !== null ? (state as Record<string, unknown>)[name] : undefined;
}

function markBack(): void {
  for (const [page, tyo] of unread) unread.set(page, tyo ?? shown.get(page)?.state.tyo);
  belowMarker = false;
  const state: unknown = history.state;
  const here = valueIn(state, MARKER);
  if (here !== undefined) marked = here;
  if (marked !== undefined || (valueIn(state, 'tychoUndo') ?? 0) !== 0 || canRedo()) return;
  const id = Date.now();
  const kept: Record<string, unknown> = { ...(state as object | null) };
  delete kept[BELOW_MARKER];
  try {
    history.replaceState({ ...kept, [BELOW_MARKER]: id }, '');
    history.pushState({ ...kept, [MARKER]: id }, '');
    marked = id;
  } catch {}
}

function unsavedNow(): string[] {
  const here = [...shown].filter(([, p]) => p.state.tyo !== p.saved).map(([page]) => page);
  return [...elsewhere.filter((page) => !shown.has(page)), ...here];
}

function warn(event: BeforeUnloadEvent): void {
  if (leaving) return;
  event.preventDefault();
  event.returnValue = '';
}

function guard(): void {
  const wanted = unsavedNow().length > 0;
  if (wanted === guarded) return;
  guarded = wanted;
  if (wanted) addEventListener('beforeunload', warn);
  else removeEventListener('beforeunload', warn);
}

function flush(): Promise<void> {
  clearTimeout(writeTimer);
  writeTimer = undefined;
  const writes = writable();
  const done = written.splice(0);
  if (writes.length === 0) {
    done.forEach((resolve) => resolve());
    return Promise.resolve();
  }
  const now = Date.now();
  const entries = writes.map(([page, state]): [string, Entry] => [page, entryOf(page, state, now)]);
  return transact('readwrite', async (store) => {
    for (const [page, entry] of entries) store.put(entry, key(page));
    return true;
  }).then((stored) => {
    if (stored) {
      for (const [page, state] of writes) {
        if (pending.get(page) === state) pending.delete(page);
        unread.delete(page);
      }
      unmirror(entries);
    }
    done.forEach((resolve) => resolve());
  });
}

function entryOf(page: string, state: SessionState, seen: number): Entry {
  return { ...state, saved: shown.get(page)?.saved ?? state.tyo, seen };
}

function navigateTo(to: string | number): void {
  void start();
  leaving = true;
  void flush();
  if (typeof to === 'number') history.go(to);
  else location.assign(to);
}

/**
 * The saved state of the pages of tycho.observer and of its tools, e.g. the catalog tool, kept per tab in IndexedDB under an id of the tab that
 * is stored in sessionStorage. The state survives a reload, a visit to another page in the same tab, Back, and the reopening of a closed
 * tab. A new tab starts without a state. The entries of tabs not seen for 7 days are deleted when any page first uses `session`. Pages
 * written by pytycho do not use `session`.
 *
 * A page is unsaved while the `tyo` of its last `session.save` differs from the `tyo` at its last `session.markSaved`, or from
 * the first `tyo` saved in the tab when it was never marked. While a page of the tab is unsaved, a `beforeunload` listener is attached, and
 * the browser shows its leave dialog on a reload and on the close of the tab. The dialog is skipped for the navigations started by tycho.observer, i.e. by `session.navigate`, by
 * `session.send`, and by a plain click on a link to the same origin. It is skipped for Back as well. At the first pointerdown or keydown, the
 * session puts a marker entry with the address of the page on the history of the tab, below the entries of the undo steps of `tycho.history`.
 * A Back from the marker lands on the entry of the page without unloading it, and the session then moves the tab one entry back without the
 * dialog, so that one Back still leaves the page. Both entries hold the id of the marker, so that a change of the fragment is not taken for
 * a Back.
 *
 * The states pending when the page is hidden, or saved while it is left, are copied into sessionStorage as JSON as well, since a write into
 * IndexedDB started then may be lost when the page is unloaded. They are moved into IndexedDB by the next page of the tab that uses `session`.
 * A view is therefore made of values that JSON keeps.
 *
 * Where IndexedDB or sessionStorage cannot be used, e.g. in a page opened from a file in some browsers, nothing is kept, and each load
 * resolves with null. A page in a frame keeps nothing either, since it shares the tab id of the page around it. It loads null, saves nothing, and
 * does not attach the `beforeunload` listener.
 */
export const session = {
  /**
   * Keeps the state of `page`, a name that is unique within tycho.observer, e.g. `catalog`. The state is written 500 ms after the last call and
   * when the page is hidden, and the promise resolves after this write, also when it failed. The view is copied at the call.
   */
  save(page: string, state: SessionState): Promise<void> {
    if (tab() === null) return Promise.resolve();
    const copy = { tyo: state.tyo, view: structuredClone(state.view) };
    shown.set(page, { state: copy, saved: shown.get(page)?.saved ?? copy.tyo });
    pending.set(page, copy);
    if (hidden) mirror();
    void start();
    guard();
    clearTimeout(writeTimer);
    writeTimer = setTimeout(() => void flush(), WRITE_DELAY_MS);
    return new Promise((resolve) => written.push(resolve));
  },

  /**
   * Resolves with the state of `page` last saved in this tab, or with null when there is none or when IndexedDB does not answer
   * within 2 s, or within 10 s in a tab in which it has answered before. A kept state that could not be read is not overwritten by
   * `session.save` until an action is recorded in `tycho.history`, or until `tyo` differs from the `tyo` at the first pointerdown or
   * keydown. It is overwritten at once when the page was opened, not reloaded or returned to, with a link of objects that can be read.
   * Call it once, when the page loads.
   */
  async load(page: string): Promise<SessionState | null> {
    if (tab() === null) return null;
    const first = !shown.has(page);
    const address = location.hash;
    await start();
    const left = first ? mirrored().find(([name]) => name === page)?.[1] : undefined;
    const entry = left ?? (await transact('readonly', (store) => request(store.get(key(page)) as IDBRequest<Entry | undefined>)));
    if (first && entry === null && answered() && !unread.has(page) && !(await openedByLink(address))) unread.set(page, undefined);
    if (entry == null || typeof entry.tyo !== 'string') return null;
    if (!shown.has(page)) shown.set(page, { state: { tyo: entry.tyo, view: entry.view }, saved: entry.saved });
    guard();
    return { tyo: entry.tyo, view: entry.view };
  },

  /** Marks the state of the last `session.save` of `page` as saved. Call it after the Save or the Open of a file. */
  markSaved(page: string): void {
    const kept = shown.get(page);
    if (kept === undefined) return;
    kept.saved = kept.state.tyo;
    guard();
    void session.save(page, kept.state);
  },

  /** Resolves with the names of the unsaved pages of this tab. */
  async unsaved(): Promise<string[]> {
    await start();
    return unsavedNow();
  },

  /**
   * Keeps `objects` for the page at `targetUrl`, writes the pending states, and moves this tab to `targetUrl` without the leave dialog. The
   * page at `targetUrl` reads the objects with `session.received`. Unlike the objects of a link, they are not limited in size. Resolves to
   * true once the objects are kept, and to false, without moving the tab, when the tab store cannot keep them.
   */
  async send(targetUrl: string, objects: readonly TychoObject[]): Promise<boolean> {
    const target = new URL(targetUrl, location.href);
    const text = await write(objects).text();
    await start();
    const kept = await transact('readwrite', async (store) => {
      store.put({ path: target.pathname, text, seen: Date.now() } satisfies Sent, key(SENT));
      return true;
    });
    if (kept !== true) return false;
    await flush();
    navigateTo(target.href);
    return true;
  },

  /**
   * Resolves once with the objects sent to this page in this tab by `session.send`, and with null after that or when none were sent.
   * The objects are matched to the page by the path of its address, hence `page` is not read.
   * Sent objects that cannot be read are dropped as well, and the promise rejects once.
   */
  async received(page?: string): Promise<TychoObject[] | null> {
    void page;
    await start();
    const sent = await transact('readonly', async (store) => {
      const found = await request(store.get(key(SENT)) as IDBRequest<Sent | undefined>);
      return found?.path === location.pathname ? found : null;
    });
    if (sent == null) return null;
    await transact('readwrite', async (store) => {
      const now = await request(store.get(key(SENT)) as IDBRequest<Sent | undefined>);
      if (now?.seen === sent.seen && now.path === sent.path) store.delete(key(SENT));
      return true;
    });
    return read(sent.text);
  },

  /**
   * Tells at once, without a promise, whether the tab store of this tab is open, i.e. whether `session.send` can keep objects. It is false
   * before the first use of `session` in the page, and it starts that use, hence a page that sends calls it when it loads. A page decides
   * with it, within the click that sends, whether to open a new tab, since a new tab opened after a promise may be blocked as a popup.
   */
  usable(): boolean {
    void start();
    return opened;
  },

  /**
   * Moves this tab to the address `to` without the leave dialog, after the pending states are written. A number `to` moves by `to` entries
   * of the history of the tab, as `history.go` does.
   */
  navigate(to: string | number): void {
    navigateTo(to);
  },
};
