import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  checkProjectCommand,
  hookCommand,
  listProjectsCommand,
  locked,
  loginCommand,
  normalizeOrigin,
  openProjectCommand,
  parseHookPayload,
  readSyncState,
  safeRel,
  syncProjectCommand,
  writeHarnessHooks,
} from '../cli/tycho-talk.mjs';
import { deckSettled, deckUrl, launch } from '../../scripts/chrome.mjs';
import { E, applyOn, caretAtEnd, front, sessionPage } from '../../test/helpers/apply.mjs';
import { typeKeys } from '../../test/helpers/editor.mjs';
import { copySlide, pasted, pasteSlides, status } from '../../test/helpers/cross-deck.mjs';
import { entries } from '../../test/helpers/zip.mjs';
import { zipOf } from '../../src/edit/zip.ts';
import { addMediaBust as bustUrl, mediaPathOf, stripMediaBust as stripBust } from '../../src/media-bust.ts';
import { loadConfig } from '../server/config.ts';
import { blankDeckHtml } from '../server/files.ts';
import { startAppServer } from '../server/http.ts';
import { inputsStamp, leafSlides, WarmVerifier } from '../server/verify.ts';
import { headingProblems } from '../../scripts/slide-problems.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(REPO_ROOT, 'app', 'cli', 'tycho-talk.mjs');
const TEST_DECK = join(REPO_ROOT, 'test-deck.html');
const ONE_PX_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const write = (base, cookie, path, body, method = 'POST') =>
  fetch(`${base}${path}`, { method, headers: { Cookie: cookie, Origin: base, 'x-slides-app': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function login(base, loginName, name) {
  const res = await fetch(`${base}/api/auth/dev-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base, 'x-slides-app': '1' },
    body: JSON.stringify({ login: loginName, name }),
  });
  assert.equal(res.status, 200);
  return { cookie: res.headers.get('set-cookie').split(';')[0], user: (await res.json()).user };
}

async function startLab(root) {
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir: join(root, 'data'), repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, adminLogins: ['alice'], warmChromeTabs: 1, warmChromeIdleMs: 60_000 });
  const srv = await startAppServer(config, { log: () => {} });
  const alice = await login(srv.url, 'alice', 'Alice');
  const tokRes = await write(srv.url, alice.cookie, '/api/auth/cli-tokens', { name: 'Laptop' });
  assert.equal(tokRes.status, 201);
  const { token } = await tokRes.json();
  const created = await write(srv.url, alice.cookie, '/api/projects', { title: 'Agent Sync Talk', template: 'blank' });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const linked = await write(srv.url, alice.cookie, `/api/projects/${project.id}/show-link`, { enabled: true });
  assert.equal(linked.status, 200);
  const { showLinkToken } = await linked.json();
  const env = { ...process.env, TYCHO_TALK_CLI_CONFIG: join(root, 'credentials.json'), TYCHO_TALK_CLI_TOKEN: '' };
  const session = await srv.pool.get(project.id, project.slug, project.themeVersion);
  return { srv, alice, token, project, showLinkToken, env, session };
}

let root;
let lab;
let browser;
before(async () => {
  root = mkdtempSync(join(tmpdir(), 'slides-agent-test-'));
  lab = await startLab(root);
  browser = await launch({ offline: false });
});
after(async () => {
  await browser?.close();
  await lab?.srv.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

test('the live-show script is served from the session, only on shows, and a show link never reads a past version', async () => {
  const { srv, alice, project, showLinkToken, session } = lab;
  const soloHtml = await (await fetch(`${srv.url}/p/${project.id}/index.html`, { headers: { Cookie: alice.cookie } })).text();
  assert.match(soloHtml, /<script defer src="\.session\/live-show\.js" data-slides-version="[^"]+" data-slides-media-rev="\d+"><\/script>/);
  const showHtml = await (await fetch(`${srv.url}/s/${showLinkToken}/index.html`)).text();
  assert.match(showHtml, /\.session\/live-show\.js/);
  const editHtml = await (await fetch(`${srv.url}/p/${project.id}/index.html?edit&session`, { headers: { Cookie: alice.cookie } })).text();
  assert.doesNotMatch(editHtml, /live-show\.js/);
  const script = await fetch(`${srv.url}/s/${showLinkToken}/.session/live-show.js`);
  assert.equal(script.status, 200);
  assert.equal(Buffer.from(await script.arrayBuffer()).length, statSync(join(REPO_ROOT, 'theme', 'live-show.js')).size);
  assert.doesNotMatch(readFileSync(join(srv.pool.projectDir(project.id), 'index.html'), 'utf8'), /live-show\.js/);

  const old = session.authority.version;
  const at = session.authority.text.indexOf('</h1>');
  session.authority.enter([{ start: at, end: at, text: ' again' }], 'test');
  const shown = await (await fetch(`${srv.url}/s/${showLinkToken}/.session/live?since=${old}&base`)).json();
  assert.equal(shown.v, session.authority.version);
  assert.equal(shown.base, undefined);
  const member = await (await fetch(`${srv.url}/p/${project.id}/.session/live?since=${old}&base`, { headers: { Cookie: alice.cookie } })).json();
  assert.equal(typeof member.base, 'string');
});

test('the docs need a sign-in, and the CLI sends its token to them', async () => {
  const res = await fetch(`${lab.srv.url}/api/docs/AGENTS.md`);
  assert.equal(res.status, 401);
  const signed = await fetch(`${lab.srv.url}/api/docs/AGENTS.md`, { headers: { Authorization: `Bearer ${lab.token}` } });
  assert.equal(signed.status, 200);
});

test('CLI sync, agent hooks, agent presence, per-turn history, and warm Chrome checks in both modes', async () => {
  const { srv, token, project, env, session } = lab;
  const localDir = join(root, 'local-talk');
  const logged = await loginCommand({ serverUrl: srv.url, token }, env);
  assert.equal(logged.user.login, 'alice');
  assert.equal(statSync(env.TYCHO_TALK_CLI_CONFIG).mode & 0o777, 0o600);
  assert.equal((await listProjectsCommand(env)).length, 1);

  const busy = join(root, 'busy');
  mkdirSync(busy);
  writeFileSync(join(busy, 'notes.txt'), 'mine');
  await assert.rejects(openProjectCommand(project.slug, busy, env), /not empty/);

  const opened = await openProjectCommand(project.slug, localDir, env);
  for (const file of ['index.html', 'AGENTS.md', '.claude/settings.local.json', '.codex/hooks.json', '.cursor/hooks.json', '.agents/hooks.json']) assert.ok(existsSync(join(localDir, file)), file);
  assert.ok(opened.downloaded.includes('index.html'));

  const preHook = await hookCommand(
    'claude',
    'PreToolUse',
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Edit', model: 'Claude Fable 5.2', session_id: 'sess-42', tool_input: { file_path: join(localDir, 'index.html'), old_string: 'Start editing here.' } }),
    localDir,
    env,
  );
  assert.equal(preHook.ok, true);
  assert.deepEqual([preHook.agent.agent.vendor, preHook.agent.agent.model, preHook.agent.agent.harness], ['anthropic', 'Claude Fable 5.2', 'claude']);
  assert.ok(session.people.list().some((p) => p.agent?.vendor === 'anthropic' && p.agent?.owner === 'Alice'));

  writeFileSync(join(localDir, 'figures', 'chart.png'), ONE_PX_PNG);
  const edited = readFileSync(join(localDir, 'index.html'), 'utf8').replace('<p>Start editing here.</p>', '<p>Updated by coding agent.</p><img src="figures/chart.png" alt="Chart" style="width: 320px; height: 200px">');
  writeFileSync(join(localDir, 'index.html'), edited, 'utf8');
  const postHook = await hookCommand('claude', 'PostToolUse', JSON.stringify({ session_id: 'sess-42', model: 'Claude Fable 5.2', tool_name: 'Edit', tool_input: { new_string: 'Updated by coding agent.' } }), localDir, env);
  assert.equal(postHook.ok, true);
  assert.equal(JSON.parse(readFileSync(join(localDir, '.slides-sync', 'state.json'), 'utf8')).turns['sess-42'], true);

  const stopHook = await hookCommand('claude', 'Stop', JSON.stringify({ model: 'Claude Fable 5.2', session_id: 'sess-42', prompt: 'secret prompt text that must never be saved' }), localDir, env);
  assert.equal(stopHook.ok, true);
  assert.ok(stopHook.versionId);
  const agentVersion = session.history.list().versions.find((v) => v.id === stopHook.versionId);
  assert.deepEqual([agentVersion?.origin?.kind, agentVersion?.origin?.model, agentVersion?.origin?.harness], ['agent', 'Claude Fable 5.2', 'claude']);
  assert.equal(agentVersion.name, undefined);
  const idle = await hookCommand('codex', 'Stop', JSON.stringify({ session_id: 'quiet', model: 'gpt-5.5' }), localDir, env);
  assert.equal(idle.versionId, null);

  const sessionDir = join(srv.pool.projectDir(project.id), '.session');
  for (const name of readdirSync(sessionDir, { recursive: true })) {
    const file = join(sessionDir, String(name));
    if (statSync(file).isFile()) assert.doesNotMatch(readFileSync(file, 'utf8'), /secret prompt/, String(name));
  }

  const firstHash = session.mediaWatcher.snapshot()['figures/chart.png'];
  assert.ok(firstHash);
  writeFileSync(join(localDir, 'figures', 'chart.png'), Buffer.concat([ONE_PX_PNG, Buffer.from('extra')]));
  await syncProjectCommand(localDir, env);
  assert.notEqual(session.mediaWatcher.snapshot()['figures/chart.png'], firstHash);

  const cleanCheck = await checkProjectCommand({ slides: [2] }, localDir, env);
  assert.deepEqual(cleanCheck.problems, []);
  assert.deepEqual(cleanCheck.savedImages.map((f) => f.split('/').pop()).sort(), ['slide-02-dark.png', 'slide-02-light.png', 'steps-dark-02.png', 'steps-light-02.png']);

  const all = await checkProjectCommand({ all: true }, localDir, env);
  assert.equal(all.slidesChecked.length, all.totalSlides);
  const none = await checkProjectCommand({}, localDir, env);
  assert.deepEqual([none.slidesChecked, none.message], [[], 'no changed slides']);

  const overlapping = edited.replace(
    '<p>Updated by coding agent.</p><img src="figures/chart.png" alt="Chart" style="width: 320px; height: 200px">',
    '<p style="width: 500px">Overlapping text across the chart figure</p><img src="figures/chart.png" alt="Chart" style="width: 500px; height: 300px; translate: 0px -120px">',
  );
  writeFileSync(join(localDir, 'index.html'), overlapping, 'utf8');
  const overlapCheck = await checkProjectCommand({}, localDir, env);
  assert.deepEqual(overlapCheck.slidesChecked, [2]);
  assert.ok(overlapCheck.problems.some((p) => p.kind === 'overlap'), JSON.stringify(overlapCheck.problems));
});

test('a deck changed in the browser and in the folder keeps the local copy as a conflict, and a stale upload gets 409', async () => {
  const { srv, token, project, env, session } = lab;
  await loginCommand({ serverUrl: srv.url, token }, env);
  const dir = join(root, 'conflict-talk');
  await openProjectCommand(project.slug, dir, env);
  const local = readFileSync(join(dir, 'index.html'), 'utf8');
  const at = session.authority.text.indexOf('</h1>');
  session.authority.enter([{ start: at, end: at, text: ' from the browser' }], 'test');
  const mine = local.replace('</h1>', ' from the folder</h1>');
  writeFileSync(join(dir, 'index.html'), mine);
  const res = await syncProjectCommand(dir, env);
  assert.deepEqual(res.conflicts.map((c) => c.path), ['index.html']);
  assert.equal(readFileSync(join(dir, res.conflicts[0].kept), 'utf8'), mine);
  assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), session.authority.text);
  assert.match(session.authority.text, /from the browser/);
  assert.doesNotMatch(session.authority.text, /from the folder/);

  const stale = await fetch(`${srv.url}/api/projects/${project.id}/files/index.html`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'x-slides-expected-sha256': '0'.repeat(64) }, body: mine });
  assert.equal(stale.status, 409);
  assert.match((await stale.json()).sha256, /^[0-9a-f]{64}$/);
});

test('a deck saved with a byte-order mark the server does not keep syncs without a conflict, and keeps an edit made during the upload', async (t) => {
  const { srv, token, project, env, session } = lab;
  await loginCommand({ serverUrl: srv.url, token }, env);
  const dir = join(root, 'bom-talk');
  await openProjectCommand(project.slug, dir, env);
  const deck = join(dir, 'index.html');
  const local = readFileSync(deck, 'utf8');
  const saved = (words) => `\ufeff${local.replace('</h1>', ` ${words}</h1>`)}`;
  assert.equal(session.disk.bom, false);

  writeFileSync(deck, saved('first BOM edit'));
  assert.deepEqual((await syncProjectCommand(dir, env)).uploaded, ['index.html']);
  writeFileSync(deck, saved('second BOM edit'));
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  globalThis.fetch = async (url, init) => {
    const res = await realFetch(url, init);
    if (init?.method === 'PUT') writeFileSync(deck, saved('third BOM edit'));
    return res;
  };
  const second = await syncProjectCommand(dir, env);
  globalThis.fetch = realFetch;
  assert.deepEqual(second.conflicts, []);
  assert.match(session.authority.text, /second BOM edit/);
  assert.equal(readFileSync(deck, 'utf8'), saved('third BOM edit'));

  const third = await syncProjectCommand(dir, env);
  assert.deepEqual([third.uploaded, third.conflicts], [['index.html'], []]);
  assert.match(session.authority.text, /third BOM edit/);
  assert.equal(readFileSync(deck, 'utf8'), session.authority.text);
  const fourth = await syncProjectCommand(dir, env);
  assert.deepEqual([fourth.uploaded, fourth.downloaded, fourth.conflicts], [[], [], []]);
});

test('raw files keep their exact bytes, symlinks and unsafe paths are refused, and a copied folder never sends the token elsewhere', async (t) => {
  const { srv, token, project, env } = lab;
  await loginCommand({ serverUrl: srv.url, token }, env);
  const dir = join(root, 'bytes-talk');
  await openProjectCommand(project.slug, dir, env);
  const odd = Buffer.from('\ufeff{"a": 1,\r\n "b":[ ]}  \u00e9', 'utf8');
  writeFileSync(join(dir, 'figures', 'data.json'), odd);
  assert.deepEqual((await syncProjectCommand(dir, env)).uploaded, ['figures/data.json']);
  assert.deepEqual(readFileSync(join(srv.pool.projectDir(project.id), 'figures', 'data.json')), odd);
  const other = join(root, 'bytes-copy');
  await openProjectCommand(project.slug, other, env);
  assert.deepEqual(readFileSync(join(other, 'figures', 'data.json')), odd);

  const outside = join(root, 'outside.png');
  writeFileSync(outside, ONE_PX_PNG);
  symlinkSync(outside, join(dir, 'figures', 'evil.png'));
  await assert.rejects(syncProjectCommand(dir, env), /symlink/);
  rmSync(join(dir, 'figures', 'evil.png'));
  for (const bad of ['../x', '/etc/passwd', 'C:/x', 'media/.hidden', 'media\\x', 'media/a\0b', 'theme/beeson.css', 'media//x']) assert.throws(() => safeRel(bad), bad);
  assert.equal(safeRel('media/sub/a.png'), 'media/sub/a.png');

  assert.equal(normalizeOrigin('https://slides.example.org/path'), 'https://slides.example.org');
  assert.equal(normalizeOrigin('http://[::1]:8080'), 'http://[::1]:8080');
  assert.throws(() => normalizeOrigin('http://slides.example.org'), /https/);
  assert.equal(normalizeOrigin('http://slides.example.org', true), 'http://slides.example.org');

  const seen = [];
  const fake = createServer((req, res) => {
    seen.push(req.headers.authorization ?? null);
    res.end('{}');
  });
  await new Promise((done) => fake.listen(0, '127.0.0.1', done));
  t.after(() => fake.close());
  const copied = join(root, 'copied-talk');
  mkdirSync(join(copied, '.slides-sync'), { recursive: true });
  writeFileSync(join(copied, '.slides-sync', 'state.json'), JSON.stringify({ serverUrl: `http://127.0.0.1:${fake.address().port}`, projectId: project.id, files: {} }));
  await assert.rejects(syncProjectCommand(copied, env), /no sign-in is saved/);
  await assert.rejects(checkProjectCommand({}, copied, env), /no sign-in is saved/);
  assert.equal((await hookCommand('claude', 'PostToolUse', '{}', copied, env)).skipped, true);
  assert.deepEqual(seen, []);
});

test('the hooks are merged into the files of each harness, keep the settings of the person, and parse real payloads', () => {
  const dir = mkdtempSync(join(root, 'hooks-'));
  const mineStop = ['~/bin/my-tycho-talk hook notify', 'npx team-tycho-talk hook lint', 'echo "rebuild tycho-talk hook done"'];
  const mineClaude = {
    permissions: { allow: ['Bash(ls)'] },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }], Stop: mineStop.map((command) => ({ hooks: [{ type: 'command', command }] })) },
  };
  mkdirSync(join(dir, '.claude'));
  writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify(mineClaude));
  mkdirSync(join(dir, '.codex'));
  writeFileSync(join(dir, '.codex', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ matcher: '.*', hooks: [{ type: 'command', command: "'/usr/bin/node' '/old/path/app/cli/slides.mjs' hook codex Stop" }] }] } }));
  mkdirSync(join(dir, '.cursor'));
  writeFileSync(join(dir, '.cursor', 'hooks.json'), '{ not json');
  mkdirSync(join(dir, '.agents'));
  writeFileSync(
    join(dir, '.agents', 'hooks.json'),
    JSON.stringify({ sound: { enabled: true, Stop: [{ type: 'command', command: 'say done' }] }, 'tycho-talk': { enabled: false, timeoutMs: 5000, Stop: [{ type: 'command', command: 'say mine' }] } }),
  );
  const cli = '/opt/beeson/app/cli/tycho-talk.mjs';
  writeHarnessHooks(dir, cli);
  const failed = writeHarnessHooks(dir, cli);
  assert.deepEqual(failed.map((f) => f.path), ['.cursor/hooks.json']);
  assert.equal(readFileSync(join(dir, '.cursor', 'hooks.json'), 'utf8'), '{ not json');

  const claude = JSON.parse(readFileSync(join(dir, '.claude', 'settings.local.json'), 'utf8'));
  assert.deepEqual(claude.permissions, mineClaude.permissions);
  assert.deepEqual(Object.keys(claude.hooks).sort(), ['PostToolUse', 'PreToolUse', 'Stop', 'UserPromptSubmit']);
  assert.deepEqual(claude.hooks.PreToolUse[0], mineClaude.hooks.PreToolUse[0]);
  assert.equal(claude.hooks.PreToolUse.length, 2);
  const claudeStop = claude.hooks.Stop.flatMap((entry) => entry.hooks.map((h) => h.command));
  for (const command of mineStop) assert.ok(claudeStop.includes(command), command);
  assert.equal(claudeStop.filter((c) => /tycho-talk\.mjs' hook claude Stop$/.test(c)).length, 1);
  assert.equal(claudeStop.length, mineStop.length + 1);
  assert.match(claude.hooks.PostToolUse[0].matcher, /Edit/);

  const codex = JSON.parse(readFileSync(join(dir, '.codex', 'hooks.json'), 'utf8'));
  for (const event of ['PreToolUse', 'PostToolUse', 'Stop', 'UserPromptSubmit']) {
    assert.equal(codex.hooks[event].length, 1);
    assert.equal(codex.hooks[event][0].matcher, '.*');
    assert.match(codex.hooks[event][0].hooks[0].command, new RegExp(`hook codex ${event}$`));
  }
  const agy = JSON.parse(readFileSync(join(dir, '.agents', 'hooks.json'), 'utf8'));
  assert.deepEqual(agy.sound, { enabled: true, Stop: [{ type: 'command', command: 'say done' }] });
  const group = agy['tycho-talk'];
  assert.equal(group.enabled, false);
  assert.equal(group.timeoutMs, 5000);
  assert.equal(group.PreToolUse.length, 1);
  assert.match(group.PreToolUse[0].hooks[0].command, /hook antigravity PreToolUse$/);
  assert.deepEqual(group.Stop.map((h) => h.command).filter((c) => !/hook antigravity Stop$/.test(c)), ['say mine']);
  assert.equal(group.Stop.length, 2);

  rmSync(join(dir, '.cursor', 'hooks.json'));
  assert.deepEqual(writeHarnessHooks(dir, cli), []);
  const cursor = JSON.parse(readFileSync(join(dir, '.cursor', 'hooks.json'), 'utf8'));
  assert.equal(cursor.version, 1);
  assert.deepEqual(Object.keys(cursor.hooks).sort(), ['afterFileEdit', 'afterMCPExecution', 'afterShellExecution', 'beforeReadFile', 'stop']);
  assert.match(cursor.hooks.afterFileEdit[0].command, /hook cursor afterFileEdit$/);

  const claudePre = parseHookPayload('claude', 'PreToolUse', JSON.stringify({ session_id: 'abc 123', transcript_path: '/x', cwd: '/y', hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/y/index.html', old_string: 'a', new_string: 'b' } }));
  assert.deepEqual(claudePre, { agentId: 'abc-123', vendor: 'anthropic', model: 'Claude', harness: 'claude', phase: 'editing', snippet: 'b', turnDone: false, isPost: false, isPrompt: false });
  const codexPost = parseHookPayload('codex', 'PostToolUse', JSON.stringify({ session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'apply_patch', model: 'gpt-5.5-codex', tool_input: { command: 'x' } }));
  assert.deepEqual([codexPost.vendor, codexPost.model, codexPost.phase, codexPost.isPost], ['openai', 'gpt-5.5-codex', 'editing', true]);
  const cursorEdit = parseHookPayload('cursor', 'afterFileEdit', JSON.stringify({ conversation_id: 'c1', hook_event_name: 'afterFileEdit', file_path: '/y/index.html', edits: [{ old_string: 'a', new_string: 'Hello' }] }));
  assert.deepEqual([cursorEdit.agentId, cursorEdit.vendor, cursorEdit.phase, cursorEdit.snippet, cursorEdit.isPost], ['c1', 'other', 'editing', 'Hello', true]);
  const agyRead = parseHookPayload('antigravity', 'PreToolUse', JSON.stringify({ conversationId: 'g1', toolCall: { name: 'view_file', args: { AbsolutePath: '/y/index.html' } } }));
  assert.deepEqual([agyRead.agentId, agyRead.vendor, agyRead.model, agyRead.phase], ['g1', 'google', 'Gemini', 'reading']);
  const stop = parseHookPayload('codex', 'Stop', JSON.stringify({ session_id: 's1', prompt: 'secret' }));
  assert.equal(stop.turnDone, true);
  assert.equal(JSON.stringify(stop).includes('secret'), false);
});

test('the tycho-talk command runs through a symlinked bin', () => {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  symlinkSync(CLI, join(bin, 'tycho-talk'));
  const run = spawnSync(process.execPath, [join(bin, 'tycho-talk'), '--help'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^Usage: tycho-talk/);
});

test('two owners with the same agent session do not collide, and the agents of one owner and of a project are capped', () => {
  const people = lab.session.people;
  const agent = (owner, session) => people.updateAgent({ key: `${owner}:${session}`, ownerUserId: owner, ownerName: owner, vendor: 'openai', model: 'Codex', harness: 'codex', phase: 'working' });
  const a = agent('u_owner_a', 'same');
  const b = agent('u_owner_b', 'same');
  assert.notEqual(a.client, b.client);
  for (let i = 0; i < 5; i++) agent('u_owner_a', `s${i}`);
  assert.equal(people.list().filter((p) => p.agent?.owner === 'u_owner_a').length, 4);
  let full = null;
  for (let o = 0; o < 6 && full !== 'full'; o++) for (let i = 0; i < 4 && full !== 'full'; i++) full = agent(`u_owner_${o}x`, `s${i}`);
  assert.equal(full, 'full');
});

test('the verifier numbers the slides of a vertical stack as Reveal does, and refuses queued checks on close', async () => {
  const html = '<div class="slides"><section><h1>A</h1></section><section><section><h2>B</h2></section><!-- <section>x</section> --><section><h2>C</h2><script>"<section>"</script></section></section><section><h2>D</h2></section></div>';
  assert.deepEqual(leafSlides(html).map((s) => /<h\d>(\w)/.exec(s)[1]), ['A', 'B', 'C', 'D']);

  const verifier = new WarmVerifier({ warmChromeTabs: 1, warmChromeIdleMs: 0 }, {}, () => {}, 100);
  await verifier.acquire();
  const queued = verifier.acquire();
  const closing = verifier.close();
  await assert.rejects(queued, /closing/);
  await closing;
  await assert.rejects(verifier.acquire(), /closing/);

  const ending = new WarmVerifier({ warmChromeTabs: 1, warmChromeIdleMs: 0 }, {}, () => {}, 60_000);
  await ending.acquire();
  setTimeout(() => ending.release(), 50);
  const started = Date.now();
  await ending.close();
  assert.ok(Date.now() - started < 2000, 'close() goes on as soon as the last check ends');
});

test('the verifier sends a sheet of the steps of each checked slide in each mode, with a frame halfway through each fade', async (t) => {
  const deck = (slides) => blankDeckHtml('Verify').replace(/<div class="slides">[\s\S]*?\n<\/div>\n<\/div>/, `<div class="slides">${slides}</div>\n</div>`);
  const fragments = [1, 2, 3].map((n) => `<p class="fragment">Step ${n}</p>`).join('');
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir: join(root, 'verify-sheet-data'), repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, warmChromeTabs: 1, warmChromeIdleMs: 0 });
  const session = { root: mkdtempSync(join(root, 'verify-sheet-')), authority: { text: deck(`<section><h2>One</h2><p>A</p></section><section><h2>Steps</h2>${fragments}</section>`), version: 'v1' } };
  writeFileSync(join(session.root, 'tex.js'), '');
  const verifier = new WarmVerifier(config, { lease: (_id, _slug, _theme, work) => work(session) });
  t.after(() => verifier.close());
  const result = await verifier.check({ projectId: 'verify-sheet', projectSlug: 'verify-sheet', themeVersion: config.currentThemeVersion, changedOnly: true, includeImages: true });
  const size = (image) => {
    const png = Buffer.from(image.base64, 'base64');
    return png.readUInt32BE(16) * png.readUInt32BE(20);
  };
  for (const mode of ['dark', 'light']) {
    const sheets = result.images.filter((image) => image.mode === mode && image.kind === 'steps');
    assert.deepEqual(sheets.map((image) => image.slide), [1, 2], mode);
    assert.ok(size(sheets[1]) > 5 * size(sheets[0]), `${mode}: the sheet of 4 steps is not 5 times larger than the sheet of one step, hence it lacks the frames halfway through the fades`);
  }
});

test('a talk folder zip leaves out the live-show script', async () => {
  const dir = mkdtempSync(join(root, 'zip-'));
  mkdirSync(join(dir, 'theme'));
  writeFileSync(join(dir, 'theme', 'live-show.js'), 'x');
  writeFileSync(join(dir, 'theme', 'beeson.js'), 'y');
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
  const zip = await zipOf(dir, 'talk', { html: '<!doctype html><title>t</title>', bom: false, tex: null }, 1e8, () => true);
  const names = entries(await zip.piece(0, zip.size)).map((e) => e.name);
  assert.ok(names.includes('talk/theme/beeson.js'), names.join(', '));
  assert.ok(!names.some((n) => n.endsWith('live-show.js')), names.join(', '));
});

test('a busted media address is busted again with one clean query, and other parameters and the fragment are kept', () => {
  assert.equal(bustUrl('media/fig.png', 'aaa111'), 'media/fig.png?slides-v=aaa111');
  assert.equal(bustUrl('media/fig.png?slides-v=aaa111', 'bbb222'), 'media/fig.png?slides-v=bbb222');
  assert.equal(bustUrl(bustUrl('media/fig.png?', 'aaa111'), 'bbb222'), 'media/fig.png?slides-v=bbb222');
  assert.equal(bustUrl('media/a.mp4?t=1&slides-v=aaa111#t=2', 'bbb222'), 'media/a.mp4?t=1&slides-v=bbb222#t=2');
  assert.equal(stripBust('media/fig.png?slides-v=aaa111'), 'media/fig.png');
  assert.equal(stripBust('media/fig.png?slides-v=aaa111&w=2'), 'media/fig.png?w=2');
  assert.equal(mediaPathOf('././media/fig.png?slides-v=aaa111#x'), 'media/fig.png');
});

test('a refreshed image in an edited paragraph is saved with its clean address', async (t) => {
  const page = await sessionPage(browser, { deck: TEST_DECK });
  t.after(() => page.close());
  await page.evaluate(`${E}.session.managed(true)`);
  const from = '<p>Design the complete slide first, then break it up into steps.';
  const dark = '<img src="demo/figure-dark.png?a=1&amp;&amp;b=2#view" alt="" style="width: 40px; height: 20px">';
  const light = '<img src="demo/figure-light.png?" alt="light" style="width: 40px; height: 20px">';
  const authored = `<p>Design ${dark} the complete ${light} slide first, then break it up into steps.`;
  const text = page.source.replace(from, authored);
  assert.notEqual(text, page.source);
  assert.equal((await applyOn(page, text)).reload, false);
  const refreshed = bustUrl('demo/figure-dark.png?a=1&&b=2#view', 'abc123');
  assert.equal(refreshed, 'demo/figure-dark.png?a=1&b=2&slides-v=abc123#view');
  await page.evaluate(`document.querySelector('.reveal p img[alt=""]').setAttribute('src', ${JSON.stringify(refreshed)})`);
  const host = `document.querySelector('.reveal p img[alt=""]').closest('p')`;
  await page.evaluate(`Reveal.slide(...Object.values(Reveal.getIndices(${host}.closest('section'))))`);
  await front(page);
  await caretAtEnd(page, host);
  await typeKeys(page, ' Now');
  const saved = await page.evaluate(`${E}.render()`);
  const at = saved.indexOf(`<p>Design ${dark}`);
  const para = saved.slice(at, saved.indexOf('</p>', at) + 4);
  assert.ok(at >= 0 && para.startsWith(authored) && para.endsWith(' Now</p>'), para);
  assert.doesNotMatch(saved, /slides-v/);
});

test('a live head change of a title is applied, and of a stylesheet asks for a reload', async (t) => {
  const page = await sessionPage(browser, { deck: TEST_DECK });
  t.after(() => page.close());
  await page.evaluate(`${E}.session.managed(true)`);
  const title = /<title>[^<]*<\/title>/.exec(page.source)[0];
  const renamed = page.source.replace(title, '<title>A new title</title>');
  assert.equal((await applyOn(page, renamed)).reload, false);
  assert.equal(await page.evaluate('document.title'), 'A new title');
  const styled = renamed.replace('<title>A new title</title>', '<title>A new title</title>\n<link rel="stylesheet" href="extra.css">');
  assert.equal((await applyOn(page, styled)).reload, true);
  const scripted = renamed.replace('</head>', '<script src="figures/cr3bp.js"></script>\n</head>');
  assert.equal((await applyOn(page, scripted)).reload, true);
});

test('a TikZ figure keeps its parts when it is mounted again', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(deckUrl(join(REPO_ROOT, 'index.html'), ''));
  await page.waitFor(deckSettled);
  await page.waitFor(`!!document.querySelector('.tikz[data-figure="cr3bp"] > svg')`);
  const parts = await page.evaluate(`(async () => {
    const el = document.querySelector('.tikz[data-figure="cr3bp"]');
    const span = document.createElement('span');
    span.className = 'fragment';
    span.dataset.part = 'moon';
    el.append(span);
    Beeson.remountWidget(el);
    await new Promise((done) => setTimeout(done, 300));
    return { parts: el.querySelectorAll(':scope > [data-part]').length, same: el.contains(span), svg: !!el.querySelector(':scope > svg') };
  })()`);
  assert.deepEqual(parts, { parts: 1, same: true, svg: true });
});

for (const [deck, surface, labels] of [['index.html', '.surface[data-function="effective-potential"]', 5], ['test/pages/bundle.html', '.surface[data-bundle="ring"]', 4]]) test(`a surface keeps its labels and frees its buffers when it is mounted again (${deck})`, async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(deckUrl(join(REPO_ROOT, deck), ''));
  await page.waitFor(deckSettled);
  await page.waitFor(`!!document.querySelector('${surface} > canvas.surface-image')`);
  const kept = await page.evaluate(`(() => {
    const el = document.querySelector('${surface}');
    const labels = [...el.querySelectorAll(':scope > .label')];
    let freed = 0;
    const { BufferGeometry } = window.THREE ?? window.tycho.THREE;
    const dispose = BufferGeometry.prototype.dispose;
    BufferGeometry.prototype.dispose = function () { freed++; return dispose.call(this); };
    Beeson.remountWidget(el);
    BufferGeometry.prototype.dispose = dispose;
    const now = [...el.querySelectorAll(':scope > .label')];
    return {
      labels: labels.length,
      same: now.length === labels.length && now.every((label, i) => label === labels[i]),
      canvases: el.querySelectorAll(':scope > canvas.surface-image').length,
      mounted: Beeson.surfaces.some((s) => s.el === el),
      freed: freed > 0,
    };
  })()`);
  assert.deepEqual(kept, { labels, same: true, canvases: 1, mounted: true, freed: true });
});

