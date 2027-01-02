import type { Source } from './source.ts';

type Point = { x: number; y: number };
type Box = Point & { w: number; h: number };
export type Seat = { box: DOMRect; x: number; y: number; row: number; font: number };
type Part = { source: Source; outline: HTMLElement; seat: () => Seat; box: Box; row: number };

const clamp = (x: number, low: number, high: number) => Math.max(low, Math.min(high, x));
const HANDLE = Math.SQRT1_2;

export class Lens {
  owner: 'claude' | 'you' | null = null;
  readonly el: HTMLElement;
  private readonly code: HTMLElement;
  private readonly glass: HTMLElement;
  private readonly parts: Part[] = [];
  private readonly wake: () => void;
  radius = 170;
  private at: Point = { x: 0, y: 0 };
  private goal: Point = { x: 0, y: 0 };
  private size = 0;

  constructor(el: HTMLElement, wake: () => void) {
    this.el = el;
    this.wake = wake;
    this.code = el.querySelector('.code')!;
    this.glass = el.querySelector('.glass')!;
  }

  add(source: Source, seat: () => Seat) {
    const outline = document.createElement('div');
    outline.className = 'outline';
    this.code.append(outline, source.box);
    this.parts.push({ source, outline, seat, box: { x: 0, y: 0, w: 0, h: 0 }, row: 0 });
  }

  get held() {
    return this.parts.some(({ source }) => source.area === document.activeElement);
  }

  get center(): Point {
    return this.goal;
  }

  layout(width: number, height: number, compact: boolean) {
    this.radius = Math.round(compact ? Math.min(width * 0.34, height * 0.165) : Math.min(width * 0.135, height * 0.215));
    this.el.style.setProperty('--radius', `${this.radius}px`);
    const origin = this.el.parentElement!.getBoundingClientRect();
    for (const part of this.parts) {
      const { box, x, y, row, font } = part.seat(),
        { style } = part.source.box,
        left = x - origin.left,
        top = y - origin.top;
      Object.assign(style, { left: `${left}px`, top: `${top}px`, fontSize: `${font}px`, lineHeight: `${row}px` });
      Object.assign(part.outline.style, {
        left: `${box.left - origin.left}px`,
        top: `${box.top - origin.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
      });
      part.source.fit();
      part.row = row;
      part.box = { x: left, y: top, w: part.source.box.offsetWidth, h: part.source.box.offsetHeight };
    }
    this.wake();
  }

  spot(area: Element, offset?: number): Point | undefined {
    const part = this.parts.find(({ source }) => source.area === area);
    if (!part) return;
    const { x, y } = part.source.caret(offset);
    return { x: part.box.x + x, y: part.box.y + y + part.row / 2 };
  }

  open(owner: 'claude' | 'you', { x, y }: Point) {
    this.owner = owner;
    this.el.dataset.owner = owner;
    this.goal = { x, y };
    if (this.size < 0.02) this.at = { x, y };
    this.wake();
  }

  close() {
    this.owner = null;
    this.wake();
  }

  to(x: number, y: number) {
    this.goal = { x, y };
    this.wake();
  }

  covers(x: number, y: number) {
    const dx = x - this.at.x,
      dy = y - this.at.y,
      along = clamp((dx + dy) * HANDLE, 0, this.radius * 1.55);
    return this.owner !== null && (Math.hypot(dx, dy) < this.radius || Math.hypot(dx - along * HANDLE, dy - along * HANDLE) < 24);
  }

  write(x: number, y: number) {
    if (Math.hypot(x - this.at.x, y - this.at.y) > this.radius) return;
    const gap = ({ box }: Part) => Math.hypot(Math.max(box.x - x, 0, x - box.x - box.w), Math.max(box.y - y, 0, y - box.y - box.h)),
      { source, box } = this.parts.reduce((best, part) => (gap(part) < gap(best) ? part : best)),
      end = source.value.lastIndexOf('</'),
      offset = Math.min(source.offset(x - box.x, y - box.y), end < 0 ? Infinity : end);
    source.area.focus({ preventScroll: true });
    source.area.setSelectionRange(offset, offset);
  }

  follow(area: Element) {
    const spot = this.spot(area);
    if (spot && Math.hypot(spot.x - this.goal.x, spot.y - this.goal.y) > this.radius * 0.72) this.to(spot.x, spot.y);
  }

  frame(dt: number): boolean {
    const size = this.owner ? 1 : 0,
      dx = this.goal.x - this.at.x,
      dy = this.goal.y - this.at.y,
      pull = 1 - Math.exp(-dt / (this.owner === 'claude' ? 0.19 : this.held ? 0.09 : 0.035)),
      moving = Math.abs(dx) + Math.abs(dy) > 0.3,
      sizing = Math.abs(size - this.size) > 0.004;
    this.at = moving ? { x: this.at.x + dx * pull, y: this.at.y + dy * pull } : { ...this.goal };
    this.size = sizing ? this.size + (size - this.size) * (1 - Math.exp(-dt / 0.085)) : size;
    this.el.style.visibility = this.size ? 'inherit' : 'hidden';
    if (!this.size) return moving || sizing;
    const { x, y } = this.at;
    this.glass.style.transform = `translate(${x - this.radius}px, ${y - this.radius}px) scale(${this.size})`;
    this.code.style.clipPath = `circle(${this.radius * this.size + 0.5}px at ${x}px ${y}px)`;
    return moving || sizing;
  }
}
