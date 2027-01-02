import type { App } from '../app.ts';
import { deckAddress, inApp, type Arrival } from '../commands/origin.ts';
import { STORAGE_FULL, without } from '../../session/refused.ts';
import { NOT_TRAJECTORIES, trajectoryText } from '../../session/trajectory.ts';
import { failure, figureLink, post } from '../tex/request.ts';
import { applyTextEdits, classesOf, tokenize } from '../tokens.ts';
import { Dialog, host } from '../ui/dialog.ts';
import { injectStyle, make, touchOnly } from '../ui/dom.ts';
import { taken } from './actions.ts';
import { ROLE_FOLDERS } from '../../layout.mjs';
import { media, roleOf, safeName, type Role } from './store.ts';

type Ref = { start: number; end: number; name: string; path: string };
type Read = Blob | 'refused' | 'missing' | 'other';

export function refsIn(text: string): Ref[] {
  const out: Ref[] = [];
  for (const t of tokenize(text)) {
    if (t.type !== 'start') continue;
    const isMedia = /^(img|video|source)$/.test(t.name);
    for (const a of t.attrs) {
      if (a.value === null || !(a.name === 'data-trajectories' || (isMedia && (a.name === 'src' || a.name === 'poster')) || (t.name === 'img' && a.name === 'data-pdf'))) continue;
      const path = a.value.trim().replace(/&amp;/g, '&');
      if (path && !/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(path)) out.push({ start: a.start, end: a.end, name: a.name, path });
    }
  }
  return out;
}

type Figure = { start: number; end: number; name: string; tag: string };
export function figuresIn(text: string): Figure[] {
  return tokenize(text).flatMap((t) => {
    if (t.type !== 'start' || !classesOf(t).includes('tikz')) return [];
    const a = t.attrs.find((a) => a.name === 'data-figure');
    const name = a?.value?.trim() ?? '';
    return a && /^[\w-]+$/.test(name) ? [{ start: a.start, end: a.end, name, tag: text.slice(t.start, t.end) }] : [];
  });
}
export const figureFiles = (name: string): string[] => ['tex', 'js'].map((ext) => `${ROLE_FOLDERS.tikz}/${name}.${ext}`);

