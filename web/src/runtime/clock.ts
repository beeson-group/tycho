import { icon } from './icons.js';
import { partStyle } from './tokens.js';

/** The detail of the event `tycho-play` of a {@link TychoClockElement} and of a `<tycho-viewer>`, with the state asked for by the press. */
export interface PlayDetail {
  playing: boolean;
}

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

const CSS = `
:host { display: flex; align-items: center; gap: 4px; min-width: 0; }
:host([hidden]) { display: none; }
button { width: 28px; height: 28px; flex: none; display: inline-grid; place-items: center; padding: 0; border: 0; border-radius: 6px; background: none;
  color: var(--fg); cursor: pointer; }
@media (hover: hover) { button:hover:enabled { background: var(--raised); } }
button:focus-visible, input:focus-visible { outline: 2px solid var(--fg); outline-offset: 1px; }
:host([playing]) button { color: var(--accent); }
button svg { width: 16px; height: 16px; }
input { flex: 1 1 auto; width: auto; min-width: 0; height: 18px; margin: 0 6px; -webkit-appearance: none; appearance: none; background: none; cursor: pointer; }
input::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: linear-gradient(to right, var(--fg) var(--p, 0%), var(--track) var(--p, 0%)); }
input::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 14px; height: 14px; margin-top: -5px; border: 0; border-radius: 50%;
  background: var(--fg); box-shadow: 0 0 0 2px var(--bg); }
input::-moz-range-track { height: 4px; border-radius: 2px; background: var(--track); }
input::-moz-range-progress { height: 4px; border-radius: 2px; background: var(--fg); }
input::-moz-range-thumb { width: 14px; height: 14px; border: 0; border-radius: 50%; background: var(--fg); box-shadow: 0 0 0 2px var(--bg); }
@media (pointer: coarse) { input { height: 28px; } }
:host([disabled]) button, :host([disabled]) input { opacity: 0.45; cursor: default; }
`;

/**
 * The class of the `<tycho-clock>` element, the Play button and the scrubber of a clock, on a viewer and on the catalog. The clock is
 * played and paused with the button. Its frame is shown and set with the scrubber, a range input over the frames, which is drawn in the
 * foreground color on every page.
 *
 * The element does not play a clock. A press of the button fires the event `tycho-play`, a `CustomEvent` with a {@link PlayDetail}, and
 * a drag of the scrubber fires events `input`, each a `CustomEvent` with the frame as its detail. In return, the page plays, pauses, or
 * seeks, and sets {@link TychoClockElement.playing} and {@link TychoClockElement.value}. The events bubble and are not composed.
 *
 * @example
 * ```js
 * const clock = document.createElement('tycho-clock');
 * clock.max = frames - 1;
 * clock.addEventListener('tycho-play', (e) => (e.detail.playing ? viewer.play() : viewer.pause()));
 * clock.addEventListener('input', (e) => viewer.seek((e.detail / frames) * seconds));
 * bar.append(clock);
 * ```
 */
export class TychoClockElement extends Base {
  static readonly observedAttributes = ['disabled', 'playing'];

  private readonly button: HTMLButtonElement;
  private readonly scrub: HTMLInputElement;
  private hint = '';

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.name = 'play';
    this.button.addEventListener('click', () => {
      this.dispatchEvent(new CustomEvent<PlayDetail>('tycho-play', { detail: { playing: !this.playing }, bubbles: true }));
    });
    this.scrub = document.createElement('input');
    this.scrub.type = 'range';
    this.scrub.name = 'scrub';
    this.scrub.min = '0';
    this.scrub.max = '1';
    this.scrub.step = '1';
    this.scrub.value = '0';
    this.scrub.setAttribute('aria-label', 'Frame');
    this.scrub.addEventListener('input', (e) => {
      e.stopPropagation();
      this.fill();
      this.dispatchEvent(new CustomEvent<number>('input', { detail: this.value, bubbles: true }));
    });
    this.scrub.addEventListener('change', (e) => e.stopPropagation());
    root.append(partStyle(CSS), this.button, this.scrub);
    this.sync();
  }

  attributeChangedCallback(): void {
    this.sync();
  }

  /** The last frame, i.e. the value of the scrubber at its right end. */
  get max(): number {
    return Number(this.scrub.max);
  }
  set max(frame: number) {
    this.scrub.max = String(Math.max(1, Math.floor(frame)));
    this.fill();
  }

  /** The frame shown by the scrubber, from 0. */
  get value(): number {
    return Number(this.scrub.value);
  }
  set value(frame: number) {
    const text = String(Math.round(frame));
    if (this.scrub.value === text) return;
    this.scrub.value = text;
    this.fill();
  }

  /** The accessible name of the scrubber, `Frame` unless set. */
  get label(): string {
    return this.scrub.getAttribute('aria-label') ?? '';
  }
  set label(text: string) {
    this.scrub.setAttribute('aria-label', text);
  }

  /** The text written after Play or Pause in the name of the button, e.g. ` (k)` for the key that plays the clock. */
  get keyHint(): string {
    return this.hint;
  }
  set keyHint(text: string) {
    this.hint = text;
    this.sync();
  }

  /** Whether Pause is shown on the button, i.e. the clock plays. The attribute is `playing`. */
  get playing(): boolean {
    return this.hasAttribute('playing');
  }
  set playing(on: boolean) {
    this.toggleAttribute('playing', on);
  }

  /** Whether the button and the scrubber are disabled, e.g. while there is nothing to play. The attribute is `disabled`. */
  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }
  set disabled(on: boolean) {
    this.toggleAttribute('disabled', on);
  }

  private sync(): void {
    const on = this.playing;
    const label = `${on ? 'Pause' : 'Play'}${this.hint}`;
    if (this.button.getAttribute('aria-label') !== label) {
      this.button.replaceChildren(icon(on ? 'pause' : 'play'));
      this.button.setAttribute('aria-label', label);
      this.button.title = label;
    }
    this.button.disabled = this.disabled;
    this.scrub.disabled = this.disabled;
  }

  private fill(): void {
    const span = Number(this.scrub.max) - Number(this.scrub.min);
    this.scrub.style.setProperty('--p', `${span > 0 ? (100 * (Number(this.scrub.value) - Number(this.scrub.min))) / span : 0}%`);
  }
}

export function defineClock(): void {
  if (typeof customElements !== 'undefined' && !customElements.get('tycho-clock')) customElements.define('tycho-clock', TychoClockElement);
}

declare global {
  interface HTMLElementTagNameMap {
    'tycho-clock': TychoClockElement;
  }
}