test('a live show applies the first edit made before its first poll', async (t) => {
  const { srv, showLinkToken, session } = lab;
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.send('Network.enable');
  await page.send('Network.setBlockedURLs', { urls: ['*.session/live?*'] });
  await page.goto(`${srv.url}/s/${showLinkToken}/index.html`);
  await page.waitFor(`!!document.querySelector('.beeson-live-pill') && !!window.Reveal?.isReady()`);
  assert.equal(await page.evaluate(`document.querySelector('script[data-slides-version]').dataset.slidesVersion`), session.authority.version);

  const words = /<h1>([^<]+)<\/h1>/.exec(session.authority.text)[1];
  const at = session.authority.text.indexOf(words);
  session.authority.enter([{ start: at, end: at + words.length, text: 'The first live edit' }], 'test');
  await page.send('Network.setBlockedURLs', { urls: [] });
  await page.waitFor(`document.querySelector('.reveal .slides').textContent.includes('The first live edit')`);
  assert.equal(await page.evaluate(`document.querySelector('.beeson-live-pill').classList.contains('pending')`), false);
});

async function liveProject(title) {
  const { srv, alice } = lab;
  const created = await write(srv.url, alice.cookie, '/api/projects', { title, template: 'blank' });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const linked = await write(srv.url, alice.cookie, `/api/projects/${project.id}/show-link`, { enabled: true });
  assert.equal(linked.status, 200);
  const { showLinkToken } = await linked.json();
  return { project, showLinkToken, session: await srv.pool.get(project.id, project.slug, project.themeVersion) };
}

