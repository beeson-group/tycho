import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startRelay } from '../scripts/relay.mjs';
import { figureScript, findTools, parseFigure } from '../scripts/figures.mjs';
import { guestKey, post, raw, startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';

const tools = findTools();
const WITHOUT_TEX = !tools.latex || !tools.dvisvgm ? 'latex or dvisvgm is not installed' : false;
const DECK = '<!doctype html>\n<html>\n<body>\n<section>\n  <h2>Orbit</h2>\n  <div class="tikz" data-figure="orbit" style="width: 600px; height: 400px"></div>\n</section>\n</body>\n</html>\n';
const DRAWING = '\\begin{tikzpicture}\n\\draw (0,0) -- (2,1);\n\\end{tikzpicture}\n';

async function session(t, { texbin, files = {} } = {}) {
  const { root, talk, config } = talkFolder(t, DECK);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(talk, 'tikz'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(talk, name), text);
  const bin = texbin ?? join(root, 'no-tex');
  if (!texbin) mkdirSync(bin);
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config, ...(texbin === null ? {} : { TYCHO_TALK_TEXBIN: bin }) } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const hello = (await post(edit.port, api('hello'), { name: 'Ann' })).json();
  const send = (route, body) => post(edit.port, api(route), { token: hello.token, ...body });
  return { root, talk, config, edit, api, hello, send, read: (name) => readFileSync(join(talk, name), 'utf8') };
}

const temporary = (talk) => readdirSync(join(talk, 'tikz')).filter((name) => name.startsWith('.'));

