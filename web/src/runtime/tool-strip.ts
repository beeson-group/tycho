import { icon, type IconName } from './icons.js';
import { attachTip } from './info.js';
import { partStyle } from './tokens.js';

/** A tool of the tool strip, given to {@link TychoToolStripElement.addTool}. */
export interface ToolDef {
  /** The identifier of the tool, sent back in the event `tycho-tool`. */
  id: string;
  /** The icon of the tool, a name of `tycho.icon` or an `<svg>` of the page. */
  icon: IconName | SVGElement;
  /** The label of the tool, used as its accessible name and its tooltip. */
  label: string;
  /** `toggle` for a tool that is switched on and off, and `action` for a tool that acts once per press, by default `action`. */
  kind?: 'toggle' | 'action';
  /** The group of the tool, by default `page`. Two groups are separated by a rule. The groups of a page follow the built-in tools, each new group after the others. */
  group?: string;
  /** Whether a toggle is switched on. */
  pressed?: boolean;
  /** Whether the tool is disabled. */
  disabled?: boolean;
}

/** The detail of the event `tycho-tool`, with the identifier of the tool and, for a toggle, its state after the press. */
export interface ToolDetail {
  id: string;
  pressed: boolean | null;
}

interface Tool {
  button: HTMLButtonElement;
  kind: 'toggle' | 'action';
  group: string;
}

interface Held {
  builtIn: Set<string>;
  disabledByPage: Set<string>;
  disabledByViewer: Set<string>;
}

const held = new WeakMap<TychoToolStripElement, Held>();

function heldBy(strip: TychoToolStripElement): Held {
  let h = held.get(strip);
  if (h === undefined) held.set(strip, (h = { builtIn: new Set(), disabledByPage: new Set(), disabledByViewer: new Set() }));
  return h;
}

function mark(ids: Set<string>, id: string, on: boolean): void {
  if (on) ids.add(id);
  else ids.delete(id);
}

function applyDisabled(strip: TychoToolStripElement, id: string): void {
  const button = strip.button(id);
  const h = heldBy(strip);
  const off = h.disabledByPage.has(id) || h.disabledByViewer.has(id);
  if (button !== null && button.disabled !== off) button.disabled = off;
}

export function addBuiltInTool(strip: TychoToolStripElement, def: ToolDef): void {
  heldBy(strip).builtIn.add(def.id);
  strip.addTool(def);
}

export function setDisabledByViewer(strip: TychoToolStripElement, id: string, disabled: boolean): void {
  mark(heldBy(strip).disabledByViewer, id, disabled);
  applyDisabled(strip, id);
}

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;
const BUTTON = 28;
const GAP = 3;
const FRAME = 8;
export const ONE_ROW_STRIP_PX = BUTTON + FRAME;

const CSS = `
:host { display: grid; grid-auto-flow: column; grid-template-rows: repeat(auto-fit, ${BUTTON}px); gap: ${GAP}px; box-sizing: border-box; width: max-content;
  padding: 3px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); }
:host([hidden]) { display: none; }
button { position: relative; display: grid; place-items: center; box-sizing: border-box; width: ${BUTTON}px; height: ${BUTTON}px; margin: 0; padding: 0; border: 0;
  border-radius: 4px; background: none; color: var(--fg); font: inherit; cursor: pointer; touch-action: manipulation; }
button[hidden] { display: none; }
@media (hover: hover) { button:hover:not(:disabled) { background: var(--raised); } }
button:disabled { color: var(--dim); opacity: 0.45; cursor: default; }
button[aria-pressed="true"] { color: var(--interaction); }
button:focus-visible { outline: 2px solid var(--interaction); outline-offset: -2px; }
button.first::before { content: ""; position: absolute; left: 6px; right: 6px; top: -${GAP / 2 + 1}px; height: 1px; background: var(--line); pointer-events: none; }
svg { width: 16px; height: 16px; pointer-events: none; }
`;

