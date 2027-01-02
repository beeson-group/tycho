import type { Client } from './client.ts';
import { make, style } from './dom.ts';

const CSS = `
.beeson-edit-nav .beeson-session-switch { flex: none; display: flex; box-sizing: border-box; height: calc(var(--ed-switch-row) - 10px); margin: 8px 8px 2px; padding: 2px; border-radius: 7px; background: var(--ed-pressed); }
.beeson-edit-nav .beeson-session-switch[hidden] { display: none; }
.beeson-edit-nav .beeson-session-switch button { flex: 1; min-width: 0; padding: 3px 0; border: 0; border-radius: 5px; background: transparent; color: var(--ed-text); font: 500 12px/1.3 var(--ed-font); cursor: default; }
.beeson-edit-nav .beeson-session-switch button[aria-pressed="true"] { background: var(--ed-segment); box-shadow: 0 0.5px 2px rgba(0, 0, 0, 0.2); }
.beeson-edit-nav .beeson-session-switch button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: 1px; }
.beeson-edit-nav.beeson-session-files > :not(.beeson-session-switch) { visibility: hidden; }
`;

export type Rect = { x: number; y: number; width: number; height: number };

export class Column {
  readonly switcher = make('div', 'beeson-session-switch');
  private readonly nav: Client['app']['nav'];
  private readonly buttons: [HTMLButtonElement, boolean][];
  private readonly changed: () => void;
  private readonly poster = !!document.body.dataset.paper;
  files = false;
  sheet = false;

  constructor(client: Client, changed: () => void) {
    style('column', CSS);
    this.nav = client.app.nav;
    this.changed = changed;
    this.switcher.setAttribute('role', 'group');
    this.switcher.setAttribute('aria-label', 'Show');
    this.buttons = [
      [make('button', '', 'Slides'), false],
      [make('button', '', 'Files'), true],
    ];
    if (this.poster) this.buttons.shift();
    for (const [button, on] of this.buttons) {
      button.type = 'button';
      button.addEventListener('click', () => this.show(on));
      this.switcher.append(button);
    }
    this.nav.pane.prepend(this.switcher);
  }

  start(): void {
    this.show(false);
    const watch = new ResizeObserver(this.changed);
    watch.observe(this.nav.pane);
    watch.observe(document.documentElement);
  }

  show(on: boolean): void {
    this.files = on;
    this.nav.pane.classList.toggle('beeson-session-files', on);
    for (const [button, files] of this.buttons) button.setAttribute('aria-pressed', String(files === on));
    if (on ? !this.nav.shown && !this.sheet : this.poster && this.nav.shown) this.nav.toggle();
    this.changed();
  }

  rects(): { rect: Rect; main: Rect } | null {
    const { pane } = this.nav;
    if (!pane.getClientRects().length || this.switcher.hidden) return null;
    const box = pane.getBoundingClientRect();
    const top = this.switcher.getBoundingClientRect().bottom;
    return {
      rect: { x: box.left + pane.clientLeft, y: top, width: pane.clientWidth, height: Math.max(0, box.bottom - top) },
      main: { x: box.right, y: box.top, width: Math.max(0, document.documentElement.clientWidth - box.right), height: box.height },
    };
  }
}
