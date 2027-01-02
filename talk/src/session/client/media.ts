import type { MediaFile } from '../../editor/media/store.ts';
import type { SrcEl } from '../../editor/source.ts';
import { type Attr, LOGO_ATTRS, tokenize } from '../../editor/tokens.ts';
import { bustLogos, bustMedia, renewal } from '../../media-bust.ts';
import { diff } from '../patch.ts';
import { type Former, formerOf, STORAGE_FULL, without } from '../refused.ts';
import type { Client } from './client.ts';
import { Failure } from './transport.ts';

const MB = 1024 * 1024;
const HOST_MAX = 64 * MB;
const GUEST_MAX = 16 * MB;
const TAKEN = /\.(png|jpe?g|gif|webp|avif|svg|bmp|mp4|m4v|webm|mov|ogv|pdf|js)$/i;
const SCRIPT = /\.js$/i;
const VIDEO = /\.(mp4|m4v|webm|mov|ogv)$/i;
const UPLOAD_WAIT = 30_000;
const UPLOAD_PER_MB = 1000;
const broken = (el: Element): boolean =>
  el instanceof HTMLImageElement ? el.complete && !el.naturalWidth : el.closest('video')?.networkState === HTMLMediaElement.NETWORK_NO_SOURCE;
export const FAILED = (path: string) => `Could not send ${path}. Try again`;
const FINAL = new Set([403, 409, 413, 414, 415]);

type State = { busy: boolean; failed: string | null; network: boolean; lost: string | null };
const states = new WeakMap<Client, State>();

async function sha256(blob: Blob): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    return Array.from(new Uint8Array(await subtle.digest('SHA-256', await blob.arrayBuffer())), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

function inserted(base: string, text: string): [number, number][] {
  const out: [number, number][] = [];
  let shift = 0;
  for (const p of diff(base, text)) {
    out.push([p.start + shift, p.start + shift + p.text.length]);
    shift += p.text.length - (p.end - p.start);
  }
  return out;
}

function trajectoriesIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const t of tokenize(text)) {
    if (t.type !== 'start') continue;
    const value = t.attrs.find((a) => a.name === 'data-trajectories')?.value;
    if (value) out.add(value);
  }
  return out;
}

export function failedLine(client: Client): string | null {
  const failed = states.get(client)?.failed;
  return failed ? FAILED(failed) : null;
}

export const lostLine = (client: Client): string | null => states.get(client)?.lost ?? null;

export function retry(client: Client): void {
  const st = states.get(client);
  if (!st?.failed) return;
  st.failed = null;
  client.refresh();
  client.rewrite();
}

