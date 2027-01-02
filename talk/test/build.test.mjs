import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync,  } from 'node:fs';
import { resolve } from 'node:path';

test('the theme bundle carries none of the editor, which is all in theme/editor.js', () => {
  const theme = readFileSync(resolve('theme/beeson.js'), 'utf8');
  const editor = readFileSync(resolve('theme/editor.js'), 'utf8');
  for (const mark of ['BeesonEditor', 'beeson-edit', 'showOpenFilePicker']) assert.ok(!theme.includes(mark), `${mark} is in theme/beeson.js`);
  assert.ok(editor.includes('BeesonEditor'));
});

const BUNDLES = /^theme\/(?:beeson|live-show|editor|editor-tex|editor-pdf|editor-session|session|session-history|session-files)\.js$|^theme\/edit\.mjs$/;

test('each bundle that npm run build writes opens with its legal banner', () => {
  const bundles = readdirSync('theme')
    .map((f) => `theme/${f}`)
    .filter((f) => BUNDLES.test(f));
  assert.equal(bundles.length, 10);
  for (const file of bundles) assert.match(readFileSync(file, 'utf8'), /^\/\*! \S+ \d+\.\d+\.\d+\S*, .+ AGPL-3\.0 license, https:\/\/github\.com\/beeson-group\/tycho\/tree\/main\/talk\. /, file);
});