async function livePage(t, token) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__polls = 0;
      const fetched = window.fetch;
      window.fetch = (...args) => fetched(...args).then((res) => { if (String(args[0]).includes('.session/live?')) res.clone().text().then(() => window.__polls++); return res; });`,
  });
  await page.goto(`${lab.srv.url}/s/${token}/index.html`);
  await page.waitFor(`!!window.Reveal?.isReady() && window.__polls >= 2`);
  return page;
}

function retext(session, from, to) {
  const at = session.authority.text.indexOf(from);
  assert.ok(at >= 0, from);
  session.authority.enter([{ start: at, end: at + from.length, text: to }], 'test');
}

test('a show link of a poster takes the new size of its paper', async (t) => {
  const { srv, alice } = lab;
  const { project } = await (await write(srv.url, alice.cookie, '/api/projects', { title: 'Poster', kind: 'poster', template: 'better' })).json();
  const { showLinkToken } = await (await write(srv.url, alice.cookie, `/api/projects/${project.id}/show-link`, { enabled: true })).json();
  const session = await srv.pool.get(project.id, project.slug, project.themeVersion);
  const page = await livePage(t, showLinkToken);
  assert.equal(await page.evaluate(`document.querySelector('.reveal .slides').offsetHeight`), 1440);
  retext(session, 'data-paper="48in 36in"', 'data-paper="36in 48in"');
  await page.waitFor(`document.querySelector('.reveal .slides').offsetWidth === 1440 && document.querySelector('.reveal .slides').offsetHeight === 1920`);
});

test('a show link replaces only the changed slide on its first edit', async (t) => {
  const { showLinkToken, session } = await liveProject('First Edit Talk');
  const page = await livePage(t, showLinkToken);
  await page.evaluate(`Reveal.getCurrentSlide().__shown = true`);
  retext(session, 'Start editing here.', 'Edited in the browser.');
  await page.waitFor(`document.querySelector('.reveal .slides').textContent.includes('Edited in the browser.')`);
  assert.equal(await page.evaluate(`Reveal.getCurrentSlide().__shown === true`), true);
});

test('a live show update keeps the slide the presenter moved to', async (t) => {
  const { showLinkToken, session } = await liveProject('Moving Talk');
  const page = await livePage(t, showLinkToken);
  retext(session, 'Start editing here.', 'A first edit.');
  await page.waitFor(`document.querySelector('.reveal .slides').textContent.includes('A first edit.')`);
  await page.evaluate(`window.MathJax.typesetPromise = () => new Promise((done) => setTimeout(done, 500))`);
  retext(session, 'Beeson Group', 'Beeson Group, live');
  await page.waitFor(`!document.querySelector('.beeson-live-pill .apply').hidden`);
  await page.evaluate(`(document.querySelector('.beeson-live-pill .apply').click(), Reveal.next())`);
  await page.waitFor(`document.querySelector('.reveal .slides').textContent.includes('Beeson Group, live')`);
  await new Promise((done) => setTimeout(done, 800));
  assert.equal(await page.evaluate('Reveal.getIndices().h'), 1);
});

const putFile = (project, path, body) =>
  fetch(`${lab.srv.url}/api/projects/${project.id}/files/${path}`, { method: 'PUT', headers: { Cookie: lab.alice.cookie, Origin: lab.srv.url, 'x-slides-app': '1' }, body });

test('the hello answer of a session carries the media snapshot', async () => {
  const { srv, alice } = lab;
  const { project, session } = await liveProject('Hello Media Talk');
  assert.equal((await putFile(project, 'figures/chart.png', ONE_PX_PNG)).status, 200);
  const hash = session.mediaWatcher.snapshot()['figures/chart.png'];
  assert.ok(hash);
  const res = await write(srv.url, alice.cookie, `/p/${project.id}/.session/hello`, { name: '' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).media?.['figures/chart.png'], hash);
});

test('a live show and an editor reload an image supplied after the page loaded', async (t) => {
  const { srv, alice } = lab;
  const { project, showLinkToken, session } = await liveProject('Late Media Talk');
  retext(session, '<p class="sub">Beeson Group</p>', '<p class="sub">Beeson Group</p>\n    <img src="figures/late.png" alt="late" style="width: 40px; height: 20px">');
  const show = await livePage(t, showLinkToken);
  const editor = await browser.newPage();
  t.after(() => editor.close());
  const at = alice.cookie.indexOf('=');
  await editor.send('Network.setCookie', { name: alice.cookie.slice(0, at), value: alice.cookie.slice(at + 1), url: srv.url, path: `/p/${project.id}/` });
  await editor.goto(`${srv.url}/p/${project.id}/index.html?edit&session`);
  await editor.waitFor(`window.BeesonSession?.client?.()?.connection === 'online'`);
  const loaded = `document.querySelector('.reveal img[alt="late"]')?.naturalWidth > 0`;
  assert.equal(await show.evaluate(loaded), false);
  assert.equal(await editor.evaluate(loaded), false);
  assert.equal((await putFile(project, 'figures/late.png', ONE_PX_PNG)).status, 200);
  await front(show);
  await show.waitFor(loaded);
  await front(editor);
  await editor.waitFor(loaded);
});

test('a live show draws each logo with its own picture after the two files swap their names', async (t) => {
  const { srv, alice } = lab;
  const { project, showLinkToken, session } = await liveProject('Swapped Logos Talk');
  const svg = (width) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20"><rect width="${width}" height="20"/></svg>`;
  assert.equal((await putFile(project, 'figures/a.svg', svg(40))).status, 200);
  assert.equal((await putFile(project, 'figures/b.svg', svg(22))).status, 200);
  const body = session.authority.text.match(/<body[^>]*>/)[0];
  retext(session, body, '<body data-logo="figures/a.svg" data-lockup="figures/b.svg">');
  const show = await livePage(t, showLinkToken);
  const drawn = `Promise.all(['logo', 'lockup'].map((name) => new Promise((done) => { const i = new Image(); i.onload = () => done(i.naturalWidth); i.onerror = () => done(0); i.src = document.querySelector('.reveal').style.getPropertyValue('--' + name).slice(5, -2); }))).then((widths) => widths.join())`;
  await show.waitFor(`${drawn}.then((widths) => widths === '40,22')`);
  for (const [from, to] of [['a', 'c'], ['b', 'a'], ['c', 'b']]) assert.equal((await write(srv.url, alice.cookie, `/api/projects/${project.id}/files-rename`, { from: `figures/${from}.svg`, to: `figures/${to}.svg` })).status, 200);
  assert.match(session.authority.text, /<body data-logo="figures\/b\.svg" data-lockup="figures\/a\.svg">/);
  await front(show);
  await show.waitFor(`document.body.dataset.logo.includes('figures/b.svg')`);
  await show.waitFor(`${drawn}.then((widths) => widths === '40,22')`, 5000).catch(async () => assert.equal(await show.evaluate(drawn), '40,22'));
});

