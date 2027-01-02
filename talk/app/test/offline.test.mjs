import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loginCommand, mergeThree, openProjectCommand, safeRel, sameName, syncProjectCommand } from '../cli/tycho-talk.mjs';
import { sameName as serverSameName } from '../../src/edit/http.ts';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(REPO_ROOT, 'app', 'cli', 'tycho-talk.mjs');

const send = (base, cookie, path, body) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { Cookie: cookie, Origin: base, 'x-slides-app': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

let root;
let srv;
let cookie;
let env;
let count = 0;

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'slides-offline-test-'));
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir: join(root, 'data'), repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, adminLogins: ['cv'], allowLocalGitRemotes: true });
  srv = await startAppServer(config, { log: () => {} });
  const res = await send(srv.url, '', '/api/auth/dev-login', { login: 'cv', name: 'Claudio Vestini' });
  cookie = res.headers.get('set-cookie').split(';')[0];
  const { token } = await (await send(srv.url, cookie, '/api/auth/cli-tokens', { name: 'Laptop' })).json();
  env = { ...process.env, TYCHO_TALK_CLI_CONFIG: join(root, 'credentials.json'), TYCHO_TALK_CLI_TOKEN: '' };
  await loginCommand({ serverUrl: srv.url, token }, env);
});

after(async () => {
  await srv?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function makeProject(linked, template = 'blank') {
  const created = await send(srv.url, cookie, '/api/projects', { title: `Offline Talk ${++count}`, template });
  const { project } = await created.json();
  let remote = null;
  if (linked) {
    remote = join(root, `remote-${count}.git`);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    assert.equal((await send(srv.url, cookie, `/api/projects/${project.id}/git/link`, { repo: remote, branch: 'main' })).status, 200);
    assert.equal((await send(srv.url, cookie, `/api/projects/${project.id}/git/commit`, { message: 'Start', sync: true })).status, 200);
  }
  const session = await srv.pool.get(project.id, project.slug, project.themeVersion);
  const dir = join(root, `local-${count}`);
  const opened = await openProjectCommand(project.slug, dir, env);
  return { project, session, dir, remote, opened };
}

const edit = (session, from, to) => {
  const at = session.authority.text.indexOf(from);
  assert.ok(at >= 0, from);
  session.authority.enter([{ start: at, end: at + from.length, text: to }], 'test');
};

test('a three-way merge keeps every byte outside the edited lines, and refuses two edits of one line', () => {
  const base = '<section>\r\n<h2>One</h2>\r\n<p>Alpha</p>\r\n<p>Beta</p>\r\n</section>\r\n';
  const ours = base.replace('Alpha', 'Alpha mine');
  const theirs = base.replace('Beta', 'Beta theirs');
  assert.equal(mergeThree(base, ours, theirs), base.replace('Alpha', 'Alpha mine').replace('Beta', 'Beta theirs'));
  assert.equal(mergeThree(base, ours, ours), ours);
  assert.equal(mergeThree(base, ours, base), ours);
  assert.equal(mergeThree(base, base, theirs), theirs);
  assert.equal(mergeThree(base, base.replace('Alpha', 'A1'), base.replace('Alpha', 'A2')), null);
  assert.equal(mergeThree(base, base.replace('</section>', '<p>x</p>\r\n</section>'), base.replace('</section>', '<p>y</p>\r\n</section>')), null);
  assert.equal(mergeThree('a\nb\nc\nd', 'a\nB\nc\nd', 'a\nb\nc'), 'a\nB\nc');
  assert.equal(mergeThree('a\nb\nc\n', 'x\na\nb\nc\n', 'a\nb\n'), 'x\na\nb\n');
});

test('a sync after a plain mv renames the file in the app and changes the references on both sides', async () => {
  const { session, dir, project } = await makeProject(false);
  const served = srv.pool.projectDir(project.id);
  const PNG = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
  const put = (rel, bytes) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), bytes);
  };
  const read = (rel) => readFileSync(join(dir, rel), 'utf8');
  const quiet = async () => {
    const again = await syncProjectCommand(dir, env);
    assert.deepEqual([again.uploaded, again.downloaded, again.removed, again.renamed, again.conflicts], [[], [], [], [], []]);
  };
  const names = (figure, folder) => read('index.html').replace(/(<\/section>)(?![\s\S]*<\/section>)/, `<img src="figures/${figure}.png" alt="figures/a.png"><iframe data-src="src/tycho/${folder}/h.html"></iframe>$1`);
  const deck = names('b', 'new');
  put('index.html', names('a', 'old'));
  put('figures/a.png', PNG);
  put('figures/same.png', 'same');
  put('figures/twin.png', 'same');
  put('src/tycho/old/h.html', '<p>h</p>');
  put('src/tycho/old/h.js', '');
  put('src/look.css', 'p { background: url(../figures/a.png) }\n');
  await syncProjectCommand(dir, env);
  await quiet();

  renameSync(join(dir, 'figures/a.png'), join(dir, 'figures/b.png'));
  renameSync(join(dir, 'src/tycho/old'), join(dir, 'src/tycho/new'));
  renameSync(join(dir, 'figures/same.png'), join(dir, 'figures/one.png'));
  renameSync(join(dir, 'figures/twin.png'), join(dir, 'figures/two.png'));
  put('src/look.css', `${read('src/look.css')}h2 { color: red }\n`);
  edit(session, '</title>', ' edited</title>');
  const moved = await syncProjectCommand(dir, env);
  assert.deepEqual(moved.renamed.map(({ from, to }) => [from, to]).sort(), [
    ['figures/a.png', 'figures/b.png'],
    ['src/tycho/old', 'src/tycho/new'],
  ]);
  assert.deepEqual(moved.conflicts, []);
  assert.equal(read('index.html'), deck.replace('</title>', ' edited</title>'));
  assert.equal(session.authority.text, read('index.html'));
  assert.equal(read('src/look.css'), 'p { background: url(../figures/b.png) }\nh2 { color: red }\n');
  for (const root of [dir, served]) {
    assert.deepEqual(['figures/a.png', 'figures/b.png', 'src/tycho/old/h.html', 'src/tycho/new/h.html', 'src/tycho/new/h.js'].map((rel) => existsSync(join(root, rel))), [false, true, false, true, true]);
    assert.equal(readFileSync(join(root, 'src/look.css'), 'utf8'), read('src/look.css'));
  }
  await quiet();
});

