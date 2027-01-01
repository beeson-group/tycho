import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { compileFigure, cutPreamble, deckFigures, figureHash, figureProblems, figureScript, figureStatus, findTools, finishSvg, LOCK_LINE, wrapperOf } from '../scripts/figures.mjs';
import { deckTex } from '../scripts/tex.mjs';
import { FigureWatcher } from '../theme/edit.mjs';
import { assertLinear, UNCLOSED } from './helpers/growth.mjs';

const STY = readFileSync('styles/beeson-tikz.sty', 'utf8');
const CSS = readFileSync('theme/beeson.css', 'utf8');

const properties = (mode) => {
  const values = {};
  for (const [, selectors, body] of CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const list = selectors.split(',').map((s) => s.trim());
    if (!list.includes(':root') && !list.includes(`html[data-theme="${mode}"]`)) continue;
    for (const [, name, value] of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) values[name] = value.trim().toLowerCase();
  }
  return values;
};
const colors = (mode) => {
  const [, dark, light] = /\\ifbeeson@dark([\s\S]*?)\\else([\s\S]*?)\\fi/.exec(STY);
  const shared = STY.slice(0, STY.lastIndexOf('\\ifbeeson@dark'));
  return Object.fromEntries([...(shared + (mode === 'dark' ? dark : light)).matchAll(/\\definecolor\{(\w+)\}\{HTML\}\{([0-9A-Fa-f]{6})\}/g)].map(([, name, hex]) => [name, `#${hex.toLowerCase()}`]));
};
const TOKENS = { bg: 'bg', ink: 'text', subtle: 'subtle', muted: 'muted', line: 'line', accent: 'accent', violet: 'violet', blue: 'blue', red: 'red', ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`data${n}`, `data-${n}`])) };

for (const mode of ['dark', 'light']) {
  test(`the colors of the TikZ style in the ${mode} mode are those of the theme`, () => {
    const css = properties(mode);
    const sty = colors(mode);
    assert.deepEqual(Object.keys(sty).sort(), Object.keys(TOKENS).sort());
    for (const [name, property] of Object.entries(TOKENS)) assert.equal(sty[name], css[property], `${name} against --${property}`);
  });
}

test('the colors of the PowerPoint theme and of the scene in the demo decks are those of the theme', () => {
  const [dark, light] = [properties('dark'), properties('light')];
  const slots = {
    dk1: dark.bg, lt1: light.bg, dk2: dark.line, lt2: light.line, accent1: dark.accent, accent2: dark.violet,
    accent3: dark.subtle, accent4: dark.muted, accent5: light.subtle, accent6: light.muted, hlink: dark.accent, folHlink: dark.violet,
  };
  const pptx = readFileSync('scripts/pptx.mjs', 'utf8');
  assert.deepEqual(Object.fromEntries([...pptx.matchAll(/<a:(\w+)><a:srgbClr val="([0-9A-F]{6})"\/><\/a:\1>/g)].map(([, slot, hex]) => [slot, `#${hex.toLowerCase()}`])), slots);
  for (const deck of ['index.html', 'test-deck-3d.html']) {
    const scene = Buffer.from(/data-tycho="scene" data-encoding="base64">([^<]*)/.exec(readFileSync(deck, 'utf8'))[1], 'base64').toString();
    assert.ok(scene.includes(`"color":"${dark.accent}"`), deck);
  }
  assert.ok(readFileSync('src/tycho/tycho-scene.py', 'utf8').includes(`ACCENT_OF_BOTH_MODES = "${dark.accent}"`));
});

test('the violet, the orange, and the weaker gray are those of the Pages, and the two grays differ', () => {
  const list = readFileSync('../web/src/runtime/colors.ts', 'utf8');
  const pair = (name) => new RegExp(`^  ${name}: \\{ dark: '(#[0-9a-f]{6})', light: '(#[0-9a-f]{6})' \\},$`, 'm').exec(list).slice(1);
  const gray = /^  gray: '(#[0-9a-f]{6})',$/m.exec(list)[1];
  const themes = ['dark', 'light'].map(properties);
  assert.deepEqual(themes.map((css) => css.violet), pair('stable'));
  assert.deepEqual(themes.map((css) => css.accent), pair('unstable'));
  assert.deepEqual(themes.map((css) => [css.muted, css.subtle]), [[gray, '#c8c8c8'], [gray, '#555555']]);
  const [dark, light] = themes;
  assert.deepEqual([dark['qr-eye'], dark['text-column-subtle']], [light.violet, dark.subtle]);
  for (const css of themes) assert.deepEqual([css['trajectory-1'], css['trajectory-2']], ['var(--violet)', 'var(--accent)']);
  const editor = { select: 'violet', guide: 'accent' };
  const places = readFileSync('src/editor/shell/places.ts', 'utf8');
  const app = readFileSync('app/web/src/styles.css', 'utf8').split('@media (prefers-color-scheme: dark)');
  for (const [part, name] of Object.entries(editor)) {
    for (const [mode, css] of [['DARK', dark], ['LIGHT', light]]) assert.ok(new RegExp(`TOKENS_${mode} = .*--ed-${part}: ${css[name]};`).test(places), `--ed-${part} ${mode}`);
    assert.ok(readFileSync('src/editor/present.ts', 'utf8').includes(`--ed-${part}: ${dark[name]};`), `--ed-${part} of the presenter`);
    assert.ok(app[0].includes(`  --${part}: ${light[name]};`) && app[1].includes(`    --${part}: ${dark[name]};`), `--${part} of the web app`);
  }
});

const tools = findTools();
const WITHOUT_TEX = !tools.latex || !tools.dvisvgm ? 'latex and dvisvgm are not installed, as on the test runners of CI' : false;

