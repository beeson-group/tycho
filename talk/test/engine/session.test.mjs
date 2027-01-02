import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { launch } from '../../scripts/chrome.mjs';
import { ENGINE_FOLDER } from '../../src/layout.mjs';
import { C, clean, ONLINE, open, sessionUrl } from '../helpers/client.mjs';
import { BROWSERS, pageIn } from '../helpers/engines.mjs';
import { ask, DECK, local, ofEngine, PREVIEWS, SMALL, SOURCE } from '../helpers/figure-session.mjs';
import { managed } from '../helpers/managed.mjs';
import { until } from '../helpers/session.mjs';
import { ENGINE, withEngine, written } from '../helpers/tex.mjs';

let browser;
before(async () => {
  browser = await launch({ offline: false });
});
after(() => browser?.close());

const withoutTex = process.env.TYCHO_TALK_TEXBIN;
before(() => (process.env.TYCHO_TALK_TEXBIN = resolve('test/tex')));
after(() => (withoutTex === undefined ? delete process.env.TYCHO_TALK_TEXBIN : (process.env.TYCHO_TALK_TEXBIN = withoutTex)));

for (const [name, skip] of BROWSERS) {
  test(`in ${name}, a figure is compiled in the editor and written to the talk on a computer without LaTeX`, { timeout: 180_000, skip }, async (t) => {
    const { edit, output } = await local(t, { install: withEngine });
    const page = await pageIn(t, name);
    await page.goto(`${edit.url}theme/beeson.css`);
    await page.evaluate(`(localStorage.setItem('beeson-session-name', 'Ann'), true)`);
    await page.goto(sessionUrl(edit));
    await page.waitFor(ONLINE, 60_000);
    await until(() => existsSync(output), `cr3bp.js to be written in ${name}`, 120_000);
    await page.waitFor(`!${C}.figures.compiling && !!document.querySelector('.reveal .slides .tikz > svg')`, 60_000);
    const [figure, native] = [written(output), written('tikz/cr3bp.js')];
    for (const key of ['hash', 'width', 'height', 'scale', 'parts', 'inputs']) assert.deepEqual(figure[key], native[key], key);
    assert.deepEqual(await page.evaluate(`({ errors: ${C}.figures.errors, compiler: ${C}.figures.compiler })`), { errors: {}, compiler: 'found' });
  });
}

test('a figure with a blend mode that was compiled before is compiled again and displayed without the blend mode', { timeout: 120_000 }, async (t) => {
  const { talk, edit, output } = await local(t, { install: withEngine, compiled: true });
  const before = written(output).hash;
  writeFileSync(join(talk, 'tikz', 'cr3bp.tex'), '\\begin{tikzpicture}\\fill[blend mode=multiply] (0,0) circle (1);\\end{tikzpicture}\n');
  const page = await open(browser, sessionUrl(edit));
  t.after(() => page.close());
  await until(() => written(output).hash !== before, 'the figure to be compiled again', 60_000);
  await page.waitFor(`!${C}.figures.compiling && ${C}.figures.outputs.cr3bp === ${JSON.stringify(written(output).hash)} && document.querySelectorAll('.reveal .slides .tikz > svg path').length === 1`);
  assert.deepEqual(await page.evaluate(`${C}.figures.errors`), {});
});