test('a sync keeps the local edits of a script and a style sheet in which the app renamed a file, and names each rename that it does not follow', async () => {
  const { dir, project } = await makeProject(false);
  const files = { 'figures/a.png': 'a', 'figures/c.png': 'c', 'tikz/ring.tex': 'x', 'src/plot.py': "save('figures/a.png')\n\n\nprint(1)\n", 'src/look.css': 'p { background: url(../figures/a.png) }\n\n\nh1 { color: red }\n' };
  for (const [rel, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), bytes);
  }
  const read = (rel) => readFileSync(join(dir, rel), 'utf8');
  await syncProjectCommand(dir, env);
  const [plot, look] = [files['src/plot.py'].replace('print(1)', 'print(2)'), files['src/look.css'].replace('red', 'blue')];
  writeFileSync(join(dir, 'src/plot.py'), plot);
  writeFileSync(join(dir, 'src/look.css'), look);
  assert.equal((await send(srv.url, cookie, `/api/projects/${project.id}/files-rename`, { from: 'figures/a.png', to: 'figures/b.png' })).status, 200);
  assert.deepEqual((await syncProjectCommand(dir, env)).conflicts, []);
  assert.deepEqual([read('src/plot.py'), read('src/look.css')], [plot.replace('a.png', 'b.png'), look.replace('a.png', 'b.png')]);

  writeFileSync(join(srv.pool.projectDir(project.id), 'tikz/halo.js'), 'kept');
  renameSync(join(dir, 'tikz/ring.tex'), join(dir, 'tikz/halo.tex'));
  renameSync(join(dir, 'figures/c.png'), join(dir, 'figures/d.png'));
  writeFileSync(join(dir, 'figures/d.png'), 'edited');
  const told = await new Promise((done, fail) => execFile(process.execPath, [CLI, 'sync', dir], { env, encoding: 'utf8' }, (e, stdout, stderr) => (e ? fail(e) : done(stderr))));
  assert.match(told, /^figures\/c\.png was not renamed to figures\/d\.png: .*$/m);
  assert.match(told, /^tikz\/ring\.tex was not renamed to tikz\/halo\.tex: tikz\/halo\.js exists$/m);
  assert.deepEqual(['figures/c.png', 'figures/d.png', 'tikz/ring.tex', 'tikz/halo.tex'].map((rel) => existsSync(join(dir, rel))), [true, true, true, true]);
});