const folder = (t, files) => {
  const root = mkdtempSync(join(tmpdir(), 'slides figures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
};
const run = (script) => {
  const window = {};
  vm.runInNewContext(script, { window });
  return JSON.parse(JSON.stringify(window.beesonFigures));
};

test('latex and dvisvgm are looked up only in TYCHO_TALK_TEXBIN, or in the former BEESON_TEXBIN while it is not set', (t) => {
  const root = folder(t, { 'new/latex': '', 'new/dvisvgm': '', 'old/latex': '', 'old/dvisvgm': '' });
  const [fresh, former, none] = ['new', 'old', 'none'].map((name) => join(root, name));
  assert.deepEqual(findTools({ TYCHO_TALK_TEXBIN: fresh, BEESON_TEXBIN: former }), { latex: join(fresh, 'latex'), dvisvgm: join(fresh, 'dvisvgm') });
  assert.deepEqual(findTools({ BEESON_TEXBIN: former }), { latex: join(former, 'latex'), dvisvgm: join(former, 'dvisvgm') });
  assert.deepEqual(findTools({ TYCHO_TALK_TEXBIN: none, BEESON_TEXBIN: former }), { latex: null, dvisvgm: null });
});

const CSV = 't,x,y\n0,1,0\n1,0.6,0.3\n2,0.37,0.45\n3,0.22,0.5\n4,0.14,0.48\n5,0.08,0.44\n';
const DECAY = `\\begin{tikzpicture}
\\begin{axis}[xlabel={$t$}, ylabel={amplitude}]
\\addplot+[part=x, mark=none] table[x=t, y=x, col sep=comma]{data/decay.csv} node[pos=1, anchor=west] {$x(t)$};
\\addplot+[part=y, mark=none] table[x=t, y=y, col sep=comma]{data/decay.csv} node[pos=1, anchor=west] {$y(t)$};
\\end{axis}
\\end{tikzpicture}
`;
const ORBIT = `\\usetikzlibrary{arrows.meta}
\\begin{tikzpicture}
\\draw[subtle] (-2,0) -- (2,0);
\\begin{scope}[part=moon]
\\fill[accent] (1,0) circle (0.1) node[above] {Moon};
\\end{scope}
\\draw[violet, -{Stealth}] (0,0) circle (1);
\\node at (-1, 0.5) {Earth};
\\end{tikzpicture}
`;

test('the wrapper loads the style of the mode, then the preamble, then the box, and inputs the source', () => {
  const text = wrapperOf({ mode: 'dark', preamble: true, width: 150, height: 100 });
  assert.match(text, /^\\documentclass\[dvisvgm\]\{article\}\n/);
  const at = (part) => text.indexOf(part);
  assert.ok(at('\\usepackage[T1]{fontenc}') < at('\\usepackage{lmodern}'));
  assert.ok(at('\\usepackage{tikz,pgfplots}\\pgfplotsset{compat=1.18}') < at('\\usepackage[dark]{beeson-tikz}'));
  assert.ok(at('\\usepackage[dark]{beeson-tikz}') < at('\\input{beeson-figure-preamble}'));
  assert.ok(at('\\input{beeson-figure-preamble}') < at('\\setlength\\figurewidth{150pt}'));
  assert.match(text, /\\setlength\\figureheight\{100pt\}/);
  assert.match(text, /\\pgfplotsset\{width=\\figurewidth, height=\\figureheight\}/);
  assert.match(text, /\\begin\{document\}\\color\{ink\}\\input\{beeson-figure-source\}\\end\{document\}\n$/);
  assert.doesNotMatch(text, /scale=/);
  const natural = wrapperOf({ scale: 0.5 });
  assert.match(natural, /\\usepackage\[light\]\{beeson-tikz\}/);
  assert.doesNotMatch(natural, /preamble|width=\\figurewidth/);
  assert.match(natural, /\\setlength\\figurewidth\{240pt\}/);
  assert.match(natural, /\\tikzset\{every picture\/\.append style=\{scale=0\.5\}\}/);
});

test('a preamble is cut at \\begin{document}, without its \\documentclass, with its lines in place', () => {
  const source = '% a paper\r\n\\documentclass[11pt]{article} % the class\r\n\\usepackage{amsmath}\r\n% \\begin{document} in a comment\r\n\\newcommand{\\R}{\\mathbb{R}}\\begin{document}\r\nText\r\n\\end{document}\r\n';
  assert.equal(cutPreamble(source), '% a paper\n % the class\n\\usepackage{amsmath}\n% \\begin{document} in a comment\n\\newcommand{\\R}{\\mathbb{R}}\n');
  assert.equal(cutPreamble('\\newcommand{\\R}{\\mathbb{R}}\n'), '\\newcommand{\\R}{\\mathbb{R}}\n');
});

test('a TikZ figure of a deck is read with its name and the box of its style, without those of a comment or a script', () => {
  const html = `<section><div class="figure-box tikz" data-figure="decay" style="width: 600px; height: 480px; translate: 10px 0"></div>
<div data-figure='orbit' class=tikz style="min-width: 20px;width:300.5px"></div><div class="tikz" data-figure="plain"></div>
<!-- <div class="tikz" data-figure="comment"></div> --><div class="tikzpicture" data-figure="no"></div>
<script type="application/json">{"a": "<div class=\\"tikz\\" data-figure=\\"script\\"></div>"}</script></section>`;
  assert.deepEqual(deckFigures(html), [
    { name: 'decay', box: { width: 600, height: 480 } },
    { name: 'orbit', box: { width: 300.5, height: null } },
    { name: 'plain', box: { width: null, height: null } },
  ]);
});

test('the figures of a deck are read in linear time when comments, scripts, or tags are not closed', () => {
  const kept = '<div class="tikz" data-figure="kept"></div>';
  for (const tail of UNCLOSED) {
    const read = (text) => assert.deepEqual(deckFigures(text), [{ name: 'kept', box: { width: null, height: null } }]);
    assertLinear(read, tail, kept);
  }
  assert.deepEqual(deckFigures(`<!-- a --><div class='tikz' data-figure="x>y"></div><div class="tikz" data-figure="z">`), [
    { name: 'x>y', box: { width: null, height: null } },
    { name: 'z', box: { width: null, height: null } },
  ]);
});

test('an SVG of dvisvgm is kept without its prolog and comments, with ids unique to its figure and mode, at its size in px', () => {
  const svg = `<?xml version='1.0' encoding='UTF-8'?>
<!-- This file was generated by dvisvgm 3.6 -->
<svg version='1.1' xmlns='http://www.w3.org/2000/svg' xmlns:xlink='http://www.w3.org/1999/xlink' width='100pt' height='50pt' viewBox='0 0 100 50'>
<defs><path id='g0-58' d='M1 1Z'/><clipPath id='c1'><path d='M0 0Z'/></clipPath></defs>
<g id='page1' data-id='x'><g data-part='x'><use x='1' y='2' xlink:href='#g0-58'/><path clip-path='url(#c1)' d='M0 0Z'/></g><g data-part="moon"></g><g data-part='x'></g></g>
</svg>
`;
  const { svg: text, width, height, parts } = finishSvg(svg, 'tikz-decay-dark-');
  assert.ok(text.startsWith("<svg version='1.1'"));
  assert.ok(!text.includes('<?xml') && !text.includes('<!--'));
  assert.ok(text.includes("id='tikz-decay-dark-g0-58'") && text.includes("xlink:href='#tikz-decay-dark-g0-58'"));
  assert.ok(text.includes("clip-path='url(#tikz-decay-dark-c1)'") && text.includes("id='tikz-decay-dark-page1' data-id='x'"));
  assert.equal(width, 361.35);
  assert.equal(height, 180.68);
  assert.ok(text.includes("width='361.35' height='180.68' viewBox='0 0 100 50'"));
  assert.deepEqual(parts, ['x', 'moon']);
  const smaller = finishSvg(svg, 'p-', 0.5);
  assert.equal(smaller.width, 180.68);
  assert.ok(smaller.svg.includes("width='180.68' height='90.34'"));
});

test('the script of a figure is one assignment in ASCII to window.beesonFigures', () => {
  const figure = { hash: '0123456789abcdef', width: 600, height: 480, scale: 1, parts: ['x'], inputs: ['data/decay.csv'], dark: "<svg><text>\u00e9</text></svg>", light: '<svg></svg>' };
  const script = figureScript('decay', figure);
  assert.ok(!/[^\x20-\x7e\n]/.test(script), 'a character outside ASCII');
  assert.match(script, /^\(window\.beesonFigures \?\?= \{\}\)\["decay"\] = \{\n/);
  assert.deepEqual(run(script), { decay: figure });
  assert.deepEqual(run(`${script}${figureScript('orbit', figure)}`), { decay: figure, orbit: figure });
});

test('a pgfplots figure from a CSV file is fitted to its box, with its curves as parts in the colors of each mode', { skip: WITHOUT_TEX }, async (t) => {
  const dir = folder(t, { 'tikz/decay.tex': DECAY, 'data/decay.csv': CSV });
  const { figure, text, errors } = await compileFigure({ dir, name: 'decay', box: { width: 600, height: 480 } });
  assert.equal(errors, undefined);
  assert.ok(Math.abs(figure.width - 600) <= 2, `width ${figure.width}`);
  assert.ok(Math.abs(figure.height - 480) <= 2, `height ${figure.height}`);
  assert.equal(figure.scale, 1);
  assert.deepEqual(figure.parts, ['x', 'y']);
  assert.deepEqual(figure.inputs, ['data/decay.csv']);
  for (const mode of ['dark', 'light']) {
    const svg = figure[mode];
    assert.ok(svg.startsWith('<svg') && svg.trimEnd().endsWith('</svg>'));
    const x = /<g data-part='x'>([\s\S]*?)<g data-part='y'>/.exec(svg)[1];
    assert.match(x, /<path d='M/);
    assert.match(x, /<use [^>]*xlink:href='#tikz-decay-/);
    assert.ok(!/ id='(?!tikz-decay-)/.test(svg));
  }
  assert.match(figure.dark, /#ff7a3d/i);
  assert.match(figure.light, /#dc4c12/i);
  assert.doesNotMatch(figure.dark, /#dc4c12/i);
  assert.deepEqual(run(text).decay, figure);
  assert.throws(() => readFileSync(join(dir, 'tikz', 'decay.js')));
});

test('a TikZ figure is fitted to its box by a scale of its coordinates, up or down, with its text at 36 px', { skip: WITHOUT_TEX }, async (t) => {
  const dir = folder(t, { 'tikz/orbit.tex': ORBIT });
  const natural = (await compileFigure({ dir, name: 'orbit' })).figure;
  assert.deepEqual(natural.parts, ['moon']);
  for (const box of [{ width: 900, height: 900 }, { width: 400, height: 900 }, { width: 2000, height: 300 }]) {
    const { figure } = await compileFigure({ dir, name: 'orbit', box });
    assert.equal(figure.scale, 1);
    const gaps = [box.width - figure.width, box.height - figure.height];
    assert.ok(Math.min(...gaps) <= 2 && Math.min(...gaps) >= -2 && Math.max(...gaps) >= -2, `${figure.width} by ${figure.height} in ${box.width} by ${box.height}`);
  }
  const { figure } = await compileFigure({ dir, name: 'orbit', box: { width: 60, height: 60 } });
  assert.ok(figure.scale < 1, `scale ${figure.scale}`);
  assert.ok(figure.width <= 61 && figure.height <= 61, `${figure.width} by ${figure.height}`);
});

test('a figure is compiled without blocking the event loop', { skip: WITHOUT_TEX }, async (t) => {
  const dir = folder(t, { 'tikz/orbit.tex': ORBIT });
  let ticks = 0;
  const timer = setInterval(() => ticks++, 5);
  try {
    const compiling = compileFigure({ dir, name: 'orbit', box: { width: 400, height: 300 } });
    assert.ok(compiling instanceof Promise, 'the compile returns a promise');
    assert.ok((await compiling).figure);
  } finally {
    clearInterval(timer);
  }
  assert.ok(ticks > 0, 'a timer ran while TeX ran');
});

test('a TikZ figure without a width or a height is compiled in its box without an error', { skip: WITHOUT_TEX }, async (t) => {
  const sources = { empty: '\\begin{tikzpicture}\n\\end{tikzpicture}\n', flat: '\\begin{tikzpicture}\n\\draw[line width=0pt] (0,0) -- (2,0);\n\\end{tikzpicture}\n' };
  const dir = folder(t, Object.fromEntries(Object.entries(sources).map(([name, text]) => [`tikz/${name}.tex`, text])));
  for (const name of Object.keys(sources)) {
    const { errors, figure } = await compileFigure({ dir, name, box: { width: 600, height: 400 } });
    assert.equal(errors, undefined, `${name}: ${JSON.stringify(errors)}`);
    assert.ok(Number.isFinite(figure.width) && Number.isFinite(figure.height), `${name}: ${figure.width} by ${figure.height}`);
  }
});

test('an error of TeX is given with the file and the line of the source, and with the line of the preamble', { skip: WITHOUT_TEX }, async (t) => {
  const dir = folder(t, { 'tikz/decay.tex': DECAY, 'data/decay.csv': CSV, 'preamble.tex': '\\documentclass{article}\n\\newcommand{\\R}{\\mathbb{R}}\n\\begin{document}\n' });
  const broken = DECAY.replace('\\end{tikzpicture}', '\\undefinedmacro\n\\end{tikzpicture}');
  const { errors, figure } = await compileFigure({ dir, name: 'decay', source: broken });
  assert.equal(figure, undefined);
  assert.deepEqual(errors[0], { file: 'tikz/decay.tex', line: 6, message: 'Undefined control sequence' });
  writeFileSync(join(dir, 'preamble.tex'), '\\documentclass{article}\n\\usepackage{notapackage}\n\\begin{document}\n');
  assert.deepEqual((await compileFigure({ dir, name: 'decay' })).errors[0], { file: 'preamble.tex', line: 2, message: "LaTeX Error: File `notapackage.sty' not found" });
  writeFileSync(join(dir, 'preamble.tex'), '\\newcommand{\\amp}{\\textit{amplitude}}\n');
  assert.ok((await compileFigure({ dir, name: 'decay', source: DECAY.replace('{amplitude}', '{\\amp}') })).figure);
});

test('a figure knows the commands of amsmath, amssymb, and bm that a macro of the preamble uses', { skip: WITHOUT_TEX }, async (t) => {
  const preamble = '\\newcommand{\\vb}[1]{\\boldsymbol{#1}}\n\\newcommand{\\R}{\\mathbb{R}}\n';
  const dir = folder(t, { 'tikz/decay.tex': DECAY, 'data/decay.csv': CSV, 'preamble.tex': preamble });
  for (const label of ['$\\vb{r}$', '$\\R$', '$\\bm{v}$', '$\\text{a}$']) {
    const { errors } = await compileFigure({ dir, name: 'decay', source: DECAY.replace('{amplitude}', `{${label}}`) });
    assert.equal(errors, undefined, `${label}: ${JSON.stringify(errors)}`);
  }
  writeFileSync(join(dir, 'preamble.tex'), `\\usepackage[intlimits]{amsmath}\n${preamble}`);
  assert.equal((await compileFigure({ dir, name: 'decay', source: DECAY.replace('{amplitude}', '{$\\vb{r}$}') })).errors, undefined);
});

test('a figure is compiled with a preamble that defines an operator and kinds of theorem', { skip: WITHOUT_TEX }, async (t) => {
  const preamble = '\\DeclareMathOperator{\\Jac}{J}\n\\newtheorem{theorem}{Theorem}\n\\theoremstyle{definition}\n\\newtheorem*{remark}{Remark}\n';
  const dir = folder(t, { 'tikz/decay.tex': DECAY, 'data/decay.csv': CSV, 'preamble.tex': preamble });
  const source = DECAY.replace('{amplitude}', '{$\\Jac x$}');
  assert.equal((await compileFigure({ dir, name: 'decay', source })).errors, undefined);
  writeFileSync(join(dir, 'preamble.tex'), `\\usepackage{amsmath,amsthm}\n${preamble}`);
  assert.equal((await compileFigure({ dir, name: 'decay', source })).errors, undefined);
});

test('the demo figure compiles with the demo preamble', { skip: WITHOUT_TEX }, async (t) => {
  const dir = folder(t, { 'tikz/cr3bp.tex': readFileSync('tikz/cr3bp.tex', 'utf8'), 'preamble.tex': readFileSync('preamble.tex', 'utf8') });
  const { errors, figure } = await compileFigure({ dir, name: 'cr3bp', box: { width: 800, height: 700 } });
  assert.equal(errors, undefined, JSON.stringify(errors));
  assert.ok(figure.parts.length > 0);
});

const page = (body) => `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<script src="tex.js"></script>\n</head>\n<body>\n<div class="reveal"><div class="slides">\n${body}\n</div></div>\n</body>\n</html>\n`;
const tex = (root, texbin) => {
  const env = { ...process.env };
  if (texbin !== undefined) env.TYCHO_TALK_TEXBIN = texbin;
  const done = spawnSync(process.execPath, [resolve('scripts/tex.mjs'), join(root, 'index.html')], { encoding: 'utf8', env });
  return { out: `${done.stdout}${done.stderr}`, status: done.status };
};
const output = (root, name, box, inputs = []) => {
  const hash = figureHash({ dir: root, source: readFileSync(join(root, 'tikz', `${name}.tex`), 'utf8'), box, inputs });
  writeFileSync(join(root, 'tikz', `${name}.js`), figureScript(name, { hash, width: 10, height: 10, scale: 1, parts: [], inputs, dark: '<svg></svg>', light: '<svg></svg>' }));
};

test('the hash of a figure is read with LF line ends, and it changes with the source, the files it reads, the preamble, and the box', (t) => {
  const root = folder(t, { 'data/decay.csv': CSV, 'preamble.tex': '\\newcommand{\\amp}{a}\n', 'more.tex': 'x\n' });
  const base = { dir: root, source: DECAY, box: { width: 600, height: 480 }, inputs: ['data/decay.csv', 'more.tex'] };
  const hash = figureHash(base);
  assert.match(hash, /^[0-9a-f]{16}$/);
  assert.equal(figureHash({ ...base, source: DECAY.replace(/\n/g, '\r\n') }), hash);
  writeFileSync(join(root, 'data/decay.csv'), CSV.replace(/\n/g, '\r\n'));
  assert.equal(figureHash(base), hash);
  assert.notEqual(figureHash({ ...base, source: DECAY.replace('amplitude', 'a') }), hash);
  assert.notEqual(figureHash({ ...base, box: { width: 600, height: 400 } }), hash);
  assert.notEqual(figureHash({ ...base, box: {} }), hash);
  writeFileSync(join(root, 'more.tex'), 'y\n');
  assert.notEqual(figureHash(base), hash);
  writeFileSync(join(root, 'more.tex'), 'x\n');
  writeFileSync(join(root, 'data/decay.csv'), `${CSV}6,0.05,0.4\n`);
  assert.notEqual(figureHash(base), hash);
  writeFileSync(join(root, 'data/decay.csv'), CSV);
  assert.equal(figureHash(base), hash);
  rmSync(join(root, 'preamble.tex'));
  assert.notEqual(figureHash(base), hash);
});

test('the figures of a deck are listed as current, stale, or missing, without TeX, and each problem is one line', (t) => {
  const root = folder(t, {
    'index.html': page(`<section><div class="tikz" data-figure="decay" style="width: 600px; height: 480px"></div></section>
<section><div class="tikz" data-figure="orbit"></div><div class="tikz" data-figure="lost"></div></section>
<section><div class="tikz" data-figure="new" style="width: 300px"></div><div class="tikz" data-figure="decay" style="width: 600px; height: 480px"></div><div class="tikz"></div></section>`),
    'tikz/decay.tex': DECAY,
    'data/decay.csv': CSV,
    'tikz/orbit.tex': ORBIT,
    'tikz/new.tex': ORBIT,
  });
  output(root, 'decay', { width: 600, height: 480 }, ['data/decay.csv']);
  output(root, 'orbit', { width: 100, height: null });
  const deck = join(root, 'index.html');
  const states = () => Object.fromEntries(figureStatus(deck).map((figure) => [figure.name, figure.state]));
  assert.deepEqual(figureStatus(deck).map((figure) => figure.name), ['decay', 'orbit', 'lost', 'new', null]);
  assert.deepEqual(states(), { decay: 'current', orbit: 'stale', lost: 'no source', new: 'missing', null: 'invalid' });
  assert.deepEqual(figureStatus(deck)[0], { name: 'decay', box: { width: 600, height: 480 }, file: 'tikz/decay.js', source: 'tikz/decay.tex', state: 'current' });
  assert.deepEqual(figureProblems(deck), [
    'tikz/orbit.js is stale, run npm run tex',
    'tikz/lost.tex is not found, for the TikZ figure lost of index.html',
    'tikz/new.js is missing, run npm run tex',
    'index.html: a TikZ figure without a name in data-figure, or with a name other than letters, digits, - and _',
  ]);
  writeFileSync(join(root, 'data/decay.csv'), `${CSV}6,0.05,0.4\n`);
  assert.equal(states().decay, 'stale');
  writeFileSync(join(root, 'data/decay.csv'), CSV);
  output(root, 'orbit', { width: null, height: null });
  assert.equal(states().decay, 'current');
  assert.equal(states().orbit, 'current');
  writeFileSync(join(root, 'preamble.tex'), '\\newcommand{\\amp}{a}\n');
  assert.equal(states().decay, 'stale');
  assert.equal(states().orbit, 'stale');
  writeFileSync(join(root, 'tikz/orbit.js'), 'window.beesonFigures = null;\n');
  output(root, 'decay', { width: 600, height: 480 }, ['data/decay.csv']);
  assert.deepEqual(states(), { decay: 'current', orbit: 'stale', lost: 'no source', new: 'missing', null: 'invalid' });
  assert.deepEqual(figureProblems(join(root, 'index.html')).length, 4);
});

test('npm run tex without TeX writes tex.js, lists each stale figure as not compiled, and ends nonzero only while one is stale', (t) => {
  const root = folder(t, {
    'index.html': page('<section><div class="tikz" data-figure="decay" style="width: 600px; height: 480px"></div><div class="tikz" data-figure="orbit"></div></section>'),
    'tikz/decay.tex': DECAY,
    'data/decay.csv': CSV,
    'tikz/orbit.tex': ORBIT,
    'texbin/.keep': '',
  });
  output(root, 'decay', { width: 600, height: 480 }, ['data/decay.csv']);
  const { out, status } = tex(root, join(root, 'texbin'));
  assert.ok(readFileSync(join(root, 'tex.js'), 'utf8').includes('window.beesonTex'));
  assert.match(out, /tex\.js: 0 macros/);
  assert.match(out, /^tikz\/decay\.js: up to date$/m);
  assert.match(out, /^tikz\/orbit\.js: not compiled, since latex is not found\. install TeX Live, or put latex and dvisvgm on the PATH$/m);
  assert.equal(status, 1);
  output(root, 'orbit', { width: null, height: null });
  const again = tex(root, join(root, 'texbin'));
  assert.match(again.out, /^tikz\/orbit\.js: up to date$/m);
  assert.equal(again.status, 0);
});

test('npm run tex prints nothing of figures for a deck without one', (t) => {
  const root = folder(t, { 'index.html': page('<section><p>Words</p></section>') });
  const { out, status } = tex(root, join(root, 'nowhere'));
  assert.doesNotMatch(out, /figures|not compiled/);
  assert.equal(status, 0);
});

test('npm run tex compiles each stale figure, skips one that is up to date, and keeps the last good output after an error', { skip: WITHOUT_TEX }, (t) => {
  const root = folder(t, {
    'index.html': page('<section><div class="tikz" data-figure="decay" style="width: 600px; height: 480px"></div><div class="tikz" data-figure="orbit"></div></section>'),
    'tikz/decay.tex': DECAY,
    'data/decay.csv': CSV,
    'tikz/orbit.tex': ORBIT,
  });
  const first = tex(root);
  assert.match(first.out, /^tikz\/decay\.js: compiled in \d+\.\d s, 600 by 480 px$/m);
  assert.match(first.out, /^tikz\/orbit\.js: compiled in \d+\.\d s, \d+ by \d+ px$/m);
  assert.equal(first.status, 0);
  const deck = join(root, 'index.html');
  assert.deepEqual(figureStatus(deck).map((figure) => figure.state), ['current', 'current']);
  const good = readFileSync(join(root, 'tikz/decay.js'), 'utf8');
  assert.equal(run(good).decay.inputs[0], 'data/decay.csv');
  const second = tex(root);
  assert.match(second.out, /^tikz\/decay\.js: up to date$/m);
  assert.match(second.out, /^tikz\/orbit\.js: up to date$/m);
  writeFileSync(join(root, 'tikz/decay.tex'), DECAY.replace('\\end{tikzpicture}', '\\undefinedmacro\n\\end{tikzpicture}'));
  const broken = tex(root);
  assert.match(broken.out, /^tikz\/decay\.tex:6: Undefined control sequence$/m);
  assert.match(broken.out, /^tikz\/decay\.js: not compiled, the last good output is kept$/m);
  assert.equal(broken.status, 1);
  assert.equal(readFileSync(join(root, 'tikz/decay.js'), 'utf8'), good);
  assert.equal(figureStatus(deck)[0].state, 'stale');
});

test('an output compiled while its preamble or a file that it reads changes is not current for the new text', { skip: WITHOUT_TEX }, async (t) => {
  for (const changed of ['preamble.tex', 'data/decay.csv']) {
    const dir = folder(t, { 'tikz/decay.tex': DECAY, 'data/decay.csv': CSV, 'preamble.tex': '\\documentclass{article}\n\\newcommand{\\vel}{v}\n\\begin{document}\n\\end{document}\n' });
    const box = { width: 600, height: 480 };
    const compiling = compileFigure({ dir, name: 'decay', box });
    await new Promise((done) => setTimeout(done, 50));
    const file = join(dir, changed);
    writeFileSync(file, readFileSync(file, 'utf8').replace('\\vel}{v}', '\\vel}{u}').replace('5,0.08,0.44', '5,0.08,0.4'));
    const { figure, errors } = await compiling;
    assert.equal(errors, undefined);
    const source = readFileSync(join(dir, 'tikz/decay.tex'), 'utf8');
    assert.notEqual(figure.hash, figureHash({ dir, source, box, inputs: figure.inputs }), `${changed} changed during the compile`);
  }
});

const alone = (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (process.platform === 'darwin') Object.defineProperty(process, 'platform', { value: 'linux' });
  t.after(() => Object.defineProperty(process, 'platform', platform));
};
const setEnv = (t, values) => {
  const before = Object.keys(values).map((key) => [key, process.env[key]]);
  Object.assign(process.env, values);
  t.after(() => before.forEach(([key, value]) => (value === undefined ? delete process.env[key] : (process.env[key] = value))));
};
const ownFolder = (t, dir) => {
  setEnv(t, { TEXMFHOME: dir });
  const initexmf = join(dirname(tools.latex), 'initexmf.exe');
  if (!existsSync(initexmf)) return;
  const set = (option) => {
    for (const each of [option, '--update-fndb', '--dump=latex']) {
      const run = spawnSync(initexmf, [each], { encoding: 'utf8' });
      assert.equal(run.status, 0, `${each}: ${run.stdout}${run.stderr}`);
    }
  };
  t.after(() => set(`--unregister-root=${dir}`));
  set(`--register-root=${dir}`);
};
const UNREAD = '. While tikz/locked.txt is in the talk, LaTeX reads only tikz/, data/, your TeX folders, and the .tex, .sty, .cls, and .def files beside the deck';
const LINKED = 'preamble.tex is not read. While tikz/locked.txt is in the talk, preamble.tex has to be a file of the talk folder';
const OUTSIDE = 'HARMLESSWORDOUTSIDE';
const GUEST = {
  'tikz/locked.txt': '',
  'preamble.tex': '\\usepackage{tikz/shapes,look}\\input{macros}\\usetikzlibrary{calc}\n',
  'look.sty': '\\ProvidesPackage{look}\\newcommand{\\speed}{v}\n',
  'macros.tex': '\\input{names.def}\n',
  'names.def': '\\newcommand{\\body}{Earth}\n',
  'tikz/shapes.sty': '\\ProvidesPackage{tikz/shapes}\\newcommand{\\unit}{km/s}\n',
  'tikz/part.tex': '\\draw (0,0) -- (2,1);\n',
  'data/decay.csv': CSV,
  'data/sweep.npz': '',
  'data/long.csv': '',
  '.session/people.json': `${OUTSIDE}\n`,
  '.hidden.tex': `${OUTSIDE}\n`,
  'tikz/.hidden.tex': `${OUTSIDE}\n`,
  'data/unreadable.csv': '',
};

test('a talk locked to its files compiles its figures from them, with the output of an unlocked compile', { skip: WITHOUT_TEX }, async (t) => {
  alone(t);
  ownFolder(t, folder(t, { 'tex/latex/own/ownpack.sty': '\\ProvidesPackage{ownpack}\\newcommand{\\own}{own}\n' }));
  const source = `\\begin{tikzpicture}\\input{tikz/part}\\node at (1,2) {$a/b$: 3 \\unit, \\speed, \\body, \\own};\\end{tikzpicture}\n${DECAY}`;
  const files = { ...GUEST, 'preamble.tex': `${GUEST['preamble.tex']}\\usepackage{ownpack,natbib}\n` };
  const [guest, host] = [folder(t, files), folder(t, files)];
  rmSync(join(host, 'tikz/locked.txt'));
  chmodSync(join(guest, 'data/unreadable.csv'), 0);
  truncateSync(join(guest, 'data/sweep.npz'), 270e6);
  truncateSync(join(guest, 'data/long.csv'), 17e6);
  for (const dir of [guest, host]) for (const file of ['tikz/shapes.sty', 'tikz/part.tex', 'data/decay.csv', 'look.sty', 'macros.tex', 'names.def']) utimesSync(join(dir, file), 1, 1);
  const [locked, preview, free, failed] = await Promise.all([
    compileFigure({ dir: guest, name: 'x', source, tools }),
    compileFigure({ dir: host, name: 'x', source, tools, locked: true }),
    compileFigure({ dir: host, name: 'x', source, tools }),
    compileFigure({ dir: guest, name: 'x', source: 'a: b\n\\input{tikz/none}\n', tools }),
  ]);
  assert.ok(locked.figure, JSON.stringify(locked.errors));
  const sorted = ({ light, dark, ...rest }) => ({ ...rest, light: light.split('\n').sort(), dark: dark.split('\n').sort() });
  assert.deepEqual(sorted(locked.figure), sorted(free.figure));
  assert.deepEqual(sorted(preview.figure), sorted(free.figure));
  assert.deepEqual(locked.figure.inputs, ['data/decay.csv', 'look.sty', 'macros.tex', 'names.def', 'tikz/part.tex', 'tikz/shapes.sty']);
  assert.deepEqual(failed.errors, [{ file: 'tikz/x.tex', line: 2, message: `LaTeX Error: File \`tikz/none.tex' not found${UNREAD}` }]);
});

test('an error names tikz/locked.txt when a locked talk needs a file or a special that the lock refuses', { skip: WITHOUT_TEX }, async (t) => {
  const root = folder(t, { 'trees/tex/latex/own/ownpack.sty': '\\newcommand{\\own}{own}', 'shared.sty': '', 'shared.csv': 'x y\n0 0\n1 1\n', 'talk/tikz/locked.txt': '', 'talk/styles/own.sty': '' });
  const compiled = (source, preamble) => (writeFileSync(join(root, 'talk/preamble.tex'), preamble), compileFigure({ dir: join(root, 'talk'), name: 'x', source, tools }));
  ownFolder(t, join(root, 'trees'));
  assert.ok((await compiled('\\own', '\\usepackage{ownpack}')).figure);
  for (const name of ['../shared', '/no/shared', './styles/own', 'styles/own']) assert.ok((await compiled('x', `\\usepackage{${name}}`)).errors[0].message.endsWith(`${name}.sty' not found${UNREAD}`), name);
  assert.ok((await compiled('\\begin{tikzpicture}\\begin{axis}\\addplot table {../shared.csv};\\end{axis}\\end{tikzpicture}', '')).errors[0].message.endsWith(UNREAD));
  assert.deepEqual((await compiled('x\\special{psfile=tikz/a.eps}', '')).errors, [{ file: 'tikz/x.tex', line: null, message: '\\special{psfile=tikz/a.eps} is not allowed while tikz/locked.txt is in the talk' }]);
  if (process.platform !== 'win32') {
    rmSync(join(root, 'talk/preamble.tex'));
    symlinkSync(join(root, 'shared.sty'), join(root, 'talk/preamble.tex'));
    assert.deepEqual((await compileFigure({ dir: join(root, 'talk'), name: 'x', source: 'x', tools })).errors, [{ file: null, line: null, message: LINKED }]);
    rmSync(join(root, 'talk/preamble.tex'));
  }
  mkdirSync(join(root, 'talk/data'));
  writeFileSync(join(root, 'talk/data/long.csv'), '');
  truncateSync(join(root, 'talk/data/long.csv'), 270e6);
  assert.deepEqual((await compiled('x', '')).errors, [{ file: null, line: null, message: 'the files of tikz/ and data/ are larger than 256 MB together, the most that a figure reads while tikz/locked.txt is in the talk' }]);
});

test('a talk locked to its files gives its figures and its preamble no text of another file', { skip: WITHOUT_TEX }, async (t) => {
  alone(t);
  const outside = realpathSync.native(folder(t, { 'secret.tex': `${OUTSIDE}\n`, 'secret.ps': `/Helvetica findfont 9 scalefont setfont 0 0 moveto (${OUTSIDE}) show\n` }));
  setEnv(t, { HOME: outside, LC_ALL: join(outside, 'secret.tex') });
  const up = `${relative(realpathSync(tmpdir()), realpathSync(outside)).split(sep).join('/')}/secret.tex`;
  const secret = join(outside, 'secret.tex').split(sep).join('/');
  const names = [secret, ...[1, 2, 3, 4].map((n) => `${'../'.repeat(n)}${up}`), '$LC_ALL', '$HOME/secret.tex', '\\string~/secret.tex', '.session/people.json', 'tikz/linked.tex', 'linked.tex', 'tikz/.hidden.tex', '.hidden.tex'];
  const raw = ['pdffilesize', 'tex_filesize:D', '__file_size:n', 'pdffilemoddate', 'tex_filemoddate:D', '__file_timestamp:n', 'pdfmdfivesum file', 'tex_mdfivesum:D file', 'pdffiledump offset 0 length 99', 'tex_filedump:D offset 0 length 99', 'pdfmatch{.*}', 'tex_match:D{.*}', 'pdfprimitive\\pdffiledump offset 0 length 99', 'tex_primitive:D\\pdffilesize'];
  const command = (call) => call.replace(/^[^ \\]+/, (name) => `\\csname ${name}\\endcsname`);
  const sources = [
    `\\newread\\r\\def\\found{}${names.map((name) => `\\openin\\r="${name}" \\ifeof\\r\\else\\read\\r to\\x\\edef\\found{\\found READ[\\meaning\\x]}\\closein\\r\\fi`).join('')}\\errmessage{ALL TRIED\\found}`,
    ...names.map((name) => `\\input{${name}}`),
    `\\input ${secret} `,
    `\\edef\\found{${raw.map((call) => `[${command(call)}{${secret}}]`).join('')}}\\errmessage{ALL TRIED\\found}`,
    `\\pdfoutput=1 \\immediate\\pdfobj stream file{${secret}}x`,
    `x\\special{ps: (${outside}/secret.ps) run}\\special{psfile=${outside}/secret.ps llx=0 lly=0 urx=99 ury=99}\\special{pdf:mapfile ${secret}}`,
    `\\newread\\r\\newwrite\\w\\immediate\\openout\\w=own.txt \\immediate\\write\\w{x}\\immediate\\closeout\\w\\openin\\r=own.txt \\ifeof\\r\\else\\errmessage{READ[own.txt]}\\fi`,
    `\\catcode0=12 \\font\\x=cmr10^^00zz \\errmessage{READ[\\fontname\\x]}`,
    `x\\special{dvisvgm:img 9 9 ${secret}}\\special{dvisvgm: img 9 9 ${secret}}`,
    `x\\newwrite\\w\\immediate\\openout\\w=beeson-figure.tex \\immediate\\write\\w{\\string\\errmessage{\\string\\pdffiledump offset 0 length 99{${secret}}}}\\immediate\\closeout\\w`,
  ];
  const told = [];
  const attacks = sources.flatMap((source) => [{ source, preamble: '' }, { source: 'x', preamble: source }]);
  const attack = async () => {
    for (let next = attacks.shift(); next; next = attacks.shift()) {
      const dir = folder(t, { ...GUEST, 'preamble.tex': next.preamble });
      for (const name of ['tikz/linked.tex', 'linked.tex']) symlinkSync(secret, join(dir, name));
      const text = JSON.stringify(await compileFigure({ dir, name: 'x', source: next.source, tools }));
      assert.ok(![OUTSIDE, Buffer.from(OUTSIDE).toString('hex').toUpperCase(), createHash('md5').update(`${OUTSIDE}\n`).digest('hex').toUpperCase(), 'READ[', 'D:20'].some((word) => text.includes(word)), `${JSON.stringify(next)}\n${text.slice(0, 500)}`);
      told.push(text);
    }
  };
  await Promise.all([1, 2, 3, 4].map(attack));
  assert.equal(told.filter((text) => text.includes('ALL TRIED')).length, 4);
});

test('the lock knows each other name of its commands in the installed LaTeX', { skip: WITHOUT_TEX }, async (t) => {
  const found = spawnSync(join(dirname(tools.latex), 'kpsewhich'), ['-engine=pdftex', 'latex.fmt'], { encoding: 'utf8' }).stdout.trim();
  const packed = readFileSync(found);
  const format = packed[0] === 0x1f ? gunzipSync(packed) : packed;
  const pool = format.indexOf('^^@^^A^^B^^C');
  const startsOf = (read) => {
    const starts = [];
    for (let at = pool - 4, next = Infinity; ; at -= 4) {
      const start = format[read](at);
      if (start > next) break;
      starts.unshift((next = start));
      if (start === 0) break;
    }
    return starts;
  };
  const [texLive, mikTeX] = [startsOf('readUInt32BE'), startsOf('readUInt32LE')];
  const starts = texLive.length > mikTeX.length ? texLive : mikTeX;
  const names = starts.slice(0, -1).map((start, i) => format.toString('latin1', pool + start, pool + starts[i + 1])).filter((name) => /^[!-~]+$/.test(name) && !/[%{}#^\\]/.test(name));
  assert.ok(names.length > 10_000 && names.includes('IfFileExists'), `${names.length} names`);
  const root = folder(t, {
    'aliases.tex': [
      '\\catcode`\\~=12 \\catcode`\\&=12 \\catcode`\\$=12 \\catcode`\\_=12',
      '\\def\\same#1#2{\\expandafter\\ifx\\csname #1\\expandafter\\endcsname\\csname #2\\endcsname\\immediate\\write16{ALIAS #1}\\fi}',
      ...['pdffiledump', 'pdfmdfivesum', 'pdffilesize', 'pdffilemoddate', 'pdfmatch', 'pdfprimitive', 'pdfoutput', 'openout'].map((name) => `\\expandafter\\let\\csname raw ${name}\\endcsname\\${name}`),
      LOCK_LINE.replace(/^.*?\\fi/, ''),
      '\\def\\all#1{\\ifcsname #1\\endcsname\\same{#1}{raw pdffiledump}\\same{#1}{raw pdfmdfivesum}\\same{#1}{raw pdffilesize}\\same{#1}{raw pdffilemoddate}\\same{#1}{raw pdfmatch}\\same{#1}{raw pdfprimitive}\\same{#1}{raw pdfoutput}\\same{#1}{raw openout}\\fi}',
      ...names.map((name) => `\\all{${name}}`),
      '\\immediate\\write16{ALL READ}\\csname @@end\\endcsname',
    ].join('\n'),
  });
  const { stdout } = spawnSync(tools.latex, ['-interaction=nonstopmode', 'aliases.tex'], { cwd: root, encoding: 'utf8', maxBuffer: 1e8 });
  assert.match(stdout, /ALL READ/);
  assert.deepEqual([...stdout.matchAll(/ALIAS (.*)/g)].map((match) => match[1]), []);
});

const fakeLatex = (t, script) => {
  const bin = folder(t, { latex: `#!/bin/sh\n${script}\n` });
  chmodSync(join(bin, 'latex'), 0o755);
  return { ...tools, latex: join(bin, 'latex') };
};
const NO_SHELL = process.platform === 'win32' ? 'the fake latex is a shell script' : false;

test('a figure with a blend mode that was compiled before is compiled again and displayed without the blend mode', { skip: NO_SHELL }, async (t) => {
  const warning = 'Package pgf Warning: Your graphic driver pgfsys-dvisvgm.def does not support blend mode. This warning is given only once on input line 2.';
  const write = (text, kind) => `for a do case "$a" in ${kind === 'log' ? '-output-directory=*' : '--output=*'}) echo '${text}' > "\${a#*=}${kind === 'log' ? '/beeson-figure.log' : ''}";; esac; done`;
  const fake = fakeLatex(t, write(warning, 'log'));
  fake.dvisvgm = join(folder(t, { dvisvgm: `#!/bin/sh\n${write('<svg width="20pt" height="10pt" viewBox="0 0 20 10"><path d="M0 0h20v10z"/></svg>', 'svg')}\n` }), 'dvisvgm');
  chmodSync(fake.dvisvgm, 0o755);
  const before = figureScript('x', { hash: 'before', width: 20, height: 10, scale: 1, parts: 0, inputs: [], dark: '<svg/>', light: '<svg/>' });
  const dir = folder(t, { 'tikz/x.tex': '\\begin{tikzpicture}\\fill[blend mode=multiply] (0,0) circle (1);\\end{tikzpicture}\n', 'tikz/x.js': before });
  const watcher = new FigureWatcher(dir, '<div class="tikz" data-figure="x" style="width: 200px; height: 100px"></div>', { tools: fake, stable: 0 });
  await watcher.idle();
  const { errors, outputs, uncompiled } = watcher.state();
  const { hash, light } = run(readFileSync(join(dir, 'tikz/x.js'), 'utf8')).x;
  assert.deepEqual({ errors, outputs, uncompiled }, { errors: {}, outputs: { x: hash }, uncompiled: 0 });
  assert.notEqual(hash, 'before');
  assert.match(light, /<path/);
});

test('a TeX that ignores the lock compiles nothing of a locked talk', { skip: WITHOUT_TEX || NO_SHELL }, async (t) => {
  alone(t);
  const fake = fakeLatex(t, `for a do shift; case "$a" in -translate-file=*) ;; *) set -- "$@" "$a";; esac; done\nexec '${tools.latex}' "$@"`);
  const out = await compileFigure({ dir: folder(t, GUEST), name: 'x', source: ORBIT, tools: fake });
  assert.deepEqual(out.errors, [{ file: 'tikz/x.tex', line: null, message: 'This TeX cannot be locked to the files of the talk' }]);
});

test('an error of a locked talk has each letter outside ASCII as it is written, with the lock of each system', { skip: WITHOUT_TEX }, async (t) => {
  alone(t);
  const said = 'α é ह 😀 À a/b\\c: $1';
  const source = `a\\relax\n\\errmessage{${said.replace(/[\\$]/g, '\\string$&')}}\n`;
  for (const system of ['linux', 'win32']) {
    const actual = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: system });
    const figures = await import(`../scripts/figures.mjs?${system}`).finally(() => Object.defineProperty(process, 'platform', actual));
    assert.deepEqual((await figures.compileFigure({ dir: folder(t, GUEST), name: 'x', source, tools })).errors, [{ file: 'tikz/x.tex', line: 2, message: said }], system);
    assert.match((await figures.compileFigure({ dir: folder(t, GUEST), name: 'x', source: 'x \\nocommandα', tools })).errors[0].message, /^Undefined control sequence/, system);
  }
});

test('a compile that is stopped at the limit of a locked talk names tikz/locked.txt', { skip: NO_SHELL }, async (t) => {
  alone(t);
  setEnv(t, { TYCHO_TALK_TEX_TIMEOUT_MS: '1000' });
  const { compileFigure } = await import('../scripts/figures.mjs?limit');
  const { latex: slow } = fakeLatex(t, 'exec sleep 600');
  const { latex: quick } = fakeLatex(t, `for a do case "$a" in -output-directory=*) head -c 40 /dev/zero > "\${a#*=}/beeson-figure.dvi";; esac; done`);
  const stopped = async (tools) => (await compileFigure({ dir: folder(t, GUEST), name: 'x', source: ORBIT, tools })).errors[0].message;
  const LIMIT = 'it did not end within 1 s, the limit while tikz/locked.txt is in the talk';
  assert.equal(await stopped({ latex: slow, dvisvgm: slow }), `latex does not run: ${LIMIT}`);
  assert.equal(await stopped({ latex: quick, dvisvgm: slow }), `dvisvgm failed: ${LIMIT}`);
});

test('LaTeX is given the options of MiKTeX for lines that are not cut, and for a locked talk also --strict', { skip: WITHOUT_TEX || NO_SHELL }, async (t) => {
  alone(t);
  const fake = fakeLatex(t, `case "$*" in *-max-print-line=10000*--strict*) echo '! strict';; *--strict*) echo '! cut';; *-max-print-line=10000*) echo '! usual';; *) echo '! cut';; esac; exit 1`);
  const messages = await Promise.all([GUEST, {}].map(async (files) => (await compileFigure({ dir: folder(t, files), name: 'x', source: ORBIT, tools: fake })).errors[0].message));
  assert.deepEqual(messages, ['strict', 'usual']);
});

test('a figure of a locked talk has only specials for colors, sizes, links, and plain SVG', { skip: WITHOUT_TEX || NO_SHELL }, async (t) => {
  alone(t);
  const { latex: dvisvgm } = fakeLatex(t, `for a do case "$a" in *.dvi) echo $(LC_ALL=C grep -a -o 'LINK\\|SHOWN' "$a" | sort | uniq -c) >&2;; esac; done; exit 1`);
  const compiled = async (texts) => {
    const source = `\\font\\x=cmr10 at 7.3pt \\x steps: ps: \\char239 a! ${texts.map((text) => `\\kern1.234pt\\vrule height 1pt\\special{${text}}`).join('')}`;
    return (await compileFigure({ dir: folder(t, GUEST), name: 'x', source, tools: { ...tools, dvisvgm } })).errors[0].message;
  };
  const shown = ['dvisvgm:raw <!-- SHOWN -->', 'color push SHOWN', 'papersize=9pt,9pt SHOWN', 'html:SHOWN'];
  assert.equal(await compiled([...shown, '! LINK', 'header=LINK', 'ps:SDict begin LINK end', `! ${'x'.repeat(300)}LINK`]), 'dvisvgm failed: 4 SHOWN');
  const refused = ['ps: x', 'ps:: x', 'PST: x', '" x', 'PSfile=x', 'ps:SDictx', 'pdffile=x', 'pdf:mapfile x', '  ps: x', `ps: ${'x'.repeat(300)}`, 'dvisvgm:img 9 9 x', 'dvisvgm: img 9 9 x', 'x'];
  const next = async () => {
    for (let text = refused.shift(); text; text = refused.shift()) assert.equal(await compiled([...shown, text, ...shown]), `\\special{${text.trim().slice(0, 80)}} is not allowed while tikz/locked.txt is in the talk`);
  };
  await Promise.all([next(), next(), next(), next()]);
});

test('a missing font of a locked talk starts no program', { skip: WITHOUT_TEX || NO_SHELL }, async (t) => {
  alone(t);
  const log = join(folder(t, { 'started.txt': '' }), 'started.txt');
  const program = `#!/bin/sh\necho "$0 $@" >> '${log}'\nexit 1\n`;
  const bin = folder(t, { mktextfm: program, mktexmf: program });
  for (const name of ['mktextfm', 'mktexmf']) chmodSync(join(bin, name), 0o755);
  const metric = spawnSync(join(dirname(tools.latex), 'kpsewhich'), ['cmr10.tfm'], { encoding: 'utf8' }).stdout.trim();
  setEnv(t, { PATH: `${bin}:${process.env.PATH}`, TEXMFHOME: folder(t, { 'fonts/tfm/own/ownfont.tfm': readFileSync(metric) }) });
  const compiled = (source) => compileFigure({ dir: folder(t, GUEST), name: 'x', source, tools });
  assert.match(JSON.stringify((await compiled('\\font\\x=beeson-figure-source.tex.tfm \\x x')).errors), /not loadable/);
  assert.ok((await compiled('\\font\\x=ownfont \\x x')).figure);
  assert.equal(readFileSync(log, 'utf8'), '');
});

test('a compile during which a guest locks the talk is stopped, and is done again with the lock', { skip: WITHOUT_TEX || NO_SHELL }, async (t) => {
  alone(t);
  const dir = folder(t, { 'tikz/x.tex': ORBIT });
  const fake = fakeLatex(t, `case "$*" in *-translate-file=*) echo '! locked'; exit 1;; esac; touch '${join(dir, 'tikz', 'locked.txt')}'; exec sleep 600`);
  assert.equal((await compileFigure({ dir, name: 'x', tools: fake })).errors[0].message, 'locked');
});

test('a figure or a log that a guest made long is read in three seconds, and a figure without a size is an error', { skip: WITHOUT_TEX || NO_SHELL }, async (t) => {
  alone(t);
  const started = Date.now();
  finishSvg(`<svg width='1pt' height='1pt'>${'<!--'.repeat(8e4)}</svg>`, 'x-');
  finishSvg(`${'<?xml'.repeat(8e4)}<svg width='1pt' height='1pt'></svg>`, 'x-');
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
  assert.equal(cutPreamble(`\\documentclass${' '.repeat(2e5)}`), `\\documentclass${' '.repeat(2e5)}\n`);
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
  const long = folder(t, { 'long.log': `${`a.tex:1: ${"File `a".repeat(1400)}\n`.repeat(1000)}` });
  const latex = fakeLatex(t, `for a do case "$a" in -output-directory=*) cp '${join(long, 'long.log')}' "\${a#*=}/beeson-figure.log";; esac; done; exit 1`);
  const before = Date.now();
  const { errors } = await compileFigure({ dir: folder(t, GUEST), name: 'x', source: ORBIT, tools: latex });
  assert.equal(errors.length, 20);
  assert.ok(Date.now() - before < 3000, `${Date.now() - before} ms`);
  const forged = fakeLatex(t, `for a do case "$a" in -output-directory=*) yes "beeson-figure.tex:2: File \\\`none' not found" | head -20 > "\${a#*=}/beeson-figure.log";; esac; done; exit 1`);
  const comments = Date.now();
  assert.equal((await compileFigure({ dir: folder(t, GUEST), name: 'x', source: `${'a%'.repeat(4e4)}\rnone`, tools: forged })).errors.length, 20);
  assert.ok(Date.now() - comments < 3000, `${Date.now() - comments} ms`);
  const { latex: urls } = fakeLatex(t, `for a do case "$a" in --output=*) (echo "<svg width='1pt' height='1pt'>"; yes 'url(#a)' | head -400000; echo '</svg>') > "\${a#*=}";; esac; done`);
  assert.match((await compileFigure({ dir: folder(t, GUEST), name: 'x'.repeat(2000), source: ORBIT, tools: { ...tools, dvisvgm: urls } })).errors[0].message, /x\.js would be larger than 16 MB/);
  const { latex: large } = fakeLatex(t, `for a do case "$a" in -output-directory=*) head -c 17000000 /dev/zero > "\${a#*=}/beeson-figure.dvi";; esac; done`);
  assert.match((await compileFigure({ dir: folder(t, GUEST), name: 'x', source: ORBIT, tools: { ...tools, latex: large } })).errors[0].message, /beeson-figure\.dvi would be larger than 16 MB/);
  const { latex: dvisvgm } = fakeLatex(t, `for a do case "$a" in --output=*) echo "<svg width='nanpt' height='1pt'>" > "\${a#*=}";; esac; done`);
  const sizeless = await compileFigure({ dir: folder(t, GUEST), name: 'x', source: ORBIT, tools: { ...tools, dvisvgm } });
  assert.equal(sizeless.errors[0].message, 'dvisvgm wrote a figure without a size');
});

test('npm run tex reads no macros of a locked talk from a file outside of it', async (t) => {
  const root = folder(t, { 'thesis.tex': `\\newcommand{\\hidden}{${OUTSIDE}}\n`, 'talk/index.html': '<p>$\\hidden$</p>', 'talk/preamble.tex': '\\input{../thesis.tex}\n' });
  const deck = join(root, 'talk', 'index.html');
  assert.ok(deckTex(deck).text.includes(OUTSIDE));
  mkdirSync(join(root, 'talk', 'tikz'));
  writeFileSync(join(root, 'talk', 'tikz', 'locked.txt'), '');
  assert.ok(!deckTex(deck).text.includes(OUTSIDE));
});

test('npm run tex prints no control characters, and stops before it writes tex.js without the preamble of a locked talk', { skip: WITHOUT_TEX || NO_SHELL }, async (t) => {
  const latex = fakeLatex(t, "printf '! a\\033[2Jb\\n'; exit 1").latex;
  writeFileSync(join(dirname(latex), 'dvisvgm'), '');
  const root = folder(t, { 'macros.tex': '', 'talk/index.html': '<div class="tikz" data-figure="x"></div>', 'talk/tikz/x.tex': ORBIT, 'talk/theme/beeson.css': '' });
  const tex = () => spawnSync(process.execPath, [resolve('scripts/tex.mjs'), join(root, 'talk/index.html')], { encoding: 'utf8', env: { ...process.env, TYCHO_TALK_TEXBIN: dirname(latex) } });
  const { stdout } = tex();
  assert.match(stdout, /tikz\/x\.tex: a \[2Jb\n/);
  rmSync(join(root, 'talk/tex.js'));
  writeFileSync(join(root, 'talk/tikz/locked.txt'), '');
  symlinkSync(join(root, 'macros.tex'), join(root, 'talk/preamble.tex'));
  const refused = tex();
  assert.equal(refused.stderr, `${LINKED}\n`);
  assert.equal(refused.status, 1);
  assert.ok(!existsSync(join(root, 'talk/tex.js')));
});
