import type { App, Typing } from '../app.ts';
import { hasTex, keepTexOfCopies, mathIn, mathReady, setContentWithTex, type MathLookup } from '../math.ts';
import { fromPoint } from './flow.ts';
import { showTex } from './shown-tex.ts';
import { BLOCK, indexOf, mergesInto } from './elements.ts';
import { isLabel } from './labels.ts';
import { injectStyle } from '../ui/dom.ts';

const CSS = `
html.beeson-editing .reveal [contenteditable="true"] { cursor: text; outline: 1px solid transparent; outline-offset: 6px; border-radius: 2px; }
html.beeson-editing .reveal [contenteditable="true"]:hover { outline-color: color-mix(in srgb, var(--ed-muted, var(--subtle, #bbb)) 30%, transparent); }
html.beeson-editing .reveal [contenteditable="true"]:focus { outline-color: transparent; }
html.beeson-editing .reveal [contenteditable="true"] mjx-container { cursor: pointer; border-radius: 2px; }
html.beeson-editing .reveal [contenteditable="true"] mjx-container:hover, html.beeson-editing .reveal [contenteditable="true"] mjx-container:focus-visible { outline: 1px dashed var(--accent); outline-offset: 4px; }
`;

export function changeEnd(before: string, after: string): number | null {
  if (before === after) return null;
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return after.length - tail;
}

const loose = (n: Text): boolean => !n.data.trim() && !!n.parentElement?.matches('ul, ol');

export function placeCaret(host: Element, offset: number | null = null): void {
  if (!(host instanceof HTMLElement)) return;
  host.focus({ preventScroll: true });
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(host);
  range.collapse(false);
  if (offset !== null) {
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let left = offset;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (left <= node.length) {
        if (loose(node)) {
          const near = (way: 'previousNode' | 'nextNode') => {
            walker.currentNode = node!;
            let n = walker[way]() as Text | null;
            while (n && loose(n)) n = walker[way]() as Text | null;
            return n;
          };
          const before = near('previousNode');
          const after = before ? null : near('nextNode');
          if (before || after) [node, left] = before ? [before, before.length] : [after!, 0];
        }
        const math = node.parentElement?.closest('mjx-container');
        if (math && host.contains(math)) range.setStartAfter(math);
        else range.setStart(node, left);
        range.collapse(true);
        break;
      }
      left -= node.length;
    }
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

function sizeOf(node: Node, math: MathLookup): number {
  if (node instanceof Text) return node.length;
  const tex = node instanceof Element ? math(node) : null;
  if (tex) return tex.open.length + tex.tex.length + tex.close.length;
  return [...node.childNodes].reduce((n, child) => n + sizeOf(child, math), 2);
}

export function placeOf(host: Element): number | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0).cloneRange();
  range.collapse(false);
  const { startContainer: at } = range;
  const el = at instanceof Element ? at : at.parentElement;
  if (!host.contains(at) || el?.matches('ul, ol')) return null;
  const formula = el?.closest('mjx-container');
  if (formula) range.setStartAfter(formula);
  const math = mathIn(host);
  let node = range.startContainer;
  let place = node instanceof Text ? range.startOffset : [...node.childNodes].slice(0, range.startOffset).reduce((n, child) => n + sizeOf(child, math), 0);
  for (; node !== host; node = node.parentNode!) {
    for (let before = node.previousSibling; before; before = before.previousSibling) place += sizeOf(before, math);
    if (!(node instanceof Text)) place += 1;
  }
  return place;
}

function pointOf(host: Element, place: number): [Node, number] | null {
  const math = mathIn(host);
  let left = place;
  const within = (el: Node): [Node, number] | null => {
    for (const [i, node] of [...el.childNodes].entries()) {
      if (node instanceof Text && left <= node.length) return [node, left];
      if (left === 0) return [el, i];
      const size = sizeOf(node, math);
      if (left < size) {
        if (node instanceof Element && math(node)) return [el, i + 1];
        left -= 1;
        return within(node);
      }
      left -= size;
    }
    return left === 0 ? [el, el.childNodes.length] : null;
  };
  return within(host);
}

const isMath = (node: Node | null | undefined): node is Element => node instanceof Element && node.matches('mjx-container');

export async function typesetTyped(app: App, host: Element): Promise<void> {
  const mj = window.MathJax;
  if (!mj?.typesetPromise) return;
  const size = () => sizeOf(host, mathIn(host));
  const place = placeOf(host);
  const behind = place === null ? null : size() - place;
  await app.doc.during(async () => {
    await mathReady();
    const settle = app.places.keep([host]);
    await mj.typesetPromise!([host]);
    settle();
  });
  app.invalidate('content');
  if (behind === null || placeOf(host) === null) return;
  const point = pointOf(host, size() - behind);
  if (point) window.getSelection()?.collapse(...point);
}