test('the sync tool compares names as the server does, and refuses owned files, files that agents and tools obey, and short names', () => {
  for (const name of ['AGENTS.md', 'agents.md', 'AGENTſ.md', 'Theme', 'ﬁgures', 'Straße', 'İndex.html', 'café', 'cafe\u0301', 'K', 'ǅ', 'ΣΑΣ', 'σας', '']) assert.equal(sameName(name), serverSameName(name), name);
  const refused = [
    'agents.md',
    'AGENTſ.md',
    'Agents.MD',
    'AGENTS\u200b.md',
    'Theme/edit.mjs',
    'THEME/edit.mjs',
    'tHeMe/beeson.css',
    'BRAND/logo.svg',
    'Check/a.png',
    'TEX.js',
    'Project.JSON',
    'Styles/Beeson-TikZ.sty',
    'CLAUDE.md',
    'claude.local.md',
    'GEMINI.md',
    'AGENTS.override.md',
    'figures/AGENTS.md',
    'media/sub/Claude.md',
    'package.json',
    'demo/Package.JSON',
    'CLAUDE~1/settings.local.json',
    'GIT~1/config',
    'media/SLIDES~1/x.txt',
    'CLAUDE.md::$DATA',
    'media/a.png:zone',
    'node_moduleſ/x.js',
  ];
  for (const rel of refused) assert.throws(() => safeRel(rel), undefined, rel);
  for (const rel of ['index.html', 'media/notes~draft.txt', 'demo/figures.py', 'figures/agents.png', 'media/package.json.txt', 'styles/other.sty']) assert.equal(safeRel(rel), rel);
});

test('sync writes no owned or obeyed file that an editor plants, and uploads no local folder that only the project names', async () => {
  const { project, dir } = await makeProject(false);
  const served = srv.pool.projectDir(project.id);
  const agents = readFileSync(join(dir, 'AGENTS.md'));
  const editCommand = readFileSync(join(dir, 'theme', 'edit.mjs'));
  mkdirSync(join(dir, 'notes'));
  writeFileSync(join(dir, 'notes', 'private.txt'), 'mine\n');
  for (const rel of ['agents.md', 'AGENTſ.md', 'Theme/edit.mjs', 'CLAUDE.md', 'figures/AGENTS.md', 'package.json', 'notes/a.txt']) {
    mkdirSync(dirname(join(served, rel)), { recursive: true });
    writeFileSync(join(served, rel), 'planted\n');
  }
  const synced = await syncProjectCommand(dir, env);
  assert.deepEqual([synced.uploaded, synced.downloaded], [[], ['notes/a.txt']]);
  assert.ok(readFileSync(join(dir, 'AGENTS.md')).equals(agents));
  assert.ok(readFileSync(join(dir, 'theme', 'edit.mjs')).equals(editCommand));
  for (const rel of ['CLAUDE.md', 'figures/AGENTS.md', 'package.json']) assert.equal(existsSync(join(dir, rel)), false, rel);
  const again = await syncProjectCommand(dir, env);
  assert.deepEqual([again.uploaded, again.downloaded], [[], []]);
  assert.equal(existsSync(join(served, 'notes', 'private.txt')), false);
});

