import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compileFigure, findTools } from '../scripts/figures.mjs';
import { csvOf, fromHeader, readFigure, writeFigure } from '../src/editor/tex/from-data.ts';

const tools = findTools();
const WITHOUT_TEX = !tools.latex || !tools.dvisvgm ? 'latex and dvisvgm are not installed, as on the test runners of CI' : false;

const DECAY = `% From Data: the TikZ Figure pane of the editor reads and writes this source while it keeps this shape
\\begin{tikzpicture}
\\begin{axis}[
  clip mode=individual,
  xlabel={t},
  ylabel={},
]
\\addplot+[part=x, data1, mark=none] table[x index=0, y index=1, col sep=comma, header=false, skip first n=1] {data/decay.csv} node[pos=1, anchor=west] {x};
\\addplot+[part=y-pos, data2, mark=none] table[x index=0, y index=2, col sep=comma, header=false, skip first n=1] {data/decay.csv} node[pos=1, anchor=west] {y pos};
\\end{axis}
\\end{tikzpicture}
`;

test('a source of From Data is read and written again as the same text, with every field of the TikZ Figure pane', () => {
  assert.deepEqual(readFigure(DECAY), fromHeader('data/decay.csv', ['t', 'x', 'y pos']));
  const figure = fromHeader('data/decay.csv', ['t', 'x', 'y']);
  const variants = [
    figure,
    { ...figure, labels: 'legend' },
    { ...figure, labels: 'none' },
    { ...figure, curves: [] },
    { ...figure, axes: { x: { label: '$t$ in s', min: '0', max: '10', log: false }, y: { label: 'amplitude, in {m}', min: '1e-3', max: '', log: true } } },
    { ...figure, curves: [{ ...figure.curves[0], kind: 'points', color: 'accent', label: '$x(t)$' }, { ...figure.curves[1], kind: 'both', color: 'muted', column: 0 }] },
  ];
  for (const variant of variants) {
    const text = writeFigure(variant);
    const read = readFigure(text);
    assert.ok(read, text);
    assert.equal(writeFigure(read), text);
    if (variant.curves.length) assert.deepEqual(read, variant.labels === 'none' ? { ...variant, curves: variant.curves.map((c) => ({ ...c, label: '' })) } : variant);
  }
  assert.equal(readFigure(writeFigure({ ...figure, axes: { ...figure.axes, x: { ...figure.axes.x, label: 'two\nlines' } } })).axes.x.label, 'two lines');
});

test('a CSV file is written from its first line that is not blank, and a { in this line that is not closed is refused', () => {
  assert.deepEqual(csvOf('a.csv', '﻿\n \r\nt,x\n0,1\n'), { text: 't,x\n0,1\n', columns: ['t', 'x'] });
  assert.deepEqual(csvOf('a.csv', 't,{x},}\n0,1,2\n').columns, ['t', '{x}', '}']);
  for (const text of ['t,{x,y\n0,1,2\n', 't,}{,y\n0,1,2\n']) assert.throws(() => csvOf('a.csv', text), { message: 'From Data cannot read a.csv, since TeX reads the { in its first line as the start of a group. Take it out of the names of the columns, or close it with a }' });
  assert.throws(() => csvOf('a.csv', '\n\n'), { message: 'a.csv is empty' });
});

test('a source of From Data compiles whatever the names in the header of its CSV file', { skip: WITHOUT_TEX, timeout: 300000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slides from-data-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'data'));
  const headers = ['t,%,y', 't,#,y', 't,\\x,y_1', 't,"a,b",y', ',a,b', 't,^~$&,}', '\n\nt,x,y'];
  for (const [i, header] of headers.entries()) {
    const { text, columns } = csvOf(`d${i}.csv`, `${header}\n0,1,2\n1,2,3\n`);
    writeFileSync(join(dir, 'data', `d${i}.csv`), text);
    const source = writeFigure(fromHeader(`data/d${i}.csv`, columns));
    const out = await compileFigure({ dir, name: `d${i}`, source, box: { width: 600, height: 400 } });
    assert.equal(out.errors, undefined, `${header}: ${JSON.stringify(out.errors)}\n${source}`);
    assert.equal(out.figure.parts.length, 2, header);
  }
});
