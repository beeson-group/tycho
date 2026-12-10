import { partStyle } from './tokens.js';

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;
const STEP = 16;
const HIT = 12;
const HIT_COARSE = 28;
const SNAP = 48;

const CSS = `
:host { display: block; position: relative; z-index: 2; flex: none; box-sizing: border-box; outline: none; touch-action: none; user-select: none; -webkit-user-select: none; }
:host([hidden]), :host([removed]) { display: none; }
:host(:not([orientation=horizontal])) { width: 0; align-self: stretch; }
:host([orientation=horizontal]) { height: 0; justify-self: stretch; }
.hit { position: absolute; touch-action: none; }
:host(:not([orientation=horizontal])) .hit { top: 0; bottom: 0; left: ${-HIT / 2}px; width: ${HIT}px; cursor: col-resize; }
:host([orientation=horizontal]) .hit { left: 0; right: 0; top: ${-HIT / 2}px; height: ${HIT}px; cursor: row-resize; }
.line { position: absolute; inset: 0; margin: auto; background: var(--highlight); opacity: 0; }
:host(:not([orientation=horizontal])) .line { width: 2px; }
:host([orientation=horizontal]) .line { height: 2px; }
@media (hover: hover) { .hit:hover .line { opacity: var(--tycho-divider-active, 1); } }
:host(:focus-visible) .line { opacity: 1; }
:host([dragged]) .line { opacity: var(--tycho-divider-active, 1); }
@media (pointer: coarse) {
  :host(:not([orientation=horizontal])) .hit { left: ${-HIT_COARSE / 2}px; width: ${HIT_COARSE}px; }
  :host([orientation=horizontal]) .hit { top: ${-HIT_COARSE / 2}px; height: ${HIT_COARSE}px; }
}
`;

const number = (text: string | null, fallback: number) => {
  const v = text === null || text === '' ? NaN : Number(text);
  return Number.isFinite(v) ? v : fallback;
};

/**
 * The class of the `<tycho-divider>` element, a bar that is dragged, or moved with the arrow keys, to set a length of a page, e.g. the
 * width of a column or the height of a row of panels. The neighbors of the bar are laid out by the page. The length, in pixels, is
 * written as the custom property named by the attribute `property` on {@link TychoDividerElement.target}, by default the parent of the
 * bar, and the page reads this property in its own layout.
 *
 * A bar is `vertical`, between two parts side by side, or `horizontal`, below or between parts, as set by the attribute `orientation`.
 * The length is the one of the part before the bar, i.e. to its left or above it, or with `side="after"` the one of the part after it.
 * The attributes `min`, `max`, and `default` are lengths in pixels. The length is clamped to `[min, max]`, also when the page changes
 * either bound, e.g. after a resize of the window. Home and a double click set the length back to `default`.
 *
 * The bar is laid out with a width of zero, or a height of zero when horizontal, and is placed by the page on the edge between the two
 * parts. A pointer is caught within 12 px around this edge, and within 28 px on a touch screen. During a drag, the property is written
 * at most once per frame, and each write fires an `input` event. The end of a drag, a key, and a double click fire a `change` event.
 * Both are a `CustomEvent` with the length as its detail, and they bubble and are not composed.
 *
 * With `collapsible="end"`, a drag shrinks the part after the bar below its least length, down to nothing. Its least length is `min`
 * with `side="after"`, and `extent` less `max` otherwise. The part is removed when the drag is released, or loses its capture, with the
 * part shorter than half of its least length, or than 48 px when its least length is under 96 px. The length goes back to the one before
 * the drag, the attribute `removed` is set, the bar is hidden, and `tycho-panel-removed` fires. A release with a longer part, below its
 * least length, sets the length back to its bound. A cancelled drag puts back the length from before the drag. Setting {@link TychoDividerElement.removed} to false shows the bar again at
 * its length and fires `tycho-panel-added`. Both events bubble and are composed. The page hides and shows the part.
 *
 * @example
 * ```js
 * const divider = document.createElement('tycho-divider');
 * Object.assign(divider, { min: 360, max: 800, default: 520 });
 * divider.setAttribute('side', 'after');
 * divider.setAttribute('property', '--side');
 * page.append(divider);
 * ```
 */
export class TychoDividerElement extends Base {
  static readonly observedAttributes = ['min', 'max', 'default', 'orientation', 'property'];