test('sync uploads the new files of the layout, keeps syncing the files the server has, and names each new file that it leaves out, with a whole folder once and its count', async () => {
  const { project, dir } = await makeProject(false);
  const served = srv.pool.projectDir(project.id);
  const plant = (root, rel, text = `${rel}\n`) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  plant(served, 'extras/known.txt');
  await syncProjectCommand(dir, env);
  const folders = readdirSync(dir).filter((name) => !name.includes('.') && !['brand', 'styles', 'theme'].includes(name));
  assert.deepEqual(folders.sort(), ['data', 'extras', 'figures', 'src', 'tikz', 'videos']);
  plant(dir, 'extras/known.txt', 'changed\n');
  plant(dir, 'index.html', `${readFileSync(join(dir, 'index.html'), 'utf8')}\n`);
  const content = [
    'data/c.csv',
    'extras/known.txt',
    'figures/a.png',
    'figures/logos/b.svg',
    'index.html',
    'src/demos/x.js',
    'src/figures/halo.py',
    'tikz/c.tex',
    'videos/h.mp4',
  ];
  const outside = ['CLAUDE.md', 'figures/x~1.png', 'media/b.png', 'src/demos/a/b.js', 'talk.css', 'tools/one.py', 'tools/two/three.py'];
  const ignored = [
    '.hidden/x.txt',
    'node_modules/p/index.js',
    'theme/extra.js',
    'brand/extra.png',
    'check/steps-dark-01.png',
    '.slides-sync/x.txt',
    'styles/beeson-tikz.sty',
    'tikz/c.js',
  ];
  for (const rel of [...content.filter((rel) => !['extras/known.txt', 'index.html'].includes(rel)), ...outside, ...ignored]) plant(dir, rel);
  const synced = await syncProjectCommand(dir, env);
  assert.deepEqual(synced.uploaded.toSorted(), content);
  for (const rel of content.filter((rel) => rel !== 'index.html')) {
    assert.equal(readFileSync(join(served, rel), 'utf8'), readFileSync(join(dir, rel), 'utf8'), rel);
  }
  for (const rel of [...outside, 'tikz/c.js']) assert.equal(existsSync(join(served, rel)), false, rel);
  const leftOut = [
    { path: 'CLAUDE.md', files: 1 },
    { path: 'figures/x~1.png', files: 1 },
    { path: 'media/', files: 1 },
    { path: 'src/demos/a/', files: 1 },
    { path: 'talk.css', files: 1 },
    { path: 'tools/', files: 2 },
  ];
  assert.deepEqual(synced.leftOut, leftOut);
  const printed = await new Promise((done) => {
    const child = execFile(process.execPath, [CLI, 'sync', dir], { env, encoding: 'utf8' }, (e, stdout, stderr) => done({ status: e ? e.code : 0, stdout, stderr }));
    child.stdin.end();
  });
  assert.equal(printed.status, 0, printed.stderr);
  assert.equal(
    printed.stderr,
    [
      'These new files were not uploaded:',
      '  CLAUDE.md',
      '  figures/x~1.png',
      '  media/ (1 file)',
      '  src/demos/a/ (1 file)',
      '  talk.css',
      '  tools/ (2 files)',
      'A sync uploads the new files of figures/, videos/, tikz/, data/, and src/.',
      '',
    ].join('\n'),
  );
});

test('a deck changed offline and in the app is merged three ways and uploaded with both edits', async () => {
  const { session, dir } = await makeProject(false);
  const deck = join(dir, 'index.html');
  assert.equal(readFileSync(join(dir, '.slides-sync', 'base', 'index.html'), 'utf8'), readFileSync(deck, 'utf8'));
  edit(session, '<h2>First slide</h2>', '<h2>First slide from the app</h2>');
  writeFileSync(deck, readFileSync(deck, 'utf8').replace('<p>Start editing here.</p>', '<p>Edited offline.</p>'));
  const synced = await syncProjectCommand(dir, env);
  assert.deepEqual([synced.uploaded, synced.conflicts], [['index.html'], []]);
  assert.match(session.authority.text, /First slide from the app/);
  assert.match(session.authority.text, /Edited offline\./);
  assert.equal(readFileSync(deck, 'utf8'), session.authority.text);
  assert.equal(readFileSync(join(dir, '.slides-sync', 'base', 'index.html'), 'utf8'), session.authority.text);
});

const command = (dir, ...args) =>
  new Promise((done) => {
    const child = execFile(process.execPath, [CLI, 'sync', dir, ...args], { env, encoding: 'utf8' }, (e, stdout, stderr) => done({ status: e ? e.code : 0, stdout, stderr }));
    child.stdin.end();
  });

const NUMBERS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'];
const slidesOf = (numbers) => numbers.map((n) => `<section>\n  <h2>Heading ${n}</h2>\n  <p>Text ${n}</p>\n</section>\n`).join('');

async function makeSixHeadings(linked = false) {
  const made = await makeProject(linked);
  const { session, dir } = made;
  const deck = join(dir, 'index.html');
  const at = session.authority.text.lastIndexOf('</section>') + '</section>'.length;
  session.authority.enter([{ start: at, end: at, text: `\n${slidesOf(NUMBERS)}` }], 'test');
  assert.equal((await command(dir)).status, 0);
  return { ...made, deck, read: readFileSync(deck, 'utf8'), heading: (n) => session.authority.text.match(new RegExp(`<h2>(Heading ${n}\\b.*?)</h2>`))?.[1] };
}