export function install(client: Client): void {
  const store = client.shell.media;
  const st: State = { busy: false, failed: null, network: false, lost: null };
  states.set(client, st);
  const wait = Number(new URLSearchParams(location.search).get('session-upload-wait')) || UPLOAD_WAIT;
  let moved = false;
  const stuck = new WeakSet<Element>();
  const given = new Map<MediaFile, string>();
  let first = new Map<MediaFile, Former>();
  const sent = new Set<MediaFile>();
  const former = new Map<string, MediaFile>();
  const named = new WeakMap<Element, { file: MediaFile; from: string }>();
  const pdfOf = (el: Element, live: string | null): string | null => {
    if (!live || el.localName !== 'img') return null;
    const b = named.get(el);
    return ((b?.from === live ? b.file : null) ?? store.get(live) ?? former.get(live))?.path ?? null;
  };
  let settling = false;

  store.refuse = (file) => {
    if (!TAKEN.test(file.name)) {
      const ext = /\.[^./]+$/.exec(file.name)?.[0].toLowerCase();
      const advice = file.type.startsWith('image/') ? 'a PNG or a JPEG' : file.type.startsWith('video/') ? 'an MP4 or a WebM' : 'a PNG, a JPEG, an MP4, or a WebM';
      return `${ext ? `${ext} files` : 'Files without an extension'} are not supported. Use ${advice}.`;
    }
    const video = file.type.startsWith('video/') || (!file.type && VIDEO.test(file.name));
    const max = client.host && video ? HOST_MAX : GUEST_MAX;
    if (file.size > max) return `${file.name} is too large. The limit is ${max / MB} MB.`;
    return null;
  };
  store.unique = () => client.people.some((p) => p.client !== client.client);

  function scan(): { el: Element; name: string; path: string }[] {
    const { pairing, source, tagEdits } = client.app;
    if (!pairing || !source) return [];
    let ranges: [number, number][] | null = null;
    const own = (s: SrcEl, a: Attr) => {
      if (s.source !== source) return true;
      ranges ??= inserted(client.base?.text ?? source.text, source.text);
      return ranges.some(([from, to]) => a.start >= from && a.end <= to);
    };
    const out: { el: Element; name: string; path: string }[] = [];
    for (const el of [document.body, ...client.app.slides().querySelectorAll('img, video, source, [data-trajectories]')]) {
      const s = pairing.elements.get(el) ?? pairing.inner.get(el);
      if (!s || stuck.has(el)) continue;
      for (const name of ['src', 'poster', 'data-pdf', 'data-trajectories', ...LOGO_ATTRS]) {
        const live = el.getAttribute(name);
        const path = name === 'data-trajectories' ? (live && former.get(live)?.path) || null : name === 'data-pdf' ? pdfOf(el, live) : store.pathOf(live);
        if (!path || path === live) continue;
        const edit = tagEdits.get(el)?.attrs?.[name];
        const a = s.attrs.find((x) => x.name === name);
        const written = edit !== undefined ? edit : (a?.value ?? null);
        if (written === null || written === path) continue;
        if (edit !== undefined || (a && own(s, a))) out.push({ el, name, path });
        else el.setAttribute(name, written);
      }
    }
    return out;
  }

  function rename(text: string): string {
    const writes = scan();
    if (!writes.length) return text;
    const { app } = client;
    if (!app.history.settled || app.doc.busy) {
      later();
      return text;
    }
    for (const { el, name, path } of writes) {
      try {
        app.doc.setTag(el, { attrs: { [name]: path } }, 'rename');
        app.history.discard();
      } catch {}
      if (app.tagEdits.get(el)?.attrs?.[name] !== path) stuck.add(el);
    }
    return client.port.text();
  }

  function later(): void {
    if (settling) return;
    settling = true;
    void Promise.all([client.app.history.settle(), client.app.doc.idle()]).then(() => {
      settling = false;
      client.rewrite(rename);
    });
  }

  const takenOut = (f: MediaFile) => (text: string): string => {
    const base = client.base?.text ?? text;
    const out = without(base, text, f.path, first.get(f) ?? formerOf(base, text, f.path), (path) => [...sent].some((s) => s.path === path));
    if (unsaved(out).includes(f)) given.set(f, STORAGE_FULL);
    else if (out !== text) client.app.fail(new Error(STORAGE_FULL));
    return out;
  };

  async function upload(files: MediaFile[]): Promise<void> {
    st.busy = true;
    let full: MediaFile | null = null;
    let renamed = false;
    let f: MediaFile | null = null;
    try {
      for (f of files) {
        const hash = await sha256(f.blob);
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), wait + (UPLOAD_PER_MB * f.blob.size) / MB);
        let response: Response;
        let answer: { path?: unknown; error?: unknown } | null;
        try {
          response = await fetch(client.url(`media/${encodeURIComponent(f.path)}`, { token: client.token }), { method: 'PUT', body: f.blob, headers: { 'Content-Type': f.blob.type || 'application/octet-stream', ...(hash && { 'x-content-sha256': hash }) }, cache: 'no-store', signal: abort.signal });
          const body = await response.text();
          try {
            answer = JSON.parse(body);
          } catch {
            answer = { error: body.trim() || undefined };
          }
        } catch (e) {
          throw new Failure(0, e instanceof Error ? e.message : String(e));
        } finally {
          clearTimeout(timer);
        }
        const error = typeof answer?.error === 'string' ? answer.error : `the upload was refused with status ${response.status}`;
        if (error === STORAGE_FULL) {
          full = f;
          break;
        }
        if (FINAL.has(response.status)) {
          given.set(f, error);
          continue;
        }
        if (!response.ok || typeof answer?.path !== 'string') throw new Failure(response.ok ? 0 : response.status, error);
        store.saved([f]);
        if (answer.path !== f.path) {
          for (const el of client.app.slides().querySelectorAll('img[data-pdf]')) {
            const from = el.getAttribute('data-pdf')!;
            const file = store.get(from);
            if (file) named.set(el, { file, from });
          }
          former.set(f.path, f);
          const now = client.snapshot();
          store.renamed(f, answer.path, (path) => !!now && (now.base.includes(path) || now.mine.includes(path)));
          renamed = moved = true;
        }
      }
    } catch (e) {
      st.failed = f?.path || 'a file';
      st.network = !(e instanceof Failure) || e.retried || e.status === 404;
    } finally {
      st.busy = false;
    }
    if (st.failed) client.refresh();
    const write = renamed ? rename : undefined;
    client.rewrite(full ? (text) => takenOut(full!)(write?.(text) ?? text) : write);
  }

  const lose = (named: MediaFile[]): void => {
    const lost = named.find((f) => given.has(f));
    const folder = lost ? lost.path.slice(0, lost.path.lastIndexOf('/') + 1) : '';
    const line = lost ? given.get(lost) === STORAGE_FULL ? STORAGE_FULL : `${lost.path} is not in the talk folder, since ${given.get(lost)}. Delete it from the deck, or ${client.host ? `add the file to ${folder} by hand and reload the page` : `ask the host to add the file to ${folder}, then reload the page`}.` : null;
    if (line === st.lost) return;
    st.lost = line;
    client.refresh();
  };

  const unsaved = (text: string): MediaFile[] => {
    const named = store.unsaved(text);
    if (!named.some((f) => SCRIPT.test(f.path))) return named;
    const tracks = trajectoriesIn(text);
    return named.filter((f) => !SCRIPT.test(f.path) || tracks.has(f.path));
  };

  client.hooks.ready = (text) => {
    if (client.ended) return true;
    const named = unsaved(text);
    lose(named);
    const files = named.filter((f) => !given.has(f));
    const base = client.base?.text ?? text;
    first = new Map(files.map((f) => [f, first.get(f) ?? formerOf(base, text, f.path)]));
    for (const f of files) sent.add(f);
    if (files.length) {
      if (!st.busy && !st.failed) void upload(files);
      return false;
    }
    if (st.failed) {
      st.failed = null;
      client.refresh();
    }
    if (moved && scan().length) {
      later();
      return false;
    }
    return true;
  };

  client.hooks.held = (text) => (client.ended || (moved && scan().length) ? [] : unsaved(text).filter((f) => !given.has(f)).map((f) => f.path));

  client.on('me', () => st.failed && st.network && retry(client));
  client.on('applied', () => {
    if (given.size && !client.ended) lose(unsaved(client.port.text()));
  });
  const lastMedia = new Map<string, string>();
  const reused = new Map<string, string>();
  let listed: Record<string, string> = {};
  let based = false;
  client.on('media', (hashes) => {
    const changed = new Map<string, string>();
    const added = new Set<string>();
    if (based) bustLogos(listed, hashes);
    listed = hashes;
    store.listed = Object.keys(hashes);
    for (const [path, hash] of Object.entries(hashes)) {
      const prev = lastMedia.get(path);
      lastMedia.set(path, hash);
      if (!based || prev === hash) continue;
      changed.set(path, renewal(hash));
      if (prev === undefined) added.add(path);
      else reused.set(path, changed.get(path)!);
    }
    based = true;
    if (!changed.size) return;
    bustMedia(client.app.slides(), changed, (el, path) => !added.has(path) || broken(el));
  });
  client.app.onRefresh(['content', 'structure'], () => reused.size && bustMedia(client.app.slides(), reused));
  let was = client.connection;
  client.on('state', () => {
    const now = client.connection;
    if (now === 'online' && was !== 'online' && st.failed && st.network) retry(client);
    if (now === 'ended') {
      store.refuse = null;
      store.unique = null;
    }
    was = now;
  });
}