export function toggleFormat(host: Element, tag: 'strong' | 'em'): void {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (range.collapsed || !host.contains(range.commonAncestorContainer)) return;
  const alias = tag === 'strong' ? 'b' : 'i';
  const same = (el: Element) => el.localName === tag || el.localName === alias;
  const formatOf = (node: Node): Element | null => {
    for (let el = node instanceof Element ? node : node.parentElement; el && el !== host; el = el.parentElement) if (same(el)) return el;
    return null;
  };
  const unwrap = (root: ParentNode) => {
    for (const el of [...root.querySelectorAll(`${tag}, ${alias}`)]) el.replaceWith(...el.childNodes);
  };
  const common = range.commonAncestorContainer;
  const texts: Text[] = [];
  if (common instanceof Text) texts.push(common);
  else {
    const walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const empty = (node === range.startContainer && range.startOffset === node.length) || (node === range.endContainer && range.endOffset === 0);
      if (range.intersectsNode(node) && !empty && node.data.trim()) texts.push(node);
    }
  }
  const off = texts.length > 0 && texts.every((node) => formatOf(node));
  const outer = off ? formatOf(common) : null;
  let nodes: Node[];
  if (outer) {
    const start: [Node, number] = [range.startContainer, range.startOffset];
    const tail = document.createRange();
    tail.setStart(range.endContainer, range.endOffset);
    tail.setEnd(outer, outer.childNodes.length);
    const after = outer.cloneNode(false) as Element;
    after.append(tail.extractContents());
    const head = document.createRange();
    head.setStart(outer, 0);
    head.setEnd(...start);
    const before = outer.cloneNode(false) as Element;
    before.append(head.extractContents());
    unwrap(outer);
    nodes = [...outer.childNodes];
    outer.before(before);
    outer.after(after);
    outer.replaceWith(...nodes);
  } else {
    const fragment = range.extractContents();
    unwrap(fragment);
    if (off) {
      nodes = [...fragment.childNodes];
      range.insertNode(fragment);
    } else {
      const el = document.createElement(tag);
      el.append(fragment);
      range.insertNode(el);
      nodes = [el];
    }
  }
  for (const el of [...host.querySelectorAll('strong, em, b, i')]) {
    if (!el.textContent && !el.querySelector('br, img, mjx-container')) el.remove();
  }
  if (nodes.length) {
    const selected = document.createRange();
    selected.setStartBefore(nodes[0]);
    selected.setEndAfter(nodes[nodes.length - 1]);
    selection.removeAllRanges();
    selection.addRange(selected);
  }
  host.normalize();
}

export function execute(app: App, command: 'cut' | 'delete'): void {
  const host = app.caretHost();
  const settle = app.places.keep(host ? [host] : []);
  document.execCommand(command);
  settle();
}

export function insertPlain(host: Element, text: string): void {
  const pre = host.closest('pre');
  if (pre && text.includes('\n')) return insertCode(host, pre, text);
  if (pre) {
    document.execCommand('insertText', false, text);
    return;
  }
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line) document.execCommand('insertText', false, line);
    if (i < lines.length - 1) document.execCommand('insertLineBreak');
  });
}

export function pastesItems(app: App, host: Element, text: string): boolean {
  return host.matches('li') && /\r?\n/.test(text.replace(/\r?\n$/, '')) && app.commands.enabled('text.newParagraph');
}

export async function pasteItems(app: App, text: string): Promise<void> {
  const caretHost = () => {
    const n = window.getSelection()?.anchorNode;
    return app.hostOf(n instanceof Element ? n : n?.parentElement ?? null);
  };
  app.history.break();
  const before = () => {
    const r = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
    const start = r?.startContainer;
    const li = (start instanceof Element ? start : start?.parentElement)?.closest('li');
    if (!r || !li) return false;
    const head = document.createRange();
    head.setStart(li, 0);
    head.setEnd(r.startContainer, r.startOffset);
    return !!head.toString().trim() || !!head.cloneContents().querySelector('img, mjx-container');
  };
  await app.history.transact('Paste', async () => {
    const all = text.split(/\r?\n/);
    const lines = all.filter((line) => line.trim());
    const host = caretHost();
    if (!lines.length && host && !window.getSelection()?.isCollapsed) {
      app.history.beforeTyping(host, 'Paste');
      window.getSelection()!.getRangeAt(0).deleteContents();
      app.history.afterTyping(host);
      app.history.break();
    }
    const lead = !!lines.length && !all[0].trim() && before();
    for (const [i, line] of lines.entries()) {
      if (i || lead) await app.commands.run('text.newParagraph');
      const host = caretHost();
      if (!host || !line) continue;
      app.history.beforeTyping(host, 'Paste');
      if (!typeBeforeSpace(host, line)) document.execCommand('insertText', false, line);
      app.history.afterTyping(host);
      app.history.break();
      if (hasTex(line)) await typesetTyped(app, host);
    }
  });
}

const spacedText = (r: Range): string => {
  const f = r.cloneContents();
  f.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
  f.querySelectorAll('mjx-container, img').forEach((m) => m.replaceWith('x'));
  return f.textContent ?? '';
};

export function spaced(host: Element, text: string): string {
  const r = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0) : null;
  const at = r?.startContainer;
  if (!r || !/^\S+ $/.test(text) || (at instanceof Element ? at : at?.parentElement)?.closest('pre, code')) return text;
  const head = document.createRange();
  head.setStart(host, 0);
  head.setEnd(r.startContainer, r.startOffset);
  const tail = document.createRange();
  tail.setStart(r.endContainer, r.endOffset);
  tail.setEnd(host, host.childNodes.length);
  const before = spacedText(head).slice(-1);
  const next = spacedText(tail).charAt(0);
  const word = /[\p{L}\p{N}]/u;
  const close = /[.,;:!?)\]}’”»]/;
  if (word.test(before) && word.test(next)) return text;
  return (word.test(before) || close.test(before) ? ' ' : '') + (!next || /\s/.test(next) || close.test(next) ? text.slice(0, -1) : text);
}

