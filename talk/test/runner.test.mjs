import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const command = JSON.parse(readFileSync('package.json', 'utf8')).scripts.test;
const options = command.split(' ').slice(1);
const absolute = options.map((option, k) => (!option.endsWith('.mjs') ? option : options[k - 1] === '--import' ? pathToFileURL(resolve(option)).href : resolve(option)));

function run(file, env = {}, cwd = undefined) {
  const { NODE_TEST_CONTEXT, GITHUB_ACTIONS, GITHUB_STEP_SUMMARY, ...rest } = process.env;
  const child = spawn(process.execPath, [...(cwd ? absolute : options), ...[file].flat()], { cwd, env: { ...rest, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let report = '';
  let errors = '';
  child.stdout.on('data', (data) => (report += data));
  child.stderr.on('data', (data) => (errors += data));
  return { child, ended: new Promise((done) => child.once('close', (code) => done({ code, report, errors }))) };
}

test('a test file with a failed cleanup and a server left open is ended', { timeout: 60000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'open.test.mjs'),
    `import { createServer } from 'node:http';
     import { after, before, test } from 'node:test';
     let server;
     before(() => new Promise((done) => (server = createServer(() => {})).listen(0, done)));
     setTimeout(() => server.close(), 30000);
     after(() => {
       if (process.env.FAIL) throw new Error('the browser is not closed');
     });
     test('a test', () => {});`,
  );
  for (const [fail, code] of [['', 0], ['1', 1]]) {
    const { child, ended } = run(join(root, 'open.test.mjs'), { FAIL: fail });
    t.after(() => child.kill());
    const result = await Promise.race([ended, new Promise((done) => setTimeout(done, 20000).unref())]);
    assert.ok(result, `node ${options.join(' ')} is still running after 20 s`);
    assert.equal(result.code, code, `the exit code with a ${fail ? 'failed' : 'passed'} cleanup`);
    assert.match(result.report, /^ok 1 - a test$/m);
  }
});

test('the test command runs every test file only with --all or a shard, and otherwise asks for the test files', { timeout: 60000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'test'));
  writeFileSync(join(root, 'test', 'one.test.mjs'), `import { test } from 'node:test';\ntest('one', () => {});`);
  for (const args of [[], ['--all'], ['--shard=1/1']]) {
    const { code, report, errors } = await run(args, {}, root).ended;
    const ran = args.length > 0;
    assert.equal(code, ran ? 0 : 1, `the exit code with ${args.join(' ') || 'no arguments'}`);
    assert.equal(/^ok 1 - one$/m.test(report), ran, `the test is run with ${args.join(' ') || 'no arguments'}`);
    if (!ran) assert.match(errors, /npm test -- test\/.*npm test -- --all/s);
  }
});

test('the shards together run every test file once, and the shard of a file does not depend on the other files', { timeout: 60000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'test'));
  const names = Array.from({ length: 12 }, (_, k) => `file-${k}`);
  const add = (name) => writeFileSync(join(root, 'test', `${name}.test.mjs`), `import { test } from 'node:test';\ntest('${name}', () => {});`);
  const shards = () =>
    Promise.all(
      [1, 2, 3].map(async (shard) => {
        const { code, report } = await run([`--shard=${shard}/3`], {}, root).ended;
        assert.equal(code, 0);
        return [...report.matchAll(/^ok \d+ - (\S+)$/gm)].map((row) => row[1]);
      }),
    );
  names.forEach(add);
  const before = await shards();
  assert.deepEqual(before.flat().toSorted(), names.toSorted());
  assert.ok(before.every((shard) => shard.length > 0));
  add('a-new-file');
  const after = await shards();
  assert.deepEqual(after.flat().toSorted(), ['a-new-file', ...names].toSorted());
  assert.deepEqual(after.map((shard) => shard.filter((name) => name !== 'a-new-file')), before);
});

