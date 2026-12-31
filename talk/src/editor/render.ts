import { RAW_TEXT, type Range } from './tokens.ts';
import { noteShared } from './merge.ts';
import { PRE_LIKE, VOID, contentRange, elementRange, isFragmentRoot, lastEnd, rawRange, type Piece, type Source, type SrcComment, type SrcEl, type SrcNode, type SrcText } from './source.ts';
import type { MathInfo, MathLookup } from './math.ts';
import { mergeEdit, renderTag, stateOf, type TagEdit } from './tags.ts';
import { fragmentIndex, placedIndex } from './shown-steps.ts';
import { media } from './media/store.ts';
import { stripMediaBust } from '../media-bust.ts';
import { STEP_ATTRS, delayOf } from '../steps.ts';
import { indentAt, placeLead, spaceOf, unitsOf, type Child, type Unit } from './model/units.ts';
import { textStyle } from './model/templates.ts';

export type LivePiece = { kind: 'text'; text: string; node: Text } | ({ kind: 'math'; node: Element } & MathInfo);

export type Item =
  | { kind: 'text'; text: string; pieces: LivePiece[] }
  | { kind: 'element'; el: Element }
  | { kind: 'comment'; node: Comment };

export function virtualChildren(el: Element, math: MathLookup): Item[] {
  const items: Item[] = [];
  let pending: LivePiece[] | null = null;
  const flush = () => {
    if (!pending) return;
    const text = pending.map((p) => (p.kind === 'text' ? p.text : p.open + p.tex + p.close)).join('');
    if (text !== '') items.push({ kind: 'text', text, pieces: pending });
    pending = null;
  };
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      (pending ??= []).push({ kind: 'text', text: (node as Text).data, node: node as Text });
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const e = node as Element;
      const info = e.localName === 'mjx-container' ? math(e) : null;
      if (info) (pending ??= []).push({ kind: 'math', node: e, ...info });
      else {
        flush();
        items.push({ kind: 'element', el: e });
      }
    } else if (node.nodeType === Node.COMMENT_NODE) {
      flush();
      items.push({ kind: 'comment', node: node as Comment });
    }
  }
  flush();
  return items;
}

const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'td', 'th', 'dt', 'dd', 'figcaption', 'caption', 'blockquote', 'pre', 'aside', 'summary', 'label']);
const INLINE_TAGS = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'data', 'dfn', 'em', 'i', 'img', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr']);

export function isTextElement(s: SrcEl): boolean {
  const own = s.children.some((c) => c.kind === 'text' && /\S/.test(c.decoded));
  if (TEXT_TAGS.has(s.tag)) return own || !s.children.some((c) => c.kind === 'element' && c.tag === 'div' && !isTextElement(c));
  if (s.tag !== 'div' && s.tag !== 'span') return false;
  return own && s.children.every((c) => c.kind !== 'element' || INLINE_TAGS.has(c.tag));
}

const sameTag = (el: Element, s: SrcEl) => el.localName.toLowerCase() === s.tag.toLowerCase();
const shown = (live: string, src: string) => (src.includes('\u00a0') ? live : live.replace(/\u00a0/g, ' '));
const short = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s).replace(/\n/g, '\\n');

export type TextElement = { src: SrcEl; live: Element; slide: Element | null };
export type Problem = { slide: Element | null; tag: string; reason: string };
export type Pairing = {
  texts: TextElement[];
  byLive: Map<Element, TextElement>;
  elements: Map<Element, SrcEl>;
  inner: Map<Element, SrcEl>;
  sections: { src: SrcEl; live: Element }[];
  problems: Problem[];
  root: Element | null;
};

type Tracker = {
  dirty: Set<Element>;
  all: boolean;
  drain(): void;
};

const trackers = new WeakMap<Pairing, Tracker>();
const rootObservers = new WeakMap<Element, MutationObserver>();

const WATCH_QUIET = new Set(['contenteditable', 'tabindex', 'aria-hidden', 'hidden', 'inert', 'role', 'aria-label']);

function watchPairing(pairing: Pairing, liveSlides: Element): void {
  if (typeof MutationObserver !== 'function' || typeof Node === 'undefined' || !(liveSlides instanceof Node)) return;
  rootObservers.get(liveSlides)?.disconnect();
  const tracker: Tracker = {
    dirty: new Set(),
    all: true,
    drain() {
      note(observer.takeRecords());
    },
  };
  const keptClasses = (v: string | null) => (v ?? '').split(/\s+/).filter((c) => c && !isRuntimeClass(c)).sort().join(' ');
  const note = (records: MutationRecord[]) => {
    if (tracker.all) return;
    for (const m of records) {
      if (m.target === liveSlides) {
        if (m.type === 'childList') {
          tracker.all = true;
          return;
        }
        continue;
      }
      if (m.type === 'attributes') {
        const name = m.attributeName ?? '';
        const target = m.target as Element;
        if (WATCH_QUIET.has(name) || isRuntimeAttr(target, name)) continue;
        if (name === 'style' && target.localName === 'section') continue;
        if (name === 'class' && keptClasses(m.oldValue) === keptClasses(target.getAttribute('class'))) continue;
      }
      const el = m.target instanceof Element ? m.target : m.target.parentElement;
      const sec = el?.closest('section');
      if (sec && sec.parentElement === liveSlides) tracker.dirty.add(sec);
      else {
        tracker.all = true;
        return;
      }
    }
  };
  const observer = new MutationObserver(note);
  observer.observe(liveSlides, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true });
  rootObservers.set(liveSlides, observer);
  trackers.set(pairing, tracker);
}

export function pair(source: Source, liveSlides: Element, math: MathLookup): Pairing {
  const out: Pairing = { texts: [], byLive: new Map(), elements: new Map(), inner: new Map(), sections: [], problems: [], root: liveSlides };
  out.elements.set(liveSlides, source.slides);
  if (source.body) out.elements.set(document.body, source.body);
  pairChildren(source.slides, liveSlides, null, math, out);
  watchPairing(out, liveSlides);
  return out;
}

