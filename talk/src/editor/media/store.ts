import { ROLE_FOLDERS } from '../../layout.mjs';
import { movedPath, type Move } from '../../references.ts';
import { LOGO_ATTRS } from '../tokens.ts';
import { pageKey } from '../../session/client/page-key.ts';

export type Kind = 'image' | 'video';
export type Role = keyof typeof ROLE_FOLDERS;
export type MediaFile = { path: string; blob: Blob; url: string; saved: boolean };

const DB = 'beeson-media';
const STORE = 'files';
const deck = pageKey;

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i;
const VIDEO_EXT = /\.(mp4|m4v|webm|mov|ogv)$/i;

export const isPdf = (file: { type: string; name: string }): boolean => file.type === 'application/pdf' || (!file.type && /\.pdf$/i.test(file.name));

export function kindOf(file: { type: string; name: string }): Kind | null {
  if (isPdf(file)) return 'image';
  if (file.type.startsWith('image/') || (!file.type && IMAGE_EXT.test(file.name))) return 'image';
  if (file.type.startsWith('video/') || (!file.type && VIDEO_EXT.test(file.name))) return 'video';
  return null;
}

export function roleOf(file: { type: string; name: string }): Role {
  if (isPdf(file)) return 'pdf';
  const kind = kindOf(file) ?? kindOf({ type: '', name: file.name });
  if (kind) return kind;
  return /\.csv$/i.test(file.name) ? 'table' : 'backdrop';
}

const STEM = 80;
const fit = (stem: string, max = STEM) => stem.slice(0, max).replace(/[-_]+$/, '');

export function safeName(name: string, fallback: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  const clean = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  let stem = fit(clean(dot > 0 ? base.slice(0, dot) : base).replace(/\./g, '-').replace(/-{2,}/g, '-').replace(/^[-_]+/, '')) || fallback;
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/.test(stem)) stem = `${stem}-file`;
  const ext = dot > 0 ? clean(base.slice(dot + 1)) : '';
  return ext ? `${stem}.${ext}` : stem;
}

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
const suffix = () => `-${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => DIGITS[b % 36]).join('')}`;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const names = (text: string, path: string): boolean => new RegExp(`=\\s*(["']?)${escapeRe(path)}\\1(?=[\\s>/])`).test(text);

type Row = { deck: string; path: string; blob: Blob };

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((done, fail) => {
    r.onsuccess = () => done(r.result);
    r.onerror = () => fail(r.error);
  });
}

function moveEarlier(d: IDBDatabase): Promise<void> {
  const from = location.href.split(/[?#]/)[0];
  const earlier = IDBKeyRange.bound([from, ''], [from, '￿']);
  return new Promise((done) => {
    try {
      const t = d.transaction(STORE, 'readwrite');
      const s = t.objectStore(STORE);
      const q = s.getAll(earlier);
      q.onsuccess = () => {
        if (!q.result.length) return;
        for (const row of q.result as Row[]) {
          const k = s.getKey([deck(), row.path]);
          k.onsuccess = () => k.result === undefined && s.put({ ...row, deck: deck() } satisfies Row);
        }
        s.delete(earlier);
      };
      t.oncomplete = t.onerror = t.onabort = () => done();
    } catch {
      done();
    }
  });
}

let opened: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  opened ??= new Promise((done, fail) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: ['deck', 'path'] });
    r.onsuccess = () => void moveEarlier(r.result).then(() => done(r.result));
    r.onerror = () => fail(r.error);
  });
  return opened;
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const s = (await db()).transaction(STORE, mode).objectStore(STORE);
  return request(fn(s));
}

const ofDeck = () => IDBKeyRange.bound([deck(), ''], [deck(), '￿']);

const LINKS = ['src', 'poster', ...LOGO_ATTRS];

export class MediaStore {
  listed: string[] = [];
  refuse: ((file: File) => string | null) | null = null;
  unique: (() => boolean) | null = null;
  private readonly suffixed = new Set<string>();
  private readonly byPath = new Map<string, MediaFile>();
  private readonly byUrl = new Map<string, MediaFile>();
  private kept: Promise<unknown> = Promise.resolve();

  add(blob: Blob, name: string, taken: (path: string) => boolean, fallback = 'file', role = roleOf({ type: blob.type, name })): MediaFile {
    const folder = ROLE_FOLDERS[role];
    const clean = safeName(name, fallback);
    const dot = clean.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
    let path: string;
    if (this.unique?.() && ![...this.suffixed].some((s) => stem === s || stem.startsWith(`${s}-`))) {
      let named: string;
      do {
        named = fit(stem, STEM - 5) + suffix();
        path = `${folder}/${named}${ext}`;
      } while (this.byPath.has(path) || taken(path));
      this.suffixed.add(named);
    } else path = this.free(`${folder}/${clean}`, taken);
    return this.put({ path, blob, url: URL.createObjectURL(blob), saved: false }, true);
  }

