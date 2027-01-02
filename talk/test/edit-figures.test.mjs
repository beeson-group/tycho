import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { figureHash, figureProblems, figureScript } from '../scripts/figures.mjs';
import { FigureWatcher } from '../theme/edit.mjs';

const { version: VERSION } = JSON.parse(readFileSync('package.json', 'utf8'));

const tag = (name, width = 600, height = 400) => `<div class="tikz" data-figure="${name}" style="width: ${width}px; height: ${height}px"></div>`;
const deck = (...tags) => `<!doctype html><html><body><div class="reveal"><div class="slides"><section>${tags.join('')}</section></div></div></body></html>`;
const DRAWING = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n';
const TOOLS = { latex: '/nonexistent/latex', dvisvgm: '/nonexistent/dvisvgm' };

function folder(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'slides figures-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'tikz'));
  mkdirSync(join(dir, 'data'));
  const write = (name, text) => writeFileSync(join(dir, name), text);
  for (const [name, text] of Object.entries(files)) write(name, text);
  const read = (name) => {
    try {
      return readFileSync(join(dir, name), 'utf8');
    } catch {
      return null;
    }
  };
  return { dir, write, read };
}

function output(dir, name, source, box) {
  const inputs = [...source.matchAll(/\{(data\/[\w-]+\.csv)\}/g)].map((m) => m[1]);
  if (source.includes('FAIL')) return { errors: [{ file: `tikz/${name}.tex`, line: 1, message: 'Undefined control sequence' }], inputs };
  const figure = { hash: figureHash({ dir, source, box, inputs }), width: 10, height: 10, scale: 1, parts: 0, inputs, dark: '<svg>dark</svg>', light: '<svg>light</svg>' };
  return { figure, text: figureScript(name, figure) };
}

function compiler() {
  const calls = [];
  const held = new Map();
  const compile = async ({ dir, name, source, box }) => {
    calls.push({ name, source, box });
    if (held.has(name)) await held.get(name).promise;
    return output(dir, name, source, box);
  };
  const hold = (name) => {
    let release;
    const promise = new Promise((resolve) => (release = resolve));
    held.set(name, { promise });
    return () => {
      held.delete(name);
      release();
    };
  };
  return { calls, compile, hold };
}

function watcher(f, html, options = {}) {
  const c = options.compiler ?? compiler();
  const seen = { changes: 0, log: [] };
  const w = new FigureWatcher(f.dir, html, { stable: 0, tools: TOOLS, compile: c.compile, log: (m) => seen.log.push(m), onChange: () => seen.changes++, ...options });
  return { w, c, seen };
}

async function twoPolls(w) {
  for (let i = 0; i < 2; i++) {
    w.poll();
    await w.idle();
  }
}

test('at the start each missing or stale figure is compiled once and written, and a current one is not compiled', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING, 'tikz/b.tex': DRAWING.replace('1,1', '2,2'), 'tikz/c.tex': DRAWING.replace('1,1', '3,3') });
  const html = deck(tag('a'), tag('b'), tag('c'), tag('a', 100, 100));
  const box = { width: 600, height: 400 };
  f.write('tikz/c.js', output(f.dir, 'c', f.read('tikz/c.tex'), box).text);
  f.write('tikz/b.js', output(f.dir, 'b', DRAWING, box).text);
  const { w, c, seen } = watcher(f, html);
  await w.idle();
  assert.deepEqual(c.calls.map((call) => call.name).sort(), ['a', 'b']);
  assert.deepEqual(c.calls.find((call) => call.name === 'a').box, box);
  for (const name of ['a', 'b']) assert.equal(f.read(`tikz/${name}.js`), output(f.dir, name, f.read(`tikz/${name}.tex`), box).text);
  assert.deepEqual(readdirSync(join(f.dir, 'tikz')).filter((name) => name.startsWith('.')), [], 'a temporary file is left');
  const state = w.state();
  for (const name of ['a', 'b', 'c']) assert.equal(state.outputs[name], output(f.dir, name, f.read(`tikz/${name}.tex`), box).figure.hash);
  assert.equal(state.uncompiled, 0);
  assert.equal(state.compiling, null);
  assert.deepEqual(state.errors, {});
  assert.deepEqual(Object.keys(state.compiled).sort(), ['a', 'b']);
  assert.ok(seen.changes > 0 && w.rev > 0);
  await twoPolls(w);
  assert.equal(c.calls.length, 2, 'a current figure is compiled again');
  await w.stop();
});

