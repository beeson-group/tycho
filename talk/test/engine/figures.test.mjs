import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { sendFile } from '../../scripts/webdriver.mjs';
import { workerPolicy } from '../../src/edit/policy.ts';
import { ENGINE_FOLDER, ENGINE_WORKER } from '../../src/layout.mjs';
import { BROWSERS, pageIn } from '../helpers/engines.mjs';
import { compiledBy, FIGURES, INDEX, MORE_FIGURES, nativeOf, shownIn } from '../helpers/tex.mjs';

async function serveEngine(t, folder, { engine = null, files = {} } = {}) {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    response.setHeader('Access-Control-Allow-Origin', '*');
    if (path === `/${ENGINE_WORKER}`) response.setHeader('Content-Security-Policy', workerPolicy(engine));
    if (files[path]) return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(files[path]);
    if (path === '/') return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><title>TeX</title><body></body>');
    sendFile(request, response, join(/^\/(?:theme|vendor)\//.test(path) ? resolve('.') : folder, path)).catch(() => response.writeHead(404).end());
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${server.address().port}/`;
}

for (const [name, skip] of BROWSERS) {
  test(`in ${name}, every figure compiled by the engine has the SVG of the native tools, in both themes, at first and with a saved preamble, and the engine may be on another origin`, { timeout: 600_000, skip }, async (t) => {
    const engine = (await serveEngine(t, resolve('.'))) + INDEX;
    const url = await serveEngine(t, resolve('.'), { engine });
    const page = await pageIn(t, name);
    await page.goto(url);
    for (const figure of process.env.MORE_FIGURES ? [...FIGURES, ...MORE_FIGURES] : FIGURES) {
      for (const time of ['first', 'second', 'third']) {
        const out = await compiledBy(page, figure, undefined, engine);
        assert.ok(out.figure, `${figure.name}: ${JSON.stringify(out)}`);
        assert.deepEqual(shownIn(out.figure), shownIn(nativeOf(figure)), `${figure.name}, the ${time} time`);
      }
    }
  });
}

const LINE = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}';
const SHAPES = ['T1', 'TS1'].flatMap((encoding) =>
  ['cmr', 'cmss', 'cmtt'].flatMap((family) => ['m', 'b', 'bx', 'sbc'].flatMap((series) => ['n', 'it', 'sl', 'sc', 'scsl', 'ui'].map((shape) => `\\usefont{${encoding}}{${family}}{${series}}{${shape}}\\char191 `))),
);
const CASES = {
  data: '\\begin{tikzpicture}\\begin{axis}\\addplot table {data/a b.csv};\\end{axis}\\end{tikzpicture}\n',
  error: '\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\nothing\n\\end{tikzpicture}\n',
  missing: '\\begin{tikzpicture}\\input{tikz/none.tex}\\end{tikzpicture}\n',
  input: '\\begin{tikzpicture}\\input{tikz/part.tex}\\end{tikzpicture}\n',
  part: '\\draw[->] (0,0) -- (2,1);\n',
  accents: '\\begin{tikzpicture}\\node {é, ß, ñ, and \\v{c}};\\end{tikzpicture}\n',
  special: '\\begin{tikzpicture}\\node {a\\special{ps:: 0 0 moveto 20 20 lineto stroke}};\\end{tikzpicture}\n',
  eps: '\\begin{tikzpicture}\\node {a\\special{psfile=data/a.eps llx=0 lly=0 urx=9 ury=9 rwi=90}};\\end{tikzpicture}\n',
  turned: '\\begin{tikzpicture}\\node {\\rotatebox{30}{b}};\\end{tikzpicture}\n',
  restored: `${LINE}\\special{ps: grestore newpath 0 0 moveto 72 72 lineto 4 setlinewidth stroke gsave}\n`,
  pst: `${LINE}\\special{pst: newpath 0 0 moveto 72 72 lineto 4 setlinewidth stroke}\n`,
  narrow: `\\scalebox{2}{${LINE}\\kern-5cm}\n`,
  family: '\\begin{tikzpicture}\\node {\\usefont{OT1}{nosuch}{m}{n}a};\\end{tikzpicture}\n',
  oldstyle: '\\begin{tikzpicture}\\node {\\usefont{T1}{pplj}{m}{n}1};\\end{tikzpicture}\n',
  outline: '\\begin{tikzpicture}\\node {\\font\\x=eurmo10 \\x a};\\end{tikzpicture}\n',
  shape: '\\begin{tikzpicture}\\node {\\textbf{\\textsc{a}}};\\end{tikzpicture}\n',
  blended: '\\begin{tikzpicture}\\fill[blend mode=multiply] (0,0) circle (1);\\end{tikzpicture}\n',
  shapes: `\\begin{tikzpicture}\\node[text width=15cm] {${['tiny', 'normalsize', 'LARGE'].map((size) => `\\${size} ${SHAPES.join('')}`).join('\\par ')}};\\end{tikzpicture}\n`,
  script: '\\begin{tikzpicture}\\node {$\\mathscr{A}$};\\end{tikzpicture}\n',
  wheel: '\\usetikzlibrary{shadings}\\begin{tikzpicture}\\shade[shading=color wheel] (0,0) circle (1);\\end{tikzpicture}\n',
  ball: '\\usetikzlibrary{shadings}\\begin{tikzpicture}\\shade[shading=ball] (0,0) circle (1);\\end{tikzpicture}\n',
  refused: '\\begin{tikzpicture}\\node {a\\special{ps:: showpage}};\\end{tikzpicture}\n',
};

test('the engine reads the files of the talk, and it reports an error of a figure with its line', { timeout: 300_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slides engine-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const folder of ['tikz', 'data']) mkdirSync(join(dir, folder));
  for (const [name, source] of Object.entries(CASES)) writeFileSync(join(dir, 'tikz', `${name}.tex`), source);
  writeFileSync(join(dir, 'preamble.tex'), '\\usepackage{mathrsfs}\n');
  writeFileSync(join(dir, 'data', 'a b.csv'), 'x y\n0 0\n1 2\n');
  const page = await pageIn(t, 'chrome');
  await page.goto(await serveEngine(t, dir));
  let answer;
  const compile = (name) => compiledBy(page, { dir, name }, (seen) => (answer = seen));
  assert.deepEqual((await compile('data')).figure?.inputs, ['data/a b.csv']);
  assert.deepEqual((await compile('input')).figure?.inputs, ['tikz/part.tex']);
  for (const name of ['accents', 'turned', 'shape', 'shapes', 'script', 'ball', 'blended', 'wheel']) {
    assert.ok((await compile(name)).figure, name);
    assert.equal(answer.incomplete, undefined, name);
  }
  for (const name of ['special', 'eps', 'restored', 'pst', 'narrow']) {
    assert.deepEqual((await compile(name)).errors, [{ file: null, line: null, message: 'latex is not found' }], name);
    assert.deepEqual([typeof answer.light, answer.incomplete], ['string', true], `${name}: a part of the figure may be lost`);
  }
  for (const [name, font] of Object.entries({ family: 'nosuch', outline: 'eurmo10', oldstyle: 'pplrc8r' })) {
    assert.deepEqual((await compile(name)).errors, [{ file: null, line: null, message: `The font ${font} is not available. Use another font.` }], name);
    assert.equal(answer.incomplete, true, `${name}: the font may be on the computer`);
  }
  assert.deepEqual((await compile('error')).errors, [{ file: 'tikz/error.tex', line: 3, message: 'Undefined control sequence' }]);
  assert.equal(answer.incomplete, undefined, 'an error of the figure is not compiled a second time by the tools of the computer');
  const { errors } = await compile('missing');
  assert.match(errors[0].message, /none\.tex' not found/);
  assert.equal(answer.incomplete, true, 'a file that the engine does not have may be on the computer');
  writeFileSync(join(dir, 'tikz', 'locked.txt'), '');
  assert.match((await compile('refused')).errors[0].message, /^\\special\{ps:: showpage\} is not allowed while tikz\/locked\.txt is in the talk$/);
});

test('the figure is incomplete when the engine has crashed', { timeout: 120_000 }, async (t) => {
  const page = await pageIn(t, 'chrome');
  const start = readdirSync(ENGINE_FOLDER).find((name) => /^tex\.[0-9a-f]{16}\.mjs$/.test(name));
  await page.goto(await serveEngine(t, resolve('.'), { files: { [`/${ENGINE_FOLDER}/${start}`]: `export default async () => { throw new WebAssembly.RuntimeError('unreachable'); };` } }));
  let answer;
  await compiledBy(page, FIGURES[0], (seen) => (answer = seen));
  assert.deepEqual(answer, { errors: [{ file: 'tikz/plain.tex', line: null, message: 'latex failed without an error in its log' }], inputs: [], incomplete: true });
});
