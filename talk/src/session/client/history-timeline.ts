import type { Client } from './client.ts';
import { bdi, make } from './dom.ts';
import type { HistoryHost } from './history.ts';
import { entriesOf, keyOf, type Point } from './history-types.ts';
import { dayLabel, personOf, slidesText, timeOf, whenOf } from './labels.ts';

export const TIMELINE_CSS = `
.beeson-session-history .timeline { position: relative; display: flex; flex-direction: column; padding: 4px 0 16px; }
.beeson-session-history h3 { margin: 0; padding: 12px 14px 4px; color: var(--ed-muted); font: 500 12px/18px var(--ed-font); }
.beeson-session-history .point::before { content: ''; position: absolute; z-index: 1; left: 21px; top: 29px; bottom: -3px; width: 1.5px; background: var(--ed-control-line); pointer-events: none; }
.beeson-session-history .point.end::before { bottom: auto; height: 7px; }
.beeson-session-history .point { position: relative; display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; align-items: start; column-gap: 10px; box-sizing: border-box; width: 100%; min-height: 36px; margin: 0; padding: 7px 14px; border: 0; background: transparent; text-align: left; }
.beeson-session-history .point.marked { min-height: 52px; }
.beeson-session-history .point:hover { background: var(--ed-hover); }
.beeson-session-history .point[aria-current="true"] { background: var(--ed-pressed); }
.beeson-session-history .point .mark { position: relative; display: grid; place-items: center; width: 16px; height: 16px; margin-top: 1px; }
.beeson-session-history .point .mark > :is(.beeson-session-disc, .beeson-agent-logo) { width: 16px; height: 16px; box-shadow: 0 0 0 2px var(--ed-panel), 0 0 0 3px var(--ed-control-line); }
.beeson-session-history .point .mark .beeson-agent-glyph { width: 10px; height: 10px; }
.beeson-session-history .point .mark .owner { position: absolute; right: -4px; bottom: -4px; width: 7px; height: 7px; border-radius: 50%; background: var(--tone); box-shadow: 0 0 0 1.5px var(--ed-panel); }
.beeson-session-history .point .mark svg { color: var(--ed-muted); }
.beeson-session-history .point .mark .small { width: 5px; height: 5px; border-radius: 50%; background: var(--ed-control-line); }
.beeson-session-history .fold[aria-expanded="true"] .mark svg { transform: rotate(90deg); }
.beeson-session-history .point .text { display: flex; flex-direction: column; min-width: 0; line-height: 18px; }
.beeson-session-history .point .what { font-weight: 600; overflow-wrap: anywhere; }
.beeson-session-history .point:not(.marked) .what { color: var(--ed-muted); font-weight: 400; font-variant-numeric: tabular-nums; }
.beeson-session-history .point .sub, .beeson-session-history .point .right { color: var(--ed-muted); line-height: 18px; font-variant-numeric: tabular-nums; }
.beeson-session-history .point .right { width: max-content; max-width: 130px; min-height: 18px; text-align: right; }
.beeson-session-history .point.marked .right { min-width: 14px; }
.beeson-session-history .point .right svg { display: block; margin: 1px 0 0; color: var(--ed-muted); }
.beeson-session-history .empty { margin: 8px 14px; color: var(--ed-muted); }
`;

const HALF = /\s?[AP]M$/i;

export function rangeOf(from: number, to: number): string {
  const [a, b] = [timeOf(from), timeOf(to)];
  if (a === b) return b;
  const half = HALF.exec(b)?.[0];
  return `${half && a.endsWith(half) ? a.slice(0, -half.length) : a} to ${b}`;
}

export class Timeline {
  readonly el = make('div', 'timeline');
  private readonly opened = new Set<string>();
  private shown = '';
  private nodes = new Map<string, { sign: string; el: HTMLElement }>();
  private readonly client: Client;
  private readonly host: HistoryHost;
  private readonly choose: (p: Point) => void;

  constructor(client: Client, host: HistoryHost, choose: (p: Point) => void) {
    this.client = client;
    this.host = host;
    this.choose = choose;
  }