/**
 * The class of the `<tycho-tool-strip>` element, one column of tool buttons. The strip of a viewer is placed in its top left panel, and it is
 * returned by {@link TychoViewerElement.toolStrip} with the built-in tools named by the attribute `tools` of the viewer. A page adds tools of
 * its own with {@link addTool}.
 *
 * A press of a tool sends the event `tycho-tool` with a {@link ToolDetail}. The event bubbles out of the shadow root and can be cancelled. A
 * toggle is switched before the event, and it is switched back when the event is cancelled. The built-in action of a tool of the viewer is
 * run after the event, unless the event is cancelled. A switched-on toggle is displayed in the color of interaction, `--tycho-interaction`. The
 * label of each tool is shown as its tooltip, the one of {@link attachTip}.
 *
 * @example
 * ```js
 * const strip = viewer.toolStrip;
 * strip.addTool({ id: 'grid', icon: 'table', label: 'Grid', kind: 'toggle' });
 * viewer.addEventListener('tycho-tool', (event) => {
 *   if (event.detail.id === 'grid') showGrid(event.detail.pressed);
 *   if (event.detail.id === 'clear') {
 *     event.preventDefault();
 *     clearEverything();
 *   }
 * });
 * ```
 */
export class TychoToolStripElement extends Base {
  /** The action of a built-in tool, run after the event `tycho-tool` unless the event is cancelled. The viewer sets it for its own strip. */
  defaultAction: ((detail: ToolDetail) => void) | null = null;

