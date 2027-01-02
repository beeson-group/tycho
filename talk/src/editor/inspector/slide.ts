import type { App } from '../app.ts';
import type { Command } from '../commands.ts';
import { checkbox, choice, commandLine, kept, rows, shownWhen, type Control, type Run } from './controls.ts';
import { isPoster } from '../poster.ts';
import { sizeRows } from './paper.ts';
import { drawingName, slideBackdrop } from '../commands/backdrop.ts';

const SVG = 'http://www.w3.org/2000/svg';

export type Width = 'narrow' | 'normal' | 'wide';
const WIDTHS: Width[] = ['narrow', 'normal', 'wide'];
const LAYOUT_CLASSES = ['title', 'section', 'closing', 'figure', 'split'];
const LAYOUT_NAMES: Record<string, string> = { title: 'Title', section: 'Section', closing: 'Closing', figure: 'Figure', split: 'Split', content: 'Content' };

export const layoutOf = (slide: Element | null): string => LAYOUT_CLASSES.find((c) => slide?.classList.contains(c)) ?? 'content';
export const widthOf = (slide: Element): Width => (slide.classList.contains('narrow') ? 'narrow' : slide.classList.contains('wide') ? 'wide' : 'normal');

function slidesOf(app: App): Element[] {
  const picked = app.selection.kind === 'slides' ? [...app.selection.items] : [app.current()].filter((s): s is Element => !!s);
  return picked.filter((s) => !!app.pairing?.elements.get(s)?.open);
}

const contentSlides = (app: App) => {
  const list = slidesOf(app);
  return list.length && list.every((s) => layoutOf(s) === 'content') ? list : [];
};

const nameOf = (s: Element | null) => {
  const name = LAYOUT_NAMES[layoutOf(s)];
  return s && layoutOf(s) === 'content' && widthOf(s) !== 'normal' ? `${name}, ${widthOf(s) === 'narrow' ? 'Narrow' : 'Wide'}` : name;
};
const isHidden = (s: Element) => s.getAttribute('data-visibility') === 'hidden';

export function commands(): Command[] {
  return WIDTHS.map((w) => ({
    id: `slide.width.${w}`,
    label: w === 'narrow' ? 'Narrow' : w === 'wide' ? 'Wide' : 'Normal',
    undoable: true,
    undo: 'Text Column Width',
    enabled: (app) => contentSlides(app).length > 0,
    checked: (app) => {
      const list = contentSlides(app);
      return list.length > 0 && list.every((s) => widthOf(s) === w);
    },
    run: (app) => {
      for (const s of contentSlides(app)) {
        if (widthOf(s) === w) continue;
        const classes: Record<string, boolean> = {};
        if (s.classList.contains('narrow') !== (w === 'narrow')) classes.narrow = w === 'narrow';
        if (s.classList.contains('wide') !== (w === 'wide')) classes.wide = w === 'wide';
        app.doc.setTag(s, { classes }, 'width');
      }
      app.relayout();
    },
  }));
}

function sketch(layout: string, width: Width): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 64 36');
  svg.setAttribute('width', '39');
  svg.setAttribute('height', '22');
  svg.setAttribute('aria-hidden', 'true');
  const rect = (x: number, y: number, w: number, h: number, fill: string, r = 0.75) => {
    const el = document.createElementNS(SVG, 'rect');
    for (const [k, v] of Object.entries({ x, y, width: w, height: h, rx: r, fill })) el.setAttribute(k, String(v));
    svg.append(el);
  };
  rect(0.5, 0.5, 63, 35, 'var(--ed-panel)', 3);
  const frame = document.createElementNS(SVG, 'rect');
  for (const [k, v] of Object.entries({ x: 0.5, y: 0.5, width: 63, height: 35, rx: 3, fill: 'none', stroke: 'var(--ed-line)' })) frame.setAttribute(k, String(v));
  const ink = 'var(--ed-muted)', faint = 'var(--ed-faint)';
  const words = (x: number, y: number, w: number, lines: number) => {
    rect(x, y, w * 0.8, 2.6, ink);
    for (let i = 0; i < lines; i++) rect(x, y + 5 + i * 3.2, i === lines - 1 ? w * 0.6 : w, 1.4, faint);
  };
  switch (layout) {
    case 'title':
    case 'closing':
      rect(30, 4, 30, 24, faint, 10);
      words(5, 20, 22, 2);
      break;
    case 'section':
      rect(34, 3, 26, 30, faint, 13);
      words(5, 8, 22, 3);
      break;
    case 'figure':
      rect(4, 4, 56, 21, faint);
      rect(4, 28, 30, 1.4, ink);
      rect(4, 31, 20, 1.4, faint);
      break;
    case 'split':
      rect(0.5, 0.5, 26, 35, ink, 3);
      rect(31, 6, 29, 24, faint);
      break;
    default: {
      const w = width === 'narrow' ? 22 : width === 'wide' ? 54 : 30;
      words(5, 5, w, 5);
      if (width === 'narrow') {
        rect(920 / 30, 0.5, 63.5 - 920 / 30, 35, faint, 3);
        rect(920 / 30, 0.5, 3, 35, faint, 0);
      } else if (width !== 'wide') rect(w + 9, 6, 59 - (w + 9), 24, faint);
    }
  }
  svg.append(frame);
  return svg;
}

const mixed = (app: App) => new Set(slidesOf(app).map(nameOf)).size > 1;

function layoutRow(app: App, run: Run): Control {
  return commandLine(app, run, {
    label: 'Layout',
    command: () => 'slide.layoutChooser',
    popup: 'dialog',
    value: () => (mixed(app) ? 'Mixed' : nameOf(app.current())),
    picture: () => {
      const slide = app.current();
      return slide && !mixed(app) ? sketch(layoutOf(slide), widthOf(slide)) : undefined;
    },
  });
}

function backdropRow(app: App, run: Run): Control {
  return commandLine(app, run, {
    label: 'Backdrop',
    command: () => (slideBackdrop(app) ? 'backdrop.select' : 'insert.backdrop'),
    popup: null,
    value: () => {
      const now = slideBackdrop(app);
      return now ? drawingName(now) : 'None';
    },
  });
}

function hiddenRow(app: App, run: Run): Control {
  const { el, sync } = checkbox(app, run, 'slide.hide', 'Hidden', () => slidesOf(app).every(isHidden));
  const box = el.querySelector('input')!;
  const both = () => {
    sync();
    box.indeterminate = slidesOf(app).some(isHidden) && !box.checked;
  };
  both();
  return { el, sync: both };
}

export const slidePane = (app: App, run: Run): Control[] => isPoster() ? [rows([backdropRow(app, run), ...sizeRows(app)])] : [rows([
  layoutRow(app, run),
  choice(app, 'Transition', app.commands.list().filter((c) => c.menu?.submenu === 'Transition').map((c) => ({ command: c.id }))),
  kept(backdropRow(app, run), () => !mixed(app)),
  hiddenRow(app, run),
  shownWhen(choice(app, 'Text Column', WIDTHS.map((w) => ({ command: `slide.width.${w}` }))), () => contentSlides(app).length > 0),
])];
