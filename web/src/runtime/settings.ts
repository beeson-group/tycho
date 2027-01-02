import { icon } from './icons.js';
import { switchCss } from './inputs.js';
import { placePopup } from './popup.js';
import { partStyle } from './tokens.js';

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

const SWITCHES = 'tycho-settings-switches';

const CSS = `
:host { display: inline-block; vertical-align: middle; }
:host([hidden]) { display: none; }
.open { display: grid; place-items: center; box-sizing: border-box; width: 28px; height: 28px; margin: 0; padding: 0; border: 1px solid var(--line);
  border-radius: 4px; background: var(--surface); color: var(--fg); font: inherit; cursor: pointer; touch-action: manipulation; }
.open:hover { background: var(--raised); }
.open[aria-expanded="true"] { color: var(--highlight); border-color: var(--highlight); }
svg.i { width: 16px; height: 16px; }
.popup { position: fixed; z-index: 1000; box-sizing: border-box; width: max-content; overflow-y: auto; overscroll-behavior: contain; padding: 12px;
  border: 1px solid var(--line); border-radius: 6px; background: var(--bg); box-shadow: 0 8px 24px rgb(0 0 0 / 0.25); }
.popup[hidden] { display: none; }
::slotted(label) { display: flex; align-items: center; gap: 8px; min-height: 28px; font-size: 13px; line-height: 1.4; cursor: pointer; }
@media (pointer: coarse) { ::slotted(label) { min-height: 44px; } }
`;

/**
 * The display settings of a page, `<tycho-settings>`, opened from one button with the icon of a cog. The controls that a page puts in the element are shown in
 * a popup below the button, over the page. The popup is closed with the button, by a press outside, and by Escape.
 */
export class TychoSettingsElement extends Base {
  private readonly button: HTMLButtonElement;
  private readonly popup: HTMLDivElement;
  private listening: AbortController | null = null;

  constructor() {
    super();
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.name = 'settings';
    this.button.className = 'open';
    this.button.title = 'Settings';
    this.button.setAttribute('part', 'button');
    this.button.setAttribute('aria-label', 'Settings');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.append(icon('settings'));
    this.popup = document.createElement('div');
    this.popup.className = 'popup';
    this.popup.setAttribute('role', 'group');
    this.popup.setAttribute('aria-label', 'Settings');
    this.popup.hidden = true;
    this.popup.append(document.createElement('slot'));
    this.attachShadow({ mode: 'open' }).append(partStyle(CSS), this.button, this.popup);
    this.button.addEventListener('click', () => (this.isOpen ? this.close() : this.open()));
  }

  /** Whether the settings are open. */
  get isOpen(): boolean {
    return !this.popup.hidden;
  }

  /** Opens the settings below the button, aligned to its right edge. */
  open(): void {
    if (this.isOpen) return;
    this.popup.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.place();
    this.listening = new AbortController();
    const { signal } = this.listening;
    const outside = (event: Event) => {
      if (!event.composedPath().includes(this)) this.close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      this.close();
      this.button.focus();
    };
    const moved = (event: Event) => {
      if (event.target !== this.popup) this.place();
    };
    document.addEventListener('pointerdown', outside, { capture: true, signal });
    document.addEventListener('keydown', escape, { signal });
    window.addEventListener('resize', moved, { signal });
    window.addEventListener('scroll', moved, { capture: true, passive: true, signal });
  }

  /** Closes the settings. */
  close(): void {
    this.popup.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
    this.listening?.abort();
    this.listening = null;
  }

  connectedCallback(): void {
    const root = this.getRootNode() as Document | ShadowRoot;
    if (root.getElementById(SWITCHES) !== null) return;
    const style = document.createElement('style');
    style.id = SWITCHES;
    style.textContent = switchCss('tycho-settings input[type=checkbox]');
    (root instanceof Document ? root.head : root).append(style);
  }

  disconnectedCallback(): void {
    this.close();
  }

  private place(): void {
    const { scrollTop } = this.popup;
    placePopup(this.popup, this.button, true);
    this.popup.scrollTop = scrollTop;
  }
}
