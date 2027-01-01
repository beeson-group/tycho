import { injectStyle, phone, PHONE, stored } from '../ui/dom.ts';

export type Size = { w: number; h: number };
export type Room = { left: number; top: number; width: number; height: number };

export const NAV_KEY = 'beeson-nav';
export const NAV_WIDTH_KEY = 'beeson-nav-w';
export const NAV_MIN = 140;
export const NAV_MAX = 360;
export const NAV_DEFAULT = 200;
export const INSPECTOR_KEY = 'beeson-inspector';
const INSPECTOR_W = 288;
export const SOLO = `(max-width: ${2 * (NAV_MIN + INSPECTOR_W) - 0.02}px)`;
export const COMMENTS_KEY = 'beeson-session-comments-pane';
export const TOOLBAR_KEY = 'beeson-toolbar-hidden';
export const RULERS_KEY = 'beeson-edit-rulers';
export const RULER = 18;
export const TITLE_H = 28;
export const TOOLBAR_H = 52;
export const STATUS_H = 28;
export const PEOPLE_H = 36;
const SWITCH_H = 36;
export const TWO_ROWS = '(max-width: 799.98px)';
export const MARGIN = 32;
export const MIN_ZOOM = 0.1;

const TOKENS_LIGHT = `--ed-bg: #f7f7f8; --ed-panel: #fff; --ed-text: #1d1d1f; --ed-muted: #636368; --ed-faint: #a9a9ae; --ed-line: #e2e2e4; --ed-canvas: #ededef; --ed-select: #8a2be2; --ed-on-select: #fff; --ed-highlight: #e2e2e5; --ed-ink: #1d1d1f; --ed-on-ink: #fff; --ed-guide: #e0651f; --ed-error: #d70015; --ed-menu: rgba(255, 255, 255, 0.97); --ed-menu-line: rgba(0, 0, 0, 0.14); --ed-control: #fff; --ed-control-line: #c6c6ca; --ed-segment: #fff; --ed-focus: #8a2be2; --ed-hover: rgba(0, 0, 0, 0.06); --ed-pressed: rgba(0, 0, 0, 0.11); --ed-edge: rgba(0, 0, 0, 0.16); color-scheme: light;`;
const TOKENS_DARK = `--ed-bg: #2b2b2d; --ed-panel: #232325; --ed-text: #ececee; --ed-muted: #a6a6ab; --ed-faint: #5e5e63; --ed-line: #3b3b3e; --ed-canvas: #1a1a1c; --ed-select: #9d47d8; --ed-on-select: #fff; --ed-highlight: #48484c; --ed-ink: #f2f2f4; --ed-on-ink: #1d1d1f; --ed-guide: #f08050; --ed-error: #ff6961; --ed-menu: rgba(44, 44, 46, 0.94); --ed-menu-line: rgba(255, 255, 255, 0.12); --ed-control: #3a3a3c; --ed-control-line: #4a4a4e; --ed-segment: #636366; --ed-focus: #c94fe6; --ed-hover: rgba(255, 255, 255, 0.07); --ed-pressed: rgba(255, 255, 255, 0.13); --ed-edge: rgba(255, 255, 255, 0.14); color-scheme: dark;`;
export const PANES = ':is(.beeson-steps, .beeson-format, .beeson-comments, .beeson-history-panel)';

export const LAYOUT_VARS = ['--ed-nav-col', '--ed-insp-col', '--ed-insp-row', '--ed-notes-row', '--ed-people-row', '--ed-tool-row', '--ed-top-row', '--ed-nav-w'];
export const LAYOUT_AT = ':is(body.reveal-viewport, .beeson-edit-peek, .beeson-edit-resize, .beeson-find, .beeson-edit-titlebar, .beeson-place-probe)';

