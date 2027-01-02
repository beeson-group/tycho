import { REFERENCE_IN_ATTR, decodeAttr, type Attr, type Range } from './tokens.ts';

export type Translate = { x: number; y: number };
export type TagEdit = {
  attrs?: Record<string, string | null>;
  classes?: Record<string, boolean>;
  style?: Record<string, string | null>;
  fragment?: boolean;
  index?: number | null;
  translate?: Translate | null;
  order?: { attrs?: string[]; classes?: string[]; style?: string[] };
};
export type Step = { fragment: boolean; index: number | null };

type Part = { text: string; raw: boolean };

function placeOf<T>(order: string[] | undefined, list: T[], name: string, nameOf: (t: T) => string): number {
  const i = order ? order.indexOf(name) : -1;
  if (i < 0) return list.length;
  const j = list.findIndex((t) => order!.indexOf(nameOf(t)) > i);
  return j < 0 ? list.length : j;
}

function reorder<T>(list: T[], order: string[] | undefined, nameOf: (t: T) => string): T[] {
  if (!order) return list;
  const sorts = (t: T) => order.includes(nameOf(t)) && list.find((u) => nameOf(u) === nameOf(t)) === t;
  const sorted = list.filter(sorts).sort((a, b) => order.indexOf(nameOf(a)) - order.indexOf(nameOf(b)));
  let k = 0;
  return list.map((t) => (sorts(t) ? sorted[k++] : t));
}

const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
const attr = (attrs: Attr[], name: string): Attr | null => attrs.find((a) => a.name === name) ?? null;
const px = (n: number) => `${Math.round(n)}px`;
const norm = (value: string) => value.trim().replace(/\s+/g, ' ');

const splitClasses = (raw: string | null | undefined): { raw: string; name: string }[] =>
  (raw ?? '').split(/[ \t\n\r\f]+/).filter(Boolean).map((r) => ({ raw: r, name: decodeAttr(r) }));
const rawClasses = (attrs: Attr[]) => splitClasses(attr(attrs, 'class')?.value);

function rawDeclarations(value: string | null | undefined): { raw: string; name: string; value: string }[] {
  const raw = value ?? '';
  const out: string[] = [];
  let start = 0;
  for (const m of raw.matchAll(new RegExp(`${REFERENCE_IN_ATTR.source}|;`, 'g'))) {
    if (m[0] !== ';') continue;
    out.push(raw.slice(start, m.index));
    start = (m.index as number) + 1;
  }
  out.push(raw.slice(start));
  return out
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => {
      const decoded = decodeAttr(d);
      const colon = decoded.indexOf(':');
      return { raw: d, name: (colon < 0 ? decoded : decoded.slice(0, colon)).trim().toLowerCase(), value: colon < 0 ? '' : norm(decoded.slice(colon + 1)) };
    });
}

export const classesIn = (attrs: Attr[]): string[] => rawClasses(attrs).map((c) => c.name);

export function stepIn(attrs: Attr[]): Step {
  const value = attr(attrs, 'data-fragment-index')?.value;
  const index = value === undefined || value === null || !/^\s*-?\d+\s*$/.test(value) ? null : Number(value);
  return { fragment: classesIn(attrs).includes('fragment'), index };
}

export function translateIn(style: string | null | undefined): Translate | null {
  const m = (style ?? '').match(/(?:^|;)\s*translate\s*:\s*(-?[\d.]+)px(?:\s+(-?[\d.]+)px)?\s*(?:;|$)/);
  return m ? { x: Number(m[1]), y: Number(m[2] ?? 0) } : null;
}

export const translateText = (t: Translate): string => `${px(t.x)} ${px(t.y)}`;

const carried = new WeakMap<Element, Translate>();

export function carry(el: Element, by: Translate): void {
  const was = carried.get(el);
  carried.set(el, { x: (was?.x ?? 0) + by.x, y: (was?.y ?? 0) + by.y });
}

export function carriedSince(el: Element): <T extends { translate?: Translate | null }>(place: T) => T {
  const was = carried.get(el);
  return (place) => {
    const now = carried.get(el),
      t = place.translate;
    return !t || !now || now === was ? place : { ...place, translate: { x: t.x + now.x - (was?.x ?? 0), y: t.y + now.y - (was?.y ?? 0) } };
  };
}

export function mergeEdit(a: TagEdit | undefined, b: TagEdit): TagEdit {
  const whole = b.attrs ?? {};
  const before: TagEdit = { ...a };
  if ('class' in whole) {
    delete before.classes;
    delete before.fragment;
  }
  if ('style' in whole) {
    delete before.style;
    delete before.translate;
  }
  if ('data-fragment-index' in whole) delete before.index;
  if (b.style && 'translate' in b.style) delete before.translate;
  const out: TagEdit = { ...before, ...b };
  if (before.attrs || b.attrs) out.attrs = { ...before.attrs, ...b.attrs };
  if (before.classes || b.classes) out.classes = { ...before.classes, ...b.classes };
  if (before.style || b.style) out.style = { ...before.style, ...b.style };
  return out;
}

