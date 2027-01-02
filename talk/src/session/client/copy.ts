import { changes, merge } from '../../editor/merge.ts';
import { apply, diff, mergePatches } from '../patch.ts';
import { parseVersion, type Token, type Version } from '../protocol.ts';
import type { Sent, Side } from '../replica.ts';
import type { Client } from './client.ts';
import { arm, askSummary, decide, rebaseChoice } from './conflicts.ts';
import { style } from './dom.ts';
import { pageKey } from './page-key.ts';

const DB = 'beeson-session';
const STORE = 'copies';
const EVERY = 2000;
const BEAT = 10_000;
const GONE = 60_000;
const OPEN_WAIT = 3000;
const OLD = 30 * 86_400_000;
const STASH = 'beeson-session-stash:';

type Kept = { path: string; blob: Blob };
type Row = { id: string; key: string; base: string; v: Version; mine: string; sent?: Sent; files: Kept[]; beat: number; made?: number; sealed?: string };
export type Copy = { base: string; v: Version; mine: string; sent?: Sent };

type State = {
  id: string;
  unavailable: boolean;
  stored: boolean;
  kept: Copy | null;
  last: Copy | null;
  wroteAt: number;
  since: number | null;
  timer: number;
  soon: boolean;
  slides: { base: string; mine: string; numbers: number[] } | null;
  restored: number[] | null;
  note: string | null;
  early: (() => Copy | null) | null;
  taken: { files: Kept[]; made: number } | null;
  left: boolean;
  merging: boolean;
  made: number;
  madeOf: string | null;
  retire: Token[];
  dropping: Promise<unknown> | null;
  stashedAt: number;
  sealed: Sealed | null;
  freed: Map<string, () => void>;
  wait: ((id: string) => void) | null;
};

type Sealed = { of: string; done: string | undefined };

const states = new WeakMap<Client, State>();

function pageId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const key = pageKey;

let sealing: Promise<CryptoKey | null> | null = null;
const sealKey = (): Promise<CryptoKey | null> =>
  (sealing ??= (async () => {
    try {
      const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`beeson-session-tokens ${location.href.split(/[?#]/)[0]}`));
      return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    } catch {
      return null;
    }
  })());

async function seal(tokens: Token[]): Promise<string | undefined> {
  if (!tokens.length) return undefined;
  const k = await sealKey();
  if (!k) return '';
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(JSON.stringify(tokens))));
    return btoa(String.fromCharCode(...iv, ...data));
  } catch {
    return '';
  }
}

async function unseal(sealed: unknown): Promise<Token[] | null> {
  if (sealed === undefined) return [];
  const k = typeof sealed === 'string' ? await sealKey() : null;
  if (!k) return null;
  try {
    const bytes = Uint8Array.from(atob(sealed as string), (c) => c.charCodeAt(0));
    const v: unknown = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, k, bytes.slice(12))));
    return Array.isArray(v) ? v.filter((t): t is Token => typeof t === 'string') : null;
  } catch {
    return null;
  }
}

async function tokensOfRows(rows: Row[]): Promise<Map<string, Token[] | null>> {
  return new Map(await Promise.all(rows.map(async (r) => [r.id, await unseal(r.sealed)] as const)));
}
const lockOf = (id: string): string => `beeson-session-copy:${id}`;

type Locks = { request(name: string, fn: () => Promise<void>): Promise<void>; query(): Promise<{ held?: { name?: string }[] }> };
const locks = (): Locks | undefined => (navigator as { locks?: Locks }).locks;

let opened: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  opened ??= new Promise((done, fail) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' }).createIndex('key', 'key');
    r.onsuccess = () => {
      r.result.onclose = () => (opened = null);
      done(r.result);
    };
    r.onerror = () => {
      opened = null;
      fail(r.error);
    };
  });
  return Promise.race([opened, new Promise<never>((_, fail) => setTimeout(() => fail(new Error('IndexedDB did not answer')), OPEN_WAIT))]);
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const t = (await db()).transaction(STORE, mode);
  const r = fn(t.objectStore(STORE));
  return new Promise((done, fail) => {
    t.oncomplete = () => done(r ? r.result : undefined);
    t.onerror = t.onabort = () => fail(t.error ?? new Error('the transaction was aborted'));
  });
}

