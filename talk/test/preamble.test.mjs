import assert from 'node:assert/strict';
import { test } from 'node:test';
import { USUAL, kindsOf, readPreamble } from '../src/preamble.ts';
import { folderTex } from '../src/texfile.ts';

const read = (lines, options) => readPreamble(lines.join('\n'), options);
const reasons = (preamble) => preamble.skipped.map((s) => `${s.line}: ${s.text} | ${s.reason}`);

test('a macro is read from \\newcommand, \\renewcommand, and \\providecommand, with its arguments and its default', () => {
  const p = read([
    '% the macros of a talk',
    '\\newcommand{\\vb}[1]{\\boldsymbol{#1}}',
    '\\newcommand\\dd{\\mathop{}\\!\\mathrm{d}}',
    '\\newcommand*{\\R}{\\mathbb{R}} % a comment after a definition',
    '\\newcommand{\\norm}[2][2]{\\lVert #2 \\rVert_{#1}}',
    '\\renewcommand{\\vec}[1]{\\mathbf{#1}}',
    '\\providecommand{\\R}{\\mathbf{R}}',
    '\\providecommand{\\Z}{\\mathbb{Z}}',
    '\\newcommand{\\half}\\frac12',
  ]);
  assert.deepEqual(p.macros, {
    vb: ['\\boldsymbol{#1}', 1],
    dd: '\\mathop{}\\!\\mathrm{d}',
    R: '\\mathbb{R}',
    norm: ['\\lVert #2 \\rVert_{#1}', 2, '2'],
    vec: ['\\mathbf{#1}', 1],
    Z: '\\mathbb{Z}',
    half: '\\frac',
  });
  assert.deepEqual(reasons(p), ['9: 12 | not a definition']);
});

test('a definition over several lines is read without its comments and its line breaks', () => {
  const p = read([
    '\\newcommand{\\jac}[2]{%',
    '  \\frac{\\partial #1}{\\partial #2}% the Jacobian',
    '}',
    '\\newcommand{\\pct}{50\\%}',
  ]);
  assert.deepEqual(p.macros, { jac: ['\\frac{\\partial #1}{\\partial #2}', 2], pct: '50\\%' });
  assert.deepEqual(p.skipped, []);
});

test('\\def is read with undelimited parameters, and \\let copies a macro or names a command of TeX', () => {
  const p = read([
    '\\def\\eps{\\varepsilon}',
    '\\def\\pair#1#2{\\langle #1, #2 \\rangle}',
    '\\def\\until#1.{#1}',
    '\\newcommand{\\vb}[1]{\\boldsymbol{#1}}',
    '\\let\\bx\\vb',
    '\\let\\epsilon=\\varepsilon',
    '\\let\\oldphi\\phi',
    '\\renewcommand{\\phi}{\\varphi}',
    '\\let\\bgroup={',
  ]);
  assert.deepEqual(p.macros, {
    eps: '\\varepsilon',
    pair: ['\\langle #1, #2 \\rangle', 2],
    vb: ['\\boldsymbol{#1}', 1],
    bx: ['\\boldsymbol{#1}', 1],
    epsilon: '\\varepsilon',
    phi: '\\varphi',
  });
  assert.deepEqual(reasons(p), [
    '3: \\def\\until#1.{#1} | a \\def with delimited parameters is not read',
    '7: \\let\\oldphi\\phi | \\phi is defined again later in the preamble, and its first meaning cannot be kept',
    '9: \\let\\bgroup={ | a \\let of a character is not read',
  ]);
});

test('an operator and an environment are read', () => {
  const p = read([
    '\\DeclareMathOperator{\\sgn}{sgn}',
    '\\DeclareMathOperator*{\\argmin}{arg\\,min}',
    '\\newenvironment{mat}{\\begin{pmatrix}}{\\end{pmatrix}}',
    '\\newenvironment{cas}[1][l]{\\left\\{\\begin{array}{#1}}{\\end{array}\\right.}',
    '\\renewenvironment{mat}{\\begin{bmatrix}}{\\end{bmatrix}}',
  ]);
  assert.deepEqual(p.macros, { sgn: '\\operatorname{sgn}', argmin: '\\operatorname*{arg\\,min}' });
  assert.deepEqual(p.environments, {
    mat: ['\\begin{bmatrix}', '\\end{bmatrix}'],
    cas: ['\\left\\{\\begin{array}{#1}', '\\end{array}\\right.', 1, 'l'],
  });
  assert.deepEqual(p.skipped, []);
});

