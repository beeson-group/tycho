import type { App } from '../app.ts';
import { draggedTypes, droppedOf, type Dropped } from '../../files/dropped.ts';
import { onCanvas } from '../canvas/hit.ts';
import type { Point } from '../commands/place.ts';
import { fitsCell, insertInCell, openCell } from '../commands/table.ts';
import { newFigure, starterOf } from '../tex/install.ts';
import { injectStyle, make } from '../ui/dom.ts';
import { addFiles, isEmptySlot, isSlot, kindOfElement, mediaIn, notMedia, pairMode, refusal, replaceFile, report } from './actions.ts';
import { install as installPlaceholder } from './placeholder.ts';
import { kindOf } from './store.ts';

const CSS = `
.beeson-drop { position: fixed; z-index: 30; pointer-events: none; box-sizing: border-box; border: 2px solid var(--ed-select); background: color-mix(in srgb, var(--ed-select) 12%, transparent); border-radius: 4px; }
.beeson-drop[hidden] { display: none; }
.beeson-drop span { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); padding: 4px 10px; border-radius: 6px; background: var(--ed-select); color: var(--ed-on-select); font: 600 13px/18px system-ui, sans-serif; white-space: nowrap; }
.beeson-drop.cell span { top: 100%; transform: translate(-50%, 6px); }
`;

export type Target = { replace: HTMLImageElement | HTMLVideoElement } | { fill: Element } | { cell: HTMLTableCellElement } | { add: Element };

export function targetAt(app: App, x: number, y: number, inCell = false): Target | null {
  const slide = app.current();
  if (!slide || !app.pairing?.root || app.readOnly || app.region() === 'dialog') return null;
  const under = document.elementsFromPoint(x, y);
  for (const el of under) {
    if (!slide.contains(el) || el === slide || el.closest('aside.notes')) continue;
    if (el.closest('[data-locked]')) break;
    const m = el.closest('img, video');
    const replace = m && slide.contains(m) ? mediaIn(app, m) : null;
    if (replace) return { replace };
    const cell = inCell ? openCell(app, el.closest('td, th')) : null;
    if (cell) return { cell };
    const slot = el.closest('figure, .figure-box, .plate');
    if (slot && slide.contains(slot) && isSlot(app, slot)) {
      if (isEmptySlot(app, slot)) return { fill: slot };
      const shown = mediaIn(app, slot);
      if (shown) return { replace: shown };
    }
  }
  return onCanvas(under[0] ?? null, app, { x, y }) ? { add: slide } : null;
}

const FIGURE_TYPE = /^(text|application)\/(csv|x-tex|vnd\.ms-excel)$/;
const NOUNS = { image: 'Image', video: 'Video', figure: 'TikZ Figure', media: 'Media' };

const draggedKind = (type: string): keyof typeof NOUNS | null => kindOf({ type, name: '' }) ?? (FIGURE_TYPE.test(type) ? 'figure' : type ? null : 'media');

const slotOf = (t: Target): Element | null => ('fill' in t ? t.fill : null);

async function take(app: App, { files, folders }: Dropped, at: Point): Promise<void> {
  const figures = files.filter(starterOf);
  const others = files.filter((f) => !starterOf(f));
  const taken = others.filter((f) => !refusal(f));
  const t = targetAt(app, at.x, at.y, !figures.length && fitsCell(taken));
  if (!t) return;
  const problems = [...folders.map((f) => notMedia(f.name)), ...others.map(refusal)];
  if ('cell' in t) await insertInCell(app, t.cell, taken[0]);
  else if ('replace' in t && taken.length === 1 && !figures.length) await app.history.expect(() => replaceFile(app, t.replace, taken[0]));
  else if (taken.length) problems.push(...(await addFiles(app, taken, slotOf(t), 'add' in t ? at : null)));
  for (const [i, file] of figures.entries()) {
    const first = !i && !taken.length;
    await newFigure(app, starterOf(file)!, file, first ? slotOf(t) : null, first ? at : null).catch((e: unknown) => problems.push(e instanceof Error ? e.message : String(e)));
  }
  report(app, problems);
}

const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

const onTree = (e: DragEvent) => e.target instanceof Element && !!e.target.closest('.beeson-file-tree');

let box: HTMLElement | null = null;
const boxOf = (): HTMLElement => {
  if (box) return box;
  injectStyle('media-drop', CSS);
  box = make('div', 'beeson-drop');
  box.append(make('span'));
  box.hidden = true;
  document.body.append(box);
  return box;
};
const marked = () => document.querySelectorAll('.beeson-placeholder.dropping');

export function unhint(): void {
  if (box) box.hidden = true;
  for (const p of marked()) p.classList.remove('dropping');
}

export function hint(app: App, t: Target, noun: string, text?: string): void {
  const box = boxOf();
  const pair = 'replace' in t ? pairMode(app, t.replace) : null;
  const el = 'replace' in t ? (pair && t.replace.parentElement) || t.replace : 'fill' in t ? t.fill : 'cell' in t ? t.cell : t.add;
  const holder = 'fill' in t ? t.fill.querySelector(':scope > .beeson-placeholder') : null;
  for (const p of marked()) if (p !== holder) p.classList.remove('dropping');
  holder?.classList.add('dropping');
  const r = el.getBoundingClientRect();
  Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  const what = 'replace' in t && kindOfElement(t.replace) === 'video' ? 'Video' : 'Image';
  const said = pair ? `Add ${what} for ${pair === 'dark' ? 'Dark' : 'Light'} Mode` : 'replace' in t ? `Replace ${what}` : 'add' in t ? `Add ${noun}` : `Add ${noun} Here`;
  box.firstElementChild!.textContent = text ?? said;
  box.classList.toggle('cell', 'cell' in t);
  box.hidden = false;
}

export function install(app: App): void {
  boxOf();
  installPlaceholder(app);
  const hide = unhint;

  window.addEventListener(
    'dragover',
    (e) => {
      if (!hasFiles(e)) return;
      if (onTree(e)) return hide();
      e.preventDefault();
      const types = draggedTypes(e.dataTransfer!);
      const taken = types.filter(draggedKind);
      const kinds = new Set(taken.map(draggedKind));
      const kind = kinds.size === 1 ? [...kinds][0]! : 'media';
      const over = types.length && !taken.length ? null : targetAt(app, e.clientX, e.clientY, fitsCell(taken.map((type) => ({ type, name: '' }))));
      const t = over && 'replace' in over && kind === 'figure' ? { add: app.current()! } : over;
      e.dataTransfer!.dropEffect = t ? 'copy' : 'none';
      if (t) hint(app, t, NOUNS[kind]);
      else hide();
    },
    true,
  );
  window.addEventListener('dragleave', (e) => {
    if (hasFiles(e) && !e.relatedTarget) hide();
  });
  window.addEventListener(
    'drop',
    (e) => {
      if (!hasFiles(e) || onTree(e)) return;
      e.preventDefault();
      e.stopPropagation();
      hide();
      void take(app, droppedOf(e.dataTransfer!), { x: e.clientX, y: e.clientY }).catch((err) => app.fail(err));
    },
    true,
  );
}
