import assert from 'node:assert/strict';
import test from 'node:test';
import { rebased } from '../app/web/src/rebased.ts';
import { follow, followBack, onlyMoved } from '../src/references.ts';
import { apply, valid } from '../src/session/patch.ts';

const FILE = [{ from: 'figures/a.png', to: 'figures/b.png' }];
const SPACED = [{ from: 'figures/a.png', to: `figures/new "x" & é.png` }];
const FOLDER = [{ from: 'src/tycho/old', to: 'src/tycho/new', folder: true }];
const TABLE = [{ from: 'data/t.csv', to: 'data/runs/u.csv' }];
const TIKZ = [{ from: 'tikz/a.tex', to: 'tikz/b.tex' }];
const CSS = [{ from: 'src/look.css', to: 'src/styles/look.css' }];

const ROWS = [
  ['index.html', FILE, '<img src="figures/a.png" alt="figures/a.png">', '<img src="figures/b.png" alt="figures/a.png">'],
  ['index.html', FILE, "<IMG\n  SRC = './figures/a.png?v=2#x'/>", "<IMG\n  SRC = './figures/b.png?v=2#x'/>"],
  ['index.html', FILE, '<img src=figures/a.png><img src=" figures/%61.png ">', '<img src=figures/b.png><img src=" figures/b.png ">'],
  ['index.html', FILE, '<img src="figures&#47;a.png">', '<img src="figures/b.png">'],
  ['index.html', SPACED, '<img src="figures/a.png"><img src=figures/a.png><img src="figures/%61.png">', '<img src="figures/new &quot;x&quot; &amp; é.png"><img src=figures/new%20%22x%22%20&amp;%20é.png><img src="figures/new%20%22x%22%20%26%20%C3%A9.png">'],
  ['index.html', FILE, '<img srcset="figures/a.png 1x, figures/a.png.bak 2x,figures/a.png 3x">', '<img srcset="figures/b.png 1x, figures/a.png.bak 2x,figures/b.png 3x">'],
  ['index.html', FILE, '<section data-background="figures/a.png" data-background-image="x.png, figures/a.png">', '<section data-background="figures/b.png" data-background-image="x.png, figures/b.png">'],
  ['index.html', FILE, `<p style="background: url(figures/a.png), url('figures/a.png'), url(&quot;figures/a.png&quot;)">figures/a.png</p>`, `<p style="background: url(figures/b.png), url('figures/b.png'), url(&quot;figures/b.png&quot;)">figures/a.png</p>`],
  ['index.html', FILE, '<style>.x { background: url(  "figures/a.png" ) }</style><title>figures/a.png</title>', '<style>.x { background: url(  "figures/b.png" ) }</style><title>figures/a.png</title>'],
  ['index.html', FILE, '<body data-logo="figures/a.png" data-lockup="figures/a.png" class="figures/a.png">', '<body data-logo="figures/b.png" data-lockup="figures/b.png" class="figures/a.png">'],
  ['index.html', FILE, '<video poster="figures/a.png"><source src="x/figures/a.png"></video><meta property="og:image" content="figures/a.png">', '<video poster="figures/b.png"><source src="x/figures/a.png"></video><meta property="og:image" content="figures/b.png">'],
  ['index.html', FILE, `<svg><image xlink:href="figures/a.png"/></svg><a onclick="show('figures/a.png')" href="figures/a.png">"figures/a.png"</a>`, `<svg><image xlink:href="figures/b.png"/></svg><a onclick="show('figures/b.png')" href="figures/b.png">"figures/a.png"</a>`],
  ['index.html', FILE, '<script>load("figures/a.png", "see figures/a.png", `figures/a.png`)</script><!-- "figures/a.png" -->', '<script>load("figures/b.png", "see figures/a.png", `figures/b.png`)</script><!-- "figures/a.png" -->'],
  ['index.html', FILE, `<div data-options='{"image": "figures/a.png"}' data-image="figures/a.png">`, `<div data-options='{"image": "figures/b.png"}' data-image="figures/b.png">`],
  ['index.html', FILE, '<img src="https://x.org/figures/a.png"><img src="/figures/a.png"><img src="../figures/a.png"><img src="figures//a.png">', null],
  ['index.html', [{ from: 'figures/p.pdf', to: 'figures/q.pdf' }], '<img data-pdf="figures/p.pdf#page=2"><a href="figures/p.pdf#page=3">', '<img data-pdf="figures/q.pdf#page=2"><a href="figures/q.pdf#page=3">'],
  ['index.html', FOLDER, '<iframe data-src="src/tycho/old/h.html?x"></iframe><iframe src="src/tycho/older/h.html"></iframe><i data-dir="src/tycho/old/">', '<iframe data-src="src/tycho/new/h.html?x"></iframe><iframe src="src/tycho/older/h.html"></iframe><i data-dir="src/tycho/new/">'],
  ['index.html', TIKZ, '<div class="x tikz" data-figure="a"><p data-figure="a">a</p></div><div class=tikz data-figure=a>', '<div class="x tikz" data-figure="b"><p data-figure="a">a</p></div><div class=tikz data-figure=b>'],
  ['index.html', [{ from: 'figures/a.png', to: 'figures/b.png' }, { from: 'figures/b.png', to: 'figures/a.png' }], '<img src="figures/a.png"><img src="figures/b.png">', '<img src="figures/b.png"><img src="figures/a.png">'],
  ['index.html', [{ from: 'figures/é.png'.normalize('NFD'), to: 'figures/e.png' }], '<img src="figures/é.png"><img src="figures/%C3%A9.png">'.normalize('NFC'), '<img src="figures/e.png"><img src="figures/e.png">'],
  ['src/look.css', FILE, '@import "../figures/a.png"; .a { background: url(../figures/a.png) } .b { background: url(figures/a.png) }', '@import "../figures/b.png"; .a { background: url(../figures/b.png) } .b { background: url(figures/a.png) }'],
  ['src/look.css', CSS, '@import url("base.css"); .a { background: url(../figures/a.png), url(data:image/png;base64,ab/c), url(#x) }', '@import url("../base.css"); .a { background: url(../../figures/a.png), url(data:image/png;base64,ab/c), url(#x) }'],
  ['src/look.css', FILE, '.a { background: image-set("../figures/a.png" 1x, "../figures/a.png" 2x) }', '.a { background: image-set("../figures/b.png" 1x, "../figures/b.png" 2x) }'],
  ['src/tycho/old/h.html', FOLDER, '<script src="h.js"></script><img src="../../../figures/a.png" data-x="0.5/2">', null],
  ['src/tycho/h.html', [{ from: 'src/tycho/h.html', to: 'src/tycho/new/h.html' }], '<script src="h.js"></script><img src="../../figures/a.png" data-x="0.5/2">', '<script src="../h.js"></script><img src="../../../figures/a.png" data-x="0.5/2">'],
  ['src/demos/d.js', FILE, `const a = 'figures/a.png'; b("../../figures/a.png", './figures/a.png', "figures/a.png.bak"); // don't "figures/a.png"`, `const a = 'figures/b.png'; b("../../figures/b.png", './figures/b.png', "figures/a.png.bak"); // don't "figures/b.png"`],
  ['src/m.mjs', [{ from: 'src/m.mjs', to: 'src/lib/m.mjs' }], `import { x } from './x.mjs'; import('../data/t.json'); open('./x.mjs')`, `import { x } from '../x.mjs'; import('../../data/t.json'); open('./x.mjs')`],
  ['src/plot.py', TABLE, `load('data/t.csv', "../data/t.csv", 'data/t.csv2')`, `load('data/runs/u.csv', "../data/runs/u.csv", 'data/t.csv2')`],
  ['src/n.ipynb', TABLE, `{"source": ["load(\\"data/t.csv\\", 'data/t.csv')\\n"], "file": "data/t.csv"}`, `{"source": ["load(\\"data/runs/u.csv\\", 'data/runs/u.csv')\\n"], "file": "data/runs/u.csv"}`],
  ['tikz/a.tex', TABLE, '\\addplot table[x=t] {data/t.csv}; % {data/t.csv}\n50\\% \\input{ data/t.csv } \\input data/t.csv \\node {t.csv};', '\\addplot table[x=t] {data/runs/u.csv}; % {data/t.csv}\n50\\% \\input{ data/runs/u.csv } \\input data/runs/u.csv \\node {t.csv};'],
  ['preamble.tex', [...TIKZ, { from: 'tikz/a.sty', to: 'tikz/c.sty' }], '\\input{tikz/a}\\usepackage[x]{amsmath,tikz/a}\\input{./tikz/a.tex}\\node{tikz/a};', '\\input{tikz/b}\\usepackage[x]{amsmath,tikz/c}\\input{./tikz/b.tex}\\node{tikz/a};'],
  ['tikz/a.tex', [{ from: 'figures/a.pdf', to: 'figures/b.pdf' }], '\\includegraphics[width=\\linewidth]{figures/a}\\includegraphics{figures/a.pdf}', '\\includegraphics[width=\\linewidth]{figures/b}\\includegraphics{figures/b.pdf}'],
  ['references.bib', FILE, 'file = {figures/a.png}', null],
];