const MEDIA = /\.(png|jpe?g|gif|webp|avif|svg|bmp|mp4|m4v|webm|mov|ogv|pdf)$/i;
const isTrajectory = (r: Ref): boolean => r.name === 'data-trajectories';
const isMedia = (r: Ref): boolean => !isTrajectory(r) && MEDIA.test(r.path.split(/[?#]/)[0]);
const carried = (r: Ref): boolean => isMedia(r) || isTrajectory(r);

async function fetched(url: string, size = -1, credentials: RequestCredentials = 'same-origin'): Promise<Read> {
  try {
    const r = await fetch(url, { signal: stop.signal, credentials });
    const page = /^text\/html\b/i.test(r.headers.get('content-type') ?? '') && !/\.html?$/i.test(new URL(url).pathname);
    const length = r.headers.get('content-length');
    if (r.ok && !page && size >= 0 && length && !r.headers.has('content-encoding') && +length !== size) {
      void r.body?.cancel();
      return 'other';
    }
    return r.ok && !page ? await r.blob() : 'missing';
  } catch {
    return stop.signal.aborted ? 'missing' : 'refused';
  }
}

async function here(path: string, size: number): Promise<Blob | 'other' | null> {
  const own = media.get(path);
  if (own) return own.blob;
  const r = await fetched(new URL(path, location.href).href, size);
  return r instanceof Blob || r === 'other' ? r : null;
}

async function same(a: Blob, b: Blob | 'other' | null): Promise<boolean> {
  if (!(b instanceof Blob) || a.size !== b.size) return false;
  const [x, y] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]).then((v) => v.map((buf) => new Uint8Array(buf)));
  return x.every((v, i) => v === y[i]);
}

const roleIn = (refs: Ref[], blob: Blob, name: string): Role => {
  if (refs.some(isTrajectory)) return 'backdrop';
  if (refs.some((r) => r.name === 'data-pdf')) return 'pdf';
  if (refs.some((r) => r.name === 'poster')) return 'poster';
  return roleOf({ type: blob.type, name });
};

async function pathFor(blob: Blob, name: string, folder: string, isTaken: (path: string) => boolean): Promise<{ path: string; fresh: boolean }> {
  const clean = safeName(name, 'file');
  const dot = clean.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
  for (let i = 1; ; i++) {
    if (i > 100) return { path: `${folder}/${stem}-${Date.now().toString(36)}${ext}`, fresh: true };
    const path = `${folder}/${i === 1 ? clean : `${stem}-${i}${ext}`}`;
    const there = await here(path, blob.size);
    if (await same(blob, there)) return { path, fresh: false };
    if (!there && !isTaken(path)) return { path, fresh: true };
  }
}

type Folder = (path: string) => Promise<Blob | null>;
type DirectoryPicker = (o: { id: string; mode: 'read' }) => Promise<FileSystemDirectoryHandle>;
const picker = (): DirectoryPicker | undefined => (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
const canPick = (): boolean => !!picker() || ('webkitdirectory' in HTMLInputElement.prototype && !touchOnly());

const folders = new Map<string, Folder>();
let dialog: Dialog | null = null;
let busy: Dialog | null = null;
let stop = new AbortController();
let opened = Infinity;
const DELAY = 400;
const BUSY = `dialog.beeson-edit-dialog.paste-busy[open], dialog.beeson-edit-dialog.paste-busy[open]::backdrop { animation: beeson-busy ${DELAY}ms step-end; }
@keyframes beeson-busy { from { opacity: 0; } }`;
function showBusy(): void {
  opened = Infinity;
  void busy?.open();
  requestAnimationFrame((at) => (opened = at));
}
let picked: Promise<Folder | null> = Promise.resolve(null);

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const parts = (path: string): string[] => path.split(/[?#]/)[0].split('/').filter((p) => p && p !== '.').map(decoded);

async function inHandle(dir: FileSystemDirectoryHandle, path: string): Promise<Blob | null> {
  try {
    const p = parts(path);
    let d = dir;
    for (const name of p.slice(0, -1)) d = await d.getDirectoryHandle(name);
    return await (await d.getFileHandle(p.at(-1)!)).getFile();
  } catch {
    return null;
  }
}

function pick(): Promise<Folder | null> {
  const show = picker();
  if (show) return show({ id: 'beeson-paste', mode: 'read' }).then((dir) => (path: string) => inHandle(dir, path), () => null);
  return new Promise((done) => {
    const input = make('input') as HTMLInputElement;
    input.type = 'file';
    input.webkitdirectory = true;
    input.style.display = 'none';
    const finish = (files: File[]) => {
      input.remove();
      const byPath = new Map(files.map((f) => [f.webkitRelativePath.split('/').slice(1).join('/'), f]));
      done(files.length ? async (path) => byPath.get(parts(path).join('/')) ?? null : null);
    };
    input.addEventListener('change', () => finish([...(input.files ?? [])]));
    input.addEventListener('cancel', () => finish([]));
    host().append(input);
    input.click();
  });
}

async function folderOf(address: string, where: string): Promise<Folder | null> {
  const kept = folders.get(address);
  if (kept) return kept;
  picked = Promise.resolve(null);
  dialog ??= new Dialog({
    title: 'Choose the folder of the copied deck',
    text: '',
    buttons: [
      { label: 'Choose Folder…', value: 'choose', primary: true },
      { label: 'Paste Without Files', value: 'cancel' },
    ],
    className: 'deck-folder',
    onButton: (v) => {
      if (v === 'choose') picked = pick();
    },
  });
  dialog.text.textContent = `The images, videos, figures, and backdrops that you pasted are files in ${where}. You have to choose this folder before they can be read.`;
  busy?.close(null);
  const v = await dialog.open('choose');
  showBusy();
  if (v !== 'choose') return null;
  const stopped = new Promise<null>((done) => stop.signal.addEventListener('abort', () => done(null)));
  return Promise.race([picked, stopped]);
}

export const listed = (n: string[]) => (n.length < 3 ? n.join(' and ') : `${n.slice(0, -1).join(', ')}, and ${n.at(-1)}`);

export async function carryFiles(app: App, arrival: Arrival): Promise<void> {
  const all = arrival.texts.map(refsIn);
  if (arrival.origin.session && new URL('.', arrival.origin.deck).href === new URL('.', deckAddress()).href) return;
  const skipped = [...new Set(all.flat().filter((r) => !carried(r)).map((r) => r.path))];
  if (skipped.length) arrival.notes.push(`${listed(skipped)} ${skipped.length > 1 ? 'were' : 'was'} not copied, since a paste copies only images, videos, PDF files, and trajectory files. Copy ${skipped.length > 1 ? 'them' : 'it'} into the folder of this talk by hand.`);
  const refs = all.map((list) => list.filter(carried));
  const paths = [...new Set(refs.flat().map((r) => r.path))];
  if (!paths.length && !arrival.texts.some((text) => figuresIn(text).length)) return;
  stop = new AbortController();
  injectStyle('paste-busy', BUSY);
  busy ??= new Dialog({ title: 'Copying the files of what you pasted…', buttons: [{ label: 'Stop', value: 'stop' }], className: 'paste-busy', dismissable: false, stay: ['stop'], onButton: () => performance.now() - opened >= DELAY && stop.abort() });
  showBusy();
  try {
    await carry(app, arrival, refs, paths);
  } finally {
    busy.close(null);
  }
}

async function carry(app: App, arrival: Arrival, refs: Ref[][], paths: string[]): Promise<void> {
  const read = new Map<string, Read>();
  const session = !!arrival.origin.session;
  const base = new URL('.', arrival.origin.deck).href;
  const reachable = (url: URL) => url.origin === location.origin && url.href.startsWith(base);
  const grant = arrival.origin.grant && inApp() ? arrival.origin.grant : null;
  const name = session ? '' : decoded(new URL('.', arrival.origin.deck).pathname.split('/').filter(Boolean).pop() ?? '');
  const from = session ? 'the talk folder of the session that you copied from' : name ? `the folder ${name}` : arrival.origin.deck;
  const link = figureLink();
  let granted = false;
  let refused = false;
  let unread = false;
  let folder: Folder | null | undefined;
  const readAll = async (wanted: string[]): Promise<void> => {
    for (const p of wanted) {
      const url = new URL(p, arrival.origin.deck);
      let r: Read = session || !reachable(url) || refused ? 'refused' : await fetched(url.href);
      if (r === 'refused') refused = true;
      if (r === 'refused' && grant && !stop.signal.aborted) {
        const given = await fetched(new URL(`.copy/${grant}/${encodeURIComponent(p)}`, location.href).href);
        if (given instanceof Blob) {
          r = given;
          granted = true;
        }
      }
      read.set(p, r);
    }
    if (granted || !link) for (const p of wanted) if (!paths.includes(p) && read.get(p) === 'refused') read.set(p, 'missing');
    const closed = wanted.filter((p) => read.get(p) === 'refused');
    if (!closed.length) return;
    unread = true;
    if (folder === undefined) folder = canPick() ? await folderOf(arrival.origin.deck, session ? from : `the folder ${name ? `${name} ` : ''}of ${arrival.origin.deck}`) : null;
    if (!folder) return;
    for (const p of closed) read.set(p, stop.signal.aborted ? 'missing' : ((await folder(p)) ?? 'missing'));
    if (closed.some((p) => read.get(p) instanceof Blob)) folders.set(arrival.origin.deck, folder);
  };
  const figures = new Map(arrival.texts.flatMap(figuresIn).map((f) => [f.name, f.tag]));
  await readAll([...paths, ...[...figures.keys()].flatMap(figureFiles)]);
  const bad: string[] = [];
  const tracks = new Set(refs.flat().filter(isTrajectory).map((r) => r.path));
  for (const p of tracks) {
    const blob = read.get(p);
    if (!(blob instanceof Blob)) continue;
    const found = trajectoryText(await blob.text());
    if (found) read.set(p, new Blob([found], { type: 'text/javascript' }));
    else bad.push(p);
  }
  const isTaken = taken(app);
  const to = new Map<string, string>();
  const lost: string[] = [];
  for (const p of paths) {
    const blob = read.get(p);
    if (bad.includes(p)) continue;
    if (!(blob instanceof Blob) || stop.signal.aborted) {
      lost.push(p);
      continue;
    }
    if (await same(blob, await here(p, blob.size))) continue;
    const name = decoded(p.split(/[?#]/)[0].split('/').pop() ?? '');
    const kept = tracks.has(p) ? name.replace(/(\.js)?$/i, '.js') : name;
    const role = roleIn(
      refs.flat().filter((r) => r.path === p),
      blob,
      kept,
    );
    const { path, fresh } = await pathFor(blob, kept, ROLE_FOLDERS[role], isTaken);
    if (stop.signal.aborted) {
      lost.push(p);
      continue;
    }
    const file = path.slice(path.lastIndexOf('/') + 1);
    const why = fresh ? media.refuse?.(new File([blob], file, { type: blob.type })) : null;
    if (why) {
      arrival.notes.push(`${p} was not copied: ${why}${why.endsWith('.') ? '' : '.'}`);
      continue;
    }
    to.set(p, fresh ? media.add(blob, file, isTaken, 'file', role).path : path);
  }
  arrival.texts = arrival.texts.map((text, i) => {
    let out = text;
    for (const r of [...refs[i]].reverse()) if (to.has(r.path)) out = `${out.slice(0, r.start)}${r.name}="${to.get(r.path)}"${out.slice(r.end)}`;
    return out;
  });
  lost.push(...(await carryFigures(app, arrival, figures, async (p) => {
    if (!read.has(p)) await readAll([p]);
    const r = read.get(p);
    return r instanceof Blob && !stop.signal.aborted ? r : null;
  })));
  const why = unread && !canPick() ? ', since your browser cannot open folders' : '';
  if (lost.length) arrival.notes.push(`${listed(lost)} ${lost.length > 1 ? 'were' : 'was'} not copied from ${from}${why}.`);
  if (bad.length) arrival.notes.push(`${listed(bad)} ${bad.length > 1 ? 'were' : 'was'} not copied, since ${NOT_TRAJECTORIES}.`);
}

const base64 = (blob: Blob): Promise<string> =>
  new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result).replace(/^[^,]*,/, ''));
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(blob);
  });

async function carryFigures(app: App, arrival: Arrival, figures: Map<string, string>, read: (path: string) => Promise<Blob | null>): Promise<string[]> {
  const link = figureLink();
  const to = new Map<string, string>();
  const gone: string[] = [];
  const lost: string[] = [];
  for (const [name, tag] of figures) {
    const own = figureFiles(name);
    if (!link) {
      const blobs = await Promise.all(own.map(read));
      const kept = blobs.some(Boolean) && (await Promise.all(blobs.map(async (blob, i) => !blob || same(blob, await here(own[i], blob.size))))).every(Boolean);
      if (kept) continue;
      gone.push(name);
      lost.push(own[0]);
      continue;
    }
    const files: Record<string, string | null> = {};
    let needs = own;
    while (needs.length) {
      for (const p of needs) {
        const blob = await read(p);
        files[p] = blob && (await base64(blob));
        if (!blob && !/\.js$|^preamble\.tex$/.test(p) && !p.endsWith(`/${name}.tex`)) lost.push(p);
      }
      const { status, value } = await post(link, 'transfer', { name, tag, files }).catch((e: unknown) => ({ status: 0, value: { error: String(e) } as Record<string, unknown> }));
      needs = status === 200 && Array.isArray(value?.needs) ? value.needs : [];
      if (needs.length) continue;
      if (value?.error === STORAGE_FULL) {
        arrival.full = true;
        arrival.texts = arrival.texts.map((text) => without('', text, name, { old: null, box: true }, () => false)).filter((text) => text.trim());
        continue;
      }
      if (typeof value?.name === 'string') to.set(name, value.name);
      else gone.push(name);
      if (status === 200 && value?.name === null) lost.push(own[0]);
      else if (status !== 200) arrival.notes.push(`${own[0]} was not copied: ${failure({ status, value }).message}.`);
    }
  }
  await freeFigures(app, arrival, gone, to);
  return lost;
}

async function freeFigures(app: App, arrival: Arrival, gone: string[], to = new Map<string, string>()): Promise<void> {
  if (!gone.length && !to.size) return;
  const named = new Set([...figuresIn(app.files.render()).map((f) => f.name), ...to.values()]);
  const taken = async (name: string): Promise<boolean> => named.has(name) || !!window.beesonFigures?.[name] || (await Promise.all(figureFiles(name).map((p) => here(p, -1)))).some(Boolean);
  for (const name of gone) {
    let free = name;
    for (let i = 2; await taken(free); i++) free = `${name}-${i}`;
    named.add(free);
    to.set(name, free);
  }
  arrival.texts = arrival.texts.map((text) => applyTextEdits(text, figuresIn(text).map(({ start, end, name }) => ({ start, end, text: `data-figure="${to.get(name) ?? name}"` }))));
}

export async function leaveFigures(app: App, arrival: Arrival): Promise<void> {
  const gone = [...new Set(arrival.texts.flatMap(figuresIn).map((f) => f.name))];
  await freeFigures(app, arrival, gone);
  const lost = gone.map((name) => figureFiles(name)[0]);
  if (lost.length) arrival.notes.push(`${listed(lost)} ${lost.length > 1 ? 'were' : 'was'} not copied.`);
}
