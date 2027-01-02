#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { readProjectMeta } from '../../src/edit/project.ts';
import { FOLDERS } from '../../src/layout.mjs';
import { applyMove, describePlan, planMove } from '../cli/migrate.mjs';
import { BOT_EMAIL, BOT_NAME, gitCommit } from '../server/git.ts';
import { createStore } from '../server/store.ts';
import { previewThemeMigration, writeProjectMeta } from '../server/themes.ts';
import { renderLaunchAgents } from './install-launchagents.mjs';

const CONVEX = 'org.beeson.tycho-talk-convex';
const SERVER = 'org.beeson.tycho-talk-server';
const BACKUP = 'org.beeson.tycho-talk-backup';
const LABELS = [CONVEX, SERVER, BACKUP];
const MAIN = `${sep}${join('app', 'server', 'main.ts')}`;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;
const DEPLOY_CHECKOUT = /^tycho-app-main-[0-9a-f]{7,40}$/;
const DEPLOY_LOG = /^\?\? (talk\/(app\/)?)?deploy[^/]*\.log$/;
const OLD_CHECKOUT_SETTINGS = ['TYCHO_TALK_REPO_ROOT', 'TYCHO_TALK_WEB_DIST'];

class Stop extends Error {}

function run(program, args, { cwd, quiet = false } = {}) {
  const res = spawnSync(program, args, { cwd, stdio: ['ignore', quiet ? 'ignore' : 'inherit', quiet ? 'ignore' : 'inherit'] });
  if (res.error) throw new Stop(`${program} could not be run: ${res.error.message}`);
  return res.status;
}

const real = (path) => (existsSync(path) ? realpathSync(path) : resolve(path));
const inside = (root, path) => path === root || path.startsWith(root + sep);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function programArgs(xml) {
  if (!xml) return [];
  const array = xml.split('<key>ProgramArguments</key>')[1]?.split('</array>')[0] ?? '';
  return [...array.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
}

function environmentValue(xml, name) {
  if (!xml) return undefined;
  const dict = xml.split('<key>EnvironmentVariables</key>')[1]?.split('</dict>')[0] ?? '';
  const value = dict.split(`<key>${name}</key>`)[1]?.match(/<string>([^<]*)<\/string>/)?.[1];
  return value?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function installedOr(flag, asked, installed, byDefault) {
  if (asked !== undefined && installed !== undefined && real(resolve(asked)) !== real(installed)) {
    throw new Stop(
      `${flag} is ${resolve(asked)}, but the installed LaunchAgent of the server uses ${installed}: run the deploy without ${flag}, or install the LaunchAgents for the other path first with install-launchagents.mjs.`,
    );
  }
  return resolve(installed ?? asked ?? byDefault);
}

function versionOf(checkout) {
  try {
    const version = JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8')).version;
    if (typeof version === 'string' && VERSION.test(version) && !version.includes('..')) return version;
  } catch {}
  throw new Stop(`${join(checkout, 'package.json')} does not give a theme version, hence ${checkout} is not a checkout of tycho.talk.`);
}

function filesOf(dir) {
  const out = new Map();
  const walk = (d, rel) => {
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full, `${rel}/${name}`);
      else out.set(`${rel}/${name}`, readFileSync(full));
    }
  };
  for (const name of ['theme', 'brand']) if (existsSync(join(dir, name))) walk(join(dir, name), name);
  return out;
}

function sameRelease(source, target) {
  const a = filesOf(source);
  const b = filesOf(target);
  return a.size === b.size && [...a].every(([rel, bytes]) => b.get(rel)?.equals(bytes));
}

