import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { JOB, publish, WORKFLOW } from '../desktop/publish.mjs';
import { filesOf, readVersion, REPOSITORY, VERSION_FILE, VERSION_FILE_BYTES } from '../desktop/releases.ts';

const COMMIT = 'c'.repeat(40);
const TAGGED = 'd'.repeat(40);
const RUN = { event: 'push', path: WORKFLOW, head_sha: TAGGED };
const COMMITS = [
  'feat(talk): a File Tree in the web app (#582)',
  'fix(web): new threads no longer spike CPU (#583)',
  'fix(talk,web): a scene is displayed again',
  'Update README.md (#547)',
  'perf(talk)!: talks open faster (#590)',
];

function standIn({ themeVersion = '1.2.3', tags = '', ended = 'success', about = {}, releases = 'v1.1.0', commits = COMMITS, files = filesOf('1.2.3') } = {}) {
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
    if (action.includes('/actions/runs/')) return JSON.stringify({ ...RUN, ...about });
    if (action === 'repos/beeson-group/tycho/commits/refs/tags/talk-v1.2.3') return TAGGED;
    if (args.some((arg) => arg.includes('/releases'))) return releases;
    if (args.some((arg) => arg.includes('/compare/'))) return commits.join('\n');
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
  const first = standIn({ releases: '' });
  publish('1.2.3', '42', first.run);
  assert.deepEqual(JSON.parse(first.published[VERSION_FILE]).titles, []);
  const unordered = standIn({ releases: 'v0.9.10\nv1.2.2\nv1.2.0\nother' });
  publish('1.2.3', '42', unordered.run);
  assert.ok(unordered.calls.some((call) => call.includes('repos/beeson-group/tycho/compare/talk-v1.2.2...talk-v1.2.3?per_page=100')));
});

test('the file of the version is accepted by the installed apps, also with many, long, and unusual titles', () => {
  const commits = Array.from({ length: 120 }, (_, k) => `feat(talk): ${k} \u202e\u0007${'\u{1f680}'.repeat(200)} (#${k})`);
  const { published, run } = standIn({ commits });
  publish('1.2.3', '42', run);
  assert.ok(Buffer.byteLength(published[VERSION_FILE]) <= VERSION_FILE_BYTES);
  const { titles } = readVersion(published[VERSION_FILE]);
  assert.equal(titles.length, 100);
  assert.match(titles[0], /^feat\(talk\): 20 \u{1f680}+$/u);
  assert.equal([...titles[99]].length, 150);
});

test('nothing is published for a prerelease, a run that is not of a release, a template of another version, a tag that exists, a version that is not the highest, or other files', () => {
  assert.match(readFileSync(`../${WORKFLOW}`, 'utf8'), new RegExp(`^    name: ${JOB}\\r?$`, 'm'));
  for (const [version, answers, reason] of [
    ['1.2.3-beta.1', { themeVersion: '1.2.3-beta.1', files: filesOf('1.2.3-beta.1') }, /not a version of three numbers/],
    ['1.2.3', { ended: 'skipped' }, /the run 42 is not the finished run of a release/],
    ['1.2.3', { ended: '' }, /the run 42 is not the finished run of a release/],
    ['1.2.3', { about: { event: 'pull_request' } }, /the run 42 is not the finished run of a release/],
    ['1.2.3', { about: { event: 'workflow_dispatch' } }, /the run 42 is not the finished run of a release/],
    ['1.2.3', { about: { path: '.github/workflows/talk.yml' } }, /the run 42 is not the finished run of a release/],
    ['1.2.3', { about: { head_sha: COMMIT } }, /the run 42 is not the finished run of a release/],
    ['1.2.3', { releases: 'v1.2.2\nv2.0.0\nv1.0.0' }, /1\.2\.3 is not higher than 2\.0\.0/],
    ['1.2.3', { releases: 'v1.2.3' }, /1\.2\.3 is not higher than 1\.2\.3/],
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