test('nothing of the engine is requested by a shown deck or by an editor until a figure has to be compiled', { timeout: 120_000 }, async (t) => {
  const server = await managed(t, DECK, { engine: ENGINE });
  const root = resolve(server.file, '..');
  mkdirSync(join(root, 'tikz'));
  cpSync(resolve('preamble.tex'), join(root, 'preamble.tex'));
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SOURCE);
  cpSync(resolve('tikz/cr3bp.js'), join(root, 'tikz', 'cr3bp.js'));
  const asked = () => server.asked.filter(ofEngine);
  const show = async () => {
    const page = await browser.newPage({ width: 1280, height: 800 });
    await page.goto(server.show);
    await page.waitFor(`!!document.querySelector('.reveal .slides .tikz > svg')`);
    return page;
  };
  const shown = await show();
  const page = await open(browser, server.edit);
  t.after(() => Promise.all([shown.close(), page.close()]));
  await page.waitFor(`!!${C}.figures && ${C}.figures.compiler === 'found' && ${C}.figures.uncompiled === 0`);
  assert.deepEqual(asked(), [], 'before a figure is changed');
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL);
  await until(() => written(join(root, 'tikz', 'cr3bp.js')).hash !== written('tikz/cr3bp.js').hash, 'the changed figure to be compiled', 60_000);
  const loaded = asked();
  const names = loaded.map((path) => path.split('/').at(-1).replace(/\.[0-9a-f]{16}/, ''));
  for (const file of ['tex-worker.mjs', 'index.gz', 'tex.mjs', 'tex.wasm.gz', 'dvisvgm.mjs', 'dvisvgm.wasm.gz', 'tex.gz']) assert.equal(names.filter((name) => name === file).length, 1, `${file} is requested once`);
  for (const file of ['packages.gz', 'metrics.gz']) assert.ok(!names.includes(file), `${file} is not needed by the figure`);
  const again = await show();
  t.after(() => again.close());
  assert.deepEqual(asked(), loaded, 'a show of the changed deck');
  clean(page);
});

test('after one file of the engine is not downloaded, the figure is compiled by the engine at its next change', { timeout: 120_000 }, async (t) => {
  const { names } = JSON.parse(gunzipSync(readFileSync(join(ENGINE_FOLDER, ENGINE))));
  const files = { [`/engine/${names.find((name) => name.startsWith('fonts/lmr10.'))}`]: 'x' };
  const server = await managed(t, DECK, { engine: ENGINE, files });
  const root = resolve(server.file, '..');
  mkdirSync(join(root, 'tikz'));
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL.replace('\\draw', '\\node {a};\\draw'));
  const page = await open(browser, server.edit);
  t.after(() => page.close());
  await page.waitFor(`!!${C}.figures?.errors.cr3bp`, 60_000);
  for (const path of Object.keys(files)) delete files[path];
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL.replace('\\draw', '\\node {b};\\draw'));
  await until(() => existsSync(join(root, 'tikz', 'cr3bp.js')), 'the changed figure to be compiled', 60_000);
  await page.waitFor(`!${C}.figures.errors.cr3bp`);
});

for (const [name, skip] of BROWSERS) {
  test(`in ${name}, a figure is compiled without any change of it after the connection was lost twice for two files of the engine`, { timeout: 120_000, skip }, async (t) => {
    const { names, tex } = JSON.parse(gunzipSync(readFileSync(join(ENGINE_FOLDER, ENGINE))));
    const lost = Object.fromEntries([tex.start, names.find((name) => name.startsWith('fonts/lmr10.'))].map((name) => [`/engine/${name}`, 2]));
    const before = async (path, response) => {
      response.setHeader('Connection', 'close');
      if (lost[path] && lost[path]--) response.socket.destroy();
    };
    const server = await managed(t, DECK, { engine: ENGINE, before });
    const root = resolve(server.file, '..');
    mkdirSync(join(root, 'tikz'));
    writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL.replace('\\draw', '\\node {a};\\draw'));
    const page = await pageIn(t, name);
    await page.goto(server.edit);
    await until(() => existsSync(join(root, 'tikz', 'cr3bp.js')), 'the figure to be compiled', 30_000);
    assert.deepEqual(Object.values(lost), [0, 0]);
    await page.waitFor(`!${C}.figures.compiling && ${C}.figures.uncompiled === 0`);
    assert.deepEqual(await page.evaluate(`${C}.figures.errors`), {});
  });
}

