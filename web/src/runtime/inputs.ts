export const CAPTURE_MS = 180;
export const PILL = 'border-radius: 99px; background: #fff; box-shadow: 0 0 0 1px #0004, 0 1px 4px #0002;';
export const spring = (u: number) => 1 + 3.2 * (u - 1) ** 3 + 2.2 * (u - 1) ** 2;

const SAMPLES = 24;
const SQUEEZE = 1.235;

const easing = (side: 1 | -1) =>
  `linear(${Array.from({ length: SAMPLES + 1 }, (_, i) => {
    const s = spring(i / SAMPLES);
    return Number((s + side * SQUEEZE * Math.max(0, s - 1)).toFixed(4));
  }).join(', ')})`;

export interface InputColors {
  foreground: string;
  background: string;
  track: string;
  accent: string;
  highlight: string;
}

const PART_COLORS: InputColors = {
  foreground: 'var(--fg)',
  background: 'var(--bg)',
  track: 'var(--track)',
  accent: 'var(--accent)',
  highlight: 'var(--highlight)',
};

export function switchCss(selector = 'input[type=checkbox]', { foreground, background, accent, highlight } = PART_COLORS): string {
  const moves = (left: 1 | -1, right: 1 | -1) =>
    `transition: left ${CAPTURE_MS}ms ${easing(left)}, right ${CAPTURE_MS}ms ${easing(right)}, box-shadow ${CAPTURE_MS}ms ease-out;`;
  return `
${selector} { appearance: none; -webkit-appearance: none; position: relative; flex: none; box-sizing: border-box; width: 44px; height: 20px; margin: 0; padding: 0;
  border: 0; border-radius: 99px; background: color-mix(in srgb, ${foreground} 24%, ${background}); transition: background-color 140ms ease-out; forced-color-adjust: none; }
${selector}::before { content: ''; position: absolute; top: 2px; bottom: 2px; left: 2px; right: 16px; ${PILL}
  ${moves(-1, 1)} }
${selector}:checked { background: var(--on, ${accent}); }
${selector}:checked::before { left: 16px; right: 2px; box-shadow: 0 0 0 1px color-mix(in srgb, ${background} 27%, transparent), 0 1px 4px #0002; ${moves(1, -1)} }
${selector}:indeterminate::before { left: 9px; right: 9px; }
${selector}:disabled { opacity: 0.45; }
${selector}:focus-visible { outline: 2px solid ${highlight}; outline-offset: 1px; }
@media (prefers-reduced-motion: reduce) { ${selector}, ${selector}::before, ${selector}:checked::before { transition: none; } }
`;
}

export function rangeCss(selector = 'input[type=range]', { foreground, track, highlight } = PART_COLORS): string {
  const thumb = `width: 20px; height: 16px; border: 0; ${PILL}`;
  const ring = `outline: 2px solid ${highlight}; outline-offset: 3px;`;
  return `
${selector} { -webkit-appearance: none; appearance: none; min-width: 0; height: 28px; margin: 0; background: none; cursor: pointer; forced-color-adjust: none; }
${selector}::-webkit-slider-runnable-track { height: 4px; border-radius: 2px;
  background: linear-gradient(to right, ${foreground} var(--p, 0%), ${track} var(--p, 0%)); }
${selector}::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; margin-top: -6px; ${thumb} }
${selector}::-moz-range-track { height: 4px; border-radius: 2px; background: ${track}; }
${selector}::-moz-range-progress { height: 4px; border-radius: 2px; background: ${foreground}; }
${selector}::-moz-range-thumb { ${thumb} }
${selector}:focus-visible { outline: none; }
${selector}:focus-visible::-webkit-slider-thumb { ${ring} }
${selector}:focus-visible::-moz-range-thumb { ${ring} }
${selector}:disabled { opacity: 0.45; cursor: default; }
@media (pointer: coarse) {
  ${selector} { height: 40px; }
  ${selector}::-webkit-slider-thumb { width: 32px; height: 22px; margin-top: -9px; }
  ${selector}::-moz-range-thumb { width: 32px; height: 22px; }
}
`;
}

export function fillRange(input: HTMLInputElement): void {
  const min = Number(input.min);
  const span = Number(input.max) - min;
  input.style.setProperty('--p', `${span > 0 ? (100 * (Number(input.value) - min)) / span : 0}%`);
}