const inTheApp = (session, numbers) => numbers.forEach((n) => edit(session, `<h2>Heading ${n}</h2>`, `<h2>Heading ${n} in the app</h2>`));

for (const between of [false, true]) {
  test(`an agent that saves a text read before five edits of the app keeps these edits, ${between ? 'with' : 'without'} a sync between its read and its save`, async () => {
    const { session, dir, deck, read, heading } = await makeSixHeadings();
    for (const n of NUMBERS.slice(0, 5)) {
      inTheApp(session, [n]);
      if (between) assert.equal((await command(dir)).status, 0);
    }
    writeFileSync(deck, read.replace('Heading Six', 'Heading Six of the agent'));
    const synced = await command(dir);
    assert.deepEqual([synced.status, synced.stderr], [0, '']);
    const kept = NUMBERS.slice(0, 5).filter((n) => heading(n) === `Heading ${n} in the app`);
    assert.equal(kept.length, 5, `${kept.length} of 5 edits of the app are kept`);
    assert.equal(heading('Six'), 'Heading Six of the agent');
    assert.equal(readFileSync(deck, 'utf8'), session.authority.text);
  });
}

test('an agent that saves a text read before an edit of the app in the same heading gets a conflict, and the branch of its edits keeps the other edits of the app', async () => {
  for (const linked of [false, true]) {
    const { session, dir, deck, read, remote } = await makeSixHeadings(linked);
    inTheApp(session, NUMBERS.slice(0, 5));
    assert.equal((await command(dir)).status, 0);
    const { text } = session.authority;
    const mine = read.replace('Heading One', 'Heading One of the agent').replace('Heading Six', 'Heading Six of the agent');
    writeFileSync(deck, mine);
    const synced = await command(dir, '--branch', 'vestini/offline');
    assert.equal(synced.status, 2, synced.stderr);
    assert.equal(session.authority.text, text);
    assert.equal(readFileSync(deck, 'utf8'), text);
    const [kept] = readdirSync(join(dir, '.slides-sync', 'conflicts'));
    assert.equal(readFileSync(join(dir, '.slides-sync', 'conflicts', kept, 'index.html'), 'utf8'), mine);
    if (linked) assert.equal(git(remote, 'show', 'vestini/offline:index.html'), text.replace('Heading One in the app', 'Heading One in the app of the agent').replace('Heading Six', 'Heading Six of the agent').trim());
  }
});

test('conflicting offline edits of a linked project go onto a branch made from the commit the copy started from', async () => {
  const { session, dir, remote } = await makeProject(true);
  const start = git(remote, 'rev-parse', 'main');
  const deck = join(dir, 'index.html');
  edit(session, '<p>Start editing here.</p>', '<p>Edited in the app.</p>');
  const mine = readFileSync(deck, 'utf8').replace('<p>Start editing here.</p>', '<p>Edited offline.</p>');
  writeFileSync(deck, mine);
  writeFileSync(join(dir, 'preamble.tex'), '\\newcommand{\\R}{\\mathbb{R}}\n');
  const asked = [];
  const synced = await syncProjectCommand(dir, env, { ask: async (offer) => (asked.push(offer), offer.branch) });
  assert.deepEqual(asked, [{ repo: remote, branch: 'vestini/offline', files: ['index.html'] }]);
  assert.equal(synced.offlineBranch.branch, 'vestini/offline');
  assert.equal(synced.offlineBranch.repo, remote);
  assert.deepEqual(synced.conflicts.map((c) => c.path), ['index.html']);
  assert.equal(readFileSync(join(dir, synced.conflicts[0].kept), 'utf8'), mine);
  assert.equal(readFileSync(deck, 'utf8'), session.authority.text);
  assert.match(session.authority.text, /Edited in the app\./);
  assert.doesNotMatch(session.authority.text, /Edited offline\./);
  assert.equal(git(remote, 'rev-parse', 'vestini/offline^'), start);
  assert.equal(git(remote, 'show', 'vestini/offline:index.html'), mine.trim());
  assert.equal(git(remote, 'show', 'vestini/offline:preamble.tex'), '\\newcommand{\\R}{\\mathbb{R}}');
  assert.equal(git(remote, 'log', '-1', '--format=%an', 'vestini/offline'), 'Claudio Vestini');
  assert.equal(git(remote, 'rev-parse', 'main^'), start);
  assert.match(git(remote, 'show', 'main:index.html'), /Edited in the app\./);

  writeFileSync(deck, mine.replace('Edited offline.', 'Edited offline again.'));
  edit(session, '<p>Edited in the app.</p>', '<p>Edited in the app again.</p>');
  const taken = await syncProjectCommand(dir, env, { branch: 'vestini/offline' });
  assert.equal(taken.offlineBranch, undefined);
  assert.match(taken.branchError, /vestini\/offline/);
  assert.deepEqual(taken.conflicts.map((c) => c.path), ['index.html']);
  assert.equal(readFileSync(deck, 'utf8'), session.authority.text);
});

