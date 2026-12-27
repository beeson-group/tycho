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
  await mathReady();
  await mj.typesetPromise([host]);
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
  node.insertData(at, text);
  sel.collapse(node, at + text.length);
  host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  return true;
}

const isBlank = (node: Node | null): node is Text => node instanceof Text && /^[\t\n\f\r ]*$/.test(node.data);

function joinParagraphs(host: Element, type: string): boolean {
  const way = /^delete\w+(Back|For)ward$/.exec(type)?.[1];
  const sel = window.getSelection();
  const node = sel?.focusNode;
  const own = (node instanceof Element ? node : node?.parentElement)?.closest('p');
  if (!way || !sel?.isCollapsed || !own || own === host || !host.contains(own)) return false;
  const step = way === 'For' ? 'nextSibling' : 'previousSibling';
  let near = own[step];
  while (isBlank(near)) near = near[step];
  const between = document.createRange();
  between.selectNodeContents(own);
  if (way === 'For') between.setStart(node!, sel.focusOffset);
  else between.setEnd(node!, sel.focusOffset);
  if (between.toString() || between.cloneContents().querySelector('img, mjx-container, br')) return false;
  if (!(near instanceof HTMLParagraphElement) || ![own, near].some((p) => p.querySelector('mjx-container'))) return false;
  const [first, second] = way === 'For' ? [own, near] : [near, own];
  let last = first.lastChild;
  while (isBlank(last)) last = last.previousSibling;
  if (last instanceof HTMLBRElement) {
    while (last.nextSibling) last.nextSibling.remove();
    last.remove();
  }
  const added = [...second.childNodes].filter((n) => !isBlank(n));
  if (added.length === 1 && added[0] instanceof HTMLBRElement) second.replaceChildren();
  let end: Node = first;
  while (end.lastChild && end.nodeName.toLowerCase() !== 'mjx-container') end = end.lastChild;
  const place = first.childNodes.length;
  first.append(...second.childNodes);
  while (first.nextSibling !== second) first.nextSibling!.remove();
  second.remove();
  if (end instanceof Text) sel.collapse(end, end.length);
  else sel.collapse(first, place);
  host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: type }));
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
  let breaks: Element[] | null = null;
  const forgetBreaks = () => {
    breaks = null;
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
    if (type.startsWith('delete')) {
      breaks = [...host.querySelectorAll('br')];
      setTimeout(forgetBreaks);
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
    if ((ev.cancelable && joinParagraphs(host, type)) || (type === 'insertText' && ev.data && !host.closest('pre') && typeBeforeSpace(host, ev.data))) ev.preventDefault();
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
  document.addEventListener('beforeinput', onBeforeInput);
  document.addEventListener('input', (ev) => {
    const host = app.hostOf(ev.target);
    if (!host) return;
    const type = (ev as InputEvent).inputType ?? '';
    const cut = type === 'deleteByCut';
    if (breaks && type.startsWith('delete')) dropNewBreaks(host, breaks);
    forgetBreaks();
    if (cut) smartCut();
    history.afterTyping(host);
    if (cut) history.break();
    app.markDirty();
    app.invalidate('content');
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
