import { isPoster } from '../poster.ts';
import { injectStyle, phone, PHONE, stored } from '../ui/dom.ts';

export type Size = { w: number; h: number };
export type Room = { left: number; top: number; width: number; height: number };

export const NAV_KEY = 'beeson-nav';
export const FILES_KEY = 'beeson-files';
export const INSPECTOR_KEY = 'beeson-inspector';
export type PaneSize = { key: string; name: string; min: number; start: number; max: number };
export const LEFT: PaneSize = { key: 'beeson-files-w', name: '--ed-files-w', min: 164, start: 220, max: 480 };
export const RIGHT: PaneSize = { key: 'beeson-inspector-w', name: '--ed-insp-w', min: 264, start: 300, max: 560 };
const CANVAS_MIN = 320;
export const SOLO = `(max-width: ${LEFT.min + RIGHT.min + CANVAS_MIN - 0.02}px)`;
export const COMMENTS_KEY = 'beeson-session-comments-pane';
const TOP_H = 52;
const TOP_H_PHONE = 48;
const STATUS_H = 32;
const STATUS_H_PHONE = 52;
const STRIP_H = 122;
const STRIP_H_LOW = 92;
const STRIP_H_LOWEST = 64;
export const MARGIN = 32;
export const MIN_ZOOM = 0.1;

const TOKENS_LIGHT = `--ed-bg: #f7f7f8; --ed-panel: #fff; --ed-text: #1d1d1f; --ed-muted: #636368; --ed-faint: #a9a9ae; --ed-line: #e2e2e4; --ed-canvas: #ededef; --ed-select: var(--ed-ink); --ed-on-select: var(--ed-on-ink); --ed-highlight: #e2e2e5; --ed-ink: #1d1d1f; --ed-on-ink: #fff; --ed-guide: #dc4c12; --ed-error: #d70015; --ed-menu: rgba(255, 255, 255, 0.97); --ed-menu-line: rgba(0, 0, 0, 0.14); --ed-control: #fff; --ed-control-line: #c6c6ca; --ed-segment: #fff; --ed-focus: var(--ed-select); --ed-code: #7433dd; --ed-hover: rgba(0, 0, 0, 0.06); --ed-pressed: rgba(0, 0, 0, 0.11); --ed-edge: rgba(0, 0, 0, 0.16); color-scheme: light;`;
const TOKENS_DARK = `--ed-bg: #2b2b2d; --ed-panel: #232325; --ed-text: #ececee; --ed-muted: #a6a6ab; --ed-faint: #5e5e63; --ed-line: #3b3b3e; --ed-canvas: #1a1a1c; --ed-select: var(--ed-ink); --ed-on-select: var(--ed-on-ink); --ed-highlight: #48484c; --ed-ink: #f2f2f4; --ed-on-ink: #1d1d1f; --ed-guide: #ff7a3d; --ed-error: #ff6961; --ed-menu: rgba(44, 44, 46, 0.94); --ed-menu-line: rgba(255, 255, 255, 0.12); --ed-control: #3a3a3c; --ed-control-line: #4a4a4e; --ed-segment: #636366; --ed-focus: var(--ed-select); --ed-code: #b98cff; --ed-hover: rgba(255, 255, 255, 0.07); --ed-pressed: rgba(255, 255, 255, 0.13); --ed-edge: rgba(255, 255, 255, 0.14); color-scheme: dark;`;
export const PANES = ':is(.beeson-steps, .beeson-format, .beeson-comments, .beeson-history-panel)';

const SIZES = ['--ed-files-col', '--ed-insp-col', '--ed-insp-row', '--ed-notes-row', '--ed-nav-row', '--ed-top-row', '--ed-status-row'];
const SIZED = ':is(body, .beeson-edit-titlebar, .beeson-edit-bottom, .beeson-edit-nav, .beeson-edit-resize, .beeson-find, .beeson-edit-room)';