export type TagState = { classes: string[]; attrs: Record<string, string>; style: Record<string, string> };

export function stateOf(attrs: Attr[], edit: TagEdit = {}): TagState {
  const l = layout(attrs, edit);
  const out: TagState = { classes: l.classes.map((c) => c.name), attrs: {}, style: {} };
  for (const d of l.style) out.style[d.name] = d.value;
  for (const name of l.names) {
    if (name === 'class') {
      if (out.classes.length) out.attrs.class = out.classes.join(' ');
    } else if (name === 'style') {
      const decls = Object.entries(out.style);
      if (decls.length) out.attrs.style = decls.map(([k, v]) => `${k}: ${v}`).join('; ');
    } else {
      const parts = l.changes.get(name);
      const a = attr(attrs, name);
      out.attrs[name] = parts ? parts.map((p) => (p.raw ? decodeAttr(p.text) : p.text)).join('') : a?.value ? decodeAttr(a.value) : '';
    }
  }
  return out;
}

function classesOf(edit: TagEdit): Record<string, boolean> {
  if (edit.fragment === undefined) return { ...edit.classes };
  const { fragment: _, ...classes } = edit.classes ?? {};
  return { fragment: edit.fragment, ...classes };
}
function styleOf(edit: TagEdit): Record<string, string | null> {
  if (edit.translate === undefined) return { ...edit.style };
  return { ...edit.style, translate: edit.translate === null ? null : translateText(edit.translate) };
}

const join = (parts: Part[][], by: string): Part[] => parts.flatMap((p, i) => (i ? [{ text: by, raw: true }, ...p] : p));

type Cls = { raw: string; name: string; fresh: boolean };
type Decl = { raw: string; name: string; value: string; fresh: boolean };
type Item = { name: string; attr: Attr | null; value: Part[] | undefined; stays: boolean };
type Layout = { changes: Map<string, Part[] | null>; classes: Cls[]; style: Decl[]; items: Item[]; names: string[] };

function layout(attrs: Attr[], edit: TagEdit): Layout {
  const changes = new Map<string, Part[] | null>();
  const whole = edit.attrs ?? {};

  const classMap = classesOf(edit);
  const classesBefore = rawClasses(attrs);
  let classes: Cls[] = 'class' in whole ? splitClasses(whole.class).map((c) => ({ ...c, fresh: true })) : classesBefore.map((c) => ({ ...c, fresh: false }));
  for (const [name, on] of Object.entries(classMap)) {
    const has = classes.some((c) => c.name === name);
    if (on && !has) classes.splice(placeOf(edit.order?.classes, classes, name, (c) => c.name), 0, { raw: name, name, fresh: true });
    if (!on && has) classes = classes.filter((c) => c.name !== name);
  }
  classes = reorder(classes, edit.order?.classes, (c) => c.name);
  if ('class' in whole || Object.keys(classMap).length || edit.order?.classes) {
    const same = classes.length === classesBefore.length && classes.every((c, i) => c.name === classesBefore[i].name);
    if (!same) changes.set('class', classes.length ? join(classes.map((c) => [{ text: c.fresh ? c.name : c.raw, raw: !c.fresh }]), ' ') : null);
  }

  if (edit.index !== undefined) {
    const current = stepIn(attrs).index;
    if (edit.index !== current) changes.set('data-fragment-index', edit.index === null ? null : [{ text: String(edit.index), raw: false }]);
  }

  const styleMap = { ...edit.style };
  const styleBefore = rawDeclarations(attr(attrs, 'style')?.value);
  let style: Decl[] = 'style' in whole ? rawDeclarations(whole.style).map((d) => ({ ...d, fresh: true })) : styleBefore.map((d) => ({ ...d, fresh: false }));
  for (const [name, value] of Object.entries(styleMap)) {
    const at = style.findIndex((d) => d.name === name);
    if (value === null) {
      if (at >= 0) style = style.filter((d) => d.name !== name);
      continue;
    }
    if (at >= 0 && style[at].value === norm(value)) continue;
    const decl = { raw: `${name}: ${value}`, name, value: norm(value), fresh: true };
    if (at >= 0) style = [...style.slice(0, at), decl, ...style.slice(at + 1).filter((d) => d.name !== name)];
    else style.splice(placeOf(edit.order?.style, style, name, (d) => d.name), 0, decl);
  }
  if (edit.translate !== undefined) {
    const current = translateIn(style.filter((d) => d.name === 'translate').map((d) => `translate: ${d.value}`)[0] ?? '');
    const t = edit.translate;
    const same = current === t || (!!current && !!t && px(current.x) === px(t.x) && px(current.y) === px(t.y));
    if (!same) {
      style = style.filter((d) => d.name !== 'translate');
      if (t) style.splice(placeOf(edit.order?.style, style, 'translate', (d) => d.name), 0, { raw: `translate: ${translateText(t)}`, name: 'translate', value: translateText(t), fresh: true });
    }
  }
  style = reorder(style, edit.order?.style, (d) => d.name);
  if ('style' in whole || Object.keys(styleMap).length || edit.translate !== undefined || edit.order?.style) {
    const same = style.length === styleBefore.length && style.every((d, i) => d.name === styleBefore[i].name && d.value === styleBefore[i].value);
    if (!same) changes.set('style', style.length ? join(style.map((d) => [{ text: d.raw, raw: !d.fresh }]), '; ') : null);
  }

  for (const [name, value] of Object.entries(whole)) {
    if (name === 'class' || name === 'style' || (name === 'data-fragment-index' && edit.index !== undefined)) continue;
    const a = attr(attrs, name);
    if (value === null) {
      if (a) changes.set(name, null);
      continue;
    }
    const current = a ? (a.value === null ? '' : decodeAttr(a.value)) : null;
    if (current !== value) changes.set(name, value === '' ? [] : [{ text: value, raw: false }]);
  }

  const order = edit.order?.attrs;
  const kept = reorder(attrs.filter((a) => changes.get(a.name) !== null), order, (a) => a.name);
  const fresh = [...changes]
    .map(([name, value], k) => ({ name, value, k }))
    .filter((c): c is { name: string; value: Part[]; k: number } => c.value !== null && !attr(attrs, c.name))
    .map(({ name, value, k }) => ({ name, value, at: placeOf(order, kept, name, (a) => a.name), rank: order?.includes(name) ? order.indexOf(name) : 2 ** 40 + k }))
    .sort((a, b) => a.at - b.at || a.rank - b.rank);
  const items: Item[] = [];
  let f = 0;
  const put = (at: number) => { while (f < fresh.length && fresh[f].at === at) items.push({ name: fresh[f].name, attr: null, value: fresh[f++].value, stays: false }); };
  kept.forEach((a, i) => {
    put(i);
    items.push({ name: a.name, attr: a, value: changes.get(a.name) ?? undefined, stays: true });
  });
  put(kept.length);
  const own = items.filter((i) => i.attr);
  const run = own.map(() => 1);
  const prev = own.map(() => -1);
  own.forEach((x, i) => own.slice(0, i).forEach((y, j) => {
    if (y.attr!.start < x.attr!.start && run[j] + 1 > run[i]) [run[i], prev[i]] = [run[j] + 1, j];
  }));
  const stay = new Set<Item>();
  for (let i = run.indexOf(Math.max(0, ...run)); i >= 0; i = prev[i]) stay.add(own[i]);
  for (const x of own) x.stays = stay.has(x);
  const names = [...new Set(items.map((i) => i.name))];
  return { changes, classes, style, items, names };
}

