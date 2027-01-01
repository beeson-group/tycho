import type { App } from '../app.ts';
import { cutOut, emptyCopy } from '../shown-steps.ts';
import * as flow from './flow.ts';
import { offsetIn, selectedTextElements, selectIn, textTarget, type Target } from './elements.ts';

export type Match = (el: Element) => boolean;

const tagIs = (...tags: string[]): Match => (el) => tags.includes(el.localName);

export const TONES = ['accent', 'violet', 'blue', 'red', 'subtle', 'muted', 'text'] as const;
export type Tone = (typeof TONES)[number];

export const isTone: Match = (el) => el.localName === 'span' && el.classList.length === 1 && el.classList[0].startsWith('tone-');

export const FORMATS = {
  bold: { tag: 'strong', match: tagIs('strong', 'b') },
  italic: { tag: 'em', match: tagIs('em', 'i') },
  underline: { tag: 'u', match: tagIs('u') },
  superscript: { tag: 'sup', match: tagIs('sup') },
  subscript: { tag: 'sub', match: tagIs('sub') },
  code: { tag: 'code', match: tagIs('code') },
} as const;
export type FormatName = keyof typeof FORMATS;

export const isLink: Match = tagIs('a');

export const isSmall: Match = (el) => el.localName === 'span' && el.classList.length === 1 && el.classList[0] === 'small';

const isBoxed: Match = (el) => el.localName === 'span' && el.classList.length === 1 && el.classList[0] === 'boxed';

export const CLEARED: Match = (el) => tagIs('strong', 'b', 'em', 'i', 'sup', 'sub', 'code', 'u', 's', 'strike', 'mark')(el) || isTone(el) || isSmall(el) || isBoxed(el);

const BREAKING = 'ul, ol, li, p, div, table, pre, h1, h2, h3, h4, h5, h6, mjx-container';
const INNER = 'li, p, div, td, th, pre, h1, h2, h3, h4, h5, h6';

const elementOf = (n: Node): Element | null => (n instanceof Element ? n : n.parentElement);