function typeBeforeSpace(host: Element, text: string): boolean {
  const sel = window.getSelection();
  const node = sel?.focusNode;
  if (!sel?.isCollapsed || !(node instanceof Text) || !/^ \S/.test(node.data.slice(sel.focusOffset))) return false;
  const before = document.createRange();
  before.setStart(node.parentElement?.closest('li, p') ?? host, 0);
  before.setEnd(node, sel.focusOffset);
  if (before.toString().trim() || before.cloneContents().querySelector('img, mjx-container, br')) return false;
  const at = sel.focusOffset;
  insertAt(host, node, at, text);
  return true;
}

function insertAt(host: Element, node: Node, at: number, text: string): void {
  let target = node;
  if (!(target instanceof Text)) {
    target = document.createTextNode('');
    node.insertBefore(target, node.childNodes[at] ?? null);
    at = 0;
  }
  (target as Text).insertData(at, text);
  window.getSelection()!.collapse(target, at + text.length);
  host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
}

const BLANK = /^[\t\n\f\r ]*$/;
const isBlank = (node: Node | null): node is Text => node instanceof Text && BLANK.test(node.data);

const hasMath = (node: Node): boolean => isMath(node) || (node instanceof Element && !!node.querySelector('mjx-container'));
const inLine = (node: Node): boolean => node instanceof Text || (node instanceof Element && (node.matches('img, mjx-container') || getComputedStyle(node).display.startsWith('inline')));

const BLOCKS = 'p, h1, h2, h3, h4, h5, h6';
const SHOWN = 'img, mjx-container, svg, video, audio, canvas, iframe, object, embed, table, hr, input, button, select, textarea';

const TEXTS = `li, pre, ${BLOCKS}`;
const isBreak = (node: Node | null): boolean => node instanceof HTMLBRElement;
const topIn = (block: Element, node: Node): ChildNode => (node.parentNode === block ? (node as ChildNode) : topIn(block, node.parentNode!));

function kept(node: ChildNode | null, side: 'previousSibling' | 'nextSibling' = 'previousSibling'): ChildNode | null {
  let last = node;
  while (isBlank(last) || last instanceof Comment) last = last[side];
  return last;
}

function lastBlock(node: ChildNode): Element | null {
  if (!(node instanceof Element)) return null;
  const last = kept(node.lastChild);
  if (last && node.matches('ul, ol')) return lastBlock(last);
  if (!node.matches('li')) return node.matches(TEXTS) ? node : null;
  return last instanceof Element && last.matches(`ul, ol, ${BLOCKS}`) ? lastBlock(last) : node;
}

function blockOf(host: Element, node: Node): Element {
  const pre = (node instanceof Element ? node : node.parentElement)!.closest('pre');
  if (pre && host.contains(pre)) return pre;
  return node !== host && inLine(node) ? blockOf(host, node.parentNode!) : (node as Element);
}

function endOfLine(last: ChildNode): [Node, number] {
  let end: Node = last;
  while (end.lastChild && !isMath(end)) end = end.lastChild;
  if (!(end instanceof Text)) return [end.parentNode!, indexOf(end) + 1];
  return [end, end.length - (end.parentElement!.closest('pre') && end.data.endsWith('\n') ? 1 : 0)];
}

function beside(host: Element, node: Node, side: 'previousSibling' | 'nextSibling'): ChildNode | null {
  for (let at = node; at !== host && !(at instanceof Element && at.matches('td, th')); at = at.parentNode!) {
    const near = kept(at[side], side);
    if (near) return near;
  }
  return null;
}

function joinLines(host: Element, type: string): boolean {
  const way = /^delete\w+(Back|For)ward$/.exec(type)?.[1];
  const sel = window.getSelection();
  const node = sel?.focusNode;
  if (!way || !sel?.isCollapsed || !node || host.closest('pre')) return false;
  const back = way === 'Back';
  const blockOf = (n: Node): Node => (n !== host && inLine(n) ? blockOf(n.parentNode!) : n);
  const block = blockOf(node);
  const between = sel.getRangeAt(0).cloneRange();
  const breaks = [...host.querySelectorAll('br')].filter((b) => blockOf(b) === block && between.comparePoint(b, 0) === (back ? -1 : 1));
  const br = back ? breaks.at(-1) : breaks[0];
  if (!br || br.closest('pre')) return false;
  if (back) between.setStartAfter(br);
  else between.setEndBefore(br);
  if (!BLANK.test(between.toString()) || between.cloneContents().querySelector(SHOWN)) return false;
  const beside = (side: 'previousSibling' | 'nextSibling'): Node | null => {
    let at: Node = br;
    do {
      while (!at[side]) {
        if (at.parentNode === block) return null;
        at = at.parentNode!;
      }
      at = at[side]!;
    } while (isBlank(at) || at instanceof Comment);
    return at;
  };
  const last = beside('previousSibling');
  const next = beside('nextSibling');
  if (!next || !inLine(next) || ![last, next].some((n) => n instanceof Element && (n.matches(SHOWN) || n.querySelector(SHOWN)))) return false;
  while (isBlank(br.nextSibling)) br.nextSibling.remove();
  while (isBlank(br.previousSibling) && br.previousSibling.data.includes('\n')) br.previousSibling.remove();
  if (next instanceof Text) next.data = next.data.replace(/^[\t\n\f\r ]+/, '');
  let end: Node | null = last && inLine(last) && !(last instanceof HTMLBRElement) ? last : null;
  while (end?.lastChild && !isMath(end)) end = end.lastChild;
  if (end instanceof Text) {
    end.data = end.data.replace(/[\t\f\r ]*\n[\t\n\f\r ]*$/, '');
    sel.collapse(end, end.length);
  } else sel.collapse(br.parentNode, [...br.parentNode!.childNodes].indexOf(br));
  br.remove();
  host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: type }));
  return true;
}

