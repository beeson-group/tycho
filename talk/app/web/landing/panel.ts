import { icon } from '../../../src/editor/ui/icons.ts';
import { redrawQr } from '../../../src/qr.ts';
import type { Box } from './editor.ts';
import { clamp } from './kepler.ts';

const SHAPES: [string, string][] = [
  ['rounded', 'Rounded Rectangle'],
  ['arrow', 'Block Arrow'],
  ['arrow-both', 'Double Block Arrow'],
  ['brace', 'Brace'],
];
const LIMIT = 84,
  GAP = 18,
  AIR = 6;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, kind: string, ...parts: (Node | string)[]) => {
  const el = document.createElement(tag);
  el.className = kind;
  el.append(...parts);
  return el;
};

const glyph = (name: string, size: number) => {
  const svg = icon(name, size);
  Object.assign(svg.style, { width: `${size}px`, height: `${size}px`, strokeWidth: svg.getAttribute('stroke-width') });
  return svg;
};

export class Panel {
  private content: HTMLElement | null = null;
  private control: HTMLElement | null = null;
  private menu: HTMLElement | null = null;
  private readonly host: HTMLElement;
  private readonly bin = make('button', 'bin', glyph('trash', 18));
  private readonly changed: () => void;
  private readonly leave: () => void;
  private readonly typeset: (text: string) => Promise<HTMLElement>;

  constructor(host: HTMLElement, changed: () => void, leave: () => void, remove: () => void, typeset: (text: string) => Promise<HTMLElement>) {
    this.host = host;
    this.changed = changed;
    this.leave = leave;
    this.typeset = typeset;
    this.bin.ariaLabel = 'Delete';
    this.bin.onclick = remove;
    for (const name of ['pointerdown', 'wheel'] as const) host.addEventListener(name, (ev) => ev.stopPropagation());
    host.addEventListener('keydown', (ev) => {
      if (!(ev.target instanceof HTMLTextAreaElement) && (ev.key === 'Delete' || ev.key === 'Backspace')) return;
      ev.stopPropagation();
      if (ev.key === 'Escape' && this.menu && !this.menu.hidden) this.toggle(false);
      else if (ev.key === 'Escape') this.leave();
      else return;
      ev.preventDefault();
    });
  }

