import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { filesOf, FULL_VERSION, isNewer, MAX_TITLES, NOT_PLAIN, readVersion, REPOSITORY, TITLE_LENGTH, VERSION_FILE } from './releases.ts';

const SOURCE = 'beeson-group/tycho';
export const WORKFLOW = '.github/workflows/talk-release.yml';
export const JOB = 'Write the command that publishes the installers';
const NONE = '0.0.0';
const TITLE = /^(\w+\([^)]*\btalk\b[^)]*\)!?: .+?)( \(#\d+\))?$/;
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const refuse = (reason) => {
  throw new Error(`Nothing was published: ${reason}`);
};

function checkRun(version, id, run) {
  const { event, path, head_sha } = JSON.parse(run('api', `repos/${SOURCE}/actions/runs/${id}`));
  const tagged = run('api', `repos/${SOURCE}/commits/refs/tags/talk-v${version}`, '--jq', '.sha');
  const ended = run('run', 'view', id, '--repo', SOURCE, '--json', 'jobs', '--jq', `.jobs[] | select(.name == "${JOB}") | .conclusion`);
  if (event !== 'push' || path !== WORKFLOW || head_sha !== tagged || ended !== 'success')
    refuse(`the run ${id} is not the finished run of a release that was started by the push of the tag talk-v${version}`);
}

function latestOf(run) {
  const tags = run('api', '--paginate', `repos/${REPOSITORY}/releases?per_page=100`, '--jq', '.[] | select((.prerelease or .draft) | not) | .tag_name');
  const versions = tags.split('\n').map((tag) => tag.replace(/^v/, ''));
  return versions.filter((version) => FULL_VERSION.test(version)).reduce((latest, version) => (isNewer(version, latest) ? version : latest), NONE);
}

function filesIn(folder, version) {
  const found = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const files = found.map((entry) => join(entry.parentPath, entry.name));
  const names = found.map((entry) => entry.name).toSorted();
  const expected = filesOf(version).toSorted();
  if (names.join() !== expected.join())
    refuse(`the files are ${names.join(', ') || 'missing'}, and a release of ${version} has the files ${expected.join(', ')}`);
  return files;
}

function templateOf(version, run) {
  const tag = `refs/tags/v${version}`;
  const tags = run('api', `repos/${REPOSITORY}/git/matching-refs/tags/v${version}`, '--jq', '.[].ref').split('\n');
  if (tags.includes(tag)) refuse(`the tag v${version} is in ${REPOSITORY} already`);
  const commit = run('api', `repos/${REPOSITORY}/commits/main`, '--jq', '.sha');
  const project = run('api', `repos/${REPOSITORY}/contents/project.json?ref=${commit}`, '--header', 'Accept: application/vnd.github.raw+json');
  const { themeVersion } = JSON.parse(project);
  if (themeVersion !== version) refuse(`the themeVersion of ${REPOSITORY} is ${themeVersion}, hence merge the pull request that sets it to ${version} first`);
  return commit;
}

const plain = (title) => [...title.replace(NOT_PLAIN, '')].slice(0, TITLE_LENGTH).join('');

function titlesOf(version, latest, run) {
  if (latest === NONE) return [];
  const between = `repos/${SOURCE}/compare/talk-v${latest}...talk-v${version}?per_page=100`;
  const titles = run('api', '--paginate', between, '--jq', '.commits[].commit.message | split("\\n")[0]').split('\n');
  return titles
    .flatMap((title) => TITLE.exec(title)?.[1] ?? [])
    .map(plain)
    .slice(-MAX_TITLES);
}

export function versionFile(version, titles, paths, date = new Date().toISOString()) {
  const about = paths.map((path) => {
    const content = readFileSync(path);
    return [basename(path), { size: content.length, sha256: createHash('sha256').update(content).digest('hex') }];
  });
  return JSON.stringify({ version, date, titles, files: Object.fromEntries(about) });
}

export function publish(version, id, run = gh) {
  if (!FULL_VERSION.test(version)) refuse(`${version} is not a version of three numbers, and the installed apps are offered only those`);
  checkRun(version, id, run);
  const latest = latestOf(run);
  if (!isNewer(version, latest)) refuse(`${version} is not higher than ${latest}, the latest release`);
  const commit = templateOf(version, run);
  const folder = mkdtempSync(join(tmpdir(), 'tycho-publish-'));
  try {
    run('run', 'download', id, '--repo', SOURCE, '--pattern', 'installer-*', '--dir', folder);
    const files = filesIn(folder, version);
    const about = join(folder, VERSION_FILE);
    const text = versionFile(version, titlesOf(version, latest, run), files);
    readVersion(text);
    writeFileSync(about, text);
    const notes = ['--title', `tycho.talk ${version}`, '--notes', `The app of tycho.talk ${version} for macOS and Windows.`];
    return run('release', 'create', `v${version}`, ...files, about, '--repo', REPOSITORY, '--target', commit, '--latest', ...notes);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [version, id] = process.argv.slice(2);
  try {
    process.stdout.write(`${publish(version, id)}\n`);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}