test('a package is mapped to the extension of MathJax that covers it, and one without an extension is skipped', () => {
  const p = read([
    '\\usepackage{amsmath, amssymb}',
    '\\usepackage[dvipsnames]{xcolor}',
    '\\usepackage{physics,mathtools}',
    '\\RequirePackage{bm, xspace}',
    '\\usepackage{amsthm}',
    '\\usepackage{tikz}',
    '\\usepackage{siunitx}',
    '\\usepackage{bbm}',
    '\\usepackage{physics}',
  ]);
  assert.deepEqual(p.packages, ['color', 'physics', 'mathtools']);
  assert.deepEqual(reasons(p), [
    '6: \\usepackage{tikz} | MathJax does not have an extension for the package tikz',
    '7: \\usepackage{siunitx} | MathJax does not have an extension for the package siunitx',
    '8: \\usepackage{bbm} | the font of the package bbm is not vendored',
  ]);
});

test('the kinds of theorem are read from \\newtheorem, with the style, the shared counter, and the star, and a counter that is not read is listed', () => {
  const p = read([
    '\\newtheorem{theorem}{Theorem}',
    '\\newtheorem{lemma}[theorem]{Lemma}',
    '\\theoremstyle{definition}',
    '\\newtheorem{definition}{Definition}[section]',
    '\\newtheorem{hypothesis}{Hypoth\\`ese}',
    '\\theoremstyle{remark}',
    '\\newtheorem*{remark}{Remark}',
    '\\theoremstyle{fancy}',
    '\\newtheorem{claim}[nothing]{Claim}',
    '\\newtheorem{corollary}[lemma]{Corollary}',
  ]);
  assert.deepEqual(p.theorems, {
    theorem: { title: 'Theorem', style: 'plain', counter: 'theorem' },
    lemma: { title: 'Lemma', style: 'plain', counter: 'theorem' },
    definition: { title: 'Definition', style: 'definition', counter: 'definition' },
    hypothesis: { title: 'Hypothèse', style: 'definition', counter: 'hypothesis' },
    remark: { title: 'Remark', style: 'remark', counter: null },
    claim: { title: 'Claim', style: 'plain', counter: 'claim' },
    corollary: { title: 'Corollary', style: 'plain', counter: 'theorem' },
  });
  assert.deepEqual(reasons(p), [
    '4: \\newtheorem{definition}{Definition}[section] | a number within section is not read, hence definition is numbered through the deck',
    '8: \\theoremstyle{fancy} | the style fancy is not plain, definition, or remark, hence plain is used',
    '9: \\newtheorem{claim}[nothing]{Claim} | the counter nothing is not the counter of a kind, hence claim is numbered by itself',
  ]);
});

test('the eight usual kinds exist without a line of the preamble, unnumbered, and a line of the preamble replaces one', () => {
  assert.deepEqual(Object.keys(USUAL), ['theorem', 'lemma', 'proposition', 'corollary', 'definition', 'example', 'remark', 'proof']);
  assert.ok(Object.values(USUAL).every((kind) => kind.counter === null));
  assert.deepEqual([USUAL.theorem.style, USUAL.definition.style, USUAL.example.style, USUAL.remark.style, USUAL.proof.style], ['plain', 'definition', 'definition', 'remark', 'remark']);
  const kinds = kindsOf({ theorem: { title: 'Theorem', style: 'plain', counter: 'theorem' }, axiom: { title: 'Axiom', style: 'plain', counter: null } });
  assert.deepEqual(kinds.theorem, { title: 'Theorem', style: 'plain', counter: 'theorem' });
  assert.deepEqual(kinds.proof, { title: 'Proof', style: 'remark', counter: null });
  assert.deepEqual(Object.keys(kinds), [...Object.keys(USUAL), 'axiom']);
});