type Stash = Omit<Row, 'mine' | 'files'> & { from: number; to: number; text: string };

function stashOf(row: Omit<Row, 'files'>): Stash {
  const { mine, ...rest } = row;
  const n = Math.min(row.base.length, mine.length);
  let from = 0;
  while (from < n && row.base.charCodeAt(from) === mine.charCodeAt(from)) from++;
  let end = 0;
  while (end < n - from && row.base.charCodeAt(row.base.length - 1 - end) === mine.charCodeAt(mine.length - 1 - end)) end++;
  return { ...rest, from, to: row.base.length - end, text: mine.slice(from, mine.length - end) };
}

function stashes(): Row[] {
  const rows: Row[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(STASH)) continue;
      const { from, to, text, ...row } = JSON.parse(localStorage.getItem(k) as string) as Stash;
      rows.push({ ...row, mine: row.base.slice(0, from) + text + row.base.slice(to), files: [] });
    }
  } catch {}
  return rows;
}

async function moveEarlier(): Promise<void> {
  const from = location.origin + location.pathname;
  const sealAll = async (tokens: unknown): Promise<string | undefined> => seal(Array.isArray(tokens) ? tokens.filter((t): t is Token => typeof t === 'string') : []);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(STASH)) continue;
      const { tokens, ...row } = JSON.parse(localStorage.getItem(k) as string) as Stash & { tokens?: unknown };
      if (row.key === from) localStorage.setItem(k, JSON.stringify({ ...row, key: key(), sealed: await sealAll(tokens) }));
    }
  } catch {}
  const rows = ((await run('readonly', (s) => s.index('key').getAll(from))) ?? []) as (Row & { tokens?: unknown })[];
  if (!rows.length) return;
  const moved = await Promise.all(rows.map(async ({ tokens, ...row }) => ({ ...row, key: key(), sealed: await sealAll(tokens) }) satisfies Row));
  await run('readwrite', (s) => {
    for (const row of moved) {
      const q = s.get(row.id);
      q.onsuccess = () => q.result?.key === from && s.put(row);
    }
  });
}

function unstash(id: string): void {
  try {
    localStorage.removeItem(STASH + id);
  } catch {}
}

async function goneOf(): Promise<(row: Row) => boolean> {
  const l = locks();
  if (l) {
    try {
      const held = new Set(((await l.query()).held ?? []).map((h) => h.name));
      return (row) => !held.has(lockOf(row.id));
    } catch {}
  }
  return (row) => Date.now() - row.beat > GONE;
}

async function deadRows(st: State): Promise<Row[]> {
  const rows = ((await run('readonly', (s) => s.index('key').getAll(key()))) ?? []) as Row[];
  const gone = await goneOf();
  return rows.filter((r) => r.id !== st.id && (gone(r) || st.freed.has(r.id)));
}

async function takeStashes(ids: Set<string>): Promise<void> {
  const stashed = stashes().filter((r) => ids.has(r.id));
  if (!stashed.length) return;
  await run('readwrite', (s) => {
    for (const r of stashed) {
      const q = s.get(r.id);
      q.onsuccess = () => {
        const row = q.result as Row | undefined;
        if (!row || row.beat < r.beat) s.put({ ...r, files: row?.files ?? [] });
      };
    }
  });
  for (const r of stashed) unstash(r.id);
}

async function retireNow(client: Client, tokens: Token[]): Promise<boolean> {
  if (!tokens.length) return true;
  try {
    const answer = await client.transport.hello({ name: '', person: client.person, token: client.token, v: client.version, retire: tokens });
    if ('taken' in answer) return false;
    if (answer.token !== client.token) client.transport.bye(answer.token);
    return true;
  } catch {
    return false;
  }
}

