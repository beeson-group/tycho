import { icon, type IconName } from './icons.js';
import { defineSlider, type SliderColormap, type TychoSliderElement } from './slider.js';
import { partStyle } from './tokens.js';

/** The detail of the events `input` and `change` of a {@link TychoMemberStripElement}, with the index of the member, from 0. */
export interface MemberDetail {
  index: number;
}

const RESERVED_DIGITS = 4;
const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

const CSS = `
:host { display: flex; align-items: center; gap: 4px; min-width: 0; font-size: 12px; --step: 28px; }
:host([hidden]) { display: none; }
button, ::slotted(button) { display: grid; place-items: center; flex: none; box-sizing: border-box; width: var(--step); height: var(--step); padding: 0;
  border: 1px solid var(--line); border-radius: 4px; background: var(--surface); color: var(--fg); cursor: pointer; font: inherit; }
button:hover:enabled, ::slotted(button:hover:enabled) { background: var(--raised); }
button:disabled, ::slotted(button:disabled) { color: var(--dim); cursor: default; opacity: 0.55; }
button:focus-visible, ::slotted(button:focus-visible) { outline: 2px solid var(--interaction); outline-offset: -2px; }
svg.i { width: 16px; height: 16px; }
tycho-slider { flex: 1; min-width: 56px; }
.count { flex: none; width: calc((2 * var(--digits) + 11) * 1ch); color: var(--dim); white-space: pre; text-align: right;
  font-variant-numeric: lining-nums tabular-nums; }
@media (max-width: 360px) {
  .count { width: calc((2 * var(--digits) + 4) * 1ch); }
  .word { display: none; }
}
`;

/**
 * The class of the `<tycho-member-strip>` element, the one strip with which a member of a family is chosen, on the catalog and on the
 * tools. Its parts are the buttons Previous and Next, a slider over the members, and the count `member n of N`, shortened to `n of N` on a
 * phone narrower than 361 px. A press on an end of the slider goes to the first or the last member. The number n is padded with zeros to
 * the digits of N, and the count is given the width of a family of up to 9999 members, so that it keeps its width while the member changes.
 *
 * A page puts buttons of its own at the two ends of the strip, before Previous and after Next, as children with the attribute `slot` set
 * to `start` or `end`. They are drawn in the style of Previous and Next, and the page handles their presses.
 *
 * Events `input` are fired while the member changes, and an event `change` when a member is committed by a button, a drag, or a key.
 * Each event is a `CustomEvent` with a {@link MemberDetail}. A member set through {@link TychoMemberStripElement.value} does not fire an
 * event.
 *
 * @example
 * ```js
 * const strip = document.createElement('tycho-member-strip');
 * strip.count = family.length;
 * strip.value = 0;
 * strip.addEventListener('input', (e) => show(family[e.detail.index]));
 * card.append(strip);
 * ```
 *
 * @example
 * ```html
 * <tycho-member-strip>
 *   <button type="button" slot="start" aria-label="Continue before the first member">…</button>
 *   <button type="button" slot="end" aria-label="Continue past the last member">…</button>
 * </tycho-member-strip>
 * ```
 */
export class TychoMemberStripElement extends Base {
  static readonly observedAttributes = ['disabled'];

  private _count = 0;
  private _value = 0;
  private readonly slider: TychoSliderElement;
  private readonly buttons: Record<'previous' | 'next', HTMLButtonElement>;
  private readonly countEl: HTMLSpanElement;
  private readonly word = document.createElement('span');
  private readonly numbers = document.createTextNode('');

  constructor() {
    super();
    defineSlider();
    const root = this.attachShadow({ mode: 'open' });
    const button = (name: string, glyph: IconName, label: string, to: () => number) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.name = name;
      b.title = label;
      b.setAttribute('aria-label', label);
      b.appendChild(icon(glyph));
      b.addEventListener('click', () => this.go(to(), true));
      return b;
    };
    this.buttons = {
      previous: button('previous', 'chevronLeft', 'Previous member', () => this._value - 1),
      next: button('next', 'chevronRight', 'Next member', () => this._value + 1),
    };
    this.slider = document.createElement('tycho-slider') as TychoSliderElement;
    this.slider.setAttribute('compact', '');
    this.slider.label = 'Member';
    this.slider.step = 1;
    this.slider.format = (v) => this.ordinal(v);
    this.slider.addEventListener('input', (e) => {
      e.stopPropagation();
      this.go(this.slider.value, false);
    });
    this.slider.addEventListener('change', (e) => {
      e.stopPropagation();
      this.go(this.slider.value, true);
    });
    this.countEl = document.createElement('span');
    this.countEl.className = 'count';
    this.countEl.setAttribute('aria-live', 'off');
    this.word.className = 'word';
    this.countEl.append(this.word, this.numbers);
    const slot = (name: string) => {
      const s = document.createElement('slot');
      s.name = name;
      return s;
    };
    root.append(partStyle(CSS), slot('start'), this.buttons.previous, this.slider, this.buttons.next, slot('end'), this.countEl);
    this.sync();
  }

  attributeChangedCallback(): void {
    this.sync();
  }

  /** The count of members, N. */
  get count(): number {
    return this._count;
  }
  set count(n: number) {
    this._count = Math.max(0, Math.floor(n));
    this._value = Math.min(this._value, Math.max(0, this._count - 1));
    this.sync();
  }

  /** The index of the current member, from 0. */
  get value(): number {
    return this._value;
  }
  set value(index: number) {
    this._value = Math.min(Math.max(0, Math.round(index)), Math.max(0, this._count - 1));
    this.sync();
  }

  /** The colormap of the track of the slider, e.g. the colors of the members in their order, or `null` for one color. See {@link TychoSliderElement.colormap}. */
  get colormap(): SliderColormap | null {
    return this.slider.colormap;
  }
  set colormap(map: SliderColormap | null) {
    this.slider.colormap = map;
  }

  /** Whether the strip is disabled, e.g. while a family is continued. The attribute is `disabled`. */
  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }
  set disabled(on: boolean) {
    this.toggleAttribute('disabled', on);
  }

  private ordinal(index: number): string {
    const digits = String(Math.max(1, this._count)).length;
    return String(Math.round(index) + 1).padStart(digits, '0');
  }

  private go(index: number, commit: boolean): void {
    const next = Math.min(Math.max(0, Math.round(index)), Math.max(0, this._count - 1));
    const moved = next !== this._value;
    this._value = next;
    this.sync();
    if (moved) this.dispatchEvent(new CustomEvent<MemberDetail>('input', { detail: { index: next }, bubbles: true, composed: true }));
    if (commit) this.dispatchEvent(new CustomEvent<MemberDetail>('change', { detail: { index: next }, bubbles: true, composed: true }));
  }

  private sync(): void {
    const n = this._count;
    const off = this.disabled || n < 2;
    this.slider.max = Math.max(1, n - 1);
    this.slider.value = this._value;
    this.slider.toggleAttribute('disabled', off);
    this.buttons.previous.disabled = off || this._value === 0;
    this.buttons.next.disabled = off || this._value >= n - 1;
    const digits = Math.max(RESERVED_DIGITS, String(n).length);
    if (this.countEl.style.getPropertyValue('--digits') !== String(digits)) this.countEl.style.setProperty('--digits', String(digits));
    const text = n === 0 ? '' : `${this.ordinal(this._value)} of ${n}`;
    if (this.numbers.data !== text) this.numbers.data = text;
    const word = n === 0 ? '' : 'member ';
    if (this.word.textContent !== word) this.word.textContent = word;
  }
}
