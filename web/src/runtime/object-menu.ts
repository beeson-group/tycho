import { save } from '../links.js';
import { fileRefusal, identifier, read, write, type TychoObject } from '../objects.js';
import { icon, type IconName } from './icons.js';
import { pickFromCatalog } from './pick.js';
import { partStyle } from './tokens.js';

/** An entry of the Object menu that is not a tool under Send to. */
export type ObjectMenuEntry = 'save' | 'load' | 'catalog' | 'copy-image' | 'contribute';

/** A tool under Send to in the Object menu, given by its identifier, sent back in the event `tycho-object-send`, and by its label. */
export interface ObjectMenuTarget {
  id: string;
  label: string;
  disabled?: boolean;
}

/** The detail of the event `tycho-object-load`, with the Objects read from a `.tyo` file or picked in the catalog. */
export interface ObjectLoadDetail {
  objects: TychoObject[];
  source: 'file' | 'catalog';
}

const ENTRIES: ObjectMenuEntry[] = ['save', 'load', 'catalog', 'copy-image', 'contribute'];
const LABELS: Record<ObjectMenuEntry, [IconName, string]> = {
  save: ['download', '.tyo file'],
  load: ['upload', '.tyo file'],
  catalog: ['library', 'Catalog'],
  'copy-image': ['image', 'Copy image'],
  contribute: ['contribute', 'Contribute'],
};
const EDGE = 8;
const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

const CSS = `
:host { display: inline-block; position: relative; vertical-align: middle; }
:host([hidden]) { display: none; }
.open { display: grid; place-items: center; box-sizing: border-box; width: 28px; height: 28px; padding: 0; border: 1px solid var(--line); border-radius: 4px;
  background: var(--surface); color: var(--fg); cursor: pointer; font: inherit; }
.open:hover { background: var(--raised); }
.open[aria-expanded="true"] { color: var(--highlight); border-color: var(--highlight); }
.open:focus-visible, .menu button:focus-visible { outline: 2px solid var(--highlight); outline-offset: -2px; }
svg.i { width: 16px; height: 16px; flex: none; }
.menu { position: fixed; z-index: 1000; box-sizing: border-box; display: grid; grid-template-columns: minmax(0, 1fr); width: max-content; min-width: 196px; overflow-y: auto; overscroll-behavior: contain; padding: 4px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--bg); box-shadow: 0 4px 14px light-dark(#0002, #0008); font-size: 13px; line-height: 1.4; }
.menu[hidden] { display: none; }
.menu button { display: flex; align-items: center; gap: 9px; height: 32px; padding: 0 10px 0 8px; border: 0; border-radius: 4px; background: none; color: var(--fg);
  font: inherit; text-align: left; white-space: nowrap; cursor: pointer; }
.menu button span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.menu button:hover:not(:disabled) { background: color-mix(in srgb, var(--highlight) 16%, transparent); }
.menu button:disabled { color: var(--dim); cursor: default; }
.menu button svg { color: var(--dim); }
.menu h3 { margin: 6px 0 2px; padding: 0 8px; font-size: 11px; font-weight: 400; color: var(--dim); }
.menu h3:first-child { margin-top: 2px; }
.menu hr { width: 100%; margin: 4px 0; border: 0; border-top: 1px solid var(--line); }
input { display: none; }
.note { position: fixed; z-index: 1000; box-sizing: border-box; width: max-content; max-width: min(420px, calc(100vw - 16px)); margin: 0; padding: 6px 10px;
  border: 1px solid var(--error); border-radius: 6px; background: var(--bg); color: var(--fg); font-size: 13px; line-height: 1.4; overflow-wrap: anywhere; }
.note[hidden] { display: none; }
`;

/**
 * The Object menu of a page, `<tycho-object-menu>`, opened from one button that shows the icon of the Object menu. Its entries are grouped under the headings
 * Save, Load, and Send to, and are followed by Copy image and Contribute when the page offers them. The page gives the entries in {@link offers}, the tools of
 * Send to in {@link targets}, the disabled entries in {@link disabled}, and the Object to save in {@link object}.
 *
 * Save writes {@link object} as a `.tyo` file with `write` and saves it as a download, after the event `tycho-object-save`, which a page may cancel. Load reads
 * a `.tyo` file with `read`, and Catalog picks an Object with {@link pickFromCatalog}. Both send the event `tycho-object-load` with an
 * {@link ObjectLoadDetail}. A tool under Send to sends `tycho-object-send` with `{ id, object, newTab }`, where `newTab` is true after a Cmd-click, a Ctrl-click,
 * or a middle click, which ask for the tool in a new tab, as for a link. Copy image and Contribute send
 * `tycho-object-copy-image` and `tycho-object-contribute` with `{ object }`. A file that cannot be read is refused in the note below the button with
 * {@link fileRefusal}, and sends `tycho-object-error` with `{ error }`. Every event bubbles out of the shadow root.
 *
 * When a page does not display a loaded Object, it passes the reason to {@link refuse}, and the reason is shown in a note below the button.
 */