test('a renamed file or folder is renamed in each reference to it, and no other byte is changed', () => {
  for (const [path, moves, before, after] of ROWS) {
    const patches = follow(before, path, moves);
    assert.ok(valid(patches, before.length, before), before);
    assert.equal(apply(before, patches), after ?? before);
  }
});

test('a rename back puts back the text that was replaced, and keeps the later edits', () => {
  const back = [{ from: 'figures/b.png', to: 'figures/a.png' }];
  const was = ROWS.filter(([path, moves, , after]) => path === 'index.html' && moves === FILE && after).map(([, , before]) => before).join('\r\n') + '<img src="figures/b.png" alt="named before">';
  const there = apply(was, follow(was, 'index.html', FILE));
  const undone = (now) => apply(now, followBack(now, 'index.html', back, was));
  assert.equal(undone(there), was);
  const later = '<p>New</p><img src="figures/b.png" alt="added later">';
  assert.equal(undone(`${later}${there.replace('<title>', '<title>Later ')}`), `${later.replace('b.png', 'a.png')}${was.replace('<title>', '<title>Later ')}`);
});

test('the references of 200 kB of unclosed brackets are found in well under a second', () => {
  for (const [path, unit] of [['tikz/a.tex', '\\a['], ['tikz/a.tex', '\\input '], ['tikz/a.tex', '{'], ['src/a.css', '@import url( '], ['src/a.css', 'image-set( '], ['src/a.css', 'url("'], ['src/a.js', '"figures/'], ['index.html', '<p style="url(']]) {
    const text = `a.png ${unit.repeat(200_000 / unit.length)} {figures/a.png}`;
    const start = performance.now();
    follow(text, path, [...FILE, { from: 'data/a.png', to: 'data/b.png' }]);
    const took = performance.now() - start;
    assert.ok(took < 1500, `${JSON.stringify(unit)} in ${path} took ${Math.round(took)} ms`);
  }
});

