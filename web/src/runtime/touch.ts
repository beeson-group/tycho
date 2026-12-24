import { TAP_SLOP } from './parameters.js';

export function keepNextTap(el: HTMLElement, { sideways = false, signal }: { sideways?: boolean; signal?: AbortSignal } = {}): void {
  let from: PointerEvent | null = null;
  let handled: boolean | null = null;
  el.addEventListener(
    'pointerdown',
    (e) => {
      if (e.isPrimary) [from, handled] = [e, null];
      else handled ??= !sideways;
    },
    { signal },
  );
  el.addEventListener(
    'touchmove',
    (e) => {
      if (from === null) return;
      const { clientX, clientY } = e.targetTouches[0]!;
      const [dx, dy] = [Math.abs(clientX - from.clientX), Math.abs(clientY - from.clientY)];
      if (Math.hypot(dx, dy) > TAP_SLOP.coarse) handled ??= !sideways || dx > dy;
      if (handled === true && e.cancelable) e.preventDefault();
    },
    { passive: false, signal },
  );
  for (const type of ['touchend', 'touchcancel'] as const)
    el.addEventListener(
      type,
      (e) => {
        if (e.touches.length === 0) from = null;
      },
      { passive: true, signal },
    );
}
