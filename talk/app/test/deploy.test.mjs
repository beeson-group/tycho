import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deploy } from '../ops/deploy.mjs';
import { renderLaunchAgents } from '../ops/install-launchagents.mjs';
import { loadConfig } from '../server/config.ts';
import { resolveTheme } from '../server/themes.ts';

const SERVER = 'org.beeson.tycho-talk-server';
const BACKUP = 'org.beeson.tycho-talk-backup';
const CONVEX = 'org.beeson.tycho-talk-convex';

function scratch(t, name) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `talk-deploy-${name}-`)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function checkout(dir, version) {
  mkdirSync(join(dir, 'theme', 'vendor'), { recursive: true });
  mkdirSync(join(dir, 'brand'), { recursive: true });
  mkdirSync(join(dir, 'app', 'server'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }) + '\n');
  writeFileSync(join(dir, 'theme', 'beeson.css'), `/* ${version} */\n`);
  writeFileSync(join(dir, 'theme', 'vendor', 'reveal.js'), `${version}\n`);
  writeFileSync(join(dir, 'brand', 'logo.svg'), `<svg>${version}</svg>\n`);
  writeFileSync(join(dir, 'app', 'server', 'main.ts'), '');
  return dir;
}

function recorder(bin, name, log, body = '') {
  mkdirSync(bin, { recursive: true });
  const file = join(bin, name);
  writeFileSync(file, `#!/bin/sh\necho "$(pwd) ${name} $*" >> "${log}"\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

function snapshot(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  const walk = (d, rel) => {
    for (const entry of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = join(d, entry.name);
      const next = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(full, next);
      else out.push(`${next} ${statSync(full).mtimeMs} ${readFileSync(full, 'utf8')}`);
    }
  };
  walk(dir, '');
  return out;
}

async function healthServer(t, answer) {
  const server = createServer((req, res) => {
    const body = answer();
    if (body === null) {
      res.writeHead(503).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/api/health`;
}

const OLD_DECK = '<!doctype html>\n<section><div class="zone"><img src="media/a.png"></div><div data-figure="f"></div></section>\n';

function olderProject(dir, themeVersion, extra = {}) {
  const files = {
    'index.html': OLD_DECK,
    'media/a.png': 'png',
    'figures/f.tex': '\\begin{tikzpicture}\\end{tikzpicture}\n',
    'figures/f.js': 'window.f = 1;\n',
    'project.json': JSON.stringify({ kind: 'talk', themeVersion }) + '\n',
    ...extra,
  };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

async function setup(t, { previousVersion = '0.9.0-beta.2', version = '0.9.0-beta.3', loaded = [SERVER, BACKUP], env = '', answer, convexInstalled = false, names = ['tycho-talk-app', join('tycho-app', 'talk')], before = () => {} } = {}) {
  const root = scratch(t, 'run');
  await before(root);
  const previous = checkout(join(root, names[0]), previousVersion);
  const current = checkout(join(root, names[1]), version);
  mkdirSync(join(current, 'app'), { recursive: true });
  const dataDir = join(root, 'tycho-talk-data');
  mkdirSync(join(dataDir, 'projects', 'prj_1'), { recursive: true });
  writeFileSync(join(dataDir, 'store.json'), '{"users":[]}\n');
  olderProject(join(dataDir, 'projects', 'prj_1'), previousVersion);
  const envFile = join(root, 'server.env');
  writeFileSync(envFile, `TYCHO_TALK_INTERNAL_SECRET=very-secret-value\n${env}`);
  const agentsDir = join(root, 'LaunchAgents');
  mkdirSync(agentsDir);
  const old = renderLaunchAgents({ repoRoot: previous, dataDir, envFile, nodeBin: '/opt/homebrew/bin/node', convexBin: '/opt/convex/convex-local-backend', convex: convexInstalled });
  for (const [name, xml] of Object.entries(old)) writeFileSync(join(agentsDir, name), xml);
  const log = join(root, 'calls.log');
  writeFileSync(log, '');
  const loadedFile = join(root, 'loaded');
  writeFileSync(loadedFile, loaded.map((label) => `gui/${process.getuid()}/${label}\n`).join(''));
  const bin = join(root, 'bin');
  const npm = recorder(bin, 'npm', log);
  const release = join(dataDir, 'themes', previousVersion, 'theme', 'beeson.css');
  const launchctl = recorder(
    bin,
    'launchctl',
    log,
    `if [ "$1" = print ]; then grep -qx "$2" "${loadedFile}" || exit 113; fi\nif [ "$1" = bootout ] && [ ! -f "${release}" ]; then echo "release missing" >> "${log}"; fi\nif [ -f "${join(dataDir, 'projects', 'prj_1', 'figures', 'a.png')}" ]; then echo "prj_1 moved" >> "${log}"; fi\nif grep -q '"themeVersion": "${version}"' "${join(dataDir, 'store.json')}"; then echo "store pinned" >> "${log}"; fi`,
  );
  let served = previousVersion;
  const healthUrl = await healthServer(t, answer ?? (() => ({ ok: true, themeVersion: served })));
  const lines = [];
  const options = { checkout: current, dataDir, envFile, agentsDir, healthUrl, healthTimeoutMs: 2000, npm, launchctl, log: (line) => lines.push(line) };
  const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const run = async (extra = {}) => {
    served = version;
    lines.length = 0;
    return deploy({ ...options, ...extra });
  };
  return { root, previous, current, dataDir, envFile, agentsDir, log, calls, lines, run, themesDir: join(dataDir, 'themes') };
}

test('a deploy installs the theme of the previous version as a release before it reloads the agents', async (t) => {
  const s = await setup(t);
  assert.equal(await s.run(), 0, s.lines.join('\n'));
  const release = join(s.themesDir, '0.9.0-beta.2');
  assert.equal(readFileSync(join(release, 'theme', 'beeson.css'), 'utf8'), '/* 0.9.0-beta.2 */\n');
  assert.equal(readFileSync(join(release, 'theme', 'vendor', 'reveal.js'), 'utf8'), '0.9.0-beta.2\n');
  assert.equal(readFileSync(join(release, 'brand', 'logo.svg'), 'utf8'), '<svg>0.9.0-beta.2</svg>\n');
  assert.deepEqual(
    readdirSync(s.themesDir).filter((name) => name.startsWith('.')),
    [],
  );
  const calls = s.calls();
  assert.ok(!calls.includes('release missing'));
  const firstBootout = calls.findIndex((c) => c.includes('launchctl bootout'));
  assert.ok(firstBootout > 0);
  const npmCalls = calls.filter((c) => c.includes(' npm '));
  assert.deepEqual(npmCalls, [
    `${s.current} npm ci`,
    `${s.current} npm run vendor`,
    `${s.current} npm run build`,
    `${join(s.current, 'app')} npm ci`,
    `${join(s.current, 'app')} npm run build`,
  ]);
  assert.ok(calls.indexOf(npmCalls.at(-1)) < firstBootout);
  const server = readFileSync(join(s.agentsDir, `${SERVER}.plist`), 'utf8');
  assert.match(server, new RegExp(`<string>${join(s.current, 'app', 'server', 'main.ts')}</string>`));
  assert.match(server, /<string>\/opt\/homebrew\/bin\/node<\/string>/);
  assert.ok(s.lines.some((line) => line.includes('0.9.0-beta.3')));
  assert.ok(!s.lines.join('\n').includes('very-secret-value'));
  assert.equal(readFileSync(s.envFile, 'utf8'), 'TYCHO_TALK_INTERNAL_SECRET=very-secret-value\n');
});

test('an existing release is not overwritten', async (t) => {
  const s = await setup(t);
  const release = join(s.themesDir, '0.9.0-beta.2');
  mkdirSync(join(release, 'theme'), { recursive: true });
  writeFileSync(join(release, 'theme', 'beeson.css'), 'kept\n');
  assert.equal(await s.run(), 0, s.lines.join('\n'));
  assert.equal(readFileSync(join(release, 'theme', 'beeson.css'), 'utf8'), 'kept\n');
  assert.equal(existsSync(join(release, 'brand')), false);
});

test('a dry run prints every step and writes nothing', async (t) => {
  const s = await setup(t);
  const before = [snapshot(s.agentsDir), snapshot(s.dataDir), snapshot(s.previous), snapshot(s.current)];
  assert.equal(await s.run({ dryRun: true }), 0, s.lines.join('\n'));
  assert.deepEqual([snapshot(s.agentsDir), snapshot(s.dataDir), snapshot(s.previous), snapshot(s.current)], before);
  assert.equal(existsSync(s.themesDir), false);
  assert.deepEqual(
    s.calls().filter((c) => !c.includes('launchctl print')),
    [],
  );
  for (const word of ['release', 'npm ci', 'LaunchAgents', 'bootout', '/api/health'])
    assert.ok(
      s.lines.some((line) => line.includes(word)),
      word,
    );
});

test('a deploy stops when the env file points the server into the previous checkout', async (t) => {
  for (const name of ['TYCHO_TALK_REPO_ROOT', 'TYCHO_TALK_WEB_DIST']) {
    const s = await setup(t, { env: `${name}=PREVIOUS/app/web/dist\n` });
    writeFileSync(s.envFile, readFileSync(s.envFile, 'utf8').replace('PREVIOUS', s.previous));
    const plists = snapshot(s.agentsDir);
    assert.notEqual(await s.run(), 0);
    assert.match(s.lines.join('\n'), new RegExp(`${name} .*previous checkout`));
    assert.ok(!s.lines.join('\n').includes('very-secret-value'));
    assert.deepEqual(s.calls(), []);
    assert.deepEqual(snapshot(s.agentsDir), plists);
    assert.equal(existsSync(s.themesDir), false);
  }
});

test('a deploy keeps the LaunchAgent of Convex, with its program, on a server whose settings file sets TYCHO_TALK_CONVEX_URL', async (t) => {
  const s = await setup(t, { loaded: [SERVER, BACKUP, CONVEX], convexInstalled: true, env: 'TYCHO_TALK_CONVEX_URL=http://127.0.0.1:3210\n' });
  assert.equal(await s.run(), 0, s.lines.join('\n'));
  const xml = readFileSync(join(s.agentsDir, `${CONVEX}.plist`), 'utf8');
  assert.match(xml, /<string>\/opt\/convex\/convex-local-backend<\/string>/);
  assert.doesNotMatch(s.lines.join('\n'), /Removing the LaunchAgent/);
});

test('a failed health check puts the removed LaunchAgent of Convex back and loads it again', async (t) => {
  const s = await setup(t, { loaded: [SERVER, BACKUP, CONVEX], convexInstalled: true, answer: () => ({ ok: true, themeVersion: '0.9.0-beta.2' }) });
  const plists = snapshot(s.agentsDir).map((line) => line.replace(/ [\d.]+ /, ' '));
  assert.notEqual(await s.run(), 0);
  assert.deepEqual(
    snapshot(s.agentsDir).map((line) => line.replace(/ [\d.]+ /, ' ')),
    plists,
  );
  const uid = process.getuid();
  const convexCalls = s.calls().filter((c) => c.includes(CONVEX) && !c.includes('print'));
  assert.deepEqual(convexCalls, [
    `${process.cwd()} launchctl bootout gui/${uid}/${CONVEX}`,
    `${process.cwd()} launchctl bootout gui/${uid}/${CONVEX}`,
    `${process.cwd()} launchctl bootstrap gui/${uid} ${join(s.agentsDir, `${CONVEX}.plist`)}`,
  ]);
});

test('a failed health check writes the agents of the previous checkout back and exits nonzero', async (t) => {
  const s = await setup(t, { answer: () => ({ ok: true, themeVersion: '0.9.0-beta.2' }) });
  const plists = snapshot(s.agentsDir).map((line) => line.replace(/ [\d.]+ /, ' '));
  assert.notEqual(await s.run(), 0);
  assert.deepEqual(
    snapshot(s.agentsDir).map((line) => line.replace(/ [\d.]+ /, ' ')),
    plists,
  );
  const uid = process.getuid();
  const bootstraps = s.calls().filter((c) => c.includes('bootstrap'));
  assert.equal(bootstraps.filter((c) => c.endsWith(`${SERVER}.plist`)).length, 2);
  assert.deepEqual(bootstraps.at(-1), `${process.cwd()} launchctl bootstrap gui/${uid} ${join(s.agentsDir, `${BACKUP}.plist`)}`);
  assert.match(s.lines.join('\n'), /0\.9\.0-beta\.2/);
  assert.match(s.lines.join('\n'), /previous checkout/);
});

test('a project pinned to the previous version resolves to the installed release after a deploy', async (t) => {
  const s = await setup(t);
  const config = loadConfig({ TYCHO_TALK_DEV_AUTH: '1' }, { repoRoot: s.current, dataDir: s.dataDir });
  assert.throws(() => resolveTheme(config, '0.9.0-beta.2'), /not installed/);
  assert.equal(await s.run(), 0, s.lines.join('\n'));
  const resolved = resolveTheme(config, '0.9.0-beta.2');
  assert.equal(resolved.version, '0.9.0-beta.2');
  assert.equal(resolved.overlays.theme, realpathSync(join(s.themesDir, '0.9.0-beta.2', 'theme')));
  assert.equal(resolved.overlays.brand, realpathSync(join(s.themesDir, '0.9.0-beta.2', 'brand')));
  assert.equal(config.currentThemeVersion, '0.9.0-beta.3');
});

test('a deploy stops when its data folder or its settings file is not the one of the installed LaunchAgent of the server', async (t) => {
  const s = await setup(t);
  const plists = snapshot(s.agentsDir);
  const otherEnv = join(s.root, 'other.env');
  writeFileSync(otherEnv, '');
  for (const [extra, flag] of [
    [{ dataDir: join(s.root, 'other-data') }, '--data-dir'],
    [{ envFile: otherEnv }, '--env-file'],
  ]) {
    assert.notEqual(await s.run(extra), 0);
    assert.ok(s.lines.join('\n').includes(flag), s.lines.join('\n'));
    assert.deepEqual(s.calls(), []);
    assert.deepEqual(snapshot(s.agentsDir), plists);
    assert.equal(existsSync(s.themesDir), false);
    assert.equal(existsSync(join(s.root, 'other-data')), false);
  }
});

test('a release that an interrupted deploy had moved aside is put back and not installed again', async (t) => {
  const s = await setup(t);
  const aside = join(s.themesDir, '.0.9.0-beta.2.replaced');
  mkdirSync(join(aside, 'theme'), { recursive: true });
  writeFileSync(join(aside, 'theme', 'beeson.css'), '/* moved aside */\n');
  assert.equal(await s.run({ dryRun: true }), 0, s.lines.join('\n'));
  assert.ok(s.lines.some((line) => line.startsWith('Release 0.9.0-beta.2 is installed')) && !s.lines.some((line) => line.includes('as release 0.9.0-beta.2')), s.lines.join('\n'));
  assert.equal(existsSync(aside), true);
  assert.equal(await s.run(), 0, s.lines.join('\n'));
  assert.equal(readFileSync(join(s.themesDir, '0.9.0-beta.2', 'theme', 'beeson.css'), 'utf8'), '/* moved aside */\n');
  assert.equal(existsSync(aside), false);
});

const project = (s, id = 'prj_1') => join(s.dataDir, 'projects', id);

test('a dry run prints the move of each project and changes nothing', async (t) => {
  const s = await setup(t);
  const before = snapshot(s.dataDir);
  assert.equal(await s.run({ dryRun: true }), 0, s.lines.join('\n'));
  assert.deepEqual(snapshot(s.dataDir), before);
  for (const move of ['media/a.png → figures/a.png', 'figures/f.js → tikz/f.js'])
    assert.ok(
      s.lines.some((line) => line.trim() === move),
      s.lines.join('\n'),
    );
});

test('a deploy moves each project into the layout while the server is stopped, and sets the theme version of a moved project', async (t) => {
  const s = await setup(t);
  assert.equal(await s.run(), 0, s.lines.join('\n'));
  const calls = s.calls();
  const bootout = calls.findIndex((c) => c.endsWith(`launchctl bootout gui/${process.getuid()}/${SERVER}`));
  const bootstrap = calls.findIndex((c) => c.endsWith(`${SERVER}.plist`) && c.includes('launchctl bootstrap'));
  assert.ok(bootout >= 0 && bootstrap > bootout, calls.join('\n'));
  assert.ok(!calls.slice(0, bootout + 2).includes('prj_1 moved'), calls.join('\n'));
  assert.equal(calls[bootstrap + 1], 'prj_1 moved', calls.join('\n'));
  const dir = project(s);
  assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), OLD_DECK.replace('media/a.png', 'figures/a.png').replace('"zone"', '"figure-box"'));
  for (const rel of ['figures/a.png', 'tikz/f.tex', 'tikz/f.js']) assert.equal(existsSync(join(dir, rel)), true, rel);
  for (const rel of ['media', 'figures/f.tex']) assert.equal(existsSync(join(dir, rel)), false, rel);
  assert.equal(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).themeVersion, '0.9.0-beta.3');
});

