import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const ENGINE = 'theme/vendor/mp-tikz-wasm';
function linkEngine(root) {
  mkdirSync(join(root, 'theme/vendor'), { recursive: true });
  symlinkSync(resolve(ENGINE), join(root, ENGINE), 'junction');
}

test('the Latin Modern faces, which are committed, are kept when the vendor script is run, and the TyCHO runtime is copied from its npm package', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-vendor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  cpSync(resolve('scripts/vendor.mjs'), join(root, 'scripts/vendor.mjs'));
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction');
  linkEngine(root);
  const runtime = join(root, 'theme/vendor/tycho/tycho.js');
  mkdirSync(join(root, 'theme/vendor/tycho'), { recursive: true });
  writeFileSync(runtime, '');
  const face = join(root, 'theme/vendor/latin-modern/latin-modern-roman-400-normal.woff2');
  mkdirSync(join(root, 'theme/vendor/latin-modern'), { recursive: true });
  writeFileSync(face, '');

  execFileSync(process.execPath, [join(root, 'scripts/vendor.mjs')]);

  assert.deepEqual(readFileSync(runtime), readFileSync(resolve('node_modules/@beeson-group/tycho/dist/tycho.js')));
  assert.ok(existsSync(join(root, 'theme/vendor/tycho/NOTICE')));
  assert.ok(existsSync(face));
  assert.ok(existsSync(join(root, 'theme/vendor/reveal/reveal.js')));
});

test('three.js is bundled into a classic script that defines THREE, with its license', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-vendor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  cpSync(resolve('scripts/vendor.mjs'), join(root, 'scripts/vendor.mjs'));
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction');
  linkEngine(root);

  execFileSync(process.execPath, [join(root, 'scripts/vendor.mjs')]);

  const context = {};
  runInNewContext(readFileSync(join(root, 'theme/vendor/three/three.js'), 'utf8'), context);
  assert.equal(typeof context.THREE.WebGLRenderer, 'function');
  assert.match(readFileSync(join(root, 'theme/vendor/three/LICENSE'), 'utf8'), /MIT License/);
});

test('the TyCHO runtime bundles the three.js of theme/vendor/three/, so that a surface is displayed alike with either', () => {
  const version = (file, pattern) => readFileSync(file, 'utf8').slice(0, 1000).match(pattern)?.[1];
  const bundled = version('theme/vendor/tycho/tycho.js', /\* three (\d+\.\d+\.\d+),/);
  assert.ok(bundled);
  assert.equal(bundled, version('theme/vendor/three/three.js', /three\.js (\d+\.\d+\.\d+),/));
});

test('the math font named in theme/mathjax-config.js is vendored with its license', (t) => {
  const font = readFileSync('theme/mathjax-config.js', 'utf8').match(/font: '([\w-]+)'/)[1];
  const root = mkdtempSync(join(tmpdir(), 'slides-vendor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  cpSync(resolve('scripts/vendor.mjs'), join(root, 'scripts/vendor.mjs'));
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction');
  linkEngine(root);

  execFileSync(process.execPath, [join(root, 'scripts/vendor.mjs')]);

  assert.ok(existsSync(join(root, `theme/vendor/mathjax/${font}-font/svg.js`)));
  assert.match(readFileSync(join(root, `theme/vendor/mathjax/${font}-font/LICENSE`), 'utf8'), /Apache License/);
});

test('every face in theme/beeson.css is a file in theme/vendor/', () => {
  const urls = [...readFileSync('theme/beeson.css', 'utf8').matchAll(/url\((vendor\/[^)]+)\)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 4);
  for (const url of urls) assert.ok(existsSync(join('theme', url)), url);
});
