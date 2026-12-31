import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, globSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { FOLDER, makeInstaller } from '../installer.mjs';
import { NAME, packageApp, programOf, TALK_PACKAGE } from '../package.mjs';
import { versionFile } from '../publish.mjs';
import { macApp, updateFileOf, VERSION_FILE, WINDOWS_SETUP } from '../releases.ts';
import { serveRelease, throughRedirects } from './release-server.mjs';

const { version, author, name } = TALK_PACKAGE;
const NEWER = '99.0.0';
const OLDER = '0.0.1';
const START_MS = 60_000;
const files = readdirSync(FOLDER);
const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim();
const powershell = (command) => read('powershell.exe', '-NoProfile', '-Command', command);
const until = async (check, what) => {
  for (const end = Date.now() + START_MS; !check(); await new Promise((done) => setTimeout(done, 500)))
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
};
const updateItself = async (program, offered, file) => {
  const name = updateFileOf(offered);
  const { releases, asked, close } = await serveRelease(offered, { [VERSION_FILE]: versionFile(offered, [], [file]), [name]: { path: file } });
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-update-')));
  try {
    const env = { ...process.env, TYCHO_DESKTOP_TEST_DIR: dir, TYCHO_DESKTOP_TEST_RELEASES: releases };
    const { stdout } = await promisify(execFile)(program, [], { env, timeout: 2 * START_MS });
    const states = stdout.split('\n').flatMap((line) => (line.startsWith('{"status"') ? [JSON.parse(line).status] : []));
    return { states: [...new Set(states)], asked: asked() };
  } finally {
    close();
    await until(() => (rmSync(dir, { recursive: true, force: true, maxRetries: 10 }), !existsSync(dir)), 'the end of the files of the app');
  }
};
const NOT_UPDATED = { states: ['none'], asked: throughRedirects(VERSION_FILE, 'latest') };
const updatedFrom = (name) => ({ states: ['newer', 'downloading', 'ready'], asked: [...throughRedirects(VERSION_FILE, 'latest'), ...throughRedirects(name)] });

describe('on macOS', { skip: process.platform !== 'darwin' }, () => {
  let dir;
  before(() => (dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-installer-')))));
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('the archive contains the signed app with the version of the release', () => {
    assert.deepEqual(files, [macApp(process.arch)]);
    read('/usr/bin/ditto', '-x', '-k', join(FOLDER, macApp(process.arch)), dir);
    const app = join(dir, `${NAME}.app`);
    read('/usr/bin/codesign', '--verify', '--deep', '--strict', app);
    const plist = JSON.parse(read('/usr/bin/plutil', '-convert', 'json', '-o', '-', join(app, 'Contents', 'Info.plist')));
    assert.equal(plist.CFBundleIdentifier, 'talk.tycho.desktop');
    assert.equal(plist.CFBundleShortVersionString, version);
    assert.equal(plist.CFBundleVersion, version);
    assert.equal(read('/usr/bin/lipo', '-archs', programOf(app)), process.arch === 'x64' ? 'x86_64' : process.arch);
  });

  test(
    'the app updates itself to a newer version of the same signature through the redirects of a release, and is started again',
    { skip: !process.env.CI },
    async () => {
      const app = packageApp(join(dir, 'update'), { main: 'desktop/test/update/main.ts', more: ['desktop/test'] });
      const zip = join(dir, updateFileOf(NEWER));
      read('/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, zip);
      const { ino } = statSync(app);
      assert.deepEqual(await updateItself(programOf(app), OLDER, zip), NOT_UPDATED);
      assert.deepEqual(await updateItself(programOf(app), NEWER, zip), updatedFrom(updateFileOf(NEWER)));
      await until(() => existsSync(join(dir, 'update', 'started')), 'the start of the installed update');
      assert.notEqual(statSync(app).ino, ino);
    },
  );
});

describe('on Windows', { skip: process.platform !== 'win32' || !process.env.CI }, () => {
  const installed = join(process.env.LOCALAPPDATA ?? '', name);
  const shortcuts = [
    join(homedir(), 'Desktop', `${NAME}.lnk`),
    join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', author, `${NAME}.lnk`),
  ];
  const programs = () => globSync(`app-*/${NAME}.exe`, { cwd: installed }).map((program) => join(installed, program));
  const packed = files.find((file) => file.endsWith('-full.nupkg'));
  let app;

  test('the setup program installs the app, which starts', async () => {
    assert.deepEqual(files.toSorted(), [packed, WINDOWS_SETUP].toSorted());
    read(join(FOLDER, WINDOWS_SETUP), '--silent');
    const [program] = programs();
    assert.ok(program, 'the installed app');
    assert.deepEqual(shortcuts.map(existsSync), [true, true]);
    const about = JSON.parse(powershell(`(Get-Item '${program}').VersionInfo | Select-Object ProductName, ProductVersion, CompanyName | ConvertTo-Json`));
    assert.deepEqual(about, { ProductName: NAME, ProductVersion: version, CompanyName: author });
    app = spawn(program, { stdio: 'inherit' });
    await until(() => powershell(`(Get-Process -Id ${app.pid}).MainWindowTitle`) === NAME, 'the window of the app');
    app.kill();
    await until(() => app.exitCode !== null || app.signalCode !== null, 'the end of the app');
  });

  test('the app updates itself to a newer version through the redirects of a release, which is then started', async () => {
    const [program] = programs();
    const source = join(installed, program.slice(installed.length + 1).split('\\')[0], 'resources', 'app');
    cpSync(join(import.meta.dirname), join(source, 'desktop', 'test'), { recursive: true });
    const about = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    writeFileSync(join(source, 'package.json'), JSON.stringify({ ...about, main: 'desktop/test/update/main.ts' }));
    const newer = mkdtempSync(join(tmpdir(), 'tycho-newer-'));
    await makeInstaller(join(newer, 'installer'), { version: NEWER });
    assert.deepEqual(await updateItself(program, OLDER, join(FOLDER, packed)), NOT_UPDATED);
    assert.deepEqual(await updateItself(program, NEWER, join(newer, 'installer', updateFileOf(NEWER))), updatedFrom(updateFileOf(NEWER)));
    const started = () => powershell(`(Get-Process | Where-Object MainWindowTitle -eq '${NAME}').Path`);
    await until(() => started() === join(installed, `app-${NEWER}`, `${NAME}.exe`), 'the window of the newer version');
    rmSync(newer, { recursive: true, force: true });
  });

  test('the uninstall ends the open app and removes its shortcuts', async () => {
    read(join(installed, 'Update.exe'), '--uninstall', '-s');
    assert.deepEqual(shortcuts.map(existsSync), [false, false]);
    await until(() => powershell(`@(Get-Process | Where-Object Path -like '${installed}\\app-*').Count`) === '0', 'the end of the app');
  });
});