test('a project whose move fails is left as it was, and the deploy moves the others', async (t) => {
  const s = await setup(t);
  const broken = olderProject(project(s, 'prj_2'), '0.9.0-beta.2', { videos: 'a file where a folder goes', 'media/clip.mp4': 'mp4' });
  const before = snapshot(broken);
  assert.equal(await s.run(), 0, s.lines.join('\n'));
  assert.deepEqual(snapshot(broken), before);
  assert.ok(s.lines.some((line) => line.startsWith('prj_2 was left as it was')), s.lines.join('\n'));
  assert.equal(existsSync(join(project(s), 'figures', 'a.png')), true);
});

function stored(s, versions) {
  const file = join(s.dataDir, 'store.json');
  const record = { kind: 'talk', ownerId: 'usr_1', showLinkEnabled: false, sizeBytes: 0, archived: false, createdAt: 1, updatedAt: 1 };
  const projects = Object.entries(versions).map(([id, themeVersion]) => ({ id, slug: id, title: id, themeVersion, ...record }));
  writeFileSync(file, JSON.stringify({ users: [], projects }, null, 2) + '\n');
  return () => Object.fromEntries(JSON.parse(readFileSync(file, 'utf8')).projects.map((p) => [p.id, `${p.themeVersion} ${p.updatedAt}`]));
}