function quoteOf(text: string, a: Attr): string | null {
  if (a.value === null) return null;
  const c = text[a.end - 1];
  return (c === '"' || c === "'") && a.end - a.start >= a.name.length + 2 ? c : null;
}

export function written(name: string, parts: Part[], quote: string | null): string {
  if (!parts.length) return name;
  const q = quote ?? '"';
  const other = q === '"' ? '&quot;' : '&#39;';
  const value = parts
    .map((p) => (p.raw ? (quote ? p.text : p.text.replace(/"/g, '&quot;')) : p.text.replace(/&/g, '&amp;').split(q).join(other)))
    .join('');
  return `${name}=${q}${value}${q}`;
}

export function renderTag(text: string, range: Range, attrs: Attr[], edit: TagEdit): string | null {
  const { changes, items } = layout(attrs, edit);
  const ops: { start: number; end: number; text: string; rank: number }[] = [];
  let end = range.end - 1;
  if (text[end - 1] === '/') end--;
  while (end > range.start && isSpace(text[end - 1])) end--;
  const remove = (a: Attr) => {
    let start = a.start;
    while (start > range.start && isSpace(text[start - 1])) start--;
    ops.push({ start, end: a.end, text: '', rank: Infinity });
  };
  for (const [name, value] of changes) {
    const a = attr(attrs, name);
    if (a && value === null) remove(a);
  }
  items.forEach((item, rank) => {
    const a = item.attr;
    const value = item.value === undefined ? text.slice(a!.start, a!.end) : written(item.name, item.value, a ? quoteOf(text, a) : '"');
    if (a && item.stays) {
      if (item.value !== undefined) ops.push({ start: a.start, end: a.end, text: value, rank: Infinity });
      return;
    }
    if (a) remove(a);
    const next = items.slice(rank + 1).find((i) => i.stays)?.attr;
    if (next) ops.push({ start: next.start, end: next.start, text: `${value} `, rank });
    else ops.push({ start: end, end, text: ` ${value}`, rank });
  });
  if (!ops.length) return null;
  ops.sort((a, b) => b.start - a.start || b.rank - a.rank);
  let tag = text.slice(range.start, range.end);
  for (const op of ops) tag = tag.slice(0, op.start - range.start) + op.text + tag.slice(op.end - range.start);
  return tag === text.slice(range.start, range.end) ? null : tag;
}
