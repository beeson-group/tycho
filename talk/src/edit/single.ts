import { open, readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { decodeAttr, LOGO_ATTRS, tokenize, withTheme, type Attr } from '../editor/tokens.ts';
import { dataFileOf } from '../backdrop-files.ts';
import { ROLE_FOLDERS } from '../layout.mjs';
import { dirInside, fileInside, MIME, segmentsOf, type Overlays } from './http.ts';
import { Changed } from './zip.ts';

const AT = 'http://talk.invalid/t/';
const WHAT = 'the single web page was downloaded';
const LOADED: Record<string, string[]> = { script: ['src'], img: ['src'], video: ['src', 'poster'], audio: ['src'], source: ['src'], track: ['src'], body: LOGO_ATTRS };
const LINKED = /^(stylesheet|icon|shortcut|apple-touch-icon|apple-touch-icon-precomposed|mask-icon)$/i;
const MATHJAX = /(^|\/)vendor\/mathjax\/tex-svg\.js$/;
const OPEN = 'Beeson.trajectories(';
const CLOSE = ');\n';
const BLOCK = 3 * 1024 * 1024;

type Found = { name: string; file: string; size: number; time: number };
type Part = { at: number; length: number; bytes: Buffer | null; found: Found | null };

const mimeOf = (name: string) => (MIME[extname(name).toLowerCase()] ?? 'application/octet-stream').replace(/;.*/, '');
const base64Length = (size: number) => 4 * Math.ceil(size / 3);
const ONE_MAX = 384 * 1024 * 1024;
const LARGE = ' (over 384 MB)';
const EXTERNAL = /^\s*(?:(?:https?|ftp|wss?):|(?:[a-z][a-z0-9+.-]*:)?\/\/)/i;
const CSS_IMPORT = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/gi;
const URL_ATTRS = new Set([...LOGO_ATTRS, 'src', 'poster', 'data-trajectories', 'data', 'data-src', 'data-background-iframe', 'data-preview-image', 'data-preview-video', 'background']);
const URL_LISTS = /^(srcset|imagesrcset|data-background(-image|-video)?)$/;
const CSS_ATTRS = /^(style|data-background(-gradient)?)$/;
const FETCHED = /^(pre(load|fetch|render|connect)|modulepreload|dns-prefetch)$/i;
const HREFS = new Set(['base', 'image', 'use', 'feimage']);
const SRCSET: Record<string, string> = { img: 'srcset', source: 'srcset', link: 'imagesrcset' };
const CSS_MAX = 16 * 1024 * 1024;

const isExternal = (url: string) => EXTERNAL.test(url) && !/^\s*(data|blob):/i.test(url);

const stopAt = (text: string, stop: RegExp) => {
  let from = -1;
  let to = -1;
  return (at: number): number => {
    if (at < from || at > to) {
      stop.lastIndex = from = at;
      to = stop.exec(text)?.index ?? text.length;
    }
    return to;
  };
};

function cssUrls(css: string): { start: number; end: number; value: string }[] {
  const out: { start: number; end: number; value: string }[] = [];
  const open = /url\(/gi;
  const ends = { '"': stopAt(css, /"/g), "'": stopAt(css, /'/g) };
  const word = stopAt(css, /[)'"\s]/g);
  const spaced = stopAt(css, /\S/g);
  const after = new Map<number, number>();
  for (let found = open.exec(css); found; found = open.exec(css)) {
    let i = spaced(open.lastIndex);
    let value: string;
    const quote = css[i];
    if (quote === '"' || quote === "'") {
      const end = ends[quote](i + 1);
      if (end >= css.length) continue;
      value = css.slice(i + 1, end);
      i = end + 1;
    } else {
      const end = word(i);
      value = css.slice(i, end);
      i = end;
    }
    if (!after.has(i)) after.set(i, spaced(i));
    i = after.get(i)!;
    if (css[i] !== ')') continue;
    out.push({ start: found.index, end: i + 1, value });
    open.lastIndex = i + 1;
  }
  return out;
}

export function cssExternalUrls(css: string): string[] {
  const out = new Set<string>();
  for (const { value } of cssUrls(css)) {
    const url = value.trim();
    if (isExternal(url)) out.add(url);
  }
  for (const url of importsOf(css)) if (isExternal(url)) out.add(url);
  return [...out];
}

const importsOf = (css: string) => [...css.matchAll(CSS_IMPORT)].map((m) => m[1]);

export function externalUrlsOf(html: string): string[] {
  const out = new Set<string>();
  const add = (url: string) => isExternal(url) && out.add(url.trim());
  let inStyle = false;
  for (const t of tokenize(html)) {
    if (t.type === 'text' && inStyle) for (const url of cssExternalUrls(html.slice(t.start, t.end))) out.add(url);
    inStyle = t.type === 'start' && t.name === 'style';
    if (t.type !== 'start') continue;
    const rel = t.attrs.find((a) => a.name === 'rel')?.value ?? '';
    const linked = HREFS.has(t.name) || (t.name === 'link' && decodeAttr(rel).trim().split(/\s+/).some((r) => LINKED.test(r) || FETCHED.test(r)));
    for (const a of t.attrs) {
      if (a.value === null) continue;
      const value = decodeAttr(a.value);
      if (URL_ATTRS.has(a.name) || (/^(xlink:)?href$/.test(a.name) && linked)) add(value);
      else if (URL_LISTS.test(a.name)) for (const candidate of value.split(',')) add(candidate.trim().split(/\s+/)[0] ?? '');
      if (CSS_ATTRS.test(a.name)) for (const url of cssExternalUrls(value)) out.add(url);
    }
  }
  return [...out];
}

export async function externalOf(root: string, html: string, overlays?: Overlays): Promise<string[]> {
  const out = new Set(externalUrlsOf(html));
  const read = new Set<string>();
  const follow = async (value: string, base = AT) => {
    let url: URL;
    try {
      url = new URL(value.trim(), base);
    } catch {
      return;
    }
    const segments = url.href.startsWith(AT) ? segmentsOf(url.pathname.slice(new URL(AT).pathname.length)) : null;
    if (!segments) return;
    const file = await fileInside(root, segments, overlays);
    const info = file && !read.has(file) && (await stat(file).catch(() => null));
    if (!file || !info || info.size > CSS_MAX) return;
    read.add(file);
    const css = await readFile(file, 'utf8').catch(() => '');
    for (const found of cssExternalUrls(css)) out.add(found);
    for (const imported of importsOf(css)) if (!isExternal(imported)) await follow(imported, url.href);
  };
  for (const t of tokenize(html)) {
    if (t.type !== 'start' || t.name !== 'link' || !/(^|\s)stylesheet(\s|$)/i.test(decodeAttr(t.attrs.find((a) => a.name === 'rel')?.value ?? ''))) continue;
    const href = t.attrs.find((a) => a.name === 'href')?.value;
    if (href) await follow(decodeAttr(href));
  }
  return [...out];
}

async function readAt(found: Found, from: number, to: number): Promise<Buffer> {
  const out = Buffer.allocUnsafe(to - from);
  const handle = await open(found.file, 'r').catch(() => null);
  if (!handle) throw new Changed(found.name, WHAT);
  try {
    const info = await stat(found.file).catch(() => null);
    if (!info || info.size !== found.size || info.mtime.getTime() !== found.time) throw new Changed(found.name, WHAT);
    for (let at = from; at < to; ) {
      const { bytesRead } = await handle.read(out, at - from, to - at, at);
      if (bytesRead === 0) throw new Changed(found.name, WHAT);
      at += bytesRead;
    }
  } finally {
    await handle.close();
  }
  return out;
}

export class Single {
  readonly size: number;
  readonly held: number;
  private parts: Part[];

  constructor(parts: Part[], size: number, held: number) {
    this.parts = parts;
    this.size = size;
    this.held = held;
  }

  async piece(start: number, length: number): Promise<Buffer> {
    const end = Math.min(this.size, start + length);
    const out: Buffer[] = [];
    let low = 0;
    let high = this.parts.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.parts[mid].at + this.parts[mid].length <= start) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < this.parts.length && this.parts[i].at < end; i++) {
      const p = this.parts[i];
      const a = Math.max(start, p.at) - p.at;
      const b = Math.min(end, p.at + p.length) - p.at;
      if (p.bytes) {
        out.push(p.bytes.subarray(a, b));
        continue;
      }
      const found = p.found!;
      const first = Math.floor(a / 4);
      const bytes = await readAt(found, first * 3, Math.min(found.size, Math.ceil(b / 4) * 3));
      out.push(Buffer.from(bytes.toString('base64'), 'latin1').subarray(a - first * 4, b - first * 4));
    }
    return Buffer.concat(out);
  }
}

export type Built = { single: Single; missing: string[]; external: string[] };

export const singleOf = (...args: Parameters<typeof build>) =>
  build(...args).catch((e) => {
    if (e instanceof Busy) return null;
    throw e;
  });

async function build(root: string, html: string, tex: string | null, limit: number, overlays?: Overlays, admit: (more: number) => boolean = () => true, mode?: 'dark' | 'light'): Promise<Built> {
  if (mode) html = withTheme(html, mode);
  const tokens = tokenize(html);
  const missing: string[] = [];
  const external: string[] = [];
  const outside = (value: string) => {
    const url = decodeAttr(value).trim();
    if (isExternal(url) && !external.includes(url)) external.push(url);
  };
  const admitted = (size: number, held = 0) => {
    if (total + base64Length(size) > limit) throw new SingleTooLarge(total + base64Length(size) + html.length);
    if (held && !admit(base64Length(held))) throw new Busy();
  };
  const sizeOf = async (file: string) => (await stat(file).catch(() => null))?.size ?? null;
  const edits: { start: number; end: number; parts: (string | Buffer | Found)[] }[] = [];
  const files = new Map<string, string | Buffer | Found>();
  let total = 0;

  const locate = async (value: string, from = ''): Promise<{ name: string; file: string } | null | undefined> => {
    let url: URL;
    try {
      url = new URL(decodeAttr(value).trim(), AT + from);
    } catch {
      return undefined;
    }
    if (!url.href.startsWith(AT)) return undefined;
    const segments = segmentsOf(url.pathname.slice(new URL(AT).pathname.length));
    if (!segments) return null;
    const file = await fileInside(root, segments, overlays);
    return file ? { name: segments.join('/'), file } : null;
  };
  const foundOf = async (name: string, file: string): Promise<Found | null | false> => {
    const info = await stat(file).catch(() => null);
    if (!info) return null;
    if (info.size > ONE_MAX) return false;
    admitted(info.size);
    total += base64Length(info.size);
    return { name, file, size: info.size, time: info.mtime.getTime() };
  };
  const text = (bytes: Buffer): Buffer => {
    admitted(bytes.length);
    total += base64Length(bytes.length);
    return bytes;
  };
  const styleOf = async (name: string, file: string): Promise<Buffer | null> => {
    const cssSize = await sizeOf(file);
    if (cssSize === null) return null;
    admitted(cssSize, cssSize);
    const css = await readFile(file, 'utf8').catch(() => null);
    if (css === null) return null;
    for (const url of cssExternalUrls(css)) outside(url);
    let grown = 0;
    const dir = name.includes('/') ? name.slice(0, name.lastIndexOf('/') + 1) : '';
    const urls = new Map<string, string>();
    const places = cssUrls(css);
    for (const { value } of places) {
      if (urls.has(value)) continue;
      const at = await locate(value, dir);
      if (at === undefined) {
        outside(value);
        continue;
      }
      const size = at && (await sizeOf(at.file));
      if (size) {
        grown += size;
        admitted(cssSize + base64Length(grown), 2 * size);
      }
      const bytes = at && size !== null && (await readFile(at.file).catch(() => null));
      if (!at || !bytes) missing.push(`${name}: ${value}`);
      else urls.set(value, `url("data:${mimeOf(at.name)};base64,${bytes.toString('base64')}")`);
    }
    const parts: string[] = [];
    let kept = 0;
    for (const { start, end, value } of places) {
      parts.push(css.slice(kept, start), urls.get(value) ?? css.slice(start, end));
      kept = end;
    }
    parts.push(css.slice(kept));
    return Buffer.from(parts.join(''), 'utf8');
  };
  const dataOf = async (tag: string, value: string, style: boolean): Promise<(string | Buffer | Found)[] | null> => {
    const at = await locate(value);
    if (at === undefined) {
      outside(value);
      return null;
    }
    if (at && at.name === 'tex.js' && tex !== null) return ['data:text/javascript;base64,', text(Buffer.from(tex, 'utf8'))];
    if (at && style) {
      const css = await styleOf(at.name, at.file);
      if (css) return ['data:text/css;base64,', text(css)];
    }
    const found = at && (await foundOf(at.name, at.file));
    if (!found) {
      missing.push(`${tag} ${decodeAttr(value)}${found === false ? LARGE : ''}`);
      return null;
    }
    return [`data:${mimeOf(found.name)};base64,`, found];
  };
  const keep = async (key: string, file: string, wrap = false) => {
    if (files.has(key)) return;
    if (wrap) {
      const info = await stat(file).catch(() => null);
      if (info && info.size + OPEN.length + CLOSE.length > ONE_MAX) missing.push(`${key}${LARGE}`);
      if (info) admitted(info.size + OPEN.length + CLOSE.length, info.size + OPEN.length + CLOSE.length);
      const content = info && info.size + OPEN.length + CLOSE.length <= ONE_MAX && (await readFile(file).catch(() => null));
      if (content) files.set(key, text(Buffer.concat([Buffer.from(OPEN), content, Buffer.from(CLOSE)])));
      return;
    }
    const found = await foundOf(key, file);
    if (found) files.set(key, found);
    else if (found === false) missing.push(`${key}${LARGE}`);
  };
  const attr = (attrs: Attr[], name: string) => attrs.find((a) => a.name === name)?.value ?? null;

  if (!admit(Buffer.byteLength(html) + BLOCK)) throw new Busy();
  let head = -1;
  for (const t of tokens) {
    if (t.type !== 'start') continue;
    if (head < 0 && t.name !== 'html') head = t.name === 'head' ? t.end : t.start;
    const names = t.name === 'link' && LINKED.test((attr(t.attrs, 'rel') ?? '').trim().split(/\s+/)[0] ?? '') ? ['href'] : (LOADED[t.name] ?? []);
    const style = t.name === 'link' && /(^|\s)stylesheet(\s|$)/i.test(attr(t.attrs, 'rel') ?? '');
    for (const a of t.attrs) {
      if (a.value === null) continue;
      const value = decodeAttr(a.value);
      if (SRCSET[t.name] === a.name && value.trim() !== '') {
        const parts: (string | Buffer | Found)[] = [`${a.name}="`];
        for (const candidate of a.value.split(',')) {
          const [url = '', ...rest] = candidate.trim().split(/\s+/);
          parts.push(parts.length > 1 ? ', ' : '', ...((url && (await dataOf(t.name, url, false))) || [url]), ` ${rest.join(' ')}`);
        }
        edits.push({ start: a.start, end: a.end, parts: [...parts, '"'] });
      }
      if (names.includes(a.name) && value.trim() !== '') {
        const parts = await dataOf(t.name, a.value, style);
        if (parts) edits.push({ start: a.start, end: a.end, parts: [`${a.name}="`, ...parts, '"'] });
        if (t.name === 'script' && a.name === 'src') {
          const at = await locate(a.value);
          if (at && MATHJAX.test(at.name)) {
            const dir = at.name.slice(0, at.name.lastIndexOf('/'));
            const folder = await dirInside(root, dir.split('/'), overlays);
            for (const name of folder ? await walk(folder) : []) {
              if (`${dir}/${name}` === at.name) continue;
              const file = await fileInside(root, `${dir}/${name}`.split('/'), overlays);
              if (file) await keep(`${dir}/${name}`, file);
            }
          }
        }
      }
      if (a.name === 'data-trajectories') {
        const at = await locate(a.value.replace(/[?#].*$/, ''));
        if (at) await keep(at.name, at.file, !/\.js$/i.test(at.name));
        else if (at === null) missing.push(`backdrop ${value}`);
      }
      if (a.name === 'data-figure' && /^[\w-]+$/.test(value) && /(^|\s)tikz(\s|$)/.test(attr(t.attrs, 'class') ?? '')) {
        const at = await locate(`${ROLE_FOLDERS.tikz}/${value}.js`);
        if (at) await keep(at.name, at.file);
        else missing.push(`TikZ figure ${value}`);
      }
      const data = a.name === 'data-backdrop' && attr(t.attrs, 'data-trajectories') === null ? dataFileOf(value, attr(t.attrs, 'data-system')) : null;
      if (data) {
        const name = `theme/backdrops/${data}.js`;
        const at = await locate(name);
        if (at) await keep(at.name, at.file);
        else missing.push(`backdrop ${name}`);
      }
    }
  }

  const boot: (string | Buffer | Found)[] = [mode ? `<script>window.beesonMode = ${JSON.stringify(mode)}; window.beesonFiles = {` : '<script>window.beesonFiles = {'];
  for (const [key, content] of files) boot.push(`${JSON.stringify(key)}: "data:text/javascript;base64,`, content, '",');
  boot.push('};</script>');
  edits.push({ start: Math.max(0, head), end: Math.max(0, head), parts: boot });
  edits.sort((a, b) => a.start - b.start);

  const parts: Part[] = [];
  let size = 0;
  let pending: Buffer[] = [];
  let pendingLength = 0;
  const flush = () => {
    if (!pendingLength) return;
    const bytes = Buffer.concat(pending, pendingLength);
    parts.push({ at: size, length: bytes.length, bytes, found: null });
    size += bytes.length;
    pending = [];
    pendingLength = 0;
  };
  const push = (bytes: Buffer) => {
    pending.push(bytes);
    pendingLength += bytes.length;
    if (pendingLength >= BLOCK) flush();
  };
  const emit = (part: string | Buffer | Found) => {
    if (typeof part === 'string') push(Buffer.from(part, 'utf8'));
    else if (Buffer.isBuffer(part)) push(Buffer.from(part.toString('base64'), 'latin1'));
    else {
      flush();
      parts.push({ at: size, length: base64Length(part.size), bytes: null, found: part });
      size += base64Length(part.size);
    }
  };
  if (total + html.length > limit) throw new SingleTooLarge(total + html.length);
  let at = 0;
  for (const e of edits) {
    push(Buffer.from(html.slice(at, e.start), 'utf8'));
    for (const part of e.parts) emit(part);
    at = e.end;
  }
  push(Buffer.from(html.slice(at), 'utf8'));
  flush();
  for (const url of await externalOf(root, html, overlays)) if (!external.includes(url)) external.push(url);
  return { single: new Single(parts, size, parts.reduce((n, p) => n + (p.bytes?.length ?? 0), 0)), missing, external };
}

class Busy extends Error {}

export class SingleTooLarge extends Error {
  readonly bytes: number;
  constructor(bytes: number) {
    super('the single web page is too large');
    this.bytes = bytes;
  }
}

async function walk(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory()) out.push(...(await walk(join(dir, entry.name), `${prefix}${entry.name}/`)));
    else if (entry.isFile() && /\.js$/i.test(entry.name)) out.push(`${prefix}${entry.name}`);
  }
  return out.sort();
}
