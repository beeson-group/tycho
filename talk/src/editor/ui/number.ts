import { make } from './dom.ts';

const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

export function parseNumber(text: string): number {
  const t = text.replace(/[−‒]/g, '-').replace(/\s/g, '').replace(/(?:px|[s°×x%])$/i, '').replace(',', '.');
  return DECIMAL.test(t) ? Number(t) : NaN;
}

export function numberInput(name: string, min: number, step: (by: number) => void): HTMLInputElement {
  const input = make('input');
  input.type = 'text';
  input.inputMode = min < 0 ? 'text' : 'decimal';
  input.autocomplete = 'off';
  input.name = name;
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
    ev.preventDefault();
    step((ev.key === 'ArrowUp' ? 1 : -1) * (ev.shiftKey ? 10 : 1));
    input.select();
  });
  return input;
}

export function boundedInput(name: string, value: number, min: number, max: number): HTMLInputElement {
  const input = numberInput(name, min, (by) => {
    const typed = parseNumber(input.value);
    input.value = String(Math.min(max, Math.max(min, (Number.isFinite(typed) ? typed : value) + by)));
  });
  input.value = String(value);
  return input;
}
