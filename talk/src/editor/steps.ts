import type { App } from './app.ts';
import type { Entry } from './history.ts';
import type { Pairing } from './render.ts';
import type { TagEdit, TagState } from './tags.ts';
import { stepViewers } from '../viewers.ts';
import { CHILD, OFF, childrenOf, fragmentIndex, fragmentsOf, type ShownSteps, itemsOf, moveTo, planOf, remapKeep, setStep, showRange, shownAt, startOf, stepAt, type Item, type Plan, type Start } from './shown-steps.ts';
import { setPreview } from './canvas/frames.ts';
import { twinOf } from './canvas/hit.ts';
import { mathIn } from './math.ts';
import { media as store } from './media/store.ts';
import { codeAt, dimLines, lineRect, linesOf, stepsOf } from './commands/code.ts';
import { kindOf } from './commands/shape.ts';
import { deckKinds } from './commands/text.ts';
import { injectStyle, make } from './ui/dom.ts';
import { icon } from './ui/icons.ts';
import { closeMenus, menuOpen, openMenu, type MenuItem } from './ui/menu.ts';

export type Ctx = {
  pairing(): Pairing | null;
  slide(): Element | null;
  edits: Map<Element, TagEdit>;
  markDirty(): void;
  layout(): void;
  show(el: Element): void;
  record(entry: Entry): void;
  changed(): void;
};

const CANDIDATES = '.r-stack > *, h1, h2, h3, p, li, ul.fragment, ol.fragment, table, pre, blockquote, div.math, figure, .figure-box, .plate, .qr, .tikz, tycho-viewer, .caption, .foot, img, video, svg.line, .shape';
export const WITH_SLIDE = 'h1, h2, h3, .foot';
const OUTSIDE = 'aside.notes, .backdrop';

export function candidates(slide: Element, pairing: Pairing): Element[] {
  return [...slide.querySelectorAll(CANDIDATES)].filter((el) => {
    if (!pairing.elements.get(el)?.open) return false;
    const up = el.parentElement?.closest(`${CANDIDATES}, ${OUTSIDE}, section`);
    return !up || up === slide;
  });
}

export function stepElements(slide: Element, pairing: Pairing, extra: Element[] = []): Element[] {
  const listed = new Set([...candidates(slide, pairing), ...extra]);
  return [...slide.querySelectorAll('*')].filter((el) => listed.has(el) || (el.classList.contains('fragment') && !el.closest('aside.notes') && el.closest('section') === slide));
}

export function itemOf(state: TagState): Item {
  const raw = state.attrs['data-fragment-index'];
  const index = raw !== undefined && /^\s*-?\d+\s*$/.test(raw) ? Number(raw) : null;
  return { fragment: state.classes.includes('fragment'), index, final: 'data-final' in state.attrs };
}

const EFFECT_CLASSES = ['fade-in', 'fade-out', 'fade-up', 'fade-down', 'fade-left', 'fade-right', 'fade-in-then-out', 'fade-in-then-semi-out', 'semi-fade-out', 'current-visible', 'play'];
export type Effect = 'in' | 'play' | 'out' | 'only' | 'dim';
export const EFFECTS: [Effect, string][] = [['in', 'Fade In'], ['play', 'Play'], ['out', 'Fade Out'], ['only', 'Only at Its Step'], ['dim', 'Dim']];

export const PLAYED = 'video, tycho-viewer';

export const effectsFor = (el: Element | undefined): [Effect, string][] => EFFECTS.filter(([id]) => id !== 'play' || !!el?.matches(PLAYED));