test('a dry run leaves the theme versions in the store as they were', async (t) => {
  const s = await setup(t);
  const versions = stored(s, { prj_1: '0.9.0-beta.2' });
  const before = snapshot(s.dataDir);
  assert.equal(await s.run({ dryRun: true }), 0, s.lines.join('\n'));
  assert.deepEqual(snapshot(s.dataDir), before);
  assert.deepEqual(versions(), { prj_1: '0.9.0-beta.2 1' });
});

test('a failed health check puts the theme versions in the store back, for the previous checkout to serve', async (t) => {
  const s = await setup(t, { answer: () => ({ ok: true, themeVersion: '0.9.0-beta.2' }) });
  const versions = stored(s, { prj_1: '0.9.0-beta.2' });
  assert.notEqual(await s.run(), 0);
  assert.deepEqual(versions(), { prj_1: '0.9.0-beta.2 1' });
  assert.ok(s.calls().includes('store pinned'), s.calls().join('\n'));
});

const CLONES = ['tycho-app-main-00000000a', 'tycho-app-main-00000000b'].map((name) => join(name, 'talk'));
const OLDER = [
  'tycho-app-main-000000001',
  'tycho-app-main-000000002',
  'tycho-app-main-000000003',
  'tycho-app-main-000000004',
  'tycho-app',
  'tycho-app-main-notes',
  'tycho-app-main-000000005',
  'tycho-app-main-000000006',
  'tycho-app-main-000000007',
  'tycho-app-main-000000008',
];