function besideFormula(): [Node, number] | null {
  const sel = window.getSelection();
  const node = sel?.focusNode;
  if (!sel?.isCollapsed || !node) return null;
  const at = sel.focusOffset;
  const before = kept(node instanceof Text ? node : node.childNodes[at - 1] ?? null);
  let after: ChildNode | null = node instanceof Text ? node : node.childNodes[at] ?? null;
  while (isBlank(after)) after = after.nextSibling;
  const held = (isMath(before) && after instanceof Element && (isMath(after) || !inLine(after))) || (before instanceof Element && !inLine(before) && isMath(after)) || (before instanceof HTMLBRElement && isMath(after) && (!(node instanceof Text) || at === node.length));
  return held ? [node, at] : null;
}

function typeBesideFormula(host: Element, text: string): boolean {
  const place = besideFormula();
  if (place) insertAt(host, ...place, text);
  return !!place;
}

function lineBehind(host: Element, { startContainer: at, startOffset }: Range): ChildNode | null {
  const inside = at instanceof Text ? null : kept(at.childNodes[startOffset] ?? null, 'nextSibling');
  let next = inside ?? beside(host, at instanceof Text || !at.lastChild ? at : at.lastChild, 'nextSibling');
  const block = blockOf(host, at);
  if (next && isBreak(next) && blockOf(host, next) === block) next = beside(host, next, 'nextSibling');
  if (!next || (inLine(next) && next.parentNode === block)) return null;
  while (next instanceof Element && next.matches(`ul, ol, div, blockquote, li:has(> pre:first-child, > :is(${BLOCKS}):first-child)`)) next = kept(next.firstChild, 'nextSibling');
  return next;
}

function endBefore(host: Element, second: Element): [Node, number] | null {
  const near = beside(host, second, 'previousSibling');
  const block = near && !inLine(near) ? lastBlock(near) : null;
  if (!near || (!block && !inLine(near))) return null;
  const last = block ? kept(block.lastChild) : near;
  if (!last) return [block!, 0];
  if (last instanceof Element && last.matches('pre')) return [block!, indexOf(last) + 1];
  if (!inLine(last)) return null;
  const line = isBreak(last) ? kept(last.previousSibling) : last;
  return line && inLine(line) && !isBreak(line) ? endOfLine(line) : [last.parentNode!, indexOf(last)];
}

function lineAt(node: ChildNode): ChildNode[] {
  let first = node;
  while (first.previousSibling && inLine(first.previousSibling) && !isBreak(first.previousSibling)) first = first.previousSibling;
  const line = [first];
  for (let next = first.nextSibling; next && inLine(next) && !isBreak(line.at(-1)!); next = next.nextSibling) line.push(next);
  return line;
}

const isEmpty = (n: Node): boolean => !n.textContent && !(n instanceof Element && (n.matches(`br, ${SHOWN}`) || n.querySelector(`br, ${SHOWN}`)));

function cut(range: Range, block: Element): [Node, number] {
  let { startContainer: at, startOffset: k } = range;
  range.deleteContents();
  while (at !== block && (at instanceof Element || at.parentNode !== block) && isEmpty(at)) {
    const parent: Node = at.parentNode!;
    k = indexOf(at);
    (at as ChildNode).remove();
    at = parent;
  }
  return [at, k];
}

function leaveLists(item: Element, rest: ChildNode[]): void {
  const list = item.parentElement!;
  if (!list.matches('ul, ol') || !rest.every((n) => isBlank(n) || (n instanceof Element && n.matches('ul, ol')))) return;
  const lists = rest.filter((n) => n instanceof Element);
  if (lists.every((n) => mergesInto(n, list))) item.replaceWith(...lists.flatMap((n) => [...n.childNodes]));
  else {
    list.before(...lists);
    item.remove();
    if (!list.childElementCount) list.remove();
  }
}

const changed = (host: Element, type: string): boolean => host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: type })) || true;