  private length = NaN;
  private frame = 0;
  private held: HTMLElement | null = null;
  private dragging = false;

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    const hit = document.createElement('div');
    hit.className = 'hit';
    const line = document.createElement('div');
    line.className = 'line';
    hit.append(line);
    root.append(partStyle(CSS), hit);
    hit.addEventListener('pointerdown', (e) => this.press(e, hit));
    hit.addEventListener('dblclick', () => this.settle(this.default));
    this.addEventListener('keydown', (e) => this.key(e));
  }

  /** The element on which the custom property is written, by default the parent of the bar. */
  get target(): HTMLElement | null {
    return this.held ?? this.parentElement;
  }

  set target(element: HTMLElement | null) {
    this.held = element;
    this.write();
  }

  /** The least length, in pixels, by default 0. */
  get min(): number {
    return number(this.getAttribute('min'), 0);
  }

  set min(v: number) {
    this.setAttribute('min', String(v));
  }

  /** The greatest length, in pixels, by default unbounded. */
  get max(): number {
    return Math.max(this.min, number(this.getAttribute('max'), Infinity));
  }

  set max(v: number) {
    this.setAttribute('max', String(v));
  }

  /** The length at the start, set back by Home and a double click, in pixels, by default `min`. */
  get default(): number {
    return number(this.getAttribute('default'), this.min);
  }

  set default(v: number) {
    this.setAttribute('default', String(v));
  }

  /** The length, in pixels, at which the part after the bar has no room left, by default unbounded. Read only with `collapsible="end"`. */
  get extent(): number {
    return number(this.getAttribute('extent'), Infinity);
  }

  set extent(v: number) {
    this.setAttribute('extent', String(v));
  }

  /** Whether the part after the bar is removed. Setting it fires `tycho-panel-removed` or `tycho-panel-added` when it changes. */
  get removed(): boolean {
    return this.hasAttribute('removed');
  }

  set removed(v: boolean) {
    if (v === this.removed) return;
    this.toggleAttribute('removed', v);
    this.dispatchEvent(new CustomEvent(v ? 'tycho-panel-removed' : 'tycho-panel-added', { detail: this.value, bubbles: true, composed: true }));
  }

  /** The length, in pixels, clamped to `[min, max]`. A length set by the page is written to the custom property without an event. */
  get value(): number {
    return Number.isFinite(this.length) ? this.length : this.clamp(this.default);
  }

  set value(v: number) {
    this.length = this.clamp(v);
    this.write();
  }

  connectedCallback(): void {
    this.setAttribute('role', 'separator');
    if (!this.hasAttribute('tabindex')) this.tabIndex = 0;
    if (!this.hasAttribute('aria-label')) this.setAttribute('aria-label', 'Resize');
    this.sync();
  }

  attributeChangedCallback(name: string, before: string | null, after: string | null): void {
    if (before === after || !this.isConnected) return;
    if (name === 'property' && before !== null) this.target?.style.removeProperty(before);
    this.sync();
  }

  private get vertical(): boolean {
    return this.getAttribute('orientation') !== 'horizontal';
  }

  private get sign(): number {
    return this.getAttribute('side') === 'after' ? -1 : 1;
  }

  private get collapsible(): boolean {
    return this.getAttribute('collapsible') === 'end';
  }

  private clamp(v: number): number {
    const free = this.dragging && this.collapsible;
    const lo = free && this.sign < 0 ? 0 : this.min;
    const hi = free && this.sign > 0 && Number.isFinite(this.extent) ? Math.max(this.max, this.extent - 1) : this.max;
    return Math.round(Math.min(Math.max(v, lo), hi));
  }

  private endLength(length: number): number {
    return this.sign > 0 ? this.extent - length : length;
  }

  private sync(): void {
    this.setAttribute('aria-orientation', this.vertical ? 'vertical' : 'horizontal');
    this.length = this.clamp(Number.isFinite(this.length) ? this.length : this.default);
    this.write();
  }

  private write(): void {
    const value = this.value;
    this.setAttribute('aria-valuenow', String(value));
    this.setAttribute('aria-valuemin', String(this.min));
    if (Number.isFinite(this.max)) this.setAttribute('aria-valuemax', String(this.max));
    else this.removeAttribute('aria-valuemax');
    const property = this.getAttribute('property');
    const text = `${value}px`;
    if (property && this.target && this.target.style.getPropertyValue(property) !== text) this.target.style.setProperty(property, text);
  }

  private fire(type: 'input' | 'change'): void {
    this.dispatchEvent(new CustomEvent(type, { detail: this.value, bubbles: true }));
  }

  private settle(v: number): void {
    const before = this.value;
    this.value = v;
    if (this.value !== before) this.fire('input');
    this.fire('change');
  }

  private key(e: KeyboardEvent): void {
    const toward: Record<string, number> = this.vertical ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 };
    const step = toward[e.key];
    if (step === undefined && e.key !== 'Home') return;
    e.preventDefault();
    e.stopPropagation();
    this.settle(step === undefined ? this.default : this.value + this.sign * step * STEP);
  }

  private press(e: PointerEvent, hit: HTMLElement): void {
    if (e.button !== 0) return;
    hit.setPointerCapture(e.pointerId);
    this.toggleAttribute('dragged', true);
    this.dragging = true;
    const from = this.value;
    const at = (p: PointerEvent) => (this.vertical ? p.clientX : p.clientY);
    const start = at(e);
    let wanted = from;
    const move = (p: PointerEvent) => {
      wanted = from + this.sign * (at(p) - start);
      this.frame ||= requestAnimationFrame(() => {
        this.frame = 0;
        const before = this.value;
        this.value = wanted;
        if (this.value !== before) this.fire('input');
      });
    };
    const ends = ['pointerup', 'pointercancel', 'lostpointercapture'] as const;
    const end = (e: PointerEvent) => {
      hit.removeEventListener('pointermove', move);
      for (const t of ends) hit.removeEventListener(t, end);
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.removeAttribute('dragged');
      this.dragging = false;
      if (e.type === 'pointercancel') return this.settle(from);
      const least = this.endLength(this.sign > 0 ? this.max : this.min);
      if (!this.collapsible || this.endLength(wanted) >= Math.max(SNAP, least / 2)) return this.settle(wanted);
      const dragged = this.value;
      this.value = from;
      if (this.value !== dragged) this.fire('input');
      this.removed = true;
    };
    hit.addEventListener('pointermove', move);
    for (const t of ends) hit.addEventListener(t, end);
  }
}

export function defineDivider(): void {
  if (typeof customElements !== 'undefined' && !customElements.get('tycho-divider')) customElements.define('tycho-divider', TychoDividerElement);
}

declare global {
  interface HTMLElementTagNameMap {
    'tycho-divider': TychoDividerElement;
  }
}
