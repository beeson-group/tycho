import { fillRange, rangeCss, switchCss } from '../../../../web/src/runtime/inputs.ts';
import { injectStyle, make } from './dom.ts';

const COLORS = { foreground: 'var(--ed-ink)', background: 'var(--ed-panel)', track: 'var(--ed-faint)', accent: 'var(--ed-ink)', highlight: 'var(--ed-focus)' };

export function install(): void {
  injectStyle('inputs', `${switchCss('html.beeson-editor .ed-switch', COLORS)}${rangeCss('html.beeson-editor .ed-slider', COLORS)}`);
}

export function switchInput(): HTMLInputElement {
  const input = make('input', 'ed-switch');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  return input;
}

export function slider(label: string, min: number, max: number, step: number | 'any'): HTMLInputElement {
  const input = make('input', 'ed-slider');
  Object.assign(input, { type: 'range', min: String(min), max: String(max), step: String(step) });
  input.setAttribute('aria-label', label);
  input.addEventListener('input', () => fillRange(input));
  fillRange(input);
  return input;
}

export function slideTo(input: HTMLInputElement, value: number): void {
  input.value = String(value);
  fillRange(input);
}
