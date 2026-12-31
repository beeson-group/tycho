import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { JOB, publish } from '../desktop/publish.mjs';
import { filesOf, REPOSITORY, VERSION_FILE } from '../desktop/releases.ts';

const COMMIT = 'c'.repeat(40);
const COMMITS = [
  'feat(talk): a File Tree in the web app (#582)',
  'fix(web): new threads no longer spike CPU (#583)',
  'fix(talk,web): a scene is displayed again',
  'Update README.md (#547)',
  'perf(talk)!: talks open faster (#590)',
];

function standIn({ themeVersion = '1.2.3', tags = '', ended = 'success', before = 'v1.1.0', files = filesOf('1.2.3') } = {}) {
  const calls = [];
  const published = {};
  const run = (...args) => {
    calls.push(args);
    const [command, action] = args;
    if (action === 'view') return ended;
    if (action === 'download')
      for (const [k, name] of files.entries()) {
        mkdirSync(join(args.at(-1), `installer-${k}`));
        writeFileSync(join(args.at(-1), `installer-${k}`, name), name);
      }
    if (command === 'release') {
      for (const path of args.slice(3, args.indexOf('--repo'))) published[basename(path)] = readFileSync(path, 'utf8');
      return 'the address of the release';
    }
    if (action.includes('/matching-refs/')) return tags;
    if (action.endsWith('/releases')) return before;
    if (args.some((arg) => arg.includes('/compare/'))) return COMMITS.join('\n');
    return action.includes('/contents/') ? JSON.stringify({ themeVersion }) : COMMIT;
  };
  const writing = /^(-X|--method|-f|-F|--field|--raw-field|--input)/;
  const written = () => calls.filter(([command, ...rest]) => command === 'release' || (command === 'api' && rest.some((arg) => writing.test(arg))));
  return { calls, published, run, written };
}

test('the files of the run are published as the latest release, with the tag on the commit of the template with this version', () => {
  const { calls, published, run, written } = standIn();
  assert.equal(publish('1.2.3', '42', run), 'the address of the release');
  const [create, ...more] = written();
  assert.deepEqual(more, []);
  assert.deepEqual(create.slice(0, 3), ['release', 'create', 'v1.2.3']);
  assert.deepEqual(create.slice(create.indexOf('--repo'), create.indexOf('--title')), ['--repo', REPOSITORY, '--target', COMMIT, '--latest']);
  assert.deepEqual(Object.keys(published).toSorted(), [...filesOf('1.2.3'), VERSION_FILE].toSorted());
  const download = calls.find((call) => call[1] === 'download');
  assert.deepEqual(download.slice(0, -1), ['run', 'download', '42', '--repo', 'beeson-group/tycho', '--pattern', 'installer-*', '--dir']);
  assert.equal(existsSync(download.at(-1)), false);
});

test('the file of the version has the size and the checksum of each file, and the titles of the pull requests on tycho.talk since the last full release', () => {
  const { calls, published, run } = standIn();
  publish('1.2.3', '42', run);
  const { version, titles, files } = JSON.parse(published[VERSION_FILE]);
  assert.equal(version, '1.2.3');
  assert.deepEqual(titles, ['feat(talk): a File Tree in the web app', 'fix(talk,web): a scene is displayed again', 'perf(talk)!: talks open faster']);
  assert.deepEqual(
    files,
    Object.fromEntries(filesOf('1.2.3').map((name) => [name, { size: name.length, sha256: createHash('sha256').update(name).digest('hex') }])),
  );
  assert.ok(calls.some((call) => call.includes('repos/beeson-group/tycho/compare/talk-v1.1.0...talk-v1.2.3?per_page=100')));
  const first = standIn({ before: '' });
  publish('1.2.3', '42', first.run);
  assert.deepEqual(JSON.parse(first.published[VERSION_FILE]).titles, []);
});

test('nothing is published for a prerelease, a run that is not of a release, a template of another version, a tag that exists, or other files', () => {
  assert.match(readFileSync('../.github/workflows/talk-release.yml', 'utf8'), new RegExp(`^    name: ${JOB}\\r?$`, 'm'));
  for (const [version, answers, reason] of [
    ['1.2.3-beta.1', { themeVersion: '1.2.3-beta.1', files: filesOf('1.2.3-beta.1') }, /not a version of three numbers/],
    ['1.2.3', { ended: 'skipped' }, /the run 42 is not the finished run of a release/],
    ['1.2.3', { ended: '' }, /the run 42 is not the finished run of a release/],
    ['1.2.3', { themeVersion: '1.2.2' }, /themeVersion of beeson-group\/tycho-talk is 1\.2\.2/],
    ['1.2.3', { tags: 'refs/tags/v1.2.3\nrefs/tags/v1.2.30' }, /the tag v1\.2\.3 is in/],
    ['1.2.3', { files: filesOf('1.2.3').slice(1) }, /the files are/],
    ['1.2.3', { files: filesOf('1.2.2') }, /the files are/],
  ]) {
    const { run, written } = standIn(answers);
    assert.throws(() => publish(version, '42', run), reason);
    assert.deepEqual(written(), []);
  }
  const { run, written } = standIn({ tags: 'refs/tags/v1.2.30' });
  publish('1.2.3', '42', run);
  assert.equal(written().length, 1);
});