function textElementsWithin(s: SrcEl): SrcEl[] {
  if (isTextElement(s)) return [s];
  return s.children.flatMap((c) => (c.kind === 'element' ? textElementsWithin(c) : []));
}

const generated = (el: Element) => el.hasAttribute('data-generated');

function pairChildren(src: SrcEl, live: Element, slide: Element | null, math: MathLookup, out: Pairing): void {
  const items = virtualChildren(live, math);
  let j = 0;
  for (const s of src.children) {
    if (s.kind !== 'element') continue;
    let k = j;
    while (k < items.length && !(items[k].kind === 'element' && sameTag((items[k] as { el: Element }).el, s) && !generated((items[k] as { el: Element }).el))) k++;
    if (k === items.length) {
      for (const b of textElementsWithin(s)) out.problems.push({ slide, tag: b.tag, reason: 'it is not on the page' });
      continue;
    }
    j = k + 1;
    pairElement(s, (items[k] as { el: Element }).el, slide, math, out);
  }
}

export function pairElement(s: SrcEl, el: Element, slide: Element | null, math: MathLookup, out: Pairing): void {
  out.elements.set(el, s);
  const here = s.tag === 'section' ? el : slide;
  if (s.tag === 'section') out.sections.push({ src: s, live: el });
  if (isTextElement(s)) {
    const reason = verify(s, el, math, out.inner);
    if (reason) out.problems.push({ slide: here, tag: s.tag, reason });
    else {
      const textEl = { src: s, live: el, slide: here };
      out.texts.push(textEl);
      out.byLive.set(el, textEl);
    }
  } else pairChildren(s, el, here, math, out);
}

function verify(s: SrcEl, el: Element, math: MathLookup, inner?: Map<Element, SrcEl>): string | null {
  const items = virtualChildren(el, math);
  const kids = s.children;
  if (!kids.length && EMPTIED.has(s.tag.toLowerCase()) && items.every((it) => it.kind === 'element' && it.el.localName === 'br')) return null;
  if (items.length !== kids.length) return `the ${s.tag} has ${kids.length} parts in the file and ${items.length} on the page`;
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i], it = items[i];
    if (k.kind === 'element') {
      if (it.kind !== 'element' || !sameTag(it.el, k)) return `a ${k.tag} of the file is not on the page`;
      const reason = verify(k, it.el, math, inner);
      if (reason) return reason;
      inner?.set(it.el, k);
    } else if (k.kind === 'text') {
      if (it.kind !== 'text') return `the text "${short(k.decoded)}" is not on the page`;
      if (shown(it.text, k.decoded) !== k.decoded) return `the text "${short(k.decoded)}" reads "${short(it.text)}" on the page`;
      k.pieces = piecesOf(it.pieces);
    } else if (it.kind !== 'comment') return 'a comment of the file is not on the page';
  }
  return null;
}

function piecesOf(live: LivePiece[]): Piece[] {
  let d = 0;
  return live.map((p): Piece => {
    if (p.kind === 'text') {
      const piece: Piece = { kind: 'text', dec: { start: d, end: d + p.text.length } };
      d += p.text.length;
      return piece;
    }
    const length = p.open.length + p.tex.length + p.close.length;
    const piece: Piece = { kind: 'math', dec: { start: d, end: d + length }, inner: { start: d + p.open.length, end: d + p.open.length + p.tex.length } };
    d += length;
    return piece;
  });
}

export function innerRange(s: SrcEl): Range | null {
  if (!s.open) return null;
  const start = s.open.end;
  const end = s.close ? s.close.start : Math.max(start, lastEnd(s));
  return { start, end };
}

export function escape(source: Source, text: string, keepNbsp: boolean): string {
  let s = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  s = keepNbsp ? s.replace(/ /g, '&nbsp;') : s.replace(/ /g, ' ');
  return source.crlf ? s.replace(/\n/g, '\r\n') : s;
}