const CSS = `
${LAYOUT_VARS.map((p) => `@property ${p} { syntax: '*'; inherits: false; }`).join('\n')}
html:root.beeson-editor { ${TOKENS_LIGHT} --ed-switch-row: ${SWITCH_H}px; --ed-font: system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, sans-serif; }
@media (prefers-color-scheme: dark) { html:root.beeson-editor { ${TOKENS_DARK} } }
html.beeson-editor ${LAYOUT_AT} { --ed-nav-col: 0px; --ed-insp-col: 0px; --ed-insp-row: 0px; --ed-notes-row: 0px; --ed-people-row: 0px; --ed-tool-row: ${TOOLBAR_H}px; --ed-top-row: calc(${TITLE_H}px + var(--ed-people-row) + var(--ed-tool-row) + 1px); }
html.beeson-editor.beeson-no-toolbar ${LAYOUT_AT} { --ed-tool-row: 0px; }
html.beeson-editor.beeson-nav ${LAYOUT_AT} { --ed-nav-col: clamp(${NAV_MIN}px, calc(50vw - var(--ed-insp-col)), var(--ed-nav-w, ${NAV_DEFAULT}px)); }
html.beeson-editor${PANES} ${LAYOUT_AT} { --ed-insp-col: ${INSPECTOR_W}px; }
html.beeson-editor.beeson-notes ${LAYOUT_AT} { --ed-notes-row: var(--beeson-pane, 200px); }
@media ${TWO_ROWS} { html.beeson-editor.beeson-in-session ${LAYOUT_AT} { --ed-people-row: ${PEOPLE_H}px; } }
@media ${SOLO} {
  html.beeson-editor.beeson-nav ${LAYOUT_AT} { --ed-nav-col: ${NAV_MIN}px; }
  html.beeson-editor.beeson-nav${PANES} ${LAYOUT_AT} { --ed-nav-col: 0px; }
}
@media ${PHONE} {
  html.beeson-editor${PANES} ${LAYOUT_AT} { --ed-insp-col: 0px; }
  html.beeson-editor${PANES}:not(.beeson-history) ${LAYOUT_AT} { --ed-insp-row: 45%; }
}
html.beeson-editor, html.beeson-editor body { background: var(--ed-canvas); }
html.beeson-editor .reveal:not(.beeson-peek) { position: fixed !important; inset: auto !important; left: var(--ed-slide-x, 0px) !important; top: var(--ed-slide-y, 0px) !important; width: var(--ed-slide-w, 100%) !important; height: var(--ed-slide-h, 100%) !important; margin: 0 !important; z-index: 1; overflow: visible; visibility: var(--ed-slide-shown, hidden); background: var(--bg); box-shadow: 0 0 0 1px var(--ed-edge), 0 2px 6px rgba(0, 0, 0, 0.16), 0 12px 32px rgba(0, 0, 0, 0.18); clip-path: var(--ed-clip, none); }
html.beeson-editor .reveal .progress, html.beeson-editor .reveal .scrub, html.beeson-editor .reveal .slide-number, html.beeson-editor .theme-switch { display: none !important; }
`;

export function writeNavWidth(px: number): void {
  document.documentElement.style.setProperty('--ed-nav-w', `${px}px`);
  injectStyle('nav-w', '').textContent = `html.beeson-editor ${LAYOUT_AT} { --ed-nav-w: ${px}px; }`;
}

export const navShown = (): boolean => stored(NAV_KEY) !== '0' && !phone();
export const inSession = (): boolean => document.documentElement.classList.contains('beeson-in-session');
export const commentsShown = (): boolean => {
  try {
    return inSession() && sessionStorage.getItem(COMMENTS_KEY) === '1';
  } catch {
    return false;
  }
};
export const formatShown = (): boolean => stored(INSPECTOR_KEY) !== '0' && !phone() && !document.documentElement.classList.contains('beeson-viewer');
export const rulersShown = (): boolean => stored(RULERS_KEY) === '1';

export function navWidth(): number {
  const kept = Number(stored(NAV_WIDTH_KEY));
  return Number.isFinite(kept) && kept >= NAV_MIN && kept <= NAV_MAX ? kept : NAV_DEFAULT;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const hundredth = (v: number): number => Math.floor(v * 100 + 1e-6) / 100;
export const fitMargin = (v: Pick<Room, 'width' | 'height'>, size: Size): number => clamp(8 + (Math.min(v.width, (v.height * size.w) / size.h) - 400) / 10, 8, MARGIN);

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
  html.classList.toggle('beeson-no-toolbar', stored(TOOLBAR_KEY) === '1');
  writeNavWidth(navWidth());
}

function placeSlide(size: Size): void {
  const cell = document.createElement('div');
  cell.className = 'beeson-place-probe';
  cell.style.cssText = `position: fixed; visibility: hidden; inset: var(--ed-top-row) var(--ed-insp-col) calc(${STATUS_H}px + var(--ed-insp-row)) var(--ed-nav-col)`;
  document.body.append(cell);
  const r = cell.getBoundingClientRect();
  cell.remove();
  const ruler = rulersShown() ? RULER : 0;
  const v = { left: r.left + ruler, top: r.top + ruler, width: r.width - ruler, height: r.height - ruler };
  const s = fitScale(v, size);
  const w = Math.ceil(size.w * s);
  const h = Math.ceil(size.h * s);
  const box = boxOf(v.left + (v.width - w) / 2, v.top + (v.height - h) / 2, w, h);
  injectStyle('canvas-box', '').textContent = `.reveal:not(.beeson-peek) { ${Object.entries(box).map(([k, x]) => `${k}: ${x};`).join(' ')} }`;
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
