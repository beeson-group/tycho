import type { TextRun } from './paint.js';
import { MATH_FONT, MATH_SIZE } from './math-font.js';

type Face = NonNullable<TextRun['math']>;
type Shift = 'sub' | 'sup';

const named = (names: string, characters: string) => names.split(' ').map((name, i) => [name, [...characters][i]!] as const);

const SYMBOLS = new Map([
  ...named(
    'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega',
    'αβγδεζηθικλμνξοπρστυφχψω',
  ),
  ...named('Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega cdot times pm', 'ΓΔΘΛΞΠΣΥΦΨΩ·×±'),
]);
const LETTERS = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzαβγδεζηθικλμνξοπρστυφχψω');
const FUNCTIONS = new Set(['ln', 'log', 'max']);
const UPRIGHT = new Set('0123456789 ()[]|/,.:;=<>+−×·±ℒΓΔΘΛΞΠΣΥΦΨΩ');
const DOTTED = new Set('ȧḃċḋėḟġḣṁṅȯṗṙṡṫẇẋẏż');
const SCRIPTS = {
  sub: new Map(named('0 1 2 3 4 5 6 7 8 9 + − a e h k l m n o p s t x', '₀₁₂₃₄₅₆₇₈₉₊₋ₐₑₕₖₗₘₙₒₚₛₜₓ')),
  sup: new Map(named('0 1 2 3 4 5 6 7 8 9 + −', '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻')),
};

function join(runs: TextRun[], run: TextRun): void {
  const last = runs.at(-1);
  if (last !== undefined && last.over === undefined && run.over === undefined && last.math === run.math && last.shift === run.shift) last.text += run.text;
  else runs.push({ ...run });
}

function mathRuns(source: string): TextRun[] | null {
  const tokens = [...source.matchAll(/\\[A-Za-z]+(?: +(?![-+−±×·=<>]))?|[^]/gu)].map((m) => (m[0].length > 1 ? m[0].trimEnd() : m[0]));
  let at = 0;

  const group = (): string[] | null => {
    if (tokens[at] !== '{') return at < tokens.length ? [tokens[at++]!] : null;
    const end = tokens.indexOf('}', at);
    const inside = tokens.slice(at + 1, end);
    at = end + 1;
    return end < 0 || inside.length === 0 ? null : inside;
  };

  const symbol = (token: string): [string, Face] | null => {
    const character = token === '-' ? '−' : token.length > 1 ? SYMBOLS.get(token.slice(1)) : token;
    if (character === undefined) return FUNCTIONS.has(token.slice(1)) ? [token.slice(1), 'roman'] : null;
    if (UPRIGHT.has(character)) return [character, 'roman'];
    return LETTERS.has(character) ? [character, 'italic'] : null;
  };

  const fraction = (over: (string[] | null)[]): TextRun | null => {
    const parts = over.map((inside) => {
      const runs: TextRun[] = [];
      for (const token of inside ?? []) {
        const found = symbol(token);
        if (found === null) return null;
        join(runs, { text: found[0], math: found[1] });
      }
      return runs.length === 0 ? null : runs;
    });
    const [top, bottom] = parts;
    if (!top || !bottom) return null;
    const text = [top, bottom]
      .map(runText)
      .map((part) => (/^[\p{L}\d]+$/u.test(part) ? part : `(${part})`))
      .join('/');
    return { text: text === '1/2' ? '½' : text, math: 'roman', over: [top, bottom] };
  };

  const scripted = (inside: string[], shift: Shift): TextRun[] | null => {
    const runs: TextRun[] = [];
    for (const token of inside) {
      const found = symbol(token);
      if (found === null) return null;
      join(runs, { text: found[0], math: found[1], shift });
    }
    return runs.map((run) => {
      const characters = [...run.text].map((c) => SCRIPTS[shift].get(c));
      return run.math === 'roman' && !characters.includes(undefined) ? { ...run, text: characters.join('') } : run;
    });
  };

  const runs: TextRun[] = [];
  while (at < tokens.length) {
    const token = tokens[at++]!;
    if (token === '_' || token === '^') {
      const inside = group();
      const shifted = inside && scripted(inside, token === '_' ? 'sub' : 'sup');
      if (!shifted) return null;
      shifted.forEach((run) => join(runs, run));
    } else if (token === '\\dot') {
      const letter = `${group()?.join('')}\u0307`.normalize('NFC');
      if (!DOTTED.has(letter)) return null;
      join(runs, { text: letter, math: 'italic' });
    } else if (token === '\\frac' || token === '½') {
      const run = fraction(token === '½' ? [['1'], ['2']] : [group(), group()]);
      if (run === null) return null;
      join(runs, run);
    } else if (token === '\\mathcal') {
      if (group()?.join('') !== 'L') return null;
      join(runs, { text: 'ℒ', math: 'roman' });
    } else if (token === '\\mathrm') {
      const text = group()?.join('') ?? '';
      if (!/^[A-Za-z0-9 ]+$/.test(text)) return null;
      join(runs, { text, math: 'roman' });
    } else {
      const found = symbol(token);
      if (found === null) return null;
      const spaced = FUNCTIONS.has(found[0]) && /^(\\|[A-Za-z0-9])/.test(tokens[at] ?? '');
      join(runs, { text: spaced ? `${found[0]} ` : found[0], math: found[1] });
    }
  }
  return runs;
}

