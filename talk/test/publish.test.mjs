import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { JOB, prepare, WORKFLOW } from '../desktop/publish.mjs';
import { filesOf, readVersion, REPOSITORY, VERSION_FILE, VERSION_FILE_BYTES } from '../desktop/releases.ts';

const COMMIT = 'c'.repeat(40);
const TAGGED = 'd'.repeat(40);
const BY_HAND_COMMIT = 'b'.repeat(40);
const RUN = { event: 'push', path: WORKFLOW, head_sha: TAGGED };
const COMMITS = [
  'feat(talk): a File Tree in the web app (#582)',
  'fix(web): new threads no longer spike CPU (#583)',
  'fix(talk,web): a scene is displayed again',
  'Update README.md (#547)',
  'perf(talk)!: talks open faster (#590)',
];

const DRAFT = 'https://github.com/beeson-group/tycho-talk/releases/tag/untagged-0123456789';
const PUBLISH = 'gh release edit v1.2.3 --repo beeson-group/tycho-talk --prerelease=false --draft=false --latest';
const release = (tag_name, more = {}) => ({ tag_name, draft: false, prerelease: false, html_url: `https://${tag_name}`, names: [], ...more });
const BY_HAND = { releases: [release('v1.1.0'), release('v1.2.3')], tags: 'refs/tags/v1.2.3\nrefs/tags/v1.2.30' };

function standIn(answers = {}) {
  const { themeVersion = '1.2.3', tags = '', ended = 'success', about = {}, releases = [release('v1.1.0')] } = answers;
  const { commits = COMMITS, files = filesOf('1.2.3'), place = 'behind' } = answers;
  const calls = [];
  const uploaded = {};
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
      for (const path of args.slice(3, args.indexOf('--repo'))) uploaded[basename(path)] = readFileSync(path, 'utf8');
      return DRAFT;
    }
    if (action.includes('/matching-refs/')) return tags;
    if (action.includes('/actions/runs/')) return JSON.stringify({ ...RUN, ...about });
    if (action === 'repos/beeson-group/tycho/commits/refs/tags/talk-v1.2.3') return TAGGED;
    if (action === `repos/${REPOSITORY}/commits/refs/tags/v1.2.3`) return BY_HAND_COMMIT;
    if (action.includes(`/compare/main...${TAGGED}`)) return place;
    if (args.some((arg) => arg.includes('/releases'))) return releases.map((each) => JSON.stringify(each)).join('\n');
    if (args.some((arg) => arg.includes('/compare/'))) return commits.join('\n');
    return action.includes('/contents/') ? JSON.stringify({ themeVersion }) : COMMIT;
  };
  const writing = /^(-X|--method|-f|-F|--field|--raw-field|--input)/;
  const written = () => calls.filter(([command, ...rest]) => command === 'release' || (command === 'api' && rest.some((arg) => writing.test(arg))));
  return { calls, uploaded, written, prepare: (version = '1.2.3', head = TAGGED) => prepare(version, '42', { run, head }) };
}

test('the files of the run are in a draft, which a person publishes with the printed command', () => {
  const { calls, uploaded, prepare, written } = standIn();
  const text = prepare();
  const [create, ...more] = written();
  assert.deepEqual(more, []);
  assert.deepEqual(create.slice(0, 3), ['release', 'create', 'v1.2.3']);
  assert.deepEqual(create.slice(create.indexOf('--repo'), create.indexOf('--title')), ['--repo', REPOSITORY, '--target', COMMIT, '--draft']);
  assert.deepEqual(Object.keys(uploaded).toSorted(), [...filesOf('1.2.3'), VERSION_FILE].toSorted());
  const download = calls.find((call) => call[1] === 'download');
  assert.deepEqual(download.slice(0, -1), ['run', 'download', '42', '--repo', 'beeson-group/tycho', '--pattern', 'installer-*', '--dir']);
  assert.equal(existsSync(download.at(-1)), false);
  const lines = text.split('\n');
  assert.equal(lines.at(-1), PUBLISH);
  for (const shown of [DRAFT, `v1.2.3 at the commit ${COMMIT}`, 'feat(talk): a File Tree in the web app', 'perf(talk)!: talks open faster'])
    assert.ok(text.includes(shown), shown);
  for (const [name, content] of Object.entries(uploaded)) assert.ok(lines.includes(`${name}: ${content.length} bytes`), name);
});

