import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { filesOf, macVersion, macVersionFile, REPOSITORY } from './releases.ts';

const SOURCE = 'beeson-group/tycho';
export const JOB = `Publish the installers as a release of ${REPOSITORY}`;
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const refuse = (reason) => {
  throw new Error(`Nothing was published: ${reason}`);
};

function filesIn(folder, version) {
  const found = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const files = found.map((entry) => join(entry.parentPath, entry.name));
  const names = found.map((entry) => entry.name).toSorted();
  const expected = filesOf(version).toSorted();
  if (names.join() !== expected.join()) refuse(`the files are ${names.join(', ') || 'missing'}, and a release of ${version} has the files ${expected.join(', ')}`);
  for (const arch of ['arm64', 'x64']) {
    const file = files.find((file) => basename(file) === macVersion(arch));
    if (readFileSync(file, 'utf8') !== macVersionFile(version, arch)) refuse(`${basename(file)} is not the file of ${version}`);
  }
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

export function publish(version, folder, run = gh) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) refuse(`${version} is not a version of three numbers, and the installed apps are offered only those`);
  const files = filesIn(folder, version);
  const commit = templateOf(version, run);
  const about = ['--title', `tycho.talk ${version}`, '--notes', `The app of tycho.talk ${version} for macOS and Windows.`];
  return run('release', 'create', `v${version}`, ...files, '--repo', REPOSITORY, '--target', commit, '--latest', ...about);
}

export function publishRun(version, id, run = gh) {
  const ended = run('run', 'view', id, '--repo', SOURCE, '--json', 'jobs', '--jq', `.jobs[] | select(.name == "${JOB}") | .conclusion`);
  if (ended !== 'success') refuse(`the run ${id} is not the finished run of a release`);
  const folder = mkdtempSync(join(tmpdir(), 'tycho-publish-'));
  try {
    run('run', 'download', id, '--repo', SOURCE, '--pattern', 'installer-*', '--dir', folder);
    return publish(version, folder, run);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [version, from] = process.argv.slice(2);
  try {
    process.stdout.write(`${/^\d+$/.test(from) ? publishRun(version, from) : publish(version, from)}\n`);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}