function wordRange(range: Range, edge: boolean): Range {
  if (!range.collapsed || !(range.startContainer instanceof Text)) return range;
  const text = range.startContainer;
  const word = /[\p{L}\p{N}_'’-]/u;
  let start = range.startOffset;
  let end = start;
  if (!edge && (!word.test(text.data[start - 1] ?? '') || !word.test(text.data[end] ?? ''))) return range;
  while (start > 0 && word.test(text.data[start - 1])) start--;
  while (end < text.length && word.test(text.data[end])) end++;
  const r = document.createRange();
  r.setStart(text, start);
  r.setEnd(text, end);
  return r;
}

function trimEnd(range: Range): Range {
  const end = range.endContainer;
  if (range.collapsed || !(end instanceof Text)) return range;
  const from = end === range.startContainer ? range.startOffset : 0;
  let k = range.endOffset;
  while (k > from && /\s/.test(end.data[k - 1])) k--;
  if (k === range.endOffset || (k === from && end === range.startContainer)) return range;
  const r = range.cloneRange();
  r.setEnd(end, k);
  return r;
}

export function inlineTargets(app: App, notes = false, edge = false): Target[] {
  const spanned = flow.spanTargets(app);
  if (spanned.length) return spanned;
  const t = textTarget(app);
  if (t) {
    if (!notes && t.host.matches('aside.notes')) return [];
    const range = trimEnd(wordRange(t.range, edge));
    return range.collapsed ? [] : [{ host: t.host, range }];
  }
  return selectedTextElements(app).map((host) => {
    const range = document.createRange();
    range.selectNodeContents(host);
    return { host, range };
  });
}

export const wordsSelected = (app: App): boolean =>
  app.selection.kind === 'text' && inlineTargets(app).length > 0 && (flow.spanTargets(app).length > 0 || !textTarget(app)?.range.collapsed);

export function selectWords(app: App): void {
  const targets = inlineTargets(app), a = targets[0], b = targets[targets.length - 1];
  flow.select(app, [a.host, offsetIn(a.host, a.range.startContainer, a.range.startOffset)], [b.host, offsetIn(b.host, b.range.endContainer, b.range.endOffset)]);
}

function wordsIn(range: Range): Node[] {
  const root = range.commonAncestorContainer;
  if (root instanceof Text) return range.toString().trim() ? [root] : [];
  const out: Node[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const edge = (n === range.startContainer && range.startOffset === n.length) || (n === range.endContainer && range.endOffset === 0);
    if (range.intersectsNode(n) && !edge && n.data.trim() && !n.parentElement?.closest('mjx-container')) out.push(n);
  }
  return out;
}

function textsIn(range: Range): Node[] {
  const words = wordsIn(range);
  return words.length ? words : [range.startContainer];
}

const FIGURE = 'mjx-container, img, svg, video, audio, canvas, iframe';
function contentsIn(range: Range): Node[] {
  const root = elementOf(range.commonAncestorContainer);
  const figures = [...(root?.querySelectorAll(FIGURE) ?? [])].filter((el) => range.intersectsNode(el) && !el.parentElement?.closest(FIGURE));
  return [...wordsIn(range), ...figures].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

export function around(host: Element, node: Node, match: Match): Element | null {
  for (let el = elementOf(node); el && el !== host && host.contains(el); el = el.parentElement) if (match(el)) return el;
  return null;
}

export function formatted(host: Element, range: Range, match: Match): boolean {
  return textsIn(range).every((n) => around(host, n, match));
}

function lift(host: Element, range: Range, match: Match): Node[] {
  let outer: Element | null = null;
  for (let el = elementOf(range.commonAncestorContainer); el && el !== host && host.contains(el); el = el.parentElement) if (match(el)) outer = el;
  let nodes: Node[];
  if (outer) {
    wholeElements(host, range, outer);
    const start: [Node, number] = [range.startContainer, range.startOffset];
    const tail = document.createRange();
    tail.setStart(range.endContainer, range.endOffset);
    tail.setEnd(outer, outer.childNodes.length);
    const after = emptyCopy(outer);
    after.append(cutOut(tail));
    const head = document.createRange();
    head.setStart(outer, 0);
    head.setEnd(...start);
    const before = emptyCopy(outer);
    before.append(cutOut(head));
    nodes = [...outer.childNodes];
    const part = (el: Element) => (el.textContent!.trim() || el.querySelector(`${FIGURE}, br`) ? [el] : [...el.childNodes]);
    outer.before(...part(before));
    outer.after(...part(after));
    outer.replaceWith(...nodes);
  } else {
    const fragment = cutOut(range);
    nodes = [...fragment.childNodes];
    range.insertNode(fragment);
  }
  const out: Node[] = [];
  for (const n of nodes) {
    if (n instanceof Element && !n.matches('mjx-container')) {
      for (const el of [...n.querySelectorAll('*')].filter((e) => match(e) && !e.closest('mjx-container')).reverse()) el.replaceWith(...el.childNodes);
      if (match(n)) {
        const kids = [...n.childNodes];
        n.replaceWith(...kids);
        out.push(...kids);
        continue;
      }
    }
    out.push(n);
  }
  return out;
}

function wrapRuns(nodes: Node[], make: () => Element): void {
  let run: Node[] = [];
  const flush = () => {
    if (run.some((n) => !(n instanceof Text) || n.data.trim())) {
      const el = make();
      run[0].parentNode!.insertBefore(el, run[0]);
      el.append(...run);
    }
    run = [];
  };
  for (const n of nodes) {
    if (n instanceof Element && n.matches(BREAKING) && !n.matches('mjx-container')) {
      flush();
      wrapRuns([...n.childNodes], make);
    } else run.push(n);
  }
  flush();
}

const hollow = (el: Element): boolean => !el.textContent && !el.querySelector(`${FIGURE}, br`);

function prune(host: Element): void {
  for (const el of [...host.querySelectorAll('strong, em, b, i, u, s, strike, sup, sub, code, span, a')].reverse()) {
    if ((CLEARED(el) || isLink(el)) && hollow(el)) el.remove();
  }
}

export function edit(app: App, targets: Target[], change: (host: Element, range: Range) => Node[]): void {
  const t = textTarget(app);
  const spanning = flow.active();
  const caret = t?.range.collapsed ? offsetIn(t.host, t.range.startContainer, t.range.startOffset) : null;
  const kept = app.history.keep(() => {
    const p = flow.places(app);
    return p && (() => flow.select(app, ...p));
  });
  for (const { host, range } of targets) {
    app.history.beforeTyping(host);
    const nodes = change(host, range);
    prune(host);
    if (spanning) {
    } else if (caret !== null && host === t!.host) selectIn(host, caret);
    else if (t && nodes.length) {
      const connected = nodes.filter((n) => n.isConnected);
      (host as HTMLElement).focus({ preventScroll: true });
      const r = document.createRange();
      if (connected.length) {
        r.setStartBefore(connected[0]);
        r.setEndAfter(connected[connected.length - 1]);
      } else r.setStart(range.startContainer, range.startOffset);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    }
    host.normalize();
    app.history.afterTyping(host);
  }
  if (spanning) flow.repaint(app);
  kept();
  app.markDirty();
  app.invalidate('content');
}

const blockOf = (host: Element, n: Node): Element => {
  const inner = elementOf(n)!.closest(INNER);
  return inner && host.contains(inner) ? inner : host;
};

function wholeElements(host: Element, r: Range, within?: Element): Range {
  const block = blockOf(host, r.commonAncestorContainer);
  const free = (el: Element) => el !== block && getComputedStyle(el).display.startsWith('inline');
  const blank = (el: Element, before: boolean, at: Range) => {
    const gap = document.createRange();
    gap.selectNodeContents(el);
    if (before) gap.setEnd(at.startContainer, at.startOffset);
    else gap.setStart(at.startContainer, at.startOffset);
    return !contentsIn(gap).length;
  };
  for (const start of [true, false]) {
    for (;;) {
      const at = r.cloneRange();
      at.collapse(start);
      const el = elementOf(at.startContainer)!;
      if (!free(el) || (within ? el === within : el.contains(r.commonAncestorContainer))) break;
      if (blank(el, start, at)) start ? r.setStartBefore(el) : r.setEndAfter(el);
      else if (blank(el, !start, at)) start ? r.setStartAfter(el) : r.setEndBefore(el);
      else break;
    }
  }
  return r;
}

function innerParts(host: Element, range: Range): Range[] {
  const runs: Node[][] = [];
  let block: Element | null = null;
  for (const n of contentsIn(range)) {
    if (blockOf(host, n) === block) runs[runs.length - 1].push(n);
    else runs.push([n]);
    block = blockOf(host, n);
  }
  if (!runs.length) return [range];
  return runs.map((run, i) => {
    const r = range.cloneRange();
    if (i > 0 || blockOf(host, range.startContainer) !== blockOf(host, run[0])) r.setStartBefore(run[0]);
    if (i < runs.length - 1 || blockOf(host, range.endContainer) !== blockOf(host, run[0])) r.setEndAfter(run[run.length - 1]);
    return wholeElements(host, r);
  });
}

export function setFormat(host: Element, range: Range, match: Match, make: (() => Element) | null): Node[] {
  const parts = innerParts(host, range);
  if (parts.length > 1) return parts.flatMap((r) => setFormat(host, r, match, make));
  const nodes = lift(host, parts[0], match);
  if (make) {
    wrapRuns(nodes, make);
    return nodes.map((n) => (n.parentNode && n.parentNode !== host && (n.parentNode as Element).matches?.(':not([contenteditable])') ? n.parentNode : n)).filter((n, i, a) => a.indexOf(n) === i);
  }
  return nodes;
}

export function toggle(app: App, name: FormatName): void {
  const targets = inlineTargets(app, name === 'bold' || name === 'italic');
  if (!targets.length) return;
  const f = FORMATS[name];
  const on = targets.every((t) => formatted(t.host, t.range, f.match));
  edit(app, targets, (host, range) => setFormat(host, range, f.match, on ? null : () => document.createElement(f.tag)));
}

export function isOn(app: App, name: FormatName): boolean {
  const targets = inlineTargets(app, true);
  return targets.length > 0 && targets.every((t) => formatted(t.host, t.range, FORMATS[name].match));
}

export function toneAt(app: App, targets = inlineTargets(app)): Tone | null {
  const t = targets[0] ?? textTarget(app);
  if (!t) return null;
  const span = around(t.host, textsIn(t.range)[0], isTone);
  return span ? (span.classList[0].slice(5) as Tone) : null;
}

const ownColor = (host: Element): boolean => !!host.parentElement && getComputedStyle(host).color !== getComputedStyle(host.parentElement).color;

export function textColored(app: App, targets = inlineTargets(app)): boolean {
  const t = targets[0] ?? textTarget(app);
  if (!t) return false;
  const span = around(t.host, textsIn(t.range)[0], isTone);
  return span ? span.classList.contains('tone-text') : !ownColor(t.host);
}

export function setTone(app: App, tone: Tone | null, targets = inlineTargets(app)): void {
  const same = ({ host, range }: Target) => contentsIn(range).every((n) => {
    const span = around(host, n, isTone) as HTMLElement | null;
    return !!span?.classList.contains(`tone-${tone}`) && !span.style.color;
  });
  if (tone && targets.every(same)) return;
  edit(app, targets, (host, range) => {
    const t = tone === 'text' && !ownColor(host) ? null : tone;
    return setFormat(host, range, isTone, t ? () => {
      const span = document.createElement('span');
      span.className = `tone-${t}`;
      return span;
    } : null);
  });
}

export function clearFormatting(app: App): void {
  edit(app, inlineTargets(app, true), (host, range) => setFormat(host, range, CLEARED, null));
}

function linkTargets(app: App): Target[] {
  const t = textTarget(app);
  if (t && t.range.collapsed && !t.host.matches('aside.notes')) {
    const a = around(t.host, t.range.startContainer, isLink);
    if (a) {
      const range = document.createRange();
      range.selectNodeContents(a);
      return [{ host: t.host, range }];
    }
  }
  return inlineTargets(app, false, true);
}

export const canLink = (app: App): boolean => linkTargets(app).length > 0;

export function linkAt(app: App): string | null {
  const t = linkTargets(app)[0];
  const a = t ? around(t.host, t.range.startContainer, isLink) ?? around(t.host, textsIn(t.range)[0], isLink) : null;
  return a?.getAttribute('href') ?? null;
}

function relink(host: Element, range: Range, write: (a: Element) => void): Node[] {
  const parts = innerParts(host, range);
  if (parts.length > 1) return parts.flatMap((r) => relink(host, r, write));
  const old = contentsIn(range).map((n) => around(host, n, isLink)).find((a) => a);
  const made: Element[] = [];
  const nodes = setFormat(host, range, isLink, () => {
    const a = !old ? document.createElement('a') : made.length || !hollow(old) ? emptyCopy(old) : old;
    if (a === old) {
      old.remove();
      old.replaceChildren();
    }
    write(a);
    made.push(a);
    return a;
  });
  const owner = old?.isConnected && !hollow(old) ? old : made[0];
  const id = old?.id;
  if (id) for (const a of host.querySelectorAll('a[id]')) if (a !== owner && a.id === id) a.removeAttribute('id');
  return nodes;
}

export function setLink(app: App, href: string): void {
  edit(app, linkTargets(app), (host, range) => relink(host, range, (a) => {
    a.setAttribute('href', href);
  }));
}

export function removeLink(app: App): void {
  edit(app, linkTargets(app), (host, range) => setFormat(host, range, isLink, null));
}