  private free(path: string, taken: (path: string) => boolean): string {
    const slash = path.lastIndexOf('/');
    const dot = path.lastIndexOf('.');
    const [stem, ext] = dot > slash ? [path.slice(slash + 1, dot), path.slice(dot)] : [path.slice(slash + 1), ''];
    for (let i = 2; this.byPath.has(path) || taken(path); i++) path = `${path.slice(0, slash + 1)}${fit(stem, STEM - 1 - String(i).length)}-${i}${ext}`;
    return path;
  }

  adopt(path: string, blob: Blob): MediaFile {
    return this.byPath.get(path) ?? this.put({ path, blob, url: URL.createObjectURL(blob), saved: false }, false);
  }

  private put(f: MediaFile, keep: boolean): MediaFile {
    this.byPath.set(f.path, f);
    this.byUrl.set(f.url, f);
    if (keep) this.keep(() => tx('readwrite', (s) => s.put({ deck: deck(), path: f.path, blob: f.blob } satisfies Row)));
    return f;
  }

  private keep(fn: () => Promise<unknown>): void {
    this.kept = this.kept.then(fn).catch(() => {});
  }

  idle(): Promise<unknown> {
    return this.kept;
  }

  get(path: string | null): MediaFile | null {
    return (path && this.byPath.get(path)) || null;
  }

  pathOf(value: string | null): string | null {
    if (!value) return value;
    return this.byUrl.get(value)?.path ?? value;
  }

  unsaved(text: string): MediaFile[] {
    return [...this.byPath.values()].filter((f) => !f.saved && names(text, f.path));
  }

  saved(files: MediaFile[]): void {
    for (const f of files) {
      f.saved = true;
      const path = f.path;
      this.keep(() => tx('readwrite', (s) => s.delete([deck(), path])));
    }
  }

  moved(moves: readonly Move[]): void {
    for (const [f, to] of [...this.byPath.values()].map((f) => [f, movedPath(f.path, moves)] as const)) if (to !== null) this.move(f, to);
  }

  renamed(f: MediaFile, path: string, taken: (path: string) => boolean): void {
    const other = this.byPath.get(path);
    this.move(f, path);
    if (other && other !== f && !other.saved) this.move(other, this.free(path, taken));
  }

  private move(f: MediaFile, path: string): void {
    const from = f.path;
    if (this.byPath.get(from) === f) this.byPath.delete(from);
    f.path = path;
    this.byPath.set(path, f);
    if (!f.saved) this.keep(() => tx('readwrite', (s) => (s.delete([deck(), from]), s.put({ deck: deck(), path, blob: f.blob } satisfies Row))));
  }

  resolveText(html: string): string {
    return html.replace(/(\s(?:src|poster)=")([^"]*)"/g, (all, head: string, path: string) => {
      const f = this.byPath.get(path);
      return f ? `${head}${f.url}"` : all;
    });
  }

  resolve(root: Element): void {
    for (const el of [root, ...root.querySelectorAll('img, video, source')]) {
      if (!el.matches('img, video, source, body')) continue;
      this.hook(el);
      for (const attr of LINKS) {
        const f = this.byPath.get(el.getAttribute(attr) ?? '');
        if (f) el.setAttribute(attr, f.url);
      }
    }
  }

  private readonly hooked = new WeakSet<Element>();
  private hook(el: Element): void {
    if (this.hooked.has(el)) return;
    this.hooked.add(el);
    const set = Element.prototype.setAttribute;
    el.setAttribute = (name: string, value: string) => set.call(el, name, LINKS.includes(name) ? (this.byPath.get(value)?.url ?? value) : value);
  }

  async load(wanted: Promise<boolean>): Promise<number> {
    const read = this.kept.then(async () => {
      const rows = (await tx('readonly', (s) => s.getAll(ofDeck()))) as Row[];
      if (await wanted) return rows;
      await tx('readwrite', (s) => s.delete(ofDeck()));
      return [];
    });
    this.kept = read.catch(() => {});
    let rows: Row[];
    try {
      rows = await read;
    } catch {
      return 0;
    }
    for (const r of rows) if (!this.byPath.has(r.path)) this.put({ path: r.path, blob: r.blob, url: URL.createObjectURL(r.blob), saved: false }, false);
    return rows.length;
  }
}

export const media = new MediaStore();