function combine(rows: Row[]): { copy: Copy; taken: Row[]; made: number } {
  const [first, ...rest] = [...rows].sort((a, b) => a.beat - b.beat);
  const copy: Copy = { base: first.base, v: first.v, mine: first.mine, sent: first.sent };
  const taken = [first];
  for (const r of rest) {
    const edits = changes(r.base, r.mine);
    const merged = edits && merge(r.base, edits, copy.mine, 'ours');
    if (!merged || merged.conflicts.length) continue;
    copy.mine = merged.text;
    taken.push(r);
  }
  return { copy, taken, made: Math.max(...taken.map((r) => r.made ?? r.beat)) };
}

function stateOf(client: Client): State {
  let st = states.get(client);
  if (!st) {
    st = { id: pageId(), unavailable: false, stored: false, kept: null, last: null, wroteAt: 0, since: null, timer: 0, soon: false, slides: null, restored: null, note: null, early: null, taken: null, left: false, merging: false, made: 0, madeOf: null, retire: [], dropping: null, stashedAt: 0, sealed: null, freed: new Map(), wait: null };
    states.set(client, st);
  }
  return st;
}

export const retiring = (client: Client): Token[] => stateOf(client).retire;

function putSealed(id: string, sealed: string | undefined): Promise<unknown> {
  return run('readwrite', (s) => {
    const r = s.get(id);
    r.onsuccess = () => r.result && s.put({ ...r.result, sealed });
  });
}

export function joined(client: Client): void {
  void seal([client.token])
    .then((sealed) => putSealed(stateOf(client).id, sealed))
    .catch(() => {});
}

const tokensOf = (client: Client, st: State): Token[] => (client.snapshot() ? [client.token] : st.retire);

function sealedOf(client: Client, st: State): string | undefined {
  const tokens = tokensOf(client, st);
  const of = JSON.stringify(tokens);
  if (st.sealed?.of !== of) {
    const sealed: Sealed = { of, done: undefined };
    st.sealed = sealed;
    void seal(tokens)
      .then((v) => {
        sealed.done = v;
        if (st.sealed === sealed) return putSealed(st.id, v);
      })
      .catch(() => {});
  }
  return st.sealed.done ?? (tokens.length ? '' : undefined);
}

export function beforeJoin(client: Client, fn: (() => Copy | null) | null): void {
  stateOf(client).early = fn;
}

export const early = (client: Client): boolean => !!states.get(client)?.early;

const current = (client: Client, st: State): Copy | null => client.snapshot() ?? st.early?.() ?? null;

const CSS = `dialog.beeson-session-earlier .row button { min-height: 32px; }`;

async function askEarlier(client: Client, copy: Copy, made: number): Promise<boolean> {
  style('earlier', CSS);
  const day = new Date(made).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const dialog = client.shell.dialog({
    title: 'Changes from an earlier session',
    text: `This browser kept your changes${client.shell.onSlides(client.shell.changedSlides(copy.base, copy.mine))} from ${day}, which were not sent. The deck was modified since then.`,
    className: 'beeson-session-earlier',
    dismissable: false,
    stay: ['download'],
    buttons: [
      { label: 'Download my version', title: 'Download the deck as it was with your changes', value: 'download' },
      { label: 'Discard them', title: 'Delete the changes kept in this browser', value: 'discard', danger: true },
      { label: 'Add my changes', title: 'Add your changes to the deck as it is now', value: 'add', primary: true },
    ],
    onButton: (value) => {
      if (value === 'download') client.shell.download(copy.mine);
    },
  });
  const value = await dialog.open('add');
  dialog.el.remove();
  return value !== 'discard';
}