function merge(host: Element, sel: Selection, range: Range, second: Element, own: boolean, way: string | null, type: string, text: string | null): boolean {
  if (second === host || second.contains(range.startContainer) !== (way === 'Back')) return false;
  if (way === 'Back') {
    const lead = range.cloneRange();
    lead.setStart(second, 0);
    if (!BLANK.test(lead.toString()) || lead.cloneContents().querySelector(`br, ${SHOWN}`)) return false;
    const near = kept(second.previousSibling);
    if (near && isBreak(near) && !(kept(near.previousSibling) && inLine(kept(near.previousSibling)!) && !isBreak(kept(near.previousSibling)!))) {
      near.remove();
      return changed(host, type);
    }
    const end = endBefore(host, second);
    if (!end) return false;
    range.setStart(...end);
  }
  const code = blockOf(host, range.startContainer);
  const left = way === 'For' && code.matches('li > pre') && !code.parentElement!.contains(second);
  if (left) {
    const rest = range.cloneRange();
    rest.setEnd(code, code.childNodes.length);
    if (!/^\n?$/.test(rest.toString())) return false;
    range.setStartAfter(code);
  }
  const place = [sel.focusNode!, sel.focusOffset] as const;
  const first = blockOf(host, range.startContainer);
  const loose = !first.matches(TEXTS);
  const ends = (n: ChildNode | null) => !n || !inLine(n);
  const last = range.startContainer === first ? kept(first.childNodes[range.startOffset - 1] ?? null) : null;
  if (last && isBreak(last) && ends(kept(first.childNodes[range.startOffset] ?? null, 'nextSibling'))) range.setStartBefore(last);
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const top = startContainer === first ? null : topIn(first, startContainer);
  const before = kept(top ?? first.childNodes[startOffset - 1] ?? null);
  const end = kept(top ? top.nextSibling : first.childNodes[startOffset] ?? null, 'nextSibling');
  const open = isBreak(end) && ends(kept(end!.nextSibling, 'nextSibling'));
  if (first === second || second.contains(first) || first.closest('td, th') !== second.closest('td, th')) return false;
  if (loose && (!before || !inLine(before) || isBreak(before))) return false;
  if (first.matches('pre') && (first.firstElementChild || second.querySelector('br'))) return false;
  const passed = range.cloneContents();
  const blank = !range.toString().trim() && !passed.querySelector(SHOWN);
  if (way && (!blank || !(first.matches('pre') ? /^\n?$/ : BLANK).test(range.toString()) || passed.querySelectorAll('br').length > 1)) return false;
  const listing = second.matches('pre');
  if (listing && (hasMath(second) || (second.querySelector('br') && second.textContent))) return false;
  const lead = document.createRange();
  lead.setStart(first, 0);
  lead.setEnd(startContainer, startOffset);
  const starts = !loose && !lead.toString().trim() && !lead.cloneContents().querySelector(SHOWN);
  lead.setStart(second, 0);
  lead.setEnd(endContainer, endOffset);
  const whole = BLANK.test(lead.toString()) && !lead.cloneContents().querySelector(`br, ${SHOWN}`);
  const [at, k] = cut(range, first);
  const clear = (el: Element) => {
    let gone = el;
    while (gone.parentElement !== host && !gone.parentElement!.contains(el === first ? second : first) && [...gone.parentElement!.childNodes].every((n) => n === gone || isBlank(n))) gone = gone.parentElement!;
    gone.remove();
  };
  if (starts && whole && /^H/.test(second.tagName) && !first.contains(second)) {
    clear(first);
    sel.collapse(second, 0);
  } else {
    const [line, ...lines] = listing ? second.textContent!.split('\n') : [''];
    const more = !!lines.join('\n');
    for (let gap = line.length + 1; more && gap; ) {
      const t = document.createTreeWalker(second, NodeFilter.SHOW_TEXT).nextNode() as Text;
      const n = Math.min(gap, t.length);
      t.deleteData(0, n);
      let gone: ChildNode = t;
      while (gone.parentElement !== second && gone.parentElement!.childNodes.length === 1) gone = gone.parentElement!;
      if (!t.data) gone.remove();
      gap -= n;
    }
    if (whole && !listing && second.firstChild instanceof Text) second.firstChild.data = second.firstChild.data.replace(/^[\t\n\f\r ]+/, '');
    const inner = listing ? [] : [...second.childNodes];
    const nested = second.matches('li') ? inner.findIndex((n) => n instanceof Element && n.matches(BLOCK)) : -1;
    const rest = nested < 0 ? [] : inner.splice(nested);
    const moved = listing ? [document.createTextNode(line)].filter((t) => t.data) : inner.filter((n) => (n instanceof Text ? n.data : n instanceof HTMLBRElement || n.textContent || (n as Element).matches(SHOWN) || (n as Element).querySelector(SHOWN)));
    if (isBreak(moved.at(-1) ?? null) && (moved.length === 1 || ((loose || !own) && !isBreak(moved.at(-2)!)))) moved.pop();
    if (at instanceof Text && !first.matches('pre')) at.data = at.data.replace(/[\t\f\r ]*\n[\t\n\f\r ]*$/, '');
    const next = at === first ? first.childNodes[k] ?? null : topIn(first, at).nextSibling;
    for (const n of moved) first.insertBefore(n, next);
    if (!moved.length && (starts || open) && ends(kept(next, 'nextSibling'))) first.insertBefore(open ? end! : document.createElement('br'), next);
    const behind = second.nextSibling;
    if (loose && !more && second.parentNode === first && behind && !isBlank(behind) && inLine(behind)) first.insertBefore(document.createElement('br'), behind);
    const item = first.closest('li');
    if (item && !item.contains(second)) item.append(...rest.splice(0));
    if (rest.length) leaveLists(second, rest);
    else if (!more) clear(second);
    if (left && !moved.length) sel.collapse(...place);
    else sel.collapse(at, at instanceof Text ? at.length : k);
  }
  if (type === 'insertText') insertAt(host, sel.focusNode!, sel.focusOffset, text!);
  else changed(host, type);
  return true;
}

function removes(type: string, text: string | null): boolean {
  const sel = window.getSelection();
  return !!sel?.rangeCount && (sel.isCollapsed ? /^delete\w+(Back|For)ward$/.test(type) : /^delete(Content|ByCut)/.test(type) || (type === 'insertText' && !!text));
}

