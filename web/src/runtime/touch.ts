import { TAP_SLOP } from './parameters.js';

/**
 * Keeps the tap after a drag of `el` with a finger. Without this call, Chrome on a phone starts a scroll by momentum
 * after a quick drag, also where the CSS property `touch-action` turns scrolling off, and the next tap then only stops this scroll.
 *
 * @param el The element that is dragged.
 * @param options `sideways` leaves the drags along y to the page, and `signal` ends the effect.
 */
export function keepNextTap(el: HTMLElement, { sideways = false, signal }: { sideways?: boolean; signal?: AbortSignal } = {}): void {
  let from: PointerEvent | null = null;
  let handled: boolean | null = null;
  el.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'mouse' && (from === null || e.isPrimary)) [from, handled] = [e, null];
    },
    { signal },
  );
  el.addEventListener(
    'touchmove',
    (e) => {
      if (from === null) return;
      const { clientX, clientY } = e.targetTouches[0]!;
      const [dx, dy] = [Math.abs(clientX - from.clientX), Math.abs(clientY - from.clientY)];
      if (e.targetTouches.length > 1) handled ??= !sideways;
      if (Math.hypot(dx, dy) > TAP_SLOP.coarse) handled ??= !sideways || dx > dy;
      if (handled === true && e.cancelable) e.preventDefault();
    },
    { passive: false, signal },
  );
  for (const type of ['touchend', 'touchcancel'] as const)
    el.addEventListener(
      type,
      (e) => {
        if (e.targetTouches.length === 0) from = null;
      },
      { passive: true, signal },
    );
}