test('an editor of the app typesets the labels of a surface and of a backdrop, on the first slide and on the others', async (t) => {
  const { srv, alice } = lab;
  const created = await write(srv.url, alice.cookie, '/api/projects', { title: 'Typeset Labels Talk', template: 'demo' });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  retext(await srv.pool.get(project.id, project.slug, project.themeVersion), 'data-half="1.128">', 'data-half="1.128"><span class="label">Start</span>');
  const editor = await browser.newPage();
  t.after(() => editor.close());
  const at = alice.cookie.indexOf('=');
  await editor.send('Network.setCookie', { name: alice.cookie.slice(0, at), value: alice.cookie.slice(at + 1), url: srv.url, path: `/p/${project.id}/` });
  await editor.goto(`${srv.url}/p/${project.id}/index.html?edit&session`);
  const typeset = `label.querySelector(':scope > mjx-container:not([data-mjx-error]) > svg')`;
  const labels = `[...document.querySelectorAll('.surface > .label, .backdrop > .label')].map((label) => (${typeset} ? 'typeset' : label.textContent))`;
  await editor.waitFor(`${labels}.filter((label) => label === 'typeset').length === 8`).catch(() => {});
  assert.deepEqual(await editor.evaluate(labels), Array(8).fill('typeset'));
  assert.deepEqual(editor.errors, []);
});