function joinBlocks(host: Element, type: string, text: string | null): boolean {
  const sel = window.getSelection()!;
  const way = /^delete\w+(Back|For)ward$/.exec(type)?.[1];
  const one = sel.isCollapsed;
  const range = sel.getRangeAt(0).cloneRange();
  if (!host.contains(range.commonAncestorContainer)) return false;
  const hold = (n: Node, k: number): (() => [Node, number]) => {
    const child = n.childNodes[k];
    return child ? () => [child.parentNode!, indexOf(child)] : () => [n, n instanceof Text ? k : n.childNodes.length];
  };
  const [from, to] = [hold(range.startContainer, range.startOffset), hold(range.endContainer, range.endOffset)];
  const next = one && way === 'For' ? lineBehind(host, range) : range.endContainer.childNodes[range.endOffset] ?? range.endContainer;
  if (!next) return false;
  const block = blockOf(host, next);
  const own = block.matches(TEXTS) && !(block.matches('li') && next !== block && [...block.children].some((c) => !inLine(c) && c.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING));
  if (!own && (next === block || !inLine(next) || isBlank(next))) return false;
  const second = own ? block : document.createElement('p');
  if (!own) {
    const line = lineAt(topIn(block, next));
    line[0].before(second);
    second.append(...line);
  }
  range.setStart(...from());
  if (one && way === 'For') range.setEnd(second, 0);
  else range.setEnd(...to());
  if (merge(host, sel, range, second, own, one ? way! : null, type, text)) return true;
  if (own) return false;
  second.replaceWith(...second.childNodes);
  sel.setBaseAndExtent(...from(), ...to());
  return false;
}

function nextMath(forward: boolean): Element | null {
  const s = getSelection();
  if (!s?.isCollapsed) return null;
  const { focusNode: n, focusOffset: o } = s;
  let next: Node | null | undefined;
  if (n instanceof Text) next = (forward ? o === n.length : o === 0) ? (forward ? n.nextSibling : n.previousSibling) : null;
  else next = n?.childNodes[forward ? o : o - 1];
  while (next instanceof Text && !next.data) next = forward ? next.nextSibling : next.previousSibling;
  return isMath(next) ? next : null;
}
function clearLine(host: Element, type: string, text: string | null): boolean {
  const sel = window.getSelection()!;
  const range = sel.getRangeAt(0).cloneRange();
  const math = sel.isCollapsed ? nextMath(type.endsWith('Forward')) : null;
  if (math) range.selectNode(math);
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const block = blockOf(host, startContainer);
  const first = startContainer === block ? block.childNodes[startOffset] : topIn(block, startContainer);
  const last = endContainer === block ? block.childNodes[endOffset - 1] : block.contains(endContainer) ? topIn(block, endContainer) : null;
  const passed = range.cloneContents();
  if (range.collapsed || !first || !last || !inLine(first) || !inLine(last) || passed.querySelector(BLOCK)) return false;
  if (!passed.querySelector('mjx-container') && !isMath(kept(last.nextSibling, 'nextSibling'))) return false;
  if (!passed.querySelector('br')) {
    const [head, tail] = [range.cloneRange(), range.cloneRange()];
    head.collapse(true);
    head.setStartBefore(lineAt(first)[0]);
    tail.collapse();
    tail.setEndAfter(lineAt(last).at(-1)!);
    if (block === host || !block.matches(TEXTS) || [head, tail].some((r) => r.toString().trim() || r.cloneContents().querySelector(SHOWN))) return false;
  }
  const [at, k] = cut(range, block);
  if (last !== first && isEmpty(last)) last.remove();
  const [before, after] = at === block ? [kept(block.childNodes[k - 1] ?? null), kept(block.childNodes[k] ?? null, 'nextSibling')] : [at, null];
  const empty = ![before, after].some((n) => n && (n === at || inLine(n as ChildNode)) && !isBreak(n));
  if (type === 'insertText' && text) insertAt(host, at, k, text);
  else {
    if (empty && !isBreak(after)) block.insertBefore(document.createElement('br'), block.childNodes[k] ?? null);
    sel.collapse(at, k);
    changed(host, type);
  }
  return true;
}

function toEdge(host: Element, forward: boolean, extend: boolean): boolean {
  const sel = window.getSelection();
  const node = sel?.focusNode;
  if (!node || !host.contains(node)) return false;
  const block = blockOf(host, node);
  let at = node === block ? block.childNodes[sel.focusOffset] ?? null : topIn(block, node);
  const before = at ? at.previousSibling : block.lastChild;
  if ((!at || !inLine(at) || isBreak(at)) && before && inLine(before) && !isBreak(before)) at = before;
  if (!at || !inLine(at)) return false;
  const line = lineAt(at).filter((n) => !isBreak(n));
  const last = line.length ? kept(forward ? line.at(-1)! : line[0], forward ? 'previousSibling' : 'nextSibling') : null;
  if (!last || !line.includes(last) || !hasMath(last)) return false;
  const all = document.createRange();
  all.setStartBefore(line[0]);
  all.setEndAfter(line.at(-1)!);
  sel.modify(extend ? 'extend' : 'move', forward ? 'forward' : 'backward', 'lineboundary');
  if (all.comparePoint(sel.focusNode!, sel.focusOffset) === 0 && line.some((n) => n !== last && !isBlank(n))) return true;
  const edge: [Node, number] = [last.parentNode!, indexOf(last) + (forward ? 1 : 0)];
  if (extend) sel.extend(...edge);
  else sel.collapse(...edge);
  return true;
}

function insertCode(host: Element, pre: Element, text: string): void {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  const rest = document.createRange();
  rest.setStartAfter(node);
  rest.setEnd(pre, pre.childNodes.length);
  if (!rest.toString()) node.data += '\n';
  const caret = document.createRange();
  caret.setStart(node, text.length);
  sel.removeAllRanges();
  sel.addRange(caret);
  host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
}

