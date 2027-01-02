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
  let timer = 0;
  const rest = () => {
    const left = moved + REST - performance.now();
    timer = left > 0 ? window.setTimeout(rest, left) : 0;
    if (!timer && !document.querySelector(ON)) classList.add('idle');
  };
  const wake = () => {
    moved = performance.now();
    if (timer) return;
    classList.remove('idle');
    timer = window.setTimeout(rest, REST);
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
    if (far || (!timer && !classList.contains('idle'))) wake();
  }, { capture: true, passive: true });
  const stay = () => {
    if (!classList.contains('idle')) wake();
  };
  document.documentElement.addEventListener('pointerleave', stay);
  document.addEventListener('beeson:theme', stay);
}
