import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkProjectCommand, hookCommand, listProjectsCommand, loginCommand, openProjectCommand, syncProjectCommand } from '../cli/slides.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ONE_PX_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function login(base, loginName, name, isOrgMember = false) {
  const res = await fetch(`${base}/api/auth/dev-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: loginName, name, isOrgMember }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const { user } = await res.json();
  return { cookie, user };
}

test('CLI sync, harness hooks, agent presence, per-turn history, warm Chrome overlap check, and live-show injection', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-agent-test-'));
  const dataDir = join(root, 'data');
  const cliConfig = join(root, 'cli-config.json');
  const localDir = join(root, 'local-talk');

  const config = loadConfig(
    {},
    {
      host: '127.0.0.1',
      port: 0,
      dataDir,
      repoRoot: REPO_ROOT,
      devAuth: true,
      secureCookies: false,
      adminLogins: ['alice'],
      warmChromeTabs: 1,
      warmChromeIdleMs: 60_000,
    },
  );
  const srv = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await srv.close();
    rmSync(root, { recursive: true, force: true });
  });

  const alice = await login(srv.url, 'alice', 'Alice');
  const tokRes = await fetch(`${srv.url}/api/auth/cli-tokens`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Laptop' }),
  });
  assert.equal(tokRes.status, 201);
  const { token } = await tokRes.json();

  const created = await fetch(`${srv.url}/api/projects`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Agent Sync Talk', template: 'blank' }),
  });
  assert.equal(created.status, 201);
  const { project } = await created.json();

  const showLinkRes = await fetch(`${srv.url}/api/projects/${project.id}/show-link`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(showLinkRes.status, 200);
  const { showLinkToken } = await showLinkRes.json();

  const soloHtml = await (await fetch(`${srv.url}/p/${project.id}/index.html`, { headers: { Cookie: alice.cookie } })).text();
  assert.match(soloHtml, /theme\/live-show\.js/);
  const showHtml = await (await fetch(`${srv.url}/s/${showLinkToken}/index.html`)).text();
  assert.match(showHtml, /theme\/live-show\.js/);
  const editHtml = await (await fetch(`${srv.url}/p/${project.id}/index.html?edit&session`, { headers: { Cookie: alice.cookie }, redirect: 'follow' })).text();
  assert.doesNotMatch(editHtml, /theme\/live-show\.js/);

  const liveRes = await fetch(`${srv.url}/s/${showLinkToken}/.session/live`);
  assert.equal(liveRes.status, 200);
  const liveData = await liveRes.json();
  assert.ok(liveData.v);
  assert.match(liveData.text, /Agent Sync Talk/);

  const diskHtml = readFileSync(join(srv.pool.projectDir(project.id), 'index.html'), 'utf8');
  assert.doesNotMatch(diskHtml, /live-show\.js/);

  const cliEnv = { ...process.env, SLIDES_CLI_CONFIG: cliConfig };
  const logged = await loginCommand({ serverUrl: srv.url, token }, cliEnv);
  assert.equal(logged.user.login, 'alice');

  const projects = await listProjectsCommand(cliEnv);
  assert.equal(projects.length, 1);

  const opened = await openProjectCommand(project.slug, localDir, cliEnv);
  assert.ok(existsSync(join(localDir, 'index.html')));
  assert.ok(existsSync(join(localDir, 'AGENTS.md')));
  assert.ok(existsSync(join(localDir, 'REFERENCE.md')));
  assert.ok(existsSync(join(localDir, '.claude', 'settings.local.json')));
  assert.ok(existsSync(join(localDir, '.codex', 'hooks.json')));
  assert.ok(existsSync(join(localDir, '.cursor', 'hooks.json')));
  assert.ok(existsSync(join(localDir, '.agents', 'hooks.json')));
  assert.ok(opened.downloaded.includes('index.html'));

  const preHook = await hookCommand(
    'claude',
    JSON.stringify({
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      model: 'Claude Fable 5.2',
      session_id: 'sess-42',
      tool_input: { file_path: join(localDir, 'index.html'), old_string: 'Start editing here.' },
    }),
    localDir,
    cliEnv,
  );
  assert.equal(preHook.ok, true);
  assert.equal(preHook.agent.agent.vendor, 'anthropic');
  assert.equal(preHook.agent.agent.model, 'Claude Fable 5.2');
  assert.equal(preHook.agent.agent.harness, 'claude');

  const session = srv.pool.get(project.id, project.slug, project.themeVersion);
  assert.ok(session.people.list().some((p) => p.agent?.vendor === 'anthropic' && p.agent?.owner === 'Alice'));

  writeFileSync(join(localDir, 'media', 'chart.png'), ONE_PX_PNG);
  const edited = readFileSync(join(localDir, 'index.html'), 'utf8').replace(
    '<p>Start editing here.</p>',
    '<p>Updated by coding agent.</p><img src="media/chart.png" alt="Chart" style="width: 320px; height: 200px">',
  );
  writeFileSync(join(localDir, 'index.html'), edited, 'utf8');

  const stopHook = await hookCommand(
    'claude',
    JSON.stringify({
      hook_event_name: 'Stop',
      model: 'Claude Fable 5.2',
      session_id: 'sess-42',
      prompt: 'secret prompt text that must never be saved',
    }),
    localDir,
    cliEnv,
  );
  assert.equal(stopHook.ok, true);
  assert.ok(stopHook.versionId);

  const hist = session.history.list();
  const agentVersion = hist.versions.find((v) => v.id === stopHook.versionId);
  assert.ok(agentVersion);
  assert.equal(agentVersion.origin?.kind, 'agent');
  assert.equal(agentVersion.origin?.model, 'Claude Fable 5.2');
  assert.equal(agentVersion.origin?.harness, 'claude');
  assert.equal(agentVersion.name, undefined);

  const firstHash = session.mediaWatcher.snapshot()['media/chart.png'];
  assert.ok(firstHash);
  writeFileSync(join(localDir, 'media', 'chart.png'), Buffer.concat([ONE_PX_PNG, Buffer.from('extra')]));
  await syncProjectCommand(localDir, cliEnv);
  const secondHash = session.mediaWatcher.snapshot()['media/chart.png'];
  assert.ok(secondHash && secondHash !== firstHash);

  const cleanCheck = await checkProjectCommand({ slides: [2] }, localDir, cliEnv);
  assert.deepEqual(cleanCheck.problems, []);
  assert.equal(cleanCheck.savedImages.length, 2);
  assert.ok(existsSync(join(localDir, 'check', 'slide-02-dark.png')));
  assert.ok(existsSync(join(localDir, 'check', 'slide-02-light.png')));

  const overlapping = edited.replace(
    '<p>Updated by coding agent.</p><img src="media/chart.png" alt="Chart" style="width: 320px; height: 200px">',
    '<p style="width: 500px">Overlapping text across the chart figure</p><img src="media/chart.png" alt="Chart" style="width: 500px; height: 300px; translate: 0px -120px">',
  );
  writeFileSync(join(localDir, 'index.html'), overlapping, 'utf8');
  const overlapCheck = await checkProjectCommand({ changedOnly: true }, localDir, cliEnv);
  assert.ok(overlapCheck.slidesChecked.includes(2));
  assert.ok(overlapCheck.problems.some((p) => p.kind === 'overlap'), `expected overlap problem, got: ${JSON.stringify(overlapCheck.problems)}`);
});
