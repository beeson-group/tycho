import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const LONGEST = 80;
const STRING = String.raw`('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|\`[^\`]*\`)`;
const unquote = (literal: string) => literal.slice(1, -1).replace(/\\(.)/g, '$1');

function literalTips(text: string): string[] {
  const at = new RegExp(String.raw`(?:\.title\s*=|\btitle:|'data-tip':|\binfo:|\btip:|\bdetail:|setAttribute\('(?:title|text)',)\s*${STRING}`, 'g');
  return [...text.matchAll(at)].map((m) => unquote(m[1]!)).filter((tip) => !tip.includes('${'));
}

function objectTips(text: string, name: string): string[] {
  const start = text.indexOf(`const ${name} = {`);
  if (start < 0) return [];
  const block = text.slice(start, text.indexOf('\n};', start));
  return [...block.matchAll(new RegExp(String.raw`^\s+(?:\w+|'[^']*'):\s*${STRING},?$`, 'gm'))].map((m) => unquote(m[1]!));
}

const sources = execFileSync('git', ['ls-files', '--', 'observer/*.js', 'observer/**/*.js', 'observer/*.html', 'observer/**/*.html', 'web/src/runtime/*.ts'], {
  cwd: root,
  encoding: 'utf8',
})
  .split('\n')
  .filter(Boolean);

function bifurcationTips(): string[] {
  const text = read('observer/catalog/parameter-panel.js');
  const block = text.slice(text.indexOf('export const BIFURCATION = {'), text.indexOf('\n};', text.indexOf('export const BIFURCATION = {')));
  return block
    .split(/\n {2}\w+: \{/)
    .slice(1)
    .map((entry) => {
      const name = /name: ['"]([^'"]*)['"]/.exec(entry)![1];
      const detail = /detail: ['"]([^'"]*)['"]/.exec(entry)?.[1];
      return `${name}${detail ? `: ${detail}` : ''}.`;
    });
}

describe('tooltips', () => {
  const tips = [
    ...sources.flatMap((file) => literalTips(read(file)).map((tip) => ({ file, tip }))),
    ...['TIP', 'END'].flatMap((name) => objectTips(read('observer/catalog/page.js'), name).map((tip) => ({ file: 'observer/catalog/page.js', tip }))),
    ...bifurcationTips().map((tip) => ({ file: 'observer/catalog/parameter-panel.js', tip })),
    ...objectTips(read('web/src/runtime/manifolds.ts'), 'TIPS').map((tip) => ({ file: 'web/src/runtime/manifolds.ts', tip })),
  ];

  it('are found on the pages of tycho.observer', () => {
    expect(tips.length).toBeGreaterThan(10);
    expect(tips.map((t) => t.tip)).toEqual(
      expect.arrayContaining(["DyLAN: continued past the ends of JPL's family", 'The continuation stopped at its time limit']),
    );
  });

  it(`are at most ${LONGEST} characters long on every page of tycho.observer`, () => {
    expect(tips.filter((t) => [...t.tip].length > LONGEST).map((t) => `${t.file}: ${t.tip}`)).toEqual([]);
  });
});