async function olderClones(root) {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
  const git = (cwd, ...args) => execFileSync('git', [...identity, ...args], { cwd, stdio: 'ignore' });
  const origin = join(root, 'origin');
  checkout(join(origin, 'talk'), '0.9.0-beta.1');
  writeFileSync(join(origin, 'talk', '.gitignore'), 'app/.data/\n');
  git(origin, 'init', '-b', 'main');
  git(origin, 'add', '.');
  git(origin, 'commit', '-m', 'first');
  for (const name of OLDER) git(root, 'clone', origin, name);
  writeFileSync(join(root, OLDER[0], 'deploy.log'), 'the log of a deploy\n');
  writeFileSync(join(root, OLDER[1], 'talk', 'brand', 'logo.svg'), 'changed\n');
  git(join(root, OLDER[2]), 'commit', '--allow-empty', '-m', 'not on the remote');
  mkdirSync(join(root, OLDER[6], 'talk', 'app', '.data'));
  writeFileSync(join(root, OLDER[6], 'talk', 'app', '.data', 'store.json'), '{"users":[]}\n');
  git(join(root, OLDER[7]), 'checkout', '--detach');
  git(join(root, OLDER[7]), 'commit', '--allow-empty', '-m', 'only on a tag');
  git(join(root, OLDER[7]), 'tag', 'kept');
  git(join(root, OLDER[7]), 'checkout', 'main');
  await new Promise((done) => setTimeout(done, 20));
}