test('a change of a source, of an input, or of the preamble is compiled once it is stable', async (t) => {
  const f = folder(t, { 'tikz/a.tex': '\\begin{tikzpicture}\\draw plot file {data/a.csv};\\end{tikzpicture}\n', 'data/a.csv': '0 0\n' });
  const { w, c } = watcher(f, deck(tag('a')));
  await w.idle();
  assert.equal(c.calls.length, 1);
  const rev = w.rev;
  for (const [file, text] of [
    ['tikz/a.tex', `${f.read('tikz/a.tex')}% changed\n`],
    ['data/a.csv', '1 1\n'],
    ['preamble.tex', '\\newcommand{\\x}{x}\n'],
  ]) {
    const before = c.calls.length;
    f.write(file, text);
    w.poll();
    await w.idle();
    assert.equal(c.calls.length, before, `${file} is taken before it is stable`);
    w.poll();
    await w.idle();
    assert.equal(c.calls.length, before + 1, `a change of ${file} is not compiled`);
  }
  assert.ok(w.rev > rev);
  assert.equal(w.state().outputs.a, output(f.dir, 'a', f.read('tikz/a.tex'), { width: 600, height: 400 }).figure.hash);
  await w.stop();
});

test('after a failed compile the errors are told, the last good output is kept, and the same inputs are not compiled again', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING });
  const { w, c, seen } = watcher(f, deck(tag('a')));
  await w.idle();
  const good = f.read('tikz/a.js');
  f.write('tikz/a.tex', DRAWING.replace('\\draw', '\\FAIL'));
  await twoPolls(w);
  assert.equal(c.calls.length, 2);
  assert.equal(f.read('tikz/a.js'), good);
  assert.deepEqual(w.state().errors, { a: [{ file: 'tikz/a.tex', line: 1, message: 'Undefined control sequence' }] });
  assert.equal(w.state().uncompiled, 1);
  assert.ok(w.state().compiled.a);
  for (let i = 0; i < 3; i++) await twoPolls(w);
  assert.equal(c.calls.length, 2, 'the same failing inputs are compiled again');
  w.written(deck(tag('a', 300, 300)));
  await w.idle();
  assert.equal(c.calls.length, 3);
  f.write('data/new.csv', '0 0\n');
  for (let i = 0; i < 3; i++) await twoPolls(w);
  assert.equal(c.calls.length, 4);
  f.write('tikz/a.tex', DRAWING);
  await twoPolls(w);
  assert.equal(c.calls.length, 5);
  assert.deepEqual(w.state().errors, {});
  assert.equal(w.state().uncompiled, 0);
  assert.ok(seen.log.some((line) => line.includes('tikz/a.tex:1: Undefined control sequence')), seen.log.join('\n'));
  await w.stop();
});

test('a figure is told as being compiled from its save to its output, and is never counted as not compiled, and a figure with an error is counted once its compile ended', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING, 'tikz/b.tex': DRAWING, 'tikz/c.tex': DRAWING });
  const told = [];
  let w = null;
  const made = watcher(f, deck(tag('a'), tag('b'), tag('c')), { onChange: () => w && told.push(`${w.state().compiling} ${w.state().uncompiled}`) });
  const { c } = made;
  w = made.w;
  await w.idle();
  const states = () => told.splice(0);
  states();
  f.write('tikz/a.tex', `${DRAWING}% changed\n`);
  w.changed();
  await w.idle();
  assert.deepEqual(states(), ['a 0', 'null 0']);

  const release = c.hold('c');
  const preview = w.preview('page', 'c', `${DRAWING}% preview\n`, { width: 100, height: 100 });
  f.write('tikz/a.tex', DRAWING.replace('\\draw', '\\FAIL'));
  f.write('tikz/b.tex', `${DRAWING}% changed\n`);
  w.changed();
  release();
  await preview;
  await w.idle();
  assert.deepEqual(states(), ['a 0', 'b 1', 'null 1']);

  f.write('tikz/a.tex', DRAWING);
  w.changed();
  await w.idle();
  assert.deepEqual(states(), ['a 0', 'null 0']);
  await w.stop();
});