export function effectOf(classes: string[]): { id: Effect | null; label: string } {
  if (classes.includes('play')) return { id: 'play', label: 'Play' };
  if (classes.includes('fade-out')) return { id: 'out', label: 'Fade Out' };
  if (classes.includes('current-visible')) return { id: 'only', label: 'Only at Its Step' };
  if (classes.includes('semi-fade-out')) return { id: 'dim', label: 'Dim' };
  const other = EFFECT_CLASSES.find((c) => c !== 'fade-in' && classes.includes(c));
  if (other) return { id: null, label: other.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') };
  return { id: 'in', label: 'Fade In' };
}

export const classesOf = (app: App, el: Element): string[] => (app.pairing?.elements.get(el)?.open ? app.doc.tagState(el).classes : [...el.classList]);

export type LineStep = { code: Element; group: number; lines: string };

export type Model = { slide: Element; els: Element[]; items: Item[]; locked: boolean[]; kept: boolean[]; lines: (LineStep | null)[]; plan: Plan; twins?: Map<Element, Element> };

export const isKept = (el: Element): boolean => !!el.closest('[data-locked]');

const intOf = (v: string | undefined): number | null => (v !== undefined && /^\s*-?\d+\s*$/.test(v) ? Number(v) : null);

export function modelOf(app: App, slide: Element | null = app.current(), extra: Element[] = []): Model | null {
  const pairing = app.pairing;
  if (!slide || !pairing || !app.doc) return null;
  const twins = new Map<Element, Element>();
  const all = stepElements(slide, pairing, extra);
  const els = all.filter((el) => {
    const twin = twinOf(app, el);
    if (!twin || !all.includes(twin)) return true;
    if (twins.has(twin)) return false;
    const keep = el.getClientRects().length || !twin.getClientRects().length;
    if (keep) twins.set(el, twin);
    return keep;
  });
  const locked = els.map((el) => !pairing.elements.get(el)?.open);
  const items = els.map((el, i): Item => {
    if (!locked[i]) return itemOf(app.doc.tagState(el));
    const index = Number.parseFloat(fragmentIndex(el) ?? '');
    return { fragment: true, index: Number.isNaN(index) ? null : index, final: el.hasAttribute('data-final') };
  });
  const lines: (LineStep | null)[] = els.map(() => null);
  for (const code of slide.querySelectorAll('pre > code')) {
    if (code.closest('aside.notes') || code.closest('section') !== slide || codeAt(app, { el: code }) !== code) continue;
    const groups = stepsOf(app, code).groups;
    if (groups.length < 2) continue;
    const pre = code.parentElement as Element;
    const at = els.reduce((k, e, j) => (e === pre || pre.contains(e) || e.compareDocumentPosition(pre) & Node.DOCUMENT_POSITION_FOLLOWING ? j + 1 : k), 0);
    const r = intOf(app.doc.tagState(code).attrs['data-fragment-index']);
    const steps = groups.slice(1).map((g, k) => ({ code, group: k + 1, lines: g }));
    els.splice(at, 0, ...steps.map(() => code));
    locked.splice(at, 0, ...steps.map(() => true));
    lines.splice(at, 0, ...steps);
    items.splice(at, 0, ...steps.map((_, k): Item => ({ fragment: true, index: r === null ? null : r + k, final: false })));
  }
  return { slide, els, items, locked, kept: els.map(isKept), lines, plan: planOf(items), twins };
}

export const indexIn = (m: Model, el: Element): number => {
  const item = [...(m.twins ?? [])].find(([, twin]) => twin === el)?.[0] ?? el;
  return m.els.findIndex((x, k) => x === item && !m.lines[k]);
};

export function modelAt(app: App, el: Element): (Model & { i: number }) | null {
  const m = modelOf(app, el.closest('section'));
  const i = m ? indexIn(m, el) : -1;
  return m && i >= 0 ? { ...m, i } : null;
}

function lineRuns(m: Model): Map<Element, number[]> {
  const out = new Map<Element, number[]>();
  m.lines.forEach((l, i) => {
    if (l) out.set(l.code, [...(out.get(l.code) ?? []), i]);
  });
  return out;
}

function codeIndex(app: App, m: Model, groups: number[][], after: Item[], code: Element, run: number[]): number | null {
  if (run.every((i) => after[i].fragment && !after[i].final && after[i].index === null)) return null;
  const at = run.map((i) => after[i].index);
  if (at.some((x) => x === null)) throw new Error('The line steps of a code box are set in its Code pane, and each of them stays a step of the slide');
  if (at.some((x, k) => x !== (at[0] as number) + k)) throw new Error('The line steps of a code box are shown at steps one after another, and another step cannot be put between them');
  const last = run.every((i, k) => groups[groups.length - run.length + k]?.length === 1 && groups[groups.length - run.length + k][0] === i);
  if (intOf(app.doc.tagState(code).attrs['data-fragment-index']) === null && last) return null;
  return at[0] as number;
}

export type Delivery = 'all' | 'item';
export const DELIVERIES: [Delivery, string][] = [['all', 'List All at Once'], ['item', 'List Item by Item']];
const ROW_DELIVERIES: [Delivery, string][] = [['all', 'Table All at Once'], ['item', 'Table Row by Row']];
export const deliveriesOf = (list: Element): [Delivery, string][] => (list.localName === 'table' ? ROW_DELIVERIES : DELIVERIES);

const bodyRow = (tr: HTMLTableRowElement) => !tr.closest('thead') && ![...tr.cells].every((c) => c.localName === 'th');

export const listItems = (list: Element): Element[] =>
  list instanceof HTMLTableElement ? [...list.rows].filter((tr) => tr.closest('table') === list && bodyRow(tr)) : [...list.children].filter((c) => c.localName === 'li');

export function listOf(el: Element | null): Element | null {
  let inList = false;
  for (let up = el; up && up.localName !== 'section'; up = up.parentElement) {
    if (up.localName === 'table' && inList) return null;
    if (!up.matches('ul, ol, table')) continue;
    inList ||= up.localName !== 'table';
    const outer = up.parentElement?.closest(`${CANDIDATES}, ${OUTSIDE}, section`);
    if (outer?.localName === 'section') return up;
  }
  return null;
}

export function deliveryOf(app: App, list: Element): Delivery | null {
  if (classesOf(app, list).includes('fragment')) return 'all';
  const items = listItems(list);
  const m = modelOf(app, list.closest('section'), [list, ...items]);
  const at = m ? items.map((li) => stepAt(m.plan, m.els.indexOf(li))).filter((k, i) => k >= 0 || !isKept(items[i])) : [];
  if (!at.length || at.some((k) => k < 0)) return null;
  const steps = new Set(at).size;
  return steps === 1 ? 'all' : steps === at.length ? 'item' : null;
}

export function deliverPlan(plan: Plan, list: number, items: number[], by: Delivery | null): Plan {
  const members = new Set([list, ...items]);
  const k = plan.groups.findIndex((g) => g.some((x) => members.has(x)));
  const last = plan.finals.some((x) => members.has(x));
  const rest = plan.groups.map((g) => g.filter((x) => !members.has(x)));
  const groups = rest.filter((g) => g.length);
  const finals = plan.finals.filter((x) => !members.has(x));
  if (by === null) return { groups, finals };
  const heads = by === 'all' ? [list] : items;
  if (k < 0 && last) return { groups, finals: [...finals, ...heads].sort((a, b) => a - b) };
  const at = k < 0 ? groups.length : rest.slice(0, k).filter((g) => g.length).length;
  if (k >= 0 && rest[k].length) groups[at].push(heads[0]);
  else groups.splice(at, 0, [heads[0]]);
  groups.splice(at + 1, 0, ...heads.slice(1).map((i) => [i]));
  return { groups, finals };
}

export function carryDelays(before: Plan, after: Plan, delays: Map<number, number>, standIn: Map<number, number>): Map<number, number> {
  const out = new Map<number, number>();
  const end = delays.get(-1);
  if (end !== undefined) out.set(-1, end);
  const seen = new Set<number>();
  for (const g of before.groups) {
    const d = delays.get(Math.min(...g));
    for (const x of g) {
      const k = after.groups.findIndex((h) => h.includes(standIn.get(x) ?? x));
      if (k < 0) continue;
      if (!seen.has(k) && d !== undefined && k > 0) out.set(Math.min(...after.groups[k]), d);
      seen.add(k);
      break;
    }
  }
  return out;
}

export type StartKind = Start | 'after';
export const AUTOSLIDE = 'data-autoslide';
export const MIN_DELAY = 100;
export const AFTER_DEFAULT = 500;

function autoslideOf(app: App, m: Model, i: number): number | null {
  if (m.lines[i] || m.kept[i]) return null;
  const raw = m.locked[i] ? m.els[i].getAttribute(AUTOSLIDE) : app.doc.tagState(m.els[i]).attrs[AUTOSLIDE];
  return raw != null && /^\s*\d+\s*$/.test(raw) ? Number(raw) : null;
}

export function delaysOf(app: App, m: Model): Map<number, number> {
  const out = new Map<number, number>();
  m.plan.groups.forEach((g, k) => {
    const ms = g.map((i) => autoslideOf(app, m, i)).find((v) => v !== null);
    if (ms === undefined || ms === null) return;
    const next = m.plan.groups[k + 1];
    out.set(next ? Math.min(...next) : -1, ms);
  });
  return out;
}

export function startAt(app: App, m: Model, i: number, delays: Map<number, number> = delaysOf(app, m)): { start: StartKind | null; delay: number | null } {
  const start = startOf(m.plan, i);
  const g = m.plan.groups.findIndex((g) => g.includes(i));
  const delay = start === 'click' && g > 0 ? delays.get(i) : undefined;
  return delay === undefined ? { start, delay: null } : { start: 'after', delay };
}

export function writePlan(app: App, m: Model, plan: Plan, extra: Map<Element, TagEdit> = new Map(), delays: Map<number, number> = delaysOf(app, m)): boolean {
  const after = itemsOf(m.items, plan, m.kept);
  const { groups } = planOf(after);
  const closed = (i: number) => m.locked[i] || m.kept[i];
  const moved = m.els.find((_, i) => m.locked[i] && !m.lines[i] && (after[i].index !== m.items[i].index || after[i].fragment !== m.items[i].fragment || after[i].final !== m.items[i].final));
  if (moved) throw new Error(`The step of the ${describe(moved, () => null).kind.toLowerCase()} in a text element cannot be changed here, and it would be renumbered by this change`);
  const edits = new Map<Element, TagEdit>(extra);
  const add = (el: Element, e: TagEdit) => edits.set(el, { ...edits.get(el), ...e, attrs: { ...edits.get(el)?.attrs, ...e.attrs } });
  m.els.forEach((el, i) => {
    if (closed(i)) return;
    const b = m.items[i];
    const a = after[i];
    const e: TagEdit = {};
    if (a.fragment !== b.fragment) e.fragment = a.fragment;
    if (a.index !== b.index) e.index = a.index;
    if (a.final !== b.final) e.attrs = { 'data-final': a.final ? '' : null };
    if (!a.fragment && b.fragment) {
      const classes = app.doc.tagState(el).classes.filter((c) => EFFECT_CLASSES.includes(c));
      if (classes.length) e.classes = Object.fromEntries(classes.map((c) => [c, false]));
    }
    if (Object.keys(e).length) add(el, e);
  });
  const pairing = app.pairing;
  for (const el of m.slide.querySelectorAll('[data-keep]')) {
    if (!pairing?.elements.get(el)?.open || isKept(el)) continue;
    const value = app.doc.tagState(el).attrs['data-keep'];
    if (!value || !/^\s*\d+\s*$/.test(value)) continue;
    const n = remapKeep(Number(value), m.items, after);
    if (n !== Number(value)) add(el, { attrs: { 'data-keep': String(n) } });
  }
  const want = new Map<number, number>();
  const firstTagged = (g: number[]) => [...g].sort((a, b) => a - b).find((i) => !closed(i));
  groups.forEach((g, k) => {
    const d = k ? delays.get(Math.min(...g)) : undefined;
    const at = d === undefined ? undefined : firstTagged(groups[k - 1]);
    if (d !== undefined && at !== undefined) want.set(at, d);
  });
  const end = delays.get(-1);
  const lastAt = groups.length ? firstTagged(groups[groups.length - 1]) : undefined;
  if (end !== undefined && lastAt !== undefined) want.set(lastAt, end);
  const touched = new Set([...m.plan.groups.flat(), ...groups.flat()]);
  m.els.forEach((el, i) => {
    if (closed(i) || !touched.has(i)) return;
    const now = app.doc.tagState(el).attrs[AUTOSLIDE] ?? null;
    const w = want.has(i) ? String(want.get(i)) : null;
    if (now !== w) add(el, { attrs: { [AUTOSLIDE]: w } });
  });
  for (const [code, run] of lineRuns(m)) {
    if (isKept(code)) continue;
    const want = codeIndex(app, m, groups, after, code, run);
    if (want !== intOf(app.doc.tagState(code).attrs['data-fragment-index'])) add(code, { index: want });
  }
  for (const [el, e] of edits) if (e.attrs && !Object.keys(e.attrs).length) delete e.attrs;
  const changed = [...edits].filter(([, e]) => Object.keys(e).length);
  if (!changed.length) return false;
  const first = changed[0][0];
  const held = app.history.holding();
  app.history.push({ label: 'steps', undo: () => app.showSlide(first), redo: () => app.showSlide(first) });
  for (const [el, e] of changed) app.doc.setTag(el, e, 'steps');
  held();
  return true;
}

export function effectEdit(state: TagState, effect: Effect): TagEdit {
  const want = effect === 'out' ? 'fade-out' : effect === 'only' ? 'current-visible' : effect === 'dim' ? 'semi-fade-out' : effect === 'play' ? 'play' : null;
  const classes: Record<string, boolean> = {};
  for (const c of state.classes) if (EFFECT_CLASSES.includes(c) && c !== want) classes[c] = false;
  if (want && !state.classes.includes(want)) classes[want] = true;
  const out: TagEdit = Object.keys(classes).length ? { classes } : {};
  if (effect === 'play' && 'data-autoplay' in state.attrs) out.attrs = { 'data-autoplay': null };
  return out;
}

const KINDS: [string, string][] = [['.r-stack > *', 'Stack child'], ['h1, h2, h3', 'Heading'], ['.foot', 'Footnote'], ['li', 'Item'], ['ul, ol', 'List'], ['td, th', 'Table cell'], ['cite', 'Citation'], ['p', 'Paragraph'], ['div.math', 'Formula'], ['table', 'Table'], ['tr', 'Table row'], ['pre, code', 'Code'], ['blockquote', 'Quotation'], ['video', 'Video'], ['tycho-viewer', 'Scene'], ['.qr', 'QR code'], ['.caption', 'Caption'], ['.backdrop', 'Backdrop'], ['.surface', 'Surface'], ['.plot', 'Plot'], ['[data-plot-show], [data-plot-tab], [data-plot-hide]', 'Plot step'], ['[data-surface-state]', 'Surface step'], ['.tikz > [data-part]', 'Figure step'], ['.tikz', 'TikZ figure'], ['img, figure, .figure-box, .plate', 'Figure'], ['svg.line', 'Line'], ['.shape', 'Shape']];

function textOf(el: Element, tex: (el: Element) => string | null): string {
  let out = '';
  for (const child of el.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) out += child.nodeValue ?? '';
    else if (child instanceof Element) out += child.localName === 'mjx-container' ? tex(child) ?? '' : child.matches('.beeson-badge, script, style, template') ? '' : textOf(child, tex);
  }
  return out;
}