  render(points: Point[], selected: string | null, note: string | null): void {
    const entries = entriesOf(points);
    for (const e of entries) if (e.kind === 'fold' && selected && e.points.some((p) => keyOf(p) === selected)) this.opened.add(e.key);
    const { known, people, color } = this.client;
    const signature = JSON.stringify([entries.map((e) => (e.kind === 'day' ? dayLabel(e.time) : e)), selected, note, [...this.opened], known, people.map((p) => [p.person, p.name, p.color]), color]);
    if (signature === this.shown) return;
    this.shown = signature;
    const list = this.el.parentElement;
    const scroller = list && getComputedStyle(list).overflowY === 'visible' ? list.parentElement : list;
    const top = scroller?.getBoundingClientRect().top ?? 0;
    const first = scroller && scroller.scrollTop > 0 ? [...this.el.querySelectorAll<HTMLElement>('[data-key]')].find((el) => el.getBoundingClientRect().bottom > top) : undefined;
    const was = first && { key: first.dataset.key!, top: first.getBoundingClientRect().top };
    const focused = this.el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
    const kept = new Map<string, { sign: string; el: HTMLElement }>();
    const nodes: HTMLElement[] = [];
    const add = (key: string, sign: unknown, make: () => HTMLElement) => {
      const text = JSON.stringify(sign);
      const was = this.nodes.get(key);
      const entry = was?.sign === text ? was : { sign: text, el: make() };
      kept.set(key, entry);
      nodes.push(entry.el);
    };
    const row = (p: Point) => {
      const key = keyOf(p);
      const was = p.version?.restored;
      const who = [...new Set([p.person, ...(p.version?.authors ?? [])])].map((id) => id && this.known({ ...p, person: id }) && personOf(this.client, id));
      add(key, [p, key === selected, was && whenOf(this.timeOfVersion(was) ?? 0), who], () => this.row(p, selected));
    };
    if (note !== null) add('note', note, () => make('p', 'empty', note));
    for (const e of entries) {
      if (e.kind === 'day') add(e.key, dayLabel(e.time), () => this.keyed(make('h3', 'day', dayLabel(e.time)), e.key));
      else if (e.kind === 'mark') row(e.point);
      else {
        const open = this.opened.has(e.key);
        add(e.key, [e.points.length, e.points[0].time, e.points[e.points.length - 1].time, open], () => this.fold(e.key, e.points, open));
        if (open) e.points.forEach(row);
      }
    }
    this.nodes = kept;
    nodes.forEach((n, i) => n.classList.toggle('end', !nodes[i + 1]?.classList.contains('point')));
    const used = new Set<Node>(nodes);
    for (const el of [...this.el.children]) if (!used.has(el)) el.remove();
    let next = this.el.firstChild;
    for (const n of nodes) {
      if (n === next) next = next.nextSibling;
      else this.el.insertBefore(n, next);
    }
    const at = (key: string) => this.el.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
    if (focused && (document.activeElement as HTMLElement | null)?.dataset.key !== focused) at(focused)?.focus({ preventScroll: true });
    const now = was && at(was.key);
    if (now) scroller!.scrollTop += now.getBoundingClientRect().top - was.top;
  }

  private keyed<T extends HTMLElement>(el: T, key: string): T {
    el.dataset.key = key;
    return el;
  }

  private button(className: string, key: string, mark: Node, title: Node, sub: string, right: Node | string): HTMLButtonElement {
    const b = this.keyed(make('button', `point ${className}`), key);
    b.type = 'button';
    const [box, text, end] = [make('span', 'mark'), make('span', 'text'), make('span', 'right')];
    box.append(mark);
    const name = make('span', 'what');
    name.append(title);
    text.append(name);
    if (sub) text.append(make('span', 'sub', sub));
    end.append(right);
    b.append(box, text, end);
    return b;
  }

  private fold(key: string, points: Point[], open: boolean): HTMLButtonElement {
    const text = `${points.length} ${points.length === 1 ? 'version' : 'versions'}`;
    const b = this.button('fold', key, this.client.shell.icon('chevron-right', 12), document.createTextNode(text), '', rangeOf(points[points.length - 1].time, points[0].time));
    b.setAttribute('aria-expanded', String(open));
    b.addEventListener('click', () => {
      if (!this.opened.delete(key)) this.opened.add(key);
      b.dispatchEvent(new CustomEvent('fold', { bubbles: true }));
    });
    return b;
  }

  private row(p: Point, selected: string | null): HTMLButtonElement {
    const key = keyOf(p);
    let right: Node | string = '';
    if (p.up) {
      const arrow = this.client.shell.icon('arrow-up', 14);
      arrow.setAttribute('aria-label', 'Not pushed');
      right = arrow;
    } else if (!p.marked) right = slidesText(p.version?.slides ?? []);
    const title = p.marked ? bdi(p.title) : document.createTextNode(timeOf(p.time));
    const b = this.button(p.marked ? 'marked' : 'version', key, this.markOf(p), title, p.marked ? timeOf(p.time) : this.madeBy(p), right);
    b.setAttribute('aria-current', String(key === selected));
    const by = this.nameOf(p);
    if (p.marked && by) b.title = by;
    b.addEventListener('click', () => this.choose(p));
    return b;
  }

  nameOf(p: Point): string {
    return p.agent ? (p.version?.origin?.model ?? p.agent) : (this.known(p) && personOf(this.client, p.person!)?.name) || p.name || (p.person ? 'Someone' : '');
  }

  private known(p: Point): boolean {
    return [...this.client.known, ...this.client.people].some((k) => k.person === p.person);
  }

  private madeBy(p: Point): string {
    if (p.kind === 'commit') return p.title;
    const v = p.version!;
    if (v.start) return 'Start of the history';
    if (v.restored) {
      const was = this.timeOfVersion(v.restored);
      return was === null ? 'Restored an earlier version' : `Restored the version of ${whenOf(was)}`;
    }
    if (p.agent) return this.nameOf(p);
    const names = v.authors.map((a) => personOf(this.client, a)?.name ?? 'Changed in index.html outside the editor');
    return [...new Set(names)].join(', ');
  }

  timeOfVersion: (id: string) => number | null = () => null;

  private markOf(p: Point): Node {
    if (!p.marked) return make('span', 'small');
    if (p.agent) {
      const box = document.createDocumentFragment();
      const dot = make('span', 'owner');
      dot.style.setProperty('--tone', (this.known(p) && personOf(this.client, p.person!)?.color) || 'var(--ed-muted)');
      box.append(this.host.logo(p.agent), dot);
      return box;
    }
    return this.known(p) ? this.host.disc(this.client, p.person!, 16) : this.host.disc(this.client, '', 16, p.name);
  }
}
