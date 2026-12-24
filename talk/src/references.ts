import { classesOf, decodeAttr, LOGO_ATTRS, REFERENCE_IN_ATTR, tokenize, type Attr } from './editor/tokens.ts';
import { folderRefusal, referenceKind, ROLE_FOLDERS } from './layout.mjs';
import { apply, diff, invert, shift } from './session/patch.ts';
import type { Patch } from './session/protocol.ts';

export type Move = { from: string; to: string; folder?: boolean };
export type Seen = { path: string; key: string };

export const CSS_IMPORT = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/gi;
const IMAGE_SET = /(?:image-set\(|\d(?:x|dppx|dpi)\s*,)\s*["']([^"'\n]+)/gi;
export const URL_ATTRS = new Set([...LOGO_ATTRS, 'src', 'poster', 'data-trajectories', 'data', 'data-src', 'data-background-iframe', 'data-preview-image', 'data-preview-video', 'background']);
export const URL_LISTS = /^(srcset|imagesrcset|data-background(-image|-video)?)$/;
export const CSS_ATTRS = /^(style|data-background(-gradient)?)$/;
const HREF = /^(xlink:)?href$/;
const HANDLER = /^on[a-z]+$/;

const WITHOUT_EXTENSION: Record<string, string[]> = {
  input: ['tex'],
  include: ['tex'],
  usepackage: ['sty'],
  RequirePackage: ['sty'],
  documentclass: ['cls'],
  includegraphics: ['pdf', 'png', 'jpg', 'jpeg', 'eps'],
};

export const refers = (path: string): boolean => referenceKind(path) !== null;

export const figureName = (path: string): string | null => {
  const [folder, name, ...rest] = path.split('/');
  return folder === ROLE_FOLDERS.tikz && !rest.length ? (/^([\w-]+)\.tex$/.exec(name)?.[1] ?? null) : null;
};

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);

export function movedPath(path: string, moves: readonly Move[]): string | null {
  const name = path.normalize('NFC');
  for (const move of moves) {
    const from = move.from.normalize('NFC');
    if (name === from) return move.to;
    if (move.folder && name.startsWith(`${from}/`)) return move.to + name.slice(from.length);
  }
  return null;
}

export const movesBack = (moves: readonly Move[]): Move[] => moves.map(({ from, to, folder }) => ({ from: to, to: from, folder }));

function sharedTail(a: string, b: string): number {
  const [x, y] = [a.split('/').reverse(), b.split('/').reverse()];
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}

export function movesOf(gone: readonly Seen[], fresh: readonly Seen[], files: readonly string[], folders: readonly string[] = []): Move[] {
  const byKey = (list: readonly Seen[]) => {
    const out = new Map<string, Seen[]>();
    for (const seen of list) out.set(seen.key, [...(out.get(seen.key) ?? []), seen]);
    return out;
  };
  const closest = (one: Seen, many: Map<string, Seen[]>): Seen | null => {
    const same = (many.get(one.key) ?? []).map((seen) => ({ seen, shared: sharedTail(one.path, seen.path) }));
    const most = Math.max(...same.map((s) => s.shared));
    const best = same.filter((s) => s.shared === most);
    return best.length === 1 ? best[0].seen : null;
  };
  const [old, now] = [byKey(gone), byKey(fresh)];
  const single = gone.flatMap((from) => {
    const to = closest(from, now);
    return to && closest(to, old) === from ? [{ from: from.path, to: to.path }] : [];
  });
  const paired = new Set(single.flatMap(({ from, to }) => [from, to]));
  const rest = [...files, ...[...gone, ...fresh].map((seen) => seen.path).filter((path) => !paired.has(path))];
  const whole = (from: string, to: string): boolean =>
    !!from && !!to && !folderRefusal(from) && !folderRefusal(to) && !`${from}/`.startsWith(`${to}/`) && !`${to}/`.startsWith(`${from}/`) && !folders.includes(to) &&
    !rest.some((path) => path.startsWith(`${from}/`) || path.startsWith(`${to}/`)) &&
    single.every((move) => (move.from.startsWith(`${from}/`) ? move.to === to + move.from.slice(from.length) : !move.to.startsWith(`${to}/`)));
  const out = new Map<string, Move>();
  for (const move of single) {
    let found: Move = move;
    for (let n = sharedTail(move.from, move.to); n > 0 && !found.folder; n--) {
      const [from, to] = [move.from, move.to].map((path) => path.split('/').slice(0, -n).join('/'));
      if (out.has(from) || whole(from, to)) found = { from, to, folder: true };
    }
    out.set(found.from, found);
  }
  return [...out.values()];
}

function resolved(folder: string, path: string): string | null {
  const parts = folder.split('/').slice(0, -1);
  for (const part of path.split('/')) {
    if (part === '') return null;
    if (part === '..' && !parts.length) return null;
    if (part === '..') parts.pop();
    else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function relative(folder: string, path: string): string {
  const from = folder.split('/').slice(0, -1);
  const to = path.split('/');
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same]) same++;
  return [...from.slice(same).map(() => '..'), ...to.slice(same)].join('/');
}

export function cssUrls(css: string): { start: number; end: number; at: number; value: string }[] {
  const out: { start: number; end: number; at: number; value: string }[] = [];
  const open = /url\(/gi;
  const ends = { '"': stopAt(css, /"/g), "'": stopAt(css, /'/g) };
  const word = stopAt(css, /[)'"\s]/g);
  const spaced = stopAt(css, /\S/g);
  const after = new Map<number, number>();
  for (let found = open.exec(css); found; found = open.exec(css)) {
    let i = spaced(open.lastIndex);
    let at = i;
    let value: string;
    const quote = css[i];
    if (quote === '"' || quote === "'") {
      const end = ends[quote](i + 1);
      if (end >= css.length) continue;
      at = i + 1;
      value = css.slice(at, end);
      i = end + 1;
    } else {
      const end = word(i);
      value = css.slice(i, end);
      i = end;
    }
    if (!after.has(i)) after.set(i, spaced(i));
    i = after.get(i)!;
    if (css[i] !== ')') continue;
    out.push({ start: found.index, end: i + 1, at, value });
    open.lastIndex = i + 1;
  }
  return out;
}

function stopAt(text: string, stop: RegExp): (at: number) => number {
  let from = -1;
  let to = -1;
  return (at) => {
    if (at < from || at > to) {
      stop.lastIndex = from = at;
      to = stop.exec(text)?.index ?? text.length;
    }
    return to;
  };
}

type Write = (start: number, end: number, text: string) => void;

const RESERVED = /[^A-Za-z0-9_.~/-]/gu;
const percent = (text: string, unsafe: RegExp): string => text.replace(unsafe, (c) => (/[!'()*]/.test(c) ? `%${c.charCodeAt(0).toString(16).toUpperCase()}` : encodeURIComponent(c)));

function valueRange(text: string, a: Attr): { start: number; end: number; quote: string } {
  const length = a.value!.length;
  const quote = text[a.end - length - 2];
  const quoted = (quote === '"' || quote === "'") && text[a.end - 1] === quote;
  const end = a.end - (quoted ? 1 : 0);
  return { start: end - length, end, quote: quoted ? quote : '' };
}

export function onlyMoved(was: string, now: string, path: string, moves: readonly Move[]): boolean {
  const there = (text: string) => apply(text, follow(text, path, moves));
  const back = (text: string) => apply(text, follow(text, movedPath(path, moves) ?? path, movesBack(moves)));
  const moved = there(was);
  return moved === now || there(back(moved)) === there(back(now));
}

export function followBack(text: string, path: string, moves: readonly Move[], before: string): Patch[] {
  const there = follow(before, movedPath(path, moves) ?? path, movesBack(moves));
  const after = apply(before, there);
  const replaced = new Map(invert(before, there).map((p) => [p.start, p.text]));
  const since = diff(after, text);
  const known = new Map(follow(after, path, moves).flatMap((p) => (shift([p], since) ?? []).map((q) => [q.start, replaced.get(p.start)] as const)));
  return follow(text, path, moves).flatMap((p) => {
    const was = known.has(p.start) ? known.get(p.start) : p.text;
    return was === undefined ? [] : [{ ...p, text: was }];
  });
}

export function follow(text: string, path: string, moves: readonly Move[]): Patch[] {
  const kind = referenceKind(path);
  const moved = movedPath(path, moves);
  const before = folderOf(path);
  const after = folderOf(moved ?? path);
  const mentioned = (from: string): boolean => {
    const name = from.slice(from.lastIndexOf('/') + 1);
    const needle = kind === 'tex' || figureName(from) ? name.replace(/(?<=.)\.[^.]*$/, '') : name;
    return !/^[\w.-]+$/.test(needle) || text.includes(needle);
  };
  if (!kind || (before === after && !moves.some((m) => mentioned(m.from)))) return [];
  const patches = new Map<number, Patch>();
  const write: Write = (start, end, next) => {
    if (text.slice(start, end) !== next) patches.set(start, { start, end, text: next });
  };

  const url = (value: string, at: number, out: Write, options: { unsafe?: RegExp; rebase?: boolean; root?: boolean; module?: boolean } = {}): boolean => {
    const { unsafe = /[%?#]/g, rebase = false, root = false, module = false } = options;
    const start = at + value.length - value.trimStart().length;
    let raw = value.trim().replace(/[?#].*$/s, '');
    const slash = raw.length > 1 && raw.endsWith('/');
    if (slash) raw = raw.slice(0, -1);
    if (!raw || raw.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return false;
    let plain = raw;
    try {
      plain = decodeURIComponent(raw);
    } catch {}
    const old = resolved(root ? '' : before, plain);
    if (!old) return false;
    const target = movedPath(old, moves);
    if (target === null && (!rebase || moved === null)) return false;
    let next = root ? (target ?? old) : relative(after, target ?? old);
    if ((plain.startsWith('./') || module) && !next.startsWith('../')) next = `./${next}`;
    if (next === plain) return true;
    out(start, start + raw.length, percent(next, plain === raw ? unsafe : RESERVED));
    return true;
  };

  const css = (from: string, at: number, out: Write): void => {
    const unsafe = /[%?#\s"'()\\]/g;
    for (const found of cssUrls(from)) url(found.value, at + found.at, out, { unsafe, rebase: true });
    for (const m of [...from.matchAll(CSS_IMPORT), ...from.matchAll(IMAGE_SET)]) url(m[1], at + m.index + m[0].length - m[1].length, out, { unsafe, rebase: true });
  };

  const strings = (from: string, at: number, out: Write, plain = false): void => {
    for (const m of from.matchAll(/(?<=(["'`]))([^"'`\\\n]+)(?=\\?\1)/g)) {
      const [, quote, value] = m;
      const unsafe = plain ? /(?!)/g : /[%?#"'`\\]/g;
      const place: Write = (start, end, next) => out(start, end, plain ? next.replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`) : next);
      const module = /\b(?:from|import|require)\s*\(?\s*$/.test(from.slice(Math.max(0, m.index - 24), m.index - 1));
      const dotted = /^\.\.?\//.test(value);
      if (dotted && url(value, at + m.index, place, { unsafe, rebase: module, module })) continue;
      if (value.includes('/') && !value.startsWith('../')) url(value, at + m.index, place, { unsafe, root: kind !== 'html' });
    }
  };

  const tex = (): void => {
    const code = text.replace(/\\[\s\S]|%[^\n]*/g, (m) => (m[0] === '%' ? ' '.repeat(m.length) : m));
    const one = (value: string, at: number, command = '') => {
      const name = value.trim();
      const start = at + value.length - value.trimStart().length;
      const old = resolved('', name);
      if (!old) return;
      const lead = name.startsWith('./') ? './' : '';
      const exact = movedPath(old, moves);
      if (exact !== null) return write(start, start + name.length, lead + exact);
      for (const extension of WITHOUT_EXTENSION[command] ?? []) {
        const next = movedPath(`${old}.${extension}`, moves);
        if (next !== null) return write(start, start + name.length, lead + (next.endsWith(`.${extension}`) ? next.slice(0, -extension.length - 1) : next));
      }
    };
    for (const m of code.matchAll(/(?:\\([a-zA-Z]+)\*?\s*(?:\[[^\][]*\]\s*)?)?\{([^{}]*)\}/g)) {
      let at = m.index + m[0].length - 1 - m[2].length;
      for (const part of m[2].split(',')) {
        one(part, at, m[1]);
        at += part.length + 1;
      }
    }
    for (const m of code.matchAll(/\\input\s+([^\s{}\\]+)/g)) one(m[1], m.index + m[0].length - m[1].length, 'input');
  };

  const attribute = (a: Attr, tag: string): void => {
    const { start: at, quote } = valueRange(text, a);
    const { value, offsets } = decoded(a.value!);
    const out: Write = (start, end, next) => {
      const escaped = (quote ? next : percent(next, /[\s"'<=>`]/g)).replaceAll('&', '&amp;');
      write(at + offsets[start], at + offsets[end], quote ? escaped.replaceAll(quote, quote === '"' ? '&quot;' : '&#39;') : escaped);
    };
    if (a.name.endsWith('srcset')) {
      for (const m of value.matchAll(/(?<=^|,)\s*[^\s,]+/g)) url(m[0], m.index, out, { unsafe: /[%?#,\s]/g, rebase: !value.includes('data:') });
    } else if (URL_LISTS.test(a.name)) {
      for (const m of value.matchAll(/[^,]+/g)) url(m[0], m.index, out, { unsafe: /[%?#,]/g });
    } else if (URL_ATTRS.has(a.name) || HREF.test(a.name)) url(value, 0, out, { rebase: true });
    else if (a.name.startsWith('data-')) {
      if (!url(value, 0, out) && /^\s*[[{]/.test(value)) strings(value, 0, out);
    } else if (a.name === 'content' && tag === 'meta') url(value, 0, out);
    else if (HANDLER.test(a.name)) strings(value, 0, out);
    if (CSS_ATTRS.test(a.name)) css(value, 0, out);
  };

  const figure = (a: Attr): void => {
    const next = movedPath(`${ROLE_FOLDERS.tikz}/${a.value}.tex`, moves);
    const name = next && figureName(next);
    const { start, end } = valueRange(text, a);
    if (name) write(start, end, name);
  };

  if (kind === 'css') css(text, 0, write);
  else if (kind === 'tex') tex();
  else if (kind !== 'html') strings(text, 0, write, kind === 'text');
  else {
    let inside = '';
    for (const t of tokenize(text)) {
      if (t.type === 'text' && inside === 'style') css(text.slice(t.start, t.end), t.start, write);
      if (t.type === 'text' && inside === 'script') strings(text.slice(t.start, t.end), t.start, write);
      inside = t.type === 'start' ? t.name : '';
      if (t.type !== 'start') continue;
      const drawn = classesOf(t).includes('tikz');
      for (const a of t.attrs) {
        if (a.value === null) continue;
        if (a.name === 'data-figure' && drawn) figure(a);
        else attribute(a, t.name);
      }
    }
  }
  return [...patches.values()].sort((a, b) => a.start - b.start);
}

function decoded(raw: string): { value: string; offsets: number[] } {
  const offsets: number[] = [];
  let value = '';
  let at = 0;
  const plain = (to: number) => {
    for (; at < to; at++) offsets.push(at);
  };
  for (const m of raw.matchAll(REFERENCE_IN_ATTR)) {
    const next = raw[m.index + m[0].length] ?? '';
    const both = decodeAttr(m[0] + next);
    const own = next ? both.slice(0, -next.length) : both;
    if (own === m[0]) continue;
    value += raw.slice(at, m.index) + own;
    plain(m.index);
    for (let i = 0; i < own.length; i++) offsets.push(m.index);
    at = m.index + m[0].length;
  }
  value += raw.slice(at);
  plain(raw.length);
  offsets.push(raw.length);
  return { value, offsets };
}
