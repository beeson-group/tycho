import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTextElement } from '../src/editor/render.ts';

const srcEl = (tag, ...children) => ({ kind: 'element', tag, children });
const srcText = (decoded) => ({ kind: 'text', decoded });

test('a cell is a text element unless it contains a box that is not one, e.g. a plot, and none of its own text', () => {
  assert.equal(isTextElement(srcEl('td', srcText('doubly elliptic'))), true);
  assert.equal(isTextElement(srcEl('td', srcEl('span', srcText('1')))), true);
  assert.equal(isTextElement(srcEl('td', srcEl('div', srcText('\\[x\\]')))), true);
  assert.equal(isTextElement(srcEl('aside', srcEl('p', srcText('a note')), srcEl('p', srcText('another')))), true);
  assert.equal(isTextElement(srcEl('td', srcText('\n  '), srcEl('div', srcEl('div')), srcEl('span'))), false);
  assert.equal(isTextElement(srcEl('td', srcText('a plot '), srcEl('div'))), true);
});

