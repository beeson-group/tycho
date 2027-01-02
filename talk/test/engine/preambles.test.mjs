import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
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

test('a preamble is saved for the same preamble, style, and files only', { timeout: 120_000 }, async () => {
  const talk = { 'data/colors.tex': '\\colorlet{mine}{red}\n', 'data/other.csv': '1' };
  const { compile, prepare } = engineOf(talk);
  const job = { preamble: '\\input{data/colors.tex}\n', source: LINE.replace('\\draw', '\\draw[mine]') };
  const passes = async (changed = {}) => {
    const out = await compile({ ...job, ...changed });
    await prepare();
    return out.passes;
  };
  assert.equal(await passes(), 'whole');
  const { answer } = await compile(job);
  assert.deepEqual(answer.inputs, ['data/colors.tex']);
  assert.equal(await passes({ source: LINE }), 'saved');
  assert.equal(await passes({ box: { width: 200, height: 100 } }), 'saved');
  talk['data/other.csv'] = '2';
  assert.equal(await passes(), 'saved');
  talk['data/colors.tex'] = '\\colorlet{mine}{blue}\n';
  const changed = await compile(job);
  assert.equal(changed.passes, 'whole');
  assert.notEqual(changed.answer.light, answer.light);
  await prepare();
  assert.deepEqual(await compile(job), { answer: changed.answer, passes: 'saved' });
  assert.equal(await passes({ preamble: `${job.preamble}\\newcommand{\\x}{x}\n` }), 'whole');
  assert.equal(await passes({ style: `${STYLE}\n` }), 'whole');
  talk['data/new.csv'] = '3';
  assert.equal(await passes(), 'whole');
});

test('an error has the same file and line with a saved preamble', { timeout: 120_000 }, async () => {
  const { compile, prepare } = engineOf();
  const preamble = '\\newcommand{\\good}{x}\n\\newcommand{\\bad}{\\nothing}\n';
  const source = (text) => `\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\node {${text}};\n\\end{tikzpicture}\n`;
  for (const text of ['\\good', '\\bad', '\\none', '\\good}', '$x']) {
    const first = await compile({ preamble, source: source(text) });
    await prepare();
    assert.equal(!!first.answer.errors, text !== '\\good', text);
    const light = await compile({ preamble, source: source(text) });
    assert.deepEqual(light, { answer: first.answer, passes: 'saved' }, text);
  }
});

test('a preamble that cannot be saved is compiled whole each time', { timeout: 120_000 }, async () => {
  for (const preamble of [
    '\\newwrite\\mine\\immediate\\openout\\mine=beeson-figure.txt \\immediate\\write\\mine{x}\\immediate\\closeout\\mine\n',
    '\\newread\\mine\\openin\\mine=beeson-tikz.sty \n',
    '\\AddToHook{begindocument/before}{}\\let\\dump\\relax\n',
  ]) {
    const { compile, prepare } = engineOf();
    const first = await compile({ preamble });
    assert.ok(first.answer.light, JSON.stringify(first.answer.errors));
    await prepare();
    assert.deepEqual(await compile({ preamble }), { answer: first.answer, passes: 'whole' }, preamble);
    await prepare();
    assert.deepEqual(await compile({ preamble }), { answer: first.answer, passes: 'whole' }, 'it is tried once');
  }
});