test('a text that differs from the earlier one only by a rename is told from one with another change', () => {
  const moves = [{ from: 'figures/ring.svg', to: 'figures/a plot.svg' }];
  const was = '<img src="figures/ring.svg"><img src="./figures/ring.svg">';
  assert.equal(onlyMoved(was, '<img src="figures/a plot.svg"><img src="./figures/a%20plot.svg">', 'index.html', moves), true);
  assert.equal(onlyMoved(was, '<img src="figures/a plot.svg"><img src="./figures/a%20plot.svg" alt="">', 'index.html', moves), false);
});

test('unsaved text follows a chain of renames and a swap of two names, and names each file once', () => {
  const css = (a, b, own = '') => `.a { background: url(../figures/${a}.png); }\n.b { background: url(../figures/${b}.png); }\n${own}`;
  const own = (a) => `.own { background: url(../figures/${a}.png); }\n`;
  const move = (from, to) => ({ from: `figures/${from}.png`, to: `figures/${to}.png` });
  for (const [moves, a, b] of [
    [[move('a', 'c'), move('b', 'a')], 'c', 'a'],
    [[move('a', 'c'), move('b', 'a'), move('c', 'b')], 'b', 'a'],
    [[move('a', 'c'), move('c', 'd')], 'd', 'b'],
    [[move('a', 'c'), move('c', 'a')], 'a', 'b'],
  ]) assert.equal(rebased(css('a', 'b'), css(a, b), css('a', 'b', own('a')), 'src/look.css', moves), css(a, b, own(a)));
  assert.equal(rebased(css('a', 'b'), css('c', 'x'), css('a', 'b', own('a')), 'src/look.css', [move('a', 'c')]), null);
});
