import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, constants, getPriority, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const command = JSON.parse(readFileSync('package.json', 'utf8')).scripts.test;
const options = command.split(' ').slice(1);
const workflow = readFileSync('../.github/workflows/talk.yml', 'utf8').replaceAll('\r\n', '\n');
const release = readFileSync('../.github/workflows/talk-release.yml', 'utf8').replaceAll('\r\n', '\n');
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

test('the test files are run at the same time, as node --test runs them', { timeout: 60000, skip: availableParallelism() < 3 && 'node --test runs one file at a time on fewer than three cores' }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = ['one', 'two'].map((name, k, names) => {
    const file = join(root, `${name}.test.mjs`);
    writeFileSync(
      file,
      `import { existsSync, writeFileSync } from 'node:fs';
       import { join } from 'node:path';
       import { test } from 'node:test';
       test('${name} is run with the other file', async () => {
         writeFileSync(join(process.env.ROOT, '${name}'), '');
         const other = join(process.env.ROOT, '${names[1 - k]}');
         for (let n = 0; n < 100 && !existsSync(other); n++) await new Promise((done) => setTimeout(done, 100));
         if (!existsSync(other)) throw new Error('the other file was not started in 10 s');
       });`,
    );
    return file;
  });
  const { code, report } = await run(files, { ROOT: root }).ended;
  assert.equal(code, 0);
  assert.doesNotMatch(report, /^# second run of /m);
  assert.equal(report.match(/^ok \d+ - \w+ is run with the other file$/gm)?.length, 2);
});

test('a test that fails in one run of its file is named in a warning, one that fails in two runs fails the command, and each run reports only its tests', { timeout: 60000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'twice.test.mjs'),
    `import { existsSync, writeFileSync } from 'node:fs';
     import { test } from 'node:test';
     test('a test before', () => {});
     test('a test of two runs', () => {
       const second = existsSync(process.env.SEEN);
       writeFileSync(process.env.SEEN, '');
       if (!second || process.env.FAIL) throw new Error('the test fails');
     });`,
  );
  for (const fail of ['', '1']) {
    rmSync(join(root, 'seen'), { force: true });
    const { code, report } = await run(join(root, 'twice.test.mjs'), { FAIL: fail, SEEN: join(root, 'seen') }).ended;
    assert.equal(code, fail ? 1 : 0);
    const runs = report.split(/^# second run of .*twice\.test\.mjs$/m);
    assert.equal(runs.length, 2, 'the file is run twice');
    assert.match(runs[0], /^not ok 2 - a test of two runs$/m);
    assert.match(runs[1], fail ? /^not ok 2 - a test of two runs$/m : /^ok 2 - a test of two runs$/m);
    assert.equal(/^# warning: a test of two runs failed in .*twice\.test\.mjs and passed when the file was run again$/m.test(runs[1]), !fail);
    assert.doesNotMatch(report, /asynchronous activity after the test ended/);
  }
});

test('the warning of a round has the characters of a workflow command escaped', { timeout: 60000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'a,b.test.mjs'),
    `import { existsSync, writeFileSync } from 'node:fs';
     import { test } from 'node:test';
     test('100% of a::b\\nand c', () => {
       const second = existsSync(process.env.SEEN);
       writeFileSync(process.env.SEEN, '');
       if (!second) throw new Error('the test fails');
     });`,
  );
  const { code, report } = await run(join(root, 'a,b.test.mjs'), { SEEN: join(root, 'seen'), GITHUB_ACTIONS: 'true' }).ended;
  assert.equal(code, 0);
  const warning = /^::warning file=(.*),title=Passed in its second run::(.*)$/m.exec(report);
  assert.ok(warning, 'the warning is written as a workflow command');
  assert.match(warning[1], /^[^,:]*a%2Cb\.test\.mjs$/);
  assert.match(warning[2], /^100%25 of a::b%0Aand c failed in .*a,b\.test\.mjs and passed when the file was run again$/);
});