export async function restore(client: Client): Promise<Copy | null> {
  const st = stateOf(client);
  const at = Date.now();
  const gone = await goneOf();
  let copy = null as Copy | null;
  let files: Kept[] = [];
  let made = 0;
  let held: string[] = [];
  try {
    await moveEarlier();
    const stashed = stashes().filter((r) => r.id !== st.id && r.beat < at && gone(r));
    const tokens = await tokensOfRows([...(((await run('readonly', (s) => s.index('key').getAll(key()))) ?? []) as Row[]), ...stashed]);
    await run('readwrite', (s) => {
      const q = s.getAll();
      q.onsuccess = () => {
        const all = q.result as Row[];
        for (const r of stashed) {
          const i = all.findIndex((x) => x.id === r.id);
          if (i >= 0 && all[i].beat >= r.beat) continue;
          const row = { ...r, files: all[i]?.files ?? [] };
          if (i >= 0) all[i] = row;
          else all.push(row);
          s.put(row);
        }
        held = all.filter((r) => r.id !== st.id && r.key === key() && !gone(r)).map((r) => r.id);
        const dead = all.filter((r) => r.id !== st.id && r.beat < at && gone(r));
        const old = dead.filter((r) => Date.now() - (r.made ?? r.beat) > OLD);
        let named = new Set<Token>();
        const here = dead.filter((r) => {
          const more = new Set([...named, ...(tokens.get(r.id) ?? [])]);
          if (r.key !== key() || old.includes(r) || more.size > 16) return false;
          named = more;
          return true;
        });
        let taken: Row[];
        ({ copy, taken, made } = here.length ? combine(here) : { copy: null, taken: [], made: 0 });
        st.left = here.length > taken.length;
        st.retire = [...named];
        files = taken.flatMap((r) => r.files ?? []);
        for (const r of [...old, ...taken]) s.delete(r.id);
        if (copy) s.put({ id: st.id, key: key(), ...copy, files, beat: Date.now(), made, sealed: named.size ? '' : undefined } satisfies Row);
      };
    });
    st.kept = copy;
    if (copy)
      void seal(st.retire)
        .then((sealed) => putSealed(st.id, sealed))
        .catch(() => {});
    for (const r of stashed) unstash(r.id);
  } catch {
    st.unavailable = true;
  }
  for (const id of held) st.wait?.(id);
  if (copy) st.stored = true;
  if (!copy) return null;
  st.last = copy;
  st.made = made;
  st.madeOf = copy.mine;
  st.taken = { files, made };
  st.restored = client.shell.changedSlides(copy.base, copy.mine);
  return copy;
}

export async function accept(client: Client, copy: Copy, text: string, v: Version): Promise<Copy | null> {
  const st = stateOf(client);
  const made = st.taken?.made ?? Date.now();
  if (parseVersion(copy.v)?.epoch !== parseVersion(v)?.epoch && text !== copy.base && !(await askEarlier(client, copy, made))) {
    st.taken = null;
    st.restored = null;
    st.stored = false;
    st.kept = null;
    st.last = null;
    void run('readwrite', (s) => s.delete(st.id)).catch(() => {});
    return null;
  }
  for (const f of st.taken?.files ?? []) client.shell.media.adopt(f.path, f.blob);
  st.taken = null;
  arm(client);
  return copy;
}

