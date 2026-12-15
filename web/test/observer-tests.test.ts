import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PATH_INTO_THE_OBSERVER, observerTests } from '../vitest.observer.config';

describe('the tests of the runtime that are run for a change of observer/ alone', () => {
  it('are the test files in which a path into observer/ is written, whether the built tycho.observer is opened or a module of tycho.observer is imported', () => {
    expect(observerTests).toContain('test/observer-page.test.ts');
    expect(observerTests).toContain('test/solar-system-ephemeris-objects.test.ts');
    expect(observerTests).toContain('test/periodic-orbit-catalog-page.test.ts');
  });

  it('miss no test that reads tycho.observer through a helper, since no helper of the tests has a path into observer/', () => {
    const helpers = readdirSync(new URL('.', import.meta.url)).filter((name) => /\.(ts|js|mjs)$/.test(name) && !name.endsWith('.test.ts'));
    expect(helpers.length).toBeGreaterThan(0);
    expect(helpers.filter((name) => PATH_INTO_THE_OBSERVER.test(readFileSync(new URL(name, import.meta.url), 'utf8')))).toEqual([]);
  });

  it('leave out the test files in which no path into observer/ is written', () => {
    expect(observerTests).not.toContain('test/fit.test.ts');
    expect(observerTests).not.toContain('test/layout-shift-page.test.ts');
  });
});