test('a compile that ends without an answer is not told as running, and its figure is counted as not compiled', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING });
  const { w, seen } = watcher(f, deck(tag('a')), { compiler: { compile: () => Promise.reject(new Error('the disk is full')) } });
  await w.idle();
  assert.deepEqual(seen.log, ['figures: the disk is full']);
  assert.equal(w.state().compiling, null);
  assert.equal(w.state().uncompiled, 1);
  await w.stop();
});

test('a figure without a source or with an invalid name is not compiled, and is not counted as not compiled, since npm run check tells it', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING, 'tikz/bad name.tex': DRAWING });
  const html = deck(tag('a'), tag('lost'), tag('bad name'), '<div class="tikz"></div>');
  f.write('index.html', html);
  const { w, c } = watcher(f, html);
  await w.idle();
  assert.deepEqual(c.calls.map((call) => call.name), ['a']);
  assert.equal(figureProblems(join(f.dir, 'index.html')).length, 3);
  assert.equal(w.state().uncompiled, 0);
  assert.deepEqual(Object.keys(w.state().outputs).sort(), ['a', 'lost']);
  assert.equal(w.state().outputs.lost, null);
  f.write('tikz/lost.tex', DRAWING);
  await twoPolls(w);
  assert.deepEqual(c.calls.map((call) => call.name), ['a', 'lost']);
  assert.equal(w.state().uncompiled, 0);
  await w.stop();
});

test('an output written by another program is told with its hash, and an output that is stale for it is compiled', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING });
  const { w, c, seen } = watcher(f, deck(tag('a')));
  await w.idle();
  const changes = seen.changes;
  const box = { width: 600, height: 400 };
  const pulled = `${DRAWING}% pulled\n`;
  f.write('tikz/a.tex', pulled);
  f.write('tikz/a.js', output(f.dir, 'a', pulled, box).text);
  await twoPolls(w);
  assert.equal(c.calls.length, 1);
  assert.ok(seen.changes > changes);
  assert.equal(w.state().outputs.a, output(f.dir, 'a', pulled, box).figure.hash);
  f.write('tikz/a.tex', DRAWING);
  await twoPolls(w);
  assert.equal(c.calls.length, 2);
  const stale = output(f.dir, 'a', `${DRAWING}% old\n`, box);
  f.write('tikz/a.js', stale.text);
  await twoPolls(w);
  assert.equal(c.calls.length, 3);
  assert.equal(w.state().outputs.a, output(f.dir, 'a', DRAWING, box).figure.hash);
  await w.stop();
});

test('an output written again with the same size and time, as within one tick of the clock of Windows, is read again', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING });
  const { w, c } = watcher(f, deck(tag('a')));
  await w.idle();
  assert.equal(c.calls.length, 1);
  const file = join(f.dir, 'tikz', 'a.js');
  const second = Math.floor(Date.now() / 1000);
  utimesSync(file, second, second);
  await twoPolls(w);
  const stale = output(f.dir, 'a', `${DRAWING}% old\n`, { width: 600, height: 400 });
  assert.equal(stale.text.length, f.read('tikz/a.js').length);
  f.write('tikz/a.js', stale.text);
  utimesSync(file, second, second);
  await twoPolls(w);
  assert.equal(c.calls.length, 2);
  await w.stop();
});

test('a preview is compiled before the stale figures and writes nothing, and a newer preview of the same page takes the place of one that waits', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING, 'tikz/b.tex': DRAWING });
  f.write('tikz/a.js', output(f.dir, 'a', DRAWING, { width: 600, height: 400 }).text);
  f.write('tikz/b.js', output(f.dir, 'b', DRAWING, { width: 600, height: 400 }).text);
  const { w, c } = watcher(f, deck(tag('a'), tag('b')));
  await w.idle();
  assert.equal(c.calls.length, 0);
  const release = c.hold('a');
  const first = w.preview('page-1', 'a', `${DRAWING}% 1\n`, { width: 100, height: 100 });
  const second = w.preview('page-1', 'a', `${DRAWING}% 2\n`, { width: 100, height: 100 });
  const other = w.preview('page-2', 'b', `${DRAWING}% other\n`, { width: 100, height: 100 });
  const third = w.preview('page-1', 'a', `${DRAWING}% 3\n`, { width: 100, height: 100 });
  f.write('tikz/b.tex', `${DRAWING}% changed\n`);
  for (let i = 0; i < 2; i++) {
    w.poll();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.deepEqual(await second, { superseded: true });
  release();
  const answers = await Promise.all([first, other, third]);
  await w.idle();
  assert.deepEqual(
    c.calls.map((call) => `${call.name}${call.source.slice(DRAWING.length).trim()}`),
    ['a% 1', 'b% other', 'a% 3', 'b% changed'],
  );
  assert.deepEqual(answers[0], { superseded: true });
  assert.equal(answers[2].figure.hash, output(f.dir, 'a', `${DRAWING}% 3\n`, { width: 100, height: 100 }).figure.hash);
  assert.equal(f.read('tikz/a.tex'), DRAWING);
  assert.equal(f.read('tikz/a.js'), output(f.dir, 'a', DRAWING, { width: 600, height: 400 }).text);
  const failed = await w.preview('page-1', 'a', '\\FAIL', { width: 100, height: 100 });
  assert.deepEqual(failed, { errors: [{ file: 'tikz/a.tex', line: 1, message: 'Undefined control sequence' }] });
  assert.deepEqual(w.state().errors, {}, 'a failed preview is told as an error of the figure');
  await w.stop();
});

