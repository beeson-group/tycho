import type { Entry } from '../history.ts';
import { contentWithTex, setContentWithTex, type MathLookup } from '../math.ts';
import { childSpace, detached, keepSpaces, leadsBack, renderDeck, renderUnit, unitOf, type Pairing } from '../render.ts';
import { media } from '../media/store.ts';
import type { Source, SrcEl } from '../source.ts';
import { carriedSince, mergeEdit, renderTag, stateOf, translateIn, translateText, type TagEdit, type TagState, type Translate } from '../tags.ts';
import { tokenize } from '../tokens.ts';
import { movedEdit, moveLive, type Moved } from '../moved.ts';
import { fragmentRoot, mergePairing, pairFragment, parseFragment } from './fragments.ts';
import { elementText, layoutText, textStyle, type ElementKind, type ElementOptions, type NewLayout } from './templates.ts';

export type DocHost = {
  source(): Source | null;
  pairing(): Pairing | null;
  readonly tags: Map<Element, TagEdit>;
  math(): MathLookup;
  record(entry: Entry): void;
  changed(): void;
  restore?(host: Element, content: string): Promise<void>;
  twin?(el: Element): Element | null;
  keep?(edited: readonly Element[]): () => void;
};

const OWN_ATTRS = ['src', 'srcset', 'poster', 'alt'];
const OWN_CLASSES = ['for-dark', 'for-light', 'white-figure', 'invert'];

function sharedEdit(e: TagEdit): TagEdit | null {
  const out: TagEdit = { ...e };
  delete out.order;
  if (out.attrs) out.attrs = Object.fromEntries(Object.entries(out.attrs).filter(([k]) => !OWN_ATTRS.includes(k)));
  if (out.classes) out.classes = Object.fromEntries(Object.entries(out.classes).filter(([k]) => !OWN_CLASSES.includes(k)));
  for (const key of ['classes', 'attrs', 'style'] as const) if (out[key] && !Object.keys(out[key]!).length) delete out[key];
  return Object.keys(out).length ? out : null;
}

export type Detached = { node: Element; parent: Element; prev: Node | null; next: Node | null; text: string };

function moveDetached(rec: Detached | null, by: Moved): void {
  if (!rec || rec.node.isConnected) return;
  rec.text = by.text(rec.text);
  moveLive([rec.node, ...rec.node.querySelectorAll('*')], by);
}

type Page = { Beeson?: { mount?(root: Element): void; refreshChrome?(): void }; Reveal?: { sync?(): void; layout?(): void } };

const generated = (n: Node | null): boolean => n instanceof Element && n.hasAttribute('data-generated');

function nextKept(el: Node): Node | null {
  let n = el.nextSibling;
  while (generated(n)) n = n!.nextSibling;
  return n;
}

function prevKept(el: Node): Node | null {
  let n = el.previousSibling;
  while (generated(n)) n = n!.previousSibling;
  return n;
}

export function normalizeEdit(edit: TagEdit): TagEdit {
  const out: TagEdit = { ...edit };
  if (edit.classes && 'fragment' in edit.classes) {
    const { fragment, ...rest } = edit.classes;
    out.classes = rest;
    out.fragment = fragment;
  }
  const index = edit.attrs?.['data-fragment-index'];
  if (index !== undefined && (index === null || /^\s*-?\d+\s*$/.test(index))) {
    const { 'data-fragment-index': _, ...rest } = edit.attrs!;
    out.attrs = rest;
    out.index = index === null ? null : Number(index);
  }
  const translate = edit.style?.translate;
  const parsed = translate ? translateIn(`translate: ${translate}`) : null;
  if (translate === null || parsed) {
    const { translate: _, ...rest } = edit.style!;
    out.style = rest;
    out.translate = parsed;
  }
  for (const key of ['classes', 'attrs', 'style'] as const) if (out[key] && !Object.keys(out[key]!).length) delete out[key];
  return out;
}

