import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNumber } from '../src/editor/ui/number.ts';



test('a number is read with a comma or a point, with either minus sign, and with its unit', () => {
  for (const [text, number, unit] of [['12', 12], ['0,5', 0.5], ['.5', 0.5], ['−12.5', -12.5], ['-12,5', -12.5], [' 40 PX ', 40, 'px'], ['0.6 s', 0.6, 's'], ['−30°', -30, '°'], ['1.5×', 1.5, '×'], ['1.5x', 1.5, '×'], ['1e2', 100, 'px']]) {
    assert.equal(parseNumber(text, unit), number, text);
  }
  for (const text of ['', ' ', 'wide', '1.2.3', '1,000,000', '--3', 'Infinity', '3 kg', '50%', '2x']) assert.ok(Number.isNaN(parseNumber(text, 'px')), text);
});