function sceneTitle(el: Element): string {
  const script = el.querySelector('script[data-tycho="scene"]');
  try {
    if (script) {
      const raw = (script.textContent ?? '').trim();
      const json = script.getAttribute('data-encoding') === 'base64' ? new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))) : raw;
      const title = (JSON.parse(json) as { title?: unknown }).title;
      if (typeof title === 'string' && title) return title;
    }
  } catch {}
  return el.shadowRoot?.querySelector('h1')?.textContent || (el.getAttribute('src')?.split('/').pop() ?? 'tycho scene');
}

export function describe(el: Element, tex: (el: Element) => string | null): { kind: string; text: string } {
  const theorem = el.matches('p.theorem') ? deckKinds()[el.getAttribute('data-kind') || 'theorem']?.title ?? 'Theorem' : null;
  const kind = theorem ?? KINDS.find(([selector]) => el.matches(selector))?.[1] ?? (el.localName === 'span' ? 'Text' : el.localName);
  const media = el.matches('img, video') ? el : el.querySelector('img, video');
  let text = textOf(el, tex).replace(/\s+/g, ' ').trim();
  if (!text && media) text = (store.pathOf(media.getAttribute('src') ?? media.querySelector('source')?.getAttribute('src') ?? null) ?? '').split('/').pop() || '';
  if (!text && el.matches('tycho-viewer')) text = sceneTitle(el);
  if (!text && el.matches('cite')) text = el.getAttribute('data-n') || el.getAttribute('data-key') || '';
  if (!text) {
    const named = [['data-plot-show', 'Show'], ['data-plot-hide', 'Hide'], ['data-plot-tab', 'Tab'], ['data-surface-state', 'State'], ['data-part', 'Part'], ['data-backdrop', 'Backdrop'], ['data-trajectories', 'Trajectories']].find(([a]) => el.hasAttribute(a));
    if (named) text = `${named[1]} ${el.getAttribute(named[0]) ?? ''}`.trim();
  }
  return { kind, text: text.length > 90 ? `${text.slice(0, 90)}…` : text };
}

export function describeLines(l: LineStep): { kind: string; text: string } {
  const first = Math.min(...[...linesOf(l.lines)]);
  const text = (l.code.textContent ?? '').split('\n')[first - 1]?.trim() ?? '';
  const kind = `${/[-,]/.test(l.lines) ? 'Lines' : 'Line'} ${l.lines.replace(/-/g, '–').replace(/,/g, ', ')}`;
  return { kind, text: text.length > 90 ? `${text.slice(0, 90)}…` : text };
}

export function afterable(m: Model, i: number): boolean {
  const g = m.plan.groups.findIndex((g) => g.includes(i));
  if (g < 0) return false;
  const before = Math.min(...m.plan.groups[g]) === i ? m.plan.groups[g - 1] : m.plan.groups[g].filter((x) => x < i);
  return !!before?.some((x) => !m.locked[x]);
}