export function install(app: App): void {
  injectStyle('typing', CSS);
  const history = app.history;
  let hosts: Element[] = [];
  let deletion: { host: Element; type: string; breaks: Element[]; html: string } | null = null;
  const settleDeletion = () => {
    if (deletion && deletion.host.innerHTML !== deletion.html) deletion.host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: deletion.type }));
    deletion = null;
  };

  function markMath(formulas: readonly Element[]): void {
    keepTexOfCopies(formulas);
    for (const c of formulas) {
      c.setAttribute('contenteditable', 'false');
      if (!app.hostOf(c)) continue;
      c.setAttribute('tabindex', '0');
      c.setAttribute('role', 'button');
      c.setAttribute('aria-label', 'Formula. Press Enter to open its TeX');
    }
  }

  function attach(): void {
    const paired = app.pairing ? app.pairing.texts.map((b) => b.live) : [];
    const next = app.readOnly ? [] : paired;
    for (const h of hosts) if (!next.includes(h)) h.removeAttribute('contenteditable');
    for (const h of next) if (h.getAttribute('contenteditable') !== 'true') h.setAttribute('contenteditable', 'true');
    hosts = next;
    for (const h of next) if (h.matches('aside.notes')) h.setAttribute('aria-label', 'Speaker notes');
    app.move.mark(app.pairing);
    markMath([...app.slides().querySelectorAll('mjx-container')]);
    document.documentElement.classList.toggle('beeson-editing', paired.length > 0);
    app.notes.ensure();
  }

  async function restoreHost(host: Element, content: string, place: number | null = null): Promise<void> {
    app.showSlide(host);
    if (host.matches('aside.notes') && !app.notes.shown()) app.notes.toggle();
    const before = host.textContent ?? '';
    const settle = app.places.keep([host]);
    await setContentWithTex(host, content);
    settle();
    (window as { Beeson?: { refreshChrome?(): void } }).Beeson?.refreshChrome?.();
    history.track(host);
    app.markDirty();
    const framed = app.selection.kind === 'elements' && app.selection.items.includes(host);
    const point = place === null ? null : pointOf(host, place);
    if (!framed && point) {
      (host as HTMLElement).focus({ preventScroll: true });
      window.getSelection()?.collapse(...point);
    } else if (!framed) placeCaret(host, changeEnd(before, host.textContent ?? ''));
    app.invalidate('content');
  }

  function onBeforeInput(ev: InputEvent): void {
    if (ev.defaultPrevented) return;
    const host = app.hostOf(ev.target);
    if (!host) return;
    const type = ev.inputType;
    settleDeletion();
    if (type.startsWith('delete')) {
      const mine = (deletion = { host, type, breaks: [...host.querySelectorAll('br')], html: host.innerHTML });
      setTimeout(() => {
        if (deletion === mine) settleDeletion();
      });
    }
    if (type === 'historyUndo' || type === 'historyRedo') {
      ev.preventDefault();
      void app.commands.run(type === 'historyUndo' ? 'edit.undo' : 'edit.redo').catch((e) => app.fail(e));
      return;
    }
    if (type === 'formatBold' || type === 'formatItalic') {
      ev.preventDefault();
      history.break();
      history.beforeTyping(host);
      toggleFormat(host, type === 'formatBold' ? 'strong' : 'em');
      history.afterTyping(host);
      history.break();
      app.markDirty();
      app.invalidate('content');
      return;
    }
    if (type === 'insertFromPaste' && pastesItems(app, host, ev.dataTransfer?.getData('text/plain') ?? '')) {
      ev.preventDefault();
      void pasteItems(app, ev.dataTransfer?.getData('text/plain') ?? '').catch((e) => app.fail(e));
      return;
    }
    if ((type === 'insertParagraph' || type === 'insertLineBreak') && isLabel(host)) {
      ev.preventDefault();
      void app.commands.run('selection.leaveText').catch((e) => app.fail(e));
      return;
    }
    if (type === 'insertParagraph' || type === 'insertLineBreak') history.break();
    history.beforeTyping(host, type === 'insertFromPaste' ? 'Paste' : type === 'deleteByCut' ? 'Cut' : 'typing');
    if ((ev.cancelable && (joinLines(host, type) || (removes(type, ev.data) && (joinBlocks(host, type, ev.data) || clearLine(host, type, ev.data))))) || (type === 'insertText' && ev.data && !host.closest('pre') && (typeBeforeSpace(host, ev.data) || typeBesideFormula(host, ev.data)))) ev.preventDefault();
    else if (type === 'insertParagraph' || type === 'insertLineBreak') {
      ev.preventDefault();
      insertPlain(host, '\n');
    } else if (type === 'insertFromPaste') {
      ev.preventDefault();
      const text = ev.dataTransfer?.getData('text/plain') ?? '';
      insertPlain(host, spaced(host, text));
      history.afterTyping(host);
      history.break();
      if (hasTex(text) && !host.closest('pre')) void typesetTyped(app, host).catch((e) => app.fail(e));
    } else if (type === 'formatUnderline') {
      ev.preventDefault();
      void app.commands.run('text.underline');
    } else if (type === 'insertFromDrop' || type.startsWith('format') || type.startsWith('insertOrdered') || type.startsWith('insertUnordered') || type === 'insertHorizontalRule' || type === 'insertLink') {
      ev.preventDefault();
    }
  }

  function dropNewBreaks(host: Element, before: readonly Element[]): void {
    for (const br of host.querySelectorAll('br')) {
      const besideMath = isMath(br.nextSibling) || (isMath(br.previousSibling) && !br.nextSibling);
      if (besideMath && !before.includes(br)) br.remove();
    }
  }

  function smartCut(): void {
    const s = getSelection();
    const n = s?.focusNode;
    const k = s?.focusOffset ?? 0;
    if (!s?.isCollapsed || !(n instanceof Text) || k === 0 || n.parentElement?.closest('pre, code')) return;
    let next = n.data[k];
    const host = next === undefined ? app.hostOf(n.parentElement) : null;
    if (host) {
      const w = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      w.currentNode = n;
      for (let t = w.nextNode() as Text | null; t && next === undefined; t = w.nextNode() as Text | null) next = t.data[0];
    }
    if (!/[ \u00a0]/.test(n.data[k - 1]) || !/[\s.,;:!?)\]]/.test(next ?? '')) return;
    n.deleteData(k - 1, 1);
    s.collapse(n, k - 1);
  }

  const typing: Typing = { attach, placeOf, restoreHost };
  app.typing = typing;
  new MutationObserver((records) => {
    const added = records.flatMap((r) => [...r.addedNodes]).filter((node) => node instanceof Element);
    markMath(added.flatMap((node) => (node.matches('mjx-container') ? [node] : [...node.querySelectorAll('mjx-container')])));
  }).observe(app.slides(), { childList: true, subtree: true });
  window.addEventListener('keydown', settleDeletion, true);
  document.addEventListener('beforeinput', onBeforeInput);
  document.addEventListener('input', (ev) => {
    const host = app.hostOf(ev.target);
    if (!host) return;
    const type = (ev as InputEvent).inputType ?? '';
    const cut = type === 'deleteByCut';
    if (deletion && type.startsWith('delete')) dropNewBreaks(host, deletion.breaks);
    deletion = null;
    if (cut) smartCut();
    history.afterTyping(host);
    if (cut) history.break();
    app.markDirty();
    app.invalidate('content');
  });
  let composed: [Node, number] | null = null;
  document.addEventListener('compositionstart', () => {
    composed = besideFormula();
  });
  document.addEventListener('compositionend', (ev) => {
    const place = composed;
    composed = null;
    const host = app.hostOf(ev.target);
    const sel = getSelection();
    const node = sel?.focusNode;
    if (!place || !host || !ev.data || !(node instanceof Text) || node === place[0] || node === place[0].childNodes[place[1]]) return;
    const at = sel!.focusOffset - ev.data.length;
    if (at < 0 || node.data.slice(at, sel!.focusOffset) !== ev.data) return;
    node.deleteData(at, ev.data.length);
    if (!node.data) node.remove();
    insertAt(host, ...place, ev.data);
  });
  document.addEventListener('focusin', (ev) => {
    const host = app.hostOf(ev.target);
    if (host) history.track(host);
    app.invalidate('selection');
  });
  document.addEventListener('focusout', () => setTimeout(() => app.invalidate('selection'), 0));
  const besideMath = (math: Element, after: boolean) => {
    const r = document.createRange();
    if (after) r.setStartAfter(math);
    else r.setStartBefore(math);
    getSelection()?.collapse(r.startContainer, r.startOffset);
  };
  const mathAt = (node: Node | null | undefined): Element | null | undefined => (node instanceof Element ? node : node?.parentElement)?.closest('mjx-container');
  let back = false;
  document.addEventListener('keydown', (ev) => {
    back = /^(ArrowLeft|ArrowUp|Home|PageUp)$/.test(ev.key);
    const host = app.hostOf(ev.target);
    if (!host || ev.altKey || ev.ctrlKey) return;
    const edge = (ev.metaKey ? /^Arrow(Left|Right)$/ : /^(Home|End)$/).test(ev.key) && !mathAt(ev.target as Node) && !(ev.metaKey && getComputedStyle(host).direction === 'rtl');
    if (edge && toEdge(host, /^(End|ArrowRight)$/.test(ev.key), ev.shiftKey)) {
      ev.preventDefault();
      return;
    }
    if (ev.shiftKey || ev.metaKey || !/^Arrow(Left|Right)$/.test(ev.key)) return;
    const math = nextMath(ev.key === 'ArrowRight');
    if (!math || !host.contains(math)) return;
    ev.preventDefault();
    if (!showTex(app, math, ev.key === 'ArrowRight' ? 'start' : 'end')) besideMath(math, ev.key === 'ArrowRight');
  });
  document.addEventListener('selectionchange', () => {
    const s = getSelection();
    const math = s?.isCollapsed ? mathAt(s.focusNode) : null;
    const host = math && app.hostOf(math);
    if (host && document.activeElement === host) besideMath(math, !back);
  });
  document.addEventListener('click', (ev) => {
    const host = app.hostOf(ev.target);
    if (ev.defaultPrevented || !host || !getSelection()?.isCollapsed || mathAt(ev.target as Node)) return;
    const at = fromPoint(ev.clientX, ev.clientY);
    const math = mathAt(at?.[0]) ?? nextMath(true) ?? nextMath(false);
    if (!math || !host.contains(math)) return;
    const r = math.getBoundingClientRect();
    if (ev.clientY < r.top || ev.clientY > r.bottom || (ev.clientX > r.left && ev.clientX < r.right)) return;
    besideMath(math, ev.clientX >= r.right);
  });
}
