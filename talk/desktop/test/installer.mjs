import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { FOLDER, makeInstaller } from '../installer.mjs';
import { APPS, NAME, packageApp, programOf, TALK_PACKAGE } from '../package.mjs';
import { versionFile } from '../publish.mjs';
import { diskImage, macApp, updateFileOf, VERSION_FILE, WINDOWS_SETUP } from '../releases.ts';
import { serveRelease, throughRedirects } from './release-server.mjs';

const { version, name } = TALK_PACKAGE;
const NEWER = '99.0.0';
const OLDER = '0.0.1';
const START_MS = 60_000;
const CALL_MS = 120_000;
const files = readdirSync(FOLDER);
const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', timeout: CALL_MS, killSignal: 'SIGKILL' }).trim();
const powershell = (command) => read('powershell.exe', '-NoProfile', '-Command', command);
const until = async (check, what, found = () => '') => {
  for (const end = Date.now() + START_MS; !(await check()); await new Promise((done) => setTimeout(done, 500)))
    if (Date.now() >= end) assert.fail(`timed out waiting for ${what}\n${found()}`);
};
const plistOf = (app) => join(app, 'Contents', 'Info.plist');
const signForUpdate = (app) => read('/usr/bin/codesign', '--force', '--sign', '-', '--requirements', '=designated => identifier "talk.tycho.desktop"', app);
const updateItself = async (program, offered, file, given = {}) => {
  const name = updateFileOf(offered);
  const { releases, asked, close } = await serveRelease(offered, { [VERSION_FILE]: versionFile(offered, [], [file]), [name]: { path: file } });
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-update-')));
  try {
    const env = { ...process.env, TYCHO_DESKTOP_TEST_DIR: dir, TYCHO_DESKTOP_TEST_RELEASES: releases, ...given };
    const { stdout, stderr } = await promisify(execFile)(program, [], { env, timeout: 2 * START_MS }).catch((e) => {
      throw new Error(`${e.message}\n${e.stdout}\n${asked().join('\n')}`);
    });
    const told = stdout.split('\n').flatMap((line) => (line.startsWith('{"') ? [JSON.parse(line)] : []));
    const states = told.flatMap(({ status }) => status ?? []);
    const reasons = [...stderr.matchAll(/^the update to \S+ failed: (.+)$/gm)].map((found) => found[1]);
    const keptEdits = told.flatMap(({ edited, text }) => (edited ? [readFileSync(edited, 'utf8').includes(text)] : []));
    return { states: states.filter((status, k) => status !== 'downloading' || states[k - 1] !== status), asked: asked(), reasons, keptEdits };
  } finally {
    close();
    await until(() => (rmSync(dir, { recursive: true, force: true, maxRetries: 10 }), !existsSync(dir)), 'the end of the files of the app');
  }
};
const NOT_UPDATED = { states: ['none'], asked: throughRedirects(VERSION_FILE, 'latest'), reasons: [], keptEdits: [] };
const updatedFrom = (name) => ({
  states: ['newer', 'downloading', 'ready'],
  asked: [...throughRedirects(VERSION_FILE, 'latest'), ...throughRedirects(name)],
  reasons: [],
  keptEdits: [true],
});