test('a source is written only over the text that it was edited from, and a new figure takes a free name', async (t) => {
  const s = await session(t);
  assert.deepEqual(s.hello.figures, { outputs: { orbit: null }, compiling: null, errors: {}, compiled: {}, uncompiled: 0, compiler: 'missing' });
  const first = await s.send('figures/source', { name: 'orbit', source: DRAWING, base: null });
  assert.equal(first.status, 200, first.text);
  assert.deepEqual(first.json(), { name: 'orbit' });
  assert.equal(s.read('tikz/orbit.tex'), DRAWING);
  const edited = DRAWING.replace('2,1', '3,1');
  const stale = await s.send('figures/source', { name: 'orbit', source: edited, base: null });
  assert.equal(stale.status, 409);
  assert.equal(stale.json().text, DRAWING);
  writeFileSync(join(s.talk, 'tikz', 'orbit.tex'), `${DRAWING}% by hand\n`);
  const changed = await s.send('figures/source', { name: 'orbit', source: edited, base: DRAWING });
  assert.equal(changed.status, 409);
  assert.equal(changed.json().text, `${DRAWING}% by hand\n`);
  assert.equal((await s.send('figures/source', { name: 'orbit', source: edited, base: `${DRAWING}% by hand\n` })).status, 200);
  assert.equal(s.read('tikz/orbit.tex'), edited);
  writeFileSync(join(s.talk, 'tikz', 'plot.js'), '');
  for (const [stem, name] of [
    ['Orbit', 'orbit-2'],
    ['Orbit', 'orbit-3'],
    ['Transfer Plot!', 'transfer-plot'],
    ['plot', 'plot-2'],
    ['', 'figure'],
  ]) {
    const made = await s.send('figures/source', { stem, source: DRAWING, base: null });
    assert.equal(made.status, 200, made.text);
    assert.deepEqual(made.json(), { name });
    assert.equal(s.read(`tikz/${name}.tex`), DRAWING);
  }
  for (const body of [{ name: '../orbit', source: DRAWING, base: null }, { name: 'a b', source: DRAWING, base: null }, { name: 'orbit', source: 1, base: null }, { name: 'orbit', source: DRAWING }]) {
    assert.equal((await s.send('figures/source', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await post(s.edit.port, s.api('figures/source'), { token: 'n'.repeat(22), name: 'orbit', source: DRAWING, base: null })).status, 404);
  assert.equal((await raw(s.edit.port, 'GET', s.api('figures/source'))).status, 405);
  assert.deepEqual(temporary(s.talk), []);
  const served = await raw(s.edit.port, 'GET', `${s.edit.base}tikz/orbit.tex`);
  assert.equal(served.text, edited);
  assert.match(served.headers['cache-control'], /no-cache|no-store/);
  assert.equal((await post(s.edit.port, s.api('hello'), { name: 'Bo' })).json().figures.uncompiled, 1);
  assert.equal((await s.send('figures/preview', { name: 'orbit', source: DRAWING, box: { width: 600, height: 400 } })).status, 503);
});

test('a data file is written under a free name, and a file of the same bytes is found again', async (t) => {
  const s = await session(t);
  const data = async (stem, text) => {
    const answer = await s.send('figures/data', { stem, text });
    assert.equal(answer.status, 200, answer.text);
    return answer.json().path;
  };
  assert.equal(await data('Thrust Arc.csv', 'x,y\n0,1\n'), 'data/thrust-arc.csv');
  assert.equal(s.read('data/thrust-arc.csv'), 'x,y\n0,1\n');
  assert.equal(await data('Thrust Arc.csv', 'x,y\n0,1\n'), 'data/thrust-arc.csv');
  assert.equal(await data('thrust-arc', 'x,y\n0,2\n'), 'data/thrust-arc-2.csv');
  assert.equal(await data('thrust-arc', 'x,y\n0,1\n'), 'data/thrust-arc.csv');
  assert.equal(await data('thrust-arc', 'x,y\n0,2\n'), 'data/thrust-arc-2.csv');
  assert.equal(await data('../../etc/passwd', '1\n'), 'data/passwd.csv');
  assert.equal((await s.send('figures/data', { stem: 'x', text: 3 })).status, 400);
  assert.deepEqual(temporary(s.talk), []);
});

test('a preview is compiled without a write, and a saved source is compiled into its output, whose hash every page is told', { skip: WITHOUT_TEX, timeout: 120_000 }, async (t) => {
  const s = await session(t, { texbin: null });
  const box = { width: 600, height: 400 };
  const preview = await s.send('figures/preview', { name: 'orbit', source: DRAWING, box });
  assert.equal(preview.status, 200, preview.text);
  const { figure } = preview.json();
  assert.match(figure.light, /<svg/);
  assert.match(figure.dark, /<svg/);
  assert.deepEqual(readdirSync(join(s.talk, 'tikz')), []);
  const failed = (await s.send('figures/preview', { name: 'orbit', source: DRAWING.replace('\\draw', '\\drawn'), box })).json();
  assert.equal(failed.errors[0].file, 'tikz/orbit.tex');
  assert.equal(failed.errors[0].line, 2);
  for (const body of [{ name: 'orbit', source: DRAWING, box: { width: 'x' } }, { name: '.x', source: DRAWING, box }, { name: 'orbit', box }]) {
    assert.equal((await s.send('figures/preview', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await s.send('figures/source', { name: 'orbit', source: DRAWING, base: null })).status, 200);
  let since = s.hello.v;
  const state = await until(async () => {
    const events = (await raw(s.edit.port, 'GET', `${s.api('events')}?token=${s.hello.token}&since=${since}`)).json();
    since = events.v;
    return events.figures?.outputs.orbit && events.figures.compiling === null ? events.figures : null;
  }, 'the output of the saved source');
  assert.match(s.read('tikz/orbit.js'), new RegExp(state.outputs.orbit));
  assert.equal(state.uncompiled, 0);
  assert.equal(state.compiler, 'found');
  assert.ok(state.compiled.orbit > 0);
  const again = (await post(s.edit.port, s.api('hello'), { name: 'Bo' })).json();
  assert.equal(again.figures.outputs.orbit, state.outputs.orbit);
});

const bytes = (files) => Object.fromEntries(Object.entries(files).map(([rel, text]) => [rel, text === null ? null : Buffer.from(text).toString('base64')]));
const SVG = (inside) => ({ hash: 'abc', width: 1, height: 1, scale: 1, parts: [], inputs: [], dark: `<svg>${inside}</svg>`, light: '<svg/>' });
const TAG = '<div class="tikz" data-figure="plot">';

test('a figure of another talk is asked for its files and is written only where no file is', async (t) => {
  const s = await session(t, { files: { 'tikz/shared.tex': '% of this talk' } });
  const transfer = (files, name = 'plot') => s.send('figures/transfer', { name, tag: TAG, files: bytes(files) });
  const source = '\\input{tikz/arrows.tex}\\addplot table {data/plot.csv}; \\addplot table {../../secret.csv};';
  const figure = { ...SVG(''), inputs: ['tikz/arrows.tex', 'data/plot.csv', 'theme/beeson.js', 'src/run.js', '../secret.tex'] };
  assert.deepEqual((await transfer({})).json(), { needs: ['tikz/plot.tex', 'tikz/plot.js', 'figures/plot.tex', 'figures/plot.js'] });
  const own = { 'tikz/plot.tex': source, 'tikz/plot.js': figureScript('plot', figure) };
  assert.deepEqual((await transfer(own)).json(), { needs: ['data/plot.csv', 'tikz/arrows.tex', 'preamble.tex'] });
  const all = { ...own, 'data/plot.csv': '0,1', 'tikz/arrows.tex': '% arrows', 'preamble.tex': null, 'src/run.js': 'run()', 'theme/beeson.js': 'run()', '../secret.tex': 'x' };
  assert.deepEqual((await transfer(all)).json(), { name: 'plot' });
  assert.deepEqual(readdirSync(join(s.talk, 'tikz')).sort(), ['arrows.tex', 'plot.js', 'plot.tex', 'shared.tex']);
  assert.ok(!existsSync(join(s.talk, 'src')));
  assert.deepEqual((await transfer({ 'tikz/none.tex': null, 'tikz/none.js': null, 'figures/none.tex': null, 'figures/none.js': null }, 'none')).json(), { name: null });
  assert.deepEqual((await transfer({ 'tikz/orbit.tex': DRAWING, 'tikz/orbit.js': null, 'preamble.tex': null }, 'orbit')).json(), { name: 'orbit-2' }, 'the deck names orbit, which has no file');

  const clash = await transfer({ 'tikz/plot.tex': DRAWING, 'tikz/plot.js': figureScript('plot', { ...SVG(''), inputs: ['tikz/shared.tex', 'tikz/new.tex'].reverse() }), 'tikz/shared.tex': '% of another talk', 'tikz/new.tex': '% new', 'preamble.tex': null });
  assert.equal(clash.status, 409);
  assert.match(clash.json().error, /reads tikz\/shared\.tex, which the target project has with other contents/);
  assert.equal(s.read('tikz/shared.tex'), '% of this talk');
  assert.ok(!existsSync(join(s.talk, 'tikz', 'new.tex')), 'the files of a refused figure are left');
  for (const body of [{ name: '../x', tag: TAG, files: {} }, { name: 'x', files: {} }, { name: 'x', tag: TAG }]) assert.equal((await s.send('figures/transfer', body)).status, 400, JSON.stringify(body));
});

test('a figure of another talk whose drawing could run code is written without its drawing', async (t) => {
  const s = await session(t);
  const inside = ['<script>run()</script>', '<g onclick="run()"/>', '<image href="x"/onerror=run()>', '<a href="java\nscript:run()"/>', '<a href="&#106;avascript:run()"/>', '<a href="javascript&colon;run()"/>', '<foreignObject/>'];
  for (const [i, text] of [...inside, '<a href="https://example.org/?a=1&amp;b=2"><path d="M0 0"/></a>'].entries()) {
    const name = `plot${i}`;
    const made = await s.send('figures/transfer', { name, tag: TAG, files: bytes({ [`tikz/${name}.tex`]: DRAWING, [`tikz/${name}.js`]: figureScript(name, SVG(text)), 'preamble.tex': null }) });
    assert.deepEqual(made.json(), { name }, text);
    assert.equal(existsSync(join(s.talk, 'tikz', `${name}.js`)), i === inside.length, text);
  }
  assert.ok(parseFigure(s.read(`tikz/plot${inside.length}.js`), `plot${inside.length}`));
});

async function shared(t, { bin, files = {}, env = {} } = {}) {
  const { root, talk, config } = talkFolder(t, DECK);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'no-tex'));
  mkdirSync(join(talk, 'tikz'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(talk, name), text);
  const secret = 'a secret of the group, long enough';
  const relay = await startRelay({ host: '127.0.0.1', secret });
  t.after(() => relay.close());
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config, TYCHO_TALK_TEXBIN: bin?.(root) ?? join(root, 'no-tex'), ...env } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const ann = (await post(edit.port, api('hello'), { name: 'Ann' })).json();
  const host = (route, body) => post(edit.port, api(route), { token: ann.token, ...body });
  assert.equal((await post(edit.port, api('share'), { relay: relay.url, secret })).status, 200);
  const key = await guestKey(edit);
  const relayed = (route, body, method = 'POST') => fetch(`${relay.url}/${key}/.session/${route}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const ben = await (await relayed('hello', { name: 'Ben' })).json();
  assert.equal(ben.host, false);
  const guest = (route, body, method) => relayed(route, { token: ben.token, ...body }, method);
  const upload = (name, body) => fetch(`${relay.url}/${key}/.session/media/${name}?token=${ben.token}`, { method: 'PUT', body });
  return { root, talk, host, guest, upload, locked: () => existsSync(join(talk, 'tikz', 'locked.txt')) };
}

const fakeTex = (unlocked) => (root) => {
  const bin = join(root, 'texlive');
  mkdirSync(bin);
  writeFileSync(join(bin, 'latex'), `#!/bin/sh\ncase "$*" in *-translate-file=*) echo '! compiled with the lock'; exit 1;; esac\n${unlocked.replace('ROOT', root)}\n`);
  writeFileSync(join(bin, 'dvisvgm'), '#!/bin/sh\nexit 1\n');
  for (const name of ['latex', 'dvisvgm']) chmodSync(join(bin, name), 0o755);
  return bin;
};
const NO_SHELL = process.platform === 'win32' ? 'the fake latex is a shell script' : false;

test('a talk is locked to its files before the first text of a guest that TeX reads is written, and not by a preview, which is compiled with the lock', { skip: NO_SHELL, timeout: 60_000 }, async (t) => {
  const changes = {
    'a figure': (s) => s.guest('figures/source', { name: 'orbit', source: DRAWING, base: null }),
    'a new figure': (s) => s.guest('figures/source', { stem: 'new', source: DRAWING, base: null }),
    'a figure of another talk': (s) => s.guest('figures/transfer', { name: 'plot', tag: TAG, files: bytes({ 'tikz/plot.tex': DRAWING, 'tikz/plot.js': null, 'preamble.tex': null }) }),
    'the data of a figure': (s) => s.guest('figures/data', { stem: 'data', text: '1\n' }),
    'an uploaded table': (s) => s.upload('table.csv', 'x,y\n0,1\n'),
    'the preamble': (s) => s.guest('source/preamble.tex', { text: '% by Ben\n', base: '% by Ann\n' }, 'PUT'),
  };
  await Promise.all(
    Object.entries(changes).map(async ([name, change]) => {
      const s = await shared(t, { files: { 'preamble.tex': '% by Ann\n' }, bin: fakeTex('echo "! usual"; exit 1') });
      assert.equal((await s.host('figures/source', { name: 'other', source: DRAWING, base: null })).status, 200);
      assert.equal((await s.host('figures/data', { stem: 'data', text: '2\n' })).status, 200);
      assert.equal((await s.upload('photo.png', 'x')).status, 200);
      const preview = { name: 'orbit', source: DRAWING, box: { width: 600, height: 400 } };
      assert.equal((await s.host('figures/preview', preview)).json().errors[0].message, 'usual', name);
      assert.equal((await (await s.guest('figures/preview', preview)).json()).errors[0].message, 'compiled with the lock', name);
      assert.equal((await s.guest('figures/source', { name: 'other', source: 'x', base: 'an older text' })).status, 409);
      assert.equal((await s.guest('source/preamble.tex', { text: '% by Ann\n', base: '% by Ann\n' }, 'PUT')).status, 200);
      assert.equal(s.locked(), false, `${name}: the talk is locked without a change of a guest`);
      const answer = await change(s);
      assert.equal(answer.status, 200, `${name}: ${await answer.text()}`);
      assert.equal(s.locked(), true, name);
      assert.equal((await s.host('figures/preview', preview)).json().errors[0].message, 'compiled with the lock', name);
    }),
  );
});

test('the figures and the data that a guest adds count to the limit of new files, and an edit of a figure counts only the text that it adds', { timeout: 60_000 }, async (t) => {
  const s = await shared(t, { env: { TYCHO_TALK_UPLOADS_MAX: '3', TYCHO_TALK_UPLOADS_MAX_BYTES: '2000' } });
  assert.equal((await s.host('figures/source', { stem: 'd', source: DRAWING, base: null })).status, 200);
  assert.equal((await s.host('figures/data', { stem: 'd', text: 'x'.repeat(2001) })).status, 200);
  const status = async (route, body) => (await s.guest(`figures/${route}`, body)).status;
  assert.equal(await status('data', { stem: 'long', text: 'x'.repeat(2001) }), 413);
  assert.equal(await status('source', { stem: 'long', source: 'x'.repeat(2001), base: null }), 413);
  assert.equal(await status('source', { name: 'orbit', source: 'x'.repeat(2001), base: null }), 413);
  assert.equal(await status('transfer', { name: 'long', tag: TAG, files: bytes({ 'tikz/long.tex': 'x'.repeat(2001), 'tikz/long.js': null, 'preamble.tex': null }) }), 413);
  assert.equal(s.locked(), false);
  assert.equal(await status('data', { stem: 'a', text: '1\n' }), 200);
  assert.equal(await status('source', { stem: 'b', source: DRAWING, base: null }), 200);
  assert.equal(await status('source', { name: 'orbit', source: 'x'.repeat(1000), base: null }), 200);
  for (const [route, body] of [['data', { stem: 'c', text: '2\n' }], ['source', { stem: 'c', source: DRAWING, base: null }], ['source', { name: 'c', source: DRAWING, base: null }]]) assert.equal(await status(route, body), 413);
  for (const [text, base] of [['y', 'x'], ['x', 'y'], ['y', 'x']]) assert.equal(await status('source', { name: 'orbit', source: text.repeat(1000), base: base.repeat(1000) }), 200);
  assert.equal(await status('source', { name: 'orbit', source: 'y'.repeat(2001), base: 'y'.repeat(1000) }), 413);
  assert.deepEqual(readdirSync(join(s.talk, 'tikz')).sort(), ['b.tex', 'd.tex', 'locked.txt', 'orbit.tex']);
  assert.deepEqual(readdirSync(join(s.talk, 'data')).sort(), ['a.csv', 'd.csv']);
});

test('the edit command prints no control characters of a guest', { skip: NO_SHELL, timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides texlive-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const s = await session(t, { texbin: fakeTex("printf '! a\\033[2Jb\\n'; exit 1")(root), files: { 'tikz/orbit.tex': DRAWING } });
  await until(() => s.edit.stderr.includes('not compiled'), 'the error of the figure');
  assert.match(s.edit.stderr, /^tikz\/orbit\.tex: a \[2Jb$/m);
});

test('a guest writes a figure of the talk folder, and no file behind a link', { timeout: 60_000 }, async (t) => {
  const s = await shared(t);
  assert.equal((await s.guest('figures/source', { name: 'orbit', source: DRAWING, base: null })).status, 200);
  assert.equal(readFileSync(join(s.talk, 'tikz', 'orbit.tex'), 'utf8'), DRAWING);
  assert.equal(s.locked(), true);
  if (process.platform === 'win32') return;
  writeFileSync(join(s.root, 'outside.tex'), 'of the host\n');
  symlinkSync(join(s.root, 'outside.tex'), join(s.talk, 'tikz', 'linked.tex'));
  const refused = await s.guest('figures/source', { name: 'linked', source: DRAWING, base: 'x' });
  assert.equal(refused.status, 403);
  assert.ok(!(await refused.text()).includes('of the host'));
  rmSync(join(s.talk, 'tikz'), { recursive: true });
  mkdirSync(join(s.talk, '.hidden'));
  writeFileSync(join(s.talk, '.hidden', 'orbit.tex'), 'of the host\n');
  symlinkSync('.hidden', join(s.talk, 'tikz'));
  const hidden = await s.guest('figures/source', { name: 'orbit', source: DRAWING, base: 'x' });
  assert.equal(hidden.status, 403);
  assert.ok(!(await hidden.text()).includes('of the host'));
});

test('a preview of the host that runs when a guest locks the talk is stopped, and is answered with the lock', { skip: NO_SHELL, timeout: 60_000 }, async (t) => {
  const s = await shared(t, { bin: fakeTex("echo $$ >> 'ROOT/pids'\nexec sleep 600") });
  const preview = s.host('figures/preview', { name: 'orbit', source: DRAWING, box: { width: 600, height: 400 } });
  const pid = await until(() => Number(readFileSync(join(s.root, 'pids'), { encoding: 'utf8', flag: 'a+' })), 'the compile of the host');
  assert.equal((await s.guest('figures/data', { stem: 'data', text: '1\n' })).status, 200);
  assert.equal((await preview).json().errors[0].message, 'compiled with the lock');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('a source saved with a byte-order mark is written over the text that a page read from it, and keeps its mark', async (t) => {
  const s = await session(t, { files: { 'tikz/orbit.tex': `﻿${DRAWING}` } });
  const read = await (await fetch(`http://127.0.0.1:${s.edit.port}${s.edit.base}tikz/orbit.tex`)).text();
  assert.equal(read, DRAWING);
  const edited = DRAWING.replace('2,1', '3,1');
  const written = await s.send('figures/source', { name: 'orbit', source: edited, base: read });
  assert.equal(written.status, 200, written.text);
  assert.equal(s.read('tikz/orbit.tex'), `﻿${edited}`);
  const stale = await s.send('figures/source', { name: 'orbit', source: DRAWING, base: read });
  assert.equal(stale.status, 409);
  assert.equal(stale.json().text, edited);
});

test('a figure of a session is compiled by a TeX that opens no file outside the talk folder, both on a change and in a preview', { skip: process.platform === 'win32' ? 'the fake latex is a shell script' : false, timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides texlive-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const seen = join(root, 'env');
  mkdirSync(bin);
  writeFileSync(join(bin, 'latex'), `#!/bin/sh\n{ /usr/bin/env; echo "args $*"; echo ---; } >> '${seen}'\nexit 1\n`);
  writeFileSync(join(bin, 'dvisvgm'), '#!/bin/sh\nexit 1\n');
  for (const name of ['latex', 'dvisvgm']) chmodSync(join(bin, name), 0o755);
  const s = await session(t, { texbin: bin, files: { 'tikz/orbit.tex': DRAWING } });
  const runs = () =>
    readFileSync(seen, { encoding: 'utf8', flag: 'a+' })
      .split('---\n')
      .filter((run) => run.trim());
  await until(() => runs().length > 0, 'the compile of the saved figure');
  const preview = await s.send('figures/preview', { name: 'orbit', source: DRAWING.replace('2,1', '3,1'), box: { width: 600, height: 400 } });
  assert.equal(preview.status, 200, preview.text);
  assert.ok(runs().length >= 2);
  for (const run of runs()) {
    const env = Object.fromEntries(run.split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    assert.equal(env.openin_any, 'p');
    assert.equal(env.openout_any, 'p');
    assert.equal(env.shell_escape, 'f');
    assert.match(run, new RegExp(`-output-directory=${env.TEXMFOUTPUT} `));
  }
});

test('a stop of the edit command ends a compile that runs, and the command ends in its usual time', { skip: process.platform === 'win32' ? 'the fake latex is a shell script' : false, timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t, DECK);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(talk, 'tikz'));
  writeFileSync(join(talk, 'tikz', 'orbit.tex'), DRAWING);
  const bin = join(root, 'texlive');
  const pids = join(root, 'pids');
  mkdirSync(bin);
  writeFileSync(join(bin, 'latex'), `#!/bin/sh\necho $$ >> '${pids}'\nexec sleep 600\n`);
  writeFileSync(join(bin, 'dvisvgm'), '#!/bin/sh\nexit 1\n');
  for (const name of ['latex', 'dvisvgm']) chmodSync(join(bin, name), 0o755);
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config, TYCHO_TALK_TEXBIN: bin } });
  t.after(() => stopEdit(edit));
  const pid = Number(await until(() => readFileSync(pids, { encoding: 'utf8', flag: 'a+' }).trim(), 'latex to start'));
  const stopped = Date.now();
  edit.child.kill('SIGTERM');
  const code = await Promise.race([edit.exited, new Promise((done) => setTimeout(() => done('hung'), 15_000))]);
  assert.notEqual(code, 'hung', 'the edit command did not end within 15 s of SIGTERM');
  assert.equal(code, 0);
  assert.ok(Date.now() - stopped < 15_000);
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }, 'latex to end', 5_000);
});