  private readonly root: ShadowRoot;
  private readonly tools = new Map<string, Tool>();
  private groups: string[] = [];
  private fitHeight: number | null = null;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.root.append(partStyle(CSS));
    this.root.addEventListener('keydown', (event) => this.key(event as KeyboardEvent));
  }

  connectedCallback(): void {
    if (!this.hasAttribute('data-tool-strip')) this.setAttribute('data-tool-strip', '');
    if (!this.hasAttribute('role')) this.setAttribute('role', 'toolbar');
    if (!this.hasAttribute('aria-orientation')) this.setAttribute('aria-orientation', 'vertical');
    if (!this.hasAttribute('aria-label')) this.setAttribute('aria-label', 'Tools');
  }

  /**
   * Adds a tool, or replaces the tool of the same identifier in its place.
   *
   * @throws A RangeError for a tool without an identifier or a label.
   */
  addTool(def: ToolDef): void {
    if (typeof def?.id !== 'string' || def.id === '' || typeof def.label !== 'string' || def.label === '')
      throw new RangeError('a tool has an identifier and a label');
    const kept = this.tools.get(def.id);
    const button = kept?.button ?? document.createElement('button');
    button.type = 'button';
    button.dataset.tool = def.id;
    button.replaceChildren(typeof def.icon === 'string' ? icon(def.icon) : def.icon);
    const kind = def.kind ?? 'action';
    const group = def.group ?? kept?.group ?? 'page';
    if (kind === 'toggle') button.setAttribute('aria-pressed', String(def.pressed === true));
    else button.removeAttribute('aria-pressed');
    this.label(button, def.label);
    if (kept === undefined) button.addEventListener('click', () => this.press(def.id));
    this.tools.set(def.id, { button, kind, group });
    this.setDisabled(def.id, def.disabled === true);
    if (!this.groups.includes(group)) this.groups.push(group);
    this.arrange();
  }

  /** Removes the tool `id`, if the strip has it. */
  removeTool(id: string): void {
    const tool = this.tools.get(id);
    if (tool === undefined) return;
    tool.button.remove();
    this.tools.delete(id);
    this.groups = this.groups.filter((g) => [...this.tools.values()].some((t) => t.group === g));
    this.arrange();
  }

  /** The identifiers of the tools of the strip, in their order. */
  get toolIds(): string[] {
    return [...this.root.querySelectorAll('button')].map((b) => b.dataset.tool!);
  }

  /** The button of the tool `id`, or null. */
  button(id: string): HTMLButtonElement | null {
    return this.tools.get(id)?.button ?? null;
  }

  /** Whether the toggle `id` is switched on. */
  pressed(id: string): boolean {
    return this.tools.get(id)?.button.getAttribute('aria-pressed') === 'true';
  }

  /** Switches the toggle `id` on or off, without the event `tycho-tool`. */
  setPressed(id: string, on: boolean): void {
    const tool = this.tools.get(id);
    if (tool?.kind === 'toggle' && this.pressed(id) !== on) tool.button.setAttribute('aria-pressed', String(on));
  }

  /**
   * Disables or enables the tool `id`, which is kept in its place. A built-in tool that the page disables stays disabled until the page
   * enables it, and a built-in tool that the page enables is still disabled by the viewer while it has nothing to act on.
   */
  setDisabled(id: string, disabled: boolean): void {
    if (!this.tools.has(id)) return;
    mark(heldBy(this).disabledByPage, id, disabled);
    applyDisabled(this, id);
  }

  /** Shows or hides the tool `id`. The tools below a hidden tool are moved up. */
  setShown(id: string, shown: boolean): void {
    const button = this.tools.get(id)?.button;
    if (button === undefined || button.hidden === !shown) return;
    button.hidden = !shown;
    this.arrange();
  }

  /** Gives the tool `id` another icon and label, e.g. Pause in place of Play. */
  setIcon(id: string, name: IconName | SVGElement, label: string): void {
    const button = this.tools.get(id)?.button;
    if (button === undefined || button.getAttribute('aria-label') === label) return;
    button.replaceChildren(typeof name === 'string' ? icon(name) : name);
    this.label(button, label);
  }

  /** Lays the tools out in as many columns as needed for the strip, borders included, to be at most `height` pixels tall. */
  fit(height: number): void {
    this.fitHeight = height;
    const shown = [...this.tools.values()].filter((t) => !t.button.hidden).length;
    const rows = Math.max(1, Math.min(shown, Math.floor((height - FRAME + GAP) / (BUTTON + GAP))));
    const value = `repeat(${rows}, ${BUTTON}px)`;
    if (this.style.gridTemplateRows !== value) this.style.gridTemplateRows = value;
  }

  private label(button: HTMLButtonElement, label: string): void {
    button.setAttribute('aria-label', label);
    attachTip(button, label, { tap: false });
  }

  private press(id: string): void {
    const tool = this.tools.get(id);
    if (tool === undefined || tool.button.disabled) return;
    const toggle = tool.kind === 'toggle';
    const before = this.pressed(id);
    if (toggle) tool.button.setAttribute('aria-pressed', String(!before));
    const detail: ToolDetail = { id, pressed: toggle ? !before : null };
    const event = new CustomEvent<ToolDetail>('tycho-tool', { detail, bubbles: true, composed: true, cancelable: true });
    if (!this.dispatchEvent(event)) {
      if (toggle) tool.button.setAttribute('aria-pressed', String(before));
      return;
    }
    this.defaultAction?.(detail);
  }

  private arrange(): void {
    const builtIn = heldBy(this).builtIn;
    const rank = ([id, t]: [string, Tool]) => (builtIn.has(id) ? 0 : this.groups.length) + this.groups.indexOf(t.group);
    const order = [...this.tools].sort((a, b) => rank(a) - rank(b)).map(([, t]) => t);
    let group: string | null = null;
    for (const tool of order) {
      if (this.root.lastChild !== tool.button) this.root.append(tool.button);
      if (tool.button.hidden) continue;
      tool.button.classList.toggle('first', group !== null && tool.group !== group);
      group = tool.group;
    }
    const empty = order.every((t) => t.button.hidden);
    if (this.hidden !== empty) this.hidden = empty;
    if (this.fitHeight !== null) this.fit(this.fitHeight);
  }

  private key(event: KeyboardEvent): void {
    const step = ({ ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 } as Record<string, number>)[event.key];
    const buttons = [...this.root.querySelectorAll('button')].filter((b) => !b.hidden && !b.disabled);
    const at = buttons.indexOf(this.root.activeElement as HTMLButtonElement);
    if (at < 0) return;
    let next: number;
    if (step !== undefined) next = (at + step + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    else return;
    event.preventDefault();
    event.stopPropagation();
    buttons[next]!.focus();
  }
}