describe('on macOS', { skip: process.platform !== 'darwin' }, () => {
  let dir;
  before(() => (dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-installer-')))));
  after(() => rmSync(dir, { recursive: true, force: true }));

  const checkApp = (app) => {
    read('/usr/bin/codesign', '--verify', '--deep', '--strict', app);
    const plist = JSON.parse(read('/usr/bin/plutil', '-convert', 'json', '-o', '-', plistOf(app)));
    assert.equal(plist.CFBundleIdentifier, 'talk.tycho.desktop');
    assert.equal(plist.CFBundleShortVersionString, version.split('-')[0], 'macOS compares only versions of three numbers');
    assert.equal(plist.CFBundleVersion, version);
    assert.equal(plist.ElectronSquirrelPreventDowngrades, true);
    const names = process.arch === 'x64' ? 'x86_64' : process.arch;
    for (const program of ['git', 'git-remote-https'].map((name) => join(app, 'Contents', 'Helpers', name)).concat(programOf(app)))
      assert.equal(read('/usr/bin/lipo', '-archs', program), names, program);
  };

  test('the archive, with which the app updates itself, contains the signed app with the version of the release', () => {
    assert.deepEqual(files.toSorted(), [macApp(process.arch), ...Object.keys(APPS).map(diskImage)].toSorted());
    read('/usr/bin/ditto', '-x', '-k', join(FOLDER, macApp(process.arch)), join(dir, 'archive'));
    checkApp(join(dir, 'archive', `${NAME}.app`));
  });

  test('in the run of a tag, the files of a full version are made only from an app that is signed by the team of tycho.talk', async () => {
    const folder = join(dir, 'unsigned');
    const signed = { version: '1.2.3', isTagged: true };
    for (const [kind, app] of Object.entries(APPS)) {
      const notSigned = /is not signed by the team ABCDE12345 and notarized.*failed to satisfy specified code requirement/s;
      await assert.rejects(makeInstaller(folder, { ...signed, apps: { [kind]: app }, team: 'ABCDE12345' }), notSigned);
      assert.deepEqual(readdirSync(folder), []);
    }
    const apps = { arm64: join(dir, 'small', `${NAME}.app`) };
    mkdirSync(apps.arm64, { recursive: true });
    await assert.rejects(makeInstaller(folder, { ...signed, apps, team: '' }), /TEAM_ID in releases\.ts is empty/);
    await makeInstaller(folder, { ...signed, apps, team: '', isTagged: false });
    assert.deepEqual(readdirSync(folder).toSorted(), [diskImage('arm64'), macApp('arm64')]);
  });

  describe('the update of the app', { skip: !process.env.CI }, () => {
    const started = (folder = 'update') => join(dir, folder, 'started');
    const zipOfNewer = () => {
      const zip = join(dir, NEWER, updateFileOf(NEWER));
      if (existsSync(zip)) return zip;
      const app = join(dir, NEWER, `${NAME}.app`);
      const about = join(app, 'Contents', 'Resources', 'app', 'package.json');
      cpSync(join(dir, 'one', `${NAME}.app`), app, { recursive: true, verbatimSymlinks: true });
      writeFileSync(about, JSON.stringify({ ...JSON.parse(readFileSync(about, 'utf8')), version: NEWER }));
      for (const key of ['CFBundleShortVersionString', 'CFBundleVersion']) read('/usr/bin/plutil', '-replace', key, '-string', NEWER, plistOf(app));
      signForUpdate(app);
      read('/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, zip);
      return zip;
    };
    const forTest = { main: 'desktop/test/update/main.ts', more: ['desktop/test'] };
    let app;
    before(() => {
      packageApp(join(dir, 'one'), forTest);
      app = packageApp(join(dir, 'update'), { ...forTest, universal: true });
      signForUpdate(app);
    });

    test('the universal app installs a newer version for its processor through the redirects of a release, and is started again with the last edit on the disk', async () => {
      const zip = zipOfNewer();
      assert.deepEqual(await updateItself(programOf(app), OLDER, zip), NOT_UPDATED);
      assert.deepEqual(await updateItself(programOf(app), NEWER, zip), updatedFrom(updateFileOf(NEWER)));
      await until(() => existsSync(started()), 'the start of the installed update');
      assert.equal(readFileSync(started(), 'utf8'), NEWER);
    });

    test('a newer version is installed and started also when the page of the talk in front is blocked', async () => {
      const blocked = join(dir, 'blocked', `${NAME}.app`);
      cpSync(join(dir, 'one', `${NAME}.app`), blocked, { recursive: true, verbatimSymlinks: true });
      signForUpdate(blocked);
      assert.deepEqual(await updateItself(programOf(blocked), NEWER, zipOfNewer(), { TYCHO_DESKTOP_TEST_BLOCKED: 'true' }), updatedFrom(updateFileOf(NEWER)));
      await until(() => existsSync(started('blocked')), 'the start of the installed update');
    });
  });
});

describe('on Windows', { skip: process.platform !== 'win32' || !process.env.CI }, () => {
  const installed = join(process.env.LOCALAPPDATA ?? '', name);
  const programs = () => globSync(`app-*/${NAME}.exe`, { cwd: installed }).map((program) => join(installed, program));
  const packed = files.find((file) => file.endsWith('-full.nupkg'));
  const open = (program) => spawn(program, [], { stdio: 'inherit' });
  const inApp = `Get-Process | Where-Object Path -like '${installed}\\app-*'`;
  const isEnded = () => powershell(`@(${inApp}).Count`) === '0';
  const endApp = () => powershell(`${inApp} | Stop-Process -Force -ErrorAction SilentlyContinue; exit 0`);
  const found = () =>
    [
      powershell(
        [
          `Get-CimInstance Win32_Process | Where-Object ExecutablePath -like '${installed}\\*' | Format-List ProcessId, CreationDate, CommandLine`,
          `Get-Process | Where-Object MainWindowTitle | Format-List Id, StartTime, Responding, MainWindowTitle, Path`,
          `Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Level = 1, 2; StartTime = (Get-Date).AddMinutes(-5) } -ErrorAction SilentlyContinue | Format-List TimeCreated, ProviderName, Message`,
          'exit 0',
        ].join('; '),
      ),
      ...globSync('*.log', { cwd: installed }).map((log) => `${log}\n${readFileSync(join(installed, log), 'utf8').slice(-4000)}`),
    ].join('\n');
  after(endApp);

  test('the setup program installs the app, which starts', async () => {
    assert.deepEqual(files.toSorted(), [packed, WINDOWS_SETUP].toSorted());
    read(join(FOLDER, WINDOWS_SETUP), '--silent');
    const [program] = programs();
    assert.ok(program, 'the installed app');
    const app = open(program);
    await until(() => powershell(`(Get-Process -Id ${app.pid}).MainWindowTitle`) === NAME, 'the window of the app', found);
    app.kill();
    await until(isEnded, 'the end of the app');
  });

  test('the app updates itself to a newer version through the redirects of a release, which is then started with the last edit on the disk', async () => {
    const [program] = programs();
    const source = join(installed, program.slice(installed.length + 1).split('\\')[0], 'resources', 'app');
    cpSync(join(import.meta.dirname), join(source, 'desktop', 'test'), { recursive: true });
    const about = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    writeFileSync(join(source, 'package.json'), JSON.stringify({ ...about, main: 'desktop/test/update/main.ts' }));
    const newer = mkdtempSync(join(tmpdir(), 'tycho-newer-'));
    const app = packageApp(join(newer, 'app'), { main: 'desktop/test/update/steps.ts', more: ['desktop/test'] });
    await makeInstaller(join(newer, 'installer'), { version: NEWER, apps: { x64: app } });
    assert.deepEqual(await updateItself(program, OLDER, join(FOLDER, packed)), NOT_UPDATED);
    assert.deepEqual(await updateItself(program, NEWER, join(newer, 'installer', updateFileOf(NEWER))), updatedFrom(updateFileOf(NEWER)));
    const newerProgram = join(installed, `app-${NEWER}`, `${NAME}.exe`);
    const withWindow = `Get-Process | Where-Object MainWindowTitle -eq '${NAME}'`;
    const isNewerOpen = () => powershell(`(${withWindow}).Path`) === newerProgram;
    await until(isNewerOpen, 'the window of the newer version', found);
    rmSync(newer, { recursive: true, force: true });
  });
});
