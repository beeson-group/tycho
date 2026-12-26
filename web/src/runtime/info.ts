import { icon } from './icons.js';
import { plainLabel, writeLabel } from './math.js';
import { partStyle } from './tokens.js';

const TIP_ID = 'tycho-tip';
const MARGIN = 8;
const OFFSET = 6;

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

const TIP_CSS = `
:host { position: fixed; left: 0; top: 0; z-index: 2147483000; box-sizing: border-box; max-width: min(288px, calc(100vw - ${2 * MARGIN}px)); margin: 0;
  padding: 6px 9px; border-radius: 4px; background: var(--fg); color: var(--bg); font-size: 12px; line-height: 1.4; white-space: pre-line;
  pointer-events: none; }
:host([hidden]) { display: none; }
`;

export class TychoTipElement extends Base {
  connectedCallback(): void {
    if (this.shadowRoot !== null) return;
    this.attachShadow({ mode: 'open' }).append(partStyle(TIP_CSS), document.createElement('slot'));
  }
}

const anchors = new WeakSet<Element>();
let bubble: HTMLElement | null = null;
let shown: HTMLElement | null = null;
let watcher: MutationObserver | null = null;
let seen: IntersectionObserver | null = null;

function tipBubble(): HTMLElement {
  if (bubble === null) {
    bubble = document.createElement('tycho-tip');
    bubble.id = TIP_ID;
    bubble.setAttribute('role', 'tooltip');
    bubble.hidden = true;
  }
  if (!bubble.isConnected) document.body.append(bubble);
  return bubble;
}

function anchorOf(event: Event): HTMLElement | null {
  for (const node of event.composedPath()) if (node instanceof Element && anchors.has(node)) return node as HTMLElement;
  return null;
}

function place(anchor: HTMLElement): void {
  const tip = tipBubble();
  tip.style.left = '0px';
  tip.style.top = '0px';
  const box = anchor.getBoundingClientRect();
  const { width, height } = tip.getBoundingClientRect();
  const right = document.documentElement.clientWidth;
  const left = Math.max(MARGIN, Math.min(box.left + box.width / 2 - width / 2, right - width - MARGIN));
  const below = box.bottom + OFFSET;
  const above = box.top - OFFSET - height;
  const top = below + height > innerHeight - MARGIN && above >= MARGIN ? above : below;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

const untapped = new WeakSet<HTMLElement>();

function show(anchor: HTMLElement): void {
  const text = anchor.dataset.tip ?? '';
  if (text === '') return hide();
  const tip = tipBubble();
  writeLabel(tip, text);
  tip.hidden = false;
  if (shown !== anchor) {
    shown = anchor;
    watcher?.disconnect();
    watcher = new MutationObserver((records) => {
      if (shown !== anchor) return;
      if (!anchor.isConnected || records.some((r) => r.attributeName === 'data-tip' && r.oldValue !== anchor.getAttribute('data-tip'))) hide();
      else place(anchor);
    });
    watcher.observe(anchor, { attributes: true, attributeOldValue: true, attributeFilter: ['data-tip', 'style', 'class'] });
    if (anchor.parentNode !== null) watcher.observe(anchor.parentNode, { childList: true });
    seen?.disconnect();
    seen = new IntersectionObserver(([entry]) => shown === anchor && entry?.isIntersecting === false && hide());
    seen.observe(anchor);
  }
  place(anchor);
}

function hide(): void {
  shown = null;
  watcher?.disconnect();
  watcher = null;
  seen?.disconnect();
  seen = null;
  if (bubble !== null) bubble.hidden = true;
}

function follow(): void {
  if (shown === null) return;
  const { top, bottom } = shown.getBoundingClientRect();
  if (!shown.isConnected || bottom <= 0 || top >= innerHeight) hide();
  else place(shown);
}

let listening = false;

function listen(): void {
  if (listening) return;
  listening = true;
  const hovered = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    const anchor = anchorOf(e);
    if (anchor === shown || (e.movementX === 0 && e.movementY === 0 && shown?.matches(':focus-within'))) return;
    if (anchor === null) {
      if (shown !== null) hide();
    } else show(anchor);
  };
  document.addEventListener('pointerover', hovered);
  document.addEventListener('pointermove', hovered, { passive: true });
  document.documentElement.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && hide());
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (anchorOf(e) === null) hide();
    },
    true,
  );
  document.addEventListener('click', (e) => {
    const anchor = anchorOf(e);
    if (anchor === null) return;
    if (untapped.has(anchor)) return hide();
    const touched = (e as PointerEvent).pointerType !== undefined && (e as PointerEvent).pointerType !== 'mouse';
    if (shown === anchor && touched) hide();
    else show(anchor);
  });
  document.addEventListener('focusin', (e) => {
    const anchor = anchorOf(e);
    const focused = e.composedPath()[0];
    if (anchor !== null && focused instanceof Element && focused.matches(':focus-visible')) show(anchor);
  });
  document.addEventListener('focusout', (e) => {
    if (anchorOf(e) !== null && anchorOf(e) === shown) hide();
  });
  document.addEventListener('keydown', (e) => e.key === 'Escape' && hide());
  document.addEventListener('scroll', follow, { capture: true, passive: true });
  addEventListener('resize', follow);
}