export function inverseEdit(before: TagState, edit: TagEdit): TagEdit {
  const out: TagEdit = { order: { attrs: Object.keys(before.attrs), classes: before.classes, style: Object.keys(before.style) } };
  const pick = <T>(keys: string[], value: (k: string) => T) => Object.fromEntries(keys.map((k) => [k, value(k)]));
  if (edit.classes) out.classes = pick(Object.keys(edit.classes), (c) => before.classes.includes(c));
  if (edit.fragment !== undefined) out.fragment = before.classes.includes('fragment');
  if (edit.attrs) out.attrs = pick(Object.keys(edit.attrs), (n) => before.attrs[n] ?? null);
  if (edit.index !== undefined) {
    const v = before.attrs['data-fragment-index'];
    if (v === undefined || String(Number(v)) === v) out.index = v === undefined ? null : Number(v);
    else out.attrs = { ...out.attrs, 'data-fragment-index': v };
  }
  if (edit.style) out.style = pick(Object.keys(edit.style), (n) => before.style[n] ?? null);
  if (edit.translate !== undefined) {
    const v = before.style.translate;
    const t = v === undefined ? null : translateIn(`translate: ${v}`);
    if (v === undefined || (t && translateText(t) === v)) out.translate = t;
    else out.style = { ...out.style, translate: v };
  }
  return out;
}

function applyLive(el: Element, edit: TagEdit): void {
  for (const [c, on] of Object.entries(edit.classes ?? {})) el.classList.toggle(c, on);
  if (edit.fragment !== undefined) el.classList.toggle('fragment', edit.fragment);
  for (const [n, v] of Object.entries(edit.attrs ?? {})) {
    if (v === null) el.removeAttribute(n);
    else el.setAttribute(n, v);
  }
  if (edit.index !== undefined) {
    if (edit.index === null) el.removeAttribute('data-fragment-index');
    else el.setAttribute('data-fragment-index', String(edit.index));
  }
  const style = (el as HTMLElement).style;
  if (!style) return;
  for (const [n, v] of Object.entries(edit.style ?? {})) {
    if (v === null) style.removeProperty(n);
    else style.setProperty(n, v);
  }
  if (edit.translate !== undefined) style.translate = edit.translate ? translateText(edit.translate) : '';
}

type TagWrite = { el: Element; e: TagEdit; back: TagEdit; since: (edit: TagEdit) => TagEdit };

export class Doc {
  private readonly host: DocHost;
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(host: DocHost) {
    this.host = host;
  }

  get busy(): boolean {
    return this.running > 0;
  }

  idle(): Promise<void> {
    return this.running ? new Promise((done) => this.waiting.push(done)) : Promise.resolve();
  }

  private enter(parents?: Element[]): () => void {
    const settle = parents && this.host.keep?.(parents.flatMap((p) => p.closest('section [style*="translate"]') ?? []));
    this.running += 1;
    return () => {
      settle?.();
      this.running -= 1;
      if (!this.running) for (const done of this.waiting.splice(0)) done();
    };
  }

  async during<T>(work: () => Promise<T>): Promise<T> {
    const done = this.enter();
    try {
      return await work();
    } finally {
      done();
    }
  }

  private need(): { source: Source; pairing: Pairing } {
    const source = this.host.source();
    const pairing = this.host.pairing();
    if (!source || !pairing) throw new Error('no file is open');
    return { source, pairing };
  }

  private srcOf(el: Element): SrcEl {
    const { pairing } = this.need();
    const s = pairing.elements.get(el) ?? pairing.inner.get(el);
    if (!s) throw new Error(`the ${el.localName} is not in the file`);
    return s;
  }

  private eol(): string {
    return this.need().source.crlf ? '\r\n' : '\n';
  }

  private style() {
    return textStyle(this.need().source.text);
  }

  render(): string {
    const { source, pairing } = this.need();
    return renderDeck(source, pairing, this.host.math(), this.host.tags).text;
  }

  unitText(el: Element): string {
    const u = this.unit(el);
    return u.lead + u.body;
  }

  elementText(el: Element): string {
    return this.unit(el).body;
  }

  private unit(el: Element) {
    const { source, pairing } = this.need();
    const u = renderUnit(pairing, this.host.math(), this.host.tags, el, source);
    if (!u) throw new Error(`the ${el.localName} is not in the file`);
    keepSpaces(el, u.body);
    return u;
  }

