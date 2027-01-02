import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { figureHash, figureScript, figureStates } from '../scripts/figures.mjs';
import { MoveWatcher } from '../src/edit/moves.ts';
import { followMoves, renameInProject } from '../src/edit/rename.ts';
import { Authority } from '../src/session/authority.ts';

const PNG = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
const TEX = '\\addplot table {data/t.csv};\n';
const DECK = `<!doctype html>\r\n<html><body data-logo="figures/logos/l.png"><div class="reveal"><div class="slides">
<section><img src="figures/a.png" alt="figures/a.png"><p>figures/a.png</p></section>
<section><img data-pdf="figures/plot.pdf" class="for-dark" src="figures/plot-dark.png"><img data-pdf="figures/plot.pdf" data-page="2" src="figures/plot-page-2-light-1a2b.png"></section>
<section><div class="tikz" data-figure="ring" style="width: 90px"></div><iframe data-src="src/tycho/old/halo.html"></iframe></section>
</div></div></body></html>\n`;

function talk(t, deck = DECK) {
  const root = mkdtempSync(join(tmpdir(), 'slides rename-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, bytes) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  };
  const files = {
    'figures/a.png': PNG,
    'figures/logos/l.png': PNG,
    'figures/plot.pdf': '%PDF',
    'figures/plot-dark.png': PNG,
    'figures/plot-page-2-light-1a2b.png': PNG,
    'figures/plot-2.png': PNG,
    'data/t.csv': 'x,y\n0,1\n',
    'tikz/ring.tex': TEX,
    'preamble.tex': '\\input{tikz/ring}\n',
    'src/tycho/old/halo.html': '<script src="halo.js"></script><img src="../../../figures/a.png">',
    'src/tycho/old/halo.js': "load('src/tycho/old/halo.json', './halo.json')\n",
    'src/look.css': '.a { background: url(../figures/a.png) }\n',
    'src/bytes.py': Buffer.from([0x27, 0x66, 0x69, 0x67, 0x75, 0x72, 0x65, 0x73, 0x2f, 0x61, 0x2e, 0x70, 0x6e, 0x67, 0x27, 0xff]),
  };
  for (const [path, bytes] of Object.entries(files)) put(path, bytes);
  const box = { width: 90, height: null };
  const inputs = ['data/t.csv', 'tikz/ring.tex'];
  const svg = (mode) => `<svg><path id='tikz-ring-${mode}-g0'/><use href='#tikz-ring-${mode}-g0'/></svg>`;
  put('tikz/ring.js', figureScript('ring', { hash: figureHash({ dir: root, source: TEX, box, inputs }), width: 90, inputs, dark: svg('dark'), light: svg('light') }));
  const authority = new Authority(deck);
  const told = { authority, tex: { sourceWritten() {} }, figures: { changed() {} }, mediaWatcher: { refresh() {} } };
  const tree = (folder = '') =>
    readdirSync(join(root, folder)).sort().flatMap((name) => {
      const path = folder ? `${folder}/${name}` : name;
      return statSync(join(root, path)).isDirectory() ? tree(path) : [[path, readFileSync(join(root, path)).toString('latin1')]];
    });
  return { root, told, authority, tree, files: () => Object.fromEntries(tree()), state: () => figureStates(root, authority.text)[0], put };
}

test('a rename changes the files, the renders of a PDF, the compiled figure, and each reference, and a rename back restores each byte', async (t) => {
  const s = talk(t);
  const start = s.files();
  assert.equal(s.state().state, 'current');
  const both = async (from, to, deck, check = () => {}, folder = false) => {
    assert.deepEqual(await renameInProject(s.root, { from, to, folder }, s.told), { ok: true, from, to });
    assert.equal(s.authority.text, deck);
    assert.equal(s.state().state, 'current');
    check(s.files());
    assert.deepEqual(await renameInProject(s.root, { from: to, to: from, folder }, s.told), { ok: true, from: to, to: from });
    assert.equal(s.authority.text, DECK);
    assert.deepEqual(s.files(), start);
  };
  await both('figures/a.png', 'figures/new/b.png', DECK.replace('src="figures/a.png"', 'src="figures/new/b.png"'), (files) => {
    assert.equal(files['src/look.css'], '.a { background: url(../figures/new/b.png) }\n');
    assert.match(files['src/tycho/old/halo.html'], /src="\.\.\/\.\.\/\.\.\/figures\/new\/b\.png"/);
    assert.equal(files['src/bytes.py'], start['src/bytes.py']);
  });
  await both('figures/plot.pdf', 'figures/My Plot.pdf', DECK.replaceAll('figures/plot.pdf', 'figures/My Plot.pdf').replaceAll('src="figures/plot-', 'src="figures/my-plot-'), (files) => {
    assert.ok(files['figures/my-plot-dark.png'] && files['figures/my-plot-page-2-light-1a2b.png'] && files['figures/plot-2.png'] && !files['figures/plot-dark.png']);
  });
  await both('tikz/ring.tex', 'tikz/halo.tex', DECK.replace('data-figure="ring"', 'data-figure="halo"'), (files) => {
    assert.equal(files['preamble.tex'], '\\input{tikz/halo}\n');
    assert.ok(files['tikz/halo.js'].includes('tikz-halo-dark-g0') && !files['tikz/halo.js'].includes('ring') && !files['tikz/ring.js']);
  });
  await both('data/t.csv', 'data/u.csv', DECK, (files) => assert.equal(files['tikz/ring.tex'], TEX.replace('t.csv', 'u.csv')));
  await both('figures/logos', 'figures/marks', DECK.replace('figures/logos/', 'figures/marks/'), undefined, true);
  await both('src/tycho/old', 'src/tycho/new', DECK.replace('src/tycho/old/', 'src/tycho/new/'), (files) => {
    assert.equal(files['src/tycho/new/halo.js'], "load('src/tycho/new/halo.json', './halo.json')\n");
    assert.equal(files['src/tycho/new/halo.html'], start['src/tycho/old/halo.html']);
  }, true);
});

test('a figure that a newer version of the app compiled is still up to date after a rename of its data', async (t) => {
  const s = talk(t);
  const of = { dir: s.root, source: TEX, box: { width: 90, height: null }, inputs: ['data/t.csv', 'tikz/ring.tex'], styled: false };
  const made = { hash: 'other', content: figureHash(of), version: '99.0.0', inputs: of.inputs, dark: '<svg/>', light: '<svg/>' };
  s.put('tikz/ring.js', figureScript('ring', made));
  assert.equal(s.state().state, 'current');
  await renameInProject(s.root, { from: 'data/t.csv', to: 'data/u.csv' }, s.told);
  const { state, output } = s.state();
  assert.deepEqual([state, output.version, output.content === made.content], ['current', '99.0.0', false]);
});

test('a rename that the deck refuses leaves the deck and each file as they were', async (t) => {
  const s = talk(t, DECK.replace('</section>', `${'<img src="figures/a.png">'.repeat(2001)}</section>`));
  const [deck, files] = [s.authority.text, s.files()];
  const refused = await renameInProject(s.root, { from: 'figures/a.png', to: 'figures/b.png' }, s.told);
  assert.deepEqual([refused.ok, refused.status, refused.error], [false, 409, 'the deck was not saved: invalid']);
  const outside = await renameInProject(s.root, { from: 'tikz/ring.tex', to: 'tikz/a ring.tex' }, s.told);
  assert.deepEqual([outside.ok, outside.status], [false, 400]);
  assert.equal(s.authority.text, deck);
  assert.deepEqual(s.files(), files);
});

test('the references follow a file that is already renamed on the disk', async (t) => {
  const s = talk(t);
  const files = s.files();
  for (const [from, to] of [['tikz/ring.tex', 'tikz/halo.tex'], ['figures/a.png', 'figures/b.png']]) {
    s.put(to, Buffer.from(files[from], 'latin1'));
    rmSync(join(s.root, from));
  }
  await followMoves(s.root, [{ from: 'tikz/ring.tex', to: 'tikz/halo.tex' }, { from: 'figures/a.png', to: 'figures/b.png' }], s.told, { person: 'file' }, true);
  assert.equal(s.authority.text, DECK.replace('data-figure="ring"', 'data-figure="halo"').replace('src="figures/a.png"', 'src="figures/b.png"'));
  assert.equal(s.state().state, 'current');
  assert.equal(s.files()['src/look.css'], '.a { background: url(../figures/b.png) }\n');
});

test('an Undo puts back the exact text of each reference in the deck and in the files, and keeps what was edited in between', async (t) => {
  const refs = '<img src="figures/my%20plot.png"><img src="figures/a&b.png"><img src="figures/new.png">';
  const s = talk(t, DECK.replace('<section>', `<section>${refs}`));
  s.put('figures/my plot.png', PNG);
  s.put('figures/a&b.png', PNG);
  s.put('src/look.css', '.a { background: url("../figures/my%20plot.png") }\n');
  const deck = s.authority.text;
  const files = s.files();
  const move = async (from, to) => assert.deepEqual(await renameInProject(s.root, { from, to }, s.told), { ok: true, from, to });
  await move('figures/my plot.png', 'figures/x.png');
  await move('figures/a&b.png', 'figures/new.png');
  const at = s.authority.text.indexOf('<p>');
  s.authority.enter([{ start: at, end: at, text: '<h2>Later</h2>' }], 'bob');
  s.put('src/look.css', `h2 { color: red }\n${s.files()['src/look.css']}`);
  await move('figures/new.png', 'figures/a&b.png');
  await move('figures/x.png', 'figures/my plot.png');
  assert.equal(s.authority.text, deck.replace('<p>', '<h2>Later</h2><p>'));
  assert.deepEqual(s.files(), { ...files, 'src/look.css': `h2 { color: red }\n${files['src/look.css']}` });
});

test('a TikZ figure does not take the name of a compiled figure that is there', async (t) => {
  const s = talk(t);
  s.put('tikz/halo.js', 'kept');
  const files = s.files();
  assert.deepEqual(await renameInProject(s.root, { from: 'tikz/ring.tex', to: 'tikz/halo.tex' }, s.told), { ok: false, status: 409, error: 'tikz/halo.js exists' });
  assert.deepEqual(s.files(), files);
  assert.equal(s.authority.text, DECK);
});

function watched(t, files, follow = () => []) {
  const root = mkdtempSync(join(tmpdir(), 'moves-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) put(path, text);
  const move = (from, to) => renameSync(join(root, from), join(root, to));
  const followed = [];
  const watcher = new MoveWatcher(root, async (moves) => {
    followed.push(...moves.map(({ from, to }) => `${from} -> ${to}`));
    return [...moves, ...follow({ move, put, first: followed.length === moves.length })];
  });
  const settle = async () => {
    while (await watcher.changed()) await watcher.look();
  };
  return { followed, move, settle, watcher };
}

test('a file renamed on the disk while the references of another rename are changed is followed too', async (t) => {
  const { followed, move, settle } = watched(t, { 'figures/a.png': 'first', 'figures/c.png': 'the second' }, ({ move, first }) => {
    if (first) move('figures/c.png', 'figures/d.png');
    return [];
  });
  await settle();
  move('figures/a.png', 'figures/b.png');
  await settle();
  assert.deepEqual(followed, ['figures/a.png -> figures/b.png', 'figures/c.png -> figures/d.png']);
});

test('a file whose references were changed by a rename is followed when it is renamed right after', async (t) => {
  const { followed, move, settle, watcher } = watched(t, { 'figures/a.png': 'first', 'src/look.css': 'a.png' }, ({ put, first }) => {
    if (first) put('src/look.css', 'the name b.png');
    return [];
  });
  await settle();
  move('figures/a.png', 'figures/b.png');
  while (!followed.length) await watcher.look();
  move('src/look.css', 'src/style.css');
  await settle();
  assert.deepEqual(followed, ['figures/a.png -> figures/b.png', 'src/look.css -> src/style.css']);
});

test('the renders that are renamed with their PDF are not followed as renames of their own', async (t) => {
  const { followed, move, settle } = watched(t, { 'figures/plot.pdf': 'pdf', 'figures/plot-dark.png': 'render' }, ({ move, first }) => {
    if (!first) return [];
    move('figures/plot-dark.png', 'figures/orbit-dark.png');
    return [{ from: 'figures/plot-dark.png', to: 'figures/orbit-dark.png' }];
  });
  await settle();
  move('figures/plot.pdf', 'figures/orbit.pdf');
  await settle();
  assert.deepEqual(followed, ['figures/plot.pdf -> figures/orbit.pdf']);
});
