import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { BAN, CIRCLE_ARROW_UP, EDITOR_GLYPHS, GLOBE, GLYPHS, PEOPLE, REPOSITORY } from '../../web/src/runtime/icons.ts';
import { hasIcon } from '../src/editor/ui/icons.ts';

const SHARED = resolve('../web/src/runtime/icons.ts');
const filesOf = (folder) =>
  readdirSync(folder, { recursive: true })
    .filter((path) => /\.(ts|tsx|js|mjs|py|html)$/.test(path) && !/node_modules|vendor|dist/.test(path))
    .map((path) => join(folder, path))
    .filter((path) => path !== SHARED);

test('there is one copy of each icon of the editor and of the runtime', () => {
  const sets = [GLYPHS, EDITOR_GLYPHS, { people: PEOPLE, circleArrowUp: CIRCLE_ARROW_UP, globe: GLOBE, ban: BAN, repository: REPOSITORY }];
  const paths = sets.flatMap((set) => Object.entries(set).flatMap(([name, { d, filled = [] }]) => [...d, ...filled].map((path) => [name, path])));
  const own = Object.entries(EDITOR_GLYPHS).map(([name, glyph]) => [JSON.stringify(glyph), name]);
  assert.equal(new Set([...own, ...Object.entries(GLYPHS).map(([name, glyph]) => [JSON.stringify(glyph), name])].map(([glyph]) => glyph)).size, own.length + Object.keys(GLYPHS).length);
  const files = ['src', 'app/web/src', '../web/src', '../observer'].flatMap((folder) => filesOf(resolve(folder)));
  assert.ok(files.length > 100);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const [name, path] of paths) if (path.length > 12) assert.ok(!text.includes(path), `${file} has a copy of the icon ${name}`);
  }
});

test('the editor has no icon on a grid of its own', () => {
  for (const file of ['ui/icons.ts', 'shell/toolbar.ts', 'find.ts', 'inspector/controls.ts', 'inspector/arrange.ts', 'inspector/text.ts', 'navigator/objects.ts', 'ui/dialog.ts'])
    assert.doesNotMatch(readFileSync(resolve('src/editor', file), 'utf8'), /0 0 (16 16|20 20)/, file);
});

test('each icon that the editor asks for by name is in the set', () => {
  const named = /\bicon\('([^'$]+)'|\bicon: '([^'$]+)'|\btool\([\d.]+, '([^'$]+)'/g;
  const asked = filesOf(resolve('src')).flatMap((file) => [...readFileSync(file, 'utf8').matchAll(named)].map((found) => [found[1] ?? found[2] ?? found[3], file]));
  assert.ok(asked.length > 100);
  for (const [name, file] of asked) assert.ok(hasIcon(name), `${file} asks for the icon ${name}, which is not in the set`);
  assert.equal(hasIcon('shape:rectangle') && !hasIcon('shape:none') && !hasIcon('none'), true);
});