test('an editor of the app typesets the labels of the slides mounted by a copy made before MathJax is loaded', async (t) => {
  const { srv, alice } = lab;
  const created = await write(srv.url, alice.cookie, '/api/projects', { title: 'Early Copy Talk', template: 'demo' });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const editor = await browser.newPage();
  t.after(() => editor.close());
  const at = alice.cookie.indexOf('=');
  await editor.send('Network.setCookie', { name: alice.cookie.slice(0, at), value: alice.cookie.slice(at + 1), url: srv.url, path: `/p/${project.id}/` });
  await editor.send('Fetch.enable', { patterns: [{ urlPattern: '*tex-svg.js*' }] });
  const paused = editor.next('Fetch.requestPaused', 60_000);
  await editor.goto(`${srv.url}/p/${project.id}/index.html?edit&session`);
  await paused;
  await editor.waitFor(`window.BeesonSession?.client?.()?.connection === 'online'`);
  assert.equal(await editor.evaluate(`(async () => { await window.BeesonEditor.ready; await window.BeesonEditor.exec('slide.duplicate'); return !!window.MathJax?.startup?.promise; })()`), false);
  await editor.send('Fetch.disable');
  const typeset = `label.querySelector(':scope > mjx-container:not([data-mjx-error]) > svg')`;
  const labels = `[...document.querySelectorAll('.surface > .label, .backdrop > .label')].map((label) => (${typeset} ? 'typeset' : label.textContent))`;
  await editor.waitFor(`${labels}.every((label) => label === 'typeset')`).catch(() => {});
  assert.deepEqual(await editor.evaluate(labels), Array(7).fill('typeset'));
  assert.deepEqual(editor.errors, []);
});

test('an editor of the app colors the code of a slide', async (t) => {
  const { srv, alice } = lab;
  const created = await write(srv.url, alice.cookie, '/api/projects', { title: 'Colored Code Talk', template: 'demo' });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const editor = await browser.newPage();
  t.after(() => editor.close());
  const at = alice.cookie.indexOf('=');
  await editor.send('Network.setCookie', { name: alice.cookie.slice(0, at), value: alice.cookie.slice(at + 1), url: srv.url, path: `/p/${project.id}/` });
  await editor.goto(`${srv.url}/p/${project.id}/index.html?edit&session`);
  await editor.waitFor(`window.BeesonSession?.client?.()?.connection === 'online'`);
  await editor.evaluate(`Reveal.slide(...Object.values(Reveal.getIndices(document.querySelector('pre > code').closest('section'))))`);
  const colored = `(CSS.highlights.get('beeson-code-keyword')?.size ?? 0) > 0`;
  await editor.waitFor(colored).catch(() => {});
  assert.equal(await editor.evaluate(colored), true);
  assert.deepEqual(editor.errors, []);
});