test('without latex or dvisvgm nothing is compiled, and the state tells it', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING });
  const { w, c } = watcher(f, deck(tag('a')), { tools: { latex: null, dvisvgm: '/nonexistent/dvisvgm' } });
  await w.idle();
  await twoPolls(w);
  assert.equal(c.calls.length, 0);
  assert.equal(w.state().compiler, 'missing');
  assert.equal(w.state().uncompiled, 1);
  await w.stop();
});

test('a figure whose preamble changes during its compile is compiled again', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING, 'preamble.tex': 'one\n' });
  f.write('tikz/a.js', output(f.dir, 'a', `${DRAWING}% old\n`, { width: 600, height: 400 }).text);
  const read = [];
  const compile = async ({ dir, name, source, box }) => {
    const texts = { preamble: readFileSync(join(dir, 'preamble.tex'), 'utf8') };
    read.push(texts.preamble);
    if (read.length === 1) f.write('preamble.tex', 'two\n');
    const figure = { hash: figureHash({ dir, source, box, inputs: [], texts }), width: 10, height: 10, scale: 1, parts: 0, inputs: [], dark: '<svg/>', light: '<svg/>' };
    return { figure, text: figureScript(name, figure) };
  };
  const { w } = watcher(f, deck(tag('a')), { compiler: { compile } });
  await w.idle();
  await twoPolls(w);
  assert.deepEqual(read, ['one\n', 'two\n']);
  assert.equal(w.state().uncompiled, 0);
  await w.stop();
});

test('a stop ends the compile that runs, and a newer preview of a page ends the preview of this page that runs', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING });
  const signals = [];
  const compile = ({ name, signal }) => {
    signals.push(signal);
    return new Promise((done) => signal.addEventListener('abort', () => done({ errors: [{ file: null, line: null, message: 'stopped' }] }), { once: true }));
  };
  f.write('tikz/a.js', output(f.dir, 'a', DRAWING, { width: 600, height: 400 }).text);
  const { w } = watcher(f, deck(tag('a')), { compiler: { compile } });
  await w.idle();
  const first = w.preview('page-1', 'a', `${DRAWING}% 1\n`, { width: 100, height: 100 });
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(signals.length, 1);
  const second = w.preview('page-1', 'a', `${DRAWING}% 2\n`, { width: 100, height: 100 });
  assert.deepEqual(await first, { superseded: true });
  assert.equal(signals[0].aborted, true);
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(signals.length, 2);
  const stop = w.stop();
  assert.deepEqual(await second, { superseded: true });
  await stop;
  assert.equal(signals[1].aborted, true);
});

test('a preview of the host is compiled before the previews of guests that wait, and a figure of the host after one of them', async (t) => {
  const f = folder(t, { 'tikz/a.tex': DRAWING });
  const names = [];
  let open;
  const first = new Promise((done) => (open = done));
  const compile = async ({ name }) => (names.push(name), name === 'one' && (await first), { errors: [] });
  const { w } = watcher(f, deck(), { compile });
  const box = { width: null, height: null };
  const previews = ['one', 'two', 'three'].map((name) => w.preview(name, name, DRAWING, box, true));
  previews.push(w.preview('host', 'host', DRAWING, box));
  w.written(deck(tag('a')));
  open();
  await Promise.all(previews);
  await w.idle();
  assert.deepEqual(names, ['one', 'a', 'host', 'two', 'three']);
  await w.stop();
});

