import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { isUnreachable } from '../server/git.ts';
import { call, gitAs, rig, signIn, SLIDES } from './helpers/history.mjs';

const ours = (n) => `Current text of slide ${n}`;
const theirs = (n) => `GitHub text of slide ${n}`;
const changed = (text, slides, line) => slides.reduce((s, n) => s.replace(`The text of slide ${n}<`, `${line(n)}<`), text);

async function opened(r) {
  const { project } = (await call(r.app.url, `/api/projects/${r.id}`, { cookie: r.cookie })).data;
  return r.app.pool.lease(r.id, project.slug, project.themeVersion, (session) => session, true);
}

async function met(t, mine = [3, 8], other = [3, 8, 10], options = {}) {
  const r = await rig(t, options);
  const session = await opened(r);
  await r.invite('Ben');
  r.peerCommit('Ben', 'Edits of Ben', (s) => changed(s, other, theirs));
  const text = session.authority.text;
  session.history.replace(changed(text, mine, ours), 'file', { time: 0 });
  return { ...r, session };
}

test('a slide changed twice stops the sync, and each choice saves the deck first and adds a version', async (t) => {
  const r = await met(t);
  const stopped = (await r.api('git/commit', { message: 'Mine', sync: true })).data;
  assert.deepEqual([stopped.pushed, stopped.pull.status, stopped.pull.conflicts], [false, 'conflict', 2]);
  const { conflicts } = (await r.api('git/status')).data;
  assert.deepEqual(conflicts.slides.map((c) => c.number), [3, 8]);
  assert.equal(conflicts.authorName, 'Ben');
  assert.match(conflicts.person, /^[\w-]+$/);

  const versions = () => r.session.history.list().versions;
  const before = r.session.authority.text;
  const count = versions().length;
  const first = await r.api('git/resolve', { sha: conflicts.sha, slide: conflicts.slides[0].slide, use: 'github' });
  assert.deepEqual(first.data.conflicts.slides.map((c) => c.number), [8]);
  const taken = r.session.authority.text;
  assert.equal(taken, before.replace(ours(3), theirs(3)));
  assert.equal(versions().length, count + 1);
  assert.equal(r.session.history.textOf(versions()[1].id), before);

  const second = await r.api('git/resolve', { sha: conflicts.sha, slide: conflicts.slides[1].slide, use: 'current' });
  assert.equal(second.data.conflicts, null);
  assert.equal(r.session.authority.text, taken);
  assert.equal(versions().length, count + 2);
  assert.equal(r.session.history.textOf(versions()[0].id), taken);
  assert.deepEqual(versions()[0].authors, versions()[1].authors);

  const done = (await r.api('git/commit', { message: 'Slides 3 and 8', sync: true })).data;
  assert.equal(done.pushed, true, JSON.stringify(done));
  const merged = r.session.authority.text;
  assert.equal(merged, taken.replace('The text of slide 10', theirs(10)));
  assert.equal(gitAs('Ben', r.remote, ['show', 'main:index.html']), merged.trim());
  assert.equal(gitAs('Ben', r.remote, ['for-each-ref', '--format=%(refname)']), 'refs/heads/main');
  assert.equal((await r.api('git/resolve', { sha: conflicts.sha, slide: 2, use: 'github' })).status, 409);
});

test('Use GitHub answers only once the slide is in index.html when the journal cannot be written', async (t) => {
  const journal = { failed: true, read: () => null, record() {}, taken() {}, written() {}, empty() {} };
  const r = await met(t, [3], [3], { journals: { of: () => journal, forget() {}, rename() {}, removeUnknown() {}, close() {} } });
  await r.api('git/commit', { message: 'Mine', sync: true });
  const { conflicts } = (await r.api('git/status')).data;
  const answer = await r.api('git/resolve', { sha: conflicts.sha, slide: conflicts.slides[0].slide, use: 'github' });
  const onDisk = r.read();
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  assert.ok(onDisk.includes(theirs(3)), 'the slide was confirmed before it was in index.html');
});

