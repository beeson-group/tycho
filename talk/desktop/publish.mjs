import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileIn, filesOf, FULL_VERSION, isNewer, MAX_TITLES, NOT_PLAIN, readVersion, REPOSITORY, TITLE_LENGTH, VERSION_FILE, VERSION_FILE_BYTES } from './releases.ts';

const SOURCE = 'beeson-group/tycho';
export const WORKFLOW = '.github/workflows/talk-release.yml';
export const JOB = 'Write the command that publishes the installers';
const NONE = '0.0.0';
const TITLE = /^(\w+\([^)]*\btalk\b[^)]*\)!?: .+?)( \(#\d+\))?$/;
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const headOfCheckout = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim();
const refuse = (reason) => {
  throw new Error(`Nothing was written: ${reason}`);
};

function checkRun(version, id, run, head) {
  const { event, path, head_sha } = JSON.parse(run('api', `repos/${SOURCE}/actions/runs/${id}`));
  const tagged = run('api', `repos/${SOURCE}/commits/refs/tags/talk-v${version}`, '--jq', '.sha');
  const ended = run('run', 'view', id, '--repo', SOURCE, '--json', 'jobs', '--jq', `.jobs[] | select(.name == "${JOB}") | .conclusion`);
  if (event !== 'push' || path !== WORKFLOW || head_sha !== tagged || ended !== 'success')
    refuse(`the run ${id} is not the finished run of a release that was started by the push of the tag talk-v${version}`);
  if (head !== tagged) refuse(`this checkout is at ${head}, and the tag talk-v${version} is at ${tagged}`);
  const place = run('api', `repos/${SOURCE}/compare/main...${tagged}?per_page=1`, '--jq', '.status');
  if (place !== 'behind' && place !== 'identical') refuse(`the commit ${tagged} of the tag talk-v${version} is not on main`);
}

const ABOUT_RELEASE = '{ tag_name, draft, prerelease, html_url, names: [.assets[].name] }';
function releasesOf(run) {
  const lines = run('api', '--paginate', `repos/${REPOSITORY}/releases?per_page=100`, '--jq', `.[] | ${ABOUT_RELEASE} | @json`);
  return lines.split('\n').flatMap((line) => (line ? [JSON.parse(line)] : []));
}

function latestOf(releases) {
  const versions = releases.flatMap(({ tag_name, draft, prerelease }) => (draft || prerelease ? [] : [tag_name.replace(/^v/, '')]));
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
  const commit = run('api', `repos/${REPOSITORY}/commits/${tags.includes(tag) ? tag : 'main'}`, '--jq', '.sha');
  const project = run('api', `repos/${REPOSITORY}/contents/project.json?ref=${commit}`, '--header', 'Accept: application/vnd.github.raw+json');
  const { themeVersion } = JSON.parse(project);
  if (themeVersion !== version) refuse(`the themeVersion at the commit ${commit} of ${REPOSITORY} is ${themeVersion}, and it has to be ${version}`);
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

export function prepare(version, id, { run = gh, head = headOfCheckout() } = {}) {
  if (!FULL_VERSION.test(version)) refuse(`${version} is not a version of three numbers, and the installed apps are offered only those`);
  checkRun(version, id, run, head);
  const tag = `v${version}`;
  const releases = releasesOf(run);
  const [made, others] = [releases.filter(({ tag_name }) => tag_name === tag), releases.filter(({ tag_name }) => tag_name !== tag)];
  const draft = made.find((release) => release.draft);
  if (draft) refuse(`a draft of ${tag} is in ${REPOSITORY} already: ${draft.html_url}`);
  const released = made.find(({ names }) => names.includes(VERSION_FILE));
  if (released) refuse(`${tag} is released already: ${released.html_url}`);
  const latest = latestOf(others);
  if (!isNewer(version, latest)) refuse(`${version} is not higher than ${latest}, the latest release`);
  const commit = templateOf(version, run);
  const folder = mkdtempSync(join(tmpdir(), 'tycho-publish-'));
  let isKept = false;
  try {
    run('run', 'download', id, '--repo', SOURCE, '--pattern', 'installer-*', '--dir', folder);
    const files = filesIn(folder, version);
    const about = join(folder, VERSION_FILE);
    const titles = titlesOf(version, latest, run);
    const text = versionFile(version, titles, files);
    const bytes = Buffer.byteLength(text);
    if (bytes > VERSION_FILE_BYTES) refuse(`${VERSION_FILE} has ${bytes} bytes, and the installed apps read ${VERSION_FILE_BYTES}`);
    const { files: entries } = readVersion(text);
    for (const name of filesOf(version)) fileIn(entries, name);
    writeFileSync(about, text);
    const sizes = [...files, about].map((path) => `${basename(path)}: ${statSync(path).size} bytes`);
    const contents = [`${tag} at the commit ${commit}`, '', ...sizes, '', ...titles, ''];
    const publish = `gh release edit ${tag} --repo ${REPOSITORY} --prerelease=false --draft=false --latest`;
    if (made.length) {
      isKept = true;
      const upload = `gh release upload ${tag} ${files.map((path) => `"${path}"`).join(' ')} --repo ${REPOSITORY} --clobber`;
      const uploadLast = `gh release upload ${tag} "${about}" --repo ${REPOSITORY}`;
      const heading = `The release ${made[0].html_url} does not have the files of the app. They are added with the command at the end.`;
      return [heading, '', ...contents, `${upload} && ${uploadLast} && ${publish}`].join('\n');
    }
    const notes = ['--title', `tycho.talk ${version}`, '--notes', `The app of tycho.talk ${version} for macOS and Windows.`];
    const address = run('release', 'create', tag, ...files, about, '--repo', REPOSITORY, '--target', commit, '--draft', ...notes);
    return [`The draft is ${address}. It is published with the command at the end.`, '', ...contents, publish].join('\n');
  } finally {
    if (!isKept) rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [version, id] = process.argv.slice(2);
  try {
    process.stdout.write(`${prepare(version, id)}\n`);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}