test('a deploy removes the checkouts before the previous one, and keeps changed ones, ones with talks, ones the server reads, its own two, a newer one, and every other folder', async (t) => {
  const env = `TYCHO_TALK_REPO_ROOT=${join('..', '..', OLDER[8], 'talk')}\nTYCHO_TALK_WEB_DIST=${join('..', '..', OLDER[9], 'talk', 'app', 'web', 'dist')}\n`;
  const s = await setup(t, { names: CLONES, before: olderClones, env });
  const newer = 'tycho-app-main-00000000c';
  execFileSync('git', ['clone', join(s.root, 'origin'), newer], { cwd: s.root, stdio: 'ignore' });
  const folders = () => readdirSync(s.root).filter((name) => name.startsWith('tycho-app'));
  const all = folders();
  const removed = [OLDER[0], OLDER[3]];
  assert.equal(await s.run({ dryRun: true }), 0, s.lines.join('\n'));
  assert.deepEqual(
    s.lines.filter((line) => line.startsWith('Would remove')),
    removed.map((name) => `Would remove the older checkout ${join(s.root, name)}`),
  );
  assert.deepEqual(folders(), all);
  assert.equal(await s.run(), 0, s.lines.join('\n'));
  assert.deepEqual(
    folders(),
    all.filter((name) => !removed.includes(name)),
  );
  const reasons = [
    [OLDER[1], 'it has changes that are not committed'],
    [OLDER[2], 'it has commits that are not on the remote'],
    [OLDER[6], 'it has talks in talk/app/.data'],
    [OLDER[7], 'it has commits that are not on the remote'],
    [OLDER[8], 'the server reads its data, its settings, or its files from it'],
    [OLDER[9], 'the server reads its data, its settings, or its files from it'],
  ];
  assert.deepEqual(
    s.lines.filter((line) => line.startsWith('Keeping')),
    reasons.map(([name, reason]) => `Keeping the older checkout ${join(s.root, name)}, since ${reason}`),
  );
});