const CSS = `
${SIZES.map((p) => `@property ${p} { syntax: '*'; inherits: false; }`).join('\n')}
html:root.beeson-editor { ${TOKENS_LIGHT} --ed-font: system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, sans-serif; }
@media (prefers-color-scheme: dark) { html:root.beeson-editor { ${TOKENS_DARK} } }
html.beeson-editor ${SIZED} { --ed-files-col: 0px; --ed-insp-col: 0px; --ed-insp-row: 0px; --ed-notes-row: 0px; --ed-nav-row: 0px; --ed-top-row: ${TOP_H}px; --ed-status-row: ${STATUS_H}px; }
html.beeson-editor.beeson-nav ${SIZED} { --ed-nav-row: ${STRIP_H}px; }
@media (max-height: 699.98px) { html.beeson-editor.beeson-nav ${SIZED} { --ed-nav-row: ${STRIP_H_LOW}px; } }
html.beeson-editor${PANES} ${SIZED} { --ed-insp-col: clamp(${RIGHT.min}px, var(${RIGHT.name}, ${RIGHT.start}px), calc(100vw - ${CANVAS_MIN}px)); }
html.beeson-editor.beeson-files ${SIZED} { --ed-files-col: clamp(${LEFT.min}px, var(${LEFT.name}, ${LEFT.start}px), calc(100vw - var(--ed-insp-col) - ${CANVAS_MIN}px)); }
html.beeson-editor.beeson-notes ${SIZED} { --ed-notes-row: var(--beeson-pane, 200px); }
@media ${SOLO} { html.beeson-editor.beeson-files${PANES} ${SIZED} { --ed-files-col: 0px; } }
@media (pointer: coarse) { html.beeson-editor ${SIZED} { --ed-status-row: ${STATUS_H_PHONE}px; } }
@media ${PHONE} {
  html.beeson-editor ${SIZED} { --ed-top-row: ${TOP_H_PHONE}px; --ed-status-row: ${STATUS_H_PHONE}px; }
  html.beeson-editor.beeson-nav ${SIZED} { --ed-nav-row: ${STRIP_H_LOW}px; }
  html.beeson-editor.beeson-files ${SIZED} { --ed-files-col: 0px; }
  html.beeson-editor${PANES} ${SIZED} { --ed-insp-col: 0px; }
  html.beeson-editor${PANES} ${SIZED} { --ed-insp-row: 45%; }
}
@media (max-height: 459.98px) { html.beeson-editor.beeson-nav ${SIZED} { --ed-nav-row: ${STRIP_H_LOWEST}px; } }
html.beeson-editor, html.beeson-editor body { background: var(--ed-canvas); }
html.beeson-editor .reveal:not(.beeson-peek) { position: fixed !important; inset: auto !important; left: var(--ed-slide-x, 0px) !important; top: var(--ed-slide-y, 0px) !important; width: var(--ed-slide-w, 100%) !important; height: var(--ed-slide-h, 100%) !important; margin: 0 !important; z-index: 1; overflow: visible; visibility: var(--ed-slide-shown, hidden); background: var(--bg); box-shadow: 0 0 0 1px var(--ed-edge), 0 2px 6px rgba(0, 0, 0, 0.16), 0 12px 32px rgba(0, 0, 0, 0.18); clip-path: var(--ed-clip, none); }
html.beeson-editor .reveal .progress, html.beeson-editor .reveal .scrub, html.beeson-editor .reveal .slide-number, html.beeson-editor .theme-switch { display: none !important; }
`;

export const navShown = (): boolean => stored(NAV_KEY) !== '0' && !isPoster();
export const inSession = (): boolean => document.documentElement.classList.contains('beeson-in-session');
export const commentsShown = (): boolean => {
  try {
    return inSession() && sessionStorage.getItem(COMMENTS_KEY) === '1';
  } catch {
    return false;
  }
};
export const formatShown = (): boolean => stored(INSPECTOR_KEY) !== '0' && !phone() && !document.documentElement.classList.contains('beeson-viewer');

export const filesShown = (): boolean => inSession() && stored(FILES_KEY) === '1' && !phone();

export function keptWidth({ key, min, start, max }: PaneSize): number {
  const kept = Number(stored(key));
  return Number.isFinite(kept) && kept >= min && kept <= max ? kept : start;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const hundredth = (v: number): number => Math.floor(v * 100 + 1e-6) / 100;
const TAB_ROOM = 30;
export function fitMargin(v: Pick<Room, 'width' | 'height'>, size: Size): number {
  const across = (v.height * size.w) / size.h;
  return clamp(8 + (Math.min(v.width, across) - 400) / 10, across < v.width ? TAB_ROOM : 8, MARGIN);
}

export function fitScale(v: Pick<Room, 'width' | 'height'>, size: Size): number {
  const m = fitMargin(v, size);
  return Math.max(MIN_ZOOM / 4, hundredth(Math.min((v.width - 2 * m) / size.w, (v.height - 2 * m) / size.h)));
}

export const boxOf = (x: number, y: number, w: number, h: number): Record<string, string> => ({ '--ed-slide-x': `${x}px`, '--ed-slide-y': `${y}px`, '--ed-slide-w': `${w}px`, '--ed-slide-h': `${h}px`, '--ed-slide-shown': 'visible' });

export function reserve(): void {
  injectStyle('places', CSS);
  const html = document.documentElement;
  html.classList.add('beeson-editor');
  html.classList.toggle('beeson-in-session', /[?&]session(=|&|$)/.test(location.search) && location.protocol !== 'file:');
  html.classList.toggle('beeson-nav', navShown());
  html.classList.toggle('beeson-comments', commentsShown());
  html.classList.toggle('beeson-format', formatShown() && !commentsShown());
  html.classList.toggle('beeson-files', filesShown());
  for (const pane of [LEFT, RIGHT]) html.style.setProperty(pane.name, `${keptWidth(pane)}px`);
}

function placeSlide(size: Size): void {
  const cell = document.createElement('div');
  cell.className = 'beeson-edit-room';
  cell.style.cssText = `position: fixed; visibility: hidden; inset: var(--ed-top-row) var(--ed-insp-col) calc(var(--ed-status-row) + var(--ed-nav-row) + var(--ed-insp-row)) var(--ed-files-col)`;
  document.body.append(cell);
  const v = cell.getBoundingClientRect();
  cell.remove();
  const s = fitScale(v, size);
  const w = Math.ceil(size.w * s);
  const h = Math.ceil(size.h * s);
  const box = boxOf(v.left + (v.width - w) / 2, v.top + (v.height - h) / 2, w, h);
  const reveal = document.querySelector<HTMLElement>('.reveal:not(.beeson-peek)');
  for (const [name, value] of Object.entries(box)) reveal?.style.setProperty(name, value);
}

export function reserveSlide(size: Size): void {
  const place = () => {
    if (document.querySelector('.beeson-edit-canvas')) return removeEventListener('resize', place);
    if (innerWidth) reserve();
    placeSlide(size);
  };
  addEventListener('resize', place);
  place();
}