test('an edit in an editor opened before a sync that changed a stylesheet of the head keeps the synced slides', async (t) => {
  const { srv, alice } = lab;
  const { project, session } = await liveProject('Stale Editor Talk');
  const editor = await browser.newPage();
  t.after(() => editor.close());
  const at = alice.cookie.indexOf('=');
  await editor.send('Network.setCookie', { name: alice.cookie.slice(0, at), value: alice.cookie.slice(at + 1), url: srv.url, path: `/p/${project.id}/` });
  await editor.goto(`${srv.url}/p/${project.id}/index.html?edit&session`);
  await editor.waitFor(`window.BeesonSession?.client?.()?.connection === 'online'`);

  const before = session.authority.text;
  const stylesheet = '<link rel="stylesheet" href="media/talk.css">';
  const slide = '<section>\n  <h2>Synced slide</h2>\n  <p>Written by an agent.</p>\n</section>\n';
  const synced = before.replace('<link rel="stylesheet" href="theme/beeson.css">', `<link rel="stylesheet" href="theme/beeson.css">\n${stylesheet}`).replace('</div>\n</div>', `${slide}</div>\n</div>`);
  assert.notEqual(synced, before);
  assert.equal((await putFile(project, 'index.html', synced)).status, 200);
  await editor.waitFor(`window.BeesonSession.client().reloadPending`);

  const served = async (words) => {
    const deadline = Date.now() + 15_000;
    while (!session.authority.text.includes(words) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));
    await editor.waitFor(`window.BeesonSession.client().acked()`);
    const text = session.authority.text;
    assert.ok(text.includes(words), `the edit ${words} is saved`);
    assert.ok(text.includes(stylesheet), 'the stylesheet of the sync is kept');
    assert.ok(text.includes(slide), 'the slide of the sync is kept');
  };
  const typed = `document.querySelector('.reveal .slides > section:nth-child(2) p')`;
  await editor.evaluate(`Reveal.slide(1)`);
  await front(editor);
  await caretAtEnd(editor, typed);
  await typeKeys(editor, ' Now');
  await served('Start editing here. Now');
  await caretAtEnd(editor, typed);
  await typeKeys(editor, ' again');
  await served('Start editing here. Now again');

  await editor.evaluate(`window.BeesonSession.client().reloadNow()`).catch((e) => assert.match(String(e), /navigated or closed/));
  await editor.waitFor(`window.BeesonSession?.client?.()?.connection === 'online' && !!document.querySelector('link[href="media/talk.css"]')`);
  assert.equal(await editor.evaluate(`[...document.querySelectorAll('.reveal .slides > section h2')].some((h) => h.textContent === 'Synced slide')`), true);
  assert.equal(await editor.evaluate(`${typed}.textContent`), 'Start editing here. Now again');
});

test('a slide copied from one project is pasted into another with its files, without asking for a folder', async (t) => {
  const { srv, alice } = lab;
  const from = await liveProject('Copied From Talk');
  const into = await liveProject('Pasted Into Talk');
  assert.equal((await putFile(from.project, 'figures/carried.png', ONE_PX_PNG)).status, 200);
  retext(from.session, '<p>Start editing here.</p>', '<p>Start editing here.</p>\n  <img src="figures/carried.png" alt="carried">');
  const at = alice.cookie.indexOf('=');
  const editor = async (project) => {
    const page = await browser.newPage({ width: 1600, height: 1000 });
    t.after(() => page.close());
    await page.send('Network.setCookie', { name: alice.cookie.slice(0, at), value: alice.cookie.slice(at + 1), url: srv.url, path: '/' });
    await page.goto(`${srv.url}/p/${project.id}/index.html?edit&still&edit-platform=other&session`);
    await page.waitFor(`window.BeesonSession?.client?.()?.connection === 'online'`);
    await page.waitFor(`document.querySelectorAll('.beeson-edit-nav .row').length === 2`);
    return page;
  };
  const text = await copySlide(await editor(from.project), 'First slide');
  assert.ok(text.includes('figures/carried.png'), text.slice(0, 300));
  const page = await editor(into.project);
  await pasteSlides(page, 'First slide', text);
  await page.waitFor(`window.__pasted !== false || !!document.querySelector('dialog.deck-folder[open]')`, 30000);
  assert.equal(await page.evaluate(`!!document.querySelector('dialog.deck-folder[open]')`), false, 'the paste asked for the folder of the project it was copied from');
  await pasted(page);
  assert.equal((await status(page)).message?.includes('not copied') ?? false, false);
  await page.waitFor(`[...document.querySelectorAll('.reveal img[alt="carried"]')].some((i) => i.naturalWidth > 0)`);
  await page.waitFor(`window.BeesonEditor.render().includes('src="figures/carried.png"')`);
  const read = async () => (await fetch(`${srv.url}/api/projects/${into.project.id}/files/figures/carried.png?raw=1`, { headers: { Cookie: alice.cookie } })).status;
  for (let i = 0; i < 100 && (await read()) !== 200; i++) await new Promise((done) => setTimeout(done, 100));
  assert.equal(await read(), 200);
});

test('a read-only agent turn leaves the local save of a person to the person', async () => {
  const { srv, token, env } = lab;
  const { project, session } = await liveProject('Read Only Talk');
  await loginCommand({ serverUrl: srv.url, token }, env);
  const dir = join(root, 'read-only-talk');
  await openProjectCommand(project.slug, dir, env);
  const file = join(dir, 'index.html');
  const turns = [
    ['codex', 'gpt-5.5', 'ro-codex', [['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }], ['PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }]]],
    ['claude', 'Claude Fable 5.2', 'ro-claude', [['PreToolUse', { tool_name: 'Read', tool_input: { file_path: file } }]]],
  ];
  for (const [harness, model, id, calls] of turns) {
    const saved = `Saved by Alice in ${id}.`;
    writeFileSync(file, readFileSync(file, 'utf8').replace(/<p>(Start editing here\.|Saved by Alice in [^<]*)<\/p>/, `<p>${saved}</p>`));
    for (const [event, call] of calls) assert.equal((await hookCommand(harness, event, JSON.stringify({ hook_event_name: event, session_id: id, model, ...call }), dir, env)).ok, true);
    const stop = await hookCommand(harness, 'Stop', JSON.stringify({ hook_event_name: 'Stop', session_id: id, model }), dir, env);
    assert.equal(stop.ok, true);
    assert.equal(stop.versionId, null, harness);
    assert.ok(session.authority.text.includes(saved), harness);
  }
  assert.deepEqual(session.history.list().versions.filter((v) => v.origin?.kind === 'agent'), []);
});

const HOOK_FILES = { claude: '.claude/settings.local.json', codex: '.codex/hooks.json', cursor: '.cursor/hooks.json' };
const matches = (matcher, tool) => !matcher || matcher === '*' || (/^[\w\s,|-]+$/.test(matcher) ? matcher.split(/[|,]/).map((m) => m.trim()).includes(tool) : new RegExp(matcher).test(tool));

async function fire(dir, env, harness, event, payload) {
  const { hooks } = JSON.parse(readFileSync(join(dir, HOOK_FILES[harness]), 'utf8'));
  let answer = null;
  for (const entry of hooks[event] ?? []) {
    if (!matches(entry.matcher, payload.tool_name ?? '')) continue;
    for (const { command } of entry.hooks ?? [entry]) {
      const ours = command.match(/ hook (\w+) (\w+)$/);
      if (ours) answer = await hookCommand(ours[1], ours[2], JSON.stringify({ hook_event_name: event, ...payload }), dir, env);
    }
  }
  return answer;
}

async function hookedProject(title, dir) {
  const { srv, token, env } = lab;
  const { project, session } = await liveProject(title);
  await loginCommand({ serverUrl: srv.url, token }, env);
  await openProjectCommand(project.slug, dir, env);
  const file = join(dir, 'index.html');
  const edit = (text) => writeFileSync(file, readFileSync(file, 'utf8').replace(/<p>(Start editing here\.|Edited in [^<]*)<\/p>/, `<p>${text}</p>`));
  return { session, env, edit };
}

test('an agent edit made in a shell or by another tool is a version of the agent', async () => {
  const dir = join(root, 'shell-edit-talk');
  const { session, env, edit } = await hookedProject('Shell Edit Talk', dir);
  const turns = [
    ['claude', { session_id: 'sh-bash' }, 'PreToolUse', 'PostToolUse', 'Stop', { tool_name: 'Bash', tool_input: { command: "sed -i '' 's/a/b/' index.html" } }],
    ['claude', { session_id: 'sh-mcp' }, 'PreToolUse', 'PostToolUse', 'Stop', { tool_name: 'mcp__files__write_file', tool_input: { path: 'index.html' } }],
    ['cursor', { conversation_id: 'sh-cursor' }, 'beforeShellExecution', 'afterShellExecution', 'stop', { command: "sed -i '' 's/a/b/' index.html" }],
  ];
  for (const [harness, ids, before, after, stop, call] of turns) {
    const text = `Edited in ${Object.values(ids)[0]}.`;
    await fire(dir, env, harness, before, { ...ids, ...call });
    edit(text);
    await fire(dir, env, harness, after, { ...ids, ...call });
    const done = await fire(dir, env, harness, stop, ids);
    assert.ok(done?.versionId, `${harness} ${call.tool_name ?? call.command}`);
    const version = session.history.list().versions.find((v) => v.id === done.versionId);
    assert.deepEqual([version?.origin?.kind, version?.origin?.harness], ['agent', harness]);
    assert.ok(session.authority.text.includes(text));
  }
});