  tagState(el: Element): TagState {
    const s = this.srcOf(el);
    return stateOf(s.attrs, this.host.tags.get(el) ?? {});
  }

  setTag(el: Element, edit: TagEdit, label = 'tag', edited: Element = el): void {
    const e = normalizeEdit(edit);
    const twin = this.host.twin?.(el) ?? null;
    const shared = twin ? sharedEdit(e) : null;
    const writes = [this.tagWrite(el, e), ...(twin && shared ? [this.tagWrite(twin, shared)] : [])];
    const settle = this.host.keep?.([edited]);
    for (const w of writes) this.applyTag(w, w.e);
    this.host.record({
      label,
      undo: () => [...writes].reverse().forEach((w) => this.applyTag(w, w.back)),
      redo: () => writes.forEach((w) => this.applyTag(w, w.e)),
      moved: (by) => writes.forEach((w) => Object.assign(w, { e: movedEdit(w.el, w.e, by), back: movedEdit(w.el, w.back, by) })),
      els: [el],
      touches: writes.map((w) => w.el),
    });
    settle?.();
  }

  private tagWrite(el: Element, edit: TagEdit): TagWrite {
    const s = this.srcOf(el);
    if (!s.open) throw new Error(`the ${el.localName} does not have a start tag in the file`);
    const e = { ...edit };
    const back = inverseEdit(this.tagState(el), e);
    e.order ??= back.order;
    return { el, e, back, since: carriedSince(el) };
  }

  private applyTag(w: TagWrite, edit: TagEdit): void {
    this.writeTag(w, edit);
    this.refresh();
  }

  private writeTag({ el, since }: TagWrite, edit: TagEdit): void {
    const e = since(edit);
    this.host.tags.set(el, mergeEdit(this.host.tags.get(el), e));
    applyLive(el, e);
  }

  shift(el: Element, by: Translate): Pick<Entry, 'undo' | 'redo'> {
    const placed = () => (this.need().pairing.elements.has(el) ? translateIn(`translate: ${this.tagState(el).style.translate}`) : null);
    const t = placed() ?? { x: 0, y: 0 };
    const w = this.tagWrite(el, { translate: { x: t.x + by.x, y: t.y + by.y } });
    const put = (edit: TagEdit) => {
      if (!placed()) return;
      this.writeTag(w, edit);
      this.host.changed();
    };
    put(w.e);
    return { undo: () => put(w.back), redo: () => put(w.e) };
  }

  hide(slide: Element, hidden = true): void {
    this.setTag(slide, { attrs: { 'data-visibility': hidden ? 'hidden' : null } }, hidden ? 'hide' : 'show');
  }

  async insert(texts: string | string[], parent: Element, before: Node | null = null, label = 'insert'): Promise<Element[]> {
    const done = this.enter([parent]);
    try {
      const nodes: Element[] = [];
      let ref = before;
      for (const text of [...(typeof texts === 'string' ? [texts] : texts)].reverse()) {
        ref = await this.place(text, parent, ref);
        nodes.unshift(ref as Element);
      }
      let recs: Detached[] = [];
      this.host.record({
        label,
        undo: async () => {
          recs = nodes.map((n) => this.detach(n));
          await this.after(parent);
        },
        redo: async () => {
          for (const r of [...recs].reverse()) await this.attach(r, false);
          await this.after(parent);
        },
        moved: (by) => recs.forEach((r) => moveDetached(r, by)),
        touches: [...nodes, parent],
        parents: [parent],
        detaches: nodes,
      });
      return nodes;
    } finally {
      done();
    }
  }

  async insertSlide(layout: NewLayout, before: Element | null = null): Promise<Element> {
    const { pairing } = this.need();
    if (!pairing.root) throw new Error('the deck does not have a div.slides element');
    const base = this.childIndent(pairing.root);
    const [slide] = await this.insert(layoutText(layout, this.style(), base), pairing.root, before, `new ${layout} slide`);
    return slide;
  }