test('a file named in \\input, \\usepackage, or \\documentclass is read when it is next to the preamble', () => {
  const files = {
    'more.tex': '\\newcommand{\\A}{a}\n\\input{deep/again}',
    'deep/again.tex': '\\newcommand{\\B}{b}\n\\input{more}',
    'mymath.sty': '\\NeedsTeXFormat{LaTeX2e}\n\\ProvidesPackage{mymath}\n\\RequirePackage{amsmath}\n\\makeatletter\n\\newcommand{\\C}{c}\n\\makeatother\n\\endinput\n\\newcommand{\\never}{x}',
    'talk.cls': '\\newcommand{\\D}{d}',
  };
  const asked = [];
  const resolve = (name, kind) => {
    asked.push(`${kind} ${name}`);
    const file = { input: [name, `${name}.tex`], package: [`${name}.sty`], class: [`${name}.cls`] }[kind].find((f) => f in files);
    return file ? { file, text: files[file] } : null;
  };
  const p = read(['\\documentclass[12pt]{talk}', '\\usepackage{mymath}', '\\input{more}', '\\input missing', '\\documentclass{article}'], { file: 'preamble.tex', resolve });
  assert.deepEqual(p.macros, { D: 'd', C: 'c', A: 'a', B: 'b' });
  assert.deepEqual(asked, ['class talk', 'package mymath', 'package amsmath', 'input more', 'input deep/again', 'input more', 'input missing', 'class article']);
  assert.deepEqual(p.skipped, [
    { file: 'deep/again.tex', line: 2, text: '\\input{more}', reason: 'the file more.tex is read already' },
    { file: 'preamble.tex', line: 4, text: '\\input missing', reason: 'the file missing is not found' },
  ]);
});

test('every other line is skipped and listed, a statement of several lines once, and nothing is read after \\begin{document}', () => {
  const p = read([
    '\\usetikzlibrary{arrows.meta, calc}',
    '\\pgfplotsset{compat=1.18,',
    '  every axis/.append style={thick}}',
    '\\definecolor{accent}{HTML}{E77500}',
    '\\setlength\\parindent{0pt}',
    '\\DeclarePairedDelimiter{\\abs}{\\lvert}{\\rvert}',
    '\\newcommand{\\broken}[1]{#1',
    '\\begin{document}',
    '\\newcommand{\\late}{x}',
  ]);
  assert.deepEqual(p.macros, {});
  assert.deepEqual(reasons(p), [
    '1: \\usetikzlibrary{arrows.meta, calc} | not a definition',
    '2: \\pgfplotsset{compat=1.18, every axis/.append style={thick}} | not a definition',
    '4: \\definecolor{accent}{HTML}{E77500} | not a definition',
    '5: \\setlength\\parindent{0pt} | not a definition',
    '6: \\DeclarePairedDelimiter{\\abs}{\\lvert}{\\rvert} | not a definition',
    '7: \\newcommand{\\broken}[1]{#1 | a brace is not closed',
  ]);
});

test('a preamble with the line ends of Windows reads as one with the line ends of Unix', () => {
  const lines = ['\\newcommand{\\jac}[2]{%', '  \\frac{\\partial #1}{\\partial #2}%', '}', '\\usepackage{tikz}'];
  assert.deepEqual(readPreamble(lines.join('\r\n')), readPreamble(lines.join('\n')));
});

test('a file is read once under all the spellings of its name, and the inputs stop after a bound', () => {
  const normal = (name) => name.split('/').filter((part) => part && part !== '.').join('/');
  const spellings = Array.from({ length: 300 }, (_, i) => `\\input{${'./'.repeat(i + 1)}preamble.tex}`);
  const files = { 'preamble.tex': ['\\newcommand{\\A}{a}', ...spellings].join('\n') };
  const self = folderTex((name) => files[normal(name)] ?? null, '');
  assert.deepEqual(self.preamble.macros, { A: 'a' });
  assert.equal(self.preamble.skipped.length, 300);
  assert.equal(new Set(self.preamble.skipped.map((s) => s.reason)).size, 1);
  assert.equal(self.preamble.skipped[0].reason, 'the file preamble.tex is read already');
  const chain = (name) => {
    const n = name === 'preamble.tex' ? 0 : Number(/^f(\d+)\.tex$/.exec(name)?.[1]);
    return Number.isInteger(n) ? `\\newcommand{\\m${n}}{x}\n\\input{f${n + 1}}` : null;
  };
  const deep = folderTex(chain, '');
  assert.ok(Object.keys(deep.preamble.macros).length <= 100);
  assert.match(deep.preamble.skipped.at(-1).reason, /100 files/);
});

