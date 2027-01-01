import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function copy(t) {
  const folder = mkdtempSync(join(tmpdir(), 'slides build-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const root = join(folder, 'talk');
  for (const path of ['web/tsconfig.json', 'web/src/runtime/icons.ts', 'web/src/runtime/theme-toggle.ts']) cpSync(resolve('..', path), join(folder, path));
  for (const path of ['build.mjs', 'package.json', 'tsconfig.json', 'src', 'scripts/figures.mjs']) {
    cpSync(resolve(path), join(root, path), { recursive: true });
  }
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction');
  return root;
}

test('the theme is built in a folder with a space in its name', (t) => {
  const root = copy(t);
  execFileSync(process.execPath, [join(root, 'build.mjs')], { stdio: 'pipe', cwd: root });

  for (const file of ['theme/beeson.js', 'theme/live-show.js', 'theme/editor.js', 'theme/editor-places.js', 'theme/editor-tex.js', 'theme/editor-pdf.js', 'theme/editor-session.js', 'theme/edit.mjs', 'theme/session.js', 'theme/session-history.js', 'theme/session-files.js', 'theme/tex-worker.mjs']) {
    assert.ok(readFileSync(join(root, file), 'utf8') === readFileSync(resolve(file), 'utf8'), `${file} is not built from the current source, run npm run build`);
  }
});

test('the client of a session imports a module of the editor only as a type', (t) => {
  const root = copy(t);
  const client = join(root, 'src/session/client/dom.ts');
  appendFileSync(client, "\nimport type { App } from '../../editor/app.ts';\nexport type Seen = App;\n");
  execFileSync(process.execPath, [join(root, 'build.mjs')], { stdio: 'pipe', cwd: root });
  appendFileSync(client, "\nimport { make as editorMake } from '../../editor/ui/dom.ts';\nexport const seen = editorMake;\n");
  let message = '';
  try {
    execFileSync(process.execPath, [join(root, 'build.mjs')], { stdio: 'pipe', cwd: root });
  } catch (e) {
    message = String(e.stderr);
  }
  assert.match(message, /src\/editor\/ui\/dom\.ts, imported by src\/session\/client\/dom\.ts/);
});

test('the client of a session shares a module with the editor only under src/session/, or merge.ts and tokens.ts', (t) => {
  const root = copy(t);
  const client = join(root, 'src/session/client/dom.ts');
  const before = readFileSync(client, 'utf8');
  const refusal = (lines) => {
    writeFileSync(client, before + lines);
    try {
      execFileSync(process.execPath, [join(root, 'build.mjs')], { stdio: 'pipe', cwd: root });
      return '';
    } catch (e) {
      return String(e.stderr);
    }
  };
  assert.match(refusal("\nimport { mountShapes } from '../../shapes.ts';\nexport const seen = mountShapes;\n"), /src\/shapes\.ts, imported by src\/session\/client\/dom\.ts/);
  if (existsSync(join(root, 'SRC'))) {
    assert.match(refusal("\nimport { make as editorMake } from '../../Editor/ui/dom.ts';\nexport const seen = editorMake;\n"), /src\/Editor\/ui\/dom\.ts, imported by src\/session\/client\/dom\.ts/);
  }
});

test('the session code of the editor shares no module with theme/editor.js', (t) => {
  const root = copy(t);
  const tree = join(root, 'src/editor/session/tree.ts');
  const before = readFileSync(tree, 'utf8');
  const refusal = (lines) => {
    writeFileSync(tree, before + lines);
    try {
      execFileSync(process.execPath, [join(root, 'build.mjs')], { stdio: 'pipe', cwd: root });
      return '';
    } catch (e) {
      return String(e.stderr);
    }
  };
  assert.match(refusal("\nimport { make as editorMake } from '../ui/dom.ts';\nexport const seen = editorMake;\n"), /src\/editor\/ui\/dom\.ts, imported by src\/editor\/session\/tree\.ts/);
  assert.match(refusal("\nimport { markOf as editorMark } from './caret.ts';\nexport const seen = editorMark;\n"), /src\/editor\/session\/caret\.ts, imported by src\/editor\/session\/tree\.ts/);
});

test('History shares with theme/session.js only modules without state of their own', (t) => {
  const root = copy(t);
  const compare = join(root, 'src/session/client/history-compare.ts');
  appendFileSync(compare, "\nimport { toast as seenToast } from './toast.ts';\nexport const seen = seenToast;\n");
  let message = '';
  try {
    execFileSync(process.execPath, [join(root, 'build.mjs')], { stdio: 'pipe', cwd: root });
  } catch (e) {
    message = String(e.stderr);
  }
  assert.match(message, /src\/session\/client\/toast\.ts, imported by src\/session\/client\/history-compare\.ts/);
});

test('the theme bundle carries none of the editor, which is all in theme/editor.js', () => {
  const theme = readFileSync(resolve('theme/beeson.js'), 'utf8');
  const editor = readFileSync(resolve('theme/editor.js'), 'utf8');
  for (const mark of ['BeesonEditor', 'beeson-edit', 'showOpenFilePicker']) assert.ok(!theme.includes(mark), `${mark} is in theme/beeson.js`);
  assert.ok(editor.includes('BeesonEditor'));
});

test('the notes plugin of reveal.js is not vendored when its check of the sender is not found exactly once', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-vendor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plugin = readFileSync(resolve('node_modules/reveal.js/dist/plugin/notes.js'), 'utf8');
  mkdirSync(join(root, 'node_modules'));
  for (const name of ['esbuild', 'highlight.js']) symlinkSync(resolve('node_modules', name), join(root, 'node_modules', name), 'junction');
  for (const script of ['vendor.mjs', 'vendor-engine.mjs']) cpSync(resolve('scripts', script), join(root, 'scripts', script));
  cpSync(resolve('node_modules/reveal.js'), join(root, 'node_modules/reveal.js'), { recursive: true });
  for (const changed of [plugin.replaceAll('event.origin', 'event.source.origin'), plugin + plugin]) {
    writeFileSync(join(root, 'node_modules/reveal.js/dist/plugin/notes.js'), changed);
    const run = spawnSync(process.execPath, [join(root, 'scripts/vendor.mjs')], { encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /the check of the sender is found (0|2) times in the notes plugin of reveal\.js/);
    assert.ok(!existsSync(join(root, 'theme/vendor/reveal/notes.js')));
  }
});

test('CodeMirror is in theme/vendor/codemirror/codemirror.js, which the editor loads on first use, and not in theme/editor.js', () => {
  const vendored = readFileSync(resolve('theme/vendor/codemirror/codemirror.js'), 'utf8');
  const editor = readFileSync(resolve('theme/editor.js'), 'utf8');
  assert.match(vendored, /^\/\*! CodeMirror 6\.\d+\.\d+, https:\/\/codemirror\.net, MIT license, bundled by scripts\/vendor\.mjs\. \*\//);
  assert.ok(existsSync(resolve('theme/vendor/codemirror/LICENSE')));
  for (const mark of ['Unrecognized extension value', 'Calls to EditorView.update are not allowed']) {
    assert.ok(vendored.includes(mark), `${mark} is not in the vendored CodeMirror`);
    assert.ok(!editor.includes(mark), `${mark} is in theme/editor.js`);
  }
  assert.ok(editor.includes('vendor/codemirror/codemirror.js'));
});

test('theme/editor.js is under 1280 kB', () => {
  const size = statSync(resolve('theme/editor.js')).size;
  assert.ok(size < 1280 * 1024, `theme/editor.js is ${Math.round(size / 1024)} kB`);
});

test('theme/live-show.js is under 12 kB', () => {
  const size = statSync(resolve('theme/live-show.js')).size;
  assert.ok(size < 12 * 1024, `theme/live-show.js is ${Math.round(size / 1024)} kB`);
});

test('theme/editor-session.js is under 38 kB', () => {
  const size = statSync(resolve('theme/editor-session.js')).size;
  assert.ok(size < 38 * 1024, `theme/editor-session.js is ${Math.round(size / 1024)} kB`);
});

test('theme/edit.mjs starts nothing when it is imported', () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', "const m = await import(process.argv[1]); console.log(typeof m.Authority, typeof m.Replica, typeof m.diff)", pathToFileURL(resolve('theme/edit.mjs')).href], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(out.trim(), 'function function function');
});

test('theme/session.js is under 276 kB', () => {
  const size = statSync(resolve('theme/session.js')).size;
  assert.ok(size < 276 * 1024, `theme/session.js is ${Math.round(size / 1024)} kB`);
});

test('theme/session-files.js is under 40 kB', () => {
  const size = statSync(resolve('theme/session-files.js')).size;
  assert.ok(size < 40 * 1024, `theme/session-files.js is ${Math.round(size / 1024)} kB`);
});

test('theme/session-history.js is under 64 kB', () => {
  const size = statSync(resolve('theme/session-history.js')).size;
  assert.ok(size < 64 * 1024, `theme/session-history.js is ${Math.round(size / 1024)} kB`);
});

const BUNDLES = /^theme\/(?:beeson|live-show|editor|editor-tex|editor-pdf|editor-session|session|session-history|session-files)\.js$|^theme\/edit\.mjs$/;

test('each bundle that npm run build writes opens with its legal banner', () => {
  const bundles = readdirSync('theme')
    .map((f) => `theme/${f}`)
    .filter((f) => BUNDLES.test(f));
  assert.equal(bundles.length, 10);
  for (const file of bundles) assert.match(readFileSync(file, 'utf8'), /^\/\*! \S+ \d+\.\d+\.\d+\S*, .+ AGPL-3\.0 license, https:\/\/github\.com\/beeson-group\/tycho\/tree\/main\/talk\. /, file);
});