  async insertElement(kind: ElementKind, parent: Element, before: Node | null = null, options: ElementOptions = {}): Promise<Element[]> {
    return this.insert(elementText(kind, this.style(), this.childIndent(parent), options), parent, before, `new ${kind}`);
  }

  async duplicate(el: Element): Promise<Element> {
    const parent = el.parentElement;
    if (!parent) throw new Error('the element is not on the page');
    const text = this.freshIds(this.elementText(el));
    const [copy] = await this.insert(text, parent, nextKept(el), 'duplicate');
    return copy;
  }

  async remove(el: Element, label = 'remove'): Promise<void> {
    const done = this.enter([el]);
    try {
      let rec = this.detach(el);
      await this.after(rec.parent);
      this.host.record({
        label,
        undo: () => this.attach(rec),
        redo: async () => {
          rec = this.detach(el);
          await this.after(rec.parent);
        },
        moved: (by) => moveDetached(rec, by),
        touches: [el, rec.parent],
        parents: [rec.parent],
        detaches: [el],
      });
    } finally {
      done();
    }
  }

  async move(el: Element, parent: Element, before: Node | null = null, label = 'move'): Promise<void> {
    const { pairing } = this.need();
    if (el === parent || el.contains(parent)) throw new Error('an element is not moved into itself');
    if (!pairing.elements.has(parent) || pairing.byLive.has(parent)) throw new Error(`the ${parent.localName} does not take elements`);
    if (!el.parentElement) throw new Error('the element is not on the page');
    const from = { parent: el.parentElement, next: nextKept(el) };
    const s = pairing.elements.get(el);
    const u = s && s.parent === pairing.elements.get(from.parent) ? unitOf(s) : null;
    const lead = u ? s!.source.text.slice(u.lead.start, u.range.start) : null;
    const put = async (p: Element, n: Node | null) => {
      p.insertBefore(el, n && n !== el && n.parentNode === p ? n : null);
      await this.after(el);
    };
    const undo = async () => {
      if (lead !== null) leadsBack.set(el, { parent: from.parent, lead });
      await put(from.parent, from.next);
    };
    const redo = async () => {
      leadsBack.delete(el);
      await put(parent, before);
    };
    const done = this.enter([from.parent, parent]);
    try {
      await put(parent, before);
      this.host.record({ label, undo, redo, touches: [el, from.parent, parent], parents: [from.parent, parent], orders: [from.parent, parent] });
    } finally {
      done();
    }
  }

  async retag(el: Element, tag: string, edit: TagEdit = {}, label = 'retag'): Promise<Element> {
    const old = el.localName;
    return this.rewrite(el, (text) => {
      let body = text.replace(new RegExp(`^<${old}(?=[\\s/>])`, 'i'), `<${tag}`).replace(new RegExp(`</${old}(\\s*)>$`, 'i'), `</${tag}$1>`);
      if (tag !== old && !new RegExp(`</${tag}\\s*>$`, 'i').test(body)) body += `</${tag}>`;
      const start = tokenize(body).find((t) => t.type === 'start');
      const e = normalizeEdit(edit);
      if (start?.type === 'start' && Object.keys(e).length) {
        const open = renderTag(body, start, start.attrs, e);
        if (open !== null) body = body.slice(0, start.start) + open + body.slice(start.end);
      }
      return body;
    }, label);
  }

  async rewrite(el: Element, edit: (body: string) => string, label = 'rewrite'): Promise<Element> {
    const parent = el.parentElement;
    if (!parent) throw new Error('the element is not on the page');
    const u = this.unit(el);
    const done = this.enter([el]);
    try {
      const node = await this.place(edit(u.body), parent, el, u.lead);
      let rec = this.detach(el);
      await this.after(parent);
      let back: Detached | null = null;
      this.host.record({
        label,
        undo: async () => {
          await this.attach(rec, false);
          back = this.detach(node);
          await this.after(parent);
        },
        redo: async () => {
          if (back) await this.attach(back, false);
          rec = this.detach(el);
          await this.after(parent);
        },
        moved: (by) => [rec, back].forEach((r) => moveDetached(r, by)),
        touches: [el, node, parent],
        parents: [parent],
        detaches: [el, node],
      });
      return node;
    } finally {
      done();
    }
  }

