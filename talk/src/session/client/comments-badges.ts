import type { Comments } from './comments.ts';
import { type CommentMark, commentMark } from './comment-mark.ts';
import { make, style } from './dom.ts';

const TAP = 7;
const SIZE = 20;

const CSS = `
.beeson-comment-badges { visibility: visible; }
.beeson-comment-badges[hidden] { display: none; }
.beeson-comment-badge { position: absolute; left: 0; top: 0; display: grid; place-items: center; width: ${SIZE}px; height: ${SIZE}px; padding: 0; border: 0; background: none; pointer-events: auto; cursor: pointer; }
.beeson-comment-badge .beeson-comment-mark { width: 26px; height: 26px; margin: -3px; }
.beeson-comment-badge .count { font-size: 11px; }
.beeson-comment-badge::after { content: ''; position: absolute; inset: -${TAP}px; }
.beeson-comment-badge:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: 4px; border-radius: 6px; }
.beeson-edit-nav .row .frame .beeson-comment-mark { position: absolute; left: -10px; top: -9px; z-index: 1; margin: 0; pointer-events: none; }
html.beeson-history .beeson-comment-badges, html.beeson-history .beeson-edit-nav .beeson-comment-mark { display: none; }
`;

const KEY = 'beeson-comment-badges';
type Badge = { button: HTMLButtonElement; mark: CommentMark };
type Box = { target: Element; slide: boolean; selected: boolean; x: number; y: number; out: [number, number] | null; badge: Badge };

export class Badges {
  readonly layer = make('div', 'beeson-badges beeson-comment-badges');
  shown = true;
  private boxes: Box[] = [];
  private frame = 0;
  private readonly rows = new Map<Element, CommentMark>();
  private readonly comments: Comments;
  private readonly open: (target: Element) => void;

  constructor(comments: Comments, open: (target: Element) => void) {
    this.comments = comments;
    this.open = open;
    style('badges', CSS);
    try {
      this.shown = localStorage.getItem(KEY) !== '0';
    } catch {}
    this.layer.hidden = !this.shown;
    document.body.append(this.layer);
    const app = comments.client.app;
    app.onRefresh(['content', 'selection', 'slide', 'structure', 'live'], () => this.schedule());
    app.listen('slide', () => this.schedule());
    app.listen('resize', () => this.place());
    comments.client.on('applied', () => this.schedule());
    comments.client.on('tex', () => this.schedule());
  }

  toggle(): void {
    this.shown = !this.shown;
    this.layer.hidden = !this.shown;
    try {
      localStorage.setItem(KEY, this.shown ? '1' : '0');
    } catch {}
    this.schedule();
  }

  schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.measure();
    });
  }

  private groups(): Map<Element, { n: number; unread: boolean; slide: boolean }> {
    const places = this.comments.places();
    const groups = new Map<Element, { n: number; unread: boolean; slide: boolean }>();
    for (const t of this.comments.threads.values()) {
      const p = places.get(t.id);
      const target = p?.el ?? p?.slide;
      if (t.resolved || !target) continue;
      const g = groups.get(target) ?? { n: 0, unread: false, slide: !p!.el };
      g.n++;
      g.unread ||= this.comments.unread(t);
      groups.set(target, g);
    }
    return groups;
  }

  private measure(): void {
    const groups = this.groups();
    this.counts(groups);
    const app = this.comments.client.app;
    const current = app.current();
    const here = current ? [...groups].filter(([target]) => current.contains(target)) : [];
    if (!this.shown || !here.length || app.state !== 'loaded' || document.documentElement.classList.contains('beeson-history')) {
      this.layer.replaceChildren();
      this.boxes = [];
      return;
    }
    const { origin, scale } = app.stage;
    const old = new Map(this.boxes.map((b) => [b.target, b.badge]));
    const boxes: Box[] = [];
    for (const [target, g] of here) {
      const r = target.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      const deg = target instanceof HTMLElement ? parseFloat(target.style.rotate) || 0 : 0;
      let x = r.right;
      let y = r.top;
      let out: [number, number] | null = null;
      if (deg) {
        const a = (deg * Math.PI) / 180;
        const w = ((target as HTMLElement).offsetWidth * scale) / 2;
        const h = ((target as HTMLElement).offsetHeight * scale) / 2;
        x = (r.left + r.right) / 2 + w * Math.cos(a) + h * Math.sin(a);
        y = (r.top + r.bottom) / 2 + w * Math.sin(a) - h * Math.cos(a);
        out = [(Math.cos(a) + Math.sin(a)) / Math.SQRT2, (Math.sin(a) - Math.cos(a)) / Math.SQRT2];
      }
      const badge = old.get(target) ?? this.badge(target);
      const label = `${g.n} ${g.n === 1 ? 'thread' : 'threads'}${g.unread ? ', unread' : ''}`;
      badge.mark.set(g.n, g.unread);
      badge.button.setAttribute('aria-label', label);
      badge.button.title = label;
      const sel = app.selection;
      const selected = sel.kind === 'elements' ? sel.has(target) : sel.kind === 'text' && target.contains(sel.items[0]);
      boxes.push({ target, slide: g.slide, selected, x: (x - origin.x) / scale, y: (y - origin.y) / scale, out, badge });
    }
    this.boxes = boxes;
    this.layer.replaceChildren(...boxes.map((b) => b.badge.button));
    this.place();
  }

  private badge(target: Element): Badge {
    const b = make('button', 'beeson-comment-badge');
    const mark = commentMark(this.comments.client, true);
    b.type = 'button';
    b.tabIndex = -1;
    b.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.open(target);
    });
    b.append(mark.el);
    return { button: b, mark };
  }

  private place(): void {
    if (!this.boxes.length) return;
    const stage = this.comments.client.app.stage;
    const { origin: o, scale: s, viewport: v } = stage;
    const bottom = v.bottom - SIZE - 2;
    const at = this.boxes.map((b) => {
      const gap = b.selected ? 18 : 4;
      let left = b.slide ? o.x + b.x * s - SIZE - 6 : o.x + b.x * s + gap;
      let top = b.slide ? o.y + b.y * s + 6 : o.y + b.y * s - 4 - SIZE;
      if (b.out) {
        const [dx, dy] = b.out;
        const far = gap * Math.SQRT2 + ((Math.abs(dx) + Math.abs(dy)) * SIZE) / 2;
        left = o.x + b.x * s + dx * far - SIZE / 2;
        top = o.y + b.y * s + dy * far - SIZE / 2;
      }
      return { b, left: Math.max(v.left + 2, Math.min(left, v.right - SIZE - 2)), top: Math.max(v.top + 2, Math.min(top, bottom)) };
    });
    const gap = 2 * TAP;
    at.sort((p, q) => p.top - q.top);
    for (let k = 0; k < at.length; k++) {
      const { b, left } = at[k];
      let { top } = at[k];
      for (let j = 0; j < k; j++) {
        const p = at[j];
        if (left < p.left + SIZE + gap && p.left < left + SIZE + gap && top < p.top + SIZE + gap) top = p.top + SIZE + gap;
      }
      at[k].top = top = Math.min(top, bottom);
      b.badge.button.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    }
  }

  private counts(groups: Map<Element, { n: number; unread: boolean }>): void {
    const per = new Map<Element, { n: number; unread: boolean }>();
    const kept = new Set<Element>();
    for (const [target, g] of groups) {
      const slide = target.closest('section') ?? target;
      const c = per.get(slide) ?? { n: 0, unread: false };
      c.n += g.n;
      c.unread ||= g.unread;
      per.set(slide, c);
    }
    for (const [slide, c] of per) {
      const frame = this.comments.client.shell.comments.row(slide)?.querySelector('.frame');
      if (!frame) continue;
      let mark = this.rows.get(frame);
      if (!mark) this.rows.set(frame, (mark = commentMark(this.comments.client, true)));
      if (mark.el.parentElement !== frame) {
        mark.el.setAttribute('aria-hidden', 'true');
        frame.append(mark.el);
      }
      mark.set(c.n, c.unread);
      kept.add(frame);
    }
    for (const [frame, mark] of this.rows) {
      if (kept.has(frame)) continue;
      mark.el.remove();
      this.rows.delete(frame);
    }
  }
}