async function rest(client: Client, st: State, update: () => void): Promise<void> {
  st.left = false;
  st.merging = true;
  const freed = new Map(st.freed);
  let later = false;
  try {
    await takeStashes(new Set(freed.keys()));
    const rows = await deadRows(st);
    const tokens = await tokensOfRows(rows);
    const fresh = new Set<Token>();
    for (const r of rows) {
      const more = new Set([...fresh, ...(tokens.get(r.id) ?? [])].filter((t) => !st.retire.includes(t)));
      if (freed.has(r.id) && tokens.get(r.id) && more.size <= 16) more.forEach((t) => fresh.add(t));
    }
    if (await retireNow(client, [...fresh])) st.retire.push(...fresh);
    else {
      freed.clear();
      later = true;
    }
    const dead = rows.filter((r) => tokens.get(r.id)?.every((t) => st.retire.includes(t)));
    if (!dead.length) return;
    const { copy, taken, made } = combine(dead);
    st.left = dead.length > taken.length;
    const s = client.snapshot();
    if (!s || client.ended || changes(copy.base, s.mine) === null) return;
    const files = taken.flatMap((r) => r.files ?? []);
    if (parseVersion(copy.v)?.epoch !== parseVersion(s.v)?.epoch && s.base !== copy.base && !(await askEarlier(client, copy, made))) {
      await run('readwrite', (store) => {
        for (const r of taken) store.delete(r.id);
      });
      return;
    }
    const ours = diff(copy.base, copy.mine);
    const into = (now: string, side: Side) => {
      const theirs = diff(copy.base, now).filter((t) => !ours.some((o) => o.start === t.start && o.end === t.end && o.text === t.text));
      const m = mergePatches(theirs, ours, side, copy.base, false, side);
      return { text: apply(copy.base, m.patches), conflicts: m.conflicts };
    };
    let onto = (text: string) => into(text, 'ours').text;
    if (into(s.mine, 'ours').conflicts.length) {
      if (client.managed) {
        const out = await decide(client, copy.base, copy.mine, s.mine, () => client.snapshot()?.mine ?? s.mine);
        if (!out) return;
        const { choice, shown, text, again } = out;
        onto = again || choice.custom ? (now: string) => rebaseChoice(shown, text, now, choice.side).text : (now: string) => into(now, choice.side).text;
      } else {
        const side = await askSummary(client, copy.base, copy.mine, s.mine, copy.mine);
        onto = (text: string) => into(text, side).text;
      }
    }
    if (client.ended) return;
    for (const f of files) client.shell.media.adopt(f.path, f.blob);
    st.restored = client.shell.changedSlides(copy.base, copy.mine);
    const now = client.snapshot() ?? s;
    const mine = onto(now.mine);
    client.rewrite(onto);
    st.stored = true;
    await run('readwrite', (store) => {
      for (const r of taken) store.delete(r.id);
      store.put({ id: st.id, key: key(), ...now, mine, files: client.shell.media.unsaved(mine).map((f) => ({ path: f.path, blob: f.blob })), beat: Date.now(), made, sealed: sealedOf(client, st) } satisfies Row);
    });
    update();
  } catch {} finally {
    st.merging = false;
    for (const [id, release] of freed) {
      st.freed.delete(id);
      release();
    }
    if (later) st.left = true;
    else if (st.freed.size) {
      st.left = true;
      update();
    }
  }
}

function waiting(client: Client, st: State, s: Copy): number[] {
  const c = st.slides;
  if (c && c.base === s.base && c.mine === s.mine) return c.numbers;
  const numbers = client.shell.changedSlides(s.base, s.mine);
  st.slides = { base: s.base, mine: s.mine, numbers };
  return numbers;
}

export function keptLine(client: Client): { text: string; key: string } | null {
  const st = states.get(client);
  if (!st || client.acked() || !current(client, st)) return null;
  if (st.unavailable) return { text: 'Offline. Keep this page open, since your changes cannot be kept in this browser', key: 'not kept' };
  if (!st.kept) return null;
  const numbers = waiting(client, st, st.kept);
  return { text: `Offline. ${numbers.length ? `Changes${client.shell.onSlides(numbers)}` : 'Your changes'} are kept in this browser`, key: 'kept' };
}

export const keeps = (client: Client): boolean => {
  const st = stateOf(client);
  const s = current(client, st);
  return !s || (!st.unavailable && st.kept?.mine === s.mine && st.kept.v === s.v);
};

export function dropped(client: Client): Promise<unknown> {
  const d = states.get(client)?.dropping;
  return d ? Promise.race([d, new Promise((done) => setTimeout(done, OPEN_WAIT))]) : Promise.resolve();
}

export function restoredLine(client: Client): string | null {
  return states.get(client)?.note ?? null;
}

