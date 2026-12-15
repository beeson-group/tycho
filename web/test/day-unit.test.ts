import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const SOURCES = /\.(js|mjs|ts|html|css|py|md)$/;
const WRITTEN_AS_D = [
  /\s\[d\]/,
  /[uU]nit[A-Za-z]*['"]?\s*[:=]=*\s*['"`]d['"`]/,
  /['"`]d['"`]\s*:\s*['"`]TU['"`]|['"`]TU['"`]\s*:\s*['"`]d['"`]/,
  /[\d}] d['"`<]/,
];
const writtenAsD = (line: string) => WRITTEN_AS_D.some((pattern) => pattern.test(line));

describe('the unit of days', () => {
  it('is spelled out as days, and never written as d, in the tracked sources of observer/ and web/src/', () => {
    const tracked = execFileSync('git', ['ls-files', '-z', '--', 'observer', 'web/src'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter((file) => SOURCES.test(file));
    const hits = tracked.flatMap((file) =>
      readFileSync(join(root, file), 'utf8')
        .split('\n')
        .flatMap((line, k) => (writtenAsD(line) ? [`${file}:${k + 1}: ${line.trim().slice(0, 100)}`] : [])),
    );
    expect(hits).toEqual([]);
  });

  it('is found as d in a label, in a unit of a part, in a choice beside TU, and after a value, but not in the word days', () => {
    for (const line of ['<label>Span [d]</label>', "timeUnit: 'd',", "view.timeUnit === 'd'", "(km ? 'd' : 'TU')", '`${value} d`', "'12 d'", '<td>3.5 d</td>'])
      expect(writtenAsD(line), line).toBe(true);
    for (const line of [
      '<label>Span [days]</label>',
      "timeUnit: 'days',",
      "(km ? 'days' : 'TU')",
      '`${value} days`',
      "path.setAttribute('d', outline)",
      "key: 'tu-d'",
      "'⁰¹²'[d]",
    ])
      expect(writtenAsD(line), line).toBe(false);
  });
});