test('for a release of this version that was made by hand, the command that adds the files is printed, and nothing is written', () => {
  for (const more of [{}, { prerelease: true }, { names: filesOf('1.2.3').slice(0, 2) }]) {
    const { calls, prepare, written } = standIn({ ...BY_HAND, releases: [release('v1.1.0'), release('v1.2.3', more)] });
    const text = prepare();
    const folder = calls.find((call) => call[1] === 'download').at(-1);
    try {
      assert.deepEqual(written(), []);
      assert.ok(calls.some((call) => call[1] === `repos/${REPOSITORY}/contents/project.json?ref=${BY_HAND_COMMIT}`));
      assert.ok(calls.some((call) => call.includes('repos/beeson-group/tycho/compare/talk-v1.1.0...talk-v1.2.3?per_page=100')));
      assert.ok(text.includes(`v1.2.3 at the commit ${BY_HAND_COMMIT}`));
      const [files, about, publish] = text.split('\n').at(-1).split(' && ');
      const [, paths] = /^gh release upload v1\.2\.3 (.+) --repo beeson-group\/tycho-talk --clobber$/.exec(files);
      const given = paths.split(' ').map((path) => JSON.parse(path));
      assert.deepEqual(given.map((path) => readFileSync(path, 'utf8')).toSorted(), filesOf('1.2.3').toSorted());
      assert.equal(about, `gh release upload v1.2.3 "${join(folder, VERSION_FILE)}" --repo beeson-group/tycho-talk`);
      assert.equal(dirname(dirname(given[0])), folder);
      assert.equal(publish, PUBLISH);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
});

test('the file of the version has the size and the checksum of each file, and the titles of the pull requests on tycho.talk since the last full release', () => {
  const { calls, uploaded, prepare } = standIn();
  prepare();
  const { version, titles, files } = JSON.parse(uploaded[VERSION_FILE]);
  assert.equal(version, '1.2.3');
  assert.deepEqual(titles, ['feat(talk): a File Tree in the web app', 'fix(talk,web): a scene is displayed again', 'perf(talk)!: talks open faster']);
  assert.deepEqual(
    files,
    Object.fromEntries(filesOf('1.2.3').map((name) => [name, { size: name.length, sha256: createHash('sha256').update(name).digest('hex') }])),
  );
  assert.ok(calls.some((call) => call.includes('repos/beeson-group/tycho/compare/talk-v1.1.0...talk-v1.2.3?per_page=100')));
  const first = standIn({ releases: [] });
  first.prepare();
  assert.deepEqual(JSON.parse(first.uploaded[VERSION_FILE]).titles, []);
  const others = [release('v3.0.0', { draft: true }), release('v2.0.0', { prerelease: true })];
  const unordered = standIn({ releases: [...['v0.9.10', 'v1.2.2', 'v1.2.0', 'other'].map((tag) => release(tag)), ...others] });
  unordered.prepare();
  assert.ok(unordered.calls.some((call) => call.includes('repos/beeson-group/tycho/compare/talk-v1.2.2...talk-v1.2.3?per_page=100')));
});

test('the file of the version is accepted by the installed apps, also with many, long, and unusual titles', () => {
  const commits = Array.from({ length: 120 }, (_, k) => `feat(talk): ${k} \u202e\u0007${'\u{1f680}'.repeat(200)} (#${k})`);
  const { uploaded, prepare } = standIn({ commits });
  prepare();
  assert.ok(Buffer.byteLength(uploaded[VERSION_FILE]) <= VERSION_FILE_BYTES);
  const { titles } = readVersion(uploaded[VERSION_FILE]);
  assert.equal(titles.length, 100);
  assert.match(titles[0], /^feat\(talk\): 20 \u{1f680}+$/u);
  assert.equal([...titles[99]].length, 150);
});

test('nothing is written for a prerelease, a run that is not of a release, another checkout, a commit outside main, a template of another version, a version that is not the highest, a second run, or other files', () => {
  assert.match(readFileSync(`../${WORKFLOW}`, 'utf8'), new RegExp(`^    name: ${JOB}\\r?$`, 'm'));
  const notOfRelease = /the run 42 is not the finished run of a release/;
  for (const [answers, reason, ...given] of [
    [{ themeVersion: '1.2.3-beta.1', files: filesOf('1.2.3-beta.1') }, /not a version of three numbers/, '1.2.3-beta.1'],
    [{ ended: 'skipped' }, notOfRelease],
    [{ ended: '' }, notOfRelease],
    [{ about: { event: 'pull_request' } }, notOfRelease],
    [{ about: { event: 'workflow_dispatch' } }, notOfRelease],
    [{ about: { path: '.github/workflows/talk.yml' } }, notOfRelease],
    [{ about: { head_sha: COMMIT } }, notOfRelease],
    [{}, /this checkout is at c{40}, and the tag talk-v1\.2\.3 is at d{40}/, '1.2.3', COMMIT],
    [{ place: 'diverged' }, /the commit d{40} of the tag talk-v1\.2\.3 is not on main/],
    [{ place: 'ahead' }, /the commit d{40} of the tag talk-v1\.2\.3 is not on main/],
    [{ releases: ['v1.2.2', 'v2.0.0', 'v1.0.0'].map((tag) => release(tag)) }, /1\.2\.3 is not higher than 2\.0\.0/],
    [{ themeVersion: '1.2.2' }, /themeVersion at the commit c{40} of beeson-group\/tycho-talk is 1\.2\.2/],
    [{ ...BY_HAND, themeVersion: '1.2.2' }, /themeVersion at the commit b{40} of beeson-group\/tycho-talk is 1\.2\.2/],
    [{ releases: [release('v1.2.3', { draft: true, html_url: DRAFT })] }, new RegExp(`a draft of v1\\.2\\.3 is in beeson-group/tycho-talk already: ${DRAFT}`)],
    [{ ...BY_HAND, releases: [release('v1.2.3', { names: [VERSION_FILE] })] }, /v1\.2\.3 is released already: https:\/\/v1\.2\.3/],
    [{ files: filesOf('1.2.3').slice(1) }, /the files are/],
    [{ files: filesOf('1.2.2') }, /the files are/],
    [{ ...BY_HAND, files: filesOf('1.2.2') }, /the files are/],
    [
      { commits: Array.from({ length: 100 }, () => `feat(talk): ${'\ud800'.repeat(150)}`) },
      /tycho-talk\.json has \d+ bytes, and the installed apps read 64000/,
    ],
  ]) {
    const { calls, prepare, written } = standIn(answers);
    assert.throws(() => prepare(...given), reason);
    assert.deepEqual(written(), []);
    const download = calls.find((call) => call[1] === 'download');
    if (download) assert.equal(existsSync(download.at(-1)), false);
  }
});

test('a tag of this version without a release is the one of the draft', () => {
  const { prepare, written } = standIn({ tags: BY_HAND.tags });
  prepare();
  assert.equal(written().length, 1);
  assert.ok(written()[0].includes(BY_HAND_COMMIT));
  const other = standIn({ tags: 'refs/tags/v1.2.30' });
  other.prepare();
  assert.ok(other.written()[0].includes(COMMIT));
});