test('a conflict resolved in a merge of the offline branch reaches the deck at the next Pull, without a conflict branch', async () => {
  const { project, session, dir, remote } = await makeProject(true);
  const served = srv.pool.projectDir(project.id);
  const deck = join(dir, 'index.html');
  edit(session, '<p>Start editing here.</p>', '<p>Edited in the app.</p>');
  const mine = readFileSync(deck, 'utf8').replace('<p>Start editing here.</p>', '<p>Edited offline.</p>');
  writeFileSync(deck, mine);
  const synced = await syncProjectCommand(dir, env, { branch: 'vestini/offline' });
  assert.equal(synced.offlineBranch.branch, 'vestini/offline');
  assert.match(git(remote, 'show', 'main:index.html'), /Edited in the app\./);
  assert.match(git(remote, 'log', '-1', '--format=%an', 'main'), /Claudio Vestini/);

  const clone = join(root, `clone-${count}`);
  execFileSync('git', ['clone', '-q', remote, clone]);
  const as = ['-c', 'user.name=Reviewer', '-c', 'user.email=reviewer@example.com'];
  try {
    execFileSync('git', ['-C', clone, ...as, 'merge', '-q', '--no-ff', '--no-commit', 'origin/vestini/offline'], { stdio: 'ignore' });
  } catch {}
  writeFileSync(join(clone, 'index.html'), mine.replace('<p>Edited offline.</p>', '<p>Resolved.</p>'));
  git(clone, 'add', 'index.html');
  git(clone, ...as, 'commit', '-q', '-m', 'Merge the offline edits');
  git(clone, 'push', '-q', 'origin', 'HEAD:main');

  const { pull } = await (await send(srv.url, cookie, `/api/projects/${project.id}/git/pull`, {})).json();
  assert.equal(pull.status, 'fast-forward', pull.message);
  assert.equal(pull.conflictBranch, undefined);
  assert.match(session.authority.text, /<p>Resolved\.<\/p>/);
  assert.doesNotMatch(session.authority.text, /Edited (in the app|offline)\./);
  assert.equal(git(served, 'branch', '--list', 'slides-conflict-*'), '');
});

test('when the edits of the app cannot be pushed first, no branch is made and the offline files are left as they are', async () => {
  const { session, dir, remote } = await makeProject(true);
  const clone = join(root, `clone-${count}`);
  execFileSync('git', ['clone', '-q', remote, clone]);
  writeFileSync(join(clone, 'notes.txt'), 'ahead\n');
  git(clone, 'add', 'notes.txt');
  git(clone, '-c', 'user.name=Other', '-c', 'user.email=other@example.com', 'commit', '-q', '-m', 'Ahead');
  git(clone, 'push', '-q', 'origin', 'HEAD:main');
  const ahead = git(remote, 'rev-parse', 'main');
  const deck = join(dir, 'index.html');
  edit(session, '<p>Start editing here.</p>', '<p>Edited in the app.</p>');
  const mine = readFileSync(deck, 'utf8').replace('<p>Start editing here.</p>', '<p>Edited offline.</p>');
  writeFileSync(deck, mine);
  const synced = await syncProjectCommand(dir, env, { branch: 'vestini/offline' });
  assert.equal(synced.offlineBranch, undefined);
  assert.deepEqual(synced.deferred, ['index.html']);
  assert.match(synced.branchError, /Commit and Sync under History/);
  assert.equal(git(remote, 'rev-parse', 'main'), ahead);
  assert.equal(git(remote, 'branch', '--list', 'vestini/offline'), '');
  assert.equal(readFileSync(deck, 'utf8'), mine);
});