async function appOf(t, version, color) {
  const root = mkdtempSync(join(tmpdir(), 'slides app-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['theme', 'styles']) mkdirSync(join(root, name));
  writeFileSync(join(root, 'theme/edit.mjs'), readFileSync('theme/edit.mjs', 'utf8').replaceAll(JSON.stringify(VERSION), JSON.stringify(version)));
  writeFileSync(join(root, 'styles/beeson-tikz.sty'), `${readFileSync('styles/beeson-tikz.sty', 'utf8')}% ${color}\n`);
  const { FigureWatcher } = await import(pathToFileURL(join(root, 'theme/edit.mjs')).href);
  const svg = `<svg version='1.1' xmlns='http://www.w3.org/2000/svg' width='10' height='10'><path fill='${color}'/></svg>`;
  return (dir, html) => {
    let compiles = 0;
    const offers = { ready: true, current: null, run: async () => (compiles++, { light: svg, dark: svg, factor: 1, inputs: [] }) };
    const w = new FigureWatcher(dir, html, { stable: 0, tools: { latex: null, dvisvgm: null }, offers });
    return { w, compiles: () => compiles };
  };
}

async function exchanged(t, versions, { start = null, rounds = 4 } = {}) {
  const html = deck(tag('a'));
  const files = { 'tikz/a.tex': DRAWING, ...(start && { 'tikz/a.js': start }) };
  const folders = [folder(t, files), folder(t, files)];
  const apps = [(await appOf(t, versions[0], 'red'))(folders[0].dir, html), (await appOf(t, versions[1], 'blue'))(folders[1].dir, html)];
  t.after(() => Promise.all(apps.map(({ w }) => w.stop())));
  await Promise.all(apps.map(({ w }) => w.idle()));
  const exchange = async () => {
    for (let i = 0; i < rounds; i++) {
      for (const [from, to] of [[0, 1], [1, 0]]) {
        for (const file of ['tikz/a.tex', 'tikz/a.js']) folders[to].write(file, folders[from].read(file));
        await twoPolls(apps[to].w);
      }
    }
    return apps.map(({ compiles }) => compiles());
  };
  return { html, folders, apps, exchange };
}

for (const versions of [['0.9.0-beta.9', '0.9.0-beta.10'], ['0.9.0-rc.1', '0.9.0'], ['0.9.0', '0.10.0-beta.1']]) {
  test(`a figure that ${versions[0]} and ${versions[1]} of the app compile with different styles is the one of ${versions[1]}, until its source is changed`, async (t) => {
    const { folders, apps, exchange } = await exchanged(t, versions);
    assert.deepEqual(await exchange(), [1, 2]);
    for (const f of folders) assert.match(f.read('tikz/a.js'), /blue/);
    for (const { w } of apps) assert.deepEqual([w.state().uncompiled, w.state().compiling, w.state().errors], [0, null, {}]);
    folders[0].write('tikz/a.tex', DRAWING.replace('1,1', '2,2'));
    await twoPolls(apps[0].w);
    assert.match(folders[0].read('tikz/a.js'), /red/);
    assert.deepEqual(await exchange(), [2, 3]);
    for (const f of folders) assert.match(f.read('tikz/a.js'), /blue/);
  });
}

test('two builds of one version with different styles do not compile the figures of each other', async (t) => {
  const { exchange } = await exchanged(t, ['0.9.0', '0.9.0']);
  assert.deepEqual(await exchange(), [1, 1]);
});

test('an output without a version is older, also for the check, and one of a newer version is up to date', async (t) => {
  const { html, folders: [f] } = await exchanged(t, ['99.0.0', '99.0.0']);
  const made = f.read('tikz/a.js');
  f.write('index.html', html);
  assert.deepEqual(figureProblems(join(f.dir, 'index.html')), []);
  const unversioned = made.replace(/^ {2}"(?:version|content)": .*\n/gm, '');
  for (const text of [unversioned, made.replace('99.0.0', '0.0.1')]) {
    f.write('tikz/a.js', text);
    assert.deepEqual(figureProblems(join(f.dir, 'index.html')), ['tikz/a.js is stale, run npm run tex']);
  }
  const { exchange } = await exchanged(t, ['0.9.0', '0.9.0'], { start: unversioned });
  assert.deepEqual(await exchange(), [0, 2], 'the output has the style of the first app');
});
