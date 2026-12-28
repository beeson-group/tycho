import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = fileURLToPath(new URL('../src', import.meta.url));
const VALUE_FUNCTION = /^[ \t]*(?:(?:highp|mediump|lowp)\s+)?(?:float|u?int|bool|[biu]?vec[234]|mat[234])\s+(\w+)\s*\([^)]*\)\s*\{/gm;

function bodyAt(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error(`no closing brace after ${open}`);
}

function exitsBeforeTheEnd(body: string) {
  const returns = [...body.matchAll(/\breturn\b/g)];
  if (returns.length !== 1) return true;
  const before = body.slice(0, returns[0].index);
  const depth = [...before].reduce((d, c) => d + (c === '{' ? 1 : c === '}' ? -1 : 0), 0);
  const statement = /(?:^|[;{}])\s*$/.test(before);
  return depth !== 0 || !statement || !/^[^;]*;\s*$/.test(body.slice(returns[0].index));
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
  );
}

describe('shaders', () => {
  it('give each GLSL function that returns a value one return, its last statement, since the HLSL compiler of ANGLE on Windows warns of an uninitialized result after an early return', () => {
    const found: string[] = [];
    const early = sources(src).flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return [...text.matchAll(VALUE_FUNCTION)].flatMap((m) => {
        found.push(m[1]);
        return exitsBeforeTheEnd(bodyAt(text, m.index + m[0].length - 1)) ? [`${file.slice(src.length + 1)}: ${m[1]}`] : [];
      });
    });
    expect(found).toEqual(expect.arrayContaining(['corner', 'along', 'evalMag', 'conformalExp', 'lineCoverage']));
    expect(early).toEqual([]);
  });

  it('multiply a point by modelViewMatrix before projectionMatrix, since the depth of a point far from the origin is rounded too coarsely by the product of the two matrices', () => {
    const ordered = sources(src).filter((file) => /projectionMatrix \* \(modelViewMatrix \* /.test(readFileSync(file, 'utf8')));
    const product = sources(src).filter((file) => /projectionMatrix\s*\*\s*modelViewMatrix/.test(readFileSync(file, 'utf8')));
    expect(ordered.map((file) => file.slice(src.length + 1))).toContain(join('runtime', 'renderer.ts'));
    expect(product.map((file) => file.slice(src.length + 1))).toEqual([]);
  });
});