test('a preamble of unclosed braces or brackets, of many spaces, or of many copies of a command is read in linear time', () => {
  const name = (i) => `x${[...i.toString(26)].map((c) => String.fromCharCode(97 + parseInt(c, 26))).join('')}`;
  const sources = [(n) => '{\n'.repeat(2 * n), (n) => '\\newcommand{\n'.repeat(2 * n), (n) => '\\x{\n}a{\n'.repeat(n), (n) => '\\newcommand\\x[}\n'.repeat(n), (n) => `${'\\def\\x\n'.repeat(n)}{}`, (n) => `\\documentclass${' '.repeat(4 * n)}x`, (n) => `${'\\usepackage[\n'.repeat(n)}]${' '.repeat(12 * n)}x`, (n) => `x\n${Array.from({ length: n }, (_, i) => `\\let\\${name(i)}\\b\n`).join('')}${'\\def\\c{}\n'.repeat(n)}`];
  const cost = (source) => {
    const before = process.cpuUsage();
    let reads = 0;
    let used = 0;
    while (used < 200) {
      assert.ok(readPreamble(source).skipped.length > 0);
      reads++;
      used = process.cpuUsage(before).user / 1000;
    }
    return used / reads;
  };
  for (const source of sources) {
    const [small, large] = [cost(source(2_000)), cost(source(16_000))];
    assert.ok(large < 32 * small, `8 times the lines take ${large.toFixed(2)} ms of the processor in place of ${small.toFixed(2)} ms`);
  }
});

test('a preamble in which many definitions are not complete is read up to a bound, with a message for the rest', () => {
  const nested = (n) => `\\newcommand{\\A}{a}\n${'\\let{\n'.repeat(n)}${'}'.repeat(n)}${'{'.repeat(n + 1)}\n\\newcommand{\\B}{b}`;
  assert.deepEqual(readPreamble(nested(200)).macros, { A: 'a', B: 'b' });
  const start = performance.now();
  const { macros, skipped } = readPreamble(nested(120_000));
  assert.ok(performance.now() - start < 5000, `the preamble was read in ${((performance.now() - start) / 1000).toFixed(1)} s`);
  assert.deepEqual(macros, { A: 'a' });
  assert.equal(skipped.at(-1).reason, 'the rest of the file is not read, since the braces of too many definitions above are not closed in place');
  const long = readPreamble(`\\newenvironment{${'x'.repeat(5000)}}[y]{}{}`).skipped[0].reason;
  assert.match(long, /^the number of arguments of the environment x+$/);
  assert.equal(long.length, 500);
});

test('the files of a preamble are read up to 1 MB together, and a file above it is listed with the reason', () => {
  const reason = 'the files of the preamble are larger than 1 MB together, the most that is read';
  const large = '%'.repeat(1024 * 1024);
  assert.deepEqual(readPreamble(`\\newcommand{\\A}{a}\n${large}`), { macros: {}, environments: {}, packages: [], theorems: {}, skipped: [{ file: 'preamble.tex', line: 1, text: '\\newcommand{\\A}{a}', reason }] });
  const files = { 'preamble.tex': '\\input{large}\n\\input{small}', 'large.tex': large, 'small.tex': '\\newcommand{\\B}{b}' };
  const { preamble } = folderTex((name) => files[name] ?? null, '');
  assert.deepEqual(preamble.macros, { B: 'b' });
  assert.deepEqual(preamble.skipped, [{ file: 'preamble.tex', line: 1, text: '\\input{large}', reason }]);
});

test('a file that is input many times is loaded once', () => {
  let loads = 0;
  const files = { 'preamble.tex': '\\input{defs}\n'.repeat(500), 'defs.tex': '\\newcommand{\\A}{a}' };
  const { preamble } = folderTex((name) => {
    if (name === 'defs.tex') loads++;
    return files[name] ?? null;
  }, '');
  assert.deepEqual(preamble.macros, { A: 'a' });
  assert.equal(preamble.skipped.length, 499);
  assert.equal(loads, 1);
});
