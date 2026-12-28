/** The place of a press of the right button, given to the callbacks of {@link onRightButton}. */
export interface RightPress {
  pointerId: number;
  clientX: number;
  clientY: number;
}

const DRAG_PX = 4;

function isRight(e: PointerEvent): boolean {
  return e.button === 2 || (e.button === 0 && e.ctrlKey && e.pointerType === 'mouse' && /^(Mac|iP)/.test(navigator.platform));
}

function keepMenuClosed(): void {
  const end = new AbortController();
  const options = { capture: true, signal: end.signal };
  addEventListener('contextmenu', (e) => e.preventDefault(), options);
  addEventListener('pointerdown', () => end.abort(), options);
  addEventListener('keydown', (e) => (e.key === 'ContextMenu' || e.key === 'F10') && end.abort(), options);
}

/**
 * Calls `drag` or `click` for a press of the right button of the mouse, or of the barrel button of a pen, on `surface`, and keeps the menu of
 * the browser closed for both. On macOS, a press with Control is a press of the right button as well. The press is not sent to the other
 * listeners of `surface`. While another pointer or button is down, neither callback is called.
 *
 * @param surface The element that contains the plot.
 * @param options `drag` is called once, when the pointer is 4 px away from the press, and the pointer is then captured by `surface`. `click`
 *   is called when the button is released before. `on` returns true for a target of a press that is part of the plot, by default for every target.
 */
export function onRightButton(
  surface: HTMLElement | SVGElement,
  { drag, click, on = () => true }: { drag: (from: RightPress) => void; click: (from: RightPress) => void; on?: (target: EventTarget | null) => boolean },
): void {
  const down = new Set<number>();
  let press: RightPress | null = null;
  const listen = <K extends 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'mousedown'>(type: K, use: (e: HTMLElementEventMap[K]) => void) =>
    (surface as HTMLElement).addEventListener(type, use, true);
  const taken = (e: PointerEvent): RightPress | null => {
    const from = press?.pointerId === e.pointerId ? press : null;
    if (from !== null) press = null;
    return from;
  };
  const far = (from: RightPress, e: PointerEvent) => Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) >= DRAG_PX;
  listen('pointerdown', (e) => {
    down.add(e.pointerId);
    if (!isRight(e) || !on(e.target)) return;
    e.stopImmediatePropagation();
    keepMenuClosed();
    if (down.size > 1) return;
    press = { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY };
    surface.setPointerCapture(e.pointerId);
  });
  listen('mousedown', (e) => {
    if (e.button === 2 && (e.buttons & ~2) !== 0) keepMenuClosed();
  });
  listen('pointermove', (e) => {
    if (e.buttons === 0) taken(e);
    if (press === null || !far(press, e)) return;
    const from = taken(e);
    if (from !== null) drag(from);
  });
  listen('pointerup', (e) => {
    down.delete(e.pointerId);
    const from = taken(e);
    if (from !== null && !far(from, e)) click(from);
  });
  listen('pointercancel', (e) => {
    down.delete(e.pointerId);
    taken(e);
  });
}