const P = 'html.beeson-editor .beeson-edit-side';
const ANY = 'html.beeson-editor :is(.beeson-edit-side, .beeson-steps-ghost)';
const CSS = `
.beeson-edit-side { display: none; flex-direction: column; }
html.beeson-steps .beeson-edit-side { display: flex; }
${ANY} { color: var(--ed-text); font: 13px/18px var(--ed-font, system-ui, sans-serif); user-select: none; -webkit-user-select: none; }
${P} .play { position: absolute; top: 5px; right: 12px; display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--ed-text); cursor: default; }
${P} .play::after { content: ''; position: absolute; inset: -6px; }
${P} .play:hover { background: var(--ed-hover); }
${P} .play:disabled { visibility: hidden; }
${P} .play:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
${P} .rows { position: relative; flex: 1; min-height: 0; overflow: hidden auto; padding: 4px 8px 32px 0; -webkit-touch-callout: none; }
${P} .step { position: relative; display: grid; grid-template-columns: 48px minmax(0, 1fr); margin-bottom: 14px; border-radius: 10px; }
${P} .handle { display: flex; align-items: center; justify-content: flex-end; gap: 2px; height: 28px; padding-right: 10px; box-sizing: border-box; color: var(--ed-muted); font-weight: 600; font-variant-numeric: tabular-nums; cursor: grab; touch-action: none; }
${P} .handle .beeson-icon { color: var(--ed-faint); }
${P} .step.still .handle { cursor: default; touch-action: auto; }
${P} .handle:hover .beeson-icon, ${P} .step:has(.selected) .handle { color: var(--ed-text); }
${P} .step.now .handle { color: var(--ed-guide); }
${ANY} .row { position: relative; display: flex; align-items: center; gap: 8px; min-height: 28px; padding: 0 32px 0 8px; box-sizing: border-box; border-radius: 8px; outline: none; cursor: grab; }
${P} .row.fixed { cursor: default; }
${P} .row.nested { padding-left: 24px; }
${P} .row:hover { background: var(--ed-hover); }
${P} .row.selected { background: var(--ed-pressed); }
${P} .row:focus-visible:not(.selected) { box-shadow: inset 0 0 0 2px var(--ed-focus); }
${ANY} .row .text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${ANY} .row :is(.text.kind, .beeson-icon) { color: var(--ed-muted); }
${ANY} .row > .beeson-icon { flex: none; }
${ANY} .row .text svg { max-width: 100%; max-height: 20px; }
${ANY} .row > img { flex: none; width: 40px; height: 24px; margin: 2px 0; border-radius: 4px; object-fit: cover; background: var(--ed-line); box-shadow: 0 0 0 1px var(--ed-line); }
${P} .more { position: absolute; top: 0; right: 0; bottom: 0; display: grid; place-items: center; width: 30px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--ed-muted); cursor: default; }
${P} .row:not(:hover, .selected, :focus-within) .more.quiet:not([aria-expanded="true"]) { opacity: 0; }
${P} .more:hover { background: var(--ed-pressed); }
${P} .more:is(:hover, :focus-visible) .beeson-icon { color: var(--ed-text); }
${P} .more:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
${P} .rows.dragging, ${P} .rows.dragging * { cursor: grabbing; }
${P} .rows.dragging .row:not(.selected):hover { background: transparent; }
${P} .rows.dragging .more.quiet { visibility: hidden; }
${P} .rows .row.away { opacity: 0.3; background: transparent; }
${P} .step.join { background: color-mix(in srgb, var(--ed-select) 22%, transparent); }
${P} .step.join .handle { color: var(--ed-text); }
${P} .drop-line { position: absolute; left: 24px; right: 8px; height: 2px; margin-top: -1px; border-radius: 1px; background: var(--ed-select); pointer-events: none; }
${P} .drop-line::before { content: ''; position: absolute; left: -6px; top: -3px; width: 8px; height: 8px; box-sizing: border-box; border: 2px solid var(--ed-select); border-radius: 50%; background: var(--ed-panel); }
html.beeson-editor .beeson-steps-ghost { position: fixed; z-index: 95; display: flex; align-items: center; box-sizing: border-box; border: 1px solid var(--ed-menu-line); border-radius: 12px; background: var(--ed-panel); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28); pointer-events: none; }
html.beeson-editor .beeson-steps-ghost .row { flex: 1; min-width: 0; min-height: 32px; padding-right: 10px; }
.beeson-steps-ghost .more { display: none; }
.beeson-steps-ghost .count { flex: none; margin-right: 10px; color: var(--ed-muted); font-weight: 600; font-variant-numeric: tabular-nums; }
@media (hover: none) { ${P} :is(.row, .handle) { min-height: 40px; } ${P} .more { width: 40px; } ${P} .row { padding-right: 40px; } }
.beeson-badges { position: fixed; inset: 0; z-index: 52; pointer-events: none; }
.beeson-badge { position: absolute; transform: translate(-50%, -50%); min-width: 20px; height: 20px; padding: 0 5px; box-sizing: border-box; border: 1px solid rgba(0, 0, 0, 0.25); border-radius: 5px; background: var(--ed-guide); color: #000; font: 600 12px/18px var(--ed-font, system-ui, sans-serif); font-variant-numeric: tabular-nums; text-align: center; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2); }
.beeson-badge.on { background: var(--ed-select); color: var(--ed-on-select); }
html.beeson-editing .reveal .beeson-hover { outline: 2px solid var(--ed-guide) !important; outline-offset: 6px; }
html.beeson-previewing .beeson-badges, html.beeson-previewing .beeson-overlay, html.beeson-previewing .beeson-frame, html.beeson-previewing .beeson-handle { visibility: hidden !important; }
html.beeson-editing.beeson-previewing .reveal .slides section .fragment { transition: opacity 400ms ease-out !important; }
html.beeson-editing.beeson-previewing .reveal .slides section .fragment.beeson-pv-dim { opacity: 0.45 !important; }
html.beeson-editing.beeson-previewing .reveal .slides section :is(.fragment, .r-stack > *).beeson-pv-off { opacity: 0 !important; }
html.beeson-editing.beeson-previewing .reveal .slides section .fragment.beeson-pv-ghost { opacity: 0.25 !important; }
@media (prefers-reduced-motion: reduce) { html.beeson-editing.beeson-previewing .reveal .slides section .fragment { transition: none !important; } }
`;

function freeParts(app: App, slide: Element): { figure: Element; parts: string[] } | null {
  const figure = app.selection.only()?.closest('.tikz');
  if (!figure || figure.closest('section') !== slide || isKept(figure)) return null;
  const had = new Set([...figure.querySelectorAll(':scope > [data-part]')].map((s) => s.getAttribute('data-part')));
  const parts = (window.beesonFigures?.[(figure as HTMLElement).dataset.figure ?? '']?.parts ?? []).filter((p) => !had.has(p));
  return parts.length ? { figure, parts } : null;
}

export function stepVideos(slide: Element): { update(shown: (v: Element) => boolean): void; stop(): void } {
  const videos = [...slide.querySelectorAll('video')].filter((v) => v.closest('section') === slide && !!v.closest('.fragment') && (v.hasAttribute('data-autoplay') || !!v.closest('.fragment.play')));
  const started = new Set<HTMLVideoElement>();
  stepViewers(slide, () => false);
  const rewind = (v: HTMLVideoElement) => {
    started.delete(v);
    v.pause();
    v.load();
  };
  return {
    update: (shown) => {
      for (const v of videos) {
        const on = shown(v);
        if (on && !started.has(v) && v.getClientRects().length) {
          started.add(v);
          v.currentTime = 0;
          void v.play().catch(() => {});
        } else if (!on && started.has(v)) rewind(v);
      }
      stepViewers(slide, shown);
    },
    stop: () => {
      for (const v of [...started]) rewind(v);
      stepViewers(slide, () => true);
    },
  };
}

const STEP_MS = 800;
const END_MS = 700;
const SLOP = 4;
const EDGE = 8;
const HOLD_MS = 350;
const LONGEST = 80;
const MENU_EFFECTS: readonly Effect[] = ['in', 'out', 'play'];
const MARKERS = '[data-part], [data-plot-show], [data-plot-hide], [data-plot-tab], [data-surface-state]';
const GLYPHS: [string, string][] = [['table, tr', 'table'], ['svg.line', 'line-arrow'], ['video, :has(> video)', 'video'], ['.qr', 'qr'], ['pre', 'code'], ['tycho-viewer', 'orbit'], [`.tikz, ${MARKERS}`, 'plot']];