  async setContent(textEl: Element, content: string, label = 'content'): Promise<void> {
    let before = contentWithTex(textEl);
    if (this.need().pairing.elements.has(textEl)) this.unit(textEl);
    const put = async (text: string) => {
      const c = media.resolveText(text);
      if (this.host.restore) await this.host.restore(textEl, c);
      else await setContentWithTex(textEl, c);
      this.host.changed();
    };
    const done = this.enter([textEl]);
    try {
      await put(content);
      this.host.record({ label, undo: () => put(before), redo: () => put(content), moved: (by) => void ([before, content] = [by.text(before), by.text(content)]), els: [textEl] });
    } finally {
      done();
    }
  }

  detach(el: Element): Detached {
    const parent = el.parentElement;
    if (!parent) throw new Error('the element is not on the page');
    const u = this.unit(el);
    const rec = { node: el, parent, prev: prevKept(el), next: nextKept(el), text: u.lead + u.body };
    el.remove();
    detached.add(el);
    return rec;
  }

  async attach(rec: Detached, refresh = true): Promise<void> {
    const { pairing, source } = this.need();
    const { node, parent } = rec;
    const at = rec.next?.parentNode === parent ? rec.next : rec.prev?.parentNode === parent ? rec.prev.nextSibling : rec.prev ? null : parent.firstChild;
    parent.insertBefore(node, at);
    detached.delete(node);
    if (!pairing.elements.has(node)) mergePairing(pairing, pairFragment(parseFragment(rec.text, source.crlf, parent), node, this.host.math()));
    if (!refresh) return;
    const done = this.enter();
    try {
      await this.after(node);
    } finally {
      done();
    }
  }

  uniqueId(base: string, taken?: Set<string>): string {
    const stem = base.replace(/-\d+$/, '');
    const text = this.host.source()?.text ?? '';
    for (let i = 1; ; i++) {
      const id = `${stem}-${i}`;
      if (!document.getElementById(id) && !text.includes(`id="${id}"`) && !taken?.has(id)) return id;
    }
  }

  freshIds(text: string, rename: (id: string) => boolean = () => true): string {
    const ids = new Set([...text.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    const taken = new Set(ids);
    let out = text;
    for (const m of ids) {
      if (!rename(m)) continue;
      const id = this.uniqueId(m, taken);
      taken.add(id);
      out = out.replace(/(\s)id="([^"]+)"/g, (all, space, v) => (v === m ? `${space}id="${id}"` : all)).split(`data-plot="${m}"`).join(`data-plot="${id}"`);
    }
    return out;
  }

  private childIndent(parent: Element): string {
    const space = childSpace(this.srcOf(parent), this.eol(), this.style().step);
    return space.slice(space.lastIndexOf('\n') + 1);
  }

  private async place(text: string, parent: Element, before: Node | null, lead?: string): Promise<Element> {
    const { source, pairing } = this.need();
    const container = pairing.elements.get(parent);
    if (!container || pairing.byLive.has(parent)) throw new Error(`the ${parent.localName} does not take elements`);
    const fragment = parseFragment((lead ?? childSpace(container, this.eol(), this.style().step)) + text, source.crlf, parent);
    const node = document.importNode(fragmentRoot(fragment)!.node, true) as Element;
    media.resolve(node);
    parent.insertBefore(node, before && before.parentNode === parent ? before : null);
    if (node.localName === 'section') for (const f of node.querySelectorAll('.fragment')) f.classList.add('visible');
    const mj = window.MathJax;
    if (mj?.typesetPromise) await mj.typesetPromise([node]);
    mergePairing(pairing, pairFragment(fragment, node, this.host.math()));
    await this.after(node);
    return node;
  }

  private refresh(): void {
    const page = window as unknown as Page;
    page.Beeson?.refreshChrome?.();
    page.Reveal?.sync?.();
    page.Reveal?.layout?.();
    this.host.changed();
  }

  private async after(root: Element): Promise<void> {
    const page = window as unknown as Page;
    if (root.isConnected) page.Beeson?.mount?.(root);
    this.refresh();
  }
}