export function install(client: Client): void {
  const st = stateOf(client);
  let release = (): void => {};
  void locks()?.request(lockOf(st.id), () => new Promise<void>((done) => (release = done))).catch(() => {});

  let locked = false;
  void locks()?.query().then(() => (locked = true), () => {});

  const write = (now: boolean): void => {
    const s = current(client, st);
    if (!s || (!st.stored && s.mine === s.base)) return;
    const t = Date.now();
    const l = st.last;
    const same = !!l && l.base === s.base && l.v === s.v && l.mine === s.mine;
    if (same && t - st.wroteAt < BEAT) return;
    if (same && locked) {
      st.wroteAt = t;
      const again = (): void => {
        if (st.last !== l) return;
        st.last = null;
        write(true);
      };
      void run('readonly', (store) => store.getKey(st.id)).then((k) => k === undefined && again(), again);
      return;
    }
    if (!now && t - st.wroteAt < EVERY) return;
    if (s.mine !== st.madeOf) {
      st.madeOf = s.mine;
      st.made = t;
    }
    st.last = s;
    st.wroteAt = t;
    st.stored = true;
    const files = client.shell.media.unsaved(s.mine).map((f) => ({ path: f.path, blob: f.blob }));
    run('readwrite', (store) => store.put({ id: st.id, key: key(), ...s, files, beat: t, made: st.made, sealed: sealedOf(client, st) } satisfies Row)).then(
      () => {
        if (st.stashedAt && t > st.stashedAt) {
          st.stashedAt = 0;
          unstash(st.id);
        }
        const kept = st.last === s && s.mine !== s.base ? s : null;
        if (!st.unavailable && kept === st.kept) return;
        st.unavailable = false;
        st.kept = kept;
        client.refresh();
      },
      () => {
        st.wroteAt = 0;
        if (st.last === s) st.last = null;
        if (st.unavailable) return;
        st.unavailable = true;
        client.refresh();
      },
    );
  };

  const soon = (): void => {
    if (st.soon) return;
    st.soon = true;
    const go = (): void => {
      if (!st.soon) return;
      st.soon = false;
      write(true);
    };
    requestAnimationFrame(() => setTimeout(go, 0));
    setTimeout(go, 150);
  };

  const drop = (): void => {
    if (st.stashedAt) unstash(st.id);
    st.stashedAt = 0;
    st.stored = false;
    st.kept = null;
    st.last = null;
    const d = (st.dropping = run('readwrite', (s) => s.delete(st.id))
      .catch(() => {})
      .finally(() => {
        if (st.dropping === d) st.dropping = null;
      }));
  };

  const forget = (): void => {
    if ((st.stored || st.stashedAt) && client.acked()) drop();
  };

  const stop = (): void => {
    clearInterval(st.timer);
    st.timer = 0;
  };

  const update = (): void => {
    if (client.ended) return stop();
    if (!client.acked()) {
      st.since ??= Date.now();
      if (!st.timer) st.timer = window.setInterval(tick, EVERY / 2);
      if (!st.kept && client.connection !== 'online') soon();
      return;
    }
    st.since = null;
    stop();
    forget();
    if (st.restored) {
      const numbers = st.restored;
      st.restored = null;
      st.note = `Sent your changes${client.shell.onSlides(numbers)} from before the page was closed`;
      client.refresh();
    }
    if (st.left && !st.merging) void rest(client, st, update);
  };

  const tick = (): void => {
    if (client.acked() || client.ended) return update();
    if (!st.kept && client.connection !== 'online') write(true);
    else if (st.since !== null && Date.now() - st.since >= EVERY) write(false);
  };

  st.wait = (id) =>
    void locks()
      ?.request(lockOf(id), () => new Promise<void>((done) => {
        st.freed.set(id, done);
        st.left = true;
        update();
      }))
      .catch(() => {});

  client.on('state', update);
  client.on('settled', forget);
  client.on('rebased', (before) => {
    if (st.kept?.mine === before) st.kept = client.snapshot();
  });
  client.port.onChange(() => {
    if (st.note) {
      st.note = null;
      client.refresh();
    }
    update();
  });
  const hide = (): void => {
    forget();
    const s = current(client, st);
    if (client.ended || client.acked() || !s || keeps(client)) return;
    const t = Date.now();
    for (const sent of s.sent ? [s.sent, undefined] : [undefined]) {
      try {
        localStorage.setItem(STASH + st.id, JSON.stringify(stashOf({ id: st.id, key: key(), ...s, sent, beat: t, made: s.mine === st.madeOf ? st.made : t, sealed: sealedOf(client, st) })));
        st.stashedAt = t;
        return;
      } catch {}
    }
  };
  window.addEventListener('pagehide', () => {
    hide();
    release();
  });
  window.addEventListener('visibilitychange', () => {
    if (document.hidden) hide();
  });
}