test('an agent turn cut off before its Stop is closed by the next prompt of the conversation', async () => {
  const dir = join(root, 'cut-off-talk');
  const { session, env, edit } = await hookedProject('Cut Off Talk', dir);
  for (const [harness, tool] of [['claude', 'Edit'], ['codex', 'apply_patch']]) {
    const ids = { session_id: `cut-${harness}` };
    const closed = [];
    for (const n of [1, 2]) {
      const prompt = await fire(dir, env, harness, 'UserPromptSubmit', { ...ids, prompt: 'go on' });
      if (n === 2) closed.push(prompt?.versionId);
      await fire(dir, env, harness, 'PreToolUse', { ...ids, tool_name: tool });
      edit(`Edited in turn ${n} of ${harness}.`);
      await fire(dir, env, harness, 'PostToolUse', { ...ids, tool_name: tool });
    }
    closed.push((await fire(dir, env, harness, 'Stop', ids))?.versionId);
    const versions = session.history.list().versions.filter((v) => v.origin?.harness === harness);
    assert.deepEqual(versions.map((v) => v.id).sort(), [...closed].sort(), harness);
    assert.equal(new Set(closed).size, 2, harness);
  }
});

test('concurrent raw PUTs serialize with If-Match / expected sha256 and CLI preserves mid-upload edits', async (t) => {
  const { srv, alice, project } = lab;
  const authHeader = { Cookie: alice.cookie, Origin: srv.url, 'x-slides-app': '1' };
  const put0 = await fetch(`${srv.url}/api/projects/${project.id}/files/figures/race.js`, { method: 'PUT', headers: authHeader, body: 'const v = 0;\n' });
  assert.equal(put0.status, 200);
  const sha0 = createHash('sha256').update('const v = 0;\n').digest('hex');
  const [r1, r2] = await Promise.all([
    fetch(`${srv.url}/api/projects/${project.id}/files/figures/race.js`, { method: 'PUT', headers: { ...authHeader, 'x-slides-expected-sha256': sha0 }, body: 'const v = 1;\n' }),
    fetch(`${srv.url}/api/projects/${project.id}/files/figures/race.js`, { method: 'PUT', headers: { ...authHeader, 'x-slides-expected-sha256': sha0 }, body: 'const v = 2;\n' }),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);

  const work = join(root, 'cli-race');
  const baseBody = Buffer.from('base\n');
  const v1Body = Buffer.from('local-v1\n');
  const v2Body = Buffer.from('local-v2-during-upload\n');
  const remoteBody = Buffer.from('remote-conflict\n');
  let mode = 'upload-200';
  let serverBody = baseBody;
  const fake = createServer((req, res) => {
    const url = req.url ?? '';
    if (url.endsWith('/files')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ files: [{ path: 'preamble.tex', size: serverBody.length, mtimeMs: 1 }] }));
      return;
    }
    if (url.includes('/files/preamble.tex') && req.method === 'GET') {
      res.end(serverBody);
      return;
    }
    if (url.includes('/files/preamble.tex') && req.method === 'PUT') {
      req.resume();
      req.on('end', () => {
        writeFileSync(join(work, 'preamble.tex'), v2Body);
        if (mode === 'upload-200') {
          serverBody = v1Body;
          res.statusCode = 200;
          res.end('{"ok":true}');
        } else {
          serverBody = remoteBody;
          res.statusCode = 409;
          res.end('{}');
        }
      });
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((done) => fake.listen(0, '127.0.0.1', done));
  t.after(() => fake.close());

  const origin = `http://127.0.0.1:${fake.address().port}`;
  const credFile = join(root, 'race-creds.json');
  writeFileSync(credFile, JSON.stringify({ origins: { [origin]: { token: 'tok', login: 'alice' } } }));
  const raceEnv = { ...process.env, TYCHO_TALK_CLI_CONFIG: credFile, TYCHO_TALK_CLI_TOKEN: '' };
  mkdirSync(join(work, '.slides-sync'), { recursive: true });
  writeFileSync(join(work, 'preamble.tex'), v1Body);
  writeFileSync(
    join(work, '.slides-sync', 'state.json'),
    JSON.stringify({
      serverUrl: origin,
      projectId: 'p1',
      files: { 'preamble.tex': { sha: createHash('sha256').update(baseBody).digest('hex'), remote: { size: baseBody.length, mtimeMs: 1 }, local: { size: baseBody.length, mtimeMs: 1 } } },
    }),
  );

  const firstSync = await syncProjectCommand(work, raceEnv);
  assert.deepEqual(firstSync.uploaded, ['preamble.tex']);
  assert.equal(readSyncState(work).files['preamble.tex'].local, null);

  mode = 'upload-409';
  serverBody = baseBody;
  writeFileSync(
    join(work, '.slides-sync', 'state.json'),
    JSON.stringify({
      serverUrl: origin,
      projectId: 'p1',
      files: { 'preamble.tex': { sha: createHash('sha256').update(baseBody).digest('hex'), remote: { size: baseBody.length, mtimeMs: 1 }, local: { size: 0, mtimeMs: 0 } } },
    }),
  );
  writeFileSync(join(work, 'preamble.tex'), v1Body);
  const secondSync = await syncProjectCommand(work, raceEnv);
  assert.equal(secondSync.conflicts.length, 2);
  const savedContents = secondSync.conflicts.map((c) => readFileSync(join(work, c.kept), 'utf8')).sort();
  assert.deepEqual(savedContents, [v1Body.toString('utf8'), v2Body.toString('utf8')].sort());
});

test('open refuses an unsafe project slug when no folder is named', async (t) => {
  const fake = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ projects: [{ id: 'p-bad', slug: '../escape', title: 'Bad' }] }));
  });
  await new Promise((done) => fake.listen(0, '127.0.0.1', done));
  t.after(() => fake.close());
  const origin = `http://127.0.0.1:${fake.address().port}`;
  const credFile = join(root, 'slug-creds.json');
  writeFileSync(credFile, JSON.stringify({ origins: { [origin]: { token: 'tok', login: 'alice' } } }));
  await assert.rejects(openProjectCommand('p-bad', null, { ...process.env, TYCHO_TALK_CLI_CONFIG: credFile, TYCHO_TALK_CLI_TOKEN: '' }, { server: origin }), /unsafe project slug/);
});

test('verifier tracks parent vertical stack attributes, stops at .slides, and includes root tex.js in inputsStamp', () => {
  const a = '<div class="slides"><section class="stack" style="color: red"><section><h2>One</h2></section></section></div><section><h2>Outside</h2></section>';
  const b = '<div class="slides"><section class="stack" style="color: blue"><section><h2>One</h2></section></section></div><section><h2>Outside</h2></section>';
  assert.equal(leafSlides(a).length, 1);
  assert.notEqual(leafSlides(a)[0], leafSlides(b)[0]);

  const stampDir = mkdtempSync(join(root, 'stamp-'));
  writeFileSync(join(stampDir, 'tex.js'), 'window.A = 1;\n');
  const s1 = inputsStamp(stampDir, null);
  writeFileSync(join(stampDir, 'tex.js'), 'window.A = 12345;\n');
  const s2 = inputsStamp(stampDir, null);
  assert.notEqual(s1, s2);
});

test('a file replaced while the CLI records an upload or a 409 is never cached with the digest of other bytes', async (t) => {
  const work = join(root, 'cli-replace');
  const file = join(work, 'preamble.tex');
  const baseBody = Buffer.from('base\n');
  const v1Body = Buffer.from('local-v1\n');
  const v2Body = Buffer.from('local-v2, put in place while the upload was recorded\n');
  const remoteBody = Buffer.from('remote-conflict\n');
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  let mode = 'upload-200';
  let serverBody = baseBody;
  let replaceAfterReading = null;
  const realRead = fs.readFileSync;
  fs.readFileSync = function (target, ...rest) {
    const bytes = realRead.call(this, target, ...rest);
    if (typeof target === 'number' && replaceAfterReading && Buffer.isBuffer(bytes) && bytes.equals(replaceAfterReading)) {
      replaceAfterReading = null;
      fs.writeFileSync(join(work, 'replacement'), v2Body);
      fs.renameSync(join(work, 'replacement'), file);
    }
    return bytes;
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.readFileSync = realRead;
    syncBuiltinESMExports();
  });
  const fake = createServer((req, res) => {
    const url = req.url ?? '';
    if (url.endsWith('/files')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ files: [{ path: 'preamble.tex', size: serverBody.length, mtimeMs: 1 }] }));
      return;
    }
    if (url.includes('/files/preamble.tex') && req.method === 'GET') {
      res.end(serverBody);
      return;
    }
    if (url.includes('/files/preamble.tex') && req.method === 'PUT') {
      const parts = [];
      req.on('data', (part) => parts.push(part));
      req.on('end', () => {
        const sent = Buffer.concat(parts);
        if (mode === 'upload-409') {
          serverBody = remoteBody;
          replaceAfterReading = remoteBody;
          res.statusCode = 409;
          res.end('{}');
          return;
        }
        serverBody = sent;
        if (mode === 'upload-200') replaceAfterReading = sent;
        res.end('{"ok":true}');
      });
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((done) => fake.listen(0, '127.0.0.1', done));
  t.after(() => fake.close());
  const origin = `http://127.0.0.1:${fake.address().port}`;
  const credFile = join(root, 'replace-creds.json');
  writeFileSync(credFile, JSON.stringify({ origins: { [origin]: { token: 'tok', login: 'alice' } } }));
  const replaceEnv = { ...process.env, TYCHO_TALK_CLI_CONFIG: credFile, TYCHO_TALK_CLI_TOKEN: '' };
  const startFrom = (local) => {
    mkdirSync(join(work, '.slides-sync'), { recursive: true });
    writeFileSync(file, v1Body);
    writeFileSync(join(work, '.slides-sync', 'state.json'), JSON.stringify({ serverUrl: origin, projectId: 'p1', files: { 'preamble.tex': { sha: sha(baseBody), remote: { size: baseBody.length, mtimeMs: 1 }, local } } }));
  };
  const assertCacheTrue = () => {
    const cached = readSyncState(work).files['preamble.tex'];
    const now = statSync(file);
    if (cached.local && cached.local.size === now.size && cached.local.mtimeMs === now.mtimeMs) assert.equal(cached.sha, sha(readFileSync(file)), 'the cached digest belongs to the bytes on disk');
  };

  startFrom({ size: baseBody.length, mtimeMs: 1 });
  assert.deepEqual((await syncProjectCommand(work, replaceEnv)).uploaded, ['preamble.tex']);
  assert.equal(replaceAfterReading, null, 'the file was replaced while the upload was recorded');
  assertCacheTrue();
  mode = 'plain';
  assert.deepEqual((await syncProjectCommand(work, replaceEnv)).uploaded, ['preamble.tex']);
  assert.ok(serverBody.equals(v2Body));

  mode = 'upload-409';
  serverBody = baseBody;
  startFrom({ size: 0, mtimeMs: 0 });
  await syncProjectCommand(work, replaceEnv);
  assert.equal(replaceAfterReading, null, 'the file was replaced while the 409 was recorded');
  assertCacheTrue();
});

