import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { compile } from 'json-schema-to-typescript';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
export const SCHEMA_PATH = here('../../spec/scene.schema.json');
export const OUTPUT_PATH = here('../src/scene.gen.ts');

const BANNER = [
  '/**',
  ' * Types for scene.tys, generated from spec/scene.schema.json by scripts/gen-types.mjs.',
  ' * Do not edit. Run `npm run gen:types` after changing the schema.',
  ' */',
].join('\n');

const pascal = (s) => s.replace(/(^|[_-])([a-z])/g, (_, __, c) => c.toUpperCase());

export async function generate() {
  const schema = JSON.parse(await readFile(SCHEMA_PATH, 'utf8'));
  for (const [key, def] of Object.entries(schema.$defs)) def.title = pascal(key);
  const named = (node) => {
    if (node === null || typeof node !== 'object') return;
    if (typeof node.$ref === 'string' && node.description !== undefined) {
      node.tsType = pascal(node.$ref.replace('#/$defs/', ''));
      delete node.$ref;
    }
    Object.values(node).forEach(named);
  };
  named(schema);
  schema.title = 'Scene';
  return compile(schema, 'Scene', {
    bannerComment: BANNER,
    additionalProperties: false,
    strictIndexSignatures: true,
    unreachableDefinitions: true,
    unknownAny: true,
    style: { singleQuote: true, printWidth: 100 },
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await writeFile(OUTPUT_PATH, await generate());
}