test('mergeMessage names the merge, message names the commit of the own changes, and the merge has its usual name without the field', async (t) => {
  for (const [given, name] of [['The review with Ben', 'The review with Ben'], [undefined, 'Merge origin/main into main'], ['  ', 'Merge origin/main into main'], [7, 'Merge origin/main into main']]) {
    const r = await met(t, [3], [3, 10]);
    await r.api('git/commit', { message: 'Mine', sync: true });
    const { conflicts } = (await r.api('git/status')).data;
    assert.equal((await r.api('git/resolve', { sha: conflicts.sha, slide: conflicts.slides[0].slide, use: 'github' })).data.conflicts, null);
    const done = (await r.api('git/commit', { message: 'Slide 3', mergeMessage: given, sync: true })).data;
    assert.deepEqual([done.pushed, done.pull.status, done.commit.message], [true, 'merged', 'Slide 3'], JSON.stringify(done));
    assert.deepEqual(gitAs('Ben', r.remote, ['log', '--first-parent', '--format=%B%x00', 'main']).split('\0').map((m) => m.trim().split('\n')[0]).filter(Boolean), [name, 'Slide 3', 'Mine', 'First outline']);
  }
});

test('Use GitHub replaces the slide of the conflict while another person adds slides before it', async (t) => {
  const r = await met(t);
  const { conflicts } = await r.api('git/commit', { message: 'Mine', sync: true }).then(async () => (await r.api('git/status')).data);
  const added = [];
  const typing = setInterval(() => {
    const text = r.session.authority.text;
    const at = text.indexOf('<section');
    added.unshift(`<section>\n  <h2>Added ${added.length + 1}</h2>\n</section>`);
    r.session.history.replace(`${text.slice(0, at)}${added[0]}\n\n${text.slice(at)}`, 'file', { time: 0 });
  }, 4);
  const before = r.session.authority.text;
  const answer = await r.api('git/resolve', { sha: conflicts.sha, slide: conflicts.slides[0].slide, use: 'github' });
  clearInterval(typing);
  assert.equal(answer.status, 200, JSON.stringify(answer.data));
  assert.ok(added.length > 3, `${added.length} slides were added`);
  const at = before.indexOf('<section');
  assert.equal(r.session.authority.text, `${before.slice(0, at)}${added.map((slide) => `${slide}\n\n`).join('')}${before.slice(at).replace(ours(3), theirs(3))}`);
});

test('edits to neighboring lines and files of both sides are merged without a question', async (t) => {
  const r = await met(t, [3], [4, 5]);
  writeFileSync(join(r.peer, 'notes.txt'), 'one\ntwo\nthree\n');
  gitAs('Ben', r.peer, ['add', '-A']);
  gitAs('Ben', r.peer, ['commit', '-q', '-m', 'Notes']);
  gitAs('Ben', r.peer, ['push', '-q', 'origin', 'main']);
  writeFileSync(join(r.dir, 'notes.txt'), 'one\n2\nthree\n');
  const done = (await r.api('git/commit', { message: 'Mine', sync: true })).data;
  assert.deepEqual([done.pushed, done.pull.status], [true, 'merged'], JSON.stringify(done));
  assert.equal(readFileSync(join(r.dir, 'notes.txt'), 'utf8'), 'one\n2\nthree\n');
  assert.match(r.read(), new RegExp(`${ours(3)}[^]*${theirs(4)}[^]*${theirs(5)}`));
});

for (const what of ['replaced', 'deleted']) {
  test(`a slide that was ${what} here and replaced on GitHub leaves the slide of GitHub in the talk`, async (t) => {
    const r = await rig(t);
    const session = await opened(r);
    await r.invite('Ben');
    const other = '<section>\n  <h1>Budget of Ben</h1>\n  <ul><li>Launch, cruise, and operations</li></ul>\n</section>';
    const mine = '<section>\n  <blockquote>A quote chosen by Pia</blockquote>\n</section>';
    r.peerCommit('Ben', 'New slide', (s) => s.replace(SLIDES[4], other));
    session.history.replace(what === 'replaced' ? session.authority.text.replace(SLIDES[4], mine) : session.authority.text.replace(`${SLIDES[4]}\n\n`, ''), 'file', { time: 0 });
    const done = (await r.api('git/commit', { message: 'Mine', sync: true })).data;
    assert.deepEqual([done.pushed, done.pull.status], [true, 'merged'], JSON.stringify(done));
    for (const text of [session.authority.text, gitAs('Ben', r.remote, ['show', 'main:index.html'])]) {
      assert.ok(text.includes(other), 'the slide of GitHub was lost');
      assert.equal(text.includes(mine), what === 'replaced');
      assert.ok(!text.includes(SLIDES[4]));
    }
  });
}