const PARSED_LABELS = 256;
const parsed = new Map<string, readonly TextRun[]>();

export function labelRuns(label: string): readonly TextRun[] {
  if (!label.includes('$')) return label === '' ? [] : [{ text: label }];
  const known = parsed.get(label);
  if (known !== undefined) return known;
  const runs: TextRun[] = [];
  label.split(/((?<!\\)\$(?!\s)[^$]+(?<![\s\\])\$(?!\d))/).forEach((part, i) => {
    const symbols = i % 2 === 1 ? mathRuns(part.slice(1, -1)) : null;
    for (const run of symbols ?? (part === '' ? [] : [{ text: part.replaceAll('\\$', '$') }])) join(runs, run);
  });
  if (parsed.size >= PARSED_LABELS) parsed.clear();
  parsed.set(label, runs);
  return runs;
}

export const runText = (runs: readonly TextRun[]): string => runs.map((run) => run.text).join('');

/** The label `label` as plain text with Unicode symbols, e.g. `Initial x, x₀` for `Initial $x$, $x_0$`. It is used where a font cannot be set, e.g. in a menu. */
export const plainLabel = (label: string): string => runText(labelRuns(label));

export const SHIFTS = {
  sub: { size: 0.7, drop: 0.18 },
  'point-sub': { size: 0.88, drop: 0.2 },
  sup: { size: 0.7, drop: -0.42 },
};

export const pointRuns = (runs: readonly TextRun[]): readonly TextRun[] => runs.map((run) => (run.shift === 'sub' ? { ...run, shift: 'point-sub' } : run));
export function pointLabel(label: string): string | readonly TextRun[] {
  const runs = labelRuns(label);
  return runs.some((run) => run.shift === 'sub') ? pointRuns(runs) : label;
}

export const FRACTION = { size: 0.7, rise: 0.43, drop: 0.42, axis: 0.25, rule: 0.04, space: 0.12 };
const LINE_CENTER = 0.3425;

const em = (n: number): string => `${Number(n.toFixed(4))}em`;

function fractionParts(over: NonNullable<TextRun['over']>): HTMLElement[] {
  const [top, bottom] = over.map((runs, i) => {
    const part = document.createElement('span');
    part.style.cssText = `display: block; position: relative; font-size: ${100 * FRACTION.size}%; top: ${em((i === 0 ? -FRACTION.rise : FRACTION.drop) / FRACTION.size)}`;
    part.append(
      ...runs.map((r) => {
        const run = document.createElement('span');
        run.style.fontStyle = r.math === 'italic' ? 'italic' : 'normal';
        run.textContent = r.text;
        return run;
      }),
    );
    return part;
  });
  const rule = document.createElement('span');
  rule.textContent = '/';
  rule.style.cssText = `position: absolute; left: ${em(FRACTION.space)}; right: ${em(FRACTION.space)}; height: 0; overflow: hidden; border-top: ${em(FRACTION.rule)} solid; top: ${em(LINE_CENTER * FRACTION.size - FRACTION.axis - FRACTION.rule / 2)}`;
  return [top!, rule, bottom!];
}

const lastWritten = new WeakMap<HTMLElement, string>();

/**
 * Writes the label `label` into the element `element`, with each symbol between dollar signs, e.g. the `$\mu$` of `Mass ratio, $\mu$`, set in the font of
 * the symbols. The commands are those of LaTeX. A symbol with a command that is not supported is written as its source, and a dollar sign is written as `\$`.
 */
export function writeLabel(element: HTMLElement, label: string | readonly TextRun[]): void {
  const key = typeof label === 'string' ? label : label.map((r) => `${r.over ? '/' : ''}${r.shift ?? ''}\u0000${r.math ?? ''}\u0000${r.text}`).join('\u0001');
  if (lastWritten.get(element) === key) return;
  lastWritten.set(element, key);
  const runs = typeof label === 'string' ? labelRuns(label) : label;
  if (runs.every((r) => r.math === undefined && r.shift === undefined)) {
    element.textContent = runText(runs);
    return;
  }
  element.replaceChildren(
    ...runs.map((r) => {
      const run = document.createElement('span');
      const scale = (r.shift === undefined ? 1 : SHIFTS[r.shift].size) * (r.math === undefined ? 1 : MATH_SIZE);
      run.textContent = r.text;
      if (r.math !== undefined) {
        run.style.fontFamily = MATH_FONT;
        run.style.fontStyle = r.math === 'italic' ? 'italic' : 'normal';
        run.style.fontWeight = 'normal';
        run.style.lineHeight = '0';
      }
      if (r.over !== undefined) {
        run.style.display = 'inline-block';
        run.style.position = 'relative';
        run.style.padding = `0 ${em(FRACTION.space)}`;
        run.style.textAlign = 'center';
        run.style.whiteSpace = 'nowrap';
        run.replaceChildren(...fractionParts(r.over));
      }
      if (scale !== 1) run.style.fontSize = `${Number((scale * 100).toFixed(2))}%`;
      if (r.shift !== undefined) {
        run.style.position = 'relative';
        run.style.top = em(SHIFTS[r.shift].drop / scale);
      }
      return run;
    }),
  );
}