test('every test of a test file is reported, and a failed last test by its name and message', { timeout: 120000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'many.test.mjs'),
    `import { test } from 'node:test';
     for (let n = 0; n < 300; n++) {
       test(\`test \${n} \${'x'.repeat(120)}\`, () => {
         if (process.env.FAIL && n === 299) throw new Error('the last test fails');
       });
     }`,
  );
  for (const fail of ['', '1']) {
    for (let k = 0; k < 10; k++) {
      const { code, report } = await run(join(root, 'many.test.mjs'), { FAIL: fail }).ended;
      assert.equal(code, fail ? 1 : 0);
      const runs = report.split(/^# second run of .*$/m);
      assert.equal(runs.length, fail ? 2 : 1);
      for (const part of runs) {
        assert.equal(part.match(/^(not )?ok \d+ - test /gm)?.length, 300, `the tests reported in run ${k + 1}${fail ? ' with a failed last test' : ''}`);
        if (fail) assert.match(part, /^not ok 300 - test 299 x+\n(.*\n)*? +error: 'the last test fails'$/m);
      }
    }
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

test('outside CI, the test files and the processes that they start are run at the lowest priority', { timeout: 60000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'priority.test.mjs'),
    `import assert from 'node:assert/strict';
     import { execFileSync, spawn } from 'node:child_process';
     import { getPriority } from 'node:os';
     import { test } from 'node:test';
     test('the priority', async () => {
       const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)']);
       await new Promise((done) => child.once('spawn', done));
       try {
         assert.deepEqual([getPriority(), getPriority(child.pid)], [Number(process.env.PRIORITY), Number(process.env.PRIORITY)]);
       } finally {
         child.kill();
       }
     });`,
  );
  for (const [ci, priority] of [['', constants.priority.PRIORITY_LOW], ['true', getPriority()]]) {
    const { code, report } = await run(join(root, 'priority.test.mjs'), { CI: ci, PRIORITY: String(priority) }).ended;
    assert.equal(code, 0, `the priority ${ci ? 'on' : 'outside'} CI is not ${priority}:\n${report}`);
  }
});

test('the test job is not ended before the second run of a test file that reached its limit', () => {
  const file = Number(/^--test-timeout=(\d+)$/.exec(options.find((option) => option.startsWith('--test-timeout')) ?? '')?.[1]);
  const job = Number(/^  test:\n(?:.*\n)*?    timeout-minutes: (\d+)$/m.exec(workflow)?.[1]);
  assert.ok(job * 60000 >= 2 * file + 1200000, `the limit of the test job is ${job} min, and that of a test file ${file / 60000} min`);
});

test('the test step of the talk workflow is the test command with the shard of its job', () => {
  const step = /^ +(?:- )?run: (node .* scripts\/test\.mjs .*)$/m.exec(workflow)?.[1];
  const shards = /^ +shard: \[([\d, ]+)\]$/m.exec(workflow)?.[1].split(',').map(Number);
  assert.deepEqual(shards, shards?.map((_, k) => k + 1), 'the shards of the matrix are not 1 to their number');
  assert.equal(step?.replace(` --shard=\${{ matrix.shard }}/${shards.length}`, ''), command);
});

test('the pass job needs every other job of the talk workflow, and is run after a failed job and in a cancelled round', () => {
  const jobs = workflow.slice(workflow.search(/^jobs:$/m));
  const names = [...jobs.matchAll(/^  ([\w-]+):$/gm)].map((row) => row[1]);
  const pass = jobs.slice(jobs.search(/^  pass:$/m)).split(/^  [\w-]+:$/m)[1];
  const needs = /^    needs: \[(.+)\]$/m.exec(pass)?.[1].split(', ');
  assert.deepEqual(needs?.toSorted(), names.filter((name) => name !== 'pass').toSorted());
  assert.match(pass, /^    if: \$\{\{ always\(\)(?: && [^|]+)? \}\}$/m);
});

test('the pass job fails for each job that is skipped on a pull request that changes a path of this job', () => {
  const pass = workflow.slice(workflow.search(/^  pass:$/m)).split(/^  [\w-]+:$/m)[1];
  const names = /^    needs: \[(.+)\]$/m.exec(pass)[1].split(', ');
  const rule = /^        if: \$\{\{ (.+) \}\}$/m.exec(pass)[1].replaceAll('needs.*.result', 'results').replace(/needs\.([\w-]+)/g, "needs['$1']");
  const fails = new Function('github', 'needs', 'results', 'contains', `return ${rule}`);
  const failed = (talk, desktop, result) => {
    const needs = Object.fromEntries(names.map((name) => [name, { result: result(name), outputs: { talk, desktop } }]));
    const results = names.map((name) => needs[name].result);
    return fails({ event_name: 'pull_request' }, needs, results, (list, item) => list.includes(item));
  };
  const jobs = names.filter((name) => name !== 'changes');
  const skipped = (talk, desktop) => jobs.filter((job) => failed(talk, desktop, (name) => (name === job ? 'skipped' : 'success')));
  assert.deepEqual(skipped('true', 'true'), jobs, 'a change of talk/desktop/');
  assert.deepEqual(skipped('true', 'false'), jobs.filter((name) => name !== 'desktop'), 'a change of only talk/test/');
  assert.equal(failed('false', 'false', (name) => (name === 'changes' ? 'success' : 'skipped')), false, 'a change of nothing in talk/');
  for (const result of ['failure', 'cancelled']) assert.ok(jobs.every((job) => failed('false', 'false', (name) => (name === job ? result : 'skipped'))));
});