  open(content: HTMLElement, at: Box, frame: Box) {
    const fresh = this.content !== content;
    if (fresh) {
      this.content = content;
      this.menu = this.control = null;
      this.host.replaceChildren();
      if (content.matches('.shape')) this.shape(content);
      else if (content.querySelector('.qr')) this.code(content);
      else if (content.dataset.tex) this.tex(content);
      this.host.append(this.bin);
    }
    if (this.menu) this.menu.hidden = true;
    if (this.control) this.control.ariaExpanded = this.menu && 'false';
    if (this.host.hidden) {
      this.host.hidden = false;
      this.host.animate([{ opacity: 0 }, { opacity: 1 }], 140);
    }
    if (this.menu) this.menu.hidden = false;
    const { offsetWidth: wide, offsetHeight: tall } = this.host,
      list = this.menu ? this.menu.offsetHeight + AIR : 0,
      top = frame.y + AIR,
      bottom = frame.y + frame.h - AIR,
      under = at.y + at.h + GAP,
      over = at.y - GAP - tall,
      below = under + tall + list <= bottom || (over - list < top && under + tall <= bottom),
      x = clamp(at.x + (at.w - wide) / 2, frame.x + AIR, frame.x + frame.w - AIR - wide),
      y = below ? under : Math.max(over, top);
    if (this.menu) {
      this.menu.style.translate = `0 ${below ? Math.min(0, bottom - under - tall - list) : Math.max(0, top + list - y)}px`;
      this.menu.hidden = true;
    }
    this.host.classList.toggle('up', !below);
    this.host.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  close() {
    this.content = null;
    this.host.hidden = true;
  }

  focus() {
    if (this.host.hidden) return false;
    (this.control ?? this.bin).focus({ preventScroll: true });
    return true;
  }

  private toggle(open: boolean) {
    this.menu!.hidden = !open;
    this.control!.ariaExpanded = String(open);
    const to = open ? this.menu!.querySelector<HTMLElement>('[aria-checked=true]')! : this.control!;
    to.focus({ preventScroll: true });
  }

  private shape(content: HTMLElement) {
    const now = () => SHAPES.find(([kind]) => content.classList.contains(kind))!,
      value = make('span', 'value'),
      button = make('button', 'pick', value, glyph('chevron-down', 12)),
      menu = make('div', 'menu');
    button.ariaHasPopup = menu.role = 'menu';
    menu.ariaLabel = 'Shape';
    const show = () => {
      const [kind, label] = now();
      value.replaceChildren(glyph(`shape:${kind}`, 18), label);
      button.ariaLabel = `Shape, ${label}`;
      for (const item of items) item.ariaChecked = String(item.dataset.shape === kind);
    };
    const items = SHAPES.map(([kind, label]) => {
      const item = make('button', 'item', make('span', 'check', glyph('check', 14)), glyph(`shape:${kind}`, 18), label);
      item.role = 'menuitemradio';
      item.tabIndex = -1;
      item.dataset.shape = kind;
      item.onpointermove = () => item.focus({ preventScroll: true });
      item.onclick = () => {
        content.classList.replace(now()[0], kind);
        show();
        this.toggle(false);
        this.changed();
      };
      return item;
    });
    menu.append(...items);
    menu.onkeydown = (ev) => {
      const at = items.indexOf(document.activeElement as HTMLButtonElement),
        to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[ev.key];
      if (ev.key === 'Tab') this.toggle(false);
      if (to === undefined) return;
      ev.preventDefault();
      items.at(to % items.length)!.focus({ preventScroll: true });
    };
    button.onclick = () => this.toggle(Boolean(menu.hidden));
    button.onkeydown = (ev) => {
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      ev.preventDefault();
      this.toggle(true);
    };
    this.menu = menu;
    this.control = button;
    this.host.replaceChildren(button, menu);
    show();
  }

  private code(content: HTMLElement) {
    const code = content.querySelector<HTMLElement>('.qr')!,
      field = make('textarea', 'field'),
      note = make('div', 'note');
    Object.assign(field, { value: code.dataset.qr, rows: 2, spellcheck: false, autocapitalize: 'off', enterKeyHint: 'done', ariaLabel: 'Text of the QR code' });
    field.setAttribute('autocorrect', 'off');
    const count = () => {
      const bytes = new TextEncoder().encode(field.value).length,
        fits = bytes > 0 && bytes <= LIMIT;
      note.textContent = `${String(bytes).padStart(2, '0')} of ${LIMIT} bytes`;
      field.ariaInvalid = String(!fits);
      return fits;
    };
    field.oninput = () => {
      if (!count() || field.value === code.dataset.qr) return;
      code.dataset.qr = field.value;
      redrawQr(content);
      this.changed();
    };
    field.onkeydown = (ev) => {
      if (ev.key !== 'Enter' || ev.isComposing) return;
      ev.preventDefault();
      this.leave();
    };
    this.control = field;
    this.host.replaceChildren(field, note);
    count();
  }

  private tex(content: HTMLElement) {
    const field = make('textarea', 'field tex');
    Object.assign(field, {
      value: content.dataset.tex ?? '',
      rows: 2,
      spellcheck: false,
      autocapitalize: 'off',
      enterKeyHint: 'done',
      ariaLabel: 'LaTeX of the formula',
    });
    field.setAttribute('autocorrect', 'off');
    let id = 0;
    field.oninput = () => {
      const turn = ++id,
        text = field.value;
      if (!text.trim()) {
        field.ariaInvalid = 'true';
        return;
      }
      void this.typeset(text).then(
        (node) => {
          if (turn !== id || !content.isConnected) return;
          content.dataset.tex = text;
          content.replaceChildren(node);
          field.ariaInvalid = 'false';
          this.changed();
        },
        () => {
          if (turn === id) field.ariaInvalid = 'true';
        },
      );
    };
    field.onkeydown = (ev) => {
      if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return;
      ev.preventDefault();
      this.leave();
    };
    this.control = field;
    this.host.replaceChildren(field);
  }
}
