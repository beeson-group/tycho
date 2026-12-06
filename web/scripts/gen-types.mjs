import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { compile } from 'json-schema-to-typescript';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
export const SCHEMA_PATH = here('../../spec/scene.schema.json');
export const OUTPUT_PATH = here('../src/scene.gen.ts');

const BANNER = [
  '/**',
  ' * Types and known keys for scene.tys, generated from spec/scene.schema.json by scripts/gen-types.mjs.',
  ' * Do not edit. Run `npm run gen:types` after changing the schema.',
  ' */',
].join('\n');

const pascal = (s) => s.replace(/(^|[_-])([a-z])/g, (_, __, c) => c.toUpperCase());

function knownKeys(schema) {
  const def = (node) => (node.$ref ? def(schema.$defs[node.$ref.replace('#/$defs/', '')]) : node);
  const keys = (node) => [...Object.keys(def(node).properties ?? {}), ...(def(node).allOf ?? []).flatMap(keys)];
  const byKind = (node) => Object.fromEntries(def(node).oneOf.map((v) => [def(def(v).properties.kind).const, keys(v)]));
  const { $defs: d } = schema;
  const parts = {
    scene: Object.keys(schema.properties),
    theme: keys(d.theme),
    frame: keys(d.frame),
    body: keys(d.body),
    rings: keys(def(d.body).properties.rings),
    portrait: keys(def(d.body).properties.portrait),
    trajectorySet: keys(d.trajectorySet),
    clock: keys(d.clock),
    panel: keys(d.panel),
    parameterPanel: keys(d.parameterPanel),
    parameterLayer: keys(d.parameterLayer),
  };
  const quoted = (k) => (/^[a-z_]\w*$/i.test(k) ? k : `'${k}'`);
  const entries = (value) => Object.entries(value).map(([k, list]) => `  ${quoted(k)}: [${list.map((x) => `'${x}'`).join(', ')}],\n`);
  const constant = (name, value) => `export const ${name} = {\n${entries(value).join('')}} as const;\n`;
  return ['', constant('PART_KEYS', parts), constant('CAMERA_KEYS', byKind(d.camera)), constant('LAYER_KEYS', byKind(d.layer))].join('\n');
}

export async function generate() {
  const schema = JSON.parse(await readFile(SCHEMA_PATH, 'utf8'));
  const known = knownKeys(schema);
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
  const types = await compile(schema, 'Scene', {
    bannerComment: BANNER,
    additionalProperties: false,
    strictIndexSignatures: true,
    unreachableDefinitions: true,
    unknownAny: true,
    style: { singleQuote: true, printWidth: 100 },
  });
  return types + known;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await writeFile(OUTPUT_PATH, await generate());
}