test('the log names the person, the agent, the automatic commits, and the commits that are not pushed', async (t) => {
  const r = await rig(t);
  await r.invite('Ben');
  r.peerCommit('Ben', 'Edits of Ben', (s) => changed(s, [4], theirs));
  assert.equal((await r.api('git/pull', {})).data.pull.status, 'fast-forward');
  writeFileSync(join(r.dir, 'a.txt'), 'a\n');
  const agent = { 'x-slides-agent-session': 'session-123', 'x-slides-agent-vendor': 'anthropic', 'x-slides-agent-model': 'claude-opus-5-6', 'x-slides-agent-harness': 'claude' };
  const res = await fetch(`${r.app.url}/api/projects/${r.id}/git/commit`, { method: 'POST', headers: { cookie: r.cookie, origin: r.app.url, 'x-slides-app': '1', 'content-type': 'application/json', ...agent }, body: JSON.stringify({ message: 'By an agent' }) });
  assert.equal(res.status, 200, await res.text());
  const { commits } = (await r.api('git/log')).data;
  assert.deepEqual(commits.map((c) => [c.subject, c.agent, c.auto, c.pushed]), [['By an agent', 'claude', false, false], ['Edits of Ben', null, false, true], ['First outline', null, false, true]]);
  assert.ok(commits[0].person && commits[1].person && commits[0].person !== commits[1].person);
  assert.equal(commits[0].person, commits[2].person);
  assert.match((await r.api(`git/deck?ref=${commits[2].hash}`)).data.text, /The text of slide 4/);
  assert.match((await r.api(`git/deck?ref=${commits[1].hash}`)).data.text, /GitHub text of slide 4/);
  assert.equal((await r.api('git/deck?ref=main')).status, 404);
});

