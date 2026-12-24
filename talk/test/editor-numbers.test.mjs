import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseNumber } from '../src/editor/ui/number.ts';

const FIELD = /<input\b[^>]*\btype\s*=\s*["']?number\b|\btype["']?\s*(?::|,|=(?!=))\s*["'`]number["'`]/gi;
const WORD = /\b(?:in|de)crease\b(?! Indent Level)|\b(?:in|de)crement\b/gi;
const SIGN = /\bbutton\b[^;\n]*(["'`])[+\-‐-―−＋]\1/gi;

const LATER = /\b(\w+)\.textContent = (["'`])[+\-‐-―−＋]\2(?![^]{0,200}?\1\.setAttribute\('aria-label', 'Add )/g;
const ICON = /["'`]chevron-up["'`]/g;

const steppers = (text) => [FIELD, WORD, SIGN, LATER, ICON].flatMap((kind) => [...text.matchAll(kind)].map((m) => ({ at: m.index, text: m[0] })));

test('no number of the editor is stepped, neither in a number field of the browser nor with buttons', () => {
  const files = ['src/editor', 'src/session', 'src/files'].flatMap((dir) => readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f)));
  assert.ok(files.includes(join('src/editor/inspector', 'controls.ts')));
  const found = files.flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    return steppers(text).map((s) => `${file}:${text.slice(0, s.at).split('\n').length}: ${s.text}`);
  });
  assert.deepEqual(found, []);
  for (const text of [
    "input.type = 'number';",
    "input.setAttribute('type', 'number');",
    '<input name="rows" type="number">',
    "for (const [b, what] of [[up, 'Increase'], [down, 'Decrease']]) b.setAttribute('aria-label', `${what} ${o.label}`);",
    "const more = make('button', '', '+');",
    "const less = button('−', 'Fewer rows');",
    "const more = make('button');\nmore.textContent = '+';",
    "const more = make('button');\nmore.append(glyph('chevron-up', 12));",
  ]) assert.ok(steppers(text).length > 0, text);
  for (const text of ["input.type = 'text';", "if (typeof v === 'number') return;", "label: 'Increase Indent Level'"]) assert.deepEqual(steppers(text), []);
});

test('a number is read with a comma or a point, with either minus sign, and with its unit', () => {
  for (const [text, number, unit] of [['12', 12], ['0,5', 0.5], ['.5', 0.5], ['−12.5', -12.5], ['-12,5', -12.5], [' 40 PX ', 40, 'px'], ['0.6 s', 0.6, 's'], ['−30°', -30, '°'], ['1.5×', 1.5, '×'], ['1.5x', 1.5, '×'], ['1e2', 100, 'px']]) {
    assert.equal(parseNumber(text, unit), number, text);
  }
  for (const text of ['', ' ', 'wide', '1.2.3', '1,000,000', '--3', 'Infinity', '3 kg', '50%', '2x']) assert.ok(Number.isNaN(parseNumber(text, 'px')), text);
});
