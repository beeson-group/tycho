import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cutPreamble } from '../../src/figure-passes.mjs';
import { ENGINE_FOLDER } from '../../src/layout.mjs';
import { Engine } from '../../src/tex/engine.ts';
import { ENGINE, FIGURES } from '../helpers/tex.mjs';

const pack = async (name) => new Uint8Array(gunzipSync(readFileSync(join(ENGINE_FOLDER, name))));
const STYLE = readFileSync('styles/beeson-tikz.sty', 'utf8');
const LINE = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n';
let parts;
before(async () => {
  const index = JSON.parse(new TextDecoder().decode(await pack(ENGINE)));
  const program = async ({ start, wasm }) => ({ start: (await import(pathToFileURL(resolve(ENGINE_FOLDER, start)).href)).default, wasm: await WebAssembly.compile(await pack(wasm)) });
  parts = [await program(index.tex), await program(index.dvisvgm), index];
});

function engineOf(talk = {}) {
  const engine = new Engine(...parts, { pack, talk: async (path) => new TextEncoder().encode(talk[path]) });
  const passes = [];
  const run = engine.run.bind(engine);
  engine.run = (program, name, args, ...rest) => {
    if (name === 'pdftex') passes.push(args.includes('-ini') ? 'save' : args.includes('-fmt=latex') ? 'whole' : 'saved');
    return run(program, name, args, ...rest);
  };
  const compile = async (job) => {
    passes.length = 0;
    const files = Object.fromEntries(Object.entries(talk).map(([path, text]) => [path, text.length]));
    const answer = await engine.compile({ name: 'figure', source: LINE, box: {}, preamble: null, style: STYLE, lock: null, files, ...job });
    return { answer, passes: [...new Set(passes)].join() };
  };
  return { engine, compile, prepare: () => engine.prepare(async () => {}) };
}

for (const { dir, name } of FIGURES) {
  test(`the figure ${name} is the same with a saved preamble`, { timeout: 120_000 }, async () => {
    const read = (path) => readFileSync(join(dir, path), 'utf8');
    const job = { source: read(`tikz/${name}.tex`), preamble: name === 'plot' ? null : cutPreamble(read('preamble.tex')) };
    const { compile, prepare } = engineOf();
    const first = await compile(job);
    assert.equal(first.passes, 'whole');
    assert.ok(first.answer.light);
    await prepare();
    assert.deepEqual(await compile(job), { answer: first.answer, passes: 'saved' });
  });
}