function installRelease({ source, version, themesDir, dryRun, log, refresh = false }) {
  const target = join(themesDir, version);
  const partial = join(themesDir, `.${version}.partial`);
  const replaced = join(themesDir, `.${version}.replaced`);
  const movedAside = !existsSync(target) && existsSync(join(replaced, 'theme'));
  if (movedAside) {
    log(`Putting back release ${version}, which an interrupted deploy had moved aside in ${themesDir}`);
    if (!dryRun) renameSync(replaced, target);
  }
  const current = movedAside && dryRun ? replaced : target;
  const installed = existsSync(join(current, 'theme'));
  if (installed && !refresh) {
    log(`Release ${version} is installed in ${themesDir} already, and is kept as it is`);
    return;
  }
  if (installed && sameRelease(source, current)) {
    log(`Release ${version} in ${themesDir} has theme/ and brand/ of ${source} already`);
    return;
  }
  log(`${installed ? 'Refreshing' : 'Installing'} theme/ and brand/ of ${source} as release ${version} in ${themesDir}`);
  if (!installed && existsSync(target))
    throw new Stop(`${target} exists but does not contain theme/, hence it is not a release: move it away and run the deploy again.`);
  if (!existsSync(join(source, 'theme')) || !statSync(join(source, 'theme')).isDirectory())
    throw new Stop(`${source} does not have theme/, hence release ${version} cannot be installed.`);
  if (dryRun) return;
  rmSync(partial, { recursive: true, force: true });
  rmSync(replaced, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  for (const name of ['theme', 'brand']) {
    if (existsSync(join(source, name))) cpSync(join(source, name), join(partial, name), { recursive: true, dereference: true });
  }
  if (installed) renameSync(target, replaced);
  renameSync(partial, target);
  rmSync(replaced, { recursive: true, force: true });
}

function planProjects(projectsDir, log) {
  const named = FOLDERS.map((folder) => `${folder}/`);
  log(`Planning the move of each project in ${projectsDir} into ${named.slice(0, -1).join(', ')}, and ${named.at(-1)}`);
  const plans = [];
  for (const id of existsSync(projectsDir) ? readdirSync(projectsDir).sort() : []) {
    const dir = join(projectsDir, id);
    if (id.startsWith('.') || !statSync(dir).isDirectory()) continue;
    try {
      const plan = planMove(dir);
      if (!plan.moves.length) continue;
      log(`${id}:`);
      for (const line of describePlan(plan)) log(`  ${line}`);
      plans.push({ id, dir, plan });
    } catch (e) {
      log(`${id} cannot be planned, since ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (!plans.length) log('Every project is in the layout');
  return plans;
}

async function moveProjects(plans, version, log) {
  for (const { id, dir, plan } of plans) {
    try {
      applyMove(dir, plan);
    } catch (e) {
      log(`${id} was left as it was, since ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    let note = '';
    try {
      const meta = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
      if (meta.themeVersion !== version) {
        const html = readFileSync(join(dir, 'index.html'), 'utf8');
        const { nextHtml } = previewThemeMigration(html);
        if (nextHtml !== html) writeFileSync(join(dir, 'index.html'), nextHtml, 'utf8');
        writeProjectMeta(dir, { ...meta, themeVersion: version });
        note = `, and its theme went from ${meta.themeVersion} to ${version}`;
      }
    } catch (e) {
      note = `, but its theme was left as it was, since ${e instanceof Error ? e.message : String(e)}`;
    }
    log(`Moved ${plan.moves.length} files of ${id}${note}`);
    if (!existsSync(join(dir, '.git'))) continue;
    try {
      await gitCommit(dir, { message: 'Move the files into the layout of a talk folder', authorName: BOT_NAME, authorEmail: BOT_EMAIL });
    } catch (e) {
      log(`${id} was not committed, since ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function pinProjects(projectsDir, version, store, log) {
  const pinned = [];
  for (const id of existsSync(projectsDir) ? readdirSync(projectsDir).sort() : []) {
    const dir = join(projectsDir, id);
    if (id.startsWith('.') || !statSync(dir).isDirectory() || readProjectMeta(dir)?.themeVersion !== version) continue;
    try {
      const previous = await store.setThemeVersion(id, version);
      if (previous === null) continue;
      pinned.push([id, previous]);
      log(`The theme version of ${id} in the store went from ${previous} to ${version}, as in its project.json`);
    } catch (e) {
      log(`The theme version of ${id} in the store was left as it was, since ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return pinned;
}

async function unpinProjects(pinned, store, log) {
  for (const [id, previous] of pinned) {
    try {
      await store.setThemeVersion(id, previous);
      log(`The theme version of ${id} in the store was put back to ${previous}`);
    } catch (e) {
      log(`The theme version of ${id} in the store could not be put back to ${previous}, since ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function healthy(url, version, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no answer';
  for (;;) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const body = await res.json();
        last = `theme version ${body.themeVersion}`;
        if (body.themeVersion === version) return { ok: true, last };
      } else last = `status ${res.status}`;
    } catch {}
    const left = deadline - Date.now();
    if (left <= 0) return { ok: false, last };
    await sleep(Math.min(1000, left));
  }
}

function git(root, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const res = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env });
  return res.status === 0 ? res.stdout : null;
}

function reasonToKeep(root, used) {
  if (used.some((path) => inside(root, real(path)))) return 'the server reads its data, its settings, or its files from it';
  if (existsSync(join(root, 'talk', 'app', '.data'))) return 'it has talks in talk/app/.data';
  const status = git(root, ['status', '--porcelain', '--untracked-files=all']);
  const stash = git(root, ['stash', 'list']);
  const own = git(root, ['rev-list', '-n', '1', 'HEAD', '--all', '--not', '--remotes']);
  if (status === null || stash === null || own === null) return 'its changes cannot be read with git';
  if (stash || status.split('\n').some((line) => line && !DEPLOY_LOG.test(line))) return 'it has changes that are not committed';
  return own ? 'it has commits that are not on the remote' : null;
}

function removeCheckouts({ checkout, previous, used, replaced, dryRun, log }) {
  const [current, before] = [dirname(checkout), dirname(previous)];
  const home = dirname(current);
  if (dirname(before) !== home || ![current, before].every((root) => DEPLOY_CHECKOUT.test(basename(root)))) {
    log(`No older checkout is removed, since ${current} and ${before} are not both checkouts of a deploy in one folder`);
    return;
  }
  const limit = statSync(before).birthtimeMs;
  for (const entry of readdirSync(home, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const root = join(home, entry.name);
    if (!entry.isDirectory() || !DEPLOY_CHECKOUT.test(entry.name) || root === current || root === before) continue;
    if (!existsSync(join(root, 'talk', 'app', 'server', 'main.ts')) || !existsSync(join(root, '.git', 'HEAD'))) continue;
    if (statSync(root).birthtimeMs >= limit) continue;
    const reason = reasonToKeep(root, used);
    if (reason) {
      log(`Keeping the older checkout ${root}, since ${reason}`);
      continue;
    }
    if (dryRun) {
      log(`Would remove the older checkout ${root}`);
      continue;
    }
    if (replaced()) {
      log(`Keeping the older checkout ${root}, since the LaunchAgent of the server was changed by another deploy`);
      continue;
    }
    log(`Removing the older checkout ${root}`);
    try {
      rmSync(root, { recursive: true, force: true });
    } catch (e) {
      log(`${root} could not be removed, since ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

export async function deploy(options = {}) {
  const log = options.log ?? console.log;
  try {
    return await steps(options, log);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    log(e.message);
    return 1;
  }
}

async function steps(options, log) {
  const checkout = real(options.checkout ?? join(fileURLToPath(import.meta.url), '..', '..', '..'));
  const agentsDir = resolve(options.agentsDir ?? join(homedir(), 'Library', 'LaunchAgents'));
  const healthUrl = options.healthUrl ?? 'http://127.0.0.1:8787/api/health';
  const healthTimeoutMs = options.healthTimeoutMs ?? 60_000;
  const npm = options.npm ?? 'npm';
  const launchctl = options.launchctl ?? 'launchctl';
  const dryRun = !!options.dryRun;
  const domain = `gui/${options.uid ?? process.getuid()}`;

  const readAgent = (label) => {
    const file = join(agentsDir, `${label}.plist`);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  };
  const installed = Object.fromEntries(LABELS.map((label) => [label, readAgent(label)]));
  const serverArgs = programArgs(installed[SERVER]);
  const main = serverArgs.find((arg) => arg.endsWith(MAIN));
  const dataDir = installedOr('--data-dir', options.dataDir, environmentValue(installed[SERVER], 'TYCHO_TALK_DATA_DIR'), join(homedir(), 'tycho-talk-data'));
  const envFile = installedOr(
    '--env-file',
    options.envFile,
    serverArgs.find((arg) => arg.startsWith('--env-file='))?.slice('--env-file='.length),
    join(homedir(), '.config', 'tycho-talk', 'server.env'),
  );
  const previous = real(options.previous ?? (main ? main.slice(0, -MAIN.length) : checkout));
  const inPlace = previous === checkout;
  const version = versionOf(checkout);
  const previousVersion = inPlace ? null : versionOf(previous);
  log(
    `Deploying ${checkout} at ${version} ${inPlace ? 'in place' : `over the previous checkout ${previous} at ${previousVersion}`}, with the data in ${dataDir} and the settings in ${envFile}${dryRun ? ', as a dry run that changes nothing' : ''}`,
  );

  log(`Checking that ${envFile} does not point the server into the previous checkout`);
  if (!existsSync(envFile) || !statSync(envFile).isFile()) throw new Stop(`The settings file ${envFile} does not exist.`);
  const env = parseEnv(readFileSync(envFile, 'utf8'));
  if (!inPlace) {
    for (const name of OLD_CHECKOUT_SETTINGS) {
      const value = env[name]?.trim();
      if (value && inside(previous, real(resolve(checkout, value)))) {
        throw new Stop(
          `${name} in ${envFile} is ${value}, inside the previous checkout ${previous}, hence the server would keep reading the previous checkout: remove ${name} from the file and run the deploy again.`,
        );
      }
    }
  }
  const themesDir = env.TYCHO_TALK_THEMES_DIR?.trim() ? resolve(checkout, env.TYCHO_TALK_THEMES_DIR.trim()) : join(dataDir, 'themes');

  if (inPlace) log(`The update is made in place, hence the releases in ${themesDir} are left as they are`);
  else if (previousVersion !== version) installRelease({ source: previous, version: previousVersion, themesDir, dryRun, log });
  else log(`The previous checkout serves ${version} as well, hence a release of an older theme is not needed`);

  const app = join(checkout, 'app');
  const builds = [
    [checkout, ['ci']],
    [checkout, ['run', 'vendor']],
    [checkout, ['run', 'build']],
    [app, ['ci']],
    [app, ['run', 'build']],
  ];
  for (const [cwd, args] of builds) {
    log(`Running npm ${args.join(' ')} in ${cwd}`);
    if (!dryRun && run(npm, args, { cwd }) !== 0) throw new Stop(`npm ${args.join(' ')} failed in ${cwd}, hence the server was left as it was.`);
  }

  const nodeBin = serverArgs[0] ?? process.execPath;
  const convexBin = programArgs(installed[CONVEX])[0];
  const convex = !!env.TYCHO_TALK_CONVEX_URL?.trim();
  const rendered = renderLaunchAgents({ repoRoot: checkout, dataDir, envFile, nodeBin, convex, ...(convexBin ? { convexBin } : {}) });
  const plists = Object.fromEntries(LABELS.map((label) => [label, rendered[`${label}.plist`] ?? null]));
  const changed = LABELS.filter((label) => installed[label] !== plists[label]);
  const written = changed.filter((label) => plists[label] !== null);
  log(written.length ? `Writing the LaunchAgents ${written.join(', ')} into ${agentsDir}` : `The LaunchAgents in ${agentsDir} are up to date`);
  if (changed.includes(CONVEX) && !convex) log(`Removing the LaunchAgent ${CONVEX} from ${agentsDir}, since TYCHO_TALK_CONVEX_URL is not set in ${envFile}`);
  const write = (contents) => {
    mkdirSync(agentsDir, { recursive: true });
    for (const label of changed) {
      const file = join(agentsDir, `${label}.plist`);
      if (contents[label] === null) rmSync(file, { force: true });
      else writeFileSync(file, contents[label], 'utf8');
    }
  };
  const replaced = () => readAgent(SERVER) !== plists[SERVER];
  if (!dryRun) write(plists);

  const projectsDir = join(dataDir, 'projects');
  const plans = planProjects(projectsDir, log);
  log(`Setting the theme version in the store of each project whose project.json has ${version}, while the server is stopped`);
  const store = () => createStore(env.TYCHO_TALK_CONVEX_URL?.trim() || null, env.TYCHO_TALK_INTERNAL_SECRET ?? '', dataDir);
  let pinned = null;
  const move = async () => {
    if (pinned) return;
    await moveProjects(plans, version, log);
    pinned = await pinProjects(projectsDir, version, store(), log);
  };
  const unpin = () => unpinProjects(pinned ?? [], store(), log);

  log(`Reloading the loaded LaunchAgents in ${domain} with launchctl bootout and bootstrap`);
  const loaded = LABELS.filter((label) => run(launchctl, ['print', `${domain}/${label}`], { quiet: true }) === 0);
  const reloaded = loaded.filter((label) => label === SERVER || changed.includes(label));
  for (const label of LABELS) {
    if (reloaded.includes(label)) log(plists[label] === null ? `  ${label}: bootout` : `  ${label}: bootout and bootstrap`);
    else if (loaded.includes(label)) log(`  ${label}: unchanged, left running`);
    else log(`  ${label}: not loaded, left alone`);
  }
  const reload = async (contents, stopped) => {
    for (const label of reloaded) {
      run(launchctl, ['bootout', `${domain}/${label}`]);
      if (label === SERVER) await stopped();
      if (contents[label] === null) continue;
      let status = 1;
      for (let attempt = 0; attempt < 10 && status !== 0; attempt++) {
        if (attempt) await sleep(1000);
        status = run(launchctl, ['bootstrap', domain, join(agentsDir, `${label}.plist`)]);
      }
      if (status !== 0) return label;
    }
    return null;
  };

  if (!dryRun && !reloaded.includes(SERVER)) await move();
  const failed = dryRun ? null : await reload(plists, move);

  if (!loaded.includes(SERVER)) log(`${SERVER} is not loaded, hence ${healthUrl} is not requested`);
  else log(`Requesting ${healthUrl} until it answers with theme version ${version}, for at most ${Math.round(healthTimeoutMs / 1000)} s`);
  let answered = dryRun && loaded.includes(SERVER);
  if (!dryRun) {
    const health = failed
      ? { ok: false, last: `launchctl bootstrap of ${failed} failed` }
      : loaded.includes(SERVER)
        ? await healthy(healthUrl, version, healthTimeoutMs)
        : { ok: true };
    if (!health.ok && inPlace) {
      log(
        `The server did not answer with theme version ${version} (${health.last}). The deploy was made in place, hence there is no previous checkout to go back to: repair ${checkout} and run the deploy again.`,
      );
      return 1;
    }
    if (!health.ok && replaced()) {
      log(
        `The server did not answer with theme version ${version} (${health.last}), and its LaunchAgent was changed by another deploy, hence the previous checkout ${previous} is not put back.`,
      );
      return 1;
    }
    if (!health.ok) {
      write(installed);
      if (!reloaded.includes(SERVER)) await unpin();
      await reload(installed, unpin);
      log(
        `The server did not answer with theme version ${version} (${health.last}), hence the LaunchAgents of the previous checkout ${previous} were written back and reloaded.`,
      );
      return 1;
    }
    if (health.last) log(`The server answers with ${health.last}`);
    answered = !!health.last;
  }

  installRelease({ source: checkout, version, themesDir, dryRun, log, refresh: true });
  if (!inPlace && answered) {
    const served = OLD_CHECKOUT_SETTINGS.map((name) => resolve(checkout, env[name]?.trim() ?? ''));
    removeCheckouts({ checkout, previous, used: [dataDir, envFile, themesDir, ...served], replaced, dryRun, log });
  }
  return 0;
}

function invokedDirectly() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string' },
      'env-file': { type: 'string' },
      previous: { type: 'string' },
      'dry-run': { type: 'boolean' },
      'agents-dir': { type: 'string' },
      'health-url': { type: 'string' },
    },
  });
  process.exitCode = await deploy({
    dataDir: values['data-dir'],
    envFile: values['env-file'],
    previous: values.previous,
    dryRun: values['dry-run'],
    agentsDir: values['agents-dir'],
    healthUrl: values['health-url'],
  });
}