test('the repositories come from the installation of the App, and the server creates none', async (t) => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  const asked = [];
  const github = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      asked.push([req.method, req.url, body, req.headers.authorization?.split(' ')[1]?.slice(0, 4)]);
      const answer = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
      if (req.url === '/orgs/beeson-group/installation') return answer(200, { id: 7 });
      if (req.url === '/app/installations/7/access_tokens') return answer(201, { token: 'ghs_broad' });
      if (req.url.startsWith('/installation/repositories')) {
        return answer(200, {
          repositories: [
            { full_name: 'beeson-group/old', pushed_at: '2026-01-01T00:00:00Z', private: false },
            { full_name: 'beeson-group/scitech-2027', pushed_at: '2026-12-01T00:00:00Z', private: true },
            { full_name: 'beeson-group/secret', pushed_at: '2026-12-02T00:00:00Z' },
            { full_name: 'beeson-group/gone', pushed_at: '2026-12-03T00:00:00Z', archived: true },
            { full_name: 'other/repo', pushed_at: '2026-12-03T00:00:00Z' },
          ],
        });
      }
      const access = /^\/repos\/beeson-group\/([\w-]+)\/collaborators\/ben\/permission$/.exec(req.url);
      if (access) return answer(200, { permission: access[1] === 'secret' ? 'read' : 'write' });
      return answer(403, { message: 'Resource not accessible by integration' });
    });
  });
  await new Promise((done) => github.listen(0, '127.0.0.1', done));
  t.after(() => github.close());
  const r = await rig(t, { connected: false, extra: { githubOrg: 'beeson-group', githubAllowedOrgs: ['beeson-group'], githubApiBase: `http://127.0.0.1:${github.address().port}`, githubAppId: '1', githubAppPrivateKey: pem } });
  const ben = await signIn(r.app.url, 'Ben');
  const own = (await call(r.app.url, '/api/projects', { method: 'POST', cookie: ben, body: { title: 'Of Ben', template: 'blank' } })).data.project.id;
  const ask = (path, body) => call(r.app.url, `/api/projects/${own}/git/repositories${path}`, { method: body ? 'POST' : 'GET', cookie: ben, body });
  const listed = await ask('');
  assert.equal(listed.data.owner, 'beeson-group', JSON.stringify(listed.data));
  assert.deepEqual(listed.data.repositories.map((x) => [x.repo, x.private]), [['beeson-group/scitech-2027', true], ['beeson-group/old', false]]);
  assert.deepEqual(asked.map(([, url]) => url.replace(/^\/repos\/.*\//, '')), ['/orgs/beeson-group/installation', '/app/installations/7/access_tokens', '/installation/repositories?per_page=100&page=1', 'permission', 'permission', 'permission'], 'the list needs another request to GitHub');
  assert.deepEqual((await ask('?q=SciTech')).data.repositories.map((x) => x.repo), ['beeson-group/scitech-2027']);
  assert.equal((await ask('', { name: 'new-talk' })).status, 404);
  assert.equal(asked.some(([method, url]) => method !== 'GET' && !url.endsWith('/access_tokens')), false, 'the server changed something on GitHub');
  await r.invite('Ben');
  assert.equal((await r.api('git/status', undefined, ben)).status, 200);
  const editor = await r.api('git/repositories', undefined, ben);
  assert.deepEqual([editor.status, editor.data.error], [403, 'owner permission required to link a repository']);
});

test('a blank talk with an uploaded file, or with an edited version tagged before it was connected, is refused with a message, and a tagged version is never lost', async (t) => {
  const r = await rig(t);
  const head = gitAs('Pia', r.remote, ['rev-parse', 'main']);
  const blank = async (title) => {
    const { id } = (await call(r.app.url, '/api/projects', { method: 'POST', cookie: r.cookie, body: { title, template: 'blank' } })).data.project;
    const api = (path, body) => call(r.app.url, `/api/projects/${id}/${path}`, { method: body ? 'POST' : 'GET', cookie: r.cookie, body });
    return { ...r, id, api, dir: r.app.pool.projectDir(id) };
  };
  const refused = async (talk) => {
    const deck = () => readFileSync(join(talk.dir, 'index.html'), 'utf8');
    assert.equal((await talk.api('git/status')).status, 200);
    const before = deck();
    assert.equal((await talk.api('git/link', { repo: r.remote, branch: 'main', autoBackupMinutes: 5 })).status, 200);
    for (const [path, body] of [['git/commit', { message: 'Mine', sync: true }], ['git/pull', {}]]) {
      const { status, data } = await talk.api(path, body);
      assert.equal(status, 409, path);
      assert.match(data.error, /unrelated.*an empty repository or a branch that does not exist yet/);
    }
    await r.app.gitAutoBackup.tick(Date.now());
    assert.equal(deck(), before);
    assert.equal(gitAs('Pia', r.remote, ['rev-parse', 'main']), head);
  };

  const uploaded = await blank('Uploaded');
  const put = await fetch(`${r.app.url}/api/projects/${uploaded.id}/files/figures/orbit.txt`, { method: 'PUT', headers: { cookie: r.cookie, origin: r.app.url, 'x-slides-app': '1' }, body: 'my orbit' });
  assert.equal(put.ok, true);
  await refused(uploaded);
  assert.equal(readFileSync(join(uploaded.dir, 'figures', 'orbit.txt'), 'utf8'), 'my orbit');

  const tag = async (talk, change) => {
    const session = await opened(talk);
    if (change) session.history.replace(change(session.authority.text), 'file', { time: 0 });
    const { id } = session.history.name('current', 'Before GitHub');
    const text = session.history.textOf(id);
    assert.equal(text, session.authority.text);
    return () => {
      assert.deepEqual(session.history.list().versions.filter((v) => v.name).map((v) => [v.id, v.name]), [[id, 'Before GitHub']]);
      assert.equal(session.history.textOf(id), text);
    };
  };
  const tagged = await blank('Tagged');
  const kept = await tag(tagged, (s) => s.replace('Start editing here.', 'My own slide.'));
  await refused(tagged);
  kept();

  const unedited = await blank('Unedited');
  const still = await tag(unedited);
  assert.equal((await unedited.api('git/link', { repo: r.remote, branch: 'main' })).status, 200);
  assert.equal((await unedited.api('git/commit', { message: 'Mine', sync: true })).data.pull.status, 'fast-forward');
  still();
});

test('the branches come from the repository, and only a network fault is told as offline', async (t) => {
  const r = await rig(t);
  gitAs('Pia', r.remote, ['branch', 'rehearsal', 'main']);
  assert.deepEqual((await r.api('git/branches')).data, { branches: ['main', 'rehearsal'] });
  assert.equal((await r.api('git/status?fetch=1')).data.offline, false);
  for (const text of [
    "fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com",
    'fetch failed',
    'Failed to connect to github.com port 443',
    'ssh: connect to host github.com port 22: No route to host',
    'connect to address 140.82.121.4 port 22: Network is down',
  ])
    assert.equal(isUnreachable(new Error(text)), true, text);
  for (const text of ["fatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 403", "git fetch failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'the GitHub App has no access to a/b']) assert.equal(isUnreachable(new Error(text)), false, text);
});