const keepBreak = (tag: string, inside: string, lead = /^\r?\n/.exec(inside)?.[0]): string => (PRE_LIKE.has(tag.toLowerCase()) && lead ? lead + inside : inside);
const keepBreaks = (html: string): string => html.replace(/(<pre(?: [^\s=]+="[^"]*")*>)(?=\n)/g, '$1\n');
export const htmlIn = (el: Element): string => keepBreaks(el.innerHTML);
export const htmlOf = (el: Element): string => keepBreaks(el.outerHTML);

type Plain = (it: Item & { kind: 'text' }) => string;
function serializeNew(source: Source, el: Element, math: MathLookup, plain?: Plain): string {
  const tag = el.localName;
  const hasDeferPreload = el.hasAttribute('data-defer-preload');
  const attrs = [...el.attributes]
    .filter((a) => !isRuntimeAttr(el, a.name) && !(a.name === 'data-fragment-index' && placedIndex(el) === null) && !(hasDeferPreload && a.name === 'preload'))
    .map((a) => {
      const name = a.name === 'data-defer-src' && !el.hasAttribute('src') ? 'src' : a.name === 'data-defer-poster' && !el.hasAttribute('poster') ? 'poster' : a.name;
      return {
        name,
        value:
          name === 'data-fragment-index'
            ? (fragmentIndex(el) ?? a.value)
            : name === 'class'
              ? [...el.classList].filter((c) => !isRuntimeClass(c)).join(' ')
              : name === 'src' || name === 'poster'
                ? stripMediaBust(a.value.startsWith('blob:') ? (media.pathOf(a.value) ?? a.value) : a.value)
                : a.value,
      };
    })
    .filter((a) => (a.name !== 'class' || a.value) && a.name !== 'data-defer-src' && a.name !== 'data-defer-poster')
    .map((a) => (a.value === '' ? ` ${a.name}` : ` ${a.name}="${a.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`))
    .join('');
  if (VOID.has(tag)) return `<${tag}${attrs}>`;
  return `<${tag}${attrs}>${RAW_TEXT.has(tag) && el instanceof HTMLElement ? el.innerHTML.replace(/\n/g, source.crlf ? '\r\n' : '\n') : keepBreak(tag, serializeNewChildren(source, el, math, plain))}</${tag}>`;
}

export function serializeNewChildren(source: Source, el: Element, math: MathLookup, plain?: Plain): string {
  return virtualChildren(el, math)
    .map((it) => (it.kind === 'text' ? escape(source, plain ? plain(it) : it.text, !!plain) : it.kind === 'element' ? serializeNew(source, it.el, math, plain) : `<!--${it.node.data}-->`))
    .join('');
}

function serializeText(source: Source, s: SrcText, it: Item & { kind: 'text' }, plain: Plain): string {
  const text = source.text;
  if (shown(it.text, s.decoded) === s.decoded) return text.slice(s.range.start + s.lead, s.range.end);
  const keepNbsp = s.decoded.includes('\u00a0');
  const live = it.pieces;
  const whole = keepNbsp ? it.text : plain(it);
  let at = 0;
  if (s.pieces && s.pieces.length === live.length && s.pieces.every((p, i) => p.kind === live[i].kind)) {
    const parts = s.pieces.map((p, i) => {
      const lp = live[i];
      const r = rawRange(s, p.dec);
      const size = lp.kind === 'text' ? lp.text.length : lp.open.length + lp.tex.length + lp.close.length;
      const said = whole.slice(at, (at += size));
      const delims = [s.decoded.slice(p.dec.start, p.kind === 'math' ? p.inner.start : p.dec.start), s.decoded.slice(p.kind === 'math' ? p.inner.end : p.dec.end, p.dec.end)];
      if (p.kind === 'text' || lp.kind !== 'math' || lp.open !== delims[0] || lp.close !== delims[1]) {
        const old = s.decoded.slice(p.dec.start, p.dec.end);
        const now = lp.kind === 'text' ? lp.text : lp.open + lp.tex + lp.close;
        return shown(now, old) === old ? text.slice(r.start, r.end) : escape(source, said, true);
      }
      const inner = rawRange(s, p.inner);
      const old = s.decoded.slice(p.inner.start, p.inner.end);
      const tex = shown(lp.tex, old) === old ? text.slice(inner.start, inner.end) : escape(source, said.slice(lp.open.length, size - lp.close.length), true);
      return text.slice(r.start, inner.start) + tex + text.slice(inner.end, r.end);
    });
    return parts.join('');
  }
  return escape(source, whole, true);
}

const LIVE_STYLE = ['translate', 'rotate', 'width', 'font-size', 'text-align'];
const LIVE_ATTRS = ['alt', 'src', 'poster', 'href', 'muted', 'loop', 'colspan', 'rowspan', 'data-key'];

let probe: HTMLElement | null = null;

const PAGE_ATTRS = [...STEP_ATTRS, 'theme', 'open', 'data-prevent-swipe', 'data-auto-animate-target', 'data-covered', 'data-shown', 'data-still', 'data-lazy-loaded', 'data-muted-by-reveal', 'data-paused-by-reveal'];
const FREE_ATTRS = new Set([...LIVE_ATTRS, ...PAGE_ATTRS, 'class', 'style', 'data-fragment-index', 'data-src', 'data-srcset', 'data-line-numbers', 'data-ln-start-from', 'preload', 'autoplay', 'controls', 'contenteditable', 'tabindex', 'draggable']);
const OWN_ATTRS = ['id', 'start', 'reversed', 'type', 'value', 'title', 'data-id', 'lang', 'dir'];

type Traits = { attrs: Map<string, string>; classes: string; style: string; step: string | null };
type Known = { look: number; own: number; step: string | null; classes: string; text: string; words: number; drawn: number };
type FileKid = Known & { src: SrcEl; more: [string, string][] };
type LiveKid = Known & { el: Element; attrs: Map<string, string>; placed: boolean };

function traitsOf(el: Element, step: string | null): Traits {
  const attrs = new Map([...el.attributes].map((a) => [a.name.toLowerCase(), a.value.replace(/\r\n?/g, '\n')]));
  const delay = delayOf(el);
  if (delay !== null) attrs.set('data-autoslide', delay);
  const { style } = el as HTMLElement;
  const fixed = [...(style ?? [])].filter((n) => !LIVE_STYLE.includes(n)).map((n) => `${n}: ${style.getPropertyValue(n)} ${style.getPropertyPriority(n)}`);
  const seen = fixed.filter((d) => !d.includes('url('));
  return { attrs, classes: [...el.classList].filter((c) => !isRuntimeClass(c)).join(' '), style: seen.sort().join('; '), step };
}

const fileTraits = new WeakMap<SrcEl, Traits>();
function traitsInFile(s: SrcEl): Traits {
  let out = fileTraits.get(s);
  if (!out) {
    const t = document.createElement('template');
    t.innerHTML = s.open ? s.source.text.slice(s.open.start, s.open.end) : `<${s.tag}>`;
    const el = t.content.firstElementChild ?? document.createElement(s.tag);
    out = traitsOf(el, el.getAttribute('data-fragment-index'));
    fileTraits.set(s, out);
  }
  return out;
}

const stepInText = (el: Element): string | null => {
  const placed = placedIndex(el);
  return placed === undefined ? el.getAttribute('data-fragment-index') : placed;
};

const textOf = (s: SrcEl): string => s.children.map((c) => (c.kind === 'text' ? c.decoded.replace(/\r\n?/g, '\n') : c.kind === 'element' ? textOf(c) : '')).join('');
const liveText = (el: Element, math: MathLookup): string => virtualChildren(el, math).map((it) => (it.kind === 'text' ? it.text : it.kind === 'element' ? liveText(it.el, math) : '')).join('');

const drawnIn = (el: Element): string => [...(el.localName === 'svg' ? [el] : el.querySelectorAll('svg'))].filter((svg) => !svg.closest('mjx-container')).map((svg) => svg.innerHTML).join('\n');
function drawnInFile(s: SrcEl): string {
  const range = elementRange(s);
  const text = range ? s.source.text.slice(range.start, range.end) : '';
  if (!/<svg/i.test(text)) return '';
  const t = document.createElement('template');
  t.innerHTML = text.replace(/\r\n?/g, '\n');
  return t.content.firstElementChild ? drawnIn(t.content.firstElementChild) : '';
}

const SAME = 7;
function likeness(file: FileKid, live: LiveKid): number {
  if (file.look !== live.look || (live.placed ? file.step !== live.step : file.step !== null && live.step === null)) return 0;
  const equal = file.words === live.words;
  if (file.own !== live.own || (file.more.length && file.more.some(([n, v]) => v !== live.attrs.get(n)))) return equal ? 1 : 0;
  return 3 + (equal && file.drawn === live.drawn ? 3 : file.text && live.text.startsWith(file.text) ? 1 : 0) + (file.classes === live.classes ? 1 : 0);
}

function sourcesOf(source: Source, s: SrcEl, els: Element[], math: MathLookup, inner: Map<Element, SrcEl>): Map<Element, SrcEl> {
  const out = new Map<Element, SrcEl>();
  for (const el of els) {
    const own = inner.get(el);
    if (own?.source === source && sameTag(el, own)) out.set(el, own);
  }
  if (out.size === els.length) return out;
  const used = new Set(out.values());
  const numbers = new Map<string, number>();
  const numberOf = (text: string): number => numbers.get(text) ?? (numbers.set(text, numbers.size), numbers.size - 1);
  const known = ({ attrs, style, classes, step }: Traits, tag: string, content: string, drawn: string): Known => {
    const text = content.trim();
    return { look: numberOf(`${tag.toLowerCase()} ${style}`), own: numberOf(JSON.stringify(OWN_ATTRS.map((n) => attrs.get(n) ?? null))), step, classes, text, words: numberOf(text), drawn: numberOf(drawn) };
  };
  let kids = s.children
    .filter((c): c is SrcEl => c.kind === 'element' && !used.has(c))
    .map((src): FileKid => {
      const traits = traitsInFile(src);
      return { ...known(traits, src.tag, textOf(src), drawnInFile(src)), src, more: [...traits.attrs].filter(([n]) => !FREE_ATTRS.has(n) && !OWN_ATTRS.includes(n)) };
    });
  let rest = els
    .filter((el) => !out.has(el))
    .map((el): LiveKid => {
      const traits = traitsOf(el, stepInText(el));
      return { ...known(traits, el.localName, liveText(el, math), drawnIn(el)), el, attrs: traits.attrs, placed: placedIndex(el) !== undefined };
    });
  const equal = (live?: LiveKid, file?: FileKid) => !!live && !!file && likeness(file, live) === SAME;
  let head = 0;
  while (equal(rest[head], kids[head])) out.set(rest[head].el, kids[head++].src);
  [rest, kids] = [rest.slice(head), kids.slice(head)];
  while (equal(rest.at(-1), kids.at(-1))) out.set(rest.pop()!.el, kids.pop()!.src);
  const likes = rest.map((live) => {
    const row = new Uint8Array(kids.length);
    for (let k = 0; k < kids.length; k++) row[k] = likeness(kids[k], live);
    return row;
  });
  const best = [...rest, null].map(() => new Uint32Array(kids.length + 1));
  for (let i = rest.length - 1; i >= 0; i--) {
    const [row, next, like] = [best[i], best[i + 1], likes[i]];
    for (let k = kids.length - 1; k >= 0; k--) row[k] = Math.max(next[k], row[k + 1], like[k] && like[k] + next[k + 1]);
  }
  for (let i = 0, k = 0; i < rest.length && k < kids.length; ) {
    if (likes[i][k] && best[i][k] === likes[i][k] + best[i + 1][k + 1]) out.set(rest[i++].el, kids[k++].src);
    else if (best[i][k] === best[i][k + 1]) k++;
    else i++;
  }
  return out;
}

function ownEdit(s: SrcEl, el: Element): TagEdit {
  const file = traitsInFile(s).attrs;
  const now = traitsOf(el, null).attrs;
  const names = [...new Set([...OWN_ATTRS, ...file.keys()])].filter((n) => OWN_ATTRS.includes(n) || (!FREE_ATTRS.has(n) && !isRuntimeAttr(el, n)));
  const live = names.map((n) => [n, now.get(n) ?? null] as const);
  const changed = live.filter(([n, v]) => (file.get(n) ?? null) !== v);
  return changed.length ? { attrs: Object.fromEntries(changed) } : {};
}

function spacesIn(text: string): { from: number; to: number; words: string }[] {
  const parts = text.split(/(\s+)/);
  let to = 0;
  return parts.flatMap((part, i) => {
    const from = to;
    to += part.length;
    return i % 2 && part.includes('\u00a0') ? [{ from, to, words: parts[i - 1] + part + parts[i + 1] }] : [];
  });
}
const nearby = new WeakMap<SrcEl, [string, string, string][]>();
function spacesNear(s: SrcEl): [string, string, string][] {
  let top = s;
  while (top.tag !== 'section' && top.parent && top.parent !== top.source.slides) top = top.parent;
  let out = nearby.get(top);
  if (!out) {
    const all = (el: SrcEl): string[] => [textOf(el), ...el.children.flatMap((c) => (c.kind === 'element' ? all(c) : []))];
    const words = new Set(all(top).flatMap((text) => spacesIn(text).map((space) => space.words)));
    out = [...words].map((w) => w.split(/(\s+)/) as [string, string, string]).filter(([before, , after]) => before && after);
    nearby.set(top, out);
  }
  return out;
}
const written = new WeakMap<Element, Set<string>>();
export function keepSpaces(el: Element, text: string): void {
  const slide = el.closest('section');
  if (!slide || !/&nbsp;|\u00a0/.test(text)) return;
  const t = document.createElement('template');
  t.innerHTML = text;
  written.set(slide, new Set([...(written.get(slide) ?? []), ...spacesIn(t.content.textContent ?? '').map((space) => space.words)]));
}
function plainTexts(s: SrcEl, el: Element, items: Item[], math: MathLookup): Map<Node, string> {
  const texts: { node: Node; text: string }[] = [];
  const collect = (all: Item[]) => {
    for (const it of all) if (it.kind === 'text') texts.push({ node: it.pieces[0].node, text: it.text }); else if (it.kind === 'element') collect(virtualChildren(it.el, math));
  };
  collect(items);
  const kept = new Set<number>();
  const words = new Set([...spacesIn(textOf(s)).map((space) => space.words), ...(written.get(el.closest('section')!) ?? [])]);
  const known = (live: string): boolean => {
    if (words.has(live)) return true;
    const [before, gap, after] = live.split(/(\s+)/);
    return !!before && !!after && spacesNear(s).some(([b, g, a]) => g === gap && before.endsWith(b) && after.startsWith(a));
  };
  for (const space of spacesIn(texts.map(({ text }) => text).join(''))) if (known(space.words)) for (let at = space.from; at < space.to; at++) kept.add(at);
  let start = 0;
  return new Map(
    texts.map(({ node, text }) => {
      const at = start;
      start += text.length;
      return [node, text.replace(/\u00a0/g, (space, i: number) => (kept.has(at + i) ? space : ' '))];
    }),
  );
}

function serializeChildren(source: Source, s: SrcEl, el: Element, math: MathLookup, tags: Map<Element, TagEdit>, inner: Map<Element, SrcEl>): string {
  const text = source.text;
  const items = virtualChildren(el, math);
  const kids = s.children;
  let texts: Map<Node, string> | null = null;
  const plain: Plain = (own) => (own.text.includes('\u00a0') ? (texts ??= plainTexts(s, el, items, math)).get(own.pieces[0].node)! : own.text);
  const places = new Map<SrcNode, number>(kids.map((kid, i) => [kid, i]));
  const sources = sourcesOf(source, s, items.flatMap((it) => (it.kind === 'element' ? [it.el] : [])), math, inner);
  let c = 0;
  const parts: string[] = [];
  for (const it of items) {
    if (it.kind === 'element') {
      const own = sources.get(it.el);
      if (own) c = (places.get(own) ?? c - 1) + 1;
      parts.push(own ? serializeElement(source, own, it.el, math, tags, inner) : serializeNew(source, it.el, math, plain));
      continue;
    }
    if (it.kind === 'comment') {
      const same = (kid: SrcNode) => kid.kind === 'comment' && kid.node.data === it.node.data;
      const next = kids.slice(c).findIndex(same);
      const own = next < 0 ? kids.findIndex(same) : c + next;
      c = Math.max(c, own + 1);
      const range = (kids[own] as SrcComment | undefined)?.range;
      parts.push(range ? text.slice(range.start, range.end) : `<!--${source.crlf ? it.node.data.replace(/\n/g, '\r\n') : it.node.data}-->`);
      continue;
    }
    let k = c;
    while (k < kids.length && kids[k].kind !== it.kind && kids[k].kind !== 'element') k++;
    const hit = k < kids.length && kids[k].kind === it.kind ? kids[k] : null;
    if (hit) c = k + 1;
    const same = (kid: SrcNode | null) => kid?.kind === 'text' && shown(it.text, kid.decoded) === kid.decoded;
    const from = !same(hit) && it.text.trim() ? (kids.find(same) ?? hit) : hit;
    parts.push(from ? serializeText(source, from as SrcText, it, plain) : escape(source, plain(it), true));
  }
  return parts.join('');
}

const RUNTIME_PREFIX = /^(beeson-|plot-)/;
export const RUNTIME_CLASSES = new Set(['visible', 'current-fragment', 'present', 'past', 'future', 'disabled', 'enabled', 'stack', 'hl-target', 'hl-accent', 'hl-violet', 'hl-blue', 'hl-red']);
export const isRuntimeClass = (c: string): boolean => RUNTIME_PREFIX.test(c) || RUNTIME_CLASSES.has(c);
const RUNTIME_ATTRS: Record<string, string[]> = { p: ['data-head', 'data-style', 'data-missing'], cite: ['data-n', 'data-missing'], h1: ['data-appendix-letter'], h2: ['data-appendix-letter'] };
const numbered = (el: Element): boolean => el.matches('cite, p.theorem, h1, h2');
const MEDIA_ATTRS = new Set(['data-defer-src', 'data-defer-poster', 'data-defer-preload', 'data-paused-by-reveal']);
export const isRuntimeAttr = (el: Element, name: string): boolean => MEDIA_ATTRS.has(name) || name.startsWith('data-beeson-') || (name === 'data-shown' && el.localName === 'section') || (numbered(el) && RUNTIME_ATTRS[el.localName].includes(name));
let inert: Document | undefined;
export function stripRuntime(root: ParentNode): void {
  for (const el of root.querySelectorAll('cite, p.theorem, h1, h2')) for (const name of RUNTIME_ATTRS[el.localName]) el.removeAttribute(name);
  for (const el of root.querySelectorAll('[data-defer-src], [data-defer-poster], [data-defer-preload]')) {
    const src = el.getAttribute('data-defer-src');
    if (src !== null) {
      if (!el.hasAttribute('src')) el.setAttribute('src', src);
      el.removeAttribute('data-defer-src');
    }
    const poster = el.getAttribute('data-defer-poster');
    if (poster !== null) {
      if (!el.hasAttribute('poster')) el.setAttribute('poster', poster);
      el.removeAttribute('data-defer-poster');
    }
    if (el.hasAttribute('data-defer-preload')) {
      el.removeAttribute('preload');
      el.removeAttribute('data-defer-preload');
    }
  }
  const linked = [...root.querySelectorAll('img, video, source, link, script')].filter((el) => ['src', 'poster', 'href'].some((name) => /^(?:blob:|@[0-9a-f]{12}\/(?:theme|brand)\/)/.test(el.getAttribute(name) ?? '')));
  if (linked.length && root instanceof Node && !root.parentNode) (inert ??= document.implementation.createHTMLDocument('')).adoptNode(root);
  for (const el of linked) {
    for (const name of ['src', 'poster', 'href']) {
      const value = el.getAttribute(name);
      if (value?.startsWith('blob:')) el.setAttribute(name, media.pathOf(value) ?? value);
      else if (value && /^@[0-9a-f]{12}\/(?:theme|brand)\//.test(value)) el.setAttribute(name, value.slice(14));
    }
  }
}
function liveEdit(s: SrcEl, el: Element): TagEdit {
  const file = stateOf(s.attrs);
  const edit: TagEdit = {};
  const live = [...el.classList].filter((c) => !isRuntimeClass(c));
  const classes: Record<string, boolean> = {};
  for (const c of live) if (!file.classes.includes(c)) classes[c] = true;
  for (const c of file.classes) if (!live.includes(c)) classes[c] = false;
  if (Object.keys(classes).length) edit.classes = classes;
  const style = (el as HTMLElement).style;
  if (style) {
    probe ??= document.createElement('div');
    probe.setAttribute('style', file.attrs.style ?? '');
    const decls: Record<string, string | null> = {};
    for (const name of LIVE_STYLE) {
      const now = style.getPropertyValue(name);
      if (now !== probe.style.getPropertyValue(name)) decls[name] = now || null;
    }
    if (Object.keys(decls).length) edit.style = decls;
  }
  const attrs: Record<string, string | null> = {};
  for (const name of LIVE_ATTRS) {
    const raw = el.getAttribute(name) ?? (name === 'src' || name === 'poster' ? el.getAttribute(`data-defer-${name}`) : null);
    const before = file.attrs[name] ?? null;
    let now = raw;
    if (raw !== null && (name === 'src' || name === 'poster' || name === 'href')) {
      const unversioned = raw.replace(/^@[0-9a-f]{12}\/(?=(?:theme|brand)\/)/, '');
      now = stripMediaBust(unversioned.startsWith('blob:') ? (media.pathOf(unversioned) ?? unversioned) : unversioned);
      if (before !== null && now === stripMediaBust(before)) now = before;
    }
    if (now !== before) attrs[name] = now;
  }
  if (Object.keys(attrs).length) edit.attrs = attrs;
  return edit;
}

function serializeElement(source: Source, s: SrcEl, el: Element, math: MathLookup, tags: Map<Element, TagEdit>, inner: Map<Element, SrcEl>): string {
  const text = source.text;
  let open = s.open ? text.slice(s.open.start, s.open.end) : '';
  if (s.open) open = renderTag(text, s.open, s.attrs, mergeEdit(inner.get(el) === s ? liveEdit(s, el) : mergeEdit(ownEdit(s, el), liveEdit(s, el)), tags.get(el) ?? {})) ?? open;
  const close = s.close ? text.slice(s.close.start, s.close.end) : '';
  if (VOID.has(s.tag)) return open;
  if (RAW_TEXT.has(s.tag)) {
    const raw = innerRange(s);
    return open + (raw ? text.slice(raw.start, raw.end) : '') + close;
  }
  return open + contentOf(source, s, el, math, tags, inner) + close;
}

const EMPTIED = new Set(['li', 'p']);
const BREAKS = /^(?:\s*<br\s*\/?>)+\s*$/i;
function contentOf(source: Source, s: SrcEl, el: Element, math: MathLookup, tags: Map<Element, TagEdit>, inner: Map<Element, SrcEl>): string {
  const r = contentRange(s);
  const lead = r ? /^\r?\n/.exec(s.source.text.slice(r.start, r.end))?.[0] : undefined;
  const out = keepBreak(s.tag, serializeChildren(source, s, el, math, tags, inner), lead);
  if (!EMPTIED.has(s.tag.toLowerCase()) || !BREAKS.test(out)) return out;
  return r && BREAKS.test(s.source.text.slice(r.start, r.end)) ? out : '';
}

export function renderTextElement(source: Source, textEl: TextElement, math: MathLookup, tags: Map<Element, TagEdit>, inner: Map<Element, SrcEl>): string {
  return contentOf(source, textEl.src, textEl.live, math, tags, inner);
}

export type Edit = { start: number; end: number; text: string };
export type Rendered = { text: string; edits: Edit[]; changed: TextElement[]; warnings: string[]; places: number[] };

export const detached = new WeakSet<Element>();

export const leadsBack = new WeakMap<Element, { parent: Element; lead: string }>();

type Kid = { child: Child; node: SrcNode };

function kidsOf(s: SrcEl): Kid[] {
  const out: Kid[] = [];
  for (const c of s.children) {
    const range = c.kind === 'element' ? elementRange(c) : c.range;
    if (range) out.push({ child: { kind: c.kind, start: range.start, end: range.end }, node: c });
  }
  return out;
}

export function unitsWithin(s: SrcEl): { units: (Unit & { el: SrcEl })[]; tail: Range } | null {
  const range = contentRange(s);
  if (!range) return null;
  const kids = kidsOf(s);
  const { units, tail } = unitsOf(kids.map((k) => k.child), range);
  return { units: units.map((u) => ({ ...u, el: kids[u.child].node as SrcEl })), tail };
}

export function unitOf(s: SrcEl): Unit | null {
  if (!s.parent) return null;
  return unitsWithin(s.parent)?.units.find((u) => u.el === s) ?? null;
}

export function childSpace(s: SrcEl, eol: string, step: string): string {
  const first = unitsWithin(s)?.units[0];
  if (!first) return eol + (s.open ? indentAt(s.source.text, s.open.start) : '') + step;
  const text = s.source.text;
  let start = first.lead.start;
  if (!s.open && start === first.range.start) while (start > 0 && /[ \t\r\n\f]/.test(text[start - 1])) start--;
  return spaceOf(text.slice(start, first.range.start));
}

class Renderer {
  readonly edits: Edit[] = [];
  readonly changed: TextElement[] = [];
  readonly warnings: string[] = [];
  readonly places: number[] = [];
  private readonly liveOf = new Map<SrcEl, Element>();
  private readonly eol: string;
  private step: string | null = null;
  private readonly source: Source;
  private readonly pairing: Pairing;
  private readonly math: MathLookup;
  private readonly tags: Map<Element, TagEdit>;

  constructor(source: Source, pairing: Pairing, math: MathLookup, tags: Map<Element, TagEdit>) {
    this.source = source;
    this.pairing = pairing;
    this.math = math;
    this.tags = tags;
    for (const [el, s] of pairing.elements) this.liveOf.set(s, el);
    this.eol = source.crlf ? '\r\n' : '\n';
  }

  element(s: SrcEl, live: Element | undefined, at = -1): string {
    const text = s.source.text;
    const range = elementRange(s);
    if (!range) return '';
    if (!live) return text.slice(range.start, range.end);
    const open = this.open(s, live);
    const close = s.close ? text.slice(s.close.start, s.close.end) : '';
    const inner = contentRange(s);
    const verbatim = inner ? text.slice(inner.start, inner.end) : '';
    if (VOID.has(s.tag)) return open;
    if (RAW_TEXT.has(s.tag)) return open + verbatim + close;
    const textEl = this.pairing.byLive.get(live);
    if (textEl?.src === s) {
      const content = contentOf(s.source, s, live, this.math, this.tags, this.pairing.inner);
      if (content !== verbatim) {
        this.edits.push({ start: inner?.start ?? range.start, end: inner?.end ?? range.start, text: content });
        this.changed.push(textEl);
      }
      return open + content + close;
    }
    if (isTextElement(s)) return open + verbatim + close;
    return open + this.content(s, live, at < 0 ? -1 : at + open.length) + close;
  }

  private open(s: SrcEl, live: Element): string {
    if (!s.open) return '';
    const raw = s.source.text.slice(s.open.start, s.open.end);
    const edit = this.tags.get(live);
    const tag = edit ? renderTag(s.source.text, s.open, s.attrs, edit) : null;
    if (tag === null) return raw;
    this.edits.push({ start: s.open.start, end: s.open.end, text: tag });
    return tag;
  }

  private dropped(s: SrcEl, node: Element): boolean {
    if (detached.has(node) || node.parentNode) return true;
    return this.pairing.byLive.get(node)?.src === s;
  }

  private indent(s: SrcEl): string {
    return s.open ? indentAt(s.source.text, s.open.start) : '';
  }

  private stepOf(): string {
    return (this.step ??= textStyle(this.source.text).step);
  }

  private space(s: SrcEl): string {
    return childSpace(s, this.eol, this.stepOf());
  }

  private content(s: SrcEl, live: Element, at: number): string {
    const text = s.source.text;
    const within = unitsWithin(s);
    const units = within?.units ?? [];
    const own = new Map(units.map((u) => [u.el, u]));
    const kept = new Map<SrcEl | null, (Unit & { el: SrcEl })[]>();
    const afterDropped = new Set<SrcEl>();
    let anchor: SrcEl | null = null;
    let changed = false;
    let gap = false;
    for (const u of units) {
      const node = this.liveOf.get(u.el);
      const drop = !!node && node.parentElement !== live && this.dropped(u.el, node);
      if (gap && !drop) afterDropped.add(u.el);
      gap = drop;
      if (node?.parentElement === live) anchor = u.el;
      else if (drop) changed = true;
      else kept.set(anchor, [...(kept.get(anchor) ?? []), u]);
    }
    const parts: string[] = [];
    let length = 0;
    const bare = !s.open;
    const put = (lead: string, body: (start: number) => string, place = false) => {
      if (bare) lead = parts.length ? lead || this.space(s) : lead.slice(spaceOf(lead).length);
      const start = at < 0 ? -1 : at + length + lead.length;
      if (place && start >= 0) this.places.push(start);
      const rest = body(start);
      parts.push(lead + rest);
      length += lead.length + rest.length;
    };
    const keep = (key: SrcEl | null) => {
      for (const u of kept.get(key) ?? []) put(text.slice(u.lead.start, u.range.start), () => text.slice(u.range.start, u.range.end), afterDropped.has(u.el));
    };
    keep(null);
    const notes: Element[] = [];
    let order = -1;
    for (const c of live.children) {
      const m = this.pairing.elements.get(c);
      if (!m) {
        if (s.tag === 'section' && c.matches('aside.notes') && !generated(c)) notes.push(c);
        continue;
      }
      const u = own.get(m);
      if (u) {
        if (units.indexOf(u) < order) changed = true;
        order = units.indexOf(u);
        put(text.slice(u.lead.start, u.range.start), (start) => this.element(m, c, start), afterDropped.has(u.el));
        keep(m);
        continue;
      }
      const home = unitOf(m);
      if (!home) continue;
      changed = true;
      const mt = m.source.text;
      const lead = mt.slice(home.lead.start, home.range.start);
      const inPlace = isFragmentRoot(m) && m.source.fragment?.home === live;
      const back = leadsBack.get(c);
      put(back?.parent === live ? back.lead : inPlace ? lead : placeLead(lead, this.space(s), this.eol), (start) => this.element(m, c, start), true);
    }
    let tail = within ? text.slice(within.tail.start, within.tail.end) : '';
    if (!units.length && !tail && parts.length) tail = this.eol + this.indent(s);
    let out = parts.join('') + tail;
    for (const aside of notes) {
      const inner = serializeNewChildren(this.source, aside, this.math);
      if (!inner.trim()) continue;
      if (!s.close) {
        this.warnings.push('the notes of a slide without an end tag are not saved');
        continue;
      }
      out += `  <aside class="notes">${inner}</aside>${this.eol}`;
      changed = true;
    }
    const range = contentRange(s);
    if (changed && range) this.edits.push({ ...range, text: out });
    return out;
  }
}

function fastDeck(source: Source, pairing: Pairing, math: MathLookup, tags: Map<Element, TagEdit>): Rendered | null {
  const tracker = trackers.get(pairing);
  const root = pairing.root;
  if (!tracker || !root || tags.has(root)) return null;
  tracker.drain();
  if (tracker.all) return null;
  for (const el of tags.keys()) {
    if (el === document.body) continue;
    if (el === root) {
      tracker.all = true;
      return null;
    }
    const sec: Element | null = el.closest('section');
    if (sec && sec.parentElement === root) tracker.dirty.add(sec);
    else {
      tracker.all = true;
      return null;
    }
  }
  const items: { c: Element; m: SrcEl; range: Range }[] = [];
  for (const c of tracker.dirty) {
    if (c.parentElement !== root) return null;
    const m = pairing.elements.get(c);
    if (!m || m.source !== source || m.parent !== source.slides) return null;
    const range = elementRange(m);
    if (!range) return null;
    items.push({ c, m, range });
  }
  items.sort((a, b) => a.range.start - b.range.start);
  const r = new Renderer(source, pairing, math, tags);
  const slices: { start: number; end: number; html: string }[] = [];
  let delta = 0;
  for (const { c, m, range } of items) {
    const beforeEdits = r.edits.length, beforeWarnings = r.warnings.length;
    const html = r.element(m, c, range.start + delta);
    if (r.edits.length !== beforeEdits) {
      slices.push({ start: range.start, end: range.end, html });
      delta += html.length - (range.end - range.start);
    } else if (r.warnings.length === beforeWarnings) tracker.dirty.delete(c);
  }
  let text = source.text;
  let sharedStart = -1;
  let sharedEndA = -1;
  let sharedEndB = -1;
  if (slices.length === 1) {
    const s = slices[0];
    text = source.text.slice(0, s.start) + s.html + source.text.slice(s.end);
    sharedStart = s.start;
    sharedEndA = s.end;
    sharedEndB = s.start + s.html.length;
  } else if (slices.length > 1) {
    const parts: string[] = [];
    let pos = 0;
    for (const s of slices) {
      parts.push(source.text.slice(pos, s.start), s.html);
      pos = s.end;
    }
    parts.push(source.text.slice(pos));
    text = parts.join('');
    sharedStart = slices[0].start;
    sharedEndA = slices[slices.length - 1].end;
    sharedEndB = sharedEndA + delta;
  }
  const body = source.body;
  const edit = body && tags.get(document.body);
  const tag = edit ? renderTag(source.text, body.open!, body.attrs, edit) : null;
  if (tag === null) {
    if (sharedStart >= 0) noteShared(source.text, text, sharedStart, sharedEndA, sharedEndB);
    return { text, edits: r.edits, changed: r.changed, warnings: r.warnings, places: r.places };
  }
  const { start, end } = body!.open!;
  const grown = tag.length - (end - start);
  const out = text.slice(0, start) + tag + text.slice(end);
  if (sharedStart >= 0) noteShared(source.text, out, Math.min(start, sharedStart), Math.max(end, sharedEndA), Math.max(end, sharedEndA) + delta + grown);
  else noteShared(source.text, out, start, end, start + tag.length);
  return { text: out, edits: [...r.edits, { start, end, text: tag }], changed: r.changed, warnings: r.warnings, places: r.places.map((p) => p + grown) };
}

function watchFrom(source: Source, pairing: Pairing, r: Renderer): void {
  const tracker = trackers.get(pairing), root = pairing.root;
  if (!tracker || !root || r.warnings.length) return;
  const live = [...root.children].filter((c) => c.localName === 'section' && !generated(c));
  const inFile = source.slides.children.filter((s): s is SrcEl => s.kind === 'element' && s.tag === 'section');
  if (live.length !== inFile.length || live.some((c, i) => pairing.elements.get(c) !== inFile[i])) return;
  const ranges = inFile.map(elementRange);
  const dirty = new Set<Element>();
  for (const e of r.edits) {
    const i = ranges.findIndex((range) => range && range.start <= e.start && e.end <= range.end);
    if (i < 0) return;
    dirty.add(live[i]);
  }
  tracker.dirty = dirty;
  tracker.all = false;
}

export function renderDeck(source: Source, pairing: Pairing, math: MathLookup, tags: Map<Element, TagEdit> = new Map()): Rendered {
  const fast = fastDeck(source, pairing, math, tags);
  if (fast) return fast;
  const r = new Renderer(source, pairing, math, tags);
  const range = elementRange(source.slides);
  let text = source.text;
  if (range && pairing.root) text = text.slice(0, range.start) + r.element(source.slides, pairing.root, range.start) + text.slice(range.end);
  watchFrom(source, pairing, r);
  const body = source.body;
  const edit = body && pairing.root && tags.get(document.body);
  const tag = edit ? renderTag(source.text, body.open!, body.attrs, edit) : null;
  if (tag === null) return { text, edits: r.edits, changed: r.changed, warnings: r.warnings, places: r.places };
  const { start, end } = body!.open!;
  const grown = tag.length - (end - start);
  return { text: text.slice(0, start) + tag + text.slice(end), edits: [...r.edits, { start, end, text: tag }], changed: r.changed, warnings: r.warnings, places: r.places.map((p) => p + grown) };
}

export function renderUnit(pairing: Pairing, math: MathLookup, tags: Map<Element, TagEdit>, el: Element, source: Source): { lead: string; body: string } | null {
  const s = pairing.elements.get(el);
  if (!s) return null;
  const u = unitOf(s);
  const text = s.source.text;
  const body = new Renderer(source, pairing, math, tags).element(s, el);
  if (!u) return { lead: '', body };
  return { lead: text.slice(u.lead.start, u.range.start), body };
}
