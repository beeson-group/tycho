import { always, eventually, extract } from '@antithesishq/bombadil';
import { actions, registerCustomAction, weighted } from '@antithesishq/bombadil/browser';

export { noConsoleErrors, noHttpErrorCodes, noUncaughtExceptions, noUnhandledPromiseRejections } from '@antithesishq/bombadil/browser/defaults';
import { defaultActions } from '@antithesishq/bombadil/browser/defaults';

const CONTROLS = 'button:not([disabled]), select:not([disabled]), input:not([disabled]), [role="tab"], [role="switch"], [role="checkbox"]';

const viewer = extract((state) => {
  const doc = state.document;
  const root = doc.documentElement;
  const element = doc.querySelector('tycho-viewer');
  const shadow = element?.shadowRoot ?? null;
  const box = (node) => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  };
  const onScreen = (rect) => rect.left < root.clientWidth && rect.top < root.clientHeight && rect.left + rect.width > 0 && rect.top + rect.height > 0;
  const deep = (root, selector) =>
    root === null ? [] : [...root.querySelectorAll(selector), ...[...root.querySelectorAll('*')].flatMap((n) => deep(n.shadowRoot, selector))];
  const canvases = shadow ? [...shadow.querySelectorAll('canvas')].map(box) : [];
  const controls = deep(doc, CONTROLS).filter((node) => node.getClientRects().length > 0).length;
  const strip = shadow?.querySelector('tycho-tool-strip') ?? null;
  const shown = strip !== null && strip.getClientRects().length > 0;
  const zoom = strip?.shadowRoot?.querySelector('button[data-tool="zoom"]') ?? null;
  return {
    ready: element?.state != null,
    viewer: element ? box(element) : null,
    canvases,
    controls,
    playing: element?.playing === true,
    shown: element !== null && doc.visibilityState === 'visible' && element.getClientRects().length > 0 && onScreen(box(element)),
    time: element?.state != null ? element.time : null,
    overflow: root.scrollWidth - root.clientWidth,
    window: { width: root.clientWidth, height: root.clientHeight },
    strip: shown ? box(strip) : null,
    stripPanel: shown && strip.parentElement !== null ? box(strip.parentElement) : null,
    zoomPressed: zoom?.getAttribute('aria-pressed') === 'true',
    zoomArmed: shadow?.querySelector('.zoomveil') != null,
  };
});

const ready = () => viewer.current.ready;

export const viewer_stays_mounted_with_a_canvas = always(() => {
  if (!ready()) return true;
  const { viewer: box, canvases } = viewer.current;
  return box !== null && box.width > 0 && box.height > 0 && canvases.some((canvas) => canvas.width > 0 && canvas.height > 0);
});

export const no_horizontal_overflow = always(() => !ready() || viewer.current.overflow <= 1);

export const playback_advances_the_clock = always(() => {
  const running = () => ready() && viewer.current.playing && viewer.current.shown;
  if (!running()) return true;
  const start = viewer.current.time;
  return eventually(() => !running() || viewer.current.time !== start).within(5, 'seconds');
});

export const tool_strip_stays_inside_its_panel = always(() => {
  const { strip, stripPanel } = viewer.current;
  if (!ready() || strip === null || stripPanel === null) return true;
  const inside = (a, b) =>
    a.left >= b.left - 0.5 && a.top >= b.top - 0.5 && a.left + a.width <= b.left + b.width + 0.5 && a.top + a.height <= b.top + b.height + 0.5;
  return stripPanel.width < strip.width + 12 || stripPanel.height < strip.height + 12 || inside(strip, stripPanel);
});

export const zoom_tool_is_pressed_while_armed = always(() => !ready() || viewer.current.zoomPressed === viewer.current.zoomArmed);

const clickControl = registerCustomAction('clickControl', async (document, _window, index) => {
  const deep = (root, selector) =>
    root == null ? [] : [...root.querySelectorAll(selector), ...[...root.querySelectorAll('*')].flatMap((n) => deep(n.shadowRoot, selector))];
  const controls = deep(document, CONTROLS).filter((node) => node.getClientRects().length > 0);
  controls[index % Math.max(controls.length, 1)]?.click();
});

const pageControls = actions(() =>
  viewer.current.controls > 0 ? Array.from({ length: viewer.current.controls }, (_, index) => clickControl(index)) : ['Wait'],
);

const viewerKeys = actions(() => [75, 37, 39, 36, 35, 32, 27].map((code) => ({ PressKey: { code } })));

const camera = actions(() => {
  const { width, height } = viewer.current.window;
  const visible = (canvas) => {
    const [left, top] = [Math.max(canvas.left, 0), Math.max(canvas.top, 0)];
    return { left, top, width: Math.min(canvas.left + canvas.width, width) - left, height: Math.min(canvas.top + canvas.height, height) - top };
  };
  const box = viewer.current.canvases.map(visible).find((canvas) => canvas.width > 8 && canvas.height > 8);
  if (!ready() || !box) return ['Wait'];
  const point = (fx, fy) => ({ x: Math.round(box.left + box.width * fx), y: Math.round(box.top + box.height * fy) });
  return [
    { MouseDrag: { from: point(0.5, 0.5), to: point(0.7, 0.4), steps: 8, delayMillis: 10 } },
    { MouseDrag: { from: point(0.3, 0.6), to: point(0.5, 0.5), steps: 8, delayMillis: 10 } },
    { ScrollDown: { origin: point(0.5, 0.5), distance: 120 } },
    { ScrollUp: { origin: point(0.5, 0.5), distance: 120 } },
  ];
});

export const fuzz = weighted([
  [3, defaultActions],
  [4, pageControls],
  [2, viewerKeys],
  [2, camera],
]);
