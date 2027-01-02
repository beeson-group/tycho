const REST = 2000;
const JITTER = 10;
const WITHIN = 500;
const ON = '.theme-switch:hover, .beeson-live-pill:hover';

export function initControls(): void {
  const { classList } = document.documentElement;
  let x = NaN;
  let y = NaN;
  let since = -Infinity;
  let moved = 0;
  let waiting = false;
  const rest = () => {
    const left = moved + REST - performance.now();
    waiting = left > 0;
    if (waiting) setTimeout(rest, left);
    else if (!document.querySelector(ON)) classList.add('idle');
  };
  const wake = () => {
    moved = performance.now();
    if (waiting) return;
    classList.remove('idle');
    waiting = true;
    setTimeout(rest, REST);
  };
  classList.add('idle');
  document.addEventListener('pointermove', (ev) => {
    if (ev.pointerType === 'touch') return;
    const far = Math.abs(ev.screenX - x) + Math.abs(ev.screenY - y) > JITTER;
    if (far || ev.timeStamp - since > WITHIN) {
      x = ev.screenX;
      y = ev.screenY;
      since = ev.timeStamp;
    }
    if (far || (!waiting && !classList.contains('idle'))) wake();
  }, { capture: true, passive: true });
  const stay = () => {
    if (!classList.contains('idle')) wake();
  };
  document.documentElement.addEventListener('pointerleave', stay);
  document.addEventListener('beeson:theme', stay);
}
