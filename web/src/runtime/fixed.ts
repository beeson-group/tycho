/**
 * The format of a number with a fixed count of characters, for {@link formatFixed} and {@link fixedChars}.
 *
 * With `decimals`, the number is written with this many decimals, and its integer part is padded on the left with figure spaces to
 * `integers` digits, 1 by default. With `digits`, the number is written in scientific form, e.g. `1.600e−14`, with this many significant
 * digits and an exponent of `exponent` digits, 2 by default, padded with zeros. With `signed`, a place for the sign is kept before the
 * first digit. It is filled with a figure dash for a negative number and with a figure space otherwise. A format without `signed` is
 * written for numbers that are never negative.
 */
export type FixedFormat = { decimals: number; integers?: number; signed?: boolean } | { digits: number; exponent?: number; signed?: boolean };

const FIGURE_SPACE = ' ';
const FIGURE_DASH = '‒';
const MINUS = '−';

function sign(negative: boolean, f: FixedFormat): string {
  if (negative) return FIGURE_DASH;
  return f.signed === true ? FIGURE_SPACE : '';
}

function written(x: number, f: FixedFormat): string {
  if ('decimals' in f) {
    const body = Math.abs(x).toFixed(f.decimals);
    const negative = x < 0 && /[1-9]/.test(body);
    const whole = body.split('.')[0]!.length;
    return FIGURE_SPACE.repeat(Math.max(0, (f.integers ?? 1) - whole)) + sign(negative, f) + body;
  }
  const [mantissa, power] = Math.abs(x)
    .toExponential(Math.max(0, f.digits - 1))
    .split('e') as [string, string];
  const e = Number(power);
  const negative = x < 0 && /[1-9]/.test(mantissa);
  return `${sign(negative, f)}${mantissa}e${e < 0 ? MINUS : '+'}${String(Math.abs(e)).padStart(f.exponent ?? 2, '0')}`;
}

/**
 * Writes the number `x` in the format `format`. Every number of one format is written with the same count of characters and has the
 * same width in tabular figures, so that only its digits change with its value. Trailing zeros are kept, e.g. 0.5 is written as
 * `0.5000` with 4 decimals.
 *
 * A number that is not finite, e.g. a value that is not known yet, is written as the placeholder of the format, with a figure dash in
 * the place of each digit. A number with more integer digits than the format has places, or with a larger exponent, is written in full
 * and is wider.
 *
 * @example
 * ```js
 * tycho.formatFixed(0.5, { decimals: 4 }); // '0.5000'
 * tycho.formatFixed(-12.3, { decimals: 2, integers: 3, signed: true }); // ' ‒12.30'
 * tycho.formatFixed(1.6e-14, { digits: 2 }); // '1.6e−14'
 * tycho.formatFixed(NaN, { decimals: 4 }); // '‒.‒‒‒‒'
 * ```
 */
export function formatFixed(x: number, format: FixedFormat): string {
  if (Number.isFinite(x)) return written(x, format);
  return written(0, format).replace(/[0-9]/g, FIGURE_DASH);
}

/** Returns the count of characters of every number that {@link formatFixed} writes in the format `format`, for a part that reserves its width. */
export function fixedChars(format: FixedFormat): number {
  return written(0, format).length;
}
