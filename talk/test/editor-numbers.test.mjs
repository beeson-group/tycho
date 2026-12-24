import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseNumber } from '../src/editor/ui/number.ts';

const FIELD = /<input\b[^>]*\btype\s*=\s*["']?number\b|\btype["']?\s*(?::|,|=(?!=))\s*["'`]number["'`]/gi;
const WORD = /\b(?:in|de)crease\b(?! Indent Level)|\b(?:in|de)crement\b/gi;
const SIGN = /\bbutton\b[^;\n]*(["'`])[+\-‐-―−＋]\1/gi;

const steppers = (text) => [FIELD, WORD, SIGN].flatMap((kind) => [...text.matchAll(kind)].map((m) => ({ at: m.index, text: m[0] })));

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
  ]) assert.ok(steppers(text).length > 0, text);
  for (const text of ["input.type = 'text';", "if (typeof v === 'number') return;", "label: 'Increase Indent Level'"]) assert.deepEqual(steppers(text), []);
});

test('a number is read with a comma or a point, with either minus sign, and with its unit', () => {
  for (const [text, number] of [['12', 12], ['0,5', 0.5], ['.5', 0.5], ['−12.5', -12.5], ['-12,5', -12.5], [' 40 px ', 40], ['0.6 s', 0.6], ['−30°', -30], ['1.5×', 1.5], ['1.5x', 1.5], ['140 %', 140], ['1e2', 100]]) {
    assert.equal(parseNumber(text), number, text);
  }
  for (const text of ['', ' ', 'wide', '1.2.3', '1,000,000', '--3', 'Infinity', '3 kg']) assert.ok(Number.isNaN(parseNumber(text)), text);
});
