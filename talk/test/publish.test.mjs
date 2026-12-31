import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { JOB, publish, publishRun } from '../desktop/publish.mjs';
import { filesOf, macVersionFile, REPOSITORY } from '../desktop/releases.ts';

const COMMIT = 'c'.repeat(40);
const root = mkdtempSync(join(tmpdir(), 'tycho-publish-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

function writeFiles(folder, version, left = []) {
  for (const name of filesOf(version).filter((name) => !left.includes(name))) {
    const artifact = join(folder, name.includes('mac') ? `installer-${/arm64|x64/.exec(name)[0]}` : 'installer-windows');
    mkdirSync(artifact, { recursive: true });
    writeFileSync(join(artifact, name), name.endsWith('.json') ? macVersionFile(version, /arm64|x64/.exec(name)[0]) : name);
  }
  return folder;
}

function standIn({ themeVersion = '1.2.3', tags = '', ended = 'success' } = {}) {
  const calls = [];
  const run = (...args) => {
    calls.push(args);
    if (args[1] === 'view') return ended;
    if (args[1] === 'download') writeFiles(args.at(-1), '1.2.3');
    if (args[0] === 'release') return 'the address of the release';
    if (args[1]?.includes('/matching-refs/')) return tags;
    return args[1]?.includes('/contents/') ? JSON.stringify({ themeVersion }) : COMMIT;
  };
  const written = () => calls.filter(([command, action, ...rest]) => command === 'release' || (command === 'api' && [action, ...rest].some((arg) => /^(-X|--method|-f|-F|--field|--raw-field|--input)/.test(arg))));
  return { calls, run, written };
}

test('the seven files of a version are published as the latest release, with the tag on the commit of the template with this version', () => {
  const { run, written } = standIn();
  const folder = writeFiles(join(root, 'complete'), '1.2.3');
  assert.equal(publish('1.2.3', folder, run), 'the address of the release');
  const [create, ...more] = written();
  assert.deepEqual(more, []);
  assert.deepEqual(create.slice(0, 3), ['release', 'create', 'v1.2.3']);
  assert.deepEqual(create.slice(3, 10).map((file) => basename(file)).toSorted(), filesOf('1.2.3').toSorted());
  assert.ok(create.slice(3, 10).every(existsSync));
  assert.deepEqual(create.slice(10, 15), ['--repo', REPOSITORY, '--target', COMMIT, '--latest']);
});

test('the files of a run are downloaded, published, and deleted', () => {
  const { calls, run, written } = standIn();
  publishRun('1.2.3', '42', run);
  const download = calls.find((call) => call[1] === 'download');
  assert.deepEqual(download.slice(0, -1), ['run', 'download', '42', '--repo', 'beeson-group/tycho', '--pattern', 'installer-*', '--dir']);
  assert.equal(written().length, 1);
  assert.equal(existsSync(download.at(-1)), false);
});

test('nothing is downloaded from a run in which the job that publishes was skipped, as on a pull request, or did not end', () => {
  assert.match(readFileSync('../.github/workflows/talk-release.yml', 'utf8'), new RegExp(`^    name: ${JOB}\r?$`, 'm'));
  for (const ended of ['skipped', 'failure', '']) {
    const { calls, run } = standIn({ ended });
    assert.throws(() => publishRun('1.2.3', '42', run), /the run 42 is not the finished run of a release/);
    assert.equal(calls.length, 1);
  }
});

test('nothing is published for a prerelease, a template of another version, a tag that exists, or files that are missing or of another version', () => {
  const complete = writeFiles(join(root, 'again'), '1.2.3');
  const mixed = writeFiles(join(root, 'mixed'), '1.2.3');
  writeFileSync(join(mixed, 'installer-x64', 'tycho-talk-mac-x64.json'), macVersionFile('1.2.2', 'x64'));
  for (const [version, folder, answers, reason] of [
    ['1.2.3-beta.1', writeFiles(join(root, 'beta'), '1.2.3-beta.1'), { themeVersion: '1.2.3-beta.1' }, /not a version of three numbers/],
    ['1.2.3', complete, { themeVersion: '1.2.2' }, /themeVersion of beeson-group\/tycho-talk is 1\.2\.2/],
    ['1.2.3', complete, { tags: 'refs/tags/v1.2.3\nrefs/tags/v1.2.30' }, /the tag v1\.2\.3 is in/],
    ['1.2.3', writeFiles(join(root, 'part'), '1.2.3', ['RELEASES']), {}, /the files are/],
    ['1.2.3', writeFiles(join(root, 'older'), '1.2.2'), {}, /the files are/],
    ['1.2.3', mixed, {}, /tycho-talk-mac-x64\.json is not the file of 1\.2\.3/],
  ]) {
    const { run, written } = standIn(answers);
    assert.throws(() => publish(version, folder, run), reason);
    assert.deepEqual(written(), []);
  }
  const { run, written } = standIn({ tags: 'refs/tags/v1.2.30' });
  publish('1.2.3', complete, run);
  assert.equal(written().length, 1);
});