export class TychoObjectMenuElement extends Base {
  /** The name of the `.tyo` file that Save writes, by default `<identifier>.tyo`. */
  filename = '';
  /** The address of the catalog for the entry Catalog, relative to the page, by default `../catalog/`. */
  catalog = '../catalog/';
  /** The role sent to the catalog with the request of the entry Catalog, by default `object`. */
  pickRole = 'object';

  private readonly root: ShadowRoot;
  private readonly button: HTMLButtonElement;
  private readonly menu: HTMLDivElement;
  private readonly file: HTMLInputElement;
  private readonly note: HTMLParagraphElement;
  private offered: ObjectMenuEntry[] = ['save', 'load', 'catalog'];
  private tools: ObjectMenuTarget[] = [];
  private kept: ObjectMenuTarget[] = [];
  private off = new Set<ObjectMenuEntry>();
  private current: TychoObject | null = null;
  private readonly outside = (event: PointerEvent) => {
    if (!event.composedPath().includes(this)) this.close(false);
  };
  private readonly moved = () => this.close(false);
  private readonly closeNote = (event: Event) => {
    if (!(event instanceof KeyboardEvent) || event.key === 'Escape') this.refuse(null);
  };
  private readonly moveNote = () => this.placeNote();

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'open';
    this.button.setAttribute('aria-haspopup', 'menu');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.setAttribute('aria-label', 'Object');
    this.button.title = 'Object';
    this.button.append(icon('object'));
    this.menu = document.createElement('div');
    this.menu.className = 'menu';
    this.menu.setAttribute('role', 'menu');
    this.menu.setAttribute('aria-label', 'Object');
    this.menu.hidden = true;
    this.file = document.createElement('input');
    this.file.type = 'file';
    this.file.accept = '.tyo,application/json';
    this.note = document.createElement('p');
    this.note.className = 'note';
    this.note.setAttribute('role', 'status');
    this.note.hidden = true;
    this.root.append(partStyle(CSS), this.button, this.menu, this.file, this.note);
    this.button.addEventListener('click', () => (this.isOpen ? this.close(true) : this.open(false)));
    this.button.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.close(true);
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      this.open(true, event.key === 'ArrowUp' ? -1 : 0);
    });
    this.menu.addEventListener('keydown', (event) => this.key(event));
    this.menu.addEventListener('click', (event) => {
      const item = (event.target as Element).closest('button');
      if (item !== null && !item.disabled) void this.act(item.dataset.entry!, item.dataset.target, event.metaKey || event.ctrlKey);
    });
    this.menu.addEventListener('auxclick', (event) => {
      const item = (event.target as Element).closest('button');
      if (event.button === 1 && item?.dataset.entry === 'send' && !item.disabled) void this.act('send', item.dataset.target, true);
    });
    this.file.addEventListener('change', () => void this.loadFile());
    this.render();
  }

  /** The Object that Save writes, and that Send to, Copy image, and Contribute send. Save, Send to, Copy image, and Contribute are disabled while it is null. */
  get object(): TychoObject | null {
    return this.current;
  }

  set object(object: TychoObject | null) {
    this.current = object;
    this.render();
  }

  /** The entries that the page offers among `save`, `load`, `catalog`, `copy-image`, and `contribute`, by default `save`, `load`, and `catalog`. */
  get offers(): ObjectMenuEntry[] {
    return [...this.offered];
  }

  set offers(entries: readonly ObjectMenuEntry[]) {
    this.offered = ENTRIES.filter((e) => entries.includes(e));
    this.render();
  }

  /** The tools under Send to, in their order. The heading Send to is shown only when at least one tool is given. */
  get targets(): ObjectMenuTarget[] {
    return this.tools.map((t) => ({ ...t }));
  }

  set targets(tools: readonly ObjectMenuTarget[]) {
    this.tools = tools.map((t) => ({ ...t }));
    this.render();
  }

  /**
   * The entries under Save when a page saves more than one Object, e.g. a member and its family, in their order. Each sends `tycho-object-save` with its
   * `id` in the detail, and the page cancels the event to save the Object of an entry other than {@link object}. Without them, Save has one entry,
   * `.tyo file`, which saves {@link object}.
   */
  get saves(): ObjectMenuTarget[] {
    return this.kept.map((t) => ({ ...t }));
  }

  set saves(entries: readonly ObjectMenuTarget[]) {
    this.kept = entries.map((t) => ({ ...t }));
    this.render();
  }

  /** The entries that are shown but disabled, in their place. */
  get disabled(): ObjectMenuEntry[] {
    return [...this.off];
  }

  set disabled(entries: readonly ObjectMenuEntry[]) {
    this.off = new Set(entries);
    this.render();
  }

  /** The reason shown in the note below the button, or null while the note is closed. */
  get refusal(): string | null {
    return this.note.hidden ? null : this.note.textContent;
  }

  /**
   * Shows `reason` in a note below the button, e.g. why a loaded Object is not displayed, or closes the note with null. The note is closed by the next press
   * anywhere, by Escape, and when the menu is opened.
   */
  refuse(reason: string | null): void {
    const shown = !this.note.hidden;
    if (reason === null || reason === '') {
      if (!shown) return;
      this.note.hidden = true;
      this.note.textContent = '';
      document.removeEventListener('pointerdown', this.closeNote, true);
      document.removeEventListener('keydown', this.closeNote, true);
      window.removeEventListener('resize', this.moveNote);
      window.removeEventListener('scroll', this.moveNote, true);
      return;
    }
    this.note.textContent = reason;
    this.note.hidden = false;
    this.placeNote();
    if (shown) return;
    document.addEventListener('pointerdown', this.closeNote, true);
    document.addEventListener('keydown', this.closeNote, true);
    window.addEventListener('resize', this.moveNote);
    window.addEventListener('scroll', this.moveNote, true);
  }

  /** Whether the menu is open. */
  get isOpen(): boolean {
    return !this.menu.hidden;
  }

  /** Opens the menu below the button, aligned to its right edge when the button is in the right half of the window and to its left edge otherwise. */
  open(focus = true, at = 0): void {
    this.refuse(null);
    this.render();
    this.menu.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.place();
    document.addEventListener('pointerdown', this.outside, true);
    window.addEventListener('resize', this.moved);
    window.addEventListener('scroll', this.moved, true);
    if (focus) this.items().at(at)?.focus();
  }

  /** Closes the menu, and puts the focus back on the button when `focus` is true. */
  close(focus = true): void {
    if (!this.isOpen) return;
    this.menu.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', this.outside, true);
    window.removeEventListener('resize', this.moved);
    window.removeEventListener('scroll', this.moved, true);
    if (focus) this.button.focus();
  }

  disconnectedCallback(): void {
    this.close(false);
    this.refuse(null);
  }

  private placeNote(): void {
    if (this.note.hidden) return;
    const b = this.button.getBoundingClientRect();
    const n = this.note.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const right = b.left + b.width / 2 > width / 2;
    this.note.style.left = `${Math.round(Math.max(EDGE, Math.min(width - EDGE - n.width, right ? b.right - n.width : b.left)))}px`;
    this.note.style.top = `${Math.round(b.bottom + 4)}px`;
  }

  private items(): HTMLButtonElement[] {
    return [...this.menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  }

  private place(): void {
    const width = document.documentElement.clientWidth;
    this.menu.style.width = '';
    this.menu.style.maxHeight = '';
    this.menu.style.maxWidth = `${width - 2 * EDGE}px`;
    const b = this.button.getBoundingClientRect();
    const tall = this.menu.getBoundingClientRect().height;
    const below = b.bottom + 4;
    const roomBelow = innerHeight - EDGE - below;
    const roomAbove = b.top - 4 - EDGE;
    const up = tall > roomBelow && roomAbove > roomBelow;
    const height = Math.min(tall, up ? roomAbove : roomBelow);
    this.menu.style.maxHeight = `${Math.floor(height)}px`;
    const m = this.menu.getBoundingClientRect();
    const right = b.left + b.width / 2 > width / 2;
    const left = Math.max(EDGE, Math.min(width - EDGE - m.width, right ? b.right - m.width : b.left));
    this.menu.style.left = `${Math.round(left)}px`;
    this.menu.style.top = `${Math.round(up ? b.top - 4 - height : below)}px`;
  }

  private render(): void {
    const none = this.object === null;
    const entry = (name: ObjectMenuEntry) => {
      const [glyph, label] = LABELS[name];
      return this.item(glyph, label, name, undefined, this.off.has(name) || (none && name !== 'load' && name !== 'catalog'));
    };
    const heading = (text: string) => {
      const h = document.createElement('h3');
      h.textContent = text;
      h.setAttribute('role', 'presentation');
      return h;
    };
    const parts: Element[] = [];
    const has = (name: ObjectMenuEntry) => this.offered.includes(name);
    const saving = this.kept.map((t) => this.item('download', t.label, 'save', t.id, none || this.off.has('save') || t.disabled === true));
    if (has('save')) parts.push(heading('Save'), ...(saving.length > 0 ? saving : [entry('save')]));
    if (has('load') || has('catalog')) parts.push(heading('Load'), ...(['load', 'catalog'] as const).filter(has).map(entry));
    if (this.tools.length > 0) {
      parts.push(heading('Send to'), ...this.tools.map((t) => this.item('send', t.label, 'send', t.id, none || t.disabled === true)));
    }
    const tail = (['copy-image', 'contribute'] as const).filter(has);
    if (tail.length > 0) parts.push(...(parts.length > 0 ? [document.createElement('hr')] : []), ...tail.map(entry));
    const focused = this.root.activeElement as HTMLElement | null;
    const key = focused?.dataset.entry === undefined ? null : `${focused.dataset.entry}:${focused.dataset.target ?? ''}`;
    const kept = this.isOpen ? this.menu.getBoundingClientRect().width : null;
    this.menu.replaceChildren(...parts);
    if (key !== null)
      this.items()
        .find((b) => `${b.dataset.entry}:${b.dataset.target ?? ''}` === key)
        ?.focus();
    if (kept !== null) this.menu.style.width = `${kept}px`;
  }

  private item(glyph: IconName, label: string, entry: string, target: string | undefined, disabled: boolean): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.dataset.entry = entry;
    if (target !== undefined) b.dataset.target = target;
    b.disabled = disabled;
    const text = document.createElement('span');
    text.textContent = label;
    b.append(icon(glyph), text);
    if (entry === 'save' && target !== undefined) b.setAttribute('aria-label', `Save ${label}`);
    else if (entry === 'save' || entry === 'load') b.setAttribute('aria-label', `${entry === 'save' ? 'Save' : 'Load'} .tyo file`);
    if (entry === 'catalog') b.setAttribute('aria-label', 'Load from the catalog');
    if (entry === 'send') b.setAttribute('aria-label', `Send to ${label}`);
    return b;
  }

  private key(event: KeyboardEvent): void {
    const items = this.items();
    const at = items.indexOf(this.root.activeElement as HTMLButtonElement);
    const go = (i: number) => items[(i + items.length) % items.length]?.focus();
    if (event.key === 'Escape') this.close(true);
    else if (event.key === 'Tab') this.close(false);
    else if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(at < 0 ? -1 : at - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(-1);
    else return;
    if (event.key !== 'Tab') event.preventDefault();
  }

  private emit(type: string, detail: unknown, cancelable = false): boolean {
    return this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true, cancelable }));
  }

  private async act(entry: string, target: string | undefined, newTab = false): Promise<void> {
    this.close(entry !== 'load');
    const object = this.object;
    if (entry === 'load') {
      this.file.value = '';
      this.file.click();
    } else if (entry === 'catalog') {
      const picked = await pickFromCatalog(this.pickRole, { catalog: this.catalog });
      if (picked !== null) this.emit('tycho-object-load', { objects: [picked], source: 'catalog' } satisfies ObjectLoadDetail);
    } else if (object === null) {
      return;
    } else if (entry === 'save') {
      const blob = write([object]);
      const filename = this.filename || `${identifier(object)}.tyo`;
      if (this.emit('tycho-object-save', { id: target ?? null, object, blob, filename }, true)) save(blob, filename);
    } else if (entry === 'send') {
      this.emit('tycho-object-send', { id: target, object, newTab });
    } else {
      this.emit(`tycho-object-${entry}`, { object });
    }
  }

  private async loadFile(): Promise<void> {
    const file = this.file.files?.[0];
    if (file === undefined) return;
    try {
      this.emit('tycho-object-load', { objects: await read(file), source: 'file' } satisfies ObjectLoadDetail);
    } catch (error) {
      this.refuse(fileRefusal(file.name));
      this.emit('tycho-object-error', { error });
    }
  }
}