/**
 * Attaches the tooltip of the info icon to the element `element`, e.g. to the mark of a bifurcation on a chart. The tooltip is opened by a
 * hover of the mouse over the element, by the focus of the keyboard, and by a tap, and it is closed by Escape, by a second tap, and by a
 * tap elsewhere. With `options.tap` false, a click or a tap on the element closes its tooltip and never opens it. It is placed below the element, or above it when the space below is too small, at least 8 px inside the window.
 *
 * The text of the tooltip is `text`, or the attribute `data-tip` of the element when `text` is not given. It is kept in `data-tip`, and
 * a page changes it there. An open tooltip is closed when its text changes, when the element is removed, and when the element is scrolled
 * out of the window or out of a scrolling box. It follows the element when the element is moved, the page is scrolled, or the window is
 * resized. One tooltip is shown at a time, as the element `<tycho-tip>` with the
 * id `tycho-tip`, which the attribute `aria-describedby` of the element names.
 *
 * @example
 * ```js
 * const mark = document.createElement('button');
 * mark.setAttribute('aria-label', 'Period doubling');
 * tycho.attachTip(mark, 'Period doubling at member 41');
 * ```
 */
export function attachTip(element: HTMLElement, text?: string, options: { tap?: boolean } = {}): void {
  if (text !== undefined) element.dataset.tip = text;
  if (options.tap === false) untapped.add(element);
  else untapped.delete(element);
  if (document.body !== null) tipBubble();
  if (!anchors.has(element)) {
    anchors.add(element);
    if (element.getRootNode() === document || !element.isConnected) element.setAttribute('aria-describedby', TIP_ID);
  }
  if (shown === element) show(element);
  listen();
}

const INFO_CSS = `
:host { display: inline-grid; flex: none; vertical-align: middle; width: 24px; height: 24px; }
button { position: relative; display: grid; place-items: center; width: 100%; height: 100%; margin: 0; padding: 0; border: 0; border-radius: 50%;
  background: none; color: var(--dim); font: inherit; cursor: help; }
button:hover, button:focus-visible { color: var(--fg); }
button:focus-visible { outline: 2px solid var(--highlight); outline-offset: -2px; }
svg { width: 15px; height: 15px; }
@media (pointer: coarse) { button::after { content: ""; position: absolute; inset: -6px; } }
`;

/**
 * The class of the `<tycho-info>` element, an info icon, i.e. a circled "i", whose tooltip explains the label beside it. The text of the
 * tooltip is the attribute `text`, and the accessible name of the icon is the attribute `label`, "About" by default, e.g. "About the
 * period". The tooltip is the one of {@link attachTip}, which is opened by a hover, by the focus of the keyboard, and by a tap.
 *
 * @example
 * ```js
 * const info = document.createElement('tycho-info');
 * info.setAttribute('text', 'The integral of motion of the CR3BP.');
 * info.setAttribute('label', 'About the Jacobi constant');
 * label.append(info);
 * ```
 */
export class TychoInfoElement extends Base {
  private button: HTMLButtonElement | null = null;

  static get observedAttributes(): string[] {
    return ['text', 'label'];
  }

  /** The text of the tooltip, i.e. the attribute `text`. */
  get text(): string {
    return this.getAttribute('text') ?? '';
  }

  set text(value: string) {
    this.setAttribute('text', value);
  }

  connectedCallback(): void {
    if (this.button === null) {
      const button = document.createElement('button');
      button.type = 'button';
      button.append(icon('info'));
      this.attachShadow({ mode: 'open' }).append(partStyle(INFO_CSS), button);
      this.button = button;
    }
    this.update();
    attachTip(this, this.text);
  }

  attributeChangedCallback(): void {
    this.update();
    if (this.button !== null) attachTip(this, this.text);
  }

  private update(): void {
    if (this.button === null) return;
    this.button.setAttribute('aria-label', plainLabel(this.getAttribute('label') ?? 'About'));
    this.button.setAttribute('aria-description', plainLabel(this.text));
  }
}