for (const [name, skip] of BROWSERS) {
  test(`in ${name}, a figure is compiled without any change of it after the connection was lost in the middle of a file of the engine`, { timeout: 120_000, skip }, async (t) => {
    const { tex } = JSON.parse(gunzipSync(readFileSync(join(ENGINE_FOLDER, ENGINE))));
    let cuts = 2;
    let lost = false;
    const before = async (path, response) => {
      response.setHeader('Connection', 'close');
      if (path === `/engine/${tex.wasm}` && cuts && !lost) {
        cuts--;
        lost = true;
        setTimeout(() => (lost = false), 3000);
        const whole = readFileSync(join(ENGINE_FOLDER, tex.wasm));
        response.writeHead(200, { 'Content-Length': whole.length });
        await new Promise((done) => response.write(whole.subarray(0, whole.length / 2), done));
        await new Promise((done) => setTimeout(done, 200));
      }
      if (lost) {
        response.socket?.destroy();
        await new Promise(() => {});
      }
    };
    const server = await managed(t, DECK, { engine: ENGINE, before });
    const root = resolve(server.file, '..');
    mkdirSync(join(root, 'tikz'));
    writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL);
    const page = await pageIn(t, name);
    await page.goto(server.edit);
    await until(() => existsSync(join(root, 'tikz', 'cr3bp.js')), 'the figure to be compiled', 30_000);
    assert.equal(cuts, 0);
    await page.waitFor(`!${C}.figures.compiling && ${C}.figures.uncompiled === 0`);
    assert.deepEqual(await page.evaluate(`${C}.figures.errors`), {});
  });
}

test('when the connection is lost until the wait has ended, the figure ends with a message, and it is compiled after it is edited', { timeout: 120_000 }, async (t) => {
  let lost = true;
  const server = await managed(t, DECK, { engine: ENGINE, before: async (path, response) => lost && path === `/engine/${ENGINE}` && response.socket.destroy() });
  const root = resolve(server.file, '..');
  mkdirSync(join(root, 'tikz'));
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL);
  const page = await open(browser, server.edit, { script: '{ const later = window.setTimeout; window.setTimeout = (run, ms, ...rest) => later(run, ms === 120_000 ? 5000 : ms, ...rest); }' });
  t.after(() => page.close());
  await page.waitFor(`!!${C}.figures?.errors.cr3bp`, 60_000);
  assert.deepEqual(await page.evaluate(`${C}.figures.errors.cr3bp`), [{ file: null, line: null, message: 'The figure was not compiled, since the connection was lost. Edit the figure to try again.' }]);
  assert.ok(server.asked.filter((path) => path === `/engine/${ENGINE}`).length > 1, 'the file is requested again');
  lost = false;
  writeFileSync(join(root, 'tikz', 'cr3bp.tex'), SMALL.replace('(1,1)', '(2,1)'));
  await until(() => existsSync(join(root, 'tikz', 'cr3bp.js')), 'the edited figure to be compiled', 60_000);
});

const ENDLESS = '\\begin{tikzpicture}\\def\\a{\\a}\\a\\end{tikzpicture}\n';
async function afterEndless(page) {
  await page.evaluate(ask(ENDLESS, 0));
  await page.waitFor(`window.__told.at(-1) === 'pass' && performance.now() - window.__heard > 2000`, 30_000);
  await page.evaluate(ask(SMALL, 1));
  await page.waitFor('!!window.__answers[1]', 25_000);
  const { hash, superseded, ...rest } = await page.evaluate(`({ hash: window.__answers[1].figure?.hash, superseded: window.__answers[0]?.superseded, compiles: ${C}.compiles, workers: window.__workers })`);
  assert.ok(hash, 'the newer preview is compiled');
  assert.deepEqual({ superseded, ...rest }, { superseded: true, compiles: true, workers: 2 });
}

for (const [name, skip] of BROWSERS) {
  test(`in ${name}, a preview that follows one with an endless loop is compiled by a new worker`, { timeout: 120_000, skip }, async (t) => {
    const { edit, output } = await local(t, { install: withEngine, compiled: true });
    const page = await pageIn(t, name);
    await page.goto(`${edit.url}theme/beeson.css`);
    await page.evaluate(`(localStorage.setItem('beeson-session-name', 'Ann'), true)`);
    await page.goto(sessionUrl(edit));
    await page.waitFor(`${ONLINE} && ${C}.figures?.compiler === 'found' && ${C}.figures.uncompiled === 0`, 60_000);
    await page.evaluate(`(() => { ${PREVIEWS} return true; })()`);
    await afterEndless(page);
    assert.ok(existsSync(output));
  });
}
