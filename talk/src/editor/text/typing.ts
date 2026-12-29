import type { App, Typing } from '../app.ts';
import { keepTexOfCopies, mathIn, mathReady, setContentWithTex, type MathLookup } from '../math.ts';
import { hasTex } from '../typeset.ts';
import { fromPoint } from './flow.ts';
import { showTex } from './shown-tex.ts';
import { isLabel } from './labels.ts';
import { injectStyle } from '../ui/dom.ts';

const CSS = `
html.beeson-editing .reveal [contenteditable="true"] { cursor: text; outline: 1px solid transparent; outline-offset: 6px; border-radius: 2px; }
html.beeson-editing .reveal [contenteditable="true"]:hover { outline-color: color-mix(in srgb, var(--ed-muted, var(--subtle, #bbb)) 30%, transparent); }
html.beeson-editing .reveal [contenteditable="true"]:focus { outline-color: transparent; }
html.beeson-editing .reveal [contenteditable="true"] mjx-container { cursor: pointer; border-radius: 2px; }
html.beeson-editing .reveal [contenteditable="true"] mjx-container:hover, html.beeson-editing .reveal [contenteditable="true"] mjx-container:focus-visible { outline: 1px dashed var(--accent, #f80); outline-offset: 4px; }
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
    await mj.typesetPromise!([host]);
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

function kept(node: ChildNode | null): ChildNode | null {
  let last = node;
  while (isBlank(last)) last = last.previousSibling;
  return last;
}

function lastBlock(node: ChildNode): Element | null {
  if (!(node instanceof Element)) return null;
  const last = kept(node.lastChild);
  if (last && node.matches('ul, ol')) return lastBlock(last);
  if (!node.matches('li')) return node.matches(BLOCKS) ? node : null;
  return last instanceof Element && last.matches(`ul, ol, ${BLOCKS}`) ? lastBlock(last) : node;
}

function joinParagraphs(host: Element, type: string, from: Node | null = null): boolean {
  const way = /^delete\w+(Back|For)ward$/.exec(type)?.[1];
  const sel = window.getSelection();
  const node = sel?.focusNode;
  if (!way || !sel?.isCollapsed || !node) return false;
  const back = way === 'Back';
  const code = [node, from].map((n) => (n instanceof Element ? n : n?.parentElement)?.closest('pre')).find(Boolean);
  const between = document.createRange();
  between.setStart(node, sel.focusOffset);
  if (code) between.setEnd(code, code.childNodes.length);
  if (code && (back || from || !/^\n?$/.test(between.toString()))) return false;
  const second = back ? (node instanceof Element ? node : node.parentElement)?.closest(from ? `li, ${BLOCKS}` : 'p') : [...host.querySelectorAll('p')].find((p) => between.comparePoint(p, 0) > 0);
  if (!second || second === host || !host.contains(second)) return false;
  const near = kept(second.previousSibling);
  if (!near) return false;
  const loose = inLine(near);
  const first = loose ? second.parentElement! : lastBlock(near);
  if (!first || !(back ? second : first).contains(node)) return false;
  if (from && !(loose ? from === first || near.contains(from) : first.contains(from))) return false;
  if (code && !hasMath(second)) return false;
  if (from && loose && !second.matches('p')) return false;
  if (from && second.matches('li') && !first.matches('li') && [...second.children].some((child) => !inLine(child))) return false;
  if (back) between.setStart(second, 0);
  else if (loose) between.setEndBefore(second);
  else between.setEnd(first, first.childNodes.length);
  const passed = between.cloneContents();
  const breaks = passed.querySelectorAll('br').length;
  if (passed.querySelector(SHOWN) || breaks > (back ? 0 : 1) || !BLANK.test(between.toString())) return false;
  const line = near instanceof HTMLBRElement ? kept(near.previousSibling) : near;
  if (![second, loose ? near : first, ...(line && line !== near ? [line] : [])].some(hasMath)) return false;
  while (near.nextSibling !== second) near.nextSibling!.remove();
  if (from && /^H/.test(second.tagName) && !first.textContent!.trim() && !first.querySelector(SHOWN)) {
    let gone = first;
    while (gone !== near && gone.parentElement!.children.length === 1 && !gone.parentElement!.textContent!.trim()) gone = gone.parentElement!;
    gone.remove();
    host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: type }));
    return true;
  }
  if (from && !second.matches('p') && !second.textContent!.trim() && !second.querySelector(SHOWN)) {
    second.remove();
    const last = kept(first.lastChild);
    if (last instanceof HTMLBRElement) sel.collapse(first, [...first.childNodes].indexOf(last));
    else sel.collapse(first, first.childNodes.length);
    host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: type }));
    return true;
  }
  if (loose && (!line || !inLine(line) || (line !== near && line instanceof HTMLBRElement))) {
    near.remove();
    host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: type }));
    return true;
  }
  let last = loose ? near : kept(first.lastChild);
  if (last instanceof HTMLBRElement) {
    const br = last;
    last = br.previousSibling;
    while (br.nextSibling && br.nextSibling !== second) br.nextSibling.remove();
    br.remove();
  }
  const added = [...second.childNodes].filter((n) => !isBlank(n));
  if (added.length === 1 && added[0] instanceof HTMLBRElement) second.replaceChildren();
  const lead = second.firstChild;
  if (lead instanceof Text) lead.data = lead.data.replace(/^[\t\n\f\r ]+/, '');
  if (!loose) while (isBlank(first.lastChild) && first.lastChild !== last && first.lastChild.data.includes('\n')) first.lastChild.remove();
  let next = second.nextSibling;
  while (isBlank(next)) next = next.nextSibling;
  if (loose && next && inLine(next)) next.before(document.createElement('br'));
  let end: Node | null = last && inLine(last) ? last : null;
  while (end?.lastChild && !isMath(end)) end = end.lastChild;
  const place = loose ? [...first.childNodes].indexOf(second) : first.childNodes.length;
  if (!loose) first.append(second);
  second.replaceWith(...second.childNodes);
  if (end instanceof Text) {
    end.data = end.data.replace(/[\t\f\r ]*\n[\t\n\f\r ]*$/, '');
    sel.collapse(end, end.length);
  } else sel.collapse(first, place);
  host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: type }));
  return true;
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

function joinSelected(host: Element, type: string, text: string | null): boolean {
  const sel = window.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed || !(type.startsWith('delete') || (type === 'insertText' && text))) return false;
  const range = sel.getRangeAt(0);
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const before = kept(startContainer instanceof Text ? startContainer : startContainer.childNodes[startOffset - 1] ?? null);
  const breaks = before && inLine(before) && !(before instanceof HTMLBRElement) ? 'br:not(:last-child), ' : '';
  const empty = [...host.querySelectorAll(`${breaks}ul, ol, li, ${BLOCKS}`)].filter((p) => range.comparePoint(p, 0) === 0 && range.comparePoint(p, p.childNodes.length) === 0 && !p.contains(startContainer) && !p.contains(endContainer));
  const passed = range.cloneContents();
  if (range.toString().trim() || passed.querySelector(SHOWN) || passed.querySelectorAll('br').length > 1 + [...host.querySelectorAll('br')].filter((br) => empty.some((p) => p.contains(br))).length) return false;
  const places = empty.map((p) => [p, p.parentNode!, p.nextSibling] as const);
  for (const p of empty) p.remove();
  const blank = /^(\n[\t\n\f\r ]*)?$/.test(range.toString());
  sel.collapseToEnd();
  if (!blank || !joinParagraphs(host, 'deleteContentBackward', startContainer)) {
    for (const [p, parent, next] of places.reverse()) parent.insertBefore(p, next);
    sel.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
    return false;
  }
  if (type === 'insertText') insertAt(host, sel.focusNode!, sel.focusOffset, text!);
  return true;
}

function joinBlocks(host: Element, type: string, text: string | null): boolean {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !(/^delete(Content|ByCut)/.test(type) || (type === 'insertText' && text && !sel.isCollapsed))) return false;
  const range = sel.getRangeAt(0).cloneRange();
  if (!host.contains(range.commonAncestorContainer)) return false;
  const blockOf = (n: Node): Element => (n !== host && inLine(n) ? blockOf(n.parentNode!) : (n as Element));
  const one = sel.isCollapsed;
  if (one && type === 'deleteContentForward') {
    let next = [...host.querySelectorAll(`li, pre, ${BLOCKS}`)].find((el) => range.comparePoint(el, 0) > 0);
    while (next?.firstElementChild?.matches(`pre, ${BLOCKS}`) && !kept(next.firstElementChild.previousSibling)) next = next.firstElementChild;
    if (!next) return false;
    range.setEnd(next, 0);
  } else if (one) {
    const at = range.startContainer;
    const pre = type === 'deleteContentBackward' ? (at instanceof Element ? at : at.parentElement)!.closest('pre') : null;
    let near = pre && pre !== host && host.contains(pre) ? kept(pre.previousSibling) : null;
    if (near instanceof HTMLBRElement) near = kept(near.previousSibling);
    const block = near && !inLine(near) ? lastBlock(near) : null;
    if (!near || near instanceof HTMLBRElement || (!block && !inLine(near))) return false;
    if (block) range.setStart(block, block.childNodes.length);
    else range.setStartAfter(near);
  }
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const [first, second] = [startContainer, endContainer].map((n) => {
    const pre = (n instanceof Element ? n : n.parentElement)!.closest('pre');
    return pre && host.contains(pre) ? pre : blockOf(n);
  });
  const loose = !first.matches(`li, pre, ${BLOCKS}`);
  const topOf = (n: Node): Node => (n === first || n.parentNode === first ? n : topOf(n.parentNode!));
  const before = kept(startContainer === first ? first.childNodes[startOffset - 1] ?? null : (topOf(startContainer) as ChildNode));
  if (first === second || second === host || second.contains(first) || !second.matches(`li, pre, ${BLOCKS}`) || first.closest('td, th') !== second.closest('td, th')) return false;
  if (loose && (!before || !inLine(before) || before instanceof HTMLBRElement)) return false;
  if (![first, second].some(hasMath) || (!second.matches('pre') && [...second.children].some((el) => !inLine(el))) || (first.matches('pre') && (first.firstElementChild || second.querySelector('br')))) return false;
  const passed = range.cloneContents();
  const blank = !range.toString().trim() && !passed.querySelector(SHOWN);
  if (loose && blank && /^H/.test(second.tagName)) return false;
  if (one && (!blank || !(first.matches('pre') ? /^\n?$/ : BLANK).test(range.toString()) || passed.querySelectorAll('br').length > 1)) return false;
  const code = second.matches('pre');
  if (code && (hasMath(second) || (second.querySelector('br') && second.textContent))) return false;
  const lead = document.createRange();
  lead.setStart(first, 0);
  lead.setEnd(startContainer, startOffset);
  const starts = !loose && !lead.toString().trim() && !lead.cloneContents().querySelector(SHOWN);
  lead.setStart(second, 0);
  lead.setEnd(endContainer, endOffset);
  const whole = BLANK.test(lead.toString()) && !lead.cloneContents().querySelector(`br, ${SHOWN}`);
  if (starts && whole && !blank) return false;
  range.deleteContents();
  let [at, place]: [Node, number] = [startContainer, startOffset];
  while (at !== first && (at instanceof Element || at.parentNode !== first) && !at.textContent && !(at instanceof Element && at.querySelector(`br, ${SHOWN}`))) {
    const parent: Node = at.parentNode!;
    place = [...parent.childNodes].indexOf(at as ChildNode);
    (at as ChildNode).remove();
    at = parent;
  }
  const clear = (el: Element) => {
    let gone = el;
    while (gone.parentElement !== host && !gone.parentElement!.contains(el === first ? second : first) && [...gone.parentElement!.childNodes].every((n) => n === gone || isBlank(n))) gone = gone.parentElement!;
    gone.remove();
  };
  if (starts && whole && /^H/.test(second.tagName)) {
    clear(first);
    sel.collapse(second, 0);
  } else {
    const [line, ...lines] = code ? second.textContent!.split('\n') : [''];
    const more = !!lines.join('\n');
    for (let k = line.length + 1; more && k; ) {
      const t = document.createTreeWalker(second, NodeFilter.SHOW_TEXT).nextNode() as Text;
      const n = Math.min(k, t.length);
      t.deleteData(0, n);
      let gone: ChildNode = t;
      while (gone.parentElement !== second && gone.parentElement!.childNodes.length === 1) gone = gone.parentElement!;
      if (!t.data) gone.remove();
      k -= n;
    }
    if (whole && !code && second.firstChild instanceof Text) second.firstChild.data = second.firstChild.data.replace(/^[\t\n\f\r ]+/, '');
    const moved = code ? [document.createTextNode(line)].filter((t) => t.data) : [...second.childNodes].filter((n) => (n instanceof Text ? n.data : n instanceof HTMLBRElement || n.textContent || (n as Element).matches(SHOWN) || (n as Element).querySelector(SHOWN)));
    if ((moved.at(-1) as Node) instanceof HTMLBRElement && !((moved.at(-2) as Node) instanceof HTMLBRElement) && (moved.length > 1 || !starts)) moved.pop();
    if (at instanceof Text && !first.matches('pre')) at.data = at.data.replace(/[\t\f\r ]*\n[\t\n\f\r ]*$/, '');
    const next = at === first ? first.childNodes[place] ?? null : topOf(at).nextSibling;
    for (const n of moved) first.insertBefore(n, next);
    if (starts && !moved.length) first.insertBefore(document.createElement('br'), next);
    const rest = second.nextSibling;
    if (loose && !more && second.parentNode === first && rest && !isBlank(rest) && inLine(rest)) first.insertBefore(document.createElement('br'), rest);
    if (!more) clear(second);
    if (at instanceof Text) sel.collapse(at, at.length);
    else sel.collapse(at, place);
  }
  if (type === 'insertText') insertAt(host, sel.focusNode!, sel.focusOffset, text!);
  else host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: type }));
  return true;
}

function joinLoose(host: Element, type: string, text: string | null): boolean {
  const sel = window.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return false;
  const { startContainer, startOffset, endContainer, endOffset } = sel.getRangeAt(0);
  let end: Node = endContainer;
  while (end !== host && inLine(end) && end.parentNode !== host && inLine(end.parentNode!)) end = end.parentNode!;
  const parent = end.parentElement!;
  let first = end as ChildNode;
  if (end === host || !inLine(end) || isBlank(end) || !hasMath(parent) || parent.closest(`li, pre, td, th, ${BLOCKS}`)) return false;
  while (first.previousSibling && inLine(first.previousSibling) && !(first.previousSibling instanceof HTMLBRElement)) first = first.previousSibling;
  if (!(kept(first.previousSibling) instanceof Element) || kept(first.previousSibling) instanceof HTMLBRElement) return false;
  const lead = sel.getRangeAt(0).cloneRange();
  if (lead.comparePoint(first, 0) !== 0 || first.contains(startContainer)) return false;
  const line = document.createElement('p');
  first.before(line);
  for (let next: ChildNode | null = first; next && inLine(next); next = line.nextSibling) {
    line.append(next);
    if (next instanceof HTMLBRElement) break;
  }
  sel.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
  if (joinBlocks(host, type, text)) return true;
  line.replaceWith(...line.childNodes);
  sel.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
  return false;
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
    await setContentWithTex(host, content);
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
    if ((ev.cancelable && (joinSelected(host, type, ev.data) || joinParagraphs(host, type) || joinLines(host, type) || joinLoose(host, type, ev.data) || joinBlocks(host, type, ev.data))) || (type === 'insertText' && ev.data && !host.closest('pre') && (typeBeforeSpace(host, ev.data) || typeBesideFormula(host, ev.data)))) ev.preventDefault();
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
  const nextMath = (forward: boolean): Element | null => {
    const s = getSelection();
    if (!s?.isCollapsed) return null;
    const { focusNode: n, focusOffset: o } = s;
    let next: Node | null | undefined;
    if (n instanceof Text) next = (forward ? o === n.length : o === 0) ? (forward ? n.nextSibling : n.previousSibling) : null;
    else next = n?.childNodes[forward ? o : o - 1];
    while (next instanceof Text && !next.data) next = forward ? next.nextSibling : next.previousSibling;
    return isMath(next) ? next : null;
  };
  const onlyMath = (key: KeyboardEvent): Element | null => {
    const math = nextMath(true);
    const block = math?.parentElement;
    if (!block || [...block.childNodes].some((n) => n !== math && !(n instanceof Text && !n.data))) return null;
    const { display, direction } = getComputedStyle(block);
    return display === 'inline' || (key.metaKey && direction === 'rtl') ? null : math;
  };
  let back = false;
  document.addEventListener('keydown', (ev) => {
    back = /^(ArrowLeft|ArrowUp|Home|PageUp)$/.test(ev.key);
    const host = app.hostOf(ev.target);
    if (!host || ev.shiftKey || ev.altKey || ev.ctrlKey) return;
    const last = (ev.metaKey ? ev.key === 'ArrowRight' : ev.key === 'End') && !mathAt(ev.target as Node) ? onlyMath(ev) : null;
    if (last) {
      ev.preventDefault();
      besideMath(last, true);
      return;
    }
    if (ev.metaKey || !/^Arrow(Left|Right)$/.test(ev.key)) return;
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