test('a deploy neither removes a checkout nor goes back to the previous one once another deploy has changed the LaunchAgent of the server', async (t) => {
  for (const { themeVersion, status } of [
    { themeVersion: '0.9.0-beta.3', status: 0 },
    { themeVersion: '0.9.0-beta.1', status: 1 },
  ]) {
    let other = () => {};
    const answer = () => {
      other();
      return { ok: true, themeVersion };
    };
    const s = await setup(t, { names: CLONES, before: olderClones, answer });
    const plist = `${SERVER}.plist`;
    const xml = renderLaunchAgents({ repoRoot: join(s.root, OLDER[3], 'talk'), dataDir: s.dataDir, envFile: s.envFile })[plist];
    other = () => writeFileSync(join(s.agentsDir, plist), xml);
    const before = readdirSync(s.root);
    assert.equal(await s.run({ healthTimeoutMs: 100 }), status, s.lines.join('\n'));
    assert.deepEqual(readdirSync(s.root), before);
    assert.equal(readFileSync(join(s.agentsDir, plist), 'utf8'), xml);
  }
});

test('no checkout is removed after a failed health check, or when no health check was made', async (t) => {
  for (const options of [{ answer: () => null }, { loaded: [BACKUP] }]) {
    const s = await setup(t, { names: CLONES, before: olderClones, ...options });
    const before = readdirSync(s.root);
    await s.run({ healthTimeoutMs: 100 });
    assert.deepEqual(readdirSync(s.root), before);
  }
});
