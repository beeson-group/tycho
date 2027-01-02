export const CONIC = 'r = \\frac{a \\left(1 - e^2\\right)}{1 + e \\cos\\theta}';
export const FORMULA = '\\frac{\\mathrm{d}A}{\\mathrm{d}t}\n  = \\frac{1}{2} r^2 \\dot{\\theta}';
const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const escape = (text: string) => text.replace(/[&<>]/g, (c) => ESCAPES[c]);

function colored(text: string, pattern: RegExp, paint: (match: RegExpExecArray) => string): string {
  let out = '',
    at = 0;
  for (const match of text.matchAll(pattern)) {
    out += escape(text.slice(at, match.index)) + paint(match);
    at = match.index + match[0].length;
  }
  return out + escape(text.slice(at));
}
const span = (kind: string, text: string) => `<span class="${kind}">${escape(text)}</span>`;

export const html = (text: string) =>
  colored(text, /(<\/?[\w-]*|>)|([\w-]+)(=)("[^"]*"?)/g, ([, tag, name, equals, value]) =>
    tag ? span('tag', tag) : span('name', name) + span('sign', equals) + span('value', value),
  );
export const tex = (text: string) =>
  colored(text, /(\\(?:[a-zA-Z]+|.)?)|([{}^_&])/g, ([, command, sign]) => (command ? span('tag', command) : span('sign', sign)));

export class Source {
  readonly box = document.createElement('div');
  readonly area = document.createElement('textarea');
  private readonly pre = document.createElement('pre');
  private readonly typist = document.createElement('div');
  private readonly paint: (text: string) => string;
  onedit: (text: string) => void = () => {};
  private text = '';

  constructor(label: string, paint: (text: string) => string) {
    this.paint = paint;
    this.box.className = 'source';
    this.typist.className = 'typist';
    this.typist.hidden = true;
    this.box.append(this.pre, this.area, this.typist);
    for (const [name, value] of Object.entries({ autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', 'aria-label': label }))
      this.area.setAttribute(name, value);
    this.area.spellcheck = false;
    this.area.oninput = () => {
      this.show(this.area.value);
      this.onedit(this.text);
    };
  }

  get value() {
    return this.text;
  }

  show(text: string) {
    this.text = text;
    if (this.area.value !== text) this.area.value = text;
    this.pre.innerHTML = this.paint(text) + '\u200b';
  }

  replace(from: number, to: number, text: string) {
    this.area.setRangeText(text, from, to, 'preserve');
    this.show(this.area.value);
    this.onedit(this.text);
  }

  private metrics() {
    const style = getComputedStyle(this.pre),
      pen = (this.pen ??= document.createElement('canvas').getContext('2d')!);
    pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return { wide: pen.measureText('0'.repeat(50)).width / 50, tall: parseFloat(style.lineHeight) };
  }
  private pen: CanvasRenderingContext2D | undefined;

  fit() {
    const k = matchMedia('(pointer: coarse)').matches ? Math.min(1, parseFloat(getComputedStyle(this.pre).fontSize) / 16) : 1;
    this.area.style.cssText = k < 1 ? `font-size: 16px; width: ${100 / k}%; height: ${100 / k}%; transform: scale(${k})` : '';
  }

  mark(offset: number | null) {
    const at = this.caret(offset ?? 0);
    this.typist.hidden = offset === null;
    this.typist.style.transform = `translate(${at.x}px, ${at.y + at.height / 2}px) translateY(-50%)`;
  }

  caret(offset = this.area.selectionStart) {
    const before = this.text.slice(0, offset).split('\n'),
      { wide, tall } = this.metrics();
    return { x: before.at(-1)!.length * wide, y: (before.length - 1) * tall, height: tall };
  }

  offset(x: number, y: number) {
    const rows = this.text.split('\n'),
      { wide, tall } = this.metrics(),
      row = Math.max(0, Math.min(rows.length - 1, Math.floor(y / tall))),
      column = Math.max(0, Math.min(rows[row].length, Math.round(x / wide)));
    return rows.slice(0, row).reduce((sum, line) => sum + line.length + 1, 0) + column;
  }
}

export function closed(source: string): string {
  const count = (pattern: RegExp) => (source.match(pattern) ?? []).length,
    open = count(/(?<!\\)\{/g) - count(/(?<!\\)\}/g);
  return source + (open > 0 ? '}'.repeat(open) : '');
}