test('two processes that find the same stale sync lock never both take it', async (t) => {
  const work = join(root, 'stale-lock');
  mkdirSync(join(work, '.slides-sync'), { recursive: true });
  const lock = join(work, '.slides-sync', 'sync.lock');
  const staleToken = `${spawnSync(process.execPath, ['-e', '']).pid}:000000000000`;
  writeFileSync(lock, staleToken);
  const inside = join(work, 'inside');
  const childIn = join(work, 'child-in');
  const childScript = `import { locked } from ${JSON.stringify(pathToFileURL(CLI).href)};
import { rmSync, writeFileSync } from 'node:fs';
await locked(${JSON.stringify(work)}, async () => {
  writeFileSync(${JSON.stringify(inside)}, 'child', { flag: 'wx' });
  writeFileSync(${JSON.stringify(childIn)}, '');
  await new Promise((done) => setTimeout(done, 800));
  rmSync(${JSON.stringify(inside)});
});`;
  let child = null;
  let exited = null;
  const realRm = fs.rmSync;
  fs.rmSync = function (target, ...rest) {
    if (target === lock && !child && fs.readFileSync(lock, 'utf8') === staleToken) {
      child = spawn(process.execPath, ['--input-type=module', '-e', childScript], { stdio: 'inherit' });
      exited = new Promise((done) => child.on('exit', done));
      const until = Date.now() + 1500;
      while (!fs.existsSync(childIn) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
    return realRm.call(this, target, ...rest);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.rmSync = realRm;
    syncBuiltinESMExports();
  });
  await locked(work, async () => {
    writeFileSync(inside, 'parent', { flag: 'wx' });
    await new Promise((done) => setTimeout(done, 50));
    rmSync(inside);
  });
  assert.ok(child, 'a second process came for the stale lock while it was taken over');
  assert.equal(await exited, 0);
});

test('the verifier finds slides as the editor does, follows the slides of Reveal, and rechecks every slide when the head or a staged file changes', async (t) => {
  const deck = (slides, head = '') =>
    blankDeckHtml('Verify')
      .replace(/<div class="slides">[\s\S]*?\n<\/div>\n<\/div>/, `<div class="slides">${slides}</div>\n</div>`)
      .replace('</head>', `${head}</head>`);
  const quoted = '<section><h2>One</h2><p title="Type </div> to close the container">A</p></section><section><h2>Two</h2></section>';
  assert.equal(leafSlides(deck(quoted)).length, 2);
  const parent = (style) => `<section data-label="x > y" style="${style}"><section><h2>One</h2></section></section>`;
  assert.notEqual(leafSlides(deck(parent('color: red')))[0], leafSlides(deck(parent('color: blue')))[0]);

  const stampDir = mkdtempSync(join(root, 'stamp-data-'));
  const before = inputsStamp(stampDir, null);
  mkdirSync(join(stampDir, 'data'));
  writeFileSync(join(stampDir, 'data', 'paths.json'), '[]');
  assert.notEqual(inputsStamp(stampDir, null), before);

  const deckRoot = mkdtempSync(join(root, 'verify-deck-'));
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir: join(root, 'verify-data'), repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, warmChromeTabs: 1, warmChromeIdleMs: 0 });
  const session = { root: deckRoot, authority: { text: deck(quoted), version: 'v1' } };
  const verifier = new WarmVerifier(config, { lease: (_id, _slug, _theme, work) => work(session) });
  t.after(() => verifier.close());
  const changed = () => verifier.check({ projectId: 'verify', projectSlug: 'verify', themeVersion: config.currentThemeVersion, changedOnly: true, includeImages: false });

  assert.deepEqual((await changed()).slidesChecked, [1, 2]);
  assert.deepEqual((await changed()).slidesChecked, []);
  session.authority = { text: deck(quoted, '<style>h2 { letter-spacing: 4px; }</style>\n'), version: 'v2' };
  assert.deepEqual((await changed()).slidesChecked, [1, 2]);
  mkdirSync(join(deckRoot, 'data'));
  writeFileSync(join(deckRoot, 'data', 'paths.json'), '[]');
  assert.deepEqual((await changed()).slidesChecked, [1, 2]);

  session.authority = { text: deck('<section><p>Intro<section><h2>B</h2></section><section><h2>C</h2></section></section>'), version: 'v3' };
  const unclosed = await changed();
  assert.deepEqual([unclosed.slidesChecked, unclosed.totalSlides], [[1, 2], 2]);
  assert.deepEqual((await changed()).slidesChecked, [1, 2]);
});

test('the verifier blames a moved heading that ties with a settled slide, and reports a slide whose later steps it did not check', async (t) => {
  const at = (slideNo, top) => ({ name: `slide ${slideNo}`, slideNo, layout: 'content', allow: null, heading: { left: 100, top } });
  const blamed = (slides, settled) => headingProblems(slides, settled).map((p) => p.slide.slideNo);
  assert.deepEqual(blamed([at(1, 140), at(2, 100)]), [2]);
  assert.deepEqual(blamed([at(1, 140), at(2, 100)], (s) => s.slideNo === 2), [1]);
  assert.deepEqual(blamed([at(1, 140), at(2, 140), at(3, 100)], (s) => s.slideNo === 3), [1, 2]);
  const [offSettled] = headingProblems([at(1, 100), at(2, 100), at(3, 100), at(4, 140)], (s) => s.slideNo === 4);
  assert.match(offSettled.text, /than on slide 4, which this check left as it was, whose heading is 100 px from the left and 140 px from the top: take the padding-top or the translate off whichever of these slides has one/);
  assert.match(headingProblems([at(1, 140), at(2, 100), at(3, 100)])[0].text, /than on most slides of the layout content, whose heading/);

  const deck = (slides) => blankDeckHtml('Verify').replace(/<div class="slides">[\s\S]*?\n<\/div>\n<\/div>/, `<div class="slides">${slides}</div>\n</div>`);
  const two = (style) => `<section><h2${style}>One</h2><p>A</p></section><section><h2>Two</h2><p>B</p></section>`;
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir: join(root, 'verify-steps-data'), repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, warmChromeTabs: 1, warmChromeIdleMs: 0 });
  const session = { root: mkdtempSync(join(root, 'verify-steps-')), authority: { text: deck(two('')), version: 'v1' } };
  writeFileSync(join(session.root, 'tex.js'), '');
  const verifier = new WarmVerifier(config, { lease: (_id, _slug, _theme, work) => work(session) }, () => {}, undefined, 2);
  t.after(() => verifier.close());
  const changed = () => verifier.check({ projectId: 'verify-steps', projectSlug: 'verify-steps', themeVersion: config.currentThemeVersion, changedOnly: true, includeImages: false });

  assert.deepEqual((await changed()).problems, []);
  session.authority = { text: deck(two(' style="translate: 0 40px"')), version: 'v2' };
  const moved = await changed();
  assert.deepEqual(moved.slidesChecked, [1]);
  assert.deepEqual([...new Set(moved.problems.map((p) => `${p.slide} ${p.kind}`))], ['1 heading']);
  const allowed = '<section data-allow="heading"><h2 style="translate: 0 40px">Off</h2><p>A</p></section>';
  session.authority = { text: deck(allowed), version: 'v3' };
  await changed();
  session.authority = { text: deck(`${allowed}<section><h2>Three</h2><p>C</p></section><section><h2>Four</h2><p>D</p></section>`), version: 'v4' };
  const beside = await changed();
  assert.deepEqual([beside.slidesChecked, beside.problems], [[2, 3], []]);

  const fragments = [1, 2, 3, 4].map((n) => `<p class="fragment">Step ${n}</p>`).join('');
  session.authority = { text: deck(`${two('')}<section><h2>Steps</h2>${fragments}</section>`), version: 'v5' };
  const long = await changed();
  assert.ok(long.problems.some((p) => p.slide === 3 && p.kind === 'steps'), JSON.stringify(long.problems));
});