test('the theme bundle is built with read access, and in the job with write access it is only downloaded and attached', () => {
  const jobs = release.slice(release.search(/^jobs:$/m)).split(/^  (?=[\w-]+:$)/m).slice(1);
  const names = (pattern) => jobs.filter((job) => pattern.test(job)).map((job) => /^[\w-]+/.exec(job)[0]);
  assert.deepEqual(names(/: write$/m), ['release']);
  assert.deepEqual(names(/npm|node |actions\/checkout@/), ['build', 'installers', 'publish']);
  assert.deepEqual(names(/npm/), ['build', 'installers']);
  const [build, attach] = ['build', 'release'].map((name) => jobs.find((job) => job.startsWith(`${name}:`)));
  assert.ok(build.indexOf('test "$TAG" = "talk-v$version"') < build.indexOf('npm ci'), 'the tag is checked after the install');
  assert.match(attach, /^    needs: build$/m);
  assert.deepEqual([...attach.matchAll(/^      - (?:uses: ([^@\n]+)|name: (\w+))/gm)].map((row) => row[1] ?? row[2]), ['actions/download-artifact', 'Create']);
  assert.match(attach, /^        if: \$\{\{ !inputs\.dry-run \}\}$/m);
});

const publishing = release.slice(release.search(/^  publish:$/m));

test('the installers are published only for a pushed tag or a run by hand that is not a dry run, never on a pull request', () => {
  const rule = /^    if: \$\{\{ (.+) \}\}$/m.exec(publishing)[1].replaceAll('inputs.dry-run', "inputs['dry-run']");
  const isRun = (event_name, inputs = {}) => new Function('github', 'inputs', `return ${rule}`)({ event_name }, inputs);
  assert.equal(isRun('push'), true);
  assert.equal(isRun('workflow_dispatch', { 'dry-run': false }), true);
  assert.equal(isRun('workflow_dispatch', { 'dry-run': true }), false);
  for (const event of ['pull_request', 'pull_request_target', 'schedule', 'workflow_run']) assert.equal(isRun(event), false, event);
});

test('without the credential, or for a prerelease, every step after the first one is skipped', { skip: process.platform === 'win32' && 'the job is run on Linux' }, (t) => {
  const steps = publishing.slice(publishing.search(/^    steps:$/m)).split(/^      - /m).slice(1);
  const [first, ...rest] = steps;
  assert.equal(rest.length, 4);
  for (const step of rest) assert.match(step, /^        if: \$\{\{ steps\.credential\.outputs\.version \}\}$/m);
  assert.match(first, /^          GIVEN: \$\{\{ secrets\.TYCHO_TALK_TOKEN != '' \}\}$/m);
  assert.deepEqual(steps.filter((step) => /secrets\.TYCHO_TALK_TOKEN \}\}/.test(step)), [rest.at(-1)]);
  const script = /^        run: \|\n([\s\S]+)$/m.exec(first)[1];
  const dir = mkdtempSync(join(tmpdir(), 'slides-publish-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [tag, given, output, summary] of [
    ['talk-v1.2.3', 'false', '', /`node talk\/desktop\/publish\.mjs 1\.2\.3 42`/],
    ['talk-v1.2.3', 'true', 'version=1.2.3\n', /^$/],
    ['talk-v1.2.3-beta.1', 'false', '', /only artifacts/],
    ['talk-v1.2.3-beta.1', 'true', '', /only artifacts/],
  ]) {
    const files = Object.fromEntries(['GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY'].map((name) => [name, join(dir, name)]));
    for (const file of Object.values(files)) writeFileSync(file, '');
    execFileSync('bash', ['-e', '-c', script], { env: { ...process.env, ...files, TAG: tag, GIVEN: given, GITHUB_RUN_ID: '42' } });
    assert.equal(readFileSync(files.GITHUB_OUTPUT, 'utf8'), output);
    assert.match(readFileSync(files.GITHUB_STEP_SUMMARY, 'utf8'), summary);
  }
});