type Row = { el: Element; i: number; row: HTMLElement; more: HTMLButtonElement };
type Target = { to: 'step' | 'gap'; k: number } | { to: 'slide' } | null;

const samePlan = (a: Plan, b: Plan): boolean => {
  const key = (p: Plan) => JSON.stringify([p.groups.map((g) => [...g].sort((x, y) => x - y)), p.finals]);
  return key(a) === key(b);
};

const placed = (m: Model, plan: Plan): Plan => planOf(itemsOf(m.items, plan, m.kept));

const stepOf = (plan: Plan, i: number): string => JSON.stringify([stepAt(plan, i), [...(plan.groups.find((g) => g.includes(i)) ?? [])].sort((a, b) => a - b)]);

const fits = (m: Model, plan: Plan, i: number): boolean => stepOf(placed(m, plan), i) === stepOf(plan, i);

const imageOf = (el: Element): HTMLImageElement | undefined => {
  const all = el instanceof HTMLImageElement ? [el] : el.matches('figure, .figure-box, .plate') ? [...el.querySelectorAll('img')] : [];
  return all.find((img) => img.getClientRects().length) ?? all[0];
};

function pictureOf(el: Element): Element | null {
  const img = imageOf(el);
  if (img) {
    const small = make('img');
    small.src = img.currentSrc || img.src;
    small.alt = '';
    small.decoding = 'async';
    small.draggable = false;
    return small;
  }
  const name = el.matches('.shape') ? `shape:${kindOf(el)}` : GLYPHS.find(([selector]) => el.matches(selector))?.[1];
  return name ? icon(name, 18) : null;
}

function wordsOf(el: Element, { kind, text }: { kind: string; text: string }): HTMLElement {
  const out = make('span', 'text');
  let length = 0;
  const walk = (node: Element) => {
    for (const child of node.childNodes) {
      if (length > LONGEST) return;
      if (child.nodeType === Node.TEXT_NODE) {
        const words = (child.nodeValue ?? '').replace(/\s+/g, ' ');
        length += words.length;
        out.append(words);
      } else if (!(child instanceof Element) || child.matches('.beeson-badge, script, style, template, ul, ol, svg')) continue;
      else if (child.localName === 'mjx-container') {
        const formula = child.querySelector('svg')?.cloneNode(true);
        if (formula) out.append(formula);
        length += 8;
      } else {
        walk(child);
        if (child.matches('li, p, td, th, br')) out.append(' ');
      }
    }
  };
  walk(el);
  if (out.querySelector('svg') || out.textContent?.trim()) return out;
  return el.matches(MARKERS) ? make('span', 'text', text) : make('span', 'text kind', kind);
}

export class Steps {
  readonly pane = make('div', 'beeson-edit-side');
  readonly badges = make('div', 'beeson-badges');
  private readonly list = make('div', 'rows');
  private readonly play = make('button', 'play');
  private readonly ctx: Ctx;
  private app: App | null = null;
  private on = false;
  private key = '';
  private readonly ids = new WeakMap<Element, number>();
  private lastId = 0;
  private idOf(el: Element): number {
    if (!this.ids.has(el)) this.ids.set(el, ++this.lastId);
    return this.ids.get(el) as number;
  }
  private rows: Row[] = [];
  private model: Model | null = null;
  private current: Row | null = null;
  private playing: { stop(): void; done: Promise<void> } | null = null;
  private dragging = false;
  private late = false;

  constructor(ctx: Ctx) {
    injectStyle('steps', CSS);
    this.ctx = ctx;
    this.play.type = 'button';
    this.setPlaying(false);
    this.list.setAttribute('role', 'group');
    this.list.setAttribute('aria-label', 'Steps of the slide');
    this.pane.append(this.play, this.list);
    this.list.addEventListener('keydown', (ev) => this.key_(ev));
    this.list.addEventListener('keyup', (ev) => {
      const r = ev.key === 'Tab' ? this.focused() : undefined;
      if (r && !r.row.classList.contains('selected')) this.select(r);
    });
    this.list.addEventListener('touchmove', (ev) => this.dragging && ev.preventDefault(), { passive: false });
  }

  attach(app: App): void {
    this.app = app;
    this.play.addEventListener('click', (ev) => {
      if (ev.detail > 0) this.play.blur();
      this.run('preview.steps', { step: this.selectedStep() ?? 0 });
    });
    app.listen('slide', () => this.stop());
    app.selection.listen(() => this.mark());
    new MutationObserver(() => this.refresh()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  private run(id: string, arg?: Record<string, unknown>): void {
    const app = this.app as App;
    void app.commands.run(id, arg).catch((e) => app.fail(e));
  }

  toggle(): void {
    this.on = document.documentElement.classList.toggle('beeson-steps');
    if (!this.on) this.stop();
    this.ctx.layout();
    this.refresh();
  }

  get shown(): boolean {
    return this.on;
  }

  refresh(): void {
    this.late = this.dragging;
    if (this.dragging) return;
    const app = this.app;
    const m = this.on && app ? modelOf(app, this.ctx.slide()) : null;
    this.model = m;
    if (!m || !app) {
      this.key = '';
      this.rows = [];
      this.badges.replaceChildren();
      this.list.replaceChildren();
      this.play.disabled = true;
      return;
    }
    const { els, items, plan } = m;
    const at = (i: number) => stepAt(plan, i);
    const badges: HTMLElement[] = [];
    if (!this.playing) {
      els.forEach((el, i) => {
        if (at(i) < 0 || el.closest(`.${OFF}`)) return;
        const twin = m.twins?.get(el);
        const shown = twin && !el.getClientRects().length ? twin : el;
        let rect = shown.getBoundingClientRect();
        if (!rect.width && !rect.height) return;
        const line = m.lines[i];
        if (line) {
          const first = lineRect(line.code, Math.min(...linesOf(line.lines)));
          if (!first) return;
          const box = line.code.closest('pre')?.getBoundingClientRect() ?? rect;
          rect = new DOMRect(box.left, first.top + first.height / 2, 0, 0);
        }
        const badge = make('span', 'beeson-badge', String(at(i) + 1));
        badge.style.left = `${rect.left}px`;
        badge.style.top = `${rect.top}px`;
        (badge as HTMLElement & { owner?: Element }).owner = shown;
        badges.push(badge);
      });
    }
    this.badges.replaceChildren(...badges);
    const math = mathIn(m.slide);
    const described = els.map((el, i) => (m.lines[i] ? describeLines(m.lines[i] as LineStep) : describe(el, (formula) => math(formula)?.tex ?? null)));
    const effects = els.map((el) => effectOf(classesOf(app, el)).label);
    const free = freeParts(app, m.slide);
    const drawn = (el: Element) => `${imageOf(el)?.currentSrc ?? ''}|${el.querySelectorAll('mjx-container').length}`;
    const key = [app.pairing?.sections.findIndex((s) => s.live === m.slide), free && `${this.idOf(free.figure)}:${free.parts}`, JSON.stringify(plan), ...els.map((el, i) => `${this.idOf(el)}|${described[i].kind}|${described[i].text}|${effects[i]}|${items[i].final}|${m.kept[i]}|${drawn(el)}`)].join('\n');
    if (key !== this.key) {
      this.key = key;
      this.build(m, described, effects, free);
    }
    this.mark();
  }

  private build(m: Model, described: { kind: string; text: string }[], effects: string[], free: ReturnType<typeof freeParts>): void {
    const app = this.app as App;
    const { els, plan } = m;
    const focused = this.focused()?.el;
    this.rows = [];
    const box = (k: number, label: string): { step: HTMLElement; rows: HTMLElement; handle: HTMLElement } => {
      const step = make('div', k < 0 ? 'step still' : 'step');
      step.dataset.step = String(k);
      step.setAttribute('role', 'group');
      step.setAttribute('aria-label', label);
      const handle = make('div', 'handle');
      handle.title = label;
      if (k >= 0) handle.append(icon('grip', 16));
      handle.append(make('span', '', String(k + 1)));
      const rows = make('div');
      step.append(handle, rows);
      return { step, rows, handle };
    };
    const steps: HTMLElement[] = [];
    const host = free ? els.findIndex((el) => el.contains(free.figure)) : -1;
    const fill = (rows: HTMLElement, of: number[], k: number) => {
      for (const i of of) {
        rows.append(this.row(m, i, k, described[i], effects[i]));
        if (free && i === host) rows.append(...free.parts.map((part) => this.part(free.figure, part)));
      }
    };
    const rest = els.map((_, i) => i).filter((i) => stepAt(plan, i) < 0);
    if (rest.length) {
      const { step, rows } = box(-1, 'With the Slide');
      fill(rows, rest, -1);
      steps.push(step);
    }
    [...plan.groups, ...plan.finals.map((i) => [i])].forEach((g, k) => {
      const { step, rows, handle } = box(k, `Step ${k + 1}`);
      const sorted = [...g].sort((a, b) => a - b);
      fill(rows, sorted, k);
      const loose = this.rows.slice(-g.length).filter((r) => this.movable(m, r.i));
      handle.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        this.current = null;
        app.shownSteps.reveal(els[sorted[0]]);
        app.selection.set('elements', sorted.map((i) => (m.lines[i] ? (els[i].parentElement as Element) : els[i])));
        if (loose.length) this.lift(ev, loose);
      });
      steps.push(step);
    });
    this.list.replaceChildren(...steps);
    if (focused) this.rows.find((r) => r.el === focused)?.row.focus({ preventScroll: true });
    const was = this.current;
    this.current = was ? (this.rows.find((r) => r.i === was.i && r.el === was.el) ?? null) : null;
  }

  private focused(): Row | undefined {
    return this.rows.find((r) => r.row.contains(document.activeElement));
  }

  private movable(m: Model, i: number): boolean {
    return !m.locked[i] && !m.kept[i] && !m.els[i].matches(CHILD);
  }

  private row(m: Model, i: number, k: number, described: { kind: string; text: string }, effect: string): HTMLElement {
    const app = this.app as App;
    const el = m.els[i];
    const line = m.lines[i];
    const { kind, text } = described;
    const row = make('div', `row${this.movable(m, i) ? '' : ' fixed'}${el.matches(CHILD) ? ' tab' : ''}`);
    row.tabIndex = 0;
    row.title = text;
    row.setAttribute('aria-label', `${kind}${text ? `: ${text}` : ''}`);
    const picture = line ? icon('code', 18) : pictureOf(el);
    if (picture) row.append(picture);
    row.append(line ? make('span', 'text', text) : wordsOf(el, described));
    const now = k < 0 || line ? null : effectOf(classesOf(app, el)).id;
    const mark = k < 0 ? ['plus', 'Add Step'] : now === 'out' ? ['eye-off', effect] : now === 'play' ? ['play', effect] : m.plan.finals.includes(i) ? ['last', 'Show Last'] : null;
    const more = make('button', k >= 0 && mark ? 'more' : 'more quiet');
    const r: Row = { el, i, row, more };
    if (this.movable(m, i)) {
      more.type = 'button';
      more.tabIndex = -1;
      more.title = mark?.[1] ?? effect;
      more.setAttribute('aria-label', more.title);
      if (k >= 0) more.setAttribute('aria-haspopup', 'menu');
      more.append(icon(mark?.[0] ?? 'dots', 18));
      more.addEventListener('click', () => {
        if (k < 0) this.addStep(r);
        else if (menuOpen() && more.getAttribute('aria-expanded') === 'true') closeMenus();
        else this.openMenu(r, false);
      });
      row.append(more);
    }
    const target = line?.code.closest('pre') ?? el;
    const hover = (on: boolean) => {
      target.classList.toggle('beeson-hover', on);
      if (line && !this.playing) dimLines(on ? line.code : null, on ? line.lines : null);
    };
    row.addEventListener('pointerenter', () => this.dragging || hover(true));
    row.addEventListener('pointerleave', () => hover(false));
    row.addEventListener('pointerdown', (ev) => this.press(ev, r));
    row.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      if (!this.dragging && more.getAttribute('aria-expanded') !== 'true') this.openMenu(r, false);
    });
    this.rows.push(r);
    return row;
  }

  private part(figure: Element, part: string): HTMLElement {
    const row = make('div', 'row fixed nested');
    const more = make('button', 'more');
    more.type = 'button';
    more.title = 'Add Step';
    more.setAttribute('aria-label', more.title);
    more.append(icon('plus', 18));
    more.addEventListener('click', () => this.run('steps.part', { el: figure, part, to: 'last' }));
    row.append(icon('plot', 18), make('span', 'text', `Part ${part}`), more);
    return row;
  }

  private chosen(r: Row): Row[] {
    const m = this.model as Model;
    const all = this.rows.filter((x) => x.row.classList.contains('selected') && this.movable(m, x.i));
    return all.length > 1 && all.includes(r) ? all : [r];
  }

  private addStep(r: Row): void {
    const els = this.chosen(r).map((x) => x.el);
    const list = listOf(r.el);
    const items = list && this.app?.pairing?.elements.get(list)?.open ? listItems(list).filter((li) => !isKept(li)) : [];
    const whole = items.length === els.length && items.every((li) => els.includes(li));
    if (whole) this.run('steps.deliver', { el: list, by: 'item' });
    else this.run('steps.set', { els, to: 'last' });
  }

  private mark(): void {
    const app = this.app;
    if (!app) return;
    const sel = app.selection;
    const items = sel.kind === 'elements' || sel.kind === 'text' ? sel.items : [];
    const lines = this.model?.lines ?? [];
    const faces = (r: Row) => [r.el, this.model?.twins?.get(r.el)].filter((e): e is Element => !!e);
    const hit = new Set<Row>();
    for (const s of items) {
      const own = this.rows.filter((r) => faces(r).some((e) => s.contains(e)));
      const around = this.rows.filter((r) => !lines[r.i] && faces(r).some((e) => e.contains(s)));
      for (const r of own.length ? own : around.filter((r) => !around.some((x) => x !== r && r.el.contains(x.el)))) hit.add(r);
    }
    const cur = this.current && lines[this.current.i] && hit.has(this.current) ? this.current : null;
    let first: Row | null = null;
    for (const r of this.rows) {
      const on = hit.has(r) && (lines[r.i] ? r === cur : cur?.el.parentElement !== r.el);
      r.row.classList.toggle('selected', on);
      r.row.setAttribute('aria-selected', String(on));
      if (on && !first) first = r;
    }
    const faced = new Set([...hit].flatMap(faces));
    for (const b of this.badges.children) b.classList.toggle('on', faced.has((b as HTMLElement & { owner?: Element }).owner as Element));
    if (first && !this.dragging) first.row.scrollIntoView({ block: 'nearest' });
    const plan = this.model?.plan;
    this.play.disabled = !this.playing && !(plan && plan.groups.length + plan.finals.length && this.app?.commands.enabled('preview.steps'));
    this.setPlaying(!!this.playing);
  }

  private select(r: Row): void {
    this.current = r;
    const line = this.model?.lines[r.i];
    this.app?.shownSteps.reveal(r.el);
    this.app?.selection.set('elements', [line ? (r.el.parentElement as Element) : r.el]);
  }

  selectedStep(): number | null {
    const m = this.model;
    if (!this.on || !m) return null;
    const r = this.current?.row.classList.contains('selected') ? this.current : this.rows.find((r) => r.row.classList.contains('selected'));
    const k = r ? stepAt(m.plan, r.i) : -1;
    return k >= 0 ? k : null;
  }

  private openMenu(r: Row, keyboard: boolean): void {
    const app = this.app;
    const m = this.model;
    if (!app || !m || !this.movable(m, r.i)) return;
    const rows = this.chosen(r);
    if (rows.length < 2) this.select(r);
    const els = rows.map((x) => x.el);
    const at = stepAt(m.plan, r.i);
    const final = m.plan.finals.includes(r.i);
    const now = effectOf(classesOf(app, r.el)).id;
    const entry = (label: string, checked: boolean, id: string, arg: Record<string, unknown>): MenuItem => ({ label, checked, run: () => this.run(id, arg) });
    const effects = at < 0 ? [] : effectsFor(r.el).filter(([id]) => MENU_EFFECTS.includes(id));
    const around = listOf(r.el);
    const list = around && app.pairing?.elements.get(around)?.open ? around : null;
    const by = list && deliveryOf(app, list);
    const items: MenuItem[] = [
      ...effects.map(([effect, label]) => entry(label, now === effect, 'steps.effect', { els, effect })),
      { rule: true },
      {
        label: 'Step',
        value: at < 0 ? '' : String(at + 1),
        items: [
          entry('With the Slide', at < 0, 'steps.set', { els, to: null }),
          ...m.plan.groups.map((_, k) => ({ ...entry(`Step ${k + 1}`, at === k, 'steps.set', { els, to: k }), disabled: !fits(m, setStep(m.plan, r.i, k), r.i) })),
          { label: 'New Step', run: () => this.run('steps.set', { els, to: 'last' }) },
        ],
      },
      ...(at < 0 ? [] : [entry('Show Last', final, 'steps.final', { els, on: !final })]),
      { rule: true },
      ...(list ? deliveriesOf(list).map(([to, label]) => entry(label, by === to, 'steps.deliver', { el: list, by: to })) : []),
    ];
    openMenu(app, items, { anchor: r.more.getBoundingClientRect(), placement: 'below', owner: r.more, keyboard, label: 'Step', className: 'select' });
  }

  private press(ev: PointerEvent, r: Row): void {
    const app = this.app;
    const m = this.model;
    if (ev.button !== 0 || !app || !m) return;
    const touch = ev.pointerType === 'touch';
    if (!touch) ev.preventDefault();
    if (ev.target instanceof Element && ev.target.closest('.more')) return;
    const loose = this.movable(m, r.i);
    if (!touch) r.row.focus({ preventScroll: true });
    if ((ev.shiftKey || (app.platform === 'mac' ? ev.metaKey : ev.ctrlKey)) && !m.lines[r.i]) {
      const sel = app.selection;
      const twin = m.twins?.get(r.el);
      const held = twin && sel.items.includes(twin) && !sel.items.includes(r.el) ? twin : r.el;
      if (!ev.shiftKey) sel.toggle(held);
      else if (!sel.items.includes(held)) sel.add(r.el);
      this.current = r;
      return;
    }
    const rows = this.chosen(r);
    const waits = touch || rows.length > 1;
    if (!waits) this.select(r);
    if (loose || touch) this.lift(ev, loose ? rows : [], () => waits && this.select(r), touch);
  }

  private planWith(m: Model, rows: Row[], t: Exclude<Target, null>): Plan {
    const [first, ...others] = rows.map((r) => r.i).sort((a, b) => a - b);
    if (t.to === 'slide') return rows.reduce((p, r) => setStep(p, r.i, null), m.plan);
    const start = t.to === 'step' ? setStep(m.plan, first, t.k) : moveTo(m.plan, first, t.k);
    return others.reduce((p, i) => setStep(p, i, stepAt(p, first)), start);
  }

  private lift(ev: PointerEvent, picked: Row[], click?: () => void, hold = false): void {
    const list = this.list;
    const line = make('div', 'drop-line');
    const listeners = new AbortController();
    let m = this.model as Model;
    let rows = picked;
    let top = 0;
    let ghost: HTMLElement | null = null;
    let boxes: { el: HTMLElement; k: number; top: number; bottom: number }[] = [];
    let target: Target = null;
    const start = () => {
      m = this.model as Model;
      rows = picked.map((r) => this.rows.find((x) => x.i === r.i && x.el === r.el) ?? r);
      this.dragging = true;
      const lr = list.getBoundingClientRect();
      const from = rows[0].row.getBoundingClientRect();
      top = from.top - ev.clientY;
      boxes = [...list.querySelectorAll<HTMLElement>('.step')].map((el) => {
        const b = el.getBoundingClientRect();
        return { el, k: Number(el.dataset.step), top: b.top - lr.top + list.scrollTop, bottom: b.bottom - lr.top + list.scrollTop };
      });
      ghost = make('div', 'beeson-steps-ghost');
      ghost.style.left = `${from.left}px`;
      ghost.style.top = `${from.top}px`;
      ghost.style.width = `${from.width}px`;
      ghost.append(rows[0].row.cloneNode(true));
      if (rows.length > 1) ghost.append(make('span', 'count', String(rows.length)));
      document.body.append(ghost);
      line.hidden = true;
      list.append(line);
      list.classList.add('dragging');
      list.setPointerCapture(ev.pointerId);
      for (const r of rows) {
        r.row.classList.add('away');
        r.el.classList.remove('beeson-hover');
      }
    };
    const find = (y: number): { t: Target; at: number } => {
      const G = m.plan.groups.length;
      const still = boxes.find((b) => b.k < 0);
      if (still && y < still.bottom + 2) return { t: { to: 'slide' }, at: 0 };
      const steps = boxes.filter((b) => b.k >= 0);
      const over = steps.find((b) => b.k < G && y > b.top + EDGE && y < b.bottom - EDGE);
      if (over) return { t: { to: 'step', k: over.k }, at: 0 };
      const next = steps.findIndex((b) => y < (b.top + b.bottom) / 2);
      const before = (next < 0 ? steps.at(-1) : steps[next - 1])?.bottom ?? still?.bottom ?? (next < 0 ? 0 : steps[next].top - EDGE);
      const after = next < 0 ? before + EDGE : steps[next].top;
      return { t: { to: 'gap', k: Math.min(G, next < 0 ? G : steps[next].k) }, at: (before + after) / 2 };
    };
    const end = () => {
      clearTimeout(timer);
      listeners.abort();
      if (!ghost) return;
      ghost.remove();
      line.remove();
      list.classList.remove('dragging');
      for (const r of rows) r.row.classList.remove('away');
      for (const b of boxes) b.el.classList.remove('join');
      this.dragging = false;
      if (this.late) this.refresh();
    };
    const on = <K extends 'pointermove' | 'pointerup' | 'pointercancel' | 'keydown'>(type: K, fn: (e: WindowEventMap[K]) => void) => window.addEventListener(type, fn, { capture: true, signal: listeners.signal });
    const same = (fn: (e: PointerEvent) => void) => (e: PointerEvent) => e.pointerId === ev.pointerId && fn(e);
    on('pointermove', same((e) => {
      if (!ghost) {
        if (Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) < SLOP) return;
        if (hold) return end();
        start();
      }
      const lr = list.getBoundingClientRect();
      if (e.clientY < lr.top + 24) list.scrollTop -= 8;
      else if (e.clientY > lr.bottom - 24) list.scrollTop += 8;
      (ghost as unknown as HTMLElement).style.top = `${top + e.clientY}px`;
      const { t, at } = find(e.clientY - lr.top + list.scrollTop);
      const plan = t && this.planWith(m, rows, t);
      target = plan && fits(m, plan, rows[0].i) && !samePlan(placed(m, plan), m.plan) ? t : null;
      line.hidden = target?.to !== 'gap';
      line.style.top = `${at}px`;
      for (const b of boxes) b.el.classList.toggle('join', !!target && (target.to === 'step' ? b.k === target.k : target.to === 'slide' && b.k < 0));
    }));
    on('pointerup', same(() => {
      const lifted = !!ghost;
      end();
      if (!lifted) return click?.();
      const now = this.model;
      if (!target || !now || !samePlan(now.plan, m.plan) || now.els.length !== m.els.length || now.els.some((el, i) => el !== m.els[i])) return;
      const els = rows.map((r) => r.el);
      if (target.to === 'gap') this.run('steps.move', { els, gap: target.k });
      else this.run('steps.set', { els, to: target.to === 'slide' ? null : target.k });
    }));
    on('pointercancel', same(end));
    on('keydown', (e) => {
      if (e.key !== 'Escape' || !ghost) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      end();
    });
    const timer = hold && picked.length ? window.setTimeout(start, HOLD_MS) : 0;
  }

  private key_(ev: KeyboardEvent): void {
    const r = this.focused();
    if (!r || ev.altKey || ev.metaKey || ev.ctrlKey) return;
    const go = (to: number) => {
      const next = this.rows[Math.max(0, Math.min(this.rows.length - 1, to))];
      next.row.focus();
      this.select(next);
    };
    const i = this.rows.indexOf(r);
    if (ev.key === 'ArrowDown') go(i + 1);
    else if (ev.key === 'ArrowUp') go(i - 1);
    else if (ev.key === 'Home') go(0);
    else if (ev.key === 'End') go(this.rows.length - 1);
    else if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey)) this.openMenu(r, true);
    else if (ev.key === 'Delete' || ev.key === 'Backspace') {
      if (this.model && this.movable(this.model, r.i)) this.run('steps.set', { els: this.chosen(r).map((x) => x.el), to: null });
    } else return;
    ev.preventDefault();
    ev.stopPropagation();
  }

  private setPlaying(on: boolean): void {
    const from = on ? null : this.selectedStep();
    const label = on ? 'Stop' : from !== null ? `Play From Step ${from + 1}` : 'Preview Steps';
    if (this.play.title === label) return;
    this.play.replaceChildren(icon(on ? 'stop' : 'play', 16));
    this.play.title = label;
    this.play.setAttribute('aria-label', label);
  }

  get previewing(): boolean {
    return !!this.playing;
  }

  preview(from = 0): Promise<void> {
    if (this.playing) {
      this.stop();
      return Promise.resolve();
    }
    const slide = this.ctx.slide();
    if (!slide) return Promise.resolve();
    const raw = fragmentsOf(slide);
    const m = this.app ? modelOf(this.app, slide) : null;
    const at = raw.map((f) => {
      if (!f.el.classList.contains('fragment')) return f.step;
      const i = m ? indexIn(m, f.el) : -1;
      return m && i >= 0 && stepAt(m.plan, i) >= 0 ? stepAt(m.plan, i) + 1 : null;
    });
    const byModel = !!m && at.every((k) => k !== null);
    const stepped = byModel ? raw.map((f, j) => ({ ...f, step: at[j] as number })) : raw;
    const nextOf = (el: Element) => {
      const kin = childrenOf(el.parentElement as Element);
      return kin[kin.indexOf(el) + 1];
    };
    const frags = stepped.map((f) => (f.kind === 'span' && f.end !== Infinity ? { ...f, end: stepped.find((g) => g.el === nextOf(f.el))?.step ?? f.end } : f));
    const lines = byModel && m ? m.lines.flatMap((l, i) => (l ? [{ ...l, step: stepAt(m.plan, i) + 1 }] : [])) : [];
    if (!frags.length && !lines.length) return Promise.resolve();
    const html = document.documentElement;
    const last = Math.max(...frags.map((f) => f.step), ...lines.map((l) => l.step));
    const first = Math.max(0, Math.min(from, last - 1));
    const dim = (k: number) => {
      const reached = lines.filter((l) => l.step <= k);
      const l = reached.length ? reached.reduce((a, b) => (b.step > a.step ? b : a)) : lines[0];
      if (!l) return;
      dimLines(l.code, reached.length ? l.lines : (stepsOf(this.app as App, l.code).groups[0] ?? null));
    };
    const timers: number[] = [];
    const videos = stepVideos(slide);
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = () => {
        timers.forEach(clearTimeout);
        videos.stop();
        for (const f of frags) f.el.classList.remove('beeson-pv-off', 'beeson-pv-dim', 'beeson-pv-ghost');
        if (lines.length) dimLines(null, null);
        html.classList.remove('beeson-previewing');
        if (this.app) setPreview(this.app, 'steps', false);
        now(null);
        this.playing = null;
        this.setPlaying(false);
        window.removeEventListener('keydown', esc, true);
        (this.app?.shownSteps as ShownSteps | undefined)?.showLast();
        this.app?.invalidate('slide');
        resolve();
      };
    });
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finish();
    };
    const nested = (el: Element) => !!el.parentElement?.closest('.fragment');
    const stepOf = new Map(frags.map((f) => [fragmentIndex(f.el)?.trim(), f.step]));
    const held = (f: { el: Element; step: number }, k: number) => {
      const keep = f.el.getAttribute('data-keep');
      if (keep === null) return false;
      return /^\s*\d+\s*$/.test(keep) ? k <= (stepOf.get(keep.trim()) ?? Number(keep)) : k <= f.step + 1;
    };
    const now = (k: number | null) => {
      for (const step of this.list.querySelectorAll<HTMLElement>('.step')) step.classList.toggle('now', k !== null && k > 0 && step.dataset.step === String(k - 1));
    };
    const frame = (k: number, restored = false) => {
      now(byModel && !restored ? k : null);
      for (const f of frags) {
        const dims = f.el.classList.contains('semi-fade-out');
        const shown = dims || f.el.classList.contains('play') || shownAt(f, k);
        f.el.classList.toggle('beeson-pv-off', !shown);
        f.el.classList.toggle('beeson-pv-dim', shown && !dims && !restored && f.kind === 'in' && f.step < k && !nested(f.el) && !held(f, k) && !f.el.matches('.faint, video, :has(video)'));
        f.el.classList.toggle('beeson-pv-ghost', dims && f.step <= k);
      }
      if (restored) {
        if (lines.length) dimLines(null, null);
      } else dim(k);
      videos.update((v) => frags.every((f) => !f.el.contains(v) || shownAt(f, k)));
      html.dataset.previewStep = String(k);
    };
    showRange(slide, null);
    html.classList.add('beeson-previewing');
    if (this.app) setPreview(this.app, 'steps', true, () => finish());
    this.badges.replaceChildren();
    this.setPlaying(true);
    window.addEventListener('keydown', esc, true);
    frame(first);
    const delayAfter = (k: number) => {
      const ms = frags.filter((f) => f.step === k).map((f) => Number.parseInt(f.el.getAttribute(AUTOSLIDE) ?? '', 10)).find((v) => v > 0);
      return ms ?? STEP_MS;
    };
    let t = 0;
    for (let k = first + 1; k <= last; k++) {
      t += k > first + 1 ? delayAfter(k - 1) : STEP_MS;
      timers.push(window.setTimeout(() => frame(k), t));
    }
    timers.push(window.setTimeout(() => frame(last, true), t + STEP_MS));
    timers.push(window.setTimeout(() => finish(), t + STEP_MS + END_MS));
    this.playing = { stop: () => finish(), done };
    return done;
  }

  stop(): void {
    this.playing?.stop();
  }
}
